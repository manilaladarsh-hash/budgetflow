//! Quick-add link parser and planner (Apple Pay via iPhone Shortcuts / automations)
//! matching `app/src/lib/quickadd.js`.

use crate::dates::parse_iso_ms;
use crate::host;
use crate::importer::parse_money;
use crate::json::{JsonObj, JsonValue};
use crate::merchants::{clean_merchant, history_index, merchant_key, suggest_category};
use crate::money::round_money;
use crate::transactions::build_transaction;
use std::collections::HashMap;

const DUPLICATE_WINDOW_MS: f64 = 3.0 * 60.0 * 1000.0;

fn safe_decode(s: &str) -> String {
    let plus_replaced = s.replace('+', " ");
    let bytes = plus_replaced.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return s.to_owned();
            }
            let Some(hi) = hex_val(bytes[i + 1]) else {
                return s.to_owned();
            };
            let Some(lo) = hex_val(bytes[i + 2]) else {
                return s.to_owned();
            };
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_owned())
}

#[inline]
fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn first_non_empty<'a>(map: &'a HashMap<String, String>, keys: &[&str]) -> &'a str {
    for k in keys {
        if let Some(v) = map.get(*k) {
            if !v.is_empty() {
                return v.as_str();
            }
        }
    }
    ""
}

pub fn parse_quick_add(query: &str) -> Option<JsonValue> {
    let mut params: HashMap<String, String> = HashMap::new();
    for pair in query.split('&') {
        if let Some(i) = pair.find('=') {
            if i == 0 {
                continue;
            }
            let k = safe_decode(&pair[..i]).to_lowercase();
            let v = safe_decode(&pair[i + 1..]).trim().to_owned();
            params.insert(k, v);
        }
    }
    let raw_amt = params
        .get("amount")
        .or_else(|| params.get("a"))
        .map(|s| s.as_str())
        .unwrap_or("");
    let amount = parse_money(raw_amt)?.abs();
    if !amount.is_finite() || amount <= 0.0 {
        return None;
    }
    let merchant: String = first_non_empty(&params, &["merchant", "m", "note", "description"])
        .chars()
        .take(80)
        .collect();
    let card: String = first_non_empty(&params, &["card", "account"])
        .chars()
        .take(30)
        .collect();
    let kind = if params.get("type").map(|s| s.as_str()) == Some("income") {
        "income"
    } else {
        "expense"
    };
    let auto_str = params
        .get("auto")
        .map(|s| s.to_lowercase())
        .unwrap_or_default();
    let auto = matches!(auto_str.as_str(), "1" | "true" | "yes");
    let category = first_non_empty(&params, &["category", "budget"]).to_owned();

    Some(
        JsonObj::with_capacity(6)
            .field("amount", round_money(amount))
            .field("merchant", merchant)
            .field("card", card)
            .field("type", kind)
            .field("auto", auto)
            .field("category", category)
            .build(),
    )
}

pub fn plan_quick_add(request: &JsonValue, state: &JsonValue, now_ms: f64) -> Result<JsonValue, String> {
    let categories = state.get_array("categories").unwrap_or(&[]);
    let transactions = state.get_array("transactions").unwrap_or(&[]);
    let rules = state.get_array("importRules").unwrap_or(&[]);

    let req_merchant = request.get_str("merchant").unwrap_or("");
    let req_type = request.get_str("type").unwrap_or("expense");
    let req_amount = request.get_num("amount");
    let req_card = request.get_str("card").unwrap_or("");
    let req_auto = request.get_bool("auto");
    let req_category = request.get_str("category").unwrap_or("");

    let cleaned = clean_merchant(req_merchant);
    let description = if !cleaned.is_empty() {
        cleaned
    } else if !req_merchant.is_empty() {
        req_merchant.to_owned()
    } else if req_type == "income" {
        "Income".to_owned()
    } else {
        "Apple Pay".to_owned()
    };
    let key = merchant_key(req_merchant);

    let mut extra_builder = JsonObj::with_capacity(3).field("source", "applepay");
    if !req_card.is_empty() {
        extra_builder = extra_builder.field("account", req_card);
    }
    if !req_merchant.is_empty() {
        extra_builder = extra_builder.field("originalDescription", req_merchant);
    }
    let extra = extra_builder.build();

    // Duplicate check within 3 minutes
    for t in transactions {
        if t.get_str("source") != Some("applepay") {
            continue;
        }
        if (t.get_num("amount") - req_amount).abs() >= 0.01 {
            continue;
        }
        let orig = t
            .get_str("originalDescription")
            .filter(|s| !s.is_empty())
            .or_else(|| t.get_str("description"))
            .unwrap_or("");
        if merchant_key(orig) != key {
            continue;
        }
        let ts_str = t
            .get_str("createdAt")
            .filter(|s| !s.is_empty())
            .or_else(|| t.get_str("date"))
            .unwrap_or("");
        let ts_ms = parse_iso_ms(ts_str);
        if ts_ms.is_finite() && (now_ms - ts_ms) < DUPLICATE_WINDOW_MS {
            return Ok(JsonObj::with_capacity(2)
                .field("action", "duplicate")
                .field("transaction", t.clone())
                .build());
        }
    }

    let named = if !req_category.is_empty() {
        let want = req_category.to_lowercase();
        categories
            .iter()
            .find(|c| c.get_str("name").unwrap_or("").to_lowercase() == want)
    } else {
        None
    };

    let suggestion = if let Some(cat) = named {
        Some(
            JsonObj::with_capacity(2)
                .field(
                    "categoryId",
                    cat.get("id").cloned().unwrap_or(JsonValue::Str(String::new())),
                )
                .field("source", "rule")
                .build(),
        )
    } else {
        let hist = history_index(transactions);
        suggest_category(req_merchant, None, categories, rules, Some(&hist))
    };

    let suggested_cat_id = suggestion
        .as_ref()
        .and_then(|s| s.get_string_loose("categoryId"))
        .unwrap_or_default();

    let add_options = JsonObj::with_capacity(3)
        .field("type", req_type)
        .field("categoryId", suggested_cat_id.as_str())
        .field(
            "prefill",
            JsonObj::with_capacity(3)
                .field("amount", req_amount)
                .field("description", description.as_str())
                .field("extra", extra.clone())
                .build(),
        )
        .build();

    if suggestion.as_ref().map(|s| s.get_bool("skip")).unwrap_or(false) {
        return Ok(JsonObj::with_capacity(2)
            .field("action", "skipped")
            .field("addOptions", add_options)
            .build());
    }

    let matched_cat = if !suggested_cat_id.is_empty() {
        categories
            .iter()
            .find(|c| c.get_string_loose("id").as_deref() == Some(suggested_cat_id.as_str()))
    } else {
        None
    };

    if req_auto {
        if let Some(cat) = matched_cat {
            let tx = build_transaction(
                &JsonObj::with_capacity(5)
                    .field("type", req_type)
                    .field("amount", req_amount)
                    .field("description", description.as_str())
                    .field("category", cat.clone())
                    .field("extra", extra)
                    .build(),
            )?;
            return Ok(JsonObj::with_capacity(3)
                .field("action", "add")
                .field("suggestion", suggestion.unwrap_or(JsonValue::Null))
                .field("transaction", tx)
                .build());
        }
    }

    Ok(JsonObj::with_capacity(3)
        .field("action", "confirm")
        .field("suggestion", suggestion.unwrap_or(JsonValue::Null))
        .field("addOptions", add_options)
        .build())
}

