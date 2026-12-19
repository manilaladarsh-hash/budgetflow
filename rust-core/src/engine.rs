//! Stateful single-pass in-memory WASM Engine.
//!
//! Caches parsed, pre-indexed categories, transactions, bills, and subscriptions
//! inside WASM linear memory on `sync_state`, then computes:
//! - Home dashboard (`home_dashboard`) in ONE pass over cached transactions
//! - Full Insights bundle (`insights_bundle`) in ONE pass (replacing 11 JS passes)
//! - Activity search / filter / totals / day-grouping (`query_activity`) in ONE pass,
//!   returning only the visible page (`limit`) so JS never marshals 10,000 objects
//! - Filtered CSV export (`export_filtered_csv`) directly from cached transactions
//! - Category detail sheet (`category_detail`) in ONE pass

use crate::analytics::{
    bills_with_status, health_grade_json, merchant_key_of_str, upcoming_subscriptions,
};
use crate::backup::write_csv_cell;
use crate::dates::{
    add_days, days_in_month_ymd, format_day_key, get_next_sunday, local_day_key, local_to_utc_ms,
    parse_iso_ms, relative_day_label, shift_month, utc_ms_to_local, WEEKDAY_LONG,
};
use crate::host;
use crate::json::{format_js_f64, JsonObj, JsonValue};
use crate::money::{js_round, round_money};
use crate::transactions::{tx_type, INCOME_ID};
use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TxKind {
    Expense,
    Income,
    Transfer,
    System,
}

struct CatEntry {
    id: String,
    name: String,
    icon: String,
    color: Option<String>,
    limit: f64,
    is_monthly: bool,
    pinned: bool,
    order: f64,
    raw: JsonValue,
}

pub(crate) struct TxEntry {
    pub(crate) ts_ms: f64,
    pub(crate) has_valid_date: bool,
    pub(crate) local_year: i32,
    pub(crate) local_month: u32,
    pub(crate) local_day: u32,
    pub(crate) local_days: i64,
    pub(crate) day_key: String,
    kind: TxKind,
    pub(crate) is_spending: bool,
    pub(crate) is_income: bool,
    is_budget_free_income: bool,
    is_recurring_any: bool,
    pub(crate) amount: f64,
    pub(crate) category_id: String,
    category_name: String,
    cat_idx: Option<usize>,
    from_id: String,
    to_id: String,
    account: String,
    pub(crate) merchant_key: String,
    pub(crate) desc_trimmed: String,
    tags: Vec<String>,
    search_haystack: String,
    pub(crate) raw: JsonValue,
}

#[derive(Default)]
pub struct EngineState {
    version: u64,
    categories: Vec<CatEntry>,
    sorted_cat_indices: Vec<usize>,
    weekly_cat_ids: HashSet<String>,
    total_balance: f64,
    weekly_budget: f64,
    pub(crate) transactions: Vec<TxEntry>,
    pub(crate) bills: Vec<JsonValue>,
    pub(crate) subscriptions: Vec<JsonValue>,
    cycle_start_ms: f64,
    accounts: Vec<String>,
}

thread_local! {
    static ENGINE: RefCell<EngineState> = RefCell::new(EngineState::default());
}

pub(crate) fn with_engine<R>(f: impl FnOnce(&EngineState) -> R) -> R {
    ENGINE.with(|cell| f(&cell.borrow()))
}

impl EngineState {
    pub fn sync(&mut self, state: &JsonValue) -> JsonValue {
        self.version = self.version.wrapping_add(1);

        // 1. Index categories
        let raw_cats = state.get_array("categories").unwrap_or(&[]);
        self.categories.clear();
        self.categories.reserve(raw_cats.len());
        self.weekly_cat_ids.clear();
        let mut by_id: HashMap<String, usize> = HashMap::with_capacity(raw_cats.len());
        let mut by_name: HashMap<String, usize> = HashMap::with_capacity(raw_cats.len());
        let mut total_bal = 0.0_f64;
        let mut wk_budget = 0.0_f64;

        for c in raw_cats {
            let id = c.get_string_loose("id").unwrap_or_default();
            let name = c.get_str("name").unwrap_or("Untitled").to_owned();
            let icon = c
                .get_str("icon")
                .filter(|s| !s.is_empty())
                .unwrap_or("circle")
                .to_owned();
            let color = c.get_str("color").map(|s| s.to_owned());
            let limit = c.get_num("limit");
            let balance = c.get_num("balance");
            let is_monthly = c.get_str("frequency") == Some("monthly");
            let pinned = c.get_bool("pinned");
            let order = c.get_f64("order").unwrap_or(0.0);
            total_bal += balance;
            if !is_monthly {
                wk_budget += limit;
                self.weekly_cat_ids.insert(id.clone());
            }
            let idx = self.categories.len();
            by_id.insert(id.clone(), idx);
            by_name.entry(name.clone()).or_insert(idx);
            self.categories.push(CatEntry {
                id,
                name,
                icon,
                color,
                limit,
                is_monthly,
                pinned,
                order,
                raw: c.clone(),
            });
        }
        self.total_balance = round_money(total_bal);
        self.weekly_budget = wk_budget;

        self.sorted_cat_indices = (0..self.categories.len()).collect();
        self.sorted_cat_indices.sort_by(|&a, &b| {
            let ca = &self.categories[a];
            let cb = &self.categories[b];
            cb.pinned
                .cmp(&ca.pinned)
                .then_with(|| ca.order.partial_cmp(&cb.order).unwrap_or(Ordering::Equal))
                .then_with(|| ca.id.cmp(&cb.id))
        });

        // 2. Index transactions in a single pass
        let raw_txs = state.get_array("transactions").unwrap_or(&[]);
        self.transactions.clear();
        self.transactions.reserve(raw_txs.len());
        let mut acct_set: HashSet<String> = HashSet::new();
        let mut num_buf = String::with_capacity(24);

        for t in raw_txs {
            let date_str = t.get_str("date").unwrap_or("");
            let ts_ms = if date_str.is_empty() {
                f64::NAN
            } else {
                parse_iso_ms(date_str)
            };
            let (has_valid_date, local_year, local_month, local_day, local_days, day_key) =
                if let Some(p) = utc_ms_to_local(ts_ms) {
                    (
                        true,
                        p.year,
                        p.month,
                        p.day,
                        p.local_days,
                        format_day_key(p.year, p.month, p.day),
                    )
                } else {
                    (false, 0, 0, 0, 0, String::new())
                };

            let kind = match tx_type(t) {
                "income" => TxKind::Income,
                "transfer" => TxKind::Transfer,
                "system" => TxKind::System,
                _ => TxKind::Expense,
            };
            let category_id = t.get_string_loose("categoryId").unwrap_or_default();
            let category_name = t.get_str("categoryName").unwrap_or("").to_owned();
            let not_system_cat = category_id != "system";
            let has_date_str = !date_str.is_empty();
            let is_spending = has_date_str && not_system_cat && kind == TxKind::Expense;
            let is_income = has_date_str && not_system_cat && kind == TxKind::Income;
            let is_budget_free_income = category_id == INCOME_ID;
            let is_recurring_any =
                matches!(t.get_str("recurring"), Some("weekly") | Some("monthly"));
            let amount = t.get_num("amount");
            let cat_idx = by_id
                .get(&category_id)
                .copied()
                .or_else(|| by_name.get(&category_name).copied());
            let from_id = t.get_string_loose("fromId").unwrap_or_default();
            let to_id = t.get_string_loose("toId").unwrap_or_default();
            let account = t.get_str("account").unwrap_or("").to_owned();
            if !account.is_empty() {
                acct_set.insert(account.clone());
            }
            let desc_raw = t.get_str("description").unwrap_or("");
            let desc_trimmed = desc_raw.trim().to_owned();
            let merchant_key = merchant_key_of_str(desc_raw);
            let tags: Vec<String> = t
                .get_array("tags")
                .map(|a| a.iter().filter_map(|v| v.as_string_loose()).collect())
                .unwrap_or_default();

            // Pre-build lowercased search haystack matching Activity.jsx:
            // `${t.description || ''} ${t.categoryName || ''} ${(t.tags || []).join(' ')} ${t.amount}`
            num_buf.clear();
            if let Some(av) = t.get("amount") {
                if let Some(s) = av.as_string_loose() {
                    num_buf.push_str(&s);
                } else {
                    format_js_f64(amount, &mut num_buf);
                }
            } else {
                num_buf.push_str("undefined");
            }
            let mut hay = String::with_capacity(
                desc_raw.len() + category_name.len() + num_buf.len() + tags.len() * 8 + 8,
            );
            push_lower(&mut hay, desc_raw);
            hay.push(' ');
            push_lower(&mut hay, &category_name);
            hay.push(' ');
            for (i, tg) in tags.iter().enumerate() {
                if i > 0 {
                    hay.push(' ');
                }
                push_lower(&mut hay, tg);
            }
            hay.push(' ');
            push_lower(&mut hay, &num_buf);

            self.transactions.push(TxEntry {
                ts_ms,
                has_valid_date,
                local_year,
                local_month,
                local_day,
                local_days,
                day_key,
                kind,
                is_spending,
                is_income,
                is_budget_free_income,
                is_recurring_any,
                amount,
                category_id,
                category_name,
                cat_idx,
                from_id,
                to_id,
                account,
                merchant_key,
                desc_trimmed,
                tags,
                search_haystack: hay,
                raw: t.clone(),
            });
        }

        let mut accounts: Vec<String> = acct_set.into_iter().collect();
        accounts.sort();
        self.accounts = accounts;

        self.bills = state
            .get_array("bills")
            .map(|a| a.to_vec())
            .unwrap_or_default();
        self.subscriptions = state
            .get_array("subscriptions")
            .map(|a| a.to_vec())
            .unwrap_or_default();
        self.cycle_start_ms = state
            .get_str("cycleStartDate")
            .map(parse_iso_ms)
            .unwrap_or(f64::NAN);

        JsonObj::with_capacity(4)
            .field("version", self.version as f64)
            .field("txCount", self.transactions.len())
            .field("categoryCount", self.categories.len())
            .field(
                "accounts",
                JsonValue::Array(
                    self.accounts
                        .iter()
                        .map(|a| JsonValue::Str(a.clone()))
                        .collect(),
                ),
            )
            .build()
    }

