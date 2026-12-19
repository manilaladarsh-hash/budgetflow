//! Pure analytics and Money Story calculations matching `app/src/lib/analytics.js`.

use crate::dates::{
    add_days, days_in_month, days_in_month_ymd, format_day_key, get_next_sunday, local_day_key,
    local_to_utc_ms, normalize_ym0, parse_iso_ms, same_month, shift_month,
    utc_ms_to_local, WEEKDAY_LONG,
};
use crate::host;
use crate::json::{JsonObj, JsonValue};
use crate::money::{js_round, round_money};
use crate::transactions::{is_income, is_spending, sort_by_date_desc, INCOME_ID};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

#[inline]
fn amount_of(t: &JsonValue) -> f64 {
    t.get_num("amount")
}

pub fn total_balance(categories: &[JsonValue]) -> f64 {
    let sum: f64 = categories.iter().map(|c| c.get_num("balance")).sum();
    round_money(sum)
}

pub fn monthly_budget(categories: &[JsonValue], month_ms: f64) -> f64 {
    let weeks = days_in_month(month_ms) as f64 / 7.0;
    categories
        .iter()
        .map(|c| {
            let lim = c.get_num("limit");
            if c.get_str("frequency") == Some("monthly") {
                lim
            } else {
                lim * weeks
            }
        })
        .sum()
}

pub fn weekly_budget(categories: &[JsonValue]) -> f64 {
    categories
        .iter()
        .filter(|c| c.get_str("frequency") != Some("monthly"))
        .map(|c| c.get_num("limit"))
        .sum()
}

pub fn daily_budget(categories: &[JsonValue]) -> f64 {
    categories
        .iter()
        .map(|c| {
            let lim = c.get_num("limit");
            if c.get_str("frequency") == Some("monthly") {
                lim / 30.0
            } else {
                lim / 7.0
            }
        })
        .sum()
}

pub fn spent_in_month(txs: &[JsonValue], month_ms: f64) -> f64 {
    let sum: f64 = txs
        .iter()
        .filter(|t| {
            is_spending(t)
                && t.get_str("date")
                    .map(|d| same_month(parse_iso_ms(d), month_ms))
                    .unwrap_or(false)
        })
        .map(amount_of)
        .sum();
    round_money(sum)
}

pub fn income_in_month(txs: &[JsonValue], month_ms: f64) -> f64 {
    let sum: f64 = txs
        .iter()
        .filter(|t| {
            is_income(t)
                && t.get_str("date")
                    .map(|d| same_month(parse_iso_ms(d), month_ms))
                    .unwrap_or(false)
        })
        .map(amount_of)
        .sum();
    round_money(sum)
}

pub fn spent_on_day(txs: &[JsonValue], day_ms: f64) -> f64 {
    let key = local_day_key(day_ms);
    if key.is_empty() {
        return 0.0;
    }
    let sum: f64 = txs
        .iter()
        .filter(|t| {
            is_spending(t)
                && t.get_str("date")
                    .map(|d| local_day_key(parse_iso_ms(d)) == key)
                    .unwrap_or(false)
        })
        .map(amount_of)
        .sum();
    round_money(sum)
}

pub fn health_grade(ratio: f64) -> (&'static str, &'static str) {
    if ratio <= 0.7 {
        ("A", "good")
    } else if ratio <= 0.9 {
        ("B", "good")
    } else if ratio <= 1.0 {
        ("C", "warn")
    } else if ratio <= 1.2 {
        ("D", "warn")
    } else {
        ("F", "bad")
    }
}

pub fn health_grade_json(ratio: f64) -> JsonValue {
    let (grade, tone) = health_grade(ratio);
    JsonObj::with_capacity(2)
        .field("grade", grade)
        .field("tone", tone)
        .build()
}

pub fn cycle_pace(
    categories: &[JsonValue],
    txs: &[JsonValue],
    cycle_start_date: &str,
    now_ms: f64,
) -> JsonValue {
    let start_ms = parse_iso_ms(cycle_start_date);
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
    let weekly_ids: HashSet<String> = categories
        .iter()
        .filter(|c| c.get_str("frequency") != Some("monthly"))
        .filter_map(|c| c.get_string_loose("id"))
        .collect();
    let budget = weekly_budget(categories);
    let spent_raw: f64 = txs
        .iter()
        .filter(|t| {
            if !is_spending(t) {
                return false;
            }
            let cid = t.get_string_loose("categoryId").unwrap_or_default();
            if !weekly_ids.contains(&cid) {
                return false;
            }
            let ts = t.get_str("date").map(parse_iso_ms).unwrap_or(f64::NAN);
            ts.is_finite() && start_ms.is_finite() && ts >= start_ms
        })
        .map(amount_of)
        .sum();
    let spent = round_money(spent_raw);
    let expected = budget * elapsed;
    let ratio = if expected > 0.0 {
        spent / expected
    } else {
        0.0
    };
    let diff = end_ms - now_ms;
    let days_left = if diff.is_finite() {
        (diff / 86_400_000.0).ceil().max(0.0)
    } else {
        0.0
    };
    let status = if ratio <= 0.85 {
        "under"
    } else if ratio <= 1.1 {
        "on"
    } else {
        "over"
    };
    let ms_left = if diff.is_finite() { diff.max(0.0) } else { 0.0 };
    let per_day_left = if days_left > 0.0 {
        ((budget - spent) / days_left).max(0.0)
    } else {
        0.0
    };
    JsonObj::with_capacity(10)
        .field("budget", budget)
        .field("spent", spent)
        .field("expected", expected)
        .field("elapsed", elapsed)
        .field("ratio", ratio)
        .field("status", status)
        .field("endMs", end_ms)
        .field("daysLeft", days_left)
        .field("msLeft", ms_left)
        .field("perDayLeft", per_day_left)
        .build()
}

