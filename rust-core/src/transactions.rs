//! Pure transaction operations matching `app/src/lib/transactions.js`.

use crate::dates::{format_iso_utc, parse_iso_ms};
use crate::host;
use crate::json::{JsonObj, JsonValue};
use crate::money::round_money;
use std::cell::Cell;
use std::cmp::Ordering;

pub const INCOME_ID: &str = "income";

thread_local! {
    static ID_COUNTER: Cell<u32> = const { Cell::new(0) };
}

pub fn new_id() -> String {
    let c = ID_COUNTER.with(|cell| {
        let next = (cell.get() + 1) % 1000;
        cell.set(next);
        next
    });
    let now = host::now_ms().max(0.0) as u64;
    let rand = host::random_u32() % 1000;
    format!("{}{:03}{}", now, c, rand)
}

#[inline]
pub fn tx_type(t: &JsonValue) -> &str {
    t.get_str("type")
        .filter(|s| !s.is_empty())
        .unwrap_or("expense")
}

#[inline]
pub fn is_budget_free_income(t: &JsonValue) -> bool {
    t.get_str("categoryId") == Some(INCOME_ID)
}

#[inline]
pub fn is_system_tx(t: &JsonValue) -> bool {
    t.get_str("categoryId") == Some("system") && tx_type(t) != "transfer"
}

#[inline]
pub fn is_spending(t: &JsonValue) -> bool {
    if !matches!(t, JsonValue::Object(_)) {
        return false;
    }
    let has_date = t.get_str("date").map_or(false, |d| !d.is_empty());
    has_date && t.get_str("categoryId") != Some("system") && tx_type(t) == "expense"
}

#[inline]
pub fn is_income(t: &JsonValue) -> bool {
    if !matches!(t, JsonValue::Object(_)) {
        return false;
    }
    let has_date = t.get_str("date").map_or(false, |d| !d.is_empty());
    has_date && t.get_str("categoryId") != Some("system") && tx_type(t) == "income"
}

#[inline]
pub fn id_matches(a: Option<&JsonValue>, b: Option<&JsonValue>) -> bool {
    match (a, b) {
        (Some(JsonValue::Str(sa)), Some(JsonValue::Str(sb))) => sa == sb,
        (Some(JsonValue::Num(na)), Some(JsonValue::Num(nb))) => na == nb,
        (Some(va), Some(vb)) => match (va.as_string_loose(), vb.as_string_loose()) {
            (Some(sa), Some(sb)) => sa == sb,
            _ => false,
        },
        _ => false,
    }
}

pub fn sort_by_date_desc(txs: &mut [JsonValue]) {
    // Pre-parse timestamps for O(N log N) sorting without repeated date parsing.
    let mut keyed: Vec<(f64, usize)> = txs
        .iter()
        .enumerate()
        .map(|(i, t)| (t.get_str("date").map(parse_iso_ms).unwrap_or(f64::NAN), i))
        .collect();
    keyed.sort_by(|(ta, _), (tb, _)| {
        if ta.is_nan() || tb.is_nan() {
            Ordering::Equal
        } else {
            tb.partial_cmp(ta).unwrap_or(Ordering::Equal)
        }
    });
    // Reorder in place via permutation.
    let mut temp: Vec<Option<JsonValue>> = txs.iter().cloned().map(Some).collect();
    for (dst, (_, src)) in keyed.into_iter().enumerate() {
        if let Some(item) = temp[src].take() {
            txs[dst] = item;
        }
    }
}

