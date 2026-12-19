//! Financial planning, forecasting, trend analytics, and pattern detection.
//!
//! Powered by Rust/WASM for sub-millisecond execution on 5,000+ transactions:
//! - Debt payoff simulator (Snowball vs Avalanche with rollover & payoff curve)
//! - 6-month Cashflow & Net Worth trend + 3-month projection
//! - Recurring charge & duplicate transaction detector
//! - Interactive Bill, Subscription & Payday forecast calendar

use crate::analytics::merchant_key_of_str;
use crate::dates::{
    civil_from_days, days_from_civil, days_in_month_ymd, format_day_key, normalize_ym0,
    parse_day_key_parts, utc_ms_to_local, weekday_from_days,
};
use crate::engine::with_engine;
use crate::json::{JsonObj, JsonValue};
use crate::money::round_money;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

const MONTH_SHORT: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

// =========================================================================
// 1. Schedule date stepping (weekly / biweekly / monthly / yearly)
// =========================================================================

pub fn advance_schedule_date(day_key: &str, frequency: &str) -> String {
    let Some((y, m, d)) = parse_day_key_parts(day_key) else {
        return day_key.to_owned();
    };
    match frequency {
        "weekly" => {
            let (ny, nm, nd) = civil_from_days(days_from_civil(y, m, d) + 7);
            format_day_key(ny, nm, nd)
        }
        "biweekly" => {
            let (ny, nm, nd) = civil_from_days(days_from_civil(y, m, d) + 14);
            format_day_key(ny, nm, nd)
        }
        "yearly" => {
            let ny = y + 1;
            let nd = d.min(days_in_month_ymd(ny, m));
            format_day_key(ny, m, nd)
        }
        _ => {
            // monthly
            let (ny, nm) = normalize_ym0(y, (m as i32) - 1 + 1);
            let nd = d.min(days_in_month_ymd(ny, nm));
            format_day_key(ny, nm, nd)
        }
    }
}

pub fn wasm_advance_schedule(args: JsonValue) -> Result<String, String> {
    let key = args.get_str("dayKey").unwrap_or("");
    let freq = args.get_str("frequency").unwrap_or("monthly");
    Ok(advance_schedule_date(key, freq))
}

// =========================================================================
// 2. Debt Payoff Planner (Avalanche vs Snowball)
// =========================================================================

#[derive(Clone)]
struct DebtItem {
    id: String,
    name: String,
    balance: f64,
    apr: f64,
    min_payment: f64,
    estimated_min: bool,
}

struct SimResult {
    months: usize,
    total_interest: f64,
    total_paid: f64,
    never_paid_off: bool,
    payoff_order: Vec<(String, String, usize, f64)>,
    points: Vec<(usize, f64)>,
}