pub fn bills_with_status(bills: &[JsonValue], now_ms: f64) -> Vec<JsonValue> {
    let Some(now_p) = utc_ms_to_local(now_ms) else {
        return Vec::new();
    };
    // JS `now.getMonth()` is 0-indexed!
    let month_key = format!("{}-{}", now_p.year, now_p.month - 1);
    let today_ms = local_to_utc_ms(now_p.year, now_p.month as i32, now_p.day as i32, 0, 0, 0, 0);
    let last_day = days_in_month_ymd(now_p.year, now_p.month) as i32;

    let mut out: Vec<(bool, i32, JsonValue)> = bills
        .iter()
        .map(|b| {
            let is_paid = b.get_str("lastPaidMonth") == Some(month_key.as_str());
            let raw_due = b.get_num("dueDay");
            let due_day = if raw_due == 0.0 {
                1
            } else {
                (raw_due as i32).clamp(1, last_day)
            };
            let due_date_ms =
                local_to_utc_ms(now_p.year, now_p.month as i32, due_day, 0, 0, 0, 0);
            let days_until_due = js_round((due_date_ms - today_ms) / 86_400_000.0) as i32;
            let is_overdue = !is_paid && days_until_due < 0;
            let is_due_soon = !is_paid && (0..=3).contains(&days_until_due);
            let mut item = b.clone();
            item.set("isPaid", JsonValue::Bool(is_paid));
            item.set("dueDateMs", JsonValue::from(due_date_ms));
            item.set("daysUntilDue", JsonValue::from(days_until_due));
            item.set("isOverdue", JsonValue::Bool(is_overdue));
            item.set("isDueSoon", JsonValue::Bool(is_due_soon));
            (is_paid, days_until_due, item)
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    out.into_iter().map(|(_, _, item)| item).collect()
}

pub fn subscription_monthly(s: &JsonValue) -> f64 {
    let amt = s.get_num("amount");
    match s.get_str("frequency") {
        Some("weekly") => amt * 4.33,
        Some("yearly") => amt / 12.0,
        _ => amt,
    }
}

pub fn total_monthly_subscriptions(subs: &[JsonValue]) -> f64 {
    let sum: f64 = subs
        .iter()
        .filter(|s| s.get_bool("active"))
        .map(subscription_monthly)
        .sum();
    round_money(sum)
}

pub fn upcoming_subscriptions(subs: &[JsonValue], now_ms: f64, days: i32) -> Vec<JsonValue> {
    let today = local_day_key(now_ms);
    let limit = local_day_key(add_days(now_ms, days));
    let mut out: Vec<JsonValue> = subs
        .iter()
        .filter(|s| {
            if !s.get_bool("active") {
                return false;
            }
            match s.get_str("nextDue") {
                Some(nd) if !nd.is_empty() => nd >= today.as_str() && nd <= limit.as_str(),
                _ => false,
            }
        })
        .cloned()
        .collect();
    out.sort_by(|a, b| {
        a.get_str("nextDue")
            .unwrap_or("")
            .cmp(b.get_str("nextDue").unwrap_or(""))
    });
    out
}

pub fn advance_due(day_key: &str, frequency: &str) -> String {
    let mut it = day_key.trim().split('-');
    let y: i32 = it.next().and_then(|s| s.parse().ok()).unwrap_or(1970);
    let m: i32 = it.next().and_then(|s| s.parse().ok()).unwrap_or(1).max(1);
    let d: i32 = it.next().and_then(|s| s.parse().ok()).unwrap_or(1).max(1);
    match frequency {
        "weekly" => {
            let ms = local_to_utc_ms(y, m, d + 7, 12, 0, 0, 0);
            local_day_key(ms)
        }
        "yearly" => {
            let ms = local_to_utc_ms(y + 1, m, d, 12, 0, 0, 0);
            local_day_key(ms)
        }
        _ => {
            let (ny, nm) = normalize_ym0(y, m); // (m - 1) + 1 = m
            let clamped_d = (d as u32).min(days_in_month_ymd(ny, nm));
            format_day_key(ny, nm, clamped_d)
        }
    }
}

pub fn project_month_spend(categories: &[JsonValue], month_spent: f64, now_ms: f64) -> f64 {
    let Some(now_p) = utc_ms_to_local(now_ms) else {
        return month_spent;
    };
    let day = now_p.day.max(1) as f64;
    let dim = days_in_month_ymd(now_p.year, now_p.month) as f64;
    let rate = if day >= 7.0 {
        month_spent / day
    } else {
        monthly_budget(categories, now_ms) / dim
    };
    month_spent + rate * (dim - day)
}

pub fn overview(
    categories: &[JsonValue],
    txs: &[JsonValue],
    bills: &[JsonValue],
    cycle_start_date: &str,
    now_ms: f64,
) -> JsonValue {
    let balance = total_balance(categories);
    let pace = cycle_pace(categories, txs, cycle_start_date, now_ms);
    let unpaid_bills = round_money(
        bills_with_status(bills, now_ms)
            .iter()
            .filter(|b| !b.get_bool("isPaid"))
            .map(|b| b.get_num("amount"))
            .sum(),
    );
    let pace_budget = pace.get_num("budget");
    let pace_spent = pace.get_num("spent");
    let committed = unpaid_bills.max(0.0) + (pace_budget - pace_spent).max(0.0);
    let safe_to_spend = round_money((balance - committed).max(0.0));
    let month_spent = spent_in_month(txs, now_ms);
    let month_income = income_in_month(txs, now_ms);
    let day_of_month = utc_ms_to_local(now_ms).map(|p| p.day.max(1)).unwrap_or(1) as f64;
    let dim = days_in_month(now_ms) as f64;
    let projected = project_month_spend(categories, month_spent, now_ms);
    let budget = monthly_budget(categories, now_ms);
    let ratio = if budget > 0.0 {
        month_spent / (budget * (day_of_month / 30.0))
    } else {
        0.0
    };
    let savings_rate = if month_income > 0.0 {
        ((month_income - month_spent) / month_income) * 100.0
    } else {
        0.0
    };
    JsonObj::with_capacity(14)
        .field("balance", balance)
        .field("pace", pace)
        .field("unpaidBills", unpaid_bills)
        .field("safeToSpend", safe_to_spend)
        .field("monthSpent", month_spent)
        .field("monthIncome", month_income)
        .field("savingsRate", savings_rate)
        .field("dailyAvg", month_spent / day_of_month)
        .field("targetDaily", budget / dim)
        .field("projected", projected)
        .field("forecastMonthEnd", round_money(budget - projected))
        .field("grade", health_grade_json(ratio))
        .field("monthlyBudget", budget)
        .build()
}

pub fn category_spending(
    txs: &[JsonValue],
    categories: &[JsonValue],
    month_ms: f64,
) -> Vec<JsonValue> {
    let mut by_id: HashMap<String, usize> = HashMap::with_capacity(categories.len());
    let mut by_name: HashMap<String, usize> = HashMap::with_capacity(categories.len());
    for (i, c) in categories.iter().enumerate() {
        if let Some(id) = c.get_string_loose("id") {
            by_id.insert(id, i);
        }
        if let Some(name) = c.get_str("name") {
            by_name.entry(name.to_owned()).or_insert(i);
        }
    }

    struct Group {
        id: String,
        name: String,
        icon: String,
        color: Option<String>,
        amount: f64,
        count: usize,
    }
    let mut groups: Vec<Group> = Vec::new();
    let mut idx_map: HashMap<String, usize> = HashMap::new();

    for t in txs {
        if !is_spending(t) {
            continue;
        }
        let ts = t.get_str("date").map(parse_iso_ms).unwrap_or(f64::NAN);
        if !same_month(ts, month_ms) {
            continue;
        }
        let cat_idx = t
            .get_string_loose("categoryId")
            .and_then(|id| by_id.get(&id).copied())
            .or_else(|| t.get_str("categoryName").and_then(|n| by_name.get(n).copied()));
        let (key, name, icon, color) = if let Some(ci) = cat_idx {
            let c = &categories[ci];
            (
                c.get_string_loose("id").unwrap_or_default(),
                c.get_str("name").unwrap_or("Other").to_owned(),
                c.get_str("icon").unwrap_or("circle").to_owned(),
                c.get_str("color").map(|s| s.to_owned()),
            )
        } else {
            let fallback_name = t
                .get_str("categoryName")
                .filter(|s| !s.is_empty())
                .unwrap_or("Other");
            (
                format!("name:{}", fallback_name),
                fallback_name.to_owned(),
                "circle".to_owned(),
                None,
            )
        };
        if let Some(&gi) = idx_map.get(&key) {
            groups[gi].amount += amount_of(t);
            groups[gi].count += 1;
        } else {
            idx_map.insert(key.clone(), groups.len());
            groups.push(Group {
                id: key,
                name,
                icon,
                color,
                amount: amount_of(t),
                count: 1,
            });
        }
    }

    let total: f64 = groups.iter().map(|g| g.amount).sum();
    let mut rows: Vec<(f64, JsonValue)> = groups
        .into_iter()
        .map(|g| {
            let rounded = round_money(g.amount);
            let pct = if total > 0.0 {
                (g.amount / total) * 100.0
            } else {
                0.0
            };
            let mut obj = JsonObj::with_capacity(7)
                .field("id", g.id)
                .field("name", g.name)
                .field("icon", g.icon)
                .field("amount", rounded)
                .field("count", g.count)
                .field("percentage", pct);
            if let Some(c) = g.color {
                obj = obj.field("color", c);
            }
            (rounded, obj.build())
        })
        .collect();
    rows.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(Ordering::Equal));
    rows.into_iter().map(|(_, v)| v).collect()
}

pub fn daily_series(txs: &[JsonValue], now_ms: f64, range: i32) -> JsonValue {
    let range = range.max(1);
    let mut keys: Vec<(String, f64, f64)> = Vec::with_capacity(range as usize);
    let mut idx: HashMap<String, usize> = HashMap::with_capacity(range as usize);
    for i in (0..range).rev() {
        let d_ms = add_days(now_ms, -i);
        let key = local_day_key(d_ms);
        idx.insert(key.clone(), keys.len());
        keys.push((key, d_ms, 0.0));
    }
    for t in txs {
        if !is_spending(t) {
            continue;
        }
        if let Some(ds) = t.get_str("date") {
            let k = local_day_key(parse_iso_ms(ds));
            if let Some(&pos) = idx.get(&k) {
                keys[pos].2 += amount_of(t);
            }
        }
    }
    let mut max_val = 0.0_f64;
    let mut sum = 0.0_f64;
    for (_, _, tot) in &keys {
        if *tot > max_val {
            max_val = *tot;
        }
        sum += *tot;
    }
    let avg = sum / (keys.len() as f64);
    let days_arr: Vec<JsonValue> = keys
        .into_iter()
        .map(|(k, d_ms, tot)| {
            JsonObj::with_capacity(3)
                .field("key", k)
                .field("dateMs", d_ms)
                .field("total", round_money(tot))
                .build()
        })
        .collect();
    JsonObj::with_capacity(3)
        .field("days", JsonValue::Array(days_arr))
        .field("max", max_val)
        .field("avg", avg)
        .build()
}

pub fn month_comparison(
    txs: &[JsonValue],
    categories: &[JsonValue],
    month_ms: f64,
) -> JsonValue {
    let current = category_spending(txs, categories, month_ms);
    let prev_month_ms = shift_month(month_ms, -1);
    let previous = category_spending(txs, categories, prev_month_ms);

    let mut cur_map: HashMap<String, &JsonValue> = HashMap::new();
    let mut prev_map: HashMap<String, &JsonValue> = HashMap::new();
    let mut ids: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    for c in &current {
        if let Some(id) = c.get_string_loose("id") {
            cur_map.insert(id.clone(), c);
            if seen.insert(id.clone()) {
                ids.push(id);
            }
        }
    }
    for p in &previous {
        if let Some(id) = p.get_string_loose("id") {
            prev_map.insert(id.clone(), p);
            if seen.insert(id.clone()) {
                ids.push(id);
            }
        }
    }

    let mut rows: Vec<(f64, JsonValue)> = ids
        .into_iter()
        .map(|id| {
            let c = cur_map.get(&id).copied();
            let p = prev_map.get(&id).copied();
            let base = c.or(p).unwrap();
            let cur = c.map(|x| x.get_num("amount")).unwrap_or(0.0);
            let prev = p.map(|x| x.get_num("amount")).unwrap_or(0.0);
            let change = if prev != 0.0 {
                Some(((cur - prev) / prev) * 100.0)
            } else {
                None
            };
            let mut obj = JsonObj::with_capacity(7)
                .field("id", id)
                .field("name", base.get_str("name").unwrap_or("Other"))
                .field("icon", base.get_str("icon").unwrap_or("circle"))
                .field("current", cur)
                .field("previous", prev)
                .nullable_num("change", change);
            if let Some(color) = base.get_str("color") {
                obj = obj.field("color", color);
            }
            (cur, obj.build())
        })
        .collect();
    rows.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(Ordering::Equal));
    let current_total: f64 = current.iter().map(|c| c.get_num("amount")).sum();
    let previous_total: f64 = previous.iter().map(|c| c.get_num("amount")).sum();
    let total_change = if previous_total != 0.0 {
        Some(((current_total - previous_total) / previous_total) * 100.0)
    } else {
        None
    };

    JsonObj::with_capacity(5)
        .field(
            "rows",
            JsonValue::Array(rows.into_iter().map(|(_, v)| v).collect()),
        )
        .field("currentTotal", current_total)
        .field("previousTotal", previous_total)
        .field("previousMonthMs", prev_month_ms)
        .nullable_num("totalChange", total_change)
        .build()
}