pub fn apply_transaction_impact(
    categories: &[JsonValue],
    tx: &JsonValue,
    direction: f64,
) -> Vec<JsonValue> {
    if !matches!(tx, JsonValue::Object(_)) {
        return categories.to_vec();
    }
    if tx.get_bool_opt("affectsBalance") == Some(false) {
        return categories.to_vec();
    }
    let amt = tx.get_num("amount");
    if tx_type(tx) == "transfer" {
        let from_id = tx.get("fromId").and_then(|v| v.as_string_loose());
        let to_id = tx.get("toId").and_then(|v| v.as_string_loose());
        let (Some(from_id), Some(to_id)) = (from_id, to_id) else {
            return categories.to_vec();
        };
        if from_id.is_empty() || to_id.is_empty() || amt == 0.0 {
            return categories.to_vec();
        }
        return categories
            .iter()
            .map(|c| {
                let cid = c.get_string_loose("id").unwrap_or_default();
                if cid == from_id {
                    let mut next = c.clone();
                    let bal = c.get_num("balance");
                    next.set("balance", JsonValue::from(round_money(bal - amt * direction)));
                    next
                } else if cid == to_id {
                    let mut next = c.clone();
                    let bal = c.get_num("balance");
                    next.set("balance", JsonValue::from(round_money(bal + amt * direction)));
                    next
                } else {
                    c.clone()
                }
            })
            .collect();
    }
    if tx.get_str("categoryId") == Some("system") || tx_type(tx) == "system" {
        return categories.to_vec();
    }
    let target_id = match tx.get("categoryId").and_then(|v| v.as_string_loose()) {
        Some(id) if !id.is_empty() => id,
        _ => return categories.to_vec(),
    };
    let delta = if tx_type(tx) == "income" { amt } else { -amt };
    categories
        .iter()
        .map(|c| {
            if c.get_string_loose("id").as_deref() != Some(target_id.as_str()) {
                return c.clone();
            }
            let mut next = c.clone();
            let bal = c.get_num("balance");
            next.set("balance", JsonValue::from(round_money(bal + delta * direction)));
            next
        })
        .collect()
}

pub fn build_transaction(args: &JsonValue) -> Result<JsonValue, String> {
    let kind = args.get_str("type").unwrap_or("expense");
    let is_expense = kind == "expense";
    let amount = args
        .get("amount")
        .and_then(|v| v.as_num_loose())
        .unwrap_or(0.0);
    let raw_desc = args.get_str("description").unwrap_or("").trim();
    let description = if raw_desc.is_empty() {
        if is_expense {
            "Expense"
        } else {
            "Income"
        }
    } else {
        raw_desc
    };
    let cat = args
        .get("category")
        .ok_or_else(|| "Missing category".to_owned())?;
    let cat_id = cat.get("id").cloned().unwrap_or(JsonValue::Str(String::new()));
    let cat_name = cat
        .get_str("name")
        .unwrap_or("")
        .to_owned();
    let now_iso = format_iso_utc(host::now_ms());
    let date = args
        .get_str("date")
        .filter(|s| !s.is_empty())
        .map(|s| s.to_owned())
        .unwrap_or_else(|| now_iso.clone());
    let recurring = args
        .get_str("recurring")
        .filter(|s| !s.is_empty())
        .unwrap_or("none");
    let mut tags: Vec<JsonValue> = Vec::new();
    if let Some(arr) = args.get_array("tags") {
        for item in arr {
            if !tags.iter().any(|existing| existing == item) {
                tags.push(item.clone());
            }
        }
    }
    let mut tx = JsonObj::with_capacity(12)
        .field("id", new_id())
        .field("date", date)
        .field("amount", round_money(amount))
        .field("description", description)
        .field("categoryId", cat_id)
        .field("categoryName", cat_name)
        .field("type", if is_expense { "expense" } else { "income" })
        .field("recurring", recurring)
        .field("tags", JsonValue::Array(tags))
        .field("createdAt", now_iso)
        .build();
    if let Some(extra_entries) = args.get("extra").and_then(|v| v.as_object()) {
        for (k, v) in extra_entries {
            tx.set(k.clone(), v.clone());
        }
    }
    Ok(tx)
}

pub fn build_transfer(args: &JsonValue) -> Result<JsonValue, String> {
    let from = args.get("from").ok_or_else(|| "Missing from".to_owned())?;
    let to = args.get("to").ok_or_else(|| "Missing to".to_owned())?;
    let from_id = from.get("id").cloned().unwrap_or(JsonValue::Str(String::new()));
    let to_id = to.get("id").cloned().unwrap_or(JsonValue::Str(String::new()));
    let from_name = from.get_str("name").unwrap_or("");
    let to_name = to.get_str("name").unwrap_or("");
    let amount = args
        .get("amount")
        .and_then(|v| v.as_num_loose())
        .unwrap_or(0.0);
    let now_iso = format_iso_utc(host::now_ms());
    let date = args
        .get_str("date")
        .filter(|s| !s.is_empty())
        .map(|s| s.to_owned())
        .unwrap_or_else(|| now_iso.clone());
    Ok(JsonObj::with_capacity(11)
        .field("id", new_id())
        .field("date", date)
        .field("amount", round_money(amount))
        .field("description", format!("Transfer: {} → {}", from_name, to_name))
        .field("categoryId", "system")
        .field("categoryName", "Transfer")
        .field("type", "transfer")
        .field("fromId", from_id)
        .field("toId", to_id)
        .field("recurring", "none")
        .field("createdAt", now_iso)
        .build())
}

