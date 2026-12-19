//! BudgetFlow WebAssembly core engine.
//!
//! Zero-dependency, compact (`opt-level = "z"`, LTO) WASM core with a simple,
//! leak-free linear-memory ABI compatible with every browser (Safari 11+,
//! Android WebView, modern Chrome/Firefox) and Node.js.

#![allow(clippy::missing_safety_doc)]

pub mod analytics;
pub mod backup;
pub mod cycle;
pub mod dates;
pub mod engine;
pub mod importer;
pub mod importpack;
pub mod json;
pub mod merchants;
pub mod money;
pub mod planning;
pub mod quickadd;
pub mod transactions;

use std::cell::RefCell;

/// ABI & engine version.
pub const BF_ABI_VERSION: u32 = 500;

/// Host runtime abstraction (WASM JS imports on wasm32, test-configurable on native).
pub mod host {
    #[cfg(target_arch = "wasm32")]
    #[link(wasm_import_module = "env")]
    extern "C" {
        /// Returns `new Date(utc_ms).getTimezoneOffset()` (minutes WEST of UTC).
        fn bf_tz_offset_min(utc_ms: f64) -> i32;
        /// Returns `Date.now()` in UTC milliseconds.
        fn bf_now_ms() -> f64;
        /// Returns a random 32-bit unsigned integer.
        fn bf_random_u32() -> u32;
    }

    #[cfg(target_arch = "wasm32")]
    #[inline]
    pub fn tz_offset_min(utc_ms: f64) -> i32 {
        unsafe { bf_tz_offset_min(utc_ms) }
    }

    #[cfg(target_arch = "wasm32")]
    #[inline]
    pub fn now_ms() -> f64 {
        unsafe { bf_now_ms() }
    }