pub fn heatmap(txs: &[JsonValue], month_ms: f64) -> JsonValue {
    let Some(mp) = utc_ms_to_local(month_ms) else {
        return JsonObj::new()
            .field("cells", JsonValue::Array(vec![]))
            .field("max", 0)
            .build();
    };
    let first_ms = local_to_utc_ms(mp.year, mp.month as i32, 1, 0, 0, 0, 0);
    let first_dow = utc_ms_to_local(first_ms).map(|p| p.weekday).unwrap_or(0);
    let dim = days_in_month_ymd(mp.year, mp.month);
    let mut day_totals = vec![0.0_f64; (dim + 1) as usize];

    for t in txs {
        if !is_spending(t) {
            continue;
        }
        if let Some(ds) = t.get_str("date") {
            if let Some(p) = utc_ms_to_local(parse_iso_ms(ds)) {
                if p.year == mp.year && p.month == mp.month && p.day >= 1 && p.day <= dim {
                    day_totals[p.day as usize] += amount_of(t);
                }
            }
        }
    }

    let mut cells: Vec<JsonValue> = Vec::with_capacity((first_dow + dim) as usize);
    for _ in 0..first_dow {
        cells.push(JsonValue::Null);
    }
    let mut max_val = 0.0_f64;
    for d in 1..=dim {
        let total = round_money(day_totals[d as usize]);
        if total > max_val {
            max_val = total;
        }
        let key = format_day_key(mp.year, mp.month, d);
        cells.push(
            JsonObj::with_capacity(3)
                .field("day", d)
                .field("key", key)
                .field("total", total)
                .build(),
        );
    }
    JsonObj::with_capacity(2)
        .field("cells", JsonValue::Array(cells))
        .field("max", max_val)
        .build()
}