    fn monthly_budget_for(&self, dim: u32) -> f64 {
        let weeks = dim as f64 / 7.0;
        self.categories
            .iter()
            .map(|c| if c.is_monthly { c.limit } else { c.limit * weeks })
            .sum()
    }

    /// Single-pass computation for the entire Home dashboard.
    pub fn home_dashboard(&self, now_ms: f64) -> JsonValue {
        let now_p = utc_ms_to_local(now_ms);
        let (now_y, now_m, now_d, now_days) = now_p
            .map(|p| (p.year, p.month, p.day, p.local_days))
            .unwrap_or((1970, 1, 1, 0));
        let dim = days_in_month_ymd(now_y, now_m);
        let budget = self.monthly_budget_for(dim);

        let start_ms = self.cycle_start_ms;
        let end_ms = get_next_sunday(start_ms);
        let total_ms = if (end_ms - start_ms).is_finite() {
            (end_ms - start_ms).max(1.0)
        } else {
            1.0
        };
        let raw_elapsed = (now_ms - start_ms) / total_ms;
        let elapsed = if raw_elapsed.is_finite() {
            raw_elapsed.clamp(0.0, 1.0)
        } else {
            0.0
        };

        let mut pace_spent_raw = 0.0_f64;
        let mut month_spent_raw = 0.0_f64;
        let mut month_income_all_raw = 0.0_f64;
        let mut flow_income_raw = 0.0_f64;
        let mut flow_refunds_raw = 0.0_f64;
        let mut flow_count: usize = 0;
        let mut today_spent_raw = 0.0_f64;
        let mut recent: Vec<JsonValue> = Vec::with_capacity(5);

        // SINGLE PASS over all cached transactions!
        for tx in &self.transactions {
            if recent.len() < 5 && tx.kind != TxKind::System {
                recent.push(tx.raw.clone());
            }
            if !tx.has_valid_date {
                continue;
            }
            let in_month = tx.local_year == now_y && tx.local_month == now_m;
            if tx.is_spending {
                if start_ms.is_finite()
                    && tx.ts_ms >= start_ms
                    && self.weekly_cat_ids.contains(&tx.category_id)
                {
                    pace_spent_raw += tx.amount;
                }
                if in_month {
                    month_spent_raw += tx.amount;
                    flow_count += 1;
                }
                if tx.local_days == now_days {
                    today_spent_raw += tx.amount;
                }
            } else if tx.is_income && in_month {
                month_income_all_raw += tx.amount;
                if tx.is_budget_free_income {
                    flow_income_raw += tx.amount;
                } else {
                    flow_refunds_raw += tx.amount;
                }
            }
        }

        let pace_spent = round_money(pace_spent_raw);
        let expected = self.weekly_budget * elapsed;
        let pace_ratio = if expected > 0.0 {
            pace_spent / expected
        } else {
            0.0
        };
        let diff = end_ms - now_ms;
        let days_left = if diff.is_finite() {
            (diff / 86_400_000.0).ceil().max(0.0)
        } else {
            0.0
        };
        let status = if pace_ratio <= 0.85 {
            "under"
        } else if pace_ratio <= 1.1 {
            "on"
        } else {
            "over"
        };
        let ms_left = if diff.is_finite() { diff.max(0.0) } else { 0.0 };
        let per_day_left = if days_left > 0.0 {
            ((self.weekly_budget - pace_spent) / days_left).max(0.0)
        } else {
            0.0
        };
        let pace = JsonObj::with_capacity(10)
            .field("budget", self.weekly_budget)
            .field("spent", pace_spent)
            .field("expected", expected)
            .field("elapsed", elapsed)
            .field("ratio", pace_ratio)
            .field("status", status)
            .field("endMs", end_ms)
            .field("daysLeft", days_left)
            .field("msLeft", ms_left)
            .field("perDayLeft", per_day_left)
            .build();

        let all_bills = bills_with_status(&self.bills, now_ms);
        let unpaid_bills = round_money(
            all_bills
                .iter()
                .filter(|b| !b.get_bool("isPaid"))
                .map(|b| b.get_num("amount"))
                .sum(),
        );
        let due_bills: Vec<JsonValue> = all_bills
            .into_iter()
            .filter(|b| b.get_bool("isOverdue") || b.get_bool("isDueSoon"))
            .collect();
        let due_subs = upcoming_subscriptions(&self.subscriptions, now_ms, 7);

        let committed = unpaid_bills.max(0.0) + (self.weekly_budget - pace_spent).max(0.0);
        let safe_to_spend = round_money((self.total_balance - committed).max(0.0));
        let month_spent = round_money(month_spent_raw);
        let month_income = round_money(month_income_all_raw);
        let day_of_month = now_d.max(1) as f64;
        let dim_f = dim as f64;
        let proj_rate = if day_of_month >= 7.0 {
            month_spent / day_of_month
        } else {
            budget / dim_f
        };
        let projected = month_spent + proj_rate * (dim_f - day_of_month);
        let grade_ratio = if budget > 0.0 {
            month_spent / (budget * (day_of_month / 30.0))
        } else {
            0.0
        };
        let ov_savings_rate = if month_income > 0.0 {
            ((month_income - month_spent) / month_income) * 100.0
        } else {
            0.0
        };

        let overview = JsonObj::with_capacity(14)
            .field("balance", self.total_balance)
            .field("pace", pace)
            .field("unpaidBills", unpaid_bills)
            .field("safeToSpend", safe_to_spend)
            .field("monthSpent", month_spent)
            .field("monthIncome", month_income)
            .field("savingsRate", ov_savings_rate)
            .field("dailyAvg", month_spent / day_of_month)
            .field("targetDaily", budget / dim_f)
            .field("projected", projected)
            .field("forecastMonthEnd", round_money(budget - projected))
            .field("grade", health_grade_json(grade_ratio))
            .field("monthlyBudget", budget)
            .build();

        let net = flow_income_raw + flow_refunds_raw - month_spent_raw;
        let flow_savings = if flow_income_raw > 0.0 {
            Some((net / flow_income_raw) * 100.0)
        } else {
            None
        };
        let flow = JsonObj::with_capacity(6)
            .field("income", round_money(flow_income_raw))
            .field("refunds", round_money(flow_refunds_raw))
            .field("spent", month_spent)
            .field("net", round_money(net))
            .field("count", flow_count)
            .nullable_num("savingsRate", flow_savings)
            .build();

        let sorted_cats: Vec<JsonValue> = self
            .sorted_cat_indices
            .iter()
            .map(|&i| self.categories[i].raw.clone())
            .collect();

        JsonObj::with_capacity(7)
            .field("overview", overview)
            .field("flow", flow)
            .field("recent", JsonValue::Array(recent))
            .field("dueBills", JsonValue::Array(due_bills))
            .field("dueSubs", JsonValue::Array(due_subs))
            .field("sortedCategories", JsonValue::Array(sorted_cats))
            .field("todaySpent", round_money(today_spent_raw))
            .build()
    }