    #[cfg(target_arch = "wasm32")]
    #[inline]
    pub fn random_u32() -> u32 {
        unsafe { bf_random_u32() }
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum TestTz {
        Utc,
        Fixed(i32),
        AmericaToronto,
    }

    #[cfg(not(target_arch = "wasm32"))]
    std::thread_local! {
        static TEST_TZ: std::cell::Cell<TestTz> = const { std::cell::Cell::new(TestTz::AmericaToronto) };
        static TEST_RNG: std::cell::Cell<u64> = const { std::cell::Cell::new(0x9E37_79B9_7F4A_7C15) };
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn set_test_tz(tz: TestTz) {
        TEST_TZ.with(|c| c.set(tz));
        crate::dates::clear_tz_cache();
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn tz_offset_min(utc_ms: f64) -> i32 {
        TEST_TZ.with(|c| match c.get() {
            TestTz::Utc => 0,
            TestTz::Fixed(m) => m,
            TestTz::AmericaToronto => toronto_offset_min(utc_ms),
        })
    }

    /// Exact US/Canada Eastern Time (America/Toronto) post-2007 DST rules.
    #[cfg(not(target_arch = "wasm32"))]
    fn toronto_offset_min(utc_ms: f64) -> i32 {
        if !utc_ms.is_finite() {
            return 300;
        }
        let days = (utc_ms / 86_400_000.0).floor() as i64;
        let (year, _, _) = crate::dates::civil_from_days(days);
        let mar1_dow = crate::dates::weekday_from_days(crate::dates::days_from_civil(year, 3, 1));
        let mar_second_sun = 1 + ((7 - mar1_dow) % 7) + 7;
        let spring_utc_ms =
            (crate::dates::days_from_civil(year, 3, mar_second_sun) * 86_400 + 7 * 3_600) as f64
                * 1000.0;
        let nov1_dow = crate::dates::weekday_from_days(crate::dates::days_from_civil(year, 11, 1));
        let nov_first_sun = 1 + ((7 - nov1_dow) % 7);
        let fall_utc_ms =
            (crate::dates::days_from_civil(year, 11, nov_first_sun) * 86_400 + 6 * 3_600) as f64
                * 1000.0;
        if utc_ms >= spring_utc_ms && utc_ms < fall_utc_ms {
            240 // EDT (UTC-4)
        } else {
            300 // EST (UTC-5)
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn now_ms() -> f64 {
        use std::time::{SystemTime, UNIX_EPOCH};
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or(1_793_000_000_000.0)
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn random_u32() -> u32 {
        TEST_RNG.with(|c| {
            let mut x = c.get();
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            c.set(x);
            (x >> 32) as u32
        })
    }
}

// ---- Reusable linear-memory scratch buffers ----

thread_local! {
    static IN_BUF: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUT_BUF: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn bf_alloc(len: u32) -> u32 {
    if len == 0 {
        return 0;
    }
    let mut v = Vec::<u8>::with_capacity(len as usize);
    let ptr = v.as_mut_ptr();
    std::mem::forget(v);
    ptr as usize as u32
}

#[no_mangle]
pub extern "C" fn bf_dealloc(ptr: u32, len: u32) {
    if ptr == 0 || len == 0 {
        return;
    }
    unsafe {
        let _ = Vec::from_raw_parts(ptr as usize as *mut u8, 0, len as usize);
    }
}

#[no_mangle]
pub extern "C" fn bf_in_ptr(len: u32) -> u32 {
    IN_BUF.with(|cell| {
        let mut buf = cell.borrow_mut();
        let n = len as usize;
        if buf.len() < n {
            buf.resize(n, 0);
        } else if buf.capacity() > 1_048_576 && n < 65_536 {
            buf.truncate(n);
            buf.shrink_to(65_536);
        }
        buf.as_mut_ptr() as usize as u32
    })
}

#[no_mangle]
pub extern "C" fn bf_out_ptr() -> u32 {
    OUT_BUF.with(|cell| cell.borrow().as_ptr() as usize as u32)
}

#[no_mangle]
pub extern "C" fn bf_out_len() -> u32 {
    OUT_BUF.with(|cell| cell.borrow().len() as u32)
}

#[no_mangle]
pub extern "C" fn bf_version() -> u32 {
    BF_ABI_VERSION
}

#[no_mangle]
pub extern "C" fn bf_clear_tz_cache() {
    dates::clear_tz_cache();
}

// ---- Shared ABI marshaling helpers ----

pub(crate) fn read_input_str(ptr: u32, len: u32) -> Result<String, String> {
    if len == 0 {
        return Ok(String::new());
    }
    if ptr == 0 {
        return Err("Null input pointer".into());
    }
    let slice = unsafe { std::slice::from_raw_parts(ptr as usize as *const u8, len as usize) };
    std::str::from_utf8(slice)
        .map(|s| s.to_owned())
        .map_err(|_| "Invalid UTF-8 input".to_owned())
}

pub(crate) fn write_ok_str(s: &str) -> i32 {
    OUT_BUF.with(|cell| {
        let mut buf = cell.borrow_mut();
        buf.clear();
        buf.extend_from_slice(s.as_bytes());
        if buf.capacity() > 2_097_152 && buf.len() < 65_536 {
            buf.shrink_to(65_536);
        }
        buf.len() as i32
    })
}

pub(crate) fn write_ok_json(v: &json::JsonValue) -> i32 {
    let s = v.to_json_string();
    write_ok_str(&s)
}

pub(crate) fn write_err(msg: &str) -> i32 {
    OUT_BUF.with(|cell| {
        let mut buf = cell.borrow_mut();
        buf.clear();
        buf.extend_from_slice(msg.as_bytes());
        -(buf.len() as i32) - 1
    })
}

pub(crate) fn handle_json<F>(ptr: u32, len: u32, f: F) -> i32
where
    F: FnOnce(json::JsonValue) -> Result<json::JsonValue, String>,
{
    let raw = match read_input_str(ptr, len) {
        Ok(s) => s,
        Err(e) => return write_err(&e),
    };
    let val = match json::parse_json(&raw) {
        Ok(v) => v,
        Err(e) => return write_err(&e),
    };
    match f(val) {
        Ok(out) => write_ok_json(&out),
        Err(e) => write_err(&e),
    }
}

pub(crate) fn handle_str_to_str<F>(ptr: u32, len: u32, f: F) -> i32
where
    F: FnOnce(&str) -> Result<String, String>,
{
    let raw = match read_input_str(ptr, len) {
        Ok(s) => s,
        Err(e) => return write_err(&e),
    };
    match f(&raw) {
        Ok(out) => write_ok_str(&out),
        Err(e) => write_err(&e),
    }
}

pub(crate) fn handle_str_to_json<F>(ptr: u32, len: u32, f: F) -> i32
where
    F: FnOnce(&str) -> Result<json::JsonValue, String>,
{
    let raw = match read_input_str(ptr, len) {
        Ok(s) => s,
        Err(e) => return write_err(&e),
    };
    match f(&raw) {
        Ok(out) => write_ok_json(&out),
        Err(e) => write_err(&e),
    }
}

pub(crate) fn handle_json_to_str<F>(ptr: u32, len: u32, f: F) -> i32
where
    F: FnOnce(json::JsonValue) -> Result<String, String>,
{
    let raw = match read_input_str(ptr, len) {
        Ok(s) => s,
        Err(e) => return write_err(&e),
    };
    let val = match json::parse_json(&raw) {
        Ok(v) => v,
        Err(e) => return write_err(&e),
    };
    match f(val) {
        Ok(out) => write_ok_str(&out),
        Err(e) => write_err(&e),
    }
}

pub(crate) fn handle_json_to_f64<F>(ptr: u32, len: u32, f: F) -> f64
where
    F: FnOnce(json::JsonValue) -> Result<f64, String>,
{
    let Ok(raw) = read_input_str(ptr, len) else {
        return f64::NAN;
    };
    let Ok(val) = json::parse_json(&raw) else {
        return f64::NAN;
    };
    f(val).unwrap_or(f64::NAN)
}

// =========================================================================
// Money exports
// =========================================================================

#[no_mangle]
pub extern "C" fn bf_round_money(value: f64) -> f64 {
    money::round_money(value)
}

#[no_mangle]
pub extern "C" fn bf_parse_amount(ptr: u32, len: u32) -> f64 {
    match read_input_str(ptr, len) {
        Ok(s) => money::parse_amount(&s),
        Err(_) => f64::NAN,
    }
}

#[no_mangle]
pub extern "C" fn bf_format_money(ptr: u32, len: u32) -> i32 {
    handle_json_to_str(ptr, len, money::wasm_format_money)
}

#[no_mangle]
pub extern "C" fn bf_format_money_compact(ptr: u32, len: u32) -> i32 {
    handle_json_to_str(ptr, len, money::wasm_format_money_compact)
}

// =========================================================================
// Date exports
// =========================================================================

#[no_mangle]
pub extern "C" fn bf_local_day_key(utc_ms: f64) -> i32 {
    write_ok_str(&dates::local_day_key(utc_ms))
}

#[no_mangle]
pub extern "C" fn bf_date_from_day_key(ptr: u32, len: u32) -> f64 {
    match read_input_str(ptr, len) {
        Ok(s) => dates::date_from_day_key(&s),
        Err(_) => f64::NAN,
    }
}

#[no_mangle]
pub extern "C" fn bf_start_of_day(utc_ms: f64) -> f64 {
    dates::start_of_day(utc_ms)
}

#[no_mangle]
pub extern "C" fn bf_add_days(utc_ms: f64, days: i32) -> f64 {
    dates::add_days(utc_ms, days)
}

#[no_mangle]
pub extern "C" fn bf_get_next_sunday(utc_ms: f64) -> f64 {
    dates::get_next_sunday(utc_ms)
}

#[no_mangle]
pub extern "C" fn bf_start_of_week_sunday(utc_ms: f64) -> f64 {
    dates::start_of_week_sunday(utc_ms)
}

#[no_mangle]
pub extern "C" fn bf_format_countdown(ms: f64) -> i32 {
    write_ok_str(&dates::format_countdown(ms))
}

#[no_mangle]
pub extern "C" fn bf_same_month(a_ms: f64, b_ms: f64) -> i32 {
    if dates::same_month(a_ms, b_ms) { 1 } else { 0 }
}

#[no_mangle]
pub extern "C" fn bf_days_in_month(utc_ms: f64) -> i32 {
    dates::days_in_month(utc_ms) as i32
}

#[no_mangle]
pub extern "C" fn bf_shift_month(utc_ms: f64, delta: i32) -> f64 {
    dates::shift_month(utc_ms, delta)
}

#[no_mangle]
pub extern "C" fn bf_iso_for_day(ptr: u32, len: u32, now_ms: f64) -> i32 {
    match read_input_str(ptr, len) {
        Ok(s) => write_ok_str(&dates::iso_for_day(&s, now_ms)),
        Err(e) => write_err(&e),
    }
}

#[no_mangle]
pub extern "C" fn bf_relative_day_label(ptr: u32, len: u32, now_ms: f64) -> i32 {
    match read_input_str(ptr, len) {
        Ok(s) => write_ok_str(&dates::relative_day_label(&s, now_ms)),
        Err(e) => write_err(&e),
    }
}

#[no_mangle]
pub extern "C" fn bf_parse_iso_ms(ptr: u32, len: u32) -> f64 {
    match read_input_str(ptr, len) {
        Ok(s) => dates::parse_iso_ms(&s),
        Err(_) => f64::NAN,
    }
}

// =========================================================================
// Transaction exports
// =========================================================================

#[no_mangle]
pub extern "C" fn bf_new_id() -> i32 {
    write_ok_str(&transactions::new_id())
}

#[no_mangle]
pub extern "C" fn bf_sort_by_date_desc(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, transactions::wasm_sort_by_date_desc)
}

#[no_mangle]
pub extern "C" fn bf_apply_transaction_impact(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, transactions::wasm_apply_transaction_impact)
}

#[no_mangle]
pub extern "C" fn bf_build_transaction(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, transactions::wasm_build_transaction)
}

#[no_mangle]
pub extern "C" fn bf_build_transfer(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, transactions::wasm_build_transfer)
}

#[no_mangle]
pub extern "C" fn bf_add_transactions(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, transactions::wasm_add_transactions)
}

#[no_mangle]
pub extern "C" fn bf_remove_transaction(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, transactions::wasm_remove_transaction)
}

#[no_mangle]
pub extern "C" fn bf_replace_transaction(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, transactions::wasm_replace_transaction)
}