pub fn insights_for(
    categories: &[JsonValue],
    txs: &[JsonValue],
    month_ms: f64,
    now_ms: f64,
) -> Vec<JsonValue> {
    let mut list: Vec<JsonValue> = Vec::new();
    let spending = category_spending(txs, categories, month_ms);
    if let Some(top) = spending.first() {
        let name = top.get_str("name").unwrap_or("Other");
        let pct = js_round(top.get_num("percentage")) as i64;
        let amount = top.get_num("amount");
        list.push(
            JsonObj::with_capacity(3)
                .field("tone", "info")
                .field(
                    "text",
                    format!("{} is your top category this month ({}% of spending).", name, pct),
                )
                .field("amount", amount)
                .build(),
        );
    }
    let series = daily_series(txs, now_ms, 7);
    if let Some(days) = series.get_array("days") {
        let mut best_tot = 0.0_f64;
        let mut best_ms = f64::NAN;
        for d in days {
            let tot = d.get_num("total");
            if tot > best_tot {
                best_tot = tot;
                best_ms = d.get_f64("dateMs").unwrap_or(f64::NAN);
            }
        }
        if best_tot > 0.0 {
            let wd_idx = utc_ms_to_local(best_ms)
                .map(|p| (p.weekday % 7) as usize)
                .unwrap_or(0);
            list.push(
                JsonObj::with_capacity(3)
                    .field("tone", "warn")
                    .field("text", format!("Biggest day this week: {}.", WEEKDAY_LONG[wd_idx]))
                    .field("amount", best_tot)
                    .build(),
            );
        }
    }
    if same_month(month_ms, now_ms) {
        let budget = monthly_budget(categories, now_ms);
        let spent = spent_in_month(txs, now_ms);
        let projected = project_month_spend(categories, spent, now_ms);
        if budget > 0.0 && spent > 0.0 {
            if projected > budget {
                list.push(
                    JsonObj::with_capacity(3)
                        .field("tone", "bad")
                        .field("text", "At this pace you will go over your monthly budget by")
                        .field("amount", projected - budget)
                        .build(),
                );
            } else {
                list.push(
                    JsonObj::with_capacity(3)
                        .field("tone", "good")
                        .field("text", "On track to finish the month under budget by")
                        .field("amount", budget - projected)
                        .build(),
                );
            }
        }
    }
    let recurring_count = txs
        .iter()
        .filter(|t| {
            matches!(t.get_str("recurring"), Some("weekly") | Some("monthly"))
        })
        .count();
    if recurring_count > 0 {
        list.push(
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
    list
}

pub fn monthly_history(txs: &[JsonValue], limit: usize) -> Vec<JsonValue> {
    let mut groups: HashMap<(i32, u32), f64> = HashMap::new();
    for t in txs {
        if !is_spending(t) {
            continue;
        }
        if let Some(ds) = t.get_str("date") {
            if let Some(p) = utc_ms_to_local(parse_iso_ms(ds)) {
                *groups.entry((p.year, p.month)).or_insert(0.0) += amount_of(t);
            }
        }
    }
    let mut list: Vec<(String, i32, u32, f64)> = groups
        .into_iter()
        .map(|((y, m), tot)| (format!("{:04}-{:02}", y, m), y, m, tot))
        .collect();
    list.sort_by(|a, b| b.0.cmp(&a.0));
    list.truncate(limit);
    list.into_iter()
        .map(|(key, y, m, tot)| {
            let month_ms = local_to_utc_ms(y, m as i32, 1, 12, 0, 0, 0);
            JsonObj::with_capacity(3)
                .field("key", key)
                .field("monthMs", month_ms)
                .field("total", round_money(tot))
                .build()
        })
        .collect()
}

pub fn update_streak(
    streak: i64,
    last_date: Option<&str>,
    today_spent: f64,
    daily_limit: f64,
    now_ms: f64,
) -> Option<JsonValue> {
    let today = local_day_key(now_ms);
    if last_date == Some(today.as_str()) {
        return None;
    }
    if !(today_spent > 0.0) || today_spent > daily_limit {
        return None;
    }
    let yesterday = local_day_key(add_days(now_ms, -1));
    let next = if last_date == Some(yesterday.as_str()) {
        streak + 1
    } else {
        1
    };
    Some(
        JsonObj::with_capacity(2)
            .field("streak", next)
            .field("lastDate", today)
            .build(),
    )
}

pub fn goal_plan(goal: &JsonValue, now_ms: f64) -> JsonValue {
    let remaining = (goal.get_num("target") - goal.get_num("saved")).max(0.0);
    let deadline = goal.get_str("deadline").unwrap_or("");
    if deadline.is_empty() || remaining <= 0.0 {
        return JsonObj::with_capacity(3)
            .field("remaining", remaining)
            .field("perWeek", JsonValue::Null)
            .field("weeksLeft", JsonValue::Null)
            .build();
    }
    let end_ms = parse_iso_ms(&format!("{}T23:59:59", deadline));
    let weeks_left = if end_ms.is_finite() {
        ((end_ms - now_ms) / (7.0 * 86_400_000.0)).max(0.0)
    } else {
        0.0
    };
    let per_week = if weeks_left > 0.0 {
        remaining / weeks_left.max(1.0)
    } else {
        remaining
    };
    JsonObj::with_capacity(3)
        .field("remaining", remaining)
        .field("weeksLeft", weeks_left)
        .field("perWeek", per_week)
        .build()
}

// ---- Money story (Insights) ----

pub fn cash_flow(txs: &[JsonValue], month_ms: f64) -> JsonValue {
    let mut income = 0.0_f64;
    let mut refunds = 0.0_f64;
    let mut spent = 0.0_f64;
    let mut count: usize = 0;

    for t in txs {
        let ts = t.get_str("date").map(parse_iso_ms).unwrap_or(f64::NAN);
        if !same_month(ts, month_ms) {
            continue;
        }
        if is_spending(t) {
            spent += amount_of(t);
            count += 1;
        } else if is_income(t) {
            if t.get_str("categoryId") == Some(INCOME_ID) {
                income += amount_of(t);
            } else {
                refunds += amount_of(t);
            }
        }
    }
    let net = income + refunds - spent;
    let savings_rate = if income > 0.0 {
        Some((net / income) * 100.0)
    } else {
        None
    };
    JsonObj::with_capacity(6)
        .field("income", round_money(income))
        .field("refunds", round_money(refunds))
        .field("spent", round_money(spent))
        .field("net", round_money(net))
        .field("count", count)
        .nullable_num("savingsRate", savings_rate)
        .build()
}

/// Normalize description into lowercase single-space-separated merchant grouping key.
pub fn merchant_key_of_str(desc: &str) -> String {
    let mut out = String::with_capacity(desc.len());
    let mut prev_space = true;
    for ch in desc.trim().chars() {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        }
    }
    out
}

pub fn merchant_spending(txs: &[JsonValue], month_ms: f64, limit: usize) -> Vec<JsonValue> {
    group_spending(txs, month_ms, true, Some(limit))
}

pub fn account_spending(txs: &[JsonValue], month_ms: f64) -> Vec<JsonValue> {
    group_spending(txs, month_ms, false, None)
}

fn group_spending(
    txs: &[JsonValue],
    month_ms: f64,
    by_merchant: bool,
    limit: Option<usize>,
) -> Vec<JsonValue> {
    struct Grp {
        key: String,
        name: String,
        amount: f64,
        count: usize,
        category_id: JsonValue,
    }
    let mut groups: Vec<Grp> = Vec::new();
    let mut idx: HashMap<String, usize> = HashMap::new();

    for t in txs {
        if !is_spending(t) {
            continue;
        }
        let ts = t.get_str("date").map(parse_iso_ms).unwrap_or(f64::NAN);
        if !same_month(ts, month_ms) {
            continue;
        }
        let (key, name) = if by_merchant {
            let desc = t.get_str("description").unwrap_or("");
            let k = merchant_key_of_str(desc);
            if k.is_empty() {
                continue;
            }
            (k, desc.trim().to_owned())
        } else {
            let acc = t
                .get_str("account")
                .filter(|s| !s.is_empty())
                .unwrap_or("Not set");
            (acc.to_owned(), acc.to_owned())
        };
        if let Some(&pos) = idx.get(&key) {
            groups[pos].amount += amount_of(t);
            groups[pos].count += 1;
        } else {
            idx.insert(key.clone(), groups.len());
            groups.push(Grp {
                key,
                name,
                amount: amount_of(t),
                count: 1,
                category_id: t.get("categoryId").cloned().unwrap_or(JsonValue::Null),
            });
        }
    }

    let total: f64 = groups.iter().map(|g| g.amount).sum();
    let mut rows: Vec<(f64, JsonValue)> = groups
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
    rows.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(Ordering::Equal));
    if let Some(lim) = limit {
        rows.truncate(lim);
    }
    rows.into_iter().map(|(_, v)| v).collect()
}