fn simulate_debts(debts: &[DebtItem], extra_monthly: f64, snowball: bool) -> SimResult {
    if debts.is_empty() {
        return SimResult {
            months: 0,
            total_interest: 0.0,
            total_paid: 0.0,
            never_paid_off: false,
            payoff_order: Vec::new(),
            points: vec![(0, 0.0)],
        };
    }

    let mut order: Vec<usize> = (0..debts.len()).collect();
    order.sort_by(|&a, &b| {
        if snowball {
            debts[a]
                .balance
                .partial_cmp(&debts[b].balance)
                .unwrap_or(Ordering::Equal)
                .then_with(|| {
                    debts[b]
                        .apr
                        .partial_cmp(&debts[a].apr)
                        .unwrap_or(Ordering::Equal)
                })
                .then_with(|| debts[a].id.cmp(&debts[b].id))
        } else {
            debts[b]
                .apr
                .partial_cmp(&debts[a].apr)
                .unwrap_or(Ordering::Equal)
                .then_with(|| {
                    debts[a]
                        .balance
                        .partial_cmp(&debts[b].balance)
                        .unwrap_or(Ordering::Equal)
                })
                .then_with(|| debts[a].id.cmp(&debts[b].id))
        }
    });

    let mut balances: Vec<f64> = debts.iter().map(|d| d.balance).collect();
    let mut paid_off_month: Vec<Option<usize>> = vec![None; debts.len()];
    let mut debt_interest: Vec<f64> = vec![0.0; debts.len()];

    let total_min_budget: f64 = debts.iter().map(|d| d.min_payment).sum();
    let monthly_budget = (total_min_budget + extra_monthly.max(0.0)).max(0.0);

    let initial_total: f64 = balances.iter().sum();
    let mut raw_points: Vec<(usize, f64)> = vec![(0, round_money(initial_total))];
    let mut total_interest = 0.0;
    let mut total_paid = 0.0;
    let mut months = 0usize;

    const MAX_MONTHS: usize = 360;

    for m in 1..=MAX_MONTHS {
        months = m;

        // 1. Accrue monthly interest on active debts.
        for i in 0..debts.len() {
            if balances[i] <= 0.005 {
                continue;
            }
            let r = debts[i].apr.max(0.0) / 100.0 / 12.0;
            let intr = round_money(balances[i] * r);
            balances[i] = round_money(balances[i] + intr);
            debt_interest[i] = round_money(debt_interest[i] + intr);
            total_interest = round_money(total_interest + intr);
        }

        // 2. Pay minimum on every active debt out of monthly_budget.
        let mut pool = monthly_budget;
        for i in 0..debts.len() {
            if balances[i] <= 0.005 || pool <= 0.005 {
                continue;
            }
            let pay = debts[i].min_payment.min(balances[i]).min(pool);
            let pay = round_money(pay);
            balances[i] = round_money((balances[i] - pay).max(0.0));
            pool = round_money((pool - pay).max(0.0));
            total_paid = round_money(total_paid + pay);
        }

        // 3. Roll extra + freed minimums into priority target(s).
        for &idx in &order {
            if pool <= 0.005 {
                break;
            }
            if balances[idx] <= 0.005 {
                continue;
            }
            let pay = round_money(balances[idx].min(pool));
            balances[idx] = round_money((balances[idx] - pay).max(0.0));
            pool = round_money((pool - pay).max(0.0));
            total_paid = round_money(total_paid + pay);
        }

        // 4. Mark debts cleared this month.
        let mut rem_total = 0.0;
        for i in 0..debts.len() {
            if balances[i] <= 0.005 {
                balances[i] = 0.0;
                if paid_off_month[i].is_none() {
                    paid_off_month[i] = Some(m);
                }
            } else {
                rem_total += balances[i];
            }
        }

        raw_points.push((m, round_money(rem_total)));
        if rem_total <= 0.005 {
            break;
        }
    }

    let remaining: f64 = balances.iter().sum();
    let never_paid_off = remaining > 0.01;

    // Downsample curve points to <= 36 points while always keeping first and last.
    let points = if raw_points.len() <= 36 {
        raw_points
    } else {
        let mut sampled = Vec::with_capacity(36);
        let last_idx = raw_points.len() - 1;
        for k in 0..35 {
            let idx = (k * last_idx) / 35;
            sampled.push(raw_points[idx]);
        }
        sampled.push(raw_points[last_idx]);
        sampled
    };

    let mut payoff_order: Vec<(String, String, usize, f64)> = order
        .iter()
        .map(|&i| {
            (
                debts[i].id.clone(),
                debts[i].name.clone(),
                paid_off_month[i].unwrap_or(MAX_MONTHS),
                round_money(debt_interest[i]),
            )
        })
        .collect();
    payoff_order.sort_by_key(|x| x.2);

    SimResult {
        months,
        total_interest: round_money(total_interest),
        total_paid: round_money(total_paid),
        never_paid_off,
        payoff_order,
        points,
    }
}

fn sim_to_json(sim: &SimResult) -> JsonValue {
    let order_arr: Vec<JsonValue> = sim
        .payoff_order
        .iter()
        .map(|(id, name, months, intr)| {
            JsonObj::with_capacity(4)
                .field("id", id.as_str())
                .field("name", name.as_str())
                .field("months", *months)
                .field("interest", *intr)
                .build()
        })
        .collect();
    let pts_arr: Vec<JsonValue> = sim
        .points
        .iter()
        .map(|(m, bal)| {
            JsonObj::with_capacity(2)
                .field("month", *m)
                .field("balance", *bal)
                .build()
        })
        .collect();
    JsonObj::with_capacity(6)
        .field("months", sim.months)
        .field("totalInterest", sim.total_interest)
        .field("totalPaid", sim.total_paid)
        .field("neverPaidOff", sim.never_paid_off)
        .field("payoffOrder", JsonValue::Array(order_arr))
        .field("points", JsonValue::Array(pts_arr))
        .build()
}