#[no_mangle]
pub extern "C" fn bf_restore_transaction(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, transactions::wasm_restore_transaction)
}

// =========================================================================
// Cycle exports
// =========================================================================

#[no_mangle]
pub extern "C" fn bf_rollover_for(limit: f64, balance: f64) -> f64 {
    cycle::rollover_for(limit, balance)
}

#[no_mangle]
pub extern "C" fn bf_period_start_for(ptr: u32, len: u32) -> f64 {
    handle_json_to_f64(ptr, len, cycle::wasm_period_start_for)
}

#[no_mangle]
pub extern "C" fn bf_rollover_preview(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, cycle::wasm_rollover_preview)
}

#[no_mangle]
pub extern "C" fn bf_renew_cycles(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, cycle::wasm_renew_cycles)
}

// =========================================================================
// Analytics exports
// =========================================================================

#[no_mangle]
pub extern "C" fn bf_total_balance(ptr: u32, len: u32) -> f64 {
    handle_json_to_f64(ptr, len, analytics::wasm_total_balance)
}

#[no_mangle]
pub extern "C" fn bf_monthly_budget(ptr: u32, len: u32) -> f64 {
    handle_json_to_f64(ptr, len, analytics::wasm_monthly_budget)
}

#[no_mangle]
pub extern "C" fn bf_weekly_budget(ptr: u32, len: u32) -> f64 {
    handle_json_to_f64(ptr, len, analytics::wasm_weekly_budget)
}

