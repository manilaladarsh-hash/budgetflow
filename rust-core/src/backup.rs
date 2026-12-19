//! JSON backup/restore, state normalization, category sorting, and CSV export
//! matching `app/src/lib/backup.js` and `app/src/lib/storage.js`.

use crate::dates::{format_iso_utc, local_day_key, parse_iso_ms, start_of_week_sunday};
use crate::host;
use crate::json::{format_js_f64, parse_json, JsonObj, JsonValue};
use crate::money::js_round;
use crate::transactions::sort_by_date_desc;

pub const BACKUP_VERSION: i32 = 3;

const DEFAULT_TAGS: [&str; 5] = ["food", "transport", "fun", "bills", "health"];
const VALID_AI_MODELS: [&str; 4] = [
    "gemini-helium",
    "gemini-3.5-flash-lite",
    "gemini-4-neon",
    "gemini-4-carbon",
];

fn normalize_ai_model(raw: Option<&str>) -> &'static str {
    match raw {
        Some("gemini-helium") => "gemini-helium",
        Some("gemini-3.5-flash-lite")
        | Some("gemini-3.1-flash-lite")
        | Some("gemini-2.5-flash-lite")
        | Some("gemini-2.5-flash") => "gemini-3.5-flash-lite",
        Some("gemini-4-neon") => "gemini-4-neon",
        Some("gemini-4-carbon") | Some("gemini-4-argon") => "gemini-4-carbon",
        _ => VALID_AI_MODELS[0],
    }
}

fn initial_categories() -> Vec<JsonValue> {
    vec![
        JsonObj::new()
            .field("id", "1")
            .field("name", "Grocery")
            .field("limit", 70)
            .field("balance", 70)
            .field("icon", "apple")
            .field("frequency", "weekly")
            .field("color", "text-neon-green")
            .field("pinned", false)
            .field("order", 0)
            .build(),
        JsonObj::new()
            .field("id", "2")
            .field("name", "Shopping")
            .field("limit", 65)
            .field("balance", 65)
            .field("icon", "shopping-bag")
            .field("frequency", "weekly")
            .field("color", "text-neon-blue")
            .field("pinned", false)
            .field("order", 1)
            .build(),
        JsonObj::new()
            .field("id", "3")
            .field("name", "Rent")
            .field("limit", 700)
            .field("balance", 700)
            .field("icon", "home")
            .field("frequency", "monthly")
            .field("color", "text-neon-purple")
            .field("pinned", false)
            .field("order", 2)
            .build(),
        JsonObj::new()
            .field("id", "4")
            .field("name", "Phone")
            .field("limit", 65)
            .field("balance", 65)
            .field("icon", "smartphone")
            .field("frequency", "monthly")
            .field("color", "text-neon-red")
            .field("pinned", false)
            .field("order", 3)
            .build(),
    ]
}

fn num_or(v: Option<&JsonValue>, fallback: f64) -> f64 {
    v.and_then(|x| x.as_num_loose())
        .filter(|n| n.is_finite())
        .unwrap_or(fallback)
}

pub fn normalize_categories(cats_val: Option<&JsonValue>) -> Option<Vec<JsonValue>> {
    let arr = cats_val?.as_array()?;
    let mut list: Vec<JsonValue> = Vec::with_capacity(arr.len());
    for c in arr {
        if !matches!(c, JsonValue::Object(_)) {
            continue;
        }
        let Some(id) = c.get("id").and_then(|v| v.as_string_loose()) else {
            continue;
        };
        let mut next = c.clone();
        next.set("id", JsonValue::Str(id));
        let name = match c.get("name") {
            Some(JsonValue::Null) | None => "Untitled".to_owned(),
            Some(v) => v.as_string_loose().unwrap_or_else(|| "Untitled".to_owned()),
        };
        next.set("name", JsonValue::Str(name));
        next.set("limit", JsonValue::from(num_or(c.get("limit"), 0.0)));
        next.set("balance", JsonValue::from(num_or(c.get("balance"), 0.0)));
        let icon = c
            .get_str("icon")
            .filter(|s| !s.is_empty())
            .unwrap_or("circle")
            .to_owned();
        next.set("icon", JsonValue::Str(icon));
        let freq = if c.get_str("frequency") == Some("monthly") {
            "monthly"
        } else {
            "weekly"
        };
        next.set("frequency", JsonValue::Str(freq.into()));
        next.set("pinned", JsonValue::Bool(c.get_bool("pinned")));
        list.push(next);
    }

    let needs_order = list
        .iter()
        .any(|c| !matches!(c.get("order"), Some(JsonValue::Num(_))));
    if needs_order {
        let mut order_idx: Vec<(String, usize)> = list
            .iter()
            .enumerate()
            .map(|(i, c)| (c.get_str("id").unwrap_or("").to_owned(), i))
            .collect();
        order_idx.sort_by(|a, b| a.0.cmp(&b.0));
        for (pos, (_, idx)) in order_idx.into_iter().enumerate() {
            if !matches!(list[idx].get("order"), Some(JsonValue::Num(_))) {
                list[idx].set("order", JsonValue::from(pos));
            }
        }
    }
    Some(list)
}