pub fn debt_payoff_plan(debts_raw: &[JsonValue], extra_monthly: f64) -> JsonValue {
    let mut debts: Vec<DebtItem> = Vec::new();
    let mut any_estimated = false;
    for d in debts_raw {
        let bal = d
            .get("balance")
            .or_else(|| d.get("amount"))
            .and_then(|v| v.as_num_loose())
            .filter(|n| n.is_finite())
            .unwrap_or(0.0);
        if bal <= 0.005 {
            continue;
        }
        let apr = d
            .get("apr")
            .and_then(|v| v.as_num_loose())
            .filter(|n| n.is_finite() && *n >= 0.0)
            .unwrap_or(0.0)
            .min(100.0);
        let raw_min = d
            .get("minPayment")
            .and_then(|v| v.as_num_loose())
            .filter(|n| n.is_finite() && *n > 0.0)
            .unwrap_or(0.0);
        let estimated_min = raw_min <= 0.0;
        if estimated_min {
            any_estimated = true;
        }
        let min_payment = if estimated_min {
            round_money((bal * 0.02).max(25.0).min(bal))
        } else {
            round_money(raw_min)
        };
        debts.push(DebtItem {
            id: d.get_string_loose("id").unwrap_or_default(),
            name: d.get_str("name").unwrap_or("Debt").to_owned(),
            balance: round_money(bal),
            apr,
            min_payment,
            estimated_min,
        });
    }

    let extra = if extra_monthly.is_finite() && extra_monthly > 0.0 {
        round_money(extra_monthly)
    } else {
        0.0
    };
    let total_debt = round_money(debts.iter().map(|d| d.balance).sum());
    let total_min = round_money(debts.iter().map(|d| d.min_payment).sum());
    let av = simulate_debts(&debts, extra, false);
    let sb = simulate_debts(&debts, extra, true);
    let interest_saved = round_money((sb.total_interest - av.total_interest).max(0.0));
    let months_saved = sb.months.saturating_sub(av.months);
    let recommended = if av.total_interest + 1.0 < sb.total_interest {
        "avalanche"
    } else {
        "snowball"
    };

    let debts_meta: Vec<JsonValue> = debts
        .iter()
        .map(|d| {
            JsonObj::with_capacity(6)
                .field("id", d.id.as_str())
                .field("name", d.name.as_str())
                .field("balance", d.balance)
                .field("apr", d.apr)
                .field("minPayment", d.min_payment)
                .field("estimatedMin", d.estimated_min)
                .build()
        })
        .collect();

    JsonObj::with_capacity(10)
        .field("totalDebt", total_debt)
        .field("totalMinMonthly", total_min)
        .field("totalMonthlyBudget", round_money(total_min + extra))
        .field("extraMonthly", extra)
        .field("hasEstimatedMin", any_estimated)
        .field("avalanche", sim_to_json(&av))
        .field("snowball", sim_to_json(&sb))
        .field("interestSaved", interest_saved)
        .field("monthsSaved", months_saved)
        .field("recommended", recommended)
        .field("debts", JsonValue::Array(debts_meta))
        .build()
}

pub fn wasm_debt_payoff_plan(args: JsonValue) -> Result<JsonValue, String> {
    let debts = args.get_array("debts").unwrap_or(&[]);
    let extra = args.get_f64("extraMonthly").unwrap_or(0.0);
    Ok(debt_payoff_plan(debts, extra))
}

// =========================================================================
// 3. 6-Month Cashflow & Net Worth Trend (+ 3-Month Projection)
// =========================================================================