pub fn spending_entries(
    txs: &[JsonValue],
    month_ms: f64,
    filter: &JsonValue,
) -> Vec<JsonValue> {
    let kind = filter.get_str("kind").unwrap_or("");
    let val = filter.get_str("value").unwrap_or("");
    let cat_ids: HashSet<String> = filter
        .get_array("categoryIds")
        .map(|a| a.iter().filter_map(|v| v.as_string_loose()).collect())
        .unwrap_or_default();

    let mut matched: Vec<JsonValue> = txs
        .iter()
        .filter(|t| {
            if !is_spending(t) {
                return false;
            }
            let ts = t.get_str("date").map(parse_iso_ms).unwrap_or(f64::NAN);
            if !same_month(ts, month_ms) {
                return false;
            }
            match kind {
                "merchant" => merchant_key_of_str(t.get_str("description").unwrap_or("")) == val,
                "account" => {
                    t.get_str("account")
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Not set")
                        == val
                }
                "day" => local_day_key(ts) == val,
                "category" => {
                    let cid = t.get_string_loose("categoryId").unwrap_or_default();
                    if cid == val {
                        true
                    } else {
                        !cat_ids.contains(&cid)
                            && format!(
                                "name:{}",
                                t.get_str("categoryName")
                                    .filter(|s| !s.is_empty())
                                    .unwrap_or("Other")
                            ) == val
                    }
                }
                _ => true,
            }
        })
        .cloned()
        .collect();
    sort_by_date_desc(&mut matched);
    matched
}

