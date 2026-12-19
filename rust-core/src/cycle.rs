//! Weekly budget cycle renewal matching `app/src/lib/cycle.js`.

use crate::dates::{
    add_days, format_iso_utc, get_next_sunday, parse_iso_ms, utc_ms_to_local,
};
use crate::host;
use crate::json::{JsonObj, JsonValue};
use crate::money::{js_round, round_money};
use crate::transactions::{
    apply_transaction_impact, is_spending, new_id, sort_by_date_desc, INCOME_ID,
};

pub const ROLLOVER_CAP: f64 = 0.5;
const MAX_CATCH_UP: usize = 60;

#[inline]
pub fn is_recurring_template(t: &JsonValue) -> bool {
    if !matches!(t, JsonValue::Object(_)) {
        return false;
    }
    let rec = t.get_str("recurring").unwrap_or("");
    if rec != "weekly" && rec != "monthly" {
        return false;
    }
    !t.get("recurringSourceId")
        .map(|v| v.is_truthy())
        .unwrap_or(false)
}

#[inline]
pub fn rollover_for(limit: f64, balance: f64) -> f64 {
    let limit = if limit.is_finite() { limit } else { 0.0 };
    let balance = if balance.is_finite() { balance } else { 0.0 };
    if balance < 0.0 {
        balance
    } else {
        balance.min(limit * ROLLOVER_CAP)
    }
}

/// Start of the budget period a category is currently in (UTC ms).
/// Weekly budgets follow the cycle; monthly ones started at the first cycle of this month.
pub fn period_start_for_ms(is_monthly: bool, cycle_start_ms: f64) -> f64 {
    if !is_monthly || !cycle_start_ms.is_finite() {
        return cycle_start_ms;
    }
    let start_month = match utc_ms_to_local(cycle_start_ms) {
        Some(p) => (p.year, p.month),
        None => return cycle_start_ms,
    };
    let mut s = cycle_start_ms;
    for _ in 0..6 {
        let prev = add_days(s, -7);
        match utc_ms_to_local(prev) {
            Some(p) if (p.year, p.month) == start_month => s = prev,
            _ => break,
        }
    }
    s
}

pub fn period_start_for(category: &JsonValue, cycle_start_date: &str) -> f64 {
    let start_ms = parse_iso_ms(cycle_start_date);
    let is_monthly = category.get_str("frequency") == Some("monthly");
    period_start_for_ms(is_monthly, start_ms)
}

pub fn rollover_preview(categories: &[JsonValue], cycle_start_date: &str) -> Vec<JsonValue> {
    let start_ms = parse_iso_ms(cycle_start_date);
    let boundary_ms = get_next_sunday(start_ms);
    let is_new_month = match (utc_ms_to_local(start_ms), utc_ms_to_local(boundary_ms)) {
        (Some(s), Some(b)) => b.month != s.month || b.year != s.year,
        _ => false,
    };
    categories
        .iter()
        .map(|c| {
            let resets = c.get_str("frequency") != Some("monthly") || is_new_month;
            let limit = c.get_num("limit");
            let balance = c.get_num("balance");
            let rollover = if resets {
                round_money(rollover_for(limit, balance))
            } else {
                0.0
            };
            let next_balance = if resets {
                round_money(limit + rollover)
            } else {
                balance
            };
            let mut out = c.clone();
            out.set("resets", JsonValue::Bool(resets));
            out.set("rollover", JsonValue::from(rollover));
            out.set("nextBalance", JsonValue::from(next_balance));
            out
        })
        .collect()
}