pub fn wasm_engine_cashflow_trend(args: JsonValue) -> Result<JsonValue, String> {
    let months_count = (args.get_f64("months").unwrap_or(6.0) as i32).clamp(2, 12) as usize;
    let now_ms = args.get_f64("nowMs").unwrap_or_else(crate::host::now_ms);
    let nw_items = args.get_array("netWorth").unwrap_or(&[]);

    let mut current_assets = 0.0;
    let mut current_debts = 0.0;
    for item in nw_items {
        let amt = item.get_f64("amount").unwrap_or(0.0);
        if item.get_str("type") == Some("liability") {
            current_debts += amt;
        } else {
            current_assets += amt;
        }
    }
    let current_nw = round_money(current_assets - current_debts);

    let local = utc_ms_to_local(now_ms).ok_or_else(|| "Invalid nowMs".to_owned())?;
    let cur_y = local.year;
    let cur_m0 = (local.month as i32) - 1;

    // Build chronological month slots [oldest .. current].
    let mut slots: Vec<(i32, u32)> = Vec::with_capacity(months_count);
    for i in (0..months_count).rev() {
        let (y, m1) = normalize_ym0(cur_y, cur_m0 - (i as i32));
        slots.push((y, m1));
    }

    let mut incoming = vec![0.0f64; months_count];
    let mut spent = vec![0.0f64; months_count];

    with_engine(|eng| {
        for tx in &eng.transactions {
            if !tx.has_valid_date {
                continue;
            }
            if let Some(pos) = slots
                .iter()
                .position(|&(y, m1)| y == tx.local_year && m1 == tx.local_month)
            {
                if tx.is_spending {
                    spent[pos] += tx.amount;
                } else if tx.is_income {
                    incoming[pos] += tx.amount;
                }
            }
        }
    });

    // Reconstruct historical net worth working backward from current_nw.
    let mut nw_series = vec![0.0f64; months_count];
    let mut running = current_nw;
    for i in (0..months_count).rev() {
        nw_series[i] = round_money(running);
        let net = incoming[i] - spent[i];
        running -= net;
    }

    // Trailing average monthly net over active months (up to last 3 active).
    let active_nets: Vec<f64> = (0..months_count)
        .filter(|&i| incoming[i] > 0.0 || spent[i] > 0.0)
        .map(|i| incoming[i] - spent[i])
        .collect();
    let tail_start = active_nets.len().saturating_sub(3);
    let tail = &active_nets[tail_start..];
    let avg_monthly_net = if tail.is_empty() {
        0.0
    } else {
        round_money(tail.iter().sum::<f64>() / (tail.len() as f64))
    };

    let mut months_json = Vec::with_capacity(months_count);
    for i in 0..months_count {
        let (y, m1) = slots[i];
        let inc = round_money(incoming[i]);
        let sp = round_money(spent[i]);
        let net = round_money(inc - sp);
        let rate = if inc > 0.0 {
            Some(round_money((net / inc) * 100.0))
        } else {
            None
        };
        let label = MONTH_SHORT[(m1 as usize).saturating_sub(1).min(11)];
        let mut obj = JsonObj::with_capacity(8)
            .field("year", y)
            .field("month", (m1 as i32) - 1)
            .field("label", label)
            .field("incoming", inc)
            .field("spent", sp)
            .field("net", net)
            .field("netWorth", nw_series[i]);
        if let Some(r) = rate {
            obj = obj.field("savingsRate", r);
        } else {
            obj = obj.field("savingsRate", JsonValue::Null);
        }
        months_json.push(obj.build());
    }

    // 3-month projected net worth.
    let mut projected_json = Vec::with_capacity(3);
    for step in 1..=3 {
        let (py, pm1) = normalize_ym0(cur_y, cur_m0 + step);
        let label = MONTH_SHORT[(pm1 as usize).saturating_sub(1).min(11)];
        let proj_nw = round_money(current_nw + avg_monthly_net * (step as f64));
        projected_json.push(
            JsonObj::with_capacity(4)
                .field("year", py)
                .field("month", (pm1 as i32) - 1)
                .field("label", label)
                .field("netWorth", proj_nw)
                .build(),
        );
    }

    let proj_3m = round_money(current_nw + avg_monthly_net * 3.0);

    Ok(JsonObj::with_capacity(7)
        .field("months", JsonValue::Array(months_json))
        .field("projected", JsonValue::Array(projected_json))
        .field("currentNetWorth", current_nw)
        .field("currentAssets", round_money(current_assets))
        .field("currentDebts", round_money(current_debts))
        .field("avgMonthlyNet", avg_monthly_net)
        .field("projectedNetWorth3m", proj_3m)
        .build())
}

// =========================================================================
// 4. Rust Recurring Charge & Duplicate Transaction Detector
// =========================================================================