#[no_mangle]
pub extern "C" fn bf_daily_budget(ptr: u32, len: u32) -> f64 {
    handle_json_to_f64(ptr, len, analytics::wasm_daily_budget)
}

#[no_mangle]
pub extern "C" fn bf_spent_in_month(ptr: u32, len: u32) -> f64 {
    handle_json_to_f64(ptr, len, analytics::wasm_spent_in_month)
}

#[no_mangle]
pub extern "C" fn bf_income_in_month(ptr: u32, len: u32) -> f64 {
    handle_json_to_f64(ptr, len, analytics::wasm_income_in_month)
}

#[no_mangle]
pub extern "C" fn bf_spent_on_day(ptr: u32, len: u32) -> f64 {
    handle_json_to_f64(ptr, len, analytics::wasm_spent_on_day)
}

#[no_mangle]
pub extern "C" fn bf_health_grade(ratio: f64) -> i32 {
    write_ok_json(&analytics::health_grade_json(ratio))
}

#[no_mangle]
pub extern "C" fn bf_cycle_pace(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_cycle_pace)
}

#[no_mangle]
pub extern "C" fn bf_bills_with_status(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_bills_with_status)
}

#[no_mangle]
pub extern "C" fn bf_subscription_monthly(ptr: u32, len: u32) -> f64 {
    handle_json_to_f64(ptr, len, analytics::wasm_subscription_monthly)
}