fn renew_once(mut state: JsonValue, start_ms: f64, boundary_ms: f64) -> (JsonValue, bool) {
    let is_new_month = match (utc_ms_to_local(start_ms), utc_ms_to_local(boundary_ms)) {
        (Some(s), Some(b)) => b.month != s.month || b.year != s.year,
        _ => false,
    };
    let cycle_number = state.get_num("weeksTracked").max(1.0) as i64;
    let next_weeks = cycle_number + 1;

    let orig_txs = state
        .get_array("transactions")
        .map(|a| a.to_vec())
        .unwrap_or_default();
    let orig_cats = state
        .get_array("categories")
        .map(|a| a.to_vec())
        .unwrap_or_default();

    let mut spent_in_cycle = 0.0;
    for t in &orig_txs {
        if is_spending(t) {
            if let Some(ds) = t.get_str("date") {
                let ts = parse_iso_ms(ds);
                if ts.is_finite() && ts >= start_ms && ts < boundary_ms {
                    spent_in_cycle += t.get_num("amount");
                }
            }
        }
    }

    let cat_summary: Vec<JsonValue> = orig_cats
        .iter()
        .map(|c| {
            let limit = c.get_num("limit");
            let balance = c.get_num("balance");
            JsonObj::with_capacity(4)
                .field("name", c.get_str("name").unwrap_or(""))
                .field("limit", limit)
                .field("balance", balance)
                .field("spent", round_money(limit - balance))
                .build()
        })
        .collect();

    let no_overdraft = orig_cats.iter().all(|c| c.get_num("balance") >= 0.0);

    let mut rollover_parts: Vec<String> = Vec::new();
    let mut categories: Vec<JsonValue> = orig_cats
        .iter()
        .map(|c| {
            let reset = c.get_str("frequency") != Some("monthly") || is_new_month;
            if !reset {
                return c.clone();
            }
            let limit = c.get_num("limit");
            let balance = c.get_num("balance");
            let rollover = round_money(rollover_for(limit, balance));
            let name = c.get_str("name").unwrap_or("");
            let rounded = js_round(rollover) as i64;
            rollover_parts.push(format!(
                "{}: {}{}",
                name,
                if rollover >= 0.0 { "+" } else { "" },
                rounded
            ));
            let mut next = c.clone();
            next.set("balance", JsonValue::from(round_money(limit + rollover)));
            next.set("lastRollover", JsonValue::from(rollover));
            next
        })
        .collect();

    let rollover_summary = rollover_parts.join(", ");
    let cycle_entry = JsonObj::with_capacity(6)
        .field("cycle", cycle_number)
        .field("startDate", format_iso_utc(start_ms))
        .field("endDate", format_iso_utc(boundary_ms))
        .field("totalSpent", round_money(spent_in_cycle))
        .field("categorySummary", JsonValue::Array(cat_summary))
        .field("rolloverSummary", rollover_summary.as_str())
        .build();

    let cat_ids: Vec<String> = categories
        .iter()
        .filter_map(|c| c.get_string_loose("id"))
        .collect();
    let templates: Vec<&JsonValue> = orig_txs
        .iter()
        .filter(|t| {
            if !is_recurring_template(t) {
                return false;
            }
            let rec = t.get_str("recurring").unwrap_or("");
            if rec != "weekly" && !is_new_month {
                return false;
            }
            let cid = t.get_string_loose("categoryId").unwrap_or_default();
            cid == INCOME_ID || cat_ids.iter().any(|id| id == &cid)
        })
        .collect();

    let now_iso = format_iso_utc(host::now_ms());
    let mut generated: Vec<JsonValue> = Vec::with_capacity(templates.len());
    for (i, tpl) in templates.iter().enumerate() {
        let mut tx = (*tpl).clone();
        let tpl_id = tpl.get("id").cloned().unwrap_or(JsonValue::Str(String::new()));
        let tpl_desc = tpl.get_str("description").unwrap_or("");
        tx.set("id", JsonValue::Str(new_id()));
        tx.set(
            "date",
            JsonValue::Str(format_iso_utc(boundary_ms + 1000.0 + i as f64)),
        );
        tx.set("description", JsonValue::Str(format!("🔁 {}", tpl_desc)));
        tx.set("recurring", JsonValue::Str("none".into()));
        tx.set("recurringSourceId", tpl_id);
        tx.set("createdAt", JsonValue::Str(now_iso.clone()));
        tx.remove("updatedAt");
        categories = apply_transaction_impact(&categories, &tx, 1.0);
        generated.push(tx);
    }

    let log_desc = if rollover_summary.is_empty() {
        format!("🔄 Cycle {} started", next_weeks)
    } else {
        format!("🔄 Cycle {} started (rollover: {})", next_weeks, rollover_summary)
    };
    let log = JsonObj::with_capacity(7)
        .field("id", new_id())
        .field("date", format_iso_utc(boundary_ms))
        .field("amount", 0)
        .field("description", log_desc)
        .field("categoryId", "system")
        .field("categoryName", "System")
        .field("type", "system")
        .build();

    let mut next_txs = Vec::with_capacity(generated.len() + 1 + orig_txs.len());
    for tx in generated.into_iter().rev() {
        next_txs.push(tx);
    }
    next_txs.push(log);
    next_txs.extend(orig_txs);

    let mut history = state
        .get_array("cycleHistory")
        .map(|a| a.to_vec())
        .unwrap_or_default();
    history.push(cycle_entry);
    if history.len() > 52 {
        let drop_n = history.len() - 52;
        history.drain(0..drop_n);
    }

    state.set("categories", JsonValue::Array(categories));
    state.set("transactions", JsonValue::Array(next_txs));
    state.set("weeksTracked", JsonValue::from(next_weeks));
    state.set("cycleStartDate", JsonValue::Str(format_iso_utc(boundary_ms)));
    state.set("cycleHistory", JsonValue::Array(history));
    (state, no_overdraft)
}