pub fn wasm_engine_detect_patterns(args: JsonValue) -> Result<JsonValue, String> {
    let now_ms = args.get_f64("nowMs").unwrap_or_else(crate::host::now_ms);
    let now_local = utc_ms_to_local(now_ms).ok_or_else(|| "Invalid nowMs".to_owned())?;
    let today_days = days_from_civil(now_local.year, now_local.month, now_local.day);

    let (duplicates_json, recurring_json) = with_engine(|eng| {
        // Tracked merchant keys from active subscriptions and bills.
        let mut tracked: HashSet<String> = HashSet::new();
        for s in &eng.subscriptions {
            if s.get_bool_opt("active") != Some(false) {
                if let Some(name) = s.get_str("name") {
                    let k = merchant_key_of_str(name);
                    if !k.is_empty() {
                        tracked.insert(k);
                    }
                }
            }
        }
        for b in &eng.bills {
            if let Some(name) = b.get_str("name") {
                let k = merchant_key_of_str(name);
                if !k.is_empty() {
                    tracked.insert(k);
                }
            }
        }

        // Single pass grouping for duplicates and recurring detection.
        // Key for duplicate check: (merchant_key, cents).
        let mut dup_buckets: HashMap<(String, i64), Vec<usize>> = HashMap::new();
        // Key for recurring check: merchant_key (expenses only, last 120 days).
        let mut rec_buckets: HashMap<String, Vec<usize>> = HashMap::new();

        for (idx, tx) in eng.transactions.iter().enumerate() {
            if !tx.has_valid_date || tx.amount <= 0.0 {
                continue;
            }
            if !tx.is_spending && !tx.is_income {
                continue;
            }
            if tx.raw.get_bool("isSplit") {
                continue;
            }
            if tx.merchant_key.is_empty() {
                continue;
            }

            let cents = (tx.amount * 100.0).round() as i64;
            dup_buckets
                .entry((tx.merchant_key.clone(), cents))
                .or_default()
                .push(idx);

            if tx.is_spending && (today_days - tx.local_days) <= 120 {
                rec_buckets
                    .entry(tx.merchant_key.clone())
                    .or_default()
                    .push(idx);
            }
        }

        // Extract duplicate pairs within 48 hours.
        let mut dups: Vec<(f64, JsonValue)> = Vec::new();
        for (_, indices) in &dup_buckets {
            if indices.len() < 2 {
                continue;
            }
            // Engine transactions are sorted newest-first.
            for win in indices.windows(2) {
                let a = &eng.transactions[win[0]];
                let b = &eng.transactions[win[1]];
                let diff_ms = (a.ts_ms - b.ts_ms).abs();
                if diff_ms <= 48.0 * 3_600_000.0 {
                    let hours = round_money(diff_ms / 3_600_000.0);
                    let id_a = a.raw.get_string_loose("id").unwrap_or_default();
                    let id_b = b.raw.get_string_loose("id").unwrap_or_default();
                    let date_a = a.raw.get_str("date").unwrap_or("");
                    let date_b = b.raw.get_str("date").unwrap_or("");
                    let obj = JsonObj::with_capacity(9)
                        .field("idA", id_a)
                        .field("idB", id_b)
                        .field("description", a.desc_trimmed.as_str())
                        .field("amount", round_money(a.amount))
                        .field("dateA", date_a)
                        .field("dateB", date_b)
                        .field("dayA", a.day_key.as_str())
                        .field("dayB", b.day_key.as_str())
                        .field("hoursApart", hours)
                        .field("categoryId", a.category_id.as_str())
                        .build();
                    dups.push((a.ts_ms, obj));
                }
            }
        }
        dups.sort_by(|x, y| y.0.partial_cmp(&x.0).unwrap_or(Ordering::Equal));
        dups.truncate(20);
        let duplicates_json: Vec<JsonValue> = dups.into_iter().map(|(_, v)| v).collect();

        // Extract untracked recurring charges.
        let mut recs: Vec<(f64, JsonValue)> = Vec::new();
        for (key, indices) in &rec_buckets {
            if indices.len() < 2 || tracked.contains(key) {
                continue;
            }
            let mut min_amt = f64::INFINITY;
            let mut max_amt = 0.0f64;
            let mut sum_amt = 0.0f64;
            let mut days: Vec<i64> = Vec::with_capacity(indices.len());
            for &i in indices {
                let t = &eng.transactions[i];
                min_amt = min_amt.min(t.amount);
                max_amt = max_amt.max(t.amount);
                sum_amt += t.amount;
                days.push(t.local_days);
            }
            // Require reasonably consistent amount (±15% + $1 tolerance).
            if max_amt > min_amt * 1.15 + 1.0 {
                continue;
            }
            days.sort_unstable();
            let mut gaps: Vec<i64> = Vec::new();
            for w in days.windows(2) {
                let g = w[1] - w[0];
                if g >= 4 {
                    gaps.push(g);
                }
            }
            if gaps.is_empty() {
                continue;
            }
            gaps.sort_unstable();
            let median_gap = gaps[gaps.len() / 2];
            let (cadence, mult) = if (5..=9).contains(&median_gap) {
                ("weekly", 52.0 / 12.0)
            } else if (12..=17).contains(&median_gap) {
                ("biweekly", 26.0 / 12.0)
            } else if (25..=35).contains(&median_gap) {
                ("monthly", 1.0)
            } else {
                continue;
            };

            let avg_amt = round_money(sum_amt / (indices.len() as f64));
            let est_monthly = round_money(avg_amt * mult);
            let latest = &eng.transactions[indices[0]];
            let next_day = advance_schedule_date(&latest.day_key, cadence);

            let obj = JsonObj::with_capacity(9)
                .field("key", key.as_str())
                .field("name", latest.desc_trimmed.as_str())
                .field("amount", avg_amt)
                .field("cadence", cadence)
                .field("occurrences", indices.len())
                .field("lastDayKey", latest.day_key.as_str())
                .field("nextEstimatedDay", next_day)
                .field("categoryId", latest.category_id.as_str())
                .field("estimatedMonthly", est_monthly)
                .build();
            recs.push((est_monthly, obj));
        }
        recs.sort_by(|x, y| y.0.partial_cmp(&x.0).unwrap_or(Ordering::Equal));
        recs.truncate(12);
        let recurring_json: Vec<JsonValue> = recs.into_iter().map(|(_, v)| v).collect();

        (duplicates_json, recurring_json)
    });

    Ok(JsonObj::with_capacity(2)
        .field("duplicates", JsonValue::Array(duplicates_json))
        .field("recurring", JsonValue::Array(recurring_json))
        .build())
}