    /// Single-pass computation for the ENTIRE Insights screen (replaces 11 separate JS scans).
    pub fn insights_bundle(&self, month_ms: f64, now_ms: f64, range: i32) -> JsonValue {
        let range = range.max(1);
        let mp = utc_ms_to_local(month_ms);
        let (my, mm) = mp.map(|p| (p.year, p.month)).unwrap_or((1970, 1));
        let prev_month_ms = shift_month(month_ms, -1);
        let (py, pm) = utc_ms_to_local(prev_month_ms)
            .map(|p| (p.year, p.month))
            .unwrap_or((1969, 12));
        let now_p = utc_ms_to_local(now_ms);
        let (ny, nm, nd, now_days) = now_p
            .map(|p| (p.year, p.month, p.day, p.local_days))
            .unwrap_or((1970, 1, 1, 0));

        let is_current = my == ny && mm == nm;
        let dim = days_in_month_ymd(my, mm);
        let days_counted = if is_current { nd.max(1) } else { dim };
        let budget = self.monthly_budget_for(dim);

        // Daily series slots (always compute at least 7 days so notes peak-day matches 7d series).
        let eff_range = range.max(7) as usize;
        let series_start_days = now_days - (eff_range as i64 - 1);
        let mut series_totals = vec![0.0_f64; eff_range];

        // Heatmap direct array (1..=dim).
        let mut heat_totals = vec![0.0_f64; (dim + 1) as usize];

        // Cash flow accumulators (current + previous month).
        let (mut cur_inc, mut cur_ref, mut cur_spent, mut cur_cnt) = (0.0_f64, 0.0_f64, 0.0_f64, 0usize);
        let (mut prev_inc, mut prev_ref, mut prev_spent, mut prev_cnt) = (0.0_f64, 0.0_f64, 0.0_f64, 0usize);
        let mut now_month_spent = 0.0_f64;
        let mut recurring_count: usize = 0;

        // Category spending accumulators: index 0..cat_len for known cats, plus unknown name map.
        let cat_len = self.categories.len();
        let mut cur_cat_amt = vec![0.0_f64; cat_len];
        let mut cur_cat_cnt = vec![0usize; cat_len];
        let mut prev_cat_amt = vec![0.0_f64; cat_len];
        let mut prev_cat_cnt = vec![0usize; cat_len];
        let mut cur_other_cats: HashMap<String, (f64, usize)> = HashMap::new();
        let mut prev_other_cats: HashMap<String, (f64, usize)> = HashMap::new();

        // Merchant & account accumulators (current month only, preserving first-seen order).
        struct NamedAgg {
            key: String,
            name: String,
            amount: f64,
            count: usize,
            category_id: JsonValue,
        }
        let mut merch_list: Vec<NamedAgg> = Vec::new();
        let mut merch_idx: HashMap<String, usize> = HashMap::new();
        let mut acct_list: Vec<NamedAgg> = Vec::new();
        let mut acct_idx: HashMap<String, usize> = HashMap::new();

        // Monthly history map.
        let mut history_map: HashMap<(i32, u32), f64> = HashMap::new();

        // SINGLE LINEAR PASS over all cached transactions!
        for tx in &self.transactions {
            if tx.is_recurring_any {
                recurring_count += 1;
            }
            if !tx.has_valid_date {
                continue;
            }
            let in_cur = tx.local_year == my && tx.local_month == mm;
            let in_prev = tx.local_year == py && tx.local_month == pm;
            let in_now_month = tx.local_year == ny && tx.local_month == nm;

            if tx.is_spending {
                // Monthly history
                *history_map
                    .entry((tx.local_year, tx.local_month))
                    .or_insert(0.0) += tx.amount;

                // Daily series O(1) slot update
                let off = tx.local_days - series_start_days;
                if off >= 0 && (off as usize) < eff_range {
                    series_totals[off as usize] += tx.amount;
                }

                if in_now_month {
                    now_month_spent += tx.amount;
                }

                if in_cur {
                    cur_spent += tx.amount;
                    cur_cnt += 1;
                    if tx.local_day >= 1 && tx.local_day <= dim {
                        heat_totals[tx.local_day as usize] += tx.amount;
                    }
                    if let Some(ci) = tx.cat_idx {
                        cur_cat_amt[ci] += tx.amount;
                        cur_cat_cnt[ci] += 1;
                    } else {
                        let nm_s = if tx.category_name.is_empty() {
                            "Other"
                        } else {
                            tx.category_name.as_str()
                        };
                        let e = cur_other_cats.entry(nm_s.to_owned()).or_insert((0.0, 0));
                        e.0 += tx.amount;
                        e.1 += 1;
                    }
                    if !tx.merchant_key.is_empty() {
                        if let Some(&pos) = merch_idx.get(&tx.merchant_key) {
                            merch_list[pos].amount += tx.amount;
                            merch_list[pos].count += 1;
                        } else {
                            merch_idx.insert(tx.merchant_key.clone(), merch_list.len());
                            merch_list.push(NamedAgg {
                                key: tx.merchant_key.clone(),
                                name: tx.desc_trimmed.clone(),
                                amount: tx.amount,
                                count: 1,
                                category_id: tx
                                    .raw
                                    .get("categoryId")
                                    .cloned()
                                    .unwrap_or(JsonValue::Null),
                            });
                        }
                    }
                    let acct_key = if tx.account.is_empty() {
                        "Not set"
                    } else {
                        tx.account.as_str()
                    };
                    if let Some(&pos) = acct_idx.get(acct_key) {
                        acct_list[pos].amount += tx.amount;
                        acct_list[pos].count += 1;
                    } else {
                        acct_idx.insert(acct_key.to_owned(), acct_list.len());
                        acct_list.push(NamedAgg {
                            key: acct_key.to_owned(),
                            name: acct_key.to_owned(),
                            amount: tx.amount,
                            count: 1,
                            category_id: tx
                                .raw
                                .get("categoryId")
                                .cloned()
                                .unwrap_or(JsonValue::Null),
                        });
                    }
                } else if in_prev {
                    prev_spent += tx.amount;
                    prev_cnt += 1;
                    if let Some(ci) = tx.cat_idx {
                        prev_cat_amt[ci] += tx.amount;
                        prev_cat_cnt[ci] += 1;
                    } else {
                        let nm_s = if tx.category_name.is_empty() {
                            "Other"
                        } else {
                            tx.category_name.as_str()
                        };
                        let e = prev_other_cats.entry(nm_s.to_owned()).or_insert((0.0, 0));
                        e.0 += tx.amount;
                        e.1 += 1;
                    }
                }
            } else if tx.is_income {
                if in_cur {
                    if tx.is_budget_free_income {
                        cur_inc += tx.amount;
                    } else {
                        cur_ref += tx.amount;
                    }
                } else if in_prev {
                    if tx.is_budget_free_income {
                        prev_inc += tx.amount;
                    } else {
                        prev_ref += tx.amount;
                    }
                }
            }
        }

        // Build current & previous cashFlow
        let make_flow = |inc: f64, rf: f64, sp: f64, cnt: usize| {
            let net = inc + rf - sp;
            let sr = if inc > 0.0 {
                Some((net / inc) * 100.0)
            } else {
                None
            };
            JsonObj::with_capacity(6)
                .field("income", round_money(inc))
                .field("refunds", round_money(rf))
                .field("spent", round_money(sp))
                .field("net", round_money(net))
                .field("count", cnt)
                .nullable_num("savingsRate", sr)
                .build()
        };
        let flow = make_flow(cur_inc, cur_ref, cur_spent, cur_cnt);
        let prev_flow = make_flow(prev_inc, prev_ref, prev_spent, prev_cnt);
        let cur_spent_r = round_money(cur_spent);
        let prev_spent_r = round_money(prev_spent);
        let spent_change = if prev_spent_r > 0.0 {
            Some(((cur_spent_r - prev_spent_r) / prev_spent_r) * 100.0)
        } else {
            None
        };

        // Build categorySpending (current) & monthComparison
        let mut cur_rows: Vec<(f64, String, String, String, Option<String>, usize, f64)> =
            Vec::new();
        let mut prev_by_key: HashMap<String, (f64, String, String, Option<String>)> =
            HashMap::new();

        for i in 0..cat_len {
            let c = &self.categories[i];
            if cur_cat_cnt[i] > 0 {
                cur_rows.push((
                    round_money(cur_cat_amt[i]),
                    c.id.clone(),
                    c.name.clone(),
                    c.icon.clone(),
                    c.color.clone(),
                    cur_cat_cnt[i],
                    cur_cat_amt[i],
                ));
            }
            if prev_cat_cnt[i] > 0 {
                prev_by_key.insert(
                    c.id.clone(),
                    (
                        round_money(prev_cat_amt[i]),
                        c.name.clone(),
                        c.icon.clone(),
                        c.color.clone(),
                    ),
                );
            }
        }
        for (name, (amt, cnt)) in cur_other_cats {
            cur_rows.push((
                round_money(amt),
                format!("name:{}", name),
                name,
                "circle".into(),
                None,
                cnt,
                amt,
            ));
        }
        for (name, (amt, _cnt)) in prev_other_cats {
            prev_by_key.insert(
                format!("name:{}", name),
                (round_money(amt), name, "circle".into(), None),
            );
        }
        cur_rows.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(Ordering::Equal));