pub fn renew_cycles(state: JsonValue, now_ms: f64) -> JsonValue {
    let start_str = state.get_str("cycleStartDate").unwrap_or("");
    let mut start_ms = parse_iso_ms(start_str);
    if !start_ms.is_finite() || !now_ms.is_finite() {
        return JsonObj::with_capacity(3)
            .field("state", state)
            .field("renewed", 0)
            .field("noOverdraft", false)
            .build();
    }
    let mut current = state;
    let mut renewed: usize = 0;
    let mut no_overdraft = true;
    while renewed < MAX_CATCH_UP {
        let boundary = get_next_sunday(start_ms);
        if !boundary.is_finite() || now_ms < boundary {
            break;
        }
        let (next_state, step_ok) = renew_once(current, start_ms, boundary);
        current = next_state;
        no_overdraft = no_overdraft && step_ok;
        start_ms = boundary;
        renewed += 1;
    }
    if renewed == 0 {
        return JsonObj::with_capacity(3)
            .field("state", current)
            .field("renewed", 0)
            .field("noOverdraft", false)
            .build();
    }
    if let Some(txs) = current.get_mut("transactions").and_then(|v| v.as_array_mut()) {
        sort_by_date_desc(txs);
    }
    JsonObj::with_capacity(3)
        .field("state", current)
        .field("renewed", renewed)
        .field("noOverdraft", no_overdraft)
        .build()
}

// ---- WASM JSON entry points ----

pub fn wasm_period_start_for(args: JsonValue) -> Result<f64, String> {
    let cat = args.get("category").unwrap_or(&JsonValue::Null);
    let cycle_start = args.get_str("cycleStartDate").unwrap_or("");
    Ok(period_start_for(cat, cycle_start))
}

pub fn wasm_rollover_preview(args: JsonValue) -> Result<JsonValue, String> {
    let cats = args
        .get_array("categories")
        .ok_or_else(|| "Missing categories".to_owned())?;
    let cycle_start = args.get_str("cycleStartDate").unwrap_or("");
    Ok(JsonValue::Array(rollover_preview(cats, cycle_start)))
}