// =========================================================================
// 5. Interactive Bill, Subscription & Payday Forecast Calendar
// =========================================================================

fn occurrences_in_month(anchor_key: &str, freq: &str, year: i32, month1: u32) -> Vec<u32> {
    let Some((ay, am, ad)) = parse_day_key_parts(anchor_key) else {
        return Vec::new();
    };
    let dim = days_in_month_ymd(year, month1);
    let m_start = days_from_civil(year, month1, 1);
    let m_end = days_from_civil(year, month1, dim);

    match freq {
        "weekly" | "biweekly" => {
            let step: i64 = if freq == "biweekly" { 14 } else { 7 };
            let anchor_d = days_from_civil(ay, am, ad);
            let mut cur = anchor_d;
            if cur < m_start {
                let k = (m_start - cur + step - 1) / step;
                cur += k * step;
            } else if cur > m_end {
                let k = (cur - m_end + step - 1) / step;
                cur -= k * step;
                while cur >= m_start {
                    cur -= step;
                }
                cur += step;
            } else {
                while cur - step >= m_start {
                    cur -= step;
                }
            }
            let mut out = Vec::new();
            while cur <= m_end {
                if cur >= m_start {
                    let (_, _, d) = civil_from_days(cur);
                    out.push(d);
                }
                cur += step;
            }
            out
        }
        "yearly" => {
            if am == month1 {
                vec![ad.min(dim)]
            } else {
                Vec::new()
            }
        }
        _ => {
            // monthly
            vec![ad.min(dim)]
        }
    }
}