// ---- WASM JSON entry points ----

pub fn wasm_parse_quick_add(query: &str) -> Result<JsonValue, String> {
    Ok(parse_quick_add(query).unwrap_or(JsonValue::Null))
}

pub fn wasm_plan_quick_add(args: JsonValue) -> Result<JsonValue, String> {
    let request = args
        .get("request")
        .ok_or_else(|| "Missing request".to_owned())?;
    let state = args.get("state").ok_or_else(|| "Missing state".to_owned())?;
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    plan_quick_add(request, state, now_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_quick_add_links() {
        let q = parse_quick_add("amount=CA%246.45&merchant=Starbucks&card=Amex%20Cobalt&auto=1").unwrap();
        assert_eq!(q.get_num("amount"), 6.45);
        assert_eq!(q.get_str("merchant"), Some("Starbucks"));
        assert_eq!(q.get_str("card"), Some("Amex Cobalt"));
        assert!(q.get_bool("auto"));
        assert_eq!(q.get_str("type"), Some("expense"));

        let q2 = parse_quick_add("a=6,45+%24&m=Tim+Hortons").unwrap();
        assert_eq!(q2.get_num("amount"), 6.45);
        assert_eq!(q2.get_str("merchant"), Some("Tim Hortons"));

        assert!(parse_quick_add("merchant=NoAmount").is_none());
    }

    #[test]
    fn plans_quick_add_actions_add_duplicate_skip_confirm() {
        let now_ms = parse_iso_ms("2026-11-15T15:00:00.000Z");
        let cats = vec![
            JsonObj::new()
                .field("id", "c1")
                .field("name", "Coffee")
                .field("limit", 40)
                .field("balance", 40)
                .field("frequency", "weekly")
                .build(),
        ];
        let state = JsonObj::new()
            .field("categories", JsonValue::Array(cats.clone()))
            .field("transactions", JsonValue::Array(vec![]))
            .field("importRules", JsonValue::Array(vec![]))
            .build();

        // Auto-add matching Coffee via merchant concept
        let req = parse_quick_add("amount=6.45&merchant=STARBUCKS%20%231234&card=Amex&auto=1").unwrap();
        let plan = plan_quick_add(&req, &state, now_ms).unwrap();
        assert_eq!(plan.get_str("action"), Some("add"));
        let created_tx = plan.get("transaction").unwrap().clone();
        assert_eq!(created_tx.get_str("description"), Some("Starbucks"));
        assert_eq!(created_tx.get_str("account"), Some("Amex"));
        assert_eq!(created_tx.get_str("source"), Some("applepay"));

        // Duplicate within 3-minute window
        let mut state_with_tx = state.clone();
        let mut dup_tx = created_tx;
        dup_tx.set("createdAt", JsonValue::Str("2026-11-15T14:58:30.000Z".into()));
        state_with_tx.set("transactions", JsonValue::Array(vec![dup_tx]));
        let plan_dup = plan_quick_add(&req, &state_with_tx, now_ms).unwrap();
        assert_eq!(plan_dup.get_str("action"), Some("duplicate"));

        // Skipped by rule
        let mut state_skip = state.clone();
        state_skip.set(
            "importRules",
            JsonValue::Array(vec![JsonObj::new()
                .field("id", "r1")
                .field("match", "STARBUCKS")
                .field("mode", "merchant")
                .field("action", "skip")
                .build()]),
        );
        let plan_skip = plan_quick_add(&req, &state_skip, now_ms).unwrap();
        assert_eq!(plan_skip.get_str("action"), Some("skipped"));

        // Confirm when auto=0
        let req_confirm = parse_quick_add("amount=6.45&merchant=Starbucks&auto=0").unwrap();
        let plan_confirm = plan_quick_add(&req_confirm, &state, now_ms).unwrap();
        assert_eq!(plan_confirm.get_str("action"), Some("confirm"));
    }
}