#[no_mangle]
pub extern "C" fn bf_total_monthly_subscriptions(ptr: u32, len: u32) -> f64 {
    handle_json_to_f64(ptr, len, analytics::wasm_total_monthly_subscriptions)
}

#[no_mangle]
pub extern "C" fn bf_upcoming_subscriptions(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_upcoming_subscriptions)
}

#[no_mangle]
pub extern "C" fn bf_advance_due(ptr: u32, len: u32) -> i32 {
    handle_json_to_str(ptr, len, analytics::wasm_advance_due)
}

#[no_mangle]
pub extern "C" fn bf_project_month_spend(ptr: u32, len: u32) -> f64 {
    handle_json_to_f64(ptr, len, analytics::wasm_project_month_spend)
}

#[no_mangle]
pub extern "C" fn bf_overview(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_overview)
}

#[no_mangle]
pub extern "C" fn bf_category_spending(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_category_spending)
}

#[no_mangle]
pub extern "C" fn bf_daily_series(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_daily_series)
}

#[no_mangle]
pub extern "C" fn bf_month_comparison(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_month_comparison)
}

#[no_mangle]
pub extern "C" fn bf_heatmap(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_heatmap)
}

#[no_mangle]
pub extern "C" fn bf_insights_for(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_insights_for)
}

#[no_mangle]
pub extern "C" fn bf_monthly_history(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_monthly_history)
}

#[no_mangle]
pub extern "C" fn bf_update_streak(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_update_streak)
}

#[no_mangle]
pub extern "C" fn bf_goal_plan(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_goal_plan)
}

#[no_mangle]
pub extern "C" fn bf_cash_flow(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_cash_flow)
}

#[no_mangle]
pub extern "C" fn bf_merchant_spending(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_merchant_spending)
}

#[no_mangle]
pub extern "C" fn bf_account_spending(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_account_spending)
}

#[no_mangle]
pub extern "C" fn bf_spending_entries(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, analytics::wasm_spending_entries)
}

// =========================================================================
// Backup, Normalization & Gemini JSON extraction exports
// =========================================================================

#[no_mangle]
pub extern "C" fn bf_create_backup(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, backup::wasm_create_backup)
}

#[no_mangle]
pub extern "C" fn bf_parse_backup(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, backup::wasm_parse_backup)
}

#[no_mangle]
pub extern "C" fn bf_transactions_to_csv(ptr: u32, len: u32) -> i32 {
    handle_json_to_str(ptr, len, backup::wasm_transactions_to_csv)
}

#[no_mangle]
pub extern "C" fn bf_normalize_state(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, backup::wasm_normalize_state)
}