        let cur_cat_total_raw: f64 = cur_rows.iter().map(|r| r.6).sum();
        let cur_cat_total_rounded: f64 = cur_rows.iter().map(|r| r.0).sum();
        let prev_cat_total_rounded: f64 = prev_by_key.values().map(|v| v.0).sum();

        let spending: Vec<JsonValue> = cur_rows
            .iter()
            .map(|(amt_r, id, name, icon, color, cnt, amt_raw)| {
                let pct = if cur_cat_total_raw > 0.0 {
                    (*amt_raw / cur_cat_total_raw) * 100.0
                } else {
                    0.0
                };
                let mut o = JsonObj::with_capacity(7)
                    .field("id", id.as_str())
                    .field("name", name.as_str())
                    .field("icon", icon.as_str())
                    .field("amount", *amt_r)
                    .field("count", *cnt)
                    .field("percentage", pct);
                if let Some(col) = color {
                    o = o.field("color", col.as_str());
                }
                o.build()
            })
            .collect();

        let mut cmp_rows: Vec<(f64, JsonValue)> = Vec::with_capacity(cur_rows.len() + prev_by_key.len());
        let mut seen_cmp: HashSet<String> = HashSet::new();
        for (amt_r, id, name, icon, color, _, _) in &cur_rows {
            seen_cmp.insert(id.clone());
            let prev = prev_by_key.get(id).map(|p| p.0).unwrap_or(0.0);
            let change = if prev != 0.0 {
                Some(((*amt_r - prev) / prev) * 100.0)
            } else {
                None
            };
            let mut o = JsonObj::with_capacity(7)
                .field("id", id.as_str())
                .field("name", name.as_str())
                .field("icon", icon.as_str())
                .field("current", *amt_r)
                .field("previous", prev)
                .nullable_num("change", change);
            if let Some(col) = color {
                o = o.field("color", col.as_str());
            }
            cmp_rows.push((*amt_r, o.build()));
        }
        for (id, (prev_r, name, icon, color)) in prev_by_key {
            if seen_cmp.contains(&id) {
                continue;
            }
            let change = if prev_r != 0.0 { Some(-100.0) } else { None };
            let mut o = JsonObj::with_capacity(7)
                .field("id", id)
                .field("name", name)
                .field("icon", icon)
                .field("current", 0.0)
                .field("previous", prev_r)
                .nullable_num("change", change);
            if let Some(col) = color {
                o = o.field("color", col);
            }
            cmp_rows.push((0.0, o.build()));
        }
        cmp_rows.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(Ordering::Equal));
        let cmp_total_change = if prev_cat_total_rounded != 0.0 {
            Some(((cur_cat_total_rounded - prev_cat_total_rounded) / prev_cat_total_rounded) * 100.0)
        } else {
            None
        };
        let comparison = JsonObj::with_capacity(5)
            .field(
                "rows",
                JsonValue::Array(cmp_rows.into_iter().map(|(_, v)| v).collect()),
            )
            .field("currentTotal", cur_cat_total_rounded)
            .field("previousTotal", prev_cat_total_rounded)
            .field("previousMonthMs", prev_month_ms)
            .nullable_num("totalChange", cmp_total_change)
            .build();

        // Build merchants (top 10) & accounts
        let finalize_group = |items: Vec<NamedAgg>, limit: Option<usize>| {
            let total: f64 = items.iter().map(|g| g.amount).sum();
            let mut list: Vec<(f64, JsonValue)> = items
                .into_iter()
                .map(|g| {
                    let rounded = round_money(g.amount);
                    let pct = if total > 0.0 {
                        (g.amount / total) * 100.0
                    } else {
                        0.0
                    };
                    (
                        rounded,
                        JsonObj::with_capacity(6)
                            .field("key", g.key)
                            .field("name", g.name)
                            .field("amount", rounded)
                            .field("count", g.count)
                            .field("categoryId", g.category_id)
                            .field("percentage", pct)
                            .build(),
                    )
                })
                .collect();
            list.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(Ordering::Equal));
            if let Some(lim) = limit {
                list.truncate(lim);
            }
            list.into_iter().map(|(_, v)| v).collect::<Vec<_>>()
        };
        let has_accounts = acct_list.iter().any(|a| a.key != "Not set");
        let merchants = finalize_group(merch_list, Some(10));
        let accounts = finalize_group(acct_list, None);

        // Build dailySeries (exact requested `range`) + 7-day peak for notes
        let slice_start = eff_range - (range as usize);
        let mut s_max = 0.0_f64;
        let mut s_sum = 0.0_f64;
        let mut s_days = Vec::with_capacity(range as usize);
        for i in 0..(range as usize) {
            let days_ago = (range - 1) - (i as i32);
            let d_ms = add_days(now_ms, -days_ago);
            let tot = series_totals[slice_start + i];
            if tot > s_max {
                s_max = tot;
            }
            s_sum += tot;
            s_days.push(
                JsonObj::with_capacity(3)
                    .field("key", local_day_key(d_ms))
                    .field("dateMs", d_ms)
                    .field("total", round_money(tot))
                    .build(),
            );
        }
        let series = JsonObj::with_capacity(3)
            .field("days", JsonValue::Array(s_days))
            .field("max", s_max)
            .field("avg", s_sum / (range as f64))
            .build();

        // Build heatmap
        let first_ms = local_to_utc_ms(my, mm as i32, 1, 0, 0, 0, 0);
        let first_dow = utc_ms_to_local(first_ms).map(|p| p.weekday).unwrap_or(0);
        let mut heat_cells = Vec::with_capacity((first_dow + dim) as usize);
        for _ in 0..first_dow {
            heat_cells.push(JsonValue::Null);
        }
        let mut heat_max = 0.0_f64;
        for d in 1..=dim {
            let tot = round_money(heat_totals[d as usize]);
            if tot > heat_max {
                heat_max = tot;
            }
            heat_cells.push(
                JsonObj::with_capacity(3)
                    .field("day", d)
                    .field("key", format_day_key(my, mm, d))
                    .field("total", tot)
                    .build(),
            );
        }
        let heatmap = JsonObj::with_capacity(2)
            .field("cells", JsonValue::Array(heat_cells))
            .field("max", heat_max)
            .build();

        // Build insights notes (matching insights_for 100%)
        let mut notes: Vec<JsonValue> = Vec::with_capacity(4);
        if let Some(top) = spending.first() {
            let name = top.get_str("name").unwrap_or("Other");
            let pct = js_round(top.get_num("percentage")) as i64;
            notes.push(
                JsonObj::with_capacity(3)
                    .field("tone", "info")
                    .field(
                        "text",
                        format!("{} is your top category this month ({}% of spending).", name, pct),
                    )
                    .field("amount", top.get_num("amount"))
                    .build(),
            );
        }
        // Peak day in last 7 days
        let s7_start = eff_range - 7;
        let mut peak_tot = 0.0_f64;
        let mut peak_days_ago = 6i32;
        for i in 0..7usize {
            let tot = round_money(series_totals[s7_start + i]);
            if tot > peak_tot {
                peak_tot = tot;
                peak_days_ago = 6 - (i as i32);
            }
        }
        if peak_tot > 0.0 {
            let peak_ms = add_days(now_ms, -peak_days_ago);
            let wd = utc_ms_to_local(peak_ms)
                .map(|p| (p.weekday % 7) as usize)
                .unwrap_or(0);
            notes.push(
                JsonObj::with_capacity(3)
                    .field("tone", "warn")
                    .field("text", format!("Biggest day this week: {}.", WEEKDAY_LONG[wd]))
                    .field("amount", peak_tot)
                    .build(),
            );
        }
        if is_current {
            let now_spent_r = round_money(now_month_spent);
            let day_f = nd.max(1) as f64;
            let dim_f = dim as f64;
            let rate = if day_f >= 7.0 {
                now_spent_r / day_f
            } else {
                budget / dim_f
            };
            let projected = now_spent_r + rate * (dim_f - day_f);
            if budget > 0.0 && now_spent_r > 0.0 {
                if projected > budget {
                    notes.push(
                        JsonObj::with_capacity(3)
                            .field("tone", "bad")
                            .field("text", "At this pace you will go over your monthly budget by")
                            .field("amount", projected - budget)
                            .build(),
                    );
                } else {
                    notes.push(
                        JsonObj::with_capacity(3)
                            .field("tone", "good")
                            .field("text", "On track to finish the month under budget by")
                            .field("amount", budget - projected)
                            .build(),
                    );
                }
            }
        }
        if recurring_count > 0 {
            notes.push(
                JsonObj::with_capacity(2)
                    .field("tone", "info")
                    .field(
                        "text",
                        format!(
                            "{} recurring {} automatically each cycle.",
                            recurring_count,
                            if recurring_count == 1 {
                                "entry renews"
                            } else {
                                "entries renew"
                            }
                        ),
                    )
                    .build(),
            );
        }

        // Monthly history (top 6)
        let mut hist_list: Vec<(String, i32, u32, f64)> = history_map
            .into_iter()
            .map(|((y, m), tot)| (format!("{:04}-{:02}", y, m), y, m, tot))
            .collect();
        hist_list.sort_by(|a, b| b.0.cmp(&a.0));
        hist_list.truncate(6);
        let history: Vec<JsonValue> = hist_list
            .into_iter()
            .map(|(key, y, m, tot)| {
                JsonObj::with_capacity(3)
                    .field("key", key)
                    .field("monthMs", local_to_utc_ms(y, m as i32, 1, 12, 0, 0, 0))
                    .field("total", round_money(tot))
                    .build()
            })
            .collect();

        JsonObj::with_capacity(14)
            .field("spending", JsonValue::Array(spending))
            .field("merchants", JsonValue::Array(merchants))
            .field("accounts", JsonValue::Array(accounts))
            .field("flow", flow)
            .field("prevFlow", prev_flow)
            .field("series", series)
            .field("comparison", comparison)
            .field("heatmap", heatmap)
            .field("notes", JsonValue::Array(notes))
            .field("history", JsonValue::Array(history))
            .field("monthlyBudget", budget)
            .field("daysCounted", days_counted)
            .nullable_num("spentChange", spent_change)
            .field("hasAccounts", has_accounts)
            .build()
    }

    fn matches_activity<'a>(&self, tx: &TxEntry, f: &ActivityFilter<'a>) -> bool {
        if tx.kind == TxKind::System && !f.show_system {
            return false;
        }
        if let Some(want_kind) = f.want_kind {
            if tx.kind != want_kind {
                return false;
            }
        }
        if !f.category_id.is_empty()
            && tx.category_id != f.category_id
            && tx.from_id != f.category_id
            && tx.to_id != f.category_id
        {
            return false;
        }
        if !f.account.is_empty() && tx.account != f.account {
            return false;
        }
        if !f.from.is_empty() && tx.day_key.as_str() < f.from {
            return false;
        }
        if !f.to.is_empty() && tx.day_key.as_str() > f.to {
            return false;
        }
        if !f.tags.is_empty() {
            for want in f.tags {
                if !tx.tags.iter().any(|t| t == want) {
                    return false;
                }
            }
        }
        if !f.query_lower.is_empty() && !tx.search_haystack.contains(f.query_lower.as_str()) {
            return false;
        }
        true
    }

    /// Single-pass Activity search, filtering, totals, and paginated day-grouping.
    pub fn query_activity(&self, args: &JsonValue) -> JsonValue {
        let query_lower = args.get_str("query").unwrap_or("").trim().to_lowercase();
        let want_kind = match args.get_str("type").unwrap_or("all") {
            "expense" => Some(TxKind::Expense),
            "income" => Some(TxKind::Income),
            "transfer" => Some(TxKind::Transfer),
            "system" => Some(TxKind::System),
            _ => None,
        };
        let category_id = args.get_str("categoryId").unwrap_or("");
        let account = args.get_str("account").unwrap_or("");
        let from = args.get_str("from").unwrap_or("");
        let to = args.get_str("to").unwrap_or("");
        let show_system = args.get_bool("showSystem");
        let limit = args
            .get_f64("limit")
            .map(|l| l.max(0.0) as usize)
            .unwrap_or(60);
        let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
        let tags: Vec<String> = args
            .get_array("tags")
            .map(|a| a.iter().filter_map(|v| v.as_string_loose()).collect())
            .unwrap_or_default();

        let filter = ActivityFilter {
            query_lower: &query_lower,
            want_kind,
            category_id,
            account,
            from,
            to,
            show_system,
            tags: &tags,
        };

        let mut total_count: usize = 0;
        let mut spent = 0.0_f64;
        let mut income = 0.0_f64;

        struct DayGroup {
            key: String,
            net: f64,
            items: Vec<JsonValue>,
        }
        let mut groups: Vec<DayGroup> = Vec::new();
        let mut collected: usize = 0;

        for tx in &self.transactions {
            if !self.matches_activity(tx, &filter) {
                continue;
            }
            total_count += 1;
            if tx.is_spending {
                spent += tx.amount;
            } else if tx.is_income {
                income += tx.amount;
            }
            if collected < limit {
                collected += 1;
                let net_delta = if tx.is_spending {
                    -tx.amount
                } else if tx.is_income {
                    tx.amount
                } else {
                    0.0
                };
                if groups.last().map(|g| g.key.as_str()) == Some(tx.day_key.as_str()) {
                    let g = groups.last_mut().unwrap();
                    g.items.push(tx.raw.clone());
                    g.net += net_delta;
                } else {
                    groups.push(DayGroup {
                        key: tx.day_key.clone(),
                        net: net_delta,
                        items: vec![tx.raw.clone()],
                    });
                }
            }
        }

        let groups_json: Vec<JsonValue> = groups
            .into_iter()
            .map(|g| {
                let label = relative_day_label(&g.key, now_ms);
                JsonObj::with_capacity(4)
                    .field("key", g.key)
                    .field("label", label)
                    .field("net", round_money(g.net))
                    .field("items", JsonValue::Array(g.items))
                    .build()
            })
            .collect();

        JsonObj::with_capacity(6)
            .field("totalCount", total_count)
            .field("totalAll", self.transactions.len())
            .field("spent", spent)
            .field("income", income)
            .field("groups", JsonValue::Array(groups_json))
            .field(
                "accounts",
                JsonValue::Array(
                    self.accounts
                        .iter()
                        .map(|a| JsonValue::Str(a.clone()))
                        .collect(),
                ),
            )
            .build()
    }

    pub fn export_filtered_csv(&self, args: &JsonValue) -> String {
        let query_lower = args.get_str("query").unwrap_or("").trim().to_lowercase();
        let want_kind = match args.get_str("type").unwrap_or("all") {
            "expense" => Some(TxKind::Expense),
            "income" => Some(TxKind::Income),
            "transfer" => Some(TxKind::Transfer),
            "system" => Some(TxKind::System),
            _ => None,
        };
        let category_id = args.get_str("categoryId").unwrap_or("");
        let account = args.get_str("account").unwrap_or("");
        let from = args.get_str("from").unwrap_or("");
        let to = args.get_str("to").unwrap_or("");
        let show_system = args.get_bool("showSystem");
        let tags: Vec<String> = args
            .get_array("tags")
            .map(|a| a.iter().filter_map(|v| v.as_string_loose()).collect())
            .unwrap_or_default();

        let filter = ActivityFilter {
            query_lower: &query_lower,
            want_kind,
            category_id,
            account,
            from,
            to,
            show_system,
            tags: &tags,
        };

        let mut out = String::with_capacity(256);
        out.push_str("Date,Description,Category,Amount,Type,Recurring,Tags,Account");
        let mut num_buf = String::with_capacity(24);
        let mut tags_buf = String::with_capacity(32);

        for tx in &self.transactions {
            if tx.kind == TxKind::System || !self.matches_activity(tx, &filter) {
                continue;
            }
            out.push('\n');
            write_csv_cell(&tx.day_key, &mut out);
            out.push(',');
            write_csv_cell(tx.raw.get_str("description").unwrap_or(""), &mut out);
            out.push(',');
            write_csv_cell(&tx.category_name, &mut out);
            out.push(',');
            num_buf.clear();
            format_js_f64(tx.amount, &mut num_buf);
            write_csv_cell(&num_buf, &mut out);
            out.push(',');
            let type_str = match tx.kind {
                TxKind::Income => "income",
                TxKind::Transfer => "transfer",
                TxKind::System => "system",
                TxKind::Expense => "expense",
            };
            write_csv_cell(type_str, &mut out);
            out.push(',');
            write_csv_cell(
                tx.raw
                    .get_str("recurring")
                    .filter(|s| !s.is_empty())
                    .unwrap_or("none"),
                &mut out,
            );
            out.push(',');
            tags_buf.clear();
            for (i, tg) in tx.tags.iter().enumerate() {
                if i > 0 {
                    tags_buf.push(' ');
                }
                tags_buf.push_str(tg);
            }
            write_csv_cell(&tags_buf, &mut out);
            out.push(',');
            write_csv_cell(&tx.account, &mut out);
        }
        out
    }

    pub fn category_detail(&self, category_id: &str, now_ms: f64, limit: usize) -> JsonValue {
        let (ny, nm) = utc_ms_to_local(now_ms)
            .map(|p| (p.year, p.month))
            .unwrap_or((1970, 1));
        let mut month_spent = 0.0_f64;
        let mut total_count: usize = 0;
        let mut recent = Vec::with_capacity(limit);

        for tx in &self.transactions {
            if tx.category_id != category_id {
                continue;
            }
            total_count += 1;
            if tx.is_spending && tx.has_valid_date && tx.local_year == ny && tx.local_month == nm {
                month_spent += tx.amount;
            }
            if recent.len() < limit {
                recent.push(tx.raw.clone());
            }
        }
        JsonObj::with_capacity(3)
            .field("monthSpent", round_money(month_spent))
            .field("totalCount", total_count)
            .field("recent", JsonValue::Array(recent))
            .build()
    }
}