pub fn add_transactions(mut state: JsonValue, txs: &[JsonValue]) -> JsonValue {
    let mut categories = state
        .get_array("categories")
        .map(|a| a.to_vec())
        .unwrap_or_default();
    for tx in txs {
        categories = apply_transaction_impact(&categories, tx, 1.0);
    }
    let existing = state
        .get_array("transactions")
        .map(|a| a.to_vec())
        .unwrap_or_default();
    let mut merged = Vec::with_capacity(txs.len() + existing.len());
    merged.extend(txs.iter().cloned());
    merged.extend(existing);
    sort_by_date_desc(&mut merged);
    state.set("categories", JsonValue::Array(categories));
    state.set("transactions", JsonValue::Array(merged));
    state
}

pub fn remove_transaction(mut state: JsonValue, id: &JsonValue) -> JsonValue {
    let txs = match state.get_array("transactions") {
        Some(a) => a,
        None => return state,
    };
    let found = txs.iter().find(|t| id_matches(t.get("id"), Some(id))).cloned();
    let Some(tx) = found else {
        return state;
    };
    let categories = state.get_array("categories").unwrap_or(&[]);
    let next_cats = apply_transaction_impact(categories, &tx, -1.0);
    let next_txs: Vec<JsonValue> = txs
        .iter()
        .filter(|t| !id_matches(t.get("id"), Some(id)))
        .cloned()
        .collect();
    state.set("categories", JsonValue::Array(next_cats));
    state.set("transactions", JsonValue::Array(next_txs));
    state
}

pub fn replace_transaction(mut state: JsonValue, next_tx: JsonValue) -> JsonValue {
    let next_id = next_tx.get("id").cloned();
    let txs = match state.get_array("transactions") {
        Some(a) => a,
        None => return state,
    };
    let prev = txs
        .iter()
        .find(|t| id_matches(t.get("id"), next_id.as_ref()))
        .cloned();
    let Some(prev) = prev else {
        return state;
    };
    let categories = state.get_array("categories").unwrap_or(&[]);
    let reversed = apply_transaction_impact(categories, &prev, -1.0);
    let next_cats = apply_transaction_impact(&reversed, &next_tx, 1.0);
    let mut next_txs: Vec<JsonValue> = txs
        .iter()
        .map(|t| {
            if id_matches(t.get("id"), next_id.as_ref()) {
                next_tx.clone()
            } else {
                t.clone()
            }
        })
        .collect();
    sort_by_date_desc(&mut next_txs);
    state.set("categories", JsonValue::Array(next_cats));
    state.set("transactions", JsonValue::Array(next_txs));
    state
}

pub fn restore_transaction(state: JsonValue, tx: JsonValue) -> JsonValue {
    let tx_id = tx.get("id");
    if let Some(txs) = state.get_array("transactions") {
        if txs.iter().any(|t| id_matches(t.get("id"), tx_id)) {
            return state;
        }
    }
    add_transactions(state, &[tx])
}

// ---- WASM JSON entry points ----

pub fn wasm_sort_by_date_desc(val: JsonValue) -> Result<JsonValue, String> {
    let mut arr = match val {
        JsonValue::Array(a) => a,
        _ => return Err("Expected array of transactions".into()),
    };
    sort_by_date_desc(&mut arr);
    Ok(JsonValue::Array(arr))
}

pub fn wasm_apply_transaction_impact(args: JsonValue) -> Result<JsonValue, String> {
    let cats = args
        .get_array("categories")
        .ok_or_else(|| "Missing categories".to_owned())?;
    let tx = args.get("tx").unwrap_or(&JsonValue::Null);
    let direction = args.get_f64("direction").unwrap_or(1.0);
    Ok(JsonValue::Array(apply_transaction_impact(cats, tx, direction)))
}

pub fn wasm_build_transaction(args: JsonValue) -> Result<JsonValue, String> {
    build_transaction(&args)
}

pub fn wasm_build_transfer(args: JsonValue) -> Result<JsonValue, String> {
    build_transfer(&args)
}

pub fn wasm_add_transactions(args: JsonValue) -> Result<JsonValue, String> {
    let state = args
        .get("state")
        .cloned()
        .ok_or_else(|| "Missing state".to_owned())?;
    let txs = args
        .get_array("txs")
        .ok_or_else(|| "Missing txs".to_owned())?;
    Ok(add_transactions(state, txs))
}