// ---- WASM JSON entry points ----

pub fn wasm_total_balance(val: JsonValue) -> Result<f64, String> {
    let arr = val.as_array().ok_or_else(|| "Expected categories array".to_owned())?;
    Ok(total_balance(arr))
}

pub fn wasm_monthly_budget(args: JsonValue) -> Result<f64, String> {
    let cats = args.get_array("categories").ok_or_else(|| "Missing categories".to_owned())?;
    let month_ms = args.get_f64("monthMs").unwrap_or_else(host::now_ms);
    Ok(monthly_budget(cats, month_ms))
}

pub fn wasm_weekly_budget(val: JsonValue) -> Result<f64, String> {
    let arr = val.as_array().ok_or_else(|| "Expected categories array".to_owned())?;
    Ok(weekly_budget(arr))
}

pub fn wasm_daily_budget(val: JsonValue) -> Result<f64, String> {
    let arr = val.as_array().ok_or_else(|| "Expected categories array".to_owned())?;
    Ok(daily_budget(arr))
}

pub fn wasm_spent_in_month(args: JsonValue) -> Result<f64, String> {
    let txs = args.get_array("txs").ok_or_else(|| "Missing txs".to_owned())?;
    let month_ms = args.get_f64("monthMs").unwrap_or_else(host::now_ms);
    Ok(spent_in_month(txs, month_ms))
}

pub fn wasm_income_in_month(args: JsonValue) -> Result<f64, String> {
    let txs = args.get_array("txs").ok_or_else(|| "Missing txs".to_owned())?;
    let month_ms = args.get_f64("monthMs").unwrap_or_else(host::now_ms);
    Ok(income_in_month(txs, month_ms))
}

pub fn wasm_spent_on_day(args: JsonValue) -> Result<f64, String> {
    let txs = args.get_array("txs").ok_or_else(|| "Missing txs".to_owned())?;
    let day_ms = args.get_f64("dayMs").unwrap_or_else(host::now_ms);
    Ok(spent_on_day(txs, day_ms))
}

pub fn wasm_cycle_pace(args: JsonValue) -> Result<JsonValue, String> {
    let cats = args.get_array("categories").ok_or_else(|| "Missing categories".to_owned())?;
    let txs = args.get_array("transactions").ok_or_else(|| "Missing transactions".to_owned())?;
    let start = args.get_str("cycleStartDate").unwrap_or("");
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    Ok(cycle_pace(cats, txs, start, now_ms))
}

pub fn wasm_bills_with_status(args: JsonValue) -> Result<JsonValue, String> {
    let bills = args.get_array("bills").ok_or_else(|| "Missing bills".to_owned())?;
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    Ok(JsonValue::Array(bills_with_status(bills, now_ms)))
}

pub fn wasm_subscription_monthly(val: JsonValue) -> Result<f64, String> {
    Ok(subscription_monthly(&val))
}

pub fn wasm_total_monthly_subscriptions(val: JsonValue) -> Result<f64, String> {
    let arr = val.as_array().ok_or_else(|| "Expected subs array".to_owned())?;
    Ok(total_monthly_subscriptions(arr))
}

pub fn wasm_upcoming_subscriptions(args: JsonValue) -> Result<JsonValue, String> {
    let subs = args.get_array("subs").ok_or_else(|| "Missing subs".to_owned())?;
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    let days = args.get_f64("days").map(|d| d as i32).unwrap_or(7);
    Ok(JsonValue::Array(upcoming_subscriptions(subs, now_ms, days)))
}

pub fn wasm_advance_due(args: JsonValue) -> Result<String, String> {
    let day_key = args.get_str("dayKey").unwrap_or("");
    let freq = args.get_str("frequency").unwrap_or("monthly");
    Ok(advance_due(day_key, freq))
}

pub fn wasm_project_month_spend(args: JsonValue) -> Result<f64, String> {
    let cats = args.get_array("categories").ok_or_else(|| "Missing categories".to_owned())?;
    let month_spent = args.get_num("monthSpent");
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    Ok(project_month_spend(cats, month_spent, now_ms))
}

pub fn wasm_overview(args: JsonValue) -> Result<JsonValue, String> {
    let cats = args.get_array("categories").ok_or_else(|| "Missing categories".to_owned())?;
    let txs = args.get_array("transactions").ok_or_else(|| "Missing transactions".to_owned())?;
    let bills = args.get_array("bills").unwrap_or(&[]);
    let start = args.get_str("cycleStartDate").unwrap_or("");
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    Ok(overview(cats, txs, bills, start, now_ms))
}