struct ActivityFilter<'a> {
    query_lower: &'a String,
    want_kind: Option<TxKind>,
    category_id: &'a str,
    account: &'a str,
    from: &'a str,
    to: &'a str,
    show_system: bool,
    tags: &'a [String],
}

#[inline]
fn push_lower(out: &mut String, s: &str) {
    if s.is_ascii() {
        for &b in s.as_bytes() {
            out.push(b.to_ascii_lowercase() as char);
        }
    } else {
        for ch in s.chars() {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
        }
    }
}

// ---- WASM entry points ----

pub fn wasm_engine_sync(state: JsonValue) -> Result<JsonValue, String> {
    Ok(ENGINE.with(|cell| cell.borrow_mut().sync(&state)))
}

pub fn wasm_engine_home(now_ms: f64) -> JsonValue {
    ENGINE.with(|cell| cell.borrow().home_dashboard(now_ms))
}

pub fn wasm_engine_insights(month_ms: f64, now_ms: f64, range: i32) -> JsonValue {
    ENGINE.with(|cell| cell.borrow().insights_bundle(month_ms, now_ms, range))
}

pub fn wasm_engine_query_activity(args: JsonValue) -> Result<JsonValue, String> {
    Ok(ENGINE.with(|cell| cell.borrow().query_activity(&args)))
}