#[no_mangle]
pub extern "C" fn bf_sort_categories(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, backup::wasm_sort_categories)
}

#[no_mangle]
pub extern "C" fn bf_extract_json(ptr: u32, len: u32) -> i32 {
    handle_str_to_json(ptr, len, json::extract_json)
}

// =========================================================================
// Quick-Add exports
// =========================================================================

#[no_mangle]
pub extern "C" fn bf_parse_quick_add(ptr: u32, len: u32) -> i32 {
    handle_str_to_json(ptr, len, quickadd::wasm_parse_quick_add)
}

#[no_mangle]
pub extern "C" fn bf_plan_quick_add(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, quickadd::wasm_plan_quick_add)
}

// =========================================================================
// Stateful Single-Pass Engine exports
// =========================================================================

#[no_mangle]
pub extern "C" fn bf_engine_sync(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, engine::wasm_engine_sync)
}

#[no_mangle]
pub extern "C" fn bf_engine_home(now_ms: f64) -> i32 {
    write_ok_json(&engine::wasm_engine_home(now_ms))
}

#[no_mangle]
pub extern "C" fn bf_engine_insights(month_ms: f64, now_ms: f64, range: i32) -> i32 {
    write_ok_json(&engine::wasm_engine_insights(month_ms, now_ms, range))
}

#[no_mangle]
pub extern "C" fn bf_engine_query_activity(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, engine::wasm_engine_query_activity)
}

#[no_mangle]
pub extern "C" fn bf_engine_export_filtered_csv(ptr: u32, len: u32) -> i32 {
    handle_json_to_str(ptr, len, engine::wasm_engine_export_filtered_csv)
}

#[no_mangle]
pub extern "C" fn bf_engine_category_detail(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, engine::wasm_engine_category_detail)
}

// =========================================================================
// Merchants exports (implemented in merchants.rs by @rust-importer)
// =========================================================================

#[no_mangle]
pub extern "C" fn bf_clean_merchant(ptr: u32, len: u32) -> i32 {
    handle_str_to_str(ptr, len, merchants::wasm_clean_merchant)
}

#[no_mangle]
pub extern "C" fn bf_merchant_key(ptr: u32, len: u32) -> i32 {
    handle_str_to_str(ptr, len, merchants::wasm_merchant_key)
}

#[no_mangle]
pub extern "C" fn bf_concept_for_text(ptr: u32, len: u32) -> i32 {
    handle_str_to_json(ptr, len, merchants::wasm_concept_for_text)
}

#[no_mangle]
pub extern "C" fn bf_concept_for_bank_category(ptr: u32, len: u32) -> i32 {
    handle_str_to_json(ptr, len, merchants::wasm_concept_for_bank_category)
}

#[no_mangle]
pub extern "C" fn bf_category_for_concept(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, merchants::wasm_category_for_concept)
}

#[no_mangle]
pub extern "C" fn bf_rule_matches(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, merchants::wasm_rule_matches)
}

#[no_mangle]
pub extern "C" fn bf_find_rule(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, merchants::wasm_find_rule)
}

#[no_mangle]
pub extern "C" fn bf_history_index(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, merchants::wasm_history_index)
}

#[no_mangle]
pub extern "C" fn bf_suggest_category(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, merchants::wasm_suggest_category)
}

#[no_mangle]
pub extern "C" fn bf_learn_rule(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, merchants::wasm_learn_rule)
}

// =========================================================================
// Importer exports (implemented in importer.rs by @rust-importer)
// =========================================================================

#[no_mangle]
pub extern "C" fn bf_parse_csv(ptr: u32, len: u32) -> i32 {
    handle_str_to_json(ptr, len, importer::wasm_parse_csv)
}

#[no_mangle]
pub extern "C" fn bf_parse_date(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, importer::wasm_parse_date)
}

#[no_mangle]
pub extern "C" fn bf_detect_date_order(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, importer::wasm_detect_date_order)
}

#[no_mangle]
pub extern "C" fn bf_parse_money(ptr: u32, len: u32) -> f64 {
    match read_input_str(ptr, len) {
        Ok(s) => importer::wasm_parse_money(&s),
        Err(_) => f64::NAN,
    }
}