pub fn wasm_engine_forecast_calendar(args: JsonValue) -> Result<JsonValue, String> {
    let now_ms = args.get_f64("nowMs").unwrap_or_else(crate::host::now_ms);
    let now_local = utc_ms_to_local(now_ms).ok_or_else(|| "Invalid nowMs".to_owned())?;
    let year = args
        .get_f64("year")
        .map(|n| n as i32)
        .unwrap_or(now_local.year);
    let month0 = args
        .get_f64("month")
        .map(|n| (n as i32).clamp(0, 11))
        .unwrap_or((now_local.month as i32) - 1);
    let month1 = (month0 + 1) as u32;
    let dim = days_in_month_ymd(year, month1);
    let first_weekday = weekday_from_days(days_from_civil(year, month1, 1));
    let schedules = args.get_array("schedules").unwrap_or(&[]);

    #[derive(Default)]
    struct DayBucket {
        planned_in: f64,
        planned_out: f64,
        actual_in: f64,
        actual_out: f64,
        events: Vec<JsonValue>,
    }

    let mut buckets: Vec<DayBucket> = (0..dim).map(|_| DayBucket::default()).collect();
    let paid_month_key = format!("{}-{}", year, month0);

    with_engine(|eng| {
        // 1. Bills
        for b in &eng.bills {
            let due_day = (b.get_f64("dueDay").unwrap_or(1.0).round() as i32).clamp(1, dim as i32)
                as usize;
            let amt = round_money(b.get_f64("amount").unwrap_or(0.0));
            let paid = b.get_str("lastPaidMonth") == Some(paid_month_key.as_str());
            let name = b.get_str("name").unwrap_or("Bill");
            let id = b.get_string_loose("id").unwrap_or_default();
            let slot = &mut buckets[due_day - 1];
            slot.planned_out += amt;
            slot.events.push(
                JsonObj::with_capacity(6)
                    .field("kind", "bill")
                    .field("id", id)
                    .field("name", name)
                    .field("type", "expense")
                    .field("amount", amt)
                    .field("paid", paid)
                    .build(),
            );
        }

        // 2. Subscriptions
        for s in &eng.subscriptions {
            if s.get_bool_opt("active") == Some(false) {
                continue;
            }
            let Some(next_due) = s.get_str("nextDue") else {
                continue;
            };
            let freq = s.get_str("frequency").unwrap_or("monthly");
            let amt = round_money(s.get_f64("amount").unwrap_or(0.0));
            let name = s.get_str("name").unwrap_or("Subscription");
            let id = s.get_string_loose("id").unwrap_or_default();
            for day in occurrences_in_month(next_due, freq, year, month1) {
                let slot = &mut buckets[(day as usize) - 1];
                slot.planned_out += amt;
                slot.events.push(
                    JsonObj::with_capacity(6)
                        .field("kind", "sub")
                        .field("id", id.as_str())
                        .field("name", name)
                        .field("type", "expense")
                        .field("amount", amt)
                        .field("paid", false)
                        .build(),
                );
            }
        }

        // 3. Actual transactions in this month
        for tx in &eng.transactions {
            if !tx.has_valid_date || tx.local_year != year || tx.local_month != month1 {
                continue;
            }
            let idx = (tx.local_day as usize).saturating_sub(1);
            if idx < buckets.len() {
                if tx.is_spending {
                    buckets[idx].actual_out += tx.amount;
                } else if tx.is_income {
                    buckets[idx].actual_in += tx.amount;
                }
            }
        }
    });

    // 4. Recurring schedules (paycheques & auto-expenses)
    for sc in schedules {
        if sc.get_bool_opt("active") == Some(false) {
            continue;
        }
        let Some(next_run) = sc.get_str("nextRun") else {
            continue;
        };
        let freq = sc.get_str("frequency").unwrap_or("monthly");
        let kind_type = if sc.get_str("type") == Some("income") {
            "income"
        } else {
            "expense"
        };
        let amt = round_money(sc.get_f64("amount").unwrap_or(0.0));
        let name = sc.get_str("name").unwrap_or("Scheduled");
        let id = sc.get_string_loose("id").unwrap_or_default();
        for day in occurrences_in_month(next_run, freq, year, month1) {
            let slot = &mut buckets[(day as usize) - 1];
            if kind_type == "income" {
                slot.planned_in += amt;
            } else {
                slot.planned_out += amt;
            }
            slot.events.push(
                JsonObj::with_capacity(6)
                    .field("kind", "schedule")
                    .field("id", id.as_str())
                    .field("name", name)
                    .field("type", kind_type)
                    .field("amount", amt)
                    .field("paid", false)
                    .build(),
            );
        }
    }

    let mut total_planned_in = 0.0;
    let mut total_planned_out = 0.0;
    let mut total_actual_in = 0.0;
    let mut total_actual_out = 0.0;
    let mut event_count = 0usize;

    let mut days_json = Vec::with_capacity(dim as usize);
    for (i, b) in buckets.into_iter().enumerate() {
        let day = (i as u32) + 1;
        total_planned_in += b.planned_in;
        total_planned_out += b.planned_out;
        total_actual_in += b.actual_in;
        total_actual_out += b.actual_out;
        event_count += b.events.len();

        days_json.push(
            JsonObj::with_capacity(7)
                .field("day", day)
                .field("key", format_day_key(year, month1, day))
                .field("plannedIn", round_money(b.planned_in))
                .field("plannedOut", round_money(b.planned_out))
                .field("actualIn", round_money(b.actual_in))
                .field("actualOut", round_money(b.actual_out))
                .field("events", JsonValue::Array(b.events))
                .build(),
        );
    }

    let totals = JsonObj::with_capacity(6)
        .field("plannedIn", round_money(total_planned_in))
        .field("plannedOut", round_money(total_planned_out))
        .field("plannedNet", round_money(total_planned_in - total_planned_out))
        .field("actualIn", round_money(total_actual_in))
        .field("actualOut", round_money(total_actual_out))
        .field("eventCount", event_count)
        .build();

    Ok(JsonObj::with_capacity(6)
        .field("year", year)
        .field("month", month0)
        .field("daysInMonth", dim)
        .field("firstWeekday", first_weekday)
        .field("totals", totals)
        .field("days", JsonValue::Array(days_json))
        .build())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::wasm_engine_sync;

    #[test]
    fn avalanche_saves_interest_vs_snowball() {
        let debts = vec![
            JsonObj::new()
                .field("id", "d1")
                .field("name", "Small Low APR")
                .field("balance", 1000.0)
                .field("apr", 4.0)
                .field("minPayment", 50.0)
                .build(),
            JsonObj::new()
                .field("id", "d2")
                .field("name", "Card High APR")
                .field("balance", 4000.0)
                .field("apr", 24.0)
                .field("minPayment", 120.0)
                .build(),
        ];
        let res = debt_payoff_plan(&debts, 200.0);
        let av_int = res.get("avalanche").unwrap().get_f64("totalInterest").unwrap();
        let sb_int = res.get("snowball").unwrap().get_f64("totalInterest").unwrap();
        assert!(av_int < sb_int, "avalanche {} should beat snowball {}", av_int, sb_int);
        assert!(res.get_f64("interestSaved").unwrap() > 0.0);
        assert_eq!(res.get_str("recommended"), Some("avalanche"));
    }

    #[test]
    fn advance_schedule_handles_biweekly_and_month_end() {
        assert_eq!(advance_schedule_date("2026-01-31", "monthly"), "2026-02-28");
        assert_eq!(advance_schedule_date("2026-12-01", "biweekly"), "2026-12-15");
        assert_eq!(advance_schedule_date("2026-12-01", "weekly"), "2026-12-08");
    }

    #[test]
    fn detects_duplicates_and_recurring_charges() {
        let state = JsonObj::new()
            .field("categories", JsonValue::Array(vec![]))
            .field(
                "transactions",
                JsonValue::Array(vec![
                    JsonObj::new()
                        .field("id", "t1")
                        .field("date", "2026-12-18T14:00:00.000Z")
                        .field("amount", 14.99)
                        .field("description", "Spotify Premium")
                        .field("type", "expense")
                        .field("categoryId", "1")
                        .build(),
                    JsonObj::new()
                        .field("id", "t2")
                        .field("date", "2026-11-18T14:00:00.000Z")
                        .field("amount", 14.99)
                        .field("description", "Spotify Premium")
                        .field("type", "expense")
                        .field("categoryId", "1")
                        .build(),
                    JsonObj::new()
                        .field("id", "t3")
                        .field("date", "2026-12-19T10:00:00.000Z")
                        .field("amount", 6.5)
                        .field("description", "Starbucks")
                        .field("type", "expense")
                        .field("categoryId", "1")
                        .build(),
                    JsonObj::new()
                        .field("id", "t4")
                        .field("date", "2026-12-19T12:00:00.000Z")
                        .field("amount", 6.5)
                        .field("description", "Starbucks")
                        .field("type", "expense")
                        .field("categoryId", "1")
                        .build(),
                ]),
            )
            .field("bills", JsonValue::Array(vec![]))
            .field("subscriptions", JsonValue::Array(vec![]))
            .field("cycleStartDate", "2026-12-13T05:00:00.000Z")
            .build();

        wasm_engine_sync(state).unwrap();
        let out = wasm_engine_detect_patterns(
            JsonObj::new()
                .field("nowMs", crate::dates::parse_iso_ms("2026-12-19T18:00:00.000Z"))
                .build(),
        )
        .unwrap();

        let dups = out.get_array("duplicates").unwrap();
        assert_eq!(dups.len(), 1);
        assert_eq!(dups[0].get_str("description"), Some("Starbucks"));

        let recs = out.get_array("recurring").unwrap();
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].get_str("name"), Some("Spotify Premium"));
        assert_eq!(recs[0].get_str("cadence"), Some("monthly"));
    }

    #[test]
    fn forecast_calendar_projects_bills_subs_and_paycheques() {
        let state = JsonObj::new()
            .field("categories", JsonValue::Array(vec![]))
            .field("transactions", JsonValue::Array(vec![]))
            .field(
                "bills",
                JsonValue::Array(vec![JsonObj::new()
                    .field("id", "b1")
                    .field("name", "Hydro")
                    .field("amount", 85.0)
                    .field("dueDay", 21)
                    .build()]),
            )
            .field(
                "subscriptions",
                JsonValue::Array(vec![JsonObj::new()
                    .field("id", "s1")
                    .field("name", "Netflix")
                    .field("amount", 16.49)
                    .field("frequency", "monthly")
                    .field("nextDue", "2026-12-21")
                    .field("active", true)
                    .build()]),
            )
            .field("cycleStartDate", "2026-12-13T05:00:00.000Z")
            .build();

        wasm_engine_sync(state).unwrap();
        let cal = wasm_engine_forecast_calendar(
            JsonObj::new()
                .field("year", 2026)
                .field("month", 11)
                .field("nowMs", crate::dates::parse_iso_ms("2026-12-19T18:00:00.000Z"))
                .field(
                    "schedules",
                    JsonValue::Array(vec![JsonObj::new()
                        .field("id", "sc1")
                        .field("name", "Paycheque")
                        .field("type", "income")
                        .field("amount", 1500.0)
                        .field("frequency", "biweekly")
                        .field("nextRun", "2026-12-15")
                        .field("active", true)
                        .build()]),
                )
                .build(),
        )
        .unwrap();

        let totals = cal.get("totals").unwrap();
        // Dec 1, Dec 15, Dec 29 = 3 biweekly paycheques in Dec 2026!
        assert_eq!(totals.get_f64("plannedIn"), Some(4500.0));
        assert_eq!(totals.get_f64("plannedOut"), Some(101.49));
    }
}