pub fn wasm_remove_transaction(args: JsonValue) -> Result<JsonValue, String> {
    let state = args
        .get("state")
        .cloned()
        .ok_or_else(|| "Missing state".to_owned())?;
    let id = args.get("id").ok_or_else(|| "Missing id".to_owned())?;
    Ok(remove_transaction(state, id))
}

pub fn wasm_replace_transaction(args: JsonValue) -> Result<JsonValue, String> {
    let state = args
        .get("state")
        .cloned()
        .ok_or_else(|| "Missing state".to_owned())?;
    let next_tx = args
        .get("nextTx")
        .cloned()
        .ok_or_else(|| "Missing nextTx".to_owned())?;
    Ok(replace_transaction(state, next_tx))
}

pub fn wasm_restore_transaction(args: JsonValue) -> Result<JsonValue, String> {
    let state = args
        .get("state")
        .cloned()
        .ok_or_else(|| "Missing state".to_owned())?;
    let tx = args
        .get("tx")
        .cloned()
        .ok_or_else(|| "Missing tx".to_owned())?;
    Ok(restore_transaction(state, tx))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_cats() -> Vec<JsonValue> {
        vec![
            JsonObj::new()
                .field("id", "1")
                .field("name", "Grocery")
                .field("limit", 70)
                .field("balance", 70)
                .field("frequency", "weekly")
                .build(),
            JsonObj::new()
                .field("id", "3")
                .field("name", "Rent")
                .field("limit", 700)
                .field("balance", 700)
                .field("frequency", "monthly")
                .build(),
        ]
    }

    #[test]
    fn adds_edits_deletes_and_restores_with_balance_changes() {
        let mut s = JsonObj::new()
            .field("categories", JsonValue::Array(sample_cats()))
            .field("transactions", JsonValue::Array(vec![]))
            .build();
        let tx = build_transaction(
            &JsonObj::new()
                .field("type", "expense")
                .field("amount", 20)
                .field("category", s.get_array("categories").unwrap()[0].clone())
                .build(),
        )
        .unwrap();
        s = add_transactions(s, &[tx.clone()]);
        assert_eq!(s.get_array("categories").unwrap()[0].get_num("balance"), 50.0);

        let mut edited = tx.clone();
        edited.set("amount", JsonValue::from(30));
        s = replace_transaction(s, edited.clone());
        assert_eq!(s.get_array("categories").unwrap()[0].get_num("balance"), 40.0);

        edited.set("type", JsonValue::from("income"));
        s = replace_transaction(s, edited);
        assert_eq!(s.get_array("categories").unwrap()[0].get_num("balance"), 100.0);

        let removed = s.get_array("transactions").unwrap()[0].clone();
        s = remove_transaction(s, tx.get("id").unwrap());
        assert_eq!(s.get_array("categories").unwrap()[0].get_num("balance"), 70.0);
        assert_eq!(s.get_array("transactions").unwrap().len(), 0);

        s = restore_transaction(s, removed);
        assert_eq!(s.get_array("categories").unwrap()[0].get_num("balance"), 100.0);
    }

    #[test]
    fn moves_money_with_transfers_and_reverses_them() {
        let mut s = JsonObj::new()
            .field("categories", JsonValue::Array(sample_cats()))
            .field("transactions", JsonValue::Array(vec![]))
            .build();
        let t = build_transfer(
            &JsonObj::new()
                .field("from", s.get_array("categories").unwrap()[1].clone())
                .field("to", s.get_array("categories").unwrap()[0].clone())
                .field("amount", 25)
                .build(),
        )
        .unwrap();
        s = add_transactions(s, &[t.clone()]);
        let bals: Vec<f64> = s
            .get_array("categories")
            .unwrap()
            .iter()
            .map(|c| c.get_num("balance"))
            .collect();
        assert_eq!(bals, vec![95.0, 675.0]);
        s = remove_transaction(s, t.get("id").unwrap());
        let bals2: Vec<f64> = s
            .get_array("categories")
            .unwrap()
            .iter()
            .map(|c| c.get_num("balance"))
            .collect();
        assert_eq!(bals2, vec![70.0, 700.0]);
    }

    #[test]
    fn legacy_zero_amount_transfer_is_noop() {
        let cats = sample_cats();
        let legacy = JsonObj::new()
            .field("type", "transfer")
            .field("categoryId", "system")
            .field("amount", 0)
            .build();
        assert_eq!(apply_transaction_impact(&cats, &legacy, -1.0), cats);
    }
}