pub fn wasm_renew_cycles(args: JsonValue) -> Result<JsonValue, String> {
    let state = args
        .get("state")
        .cloned()
        .ok_or_else(|| "Missing state".to_owned())?;
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    Ok(renew_cycles(state, now_ms))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dates::{clear_tz_cache, local_day_key, local_to_utc_ms};
    use crate::host::{set_test_tz, TestTz};
    use crate::transactions::{add_transactions, build_transaction};

    fn base_state(cycle_start_iso: &str) -> JsonValue {
        JsonObj::new()
            .field(
                "categories",
                JsonValue::Array(vec![
                    JsonObj::new()
                        .field("id", "1")
                        .field("name", "Grocery")
                        .field("limit", 70)
                        .field("balance", 70)
                        .field("icon", "apple")
                        .field("frequency", "weekly")
                        .field("order", 0)
                        .build(),
                    JsonObj::new()
                        .field("id", "3")
                        .field("name", "Rent")
                        .field("limit", 700)
                        .field("balance", 700)
                        .field("icon", "home")
                        .field("frequency", "monthly")
                        .field("order", 1)
                        .build(),
                ]),
            )
            .field("transactions", JsonValue::Array(vec![]))
            .field("cycleStartDate", cycle_start_iso)
            .field("weeksTracked", 1)
            .field("cycleHistory", JsonValue::Array(vec![]))
            .build()
    }

    #[test]
    fn renews_weekly_and_monthly_and_catches_up() {
        set_test_tz(TestTz::AmericaToronto);
        clear_tz_cache();

        // Before cycle ends
        let s = base_state("2026-10-25T04:00:00.000Z");
        let res = renew_cycles(s.clone(), local_to_utc_ms(2026, 10, 31, 23, 0, 0, 0));
        assert_eq!(res.get_num("renewed"), 0.0);

        // Weekly reset with 50% cap, monthly untouched mid-month
        let oct11 = format_iso_utc(local_to_utc_ms(2026, 10, 11, 0, 0, 0, 0));
        let mut s2 = base_state(&oct11);
        s2.get_mut("categories").unwrap().as_array_mut().unwrap()[0]
            .set("balance", JsonValue::from(60));
        s2.get_mut("categories").unwrap().as_array_mut().unwrap()[1]
            .set("balance", JsonValue::from(100));
        let res2 = renew_cycles(s2, local_to_utc_ms(2026, 10, 19, 9, 0, 0, 0));
        assert_eq!(res2.get_num("renewed"), 1.0);
        let st2 = res2.get("state").unwrap();
        assert_eq!(st2.get_array("categories").unwrap()[0].get_num("balance"), 105.0);
        assert_eq!(st2.get_array("categories").unwrap()[1].get_num("balance"), 100.0);
        assert_eq!(st2.get_num("weeksTracked"), 2.0);
        assert_eq!(
            local_day_key(parse_iso_ms(st2.get_str("cycleStartDate").unwrap())),
            "2026-10-18"
        );

        // Overspending carries forward & monthly resets on new month
        let mut s3 = base_state("2026-10-25T04:00:00.000Z");
        s3.get_mut("categories").unwrap().as_array_mut().unwrap()[0]
            .set("balance", JsonValue::from(-10));
        s3.get_mut("categories").unwrap().as_array_mut().unwrap()[1]
            .set("balance", JsonValue::from(50));
        let res3 = renew_cycles(s3, local_to_utc_ms(2026, 11, 1, 8, 0, 0, 0));
        let st3 = res3.get("state").unwrap();
        assert_eq!(st3.get_array("categories").unwrap()[0].get_num("balance"), 60.0);
        assert_eq!(st3.get_array("categories").unwrap()[1].get_num("balance"), 750.0);

        // Catch up 4 missed weeks across Oct -> Nov
        let oct4 = format_iso_utc(local_to_utc_ms(2026, 10, 4, 0, 0, 0, 0));
        let s4 = base_state(&oct4);
        let res4 = renew_cycles(s4, local_to_utc_ms(2026, 11, 2, 0, 0, 0, 0));
        assert_eq!(res4.get_num("renewed"), 4.0);
        let st4 = res4.get("state").unwrap();
        assert_eq!(st4.get_num("weeksTracked"), 5.0);
        assert_eq!(
            local_day_key(parse_iso_ms(st4.get_str("cycleStartDate").unwrap())),
            "2026-11-01"
        );
    }

    #[test]
    fn recurring_templates_fire_once_without_multiplying() {
        set_test_tz(TestTz::AmericaToronto);
        clear_tz_cache();
        let oct4 = format_iso_utc(local_to_utc_ms(2026, 10, 4, 0, 0, 0, 0));
        let mut s = base_state(&oct4);
        let tpl = build_transaction(
            &JsonObj::new()
                .field("type", "expense")
                .field("amount", 10)
                .field("category", s.get_array("categories").unwrap()[0].clone())
                .field("recurring", "weekly")
                .field("date", format_iso_utc(local_to_utc_ms(2026, 10, 5, 0, 0, 0, 0)))
                .build(),
        )
        .unwrap();
        let tpl_id = tpl.get_str("id").unwrap().to_owned();
        s = add_transactions(s, &[tpl]);
        for day in [11, 18, 25] {
            let res = renew_cycles(s, local_to_utc_ms(2026, 10, day, 9, 0, 0, 0));
            s = res.get("state").unwrap().clone();
        }
        let txs = s.get_array("transactions").unwrap();
        let copies: Vec<&JsonValue> = txs
            .iter()
            .filter(|t| t.get_str("recurringSourceId") == Some(tpl_id.as_str()))
            .collect();
        assert_eq!(copies.len(), 3);
        assert!(copies.iter().all(|t| t.get_str("recurring") == Some("none")));
        assert_eq!(
            txs.iter()
                .filter(|t| t.get_str("recurring") == Some("weekly"))
                .count(),
            1
        );
    }
}