pub fn wasm_category_spending(args: JsonValue) -> Result<JsonValue, String> {
    let txs = args.get_array("txs").ok_or_else(|| "Missing txs".to_owned())?;
    let cats = args.get_array("categories").ok_or_else(|| "Missing categories".to_owned())?;
    let month_ms = args.get_f64("monthMs").unwrap_or_else(host::now_ms);
    Ok(JsonValue::Array(category_spending(txs, cats, month_ms)))
}

pub fn wasm_daily_series(args: JsonValue) -> Result<JsonValue, String> {
    let txs = args.get_array("txs").ok_or_else(|| "Missing txs".to_owned())?;
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    let range = args.get_f64("range").map(|r| r as i32).unwrap_or(7);
    Ok(daily_series(txs, now_ms, range))
}

pub fn wasm_month_comparison(args: JsonValue) -> Result<JsonValue, String> {
    let txs = args.get_array("txs").ok_or_else(|| "Missing txs".to_owned())?;
    let cats = args.get_array("categories").ok_or_else(|| "Missing categories".to_owned())?;
    let month_ms = args.get_f64("monthMs").unwrap_or_else(host::now_ms);
    Ok(month_comparison(txs, cats, month_ms))
}

pub fn wasm_heatmap(args: JsonValue) -> Result<JsonValue, String> {
    let txs = args.get_array("txs").ok_or_else(|| "Missing txs".to_owned())?;
    let month_ms = args.get_f64("monthMs").unwrap_or_else(host::now_ms);
    Ok(heatmap(txs, month_ms))
}

pub fn wasm_insights_for(args: JsonValue) -> Result<JsonValue, String> {
    let cats = args.get_array("categories").ok_or_else(|| "Missing categories".to_owned())?;
    let txs = args.get_array("transactions").ok_or_else(|| "Missing transactions".to_owned())?;
    let month_ms = args.get_f64("monthMs").unwrap_or_else(host::now_ms);
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    Ok(JsonValue::Array(insights_for(cats, txs, month_ms, now_ms)))
}

pub fn wasm_monthly_history(args: JsonValue) -> Result<JsonValue, String> {
    let txs = args.get_array("txs").ok_or_else(|| "Missing txs".to_owned())?;
    let limit = args.get_f64("limit").map(|l| l.max(0.0) as usize).unwrap_or(12);
    Ok(JsonValue::Array(monthly_history(txs, limit)))
}

pub fn wasm_update_streak(args: JsonValue) -> Result<JsonValue, String> {
    let streak = args.get_num("streak") as i64;
    let last_date = args.get_str("lastDate");
    let today_spent = args.get_num("todaySpent");
    let daily_limit = args.get_num("dailyLimit");
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    Ok(update_streak(streak, last_date, today_spent, daily_limit, now_ms).unwrap_or(JsonValue::Null))
}

pub fn wasm_goal_plan(args: JsonValue) -> Result<JsonValue, String> {
    let goal = args.get("goal").unwrap_or(&JsonValue::Null);
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    Ok(goal_plan(goal, now_ms))
}

pub fn wasm_cash_flow(args: JsonValue) -> Result<JsonValue, String> {
    let txs = args.get_array("txs").ok_or_else(|| "Missing txs".to_owned())?;
    let month_ms = args.get_f64("monthMs").unwrap_or_else(host::now_ms);
    Ok(cash_flow(txs, month_ms))
}

pub fn wasm_merchant_spending(args: JsonValue) -> Result<JsonValue, String> {
    let txs = args.get_array("txs").ok_or_else(|| "Missing txs".to_owned())?;
    let month_ms = args.get_f64("monthMs").unwrap_or_else(host::now_ms);
    let limit = args.get_f64("limit").map(|l| l.max(0.0) as usize).unwrap_or(8);
    Ok(JsonValue::Array(merchant_spending(txs, month_ms, limit)))
}

pub fn wasm_account_spending(args: JsonValue) -> Result<JsonValue, String> {
    let txs = args.get_array("txs").ok_or_else(|| "Missing txs".to_owned())?;
    let month_ms = args.get_f64("monthMs").unwrap_or_else(host::now_ms);
    Ok(JsonValue::Array(account_spending(txs, month_ms)))
}