#[no_mangle]
pub extern "C" fn bf_detect_bank(ptr: u32, len: u32) -> i32 {
    handle_json_to_str(ptr, len, importer::wasm_detect_bank)
}

#[no_mangle]
pub extern "C" fn bf_is_ofx(ptr: u32, len: u32) -> i32 {
    match read_input_str(ptr, len) {
        Ok(s) => {
            if importer::wasm_is_ofx(&s) { 1 } else { 0 }
        }
        Err(_) => 0,
    }
}

#[no_mangle]
pub extern "C" fn bf_classify_description(ptr: u32, len: u32) -> i32 {
    handle_str_to_json(ptr, len, importer::wasm_classify_description)
}

#[no_mangle]
pub extern "C" fn bf_is_self_transfer(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, importer::wasm_is_self_transfer)
}

#[no_mangle]
pub extern "C" fn bf_looks_like_movement(ptr: u32, len: u32) -> i32 {
    match read_input_str(ptr, len) {
        Ok(s) => {
            if importer::wasm_looks_like_movement(&s) { 1 } else { 0 }
        }
        Err(_) => 0,
    }
}

#[no_mangle]
pub extern "C" fn bf_parse_statement(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, importer::wasm_parse_statement)
}

#[no_mangle]
pub extern "C" fn bf_fingerprint_for(ptr: u32, len: u32) -> i32 {
    handle_json_to_str(ptr, len, importer::wasm_fingerprint_for)
}

#[no_mangle]
pub extern "C" fn bf_build_review(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, importer::wasm_build_review)
}

#[no_mangle]
pub extern "C" fn bf_pair_transfers(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, importer::wasm_pair_transfers)
}

#[no_mangle]
pub extern "C" fn bf_assign_category(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, importer::wasm_assign_category)
}

#[no_mangle]
pub extern "C" fn bf_build_import_transactions(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, importer::wasm_build_import_transactions)
}

#[no_mangle]
pub extern "C" fn bf_summarise(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, importer::wasm_summarise)
}

#[no_mangle]
pub extern "C" fn bf_suggest_account_label(ptr: u32, len: u32) -> i32 {
    handle_json_to_str(ptr, len, importer::wasm_suggest_account_label)
}

#[no_mangle]
pub extern "C" fn bf_suggest_budgets(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, importer::wasm_suggest_budgets)
}

// =========================================================================
// Import Pack exports (implemented in importpack.rs by @rust-importer)
// =========================================================================

#[no_mangle]
pub extern "C" fn bf_encode_pack(ptr: u32, len: u32) -> i32 {
    handle_json_to_str(ptr, len, importpack::wasm_encode_pack)
}

#[no_mangle]
pub extern "C" fn bf_decode_pack(ptr: u32, len: u32) -> i32 {
    handle_str_to_json(ptr, len, importpack::wasm_decode_pack)
}

#[no_mangle]
pub extern "C" fn bf_apply_pack(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, importpack::wasm_apply_pack)
}

// =========================================================================
// Planning, Forecast Calendar, Trend & Pattern Detector exports
// =========================================================================

#[no_mangle]
pub extern "C" fn bf_advance_schedule(ptr: u32, len: u32) -> i32 {
    handle_json_to_str(ptr, len, planning::wasm_advance_schedule)
}

#[no_mangle]
pub extern "C" fn bf_debt_payoff_plan(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, planning::wasm_debt_payoff_plan)
}

#[no_mangle]
pub extern "C" fn bf_engine_cashflow_trend(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, planning::wasm_engine_cashflow_trend)
}

#[no_mangle]
pub extern "C" fn bf_engine_detect_patterns(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, planning::wasm_engine_detect_patterns)
}

#[no_mangle]
pub extern "C" fn bf_engine_forecast_calendar(ptr: u32, len: u32) -> i32 {
    handle_json(ptr, len, planning::wasm_engine_forecast_calendar)
}