pub fn wasm_engine_export_filtered_csv(args: JsonValue) -> Result<String, String> {
    Ok(ENGINE.with(|cell| cell.borrow().export_filtered_csv(&args)))
}

pub fn wasm_engine_category_detail(args: JsonValue) -> Result<JsonValue, String> {
    let cid = args.get_str("categoryId").unwrap_or("");
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    let limit = args.get_f64("limit").map(|l| l.max(0.0) as usize).unwrap_or(8);
    Ok(ENGINE.with(|cell| cell.borrow().category_detail(cid, now_ms, limit)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::analytics::{
        account_spending, cash_flow, category_spending, daily_series, heatmap, insights_for,
        merchant_spending, month_comparison, monthly_history, overview,
    };
    use crate::dates::{clear_tz_cache, format_iso_utc};
    use crate::host::{set_test_tz, TestTz};
    use std::time::Instant;

    fn make_large_state(n: usize) -> (JsonValue, f64) {
        set_test_tz(TestTz::AmericaToronto);
        clear_tz_cache();
        let now_ms = local_to_utc_ms(2026, 11, 15, 12, 0, 0, 0);
        let cycle_start = format_iso_utc(local_to_utc_ms(2026, 11, 8, 0, 0, 0, 0));
        let cats = vec![
            JsonObj::new().field("id", "1").field("name", "Grocery").field("limit", 120).field("balance", 45).field("icon", "apple").field("frequency", "weekly").field("pinned", true).field("order", 0).build(),
            JsonObj::new().field("id", "2").field("name", "Coffee").field("limit", 35).field("balance", 12).field("icon", "coffee").field("frequency", "weekly").field("order", 1).build(),
            JsonObj::new().field("id", "3").field("name", "Rent").field("limit", 1800).field("balance", 1800).field("icon", "home").field("frequency", "monthly").field("order", 2).build(),
            JsonObj::new().field("id", "4").field("name", "Shopping").field("limit", 80).field("balance", 60).field("icon", "shopping-bag").field("frequency", "weekly").field("order", 3).build(),
        ];
        let merchants = ["Tim Hortons", "Costco", "Loblaws", "Starbucks", "Amazon", "Metro", "Shell", "Uber Eats"];
        let accounts = ["Amex Cobalt", "Neo", "TD Visa", ""];
        let mut txs = Vec::with_capacity(n);
        for i in 0..n {
            let days_ago = (i % 180) as i32;
            let ts = add_days(now_ms, -days_ago);
            let is_inc = i % 25 == 0;
            let cat_i = i % 4;
            let cat_id = if is_inc {
                if i % 50 == 0 { "income" } else { "1" }
            } else {
                ["1", "2", "3", "4"][cat_i]
            };
            let cat_name = if is_inc && i % 50 == 0 {
                "Income"
            } else {
                ["Grocery", "Coffee", "Rent", "Shopping"][cat_i]
            };
            let mut obj = JsonObj::with_capacity(10)
                .field("id", format!("tx_{}", i))
                .field("date", format_iso_utc(ts))
                .field("amount", if is_inc { 500.0 } else { ((i % 73) as f64) + 3.25 })
                .field("description", if is_inc { "Payroll" } else { merchants[i % merchants.len()] })
                .field("categoryId", cat_id)
                .field("categoryName", cat_name)
                .field("type", if is_inc { "income" } else { "expense" })
                .field("recurring", if i == 0 { "weekly" } else { "none" })
                .field("tags", JsonValue::Array(vec![JsonValue::Str(if i % 2 == 0 { "food".into() } else { "fun".into() })]));
            let acc = accounts[i % accounts.len()];
            if !acc.is_empty() {
                obj = obj.field("account", acc);
            }
            txs.push(obj.build());
        }
        let bills = vec![
            JsonObj::new().field("id", "b1").field("name", "Hydro").field("amount", 95).field("dueDay", 17).build(),
            JsonObj::new().field("id", "b2").field("name", "Internet").field("amount", 70).field("dueDay", 28).build(),
        ];
        let subs = vec![
            JsonObj::new().field("id", "s1").field("name", "Spotify").field("amount", 11.99).field("active", true).field("nextDue", "2026-11-18").build(),
        ];
        let state = JsonObj::new()
            .field("categories", JsonValue::Array(cats))
            .field("transactions", JsonValue::Array(txs))
            .field("bills", JsonValue::Array(bills))
            .field("subscriptions", JsonValue::Array(subs))
            .field("cycleStartDate", cycle_start)
            .build();
        (state, now_ms)
    }

    #[test]
    fn engine_matches_stateless_analytics_100_percent() {
        let (state, now_ms) = make_large_state(240);
        let cats = state.get_array("categories").unwrap();
        let txs = state.get_array("transactions").unwrap();
        let bills = state.get_array("bills").unwrap();
        let cycle_start = state.get_str("cycleStartDate").unwrap();

        let mut eng = EngineState::default();
        eng.sync(&state);

        // Compare Home dashboard
        let home = eng.home_dashboard(now_ms);
        let exp_ov = overview(cats, txs, bills, cycle_start, now_ms);
        assert_eq!(home.get("overview").unwrap(), &exp_ov);
        assert_eq!(home.get("flow").unwrap(), &cash_flow(txs, now_ms));

        // Compare Insights bundle
        let ins = eng.insights_bundle(now_ms, now_ms, 14);
        assert_eq!(ins.get("flow").unwrap(), &cash_flow(txs, now_ms));
        assert_eq!(
            ins.get("prevFlow").unwrap(),
            &cash_flow(txs, shift_month(now_ms, -1))
        );
        assert_eq!(
            ins.get_array("spending").unwrap(),
            category_spending(txs, cats, now_ms).as_slice()
        );
        assert_eq!(
            ins.get_array("merchants").unwrap(),
            merchant_spending(txs, now_ms, 10).as_slice()
        );
        assert_eq!(
            ins.get_array("accounts").unwrap(),
            account_spending(txs, now_ms).as_slice()
        );
        assert_eq!(ins.get("series").unwrap(), &daily_series(txs, now_ms, 14));
        assert_eq!(
            ins.get("comparison").unwrap(),
            &month_comparison(txs, cats, now_ms)
        );
        assert_eq!(ins.get("heatmap").unwrap(), &heatmap(txs, now_ms));
        assert_eq!(
            ins.get_array("notes").unwrap(),
            insights_for(cats, txs, now_ms, now_ms).as_slice()
        );
        assert_eq!(
            ins.get_array("history").unwrap(),
            monthly_history(txs, 6).as_slice()
        );
    }

    #[test]
    fn benchmark_10000_transactions_single_pass() {
        let (state, now_ms) = make_large_state(10_000);
        let mut eng = EngineState::default();
        let t_sync = Instant::now();
        let meta = eng.sync(&state);
        let sync_ms = t_sync.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(meta.get_num("txCount"), 10_000.0);

        let t_home = Instant::now();
        let home = eng.home_dashboard(now_ms);
        let home_ms = t_home.elapsed().as_secs_f64() * 1000.0;
        assert!(home.get("overview").unwrap().get_num("monthSpent") > 0.0);

        let t_ins = Instant::now();
        let ins = eng.insights_bundle(now_ms, now_ms, 30);
        let ins_ms = t_ins.elapsed().as_secs_f64() * 1000.0;
        assert!(!ins.get_array("spending").unwrap().is_empty());

        let t_act = Instant::now();
        let act = eng.query_activity(
            &JsonObj::new()
                .field("query", "tim")
                .field("type", "expense")
                .field("limit", 60)
                .field("nowMs", now_ms)
                .build(),
        );
        let act_ms = t_act.elapsed().as_secs_f64() * 1000.0;
        assert!(act.get_num("totalCount") > 1000.0);
        assert!(!act.get_array("groups").unwrap().is_empty());

        println!(
            "10,000-tx benchmark -> sync: {:.2}ms | home: {:.2}ms | insights: {:.2}ms | activity-search: {:.2}ms",
            sync_ms, home_ms, ins_ms, act_ms
        );
    }

    #[test]
    fn engine_activity_filters_csv_and_category_detail() {
        let (state, now_ms) = make_large_state(120);
        let mut eng = EngineState::default();
        eng.sync(&state);

        let filter = JsonObj::new()
            .field("query", "tim")
            .field("type", "expense")
            .field("account", "Amex Cobalt")
            .field("tags", JsonValue::Array(vec![JsonValue::Str("food".into())]))
            .field("limit", 10)
            .field("nowMs", now_ms)
            .build();
        let res = eng.query_activity(&filter);
        let cnt = res.get_num("totalCount") as usize;
        assert!(cnt > 0);
        let csv = eng.export_filtered_csv(&filter);
        assert_eq!(csv.lines().count(), cnt + 1); // header + filtered rows

        let detail = eng.category_detail("1", now_ms, 5);
        assert!(detail.get_num("monthSpent") > 0.0);
        assert_eq!(detail.get_array("recent").unwrap().len(), 5);
    }
}