pub fn sort_categories(cats: &[JsonValue]) -> Vec<JsonValue> {
    let mut out = cats.to_vec();
    out.sort_by(|a, b| {
        let pa = a.get_bool("pinned");
        let pb = b.get_bool("pinned");
        pb.cmp(&pa)
            .then_with(|| {
                let oa = a.get_f64("order").unwrap_or(0.0);
                let ob = b.get_f64("order").unwrap_or(0.0);
                oa.partial_cmp(&ob).unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| {
                a.get_string_loose("id")
                    .unwrap_or_default()
                    .cmp(&b.get_string_loose("id").unwrap_or_default())
            })
    });
    out
}

pub fn normalize_transactions(txs_val: Option<&JsonValue>) -> Vec<JsonValue> {
    let Some(arr) = txs_val.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out: Vec<JsonValue> = Vec::with_capacity(arr.len());
    for t in arr {
        if !matches!(t, JsonValue::Object(_)) {
            continue;
        }
        let Some(id) = t.get("id").and_then(|v| v.as_string_loose()) else {
            continue;
        };
        let mut tx = t.clone();
        tx.set("id", JsonValue::Str(id));
        tx.set("amount", JsonValue::from(num_or(t.get("amount"), 0.0)));
        match t.get("tags") {
            Some(JsonValue::Array(_)) => {}
            Some(v) if v.is_truthy() => {
                if let Some(s) = v.as_string_loose() {
                    tx.set("tags", JsonValue::Array(vec![JsonValue::Str(s)]));
                } else {
                    tx.set("tags", JsonValue::Array(vec![]));
                }
            }
            _ => {
                tx.set("tags", JsonValue::Array(vec![]));
            }
        }
        // De-flag legacy multiplied recurring copies recognised by the 🔁 prefix.
        let rec = tx.get_str("recurring").unwrap_or("");
        let has_source = tx
            .get("recurringSourceId")
            .map(|v| v.is_truthy())
            .unwrap_or(false);
        let starts_repeat = tx
            .get_str("description")
            .map(|d| d.starts_with("🔁"))
            .unwrap_or(false);
        if !rec.is_empty() && rec != "none" && !has_source && starts_repeat {
            tx.set("recurring", JsonValue::Str("none".into()));
            tx.set("recurringSourceId", JsonValue::Str("legacy".into()));
        }
        out.push(tx);
    }
    sort_by_date_desc(&mut out);
    out
}

fn list_or_empty(v: Option<&JsonValue>) -> Vec<JsonValue> {
    v.and_then(|x| x.as_array())
        .map(|a| a.to_vec())
        .unwrap_or_default()
}

pub fn normalize_state(raw: &JsonValue, now_ms: f64) -> JsonValue {
    let categories = normalize_categories(raw.get("categories")).unwrap_or_else(initial_categories);
    let cycle_start = raw
        .get_str("cycleStartDate")
        .map(parse_iso_ms)
        .filter(|ms| ms.is_finite())
        .map(format_iso_utc)
        .unwrap_or_else(|| format_iso_utc(start_of_week_sunday(now_ms)));

    let weeks_tracked = js_round(num_or(raw.get("weeksTracked"), 1.0)).max(1.0);

    let goals: Vec<JsonValue> = list_or_empty(raw.get("goals"))
        .into_iter()
        .map(|mut g| {
            let target = num_or(g.get("target"), 0.0);
            let saved = num_or(g.get("saved"), 0.0);
            let deposits = list_or_empty(g.get("deposits"));
            g.set("target", JsonValue::from(target));
            g.set("saved", JsonValue::from(saved));
            g.set("deposits", JsonValue::Array(deposits));
            g
        })
        .collect();

    let subscriptions: Vec<JsonValue> = list_or_empty(raw.get("subscriptions"))
        .into_iter()
        .map(|mut s| {
            let amount = num_or(s.get("amount"), 0.0);
            let active = s.get_bool_opt("active") != Some(false);
            s.set("amount", JsonValue::from(amount));
            s.set("active", JsonValue::Bool(active));
            s
        })
        .collect();

    let bills: Vec<JsonValue> = list_or_empty(raw.get("bills"))
        .into_iter()
        .map(|mut b| {
            let amount = num_or(b.get("amount"), 0.0);
            let due_day = js_round(num_or(b.get("dueDay"), 1.0)).clamp(1.0, 31.0);
            b.set("amount", JsonValue::from(amount));
            b.set("dueDay", JsonValue::from(due_day));
            b
        })
        .collect();

    let net_worth: Vec<JsonValue> = list_or_empty(raw.get("netWorth"))
        .into_iter()
        .map(|mut i| {
            let amount = num_or(i.get("amount"), 0.0);
            let kind = if i.get_str("type") == Some("liability") {
                "liability"
            } else {
                "asset"
            };
            i.set("amount", JsonValue::from(amount));
            i.set("type", JsonValue::Str(kind.into()));
            if let Some(apr) = i.get("apr").and_then(|v| v.as_num_loose()).filter(|n| n.is_finite() && *n >= 0.0) {
                i.set("apr", JsonValue::from(apr.min(100.0)));
            }
            if let Some(mp) = i.get("minPayment").and_then(|v| v.as_num_loose()).filter(|n| n.is_finite() && *n >= 0.0) {
                i.set("minPayment", JsonValue::from(mp));
            }
            i
        })
        .collect();

    let wishlist: Vec<JsonValue> = list_or_empty(raw.get("wishlist"))
        .into_iter()
        .map(|mut w| {
            let price = num_or(w.get("price"), 0.0);
            w.set("price", JsonValue::from(price));
            w
        })
        .collect();

    let templates: Vec<JsonValue> = list_or_empty(raw.get("templates"))
        .into_iter()
        .filter(|t| matches!(t, JsonValue::Object(_)))
        .map(|mut t| {
            let amount = num_or(t.get("amount"), 0.0).max(0.0);
            let kind = if t.get_str("type") == Some("income") { "income" } else { "expense" };
            t.set("amount", JsonValue::from(amount));
            t.set("type", JsonValue::Str(kind.into()));
            if !matches!(t.get("tags"), Some(JsonValue::Array(_))) {
                t.set("tags", JsonValue::Array(vec![]));
            }
            t
        })
        .collect();

    let schedules: Vec<JsonValue> = list_or_empty(raw.get("schedules"))
        .into_iter()
        .filter(|s| matches!(s, JsonValue::Object(_)))
        .map(|mut s| {
            let amount = num_or(s.get("amount"), 0.0).max(0.0);
            let kind = if s.get_str("type") == Some("income") { "income" } else { "expense" };
            let freq = match s.get_str("frequency") {
                Some("weekly") => "weekly",
                Some("biweekly") => "biweekly",
                _ => "monthly",
            };
            let active = s.get_bool_opt("active") != Some(false);
            let auto_post = s.get_bool_opt("autoPost") != Some(false);
            s.set("amount", JsonValue::from(amount));
            s.set("type", JsonValue::Str(kind.into()));
            s.set("frequency", JsonValue::Str(freq.into()));
            s.set("active", JsonValue::Bool(active));
            s.set("autoPost", JsonValue::Bool(auto_post));
            if !matches!(s.get("tags"), Some(JsonValue::Array(_))) {
                s.set("tags", JsonValue::Array(vec![]));
            }
            s
        })
        .collect();

    let tags: Vec<JsonValue> = match raw.get("tags").and_then(|v| v.as_array()) {
        Some(arr) => arr
            .iter()
            .filter(|v| matches!(v, JsonValue::Str(_)))
            .cloned()
            .collect(),
        None => DEFAULT_TAGS
            .iter()
            .map(|t| JsonValue::Str((*t).to_owned()))
            .collect(),
    };

    let streak_obj = raw.get("streak");
    let streak_count = js_round(num_or(streak_obj.and_then(|s| s.get("count")), 0.0)).max(0.0);
    let streak_last = streak_obj
        .and_then(|s| s.get_str("lastDate"))
        .filter(|s| !s.is_empty());

    let import_rules: Vec<JsonValue> = list_or_empty(raw.get("importRules"))
        .into_iter()
        .filter(|r| matches!(r, JsonValue::Object(_)) && r.get("match").map(|v| v.is_truthy()).unwrap_or(false))
        .collect();

    let import_profiles = match raw.get("importProfiles") {
        Some(v @ JsonValue::Object(_)) => v.clone(),
        _ => JsonValue::empty_object(),
    };

    let prefs_raw = raw.get("prefs");
    let currency = prefs_raw
        .and_then(|p| p.get_str("currency"))
        .filter(|s| !s.is_empty() && s.encode_utf16().count() <= 4)
        .unwrap_or("$");
    let theme = match prefs_raw.and_then(|p| p.get_str("theme")) {
        Some("light") => "light",
        Some("dark") => "dark",
        _ => "system",
    };
    let ai_model = normalize_ai_model(prefs_raw.and_then(|p| p.get_str("aiModel")));
    let prefs = JsonObj::with_capacity(9)
        .field("onboarded", prefs_raw.map(|p| p.get_bool("onboarded")).unwrap_or(false))
        .field("name", prefs_raw.and_then(|p| p.get_str("name")).unwrap_or(""))
        .field("currency", currency)
        .field("theme", theme)
        .field("dailyLimit", num_or(prefs_raw.and_then(|p| p.get("dailyLimit")), 0.0).max(0.0))
        .field("alertThreshold", num_or(prefs_raw.and_then(|p| p.get("alertThreshold")), 0.0).max(0.0))
        .field("geminiKey", prefs_raw.and_then(|p| p.get_str("geminiKey")).unwrap_or(""))
        .field("aiModel", ai_model)
        .field("cloudSync", prefs_raw.and_then(|p| p.get_bool_opt("cloudSync")) != Some(false))
        .build();

    JsonObj::with_capacity(18)
        .field("categories", JsonValue::Array(categories))
        .field("transactions", JsonValue::Array(normalize_transactions(raw.get("transactions"))))
        .field("weeksTracked", weeks_tracked)
        .field("cycleStartDate", cycle_start)
        .field("cycleHistory", JsonValue::Array(list_or_empty(raw.get("cycleHistory"))))
        .field("goals", JsonValue::Array(goals))
        .field("subscriptions", JsonValue::Array(subscriptions))
        .field("bills", JsonValue::Array(bills))
        .field("netWorth", JsonValue::Array(net_worth))
        .field("wishlist", JsonValue::Array(wishlist))
        .field("templates", JsonValue::Array(templates))
        .field("schedules", JsonValue::Array(schedules))
        .field("tags", JsonValue::Array(tags))
        .field(
            "streak",
            JsonObj::with_capacity(2)
                .field("count", streak_count)
                .nullable_str("lastDate", streak_last)
                .build(),
        )
        .field("achievements", JsonValue::Array(list_or_empty(raw.get("achievements"))))
        .field("importRules", JsonValue::Array(import_rules))
        .field("importProfiles", import_profiles)
        .field("prefs", prefs)
        .build()
}

pub fn create_backup(state: &JsonValue, now_ms: f64) -> JsonValue {
    let prefs = state.get("prefs");
    let streak = state.get("streak");
    let clone_or = |key: &str, def: JsonValue| state.get(key).cloned().unwrap_or(def);
    JsonObj::with_capacity(24)
        .field("version", BACKUP_VERSION)
        .field("app", "BudgetFlow")
        .field("exportedAt", format_iso_utc(now_ms))
        .field("categories", clone_or("categories", JsonValue::Array(vec![])))
        .field("transactions", clone_or("transactions", JsonValue::Array(vec![])))
        .field("weeksTracked", clone_or("weeksTracked", JsonValue::from(1)))
        .field("cycleStartDate", clone_or("cycleStartDate", JsonValue::Null))
        .field("cycleHistory", clone_or("cycleHistory", JsonValue::Array(vec![])))
        .field(
            "streak",
            streak
                .and_then(|s| s.get("count"))
                .cloned()
                .unwrap_or(JsonValue::from(0)),
        )
        .field(
            "streakDate",
            streak
                .and_then(|s| s.get("lastDate"))
                .cloned()
                .unwrap_or(JsonValue::Null),
        )
        .field("achievements", clone_or("achievements", JsonValue::Array(vec![])))
        .field("savingsGoals", clone_or("goals", JsonValue::Array(vec![])))
        .field("subscriptions", clone_or("subscriptions", JsonValue::Array(vec![])))
        .field("netWorthItems", clone_or("netWorth", JsonValue::Array(vec![])))
        .field("wishlist", clone_or("wishlist", JsonValue::Array(vec![])))
        .field("templates", clone_or("templates", JsonValue::Array(vec![])))
        .field("schedules", clone_or("schedules", JsonValue::Array(vec![])))
        .field("bills", clone_or("bills", JsonValue::Array(vec![])))
        .field("availableTags", clone_or("tags", JsonValue::Array(vec![])))
        .field(
            "dailySpendLimit",
            prefs
                .and_then(|p| p.get("dailyLimit"))
                .cloned()
                .unwrap_or(JsonValue::from(0)),
        )
        .field(
            "txAlertThreshold",
            prefs
                .and_then(|p| p.get("alertThreshold"))
                .cloned()
                .unwrap_or(JsonValue::from(0)),
        )
        .field(
            "currency",
            prefs
                .and_then(|p| p.get("currency"))
                .cloned()
                .unwrap_or(JsonValue::Str("$".into())),
        )
        .field(
            "userName",
            prefs
                .and_then(|p| p.get("name"))
                .cloned()
                .unwrap_or(JsonValue::Str(String::new())),
        )
        .field("importRules", clone_or("importRules", JsonValue::Array(vec![])))
        .field("importProfiles", clone_or("importProfiles", JsonValue::empty_object()))
        .build()
}

fn pick_val(d: &JsonValue, key: &str, fallback: Option<&JsonValue>) -> JsonValue {
    match d.get(key) {
        Some(v) if !v.is_null() => v.clone(),
        _ => fallback.cloned().unwrap_or(JsonValue::Null),
    }
}

pub fn parse_backup(text: &str, current: &JsonValue, now_ms: f64) -> Result<JsonValue, String> {
    let d = parse_json(text).map_err(|_| "This file is not valid JSON.".to_owned())?;
    if !matches!(d, JsonValue::Object(_))
        || d.get_array("categories").is_none()
        || d.get_array("transactions").is_none()
    {
        return Err("This file is not a BudgetFlow backup.".to_owned());
    }
    let cur_prefs = current.get("prefs");
    let cur_streak = current.get("streak");

    let mut next_prefs = cur_prefs
        .cloned()
        .unwrap_or_else(JsonValue::empty_object);
    next_prefs.set(
        "dailyLimit",
        pick_val(&d, "dailySpendLimit", cur_prefs.and_then(|p| p.get("dailyLimit"))),
    );
    next_prefs.set(
        "alertThreshold",
        pick_val(&d, "txAlertThreshold", cur_prefs.and_then(|p| p.get("alertThreshold"))),
    );
    next_prefs.set(
        "currency",
        pick_val(&d, "currency", cur_prefs.and_then(|p| p.get("currency"))),
    );
    next_prefs.set(
        "name",
        pick_val(&d, "userName", cur_prefs.and_then(|p| p.get("name"))),
    );
    next_prefs.set("onboarded", JsonValue::Bool(true));

    let merged = JsonObj::with_capacity(18)
        .field("categories", d.get("categories").cloned().unwrap())
        .field("transactions", d.get("transactions").cloned().unwrap())
        .field(
            "weeksTracked",
            match d.get("weeksTracked") {
                Some(v) if !v.is_null() => v.clone(),
                _ => JsonValue::from(1),
            },
        )
        .field("cycleStartDate", pick_val(&d, "cycleStartDate", current.get("cycleStartDate")))
        .field("cycleHistory", pick_val(&d, "cycleHistory", current.get("cycleHistory")))
        .field("goals", pick_val(&d, "savingsGoals", current.get("goals")))
        .field("subscriptions", pick_val(&d, "subscriptions", current.get("subscriptions")))
        .field("bills", pick_val(&d, "bills", current.get("bills")))
        .field("netWorth", pick_val(&d, "netWorthItems", current.get("netWorth")))
        .field("wishlist", pick_val(&d, "wishlist", current.get("wishlist")))
        .field("templates", pick_val(&d, "templates", current.get("templates")))
        .field("schedules", pick_val(&d, "schedules", current.get("schedules")))
        .field("tags", pick_val(&d, "availableTags", current.get("tags")))
        .field(
            "streak",
            JsonObj::with_capacity(2)
                .field("count", pick_val(&d, "streak", cur_streak.and_then(|s| s.get("count"))))
                .field("lastDate", pick_val(&d, "streakDate", cur_streak.and_then(|s| s.get("lastDate"))))
                .build(),
        )
        .field("achievements", pick_val(&d, "achievements", current.get("achievements")))
        .field("importRules", pick_val(&d, "importRules", current.get("importRules")))
        .field("importProfiles", pick_val(&d, "importProfiles", current.get("importProfiles")))
        .field("prefs", next_prefs)
        .build();

    Ok(normalize_state(&merged, now_ms))
}

pub fn write_csv_cell(s: &str, out: &mut String) {
    let needs_quote = s.starts_with(['=', '+', '-', '@'])
        || s.bytes()
            .any(|b| matches!(b, b'"' | b',' | b'\n' | b'\r'));
    if !needs_quote {
        out.push_str(s);
        return;
    }
    out.push('"');
    for ch in s.chars() {
        if ch == '"' {
            out.push_str("\"\"");
        } else {
            out.push(ch);
        }
    }
    out.push('"');
}

pub fn transactions_to_csv(transactions: &[JsonValue]) -> String {
    let mut out = String::with_capacity(64 + transactions.len() * 64);
    out.push_str("Date,Description,Category,Amount,Type,Recurring,Tags,Account");
    let mut num_buf = String::with_capacity(24);
    let mut tags_buf = String::with_capacity(32);

    for t in transactions {
        if t.get_str("type") == Some("system") {
            continue;
        }
        out.push('\n');
        let day = t
            .get_str("date")
            .map(|d| local_day_key(parse_iso_ms(d)))
            .unwrap_or_default();
        write_csv_cell(&day, &mut out);
        out.push(',');
        write_csv_cell(t.get_str("description").unwrap_or(""), &mut out);
        out.push(',');
        write_csv_cell(t.get_str("categoryName").unwrap_or(""), &mut out);
        out.push(',');
        num_buf.clear();
        format_js_f64(t.get_num("amount"), &mut num_buf);
        write_csv_cell(&num_buf, &mut out);
        out.push(',');
        write_csv_cell(
            t.get_str("type").filter(|s| !s.is_empty()).unwrap_or("expense"),
            &mut out,
        );
        out.push(',');
        write_csv_cell(
            t.get_str("recurring").filter(|s| !s.is_empty()).unwrap_or("none"),
            &mut out,
        );
        out.push(',');
        tags_buf.clear();
        if let Some(arr) = t.get_array("tags") {
            for (i, tag) in arr.iter().enumerate() {
                if i > 0 {
                    tags_buf.push(' ');
                }
                if let Some(s) = tag.as_string_loose() {
                    tags_buf.push_str(&s);
                }
            }
        }
        write_csv_cell(&tags_buf, &mut out);
        out.push(',');
        write_csv_cell(t.get_str("account").unwrap_or(""), &mut out);
    }
    out
}

// ---- WASM JSON entry points ----

pub fn wasm_create_backup(args: JsonValue) -> Result<JsonValue, String> {
    let state = args.get("state").ok_or_else(|| "Missing state".to_owned())?;
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    Ok(create_backup(state, now_ms))
}

pub fn wasm_parse_backup(args: JsonValue) -> Result<JsonValue, String> {
    let text = args.get_str("text").unwrap_or("");
    let current = args.get("current").ok_or_else(|| "Missing current state".to_owned())?;
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    parse_backup(text, current, now_ms)
}

pub fn wasm_transactions_to_csv(val: JsonValue) -> Result<String, String> {
    let arr = val.as_array().ok_or_else(|| "Expected transactions array".to_owned())?;
    Ok(transactions_to_csv(arr))
}

pub fn wasm_normalize_state(args: JsonValue) -> Result<JsonValue, String> {
    let raw = args.get("raw").ok_or_else(|| "Missing raw state".to_owned())?;
    let now_ms = args.get_f64("nowMs").unwrap_or_else(host::now_ms);
    Ok(normalize_state(raw, now_ms))
}

pub fn wasm_sort_categories(val: JsonValue) -> Result<JsonValue, String> {
    let arr = val.as_array().ok_or_else(|| "Expected categories array".to_owned())?;
    Ok(JsonValue::Array(sort_categories(arr)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dates::clear_tz_cache;
    use crate::host::{set_test_tz, TestTz};

    #[test]
    fn backup_roundtrip_and_csv_escaping() {
        set_test_tz(TestTz::AmericaToronto);
        clear_tz_cache();
        let now_ms = parse_iso_ms("2026-10-28T16:00:00.000Z");
        let base = normalize_state(&JsonValue::empty_object(), now_ms);
        let mut s = base.clone();
        s.set(
            "goals",
            JsonValue::Array(vec![JsonObj::new()
                .field("id", "g")
                .field("name", "Trip")
                .field("target", 500)
                .field("saved", 50)
                .field("deposits", JsonValue::Array(vec![]))
                .build()]),
        );
        let bak_json = create_backup(&s, now_ms).to_json_string();
        let restored = parse_backup(&bak_json, &base, now_ms).unwrap();
        assert_eq!(restored.get_array("goals").unwrap()[0].get_num("saved"), 50.0);

        // Legacy v2 backup
        let legacy = r#"{"version":2,"categories":[{"id":"1","name":"G","limit":70,"balance":70}],"transactions":[],"weeksTracked":3,"savingsGoals":[{"id":"g","name":"X","target":"100","saved":"10"}],"dailySpendLimit":40}"#;
        let r2 = parse_backup(legacy, &base, now_ms).unwrap();
        assert_eq!(r2.get_num("weeksTracked"), 3.0);
        assert_eq!(r2.get_array("goals").unwrap()[0].get_num("target"), 100.0);
        assert_eq!(r2.get("prefs").unwrap().get_num("dailyLimit"), 40.0);

        // Reject invalid
        assert!(parse_backup(r#"{"a":1}"#, &base, now_ms).is_err());
        assert!(parse_backup("nope", &base, now_ms).is_err());

        // CSV escaping
        let csv = transactions_to_csv(&[JsonObj::new()
            .field("date", "2026-10-01T12:00:00Z")
            .field("description", r#"a, "b""#)
            .field("categoryName", "=cmd")
            .field("amount", 3)
            .field("type", "expense")
            .build()]);
        let line1 = csv.lines().nth(1).unwrap();
        assert_eq!(line1, r#"2026-10-01,"a, ""b""","=cmd",3,expense,none,,"#);
    }

    #[test]
    fn ai_model_normalization_and_migration() {
        assert_eq!(normalize_ai_model(None), "gemini-helium");
        assert_eq!(normalize_ai_model(Some("")), "gemini-helium");
        assert_eq!(normalize_ai_model(Some("unknown-model")), "gemini-helium");

        // Current GA models remain unchanged
        assert_eq!(normalize_ai_model(Some("gemini-helium")), "gemini-helium");
        assert_eq!(normalize_ai_model(Some("gemini-3.5-flash-lite")), "gemini-3.5-flash-lite");
        assert_eq!(normalize_ai_model(Some("gemini-4-neon")), "gemini-4-neon");
        assert_eq!(normalize_ai_model(Some("gemini-4-carbon")), "gemini-4-carbon");

        // Legacy models migrate cleanly
        assert_eq!(normalize_ai_model(Some("gemini-3.8-flash")), "gemini-helium");
        assert_eq!(normalize_ai_model(Some("gemini-4-hydrogen")), "gemini-helium");
        assert_eq!(normalize_ai_model(Some("gemini-3.1-flash-lite")), "gemini-3.5-flash-lite");
        assert_eq!(normalize_ai_model(Some("gemini-2.5-flash-lite")), "gemini-3.5-flash-lite");
        assert_eq!(normalize_ai_model(Some("gemini-2.5-flash")), "gemini-3.5-flash-lite");
        assert_eq!(normalize_ai_model(Some("gemini-4-argon")), "gemini-4-carbon");
    }
}