pub fn wasm_spending_entries(args: JsonValue) -> Result<JsonValue, String> {
    let txs = args.get_array("txs").ok_or_else(|| "Missing txs".to_owned())?;
    let month_ms = args.get_f64("monthMs").unwrap_or_else(host::now_ms);
    let filter = args.get("filter").unwrap_or(&JsonValue::Null);
    Ok(JsonValue::Array(spending_entries(txs, month_ms, filter)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dates::{clear_tz_cache, format_iso_utc};
    use crate::host::{set_test_tz, TestTz};

    fn sample_cats() -> Vec<JsonValue> {
        vec![
            JsonObj::new()
                .field("id", "1")
                .field("name", "Grocery")
                .field("limit", 70)
                .field("balance", 50)
                .field("icon", "apple")
                .field("frequency", "weekly")
                .build(),
            JsonObj::new()
                .field("id", "3")
                .field("name", "Rent")
                .field("limit", 700)
                .field("balance", 700)
                .field("icon", "home")
                .field("frequency", "monthly")
                .build(),
        ]
    }

    #[test]
    fn pace_overview_forecast_bills_streak() {
        set_test_tz(TestTz::AmericaToronto);
        clear_tz_cache();
        let now = local_to_utc_ms(2026, 10, 28, 12, 0, 0, 0);
        let cats = sample_cats();
        let txs = vec![JsonObj::new()
            .field("id", "t1")
            .field("type", "expense")
            .field("amount", 20)
            .field("categoryId", "1")
            .field("categoryName", "Grocery")
            .field("date", format_iso_utc(local_to_utc_ms(2026, 10, 27, 10, 0, 0, 0)))
            .build()];
        let bills = vec![JsonObj::new()
            .field("id", "b")
            .field("amount", 100)
            .field("dueDay", 30)
            .build()];

        let o = overview(&cats, &txs, &bills, "2026-10-25T04:00:00.000Z", now);
        assert_eq!(o.get_num("balance"), 750.0);
        assert_eq!(o.get_num("unpaidBills"), 100.0);
        assert_eq!(o.get_num("safeToSpend"), 600.0);
        assert_eq!(o.get_num("monthSpent"), 20.0);

        // Early-month forecast test (Nov 2)
        let nov2 = local_to_utc_ms(2026, 11, 2, 12, 0, 0, 0);
        let nov1 = format_iso_utc(local_to_utc_ms(2026, 11, 1, 0, 0, 0, 0));
        let nov_txs = vec![JsonObj::new()
            .field("id", "t2")
            .field("type", "expense")
            .field("amount", 20)
            .field("categoryId", "1")
            .field("date", format_iso_utc(nov2))
            .build()];
        let o2 = overview(&cats, &nov_txs, &[], &nov1, nov2);
        let expected_budget = 700.0 + 70.0 * (30.0 / 7.0);
        assert!((o2.get_num("monthlyBudget") - expected_budget).abs() < 1e-5);
        assert!((o2.get_num("forecastMonthEnd") - (expected_budget * (2.0 / 30.0) - 20.0)).abs() < 0.1);

        // Bills clipping & advance_due
        let b = bills_with_status(
            &[
                JsonObj::new().field("id", "1").field("amount", 10).field("dueDay", 31).build(),
                JsonObj::new()
                    .field("id", "2")
                    .field("amount", 5)
                    .field("dueDay", 1)
                    .field("lastPaidMonth", "2026-9")
                    .build(),
            ],
            local_to_utc_ms(2026, 11, 30, 0, 0, 0, 0),
        );
        let b1 = b.iter().find(|x| x.get_str("id") == Some("1")).unwrap();
        assert_eq!(utc_ms_to_local(b1.get_f64("dueDateMs").unwrap()).unwrap().day, 30);
        assert!(b[0].get_bool("isOverdue"));
        assert_eq!(advance_due("2026-01-31", "monthly"), "2026-02-28");
        assert_eq!(advance_due("2026-10-28", "weekly"), "2026-11-04");

        // Streak
        let s1 = update_streak(4, Some("2026-10-27"), 5.0, 10.0, now).unwrap();
        assert_eq!(s1.get_num("streak"), 5.0);
        assert_eq!(s1.get_str("lastDate"), Some("2026-10-28"));
        assert_eq!(
            update_streak(4, Some("2026-10-20"), 5.0, 10.0, now)
                .unwrap()
                .get_num("streak"),
            1.0
        );
        assert!(update_streak(4, Some("2026-10-28"), 5.0, 10.0, now).is_none());
    }

    #[test]
    fn money_story_cash_flow_merchants_accounts() {
        set_test_tz(TestTz::AmericaToronto);
        clear_tz_cache();
        let month = local_to_utc_ms(2026, 11, 15, 12, 0, 0, 0);
        let d = |day: i32| format_iso_utc(local_to_utc_ms(2026, 11, day, 12, 0, 0, 0));
        let txs = vec![
            JsonObj::new().field("id", 1).field("type", "expense").field("amount", 4.5).field("description", "Tim Hortons").field("categoryId", "c").field("date", d(2)).field("account", "Neo").build(),
            JsonObj::new().field("id", 2).field("type", "expense").field("amount", 5.5).field("description", "tim  hortons").field("categoryId", "c").field("date", d(3)).field("account", "Neo").build(),
            JsonObj::new().field("id", 3).field("type", "expense").field("amount", 90).field("description", "Costco").field("categoryId", "g").field("date", d(4)).field("account", "BMO Mastercard").build(),
            JsonObj::new().field("id", 4).field("type", "expense").field("amount", 20).field("description", "Lunch").field("categoryId", "g").field("date", d(5)).build(),
            JsonObj::new().field("id", 5).field("type", "income").field("amount", 1000).field("description", "Payroll").field("categoryId", "income").field("date", d(6)).build(),
            JsonObj::new().field("id", 6).field("type", "income").field("amount", 10).field("description", "Refund").field("categoryId", "g").field("date", d(7)).build(),
            JsonObj::new().field("id", 7).field("type", "transfer").field("amount", 50).field("description", "Move").field("categoryId", "system").field("date", d(8)).build(),
            JsonObj::new().field("id", 8).field("type", "expense").field("amount", 999).field("description", "Old").field("categoryId", "g").field("date", format_iso_utc(local_to_utc_ms(2026, 10, 30, 12, 0, 0, 0))).build(),
        ];

        let f = cash_flow(&txs, month);
        assert_eq!(f.get_num("income"), 1000.0);
        assert_eq!(f.get_num("refunds"), 10.0);
        assert_eq!(f.get_num("spent"), 120.0);
        assert_eq!(f.get_num("net"), 890.0);
        assert_eq!(f.get_num("count"), 4.0);
        assert!((f.get_f64("savingsRate").unwrap() - 89.0).abs() < 1e-6);
        assert!(cash_flow(&[], month).get("savingsRate").unwrap().is_null());

        let m = merchant_spending(&txs, month, 8);
        assert_eq!(m[0].get_str("name"), Some("Costco"));
        assert_eq!(m[0].get_num("amount"), 90.0);
        let tim = m.iter().find(|x| x.get_str("key") == Some("tim hortons")).unwrap();
        assert_eq!(tim.get_num("amount"), 10.0);
        assert_eq!(tim.get_num("count"), 2.0);

        let entries = spending_entries(
            &txs,
            month,
            &JsonObj::new().field("kind", "merchant").field("value", "tim hortons").build(),
        );
        let ids: Vec<f64> = entries.iter().map(|t| t.get_num("id")).collect();
        assert_eq!(ids, vec![2.0, 1.0]);

        let a = account_spending(&txs, month);
        let pairs: Vec<(&str, f64)> = a
            .iter()
            .map(|x| (x.get_str("key").unwrap(), x.get_num("amount")))
            .collect();
        assert_eq!(pairs, vec![("BMO Mastercard", 90.0), ("Not set", 20.0), ("Neo", 10.0)]);
    }
}
