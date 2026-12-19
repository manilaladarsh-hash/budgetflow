//! Local-time-aware date math, ISO-8601 parser/formatter, and DST-accurate TZ cache.
//!
//! Uses Howard Hinnant's O(1) civil calendar algorithms and caches per-UTC-day
//! timezone offsets from the host (`bf_tz_offset_min`) so 10,000+ transaction
//! scans avoid repeated WASM->JS boundary crossings while staying 100% accurate
//! across DST transitions.

use crate::host;
use std::cell::RefCell;
use std::collections::HashMap;
use std::fmt::Write;

const MS_PER_DAY: f64 = 86_400_000.0;
const DST_TRANSITION_SENTINEL: i32 = i32::MIN;

thread_local! {
    /// Maps UTC day index -> constant tz_offset_min for that UTC day,
    /// or `DST_TRANSITION_SENTINEL` if a DST jump occurs inside that UTC day.
    static TZ_DAY_CACHE: RefCell<HashMap<i64, i32>> = RefCell::new(HashMap::new());
}

pub fn clear_tz_cache() {
    TZ_DAY_CACHE.with(|c| c.borrow_mut().clear());
}

/// Fast DST-accurate timezone offset (minutes WEST of UTC, matching JS `Date.getTimezoneOffset()`).
#[inline]
pub fn cached_tz_offset_min(utc_ms: f64) -> i32 {
    if !utc_ms.is_finite() {
        return 0;
    }
    let utc_day = (utc_ms / MS_PER_DAY).floor() as i64;
    let cached = TZ_DAY_CACHE.with(|c| c.borrow().get(&utc_day).copied());
    match cached {
        Some(DST_TRANSITION_SENTINEL) => host::tz_offset_min(utc_ms),
        Some(off) => off,
        None => {
            let day_start = (utc_day as f64) * MS_PER_DAY;
            let day_end = ((utc_day + 1) as f64) * MS_PER_DAY - 1.0;
            let off_a = host::tz_offset_min(day_start);
            let off_b = host::tz_offset_min(day_end);
            let entry = if off_a == off_b {
                off_a
            } else {
                DST_TRANSITION_SENTINEL
            };
            TZ_DAY_CACHE.with(|c| {
                let mut map = c.borrow_mut();
                if map.len() > 8192 {
                    map.clear();
                }
                map.insert(utc_day, entry);
            });
            if entry == DST_TRANSITION_SENTINEL {
                host::tz_offset_min(utc_ms)
            } else {
                off_a
            }
        }
    }
}

// ---- Howard Hinnant civil calendar math ----

/// Days since 1970-01-01 from proleptic Gregorian `(y, m 1..=12, d 1..=31)`.
#[inline]
pub fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = y as i64 - if m <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400) as u64;
    let m = m as u64;
    let d = d as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe as i64 - 719_468
}

/// Proleptic Gregorian `(year, month 1..=12, day 1..=31)` from days since 1970-01-01.
#[inline]
pub fn civil_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    (y as i32, m as u32, d as u32)
}

/// Day of week from days since 1970-01-01: `0 = Sunday .. 6 = Saturday` (matches JS `getDay()`).
#[inline]
pub fn weekday_from_days(z: i64) -> u32 {
    (z + 4).rem_euclid(7) as u32
}

#[inline]
pub fn is_leap_year(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
}

/// Number of days in `(year, month 1..=12)`.
#[inline]
pub fn days_in_month_ymd(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(y) {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

/// Normalize arbitrary `(year, month0_indexed)` (where `month0` may be negative or >= 12)
/// into `(year, month 1..=12)`.
#[inline]
pub fn normalize_ym0(y: i32, m0: i32) -> (i32, u32) {
    let total = (y as i64) * 12 + (m0 as i64);
    let ny = total.div_euclid(12) as i32;
    let nm = (total.rem_euclid(12) + 1) as u32;
    (ny, nm)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LocalParts {
    pub year: i32,
    pub month: u32,   // 1..=12
    pub day: u32,     // 1..=31
    pub weekday: u32, // 0=Sun..6=Sat
    pub hour: u32,    // 0..=23
    pub minute: u32,  // 0..=59
    pub second: u32,  // 0..=59
    pub millis: u32,  // 0..=999
    pub local_days: i64,
}

/// Decompose a UTC millisecond timestamp into local wall-clock parts.
pub fn utc_ms_to_local(utc_ms: f64) -> Option<LocalParts> {
    if !utc_ms.is_finite() {
        return None;
    }
    let off_min = cached_tz_offset_min(utc_ms);
    let local_ms = utc_ms - (off_min as f64) * 60_000.0;
    let local_days = (local_ms / MS_PER_DAY).floor() as i64;
    let mut rem_ms = (local_ms - (local_days as f64) * MS_PER_DAY).floor() as i64;
    if rem_ms < 0 {
        rem_ms += 86_400_000;
    }
    if rem_ms >= 86_400_000 {
        rem_ms %= 86_400_000;
    }
    let (year, month, day) = civil_from_days(local_days);
    let weekday = weekday_from_days(local_days);
    let total_sec = (rem_ms / 1000) as u32;
    let millis = (rem_ms % 1000) as u32;
    let hour = total_sec / 3600;
    let minute = (total_sec % 3600) / 60;
    let second = total_sec % 60;
    Some(LocalParts {
        year,
        month,
        day,
        weekday,
        hour,
        minute,
        second,
        millis,
        local_days,
    })
}

/// Convert local civil date+time into UTC milliseconds (equivalent to `new Date(y, m-1, d, h, min, s, ms).getTime()`).
/// Handles arbitrary `day_offset` (e.g. `day = 0` or `day = 35`) and DST boundaries accurately.
pub fn local_to_utc_ms(
    year: i32,
    month1: i32,
    day: i32,
    hour: i32,
    minute: i32,
    second: i32,
    millis: i32,
) -> f64 {
    let (ny, nm) = normalize_ym0(year, month1 - 1);
    let base_days = days_from_civil(ny, nm, 1) + (day as i64 - 1);
    let time_ms = (hour as i64) * 3_600_000
        + (minute as i64) * 60_000
        + (second as i64) * 1_000
        + (millis as i64);
    let naive_utc_ms = (base_days as f64) * MS_PER_DAY + (time_ms as f64);
    let off1 = cached_tz_offset_min(naive_utc_ms);
    let utc1 = naive_utc_ms + (off1 as f64) * 60_000.0;
    let off2 = cached_tz_offset_min(utc1);
    if off2 == off1 {
        return utc1;
    }
    let utc2 = naive_utc_ms + (off2 as f64) * 60_000.0;
    let off3 = cached_tz_offset_min(utc2);
    if off3 == off2 {
        utc2
    } else {
        utc1
    }
}

/// Format UTC milliseconds into exact JS `Date.prototype.toISOString()` (`"YYYY-MM-DDTHH:mm:ss.sssZ"`).
pub fn format_iso_utc(utc_ms: f64) -> String {
    if !utc_ms.is_finite() {
        return String::new();
    }
    let ms_i = utc_ms.trunc() as i64;
    let days = ms_i.div_euclid(86_400_000);
    let rem = ms_i.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    let sec_total = rem / 1000;
    let ms = rem % 1000;
    let hh = sec_total / 3600;
    let mm = (sec_total % 3600) / 60;
    let ss = sec_total % 60;
    let mut out = String::with_capacity(24);
    if (0..=9999).contains(&y) {
        let _ = write!(
            out,
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
            y, m, d, hh, mm, ss, ms
        );
    } else {
        let _ = write!(
            out,
            "{:+07}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
            y, m, d, hh, mm, ss, ms
        );
    }
    out
}

/// Fast ECMAScript-compatible ISO-8601 parser returning UTC milliseconds (or `f64::NAN`).
/// - `"YYYY-MM-DD"` (date-only) -> UTC midnight (per ECMAScript spec)
/// - `"YYYY-MM-DDTHH:mm:ss(.sss)?Z"` or `±HH:MM` -> UTC ms
/// - `"YYYY-MM-DDTHH:mm:ss(.sss)?"` (no timezone designator) -> LOCAL wall-clock time (per ECMAScript spec)
pub fn parse_iso_ms(s: &str) -> f64 {
    let s = s.trim();
    let b = s.as_bytes();
    if b.len() < 10 {
        return f64::NAN;
    }
    let y = match parse_u32_slice(b, 0, 4) {
        Some(v) => v as i32,
        None => return f64::NAN,
    };
    if b[4] != b'-' {
        return f64::NAN;
    }
    let m = match parse_u32_slice(b, 5, 2) {
        Some(v) if (1..=12).contains(&v) => v,
        _ => return f64::NAN,
    };
    if b[7] != b'-' {
        return f64::NAN;
    }
    let d = match parse_u32_slice(b, 8, 2) {
        Some(v) if (1..=31).contains(&v) => v,
        _ => return f64::NAN,
    };
    if d > days_in_month_ymd(y, m) {
        return f64::NAN;
    }
    // Date-only "YYYY-MM-DD" -> UTC midnight.
    if b.len() == 10 {
        return (days_from_civil(y, m, d) as f64) * MS_PER_DAY;
    }
    if b[10] != b'T' && b[10] != b't' && b[10] != b' ' {
        return f64::NAN;
    }
    if b.len() < 16 {
        return f64::NAN;
    }
    let hh = match parse_u32_slice(b, 11, 2) {
        Some(v) if v <= 24 => v,
        _ => return f64::NAN,
    };
    if b[13] != b':' {
        return f64::NAN;
    }
    let mm = match parse_u32_slice(b, 14, 2) {
        Some(v) if v <= 59 => v,
        _ => return f64::NAN,
    };
    let mut pos = 16;
    let mut ss: u32 = 0;
    let mut ms: u32 = 0;
    if pos < b.len() && b[pos] == b':' {
        if pos + 3 > b.len() {
            return f64::NAN;
        }
        ss = match parse_u32_slice(b, pos + 1, 2) {
            Some(v) if v <= 59 => v,
            _ => return f64::NAN,
        };
        pos += 3;
        if pos < b.len() && b[pos] == b'.' {
            pos += 1;
            let frac_start = pos;
            let mut val: u32 = 0;
            let mut digits: u32 = 0;
            while pos < b.len() && b[pos].is_ascii_digit() {
                if digits < 3 {
                    val = val * 10 + (b[pos] - b'0') as u32;
                }
                digits += 1;
                pos += 1;
            }
            if pos == frac_start {
                return f64::NAN;
            }
            while digits < 3 {
                val *= 10;
                digits += 1;
            }
            ms = val;
        }
    }
    if hh == 24 && (mm != 0 || ss != 0 || ms != 0) {
        return f64::NAN;
    }
    // Check timezone suffix.
    if pos == b.len() {
        // No timezone designator -> local time.
        return local_to_utc_ms(
            y,
            m as i32,
            d as i32,
            hh as i32,
            mm as i32,
            ss as i32,
            ms as i32,
        );
    }
    let tz_offset_ms: f64 = match b[pos] {
        b'Z' | b'z' if pos + 1 == b.len() => 0.0,
        b'+' | b'-' => {
            let sign = if b[pos] == b'+' { 1.0 } else { -1.0 };
            pos += 1;
            let tzh = match parse_u32_slice(b, pos, 2) {
                Some(v) if v <= 23 => v,
                _ => return f64::NAN,
            };
            pos += 2;
            let tzm = if pos == b.len() {
                0
            } else {
                if b[pos] == b':' {
                    pos += 1;
                }
                if pos + 2 != b.len() {
                    return f64::NAN;
                }
                match parse_u32_slice(b, pos, 2) {
                    Some(v) if v <= 59 => v,
                    _ => return f64::NAN,
                }
            };
            sign * ((tzh as f64) * 3_600_000.0 + (tzm as f64) * 60_000.0)
        }
        _ => return f64::NAN,
    };
    let utc_ms = (days_from_civil(y, m, d) as f64) * MS_PER_DAY
        + (hh as f64) * 3_600_000.0
        + (mm as f64) * 60_000.0
        + (ss as f64) * 1_000.0
        + (ms as f64)
        - tz_offset_ms;
    utc_ms
}

#[inline]
fn parse_u32_slice(b: &[u8], start: usize, len: usize) -> Option<u32> {
    if start + len > b.len() {
        return None;
    }
    let mut v: u32 = 0;
    for &c in &b[start..start + len] {
        if !c.is_ascii_digit() {
            return None;
        }
        v = v * 10 + (c - b'0') as u32;
    }
    Some(v)
}

/// Format `"YYYY-MM-DD"` from civil year/month/day.
#[inline]
pub fn format_day_key(y: i32, m: u32, d: u32) -> String {
    let mut out = String::with_capacity(10);
    let _ = write!(out, "{:04}-{:02}-{:02}", y, m, d);
    out
}

/// Format `"YYYY-MM-DD"` in the local timezone (empty string if NaN/invalid).
pub fn local_day_key(utc_ms: f64) -> String {
    match utc_ms_to_local(utc_ms) {
        Some(p) => format_day_key(p.year, p.month, p.day),
        None => String::new(),
    }
}

/// Parse `"YYYY-MM-DD"` into `(y, m, d)` (matching JS `String(key).split('-').map(Number)`).
pub fn parse_day_key_parts(key: &str) -> Option<(i32, u32, u32)> {
    let mut it = key.trim().split('-');
    let y: i32 = it.next()?.parse().ok()?;
    let m: i32 = it.next()?.parse().ok()?;
    let d: i32 = it.next()?.parse().ok()?;
    if y == 0 || m <= 0 || d <= 0 {
        return None;
    }
    Some((y, m as u32, d as u32))
}

/// `"2026-11-01"` -> UTC ms of local noon (12:00:00.000), or `NaN` when invalid.
pub fn date_from_day_key(key: &str) -> f64 {
    match parse_day_key_parts(key) {
        Some((y, m, d)) => local_to_utc_ms(y, m as i32, d as i32, 12, 0, 0, 0),
        None => f64::NAN,
    }
}

/// Local `00:00:00.000` for the day containing `utc_ms`.
pub fn start_of_day(utc_ms: f64) -> f64 {
    match utc_ms_to_local(utc_ms) {
        Some(p) => local_to_utc_ms(p.year, p.month as i32, p.day as i32, 0, 0, 0, 0),
        None => f64::NAN,
    }
}

/// Add `days` local calendar days (preserving local hh:mm:ss.ms across DST).
pub fn add_days(utc_ms: f64, days: i32) -> f64 {
    match utc_ms_to_local(utc_ms) {
        Some(p) => local_to_utc_ms(
            p.year,
            p.month as i32,
            p.day as i32 + days,
            p.hour as i32,
            p.minute as i32,
            p.second as i32,
            p.millis as i32,
        ),
        None => f64::NAN,
    }
}

/// Next Sunday 00:00 local strictly after the given day (a Sunday returns +7 days).
pub fn get_next_sunday(utc_ms: f64) -> f64 {
    match utc_ms_to_local(utc_ms) {
        Some(p) => {
            let delta = if p.weekday == 0 {
                7
            } else {
                (7 - p.weekday) as i32
            };
            local_to_utc_ms(p.year, p.month as i32, p.day as i32 + delta, 0, 0, 0, 0)
        }
        None => f64::NAN,
    }
}

/// Start of the local week containing `utc_ms` (Sunday 00:00 local).
pub fn start_of_week_sunday(utc_ms: f64) -> f64 {
    match utc_ms_to_local(utc_ms) {
        Some(p) => local_to_utc_ms(
            p.year,
            p.month as i32,
            p.day as i32 - p.weekday as i32,
            0,
            0,
            0,
            0,
        ),
        None => f64::NAN,
    }
}

/// Format countdown duration (`"2d 3h"`, `"3h 5m"`, `"5m"`, `"0m"`).
pub fn format_countdown(ms: f64) -> String {
    if !ms.is_finite() || ms <= 0.0 {
        return "0m".to_owned();
    }
    let total_sec = (ms / 1000.0).floor() as i64;
    let d = total_sec / 86_400;
    let h = (total_sec % 86_400) / 3600;
    let m = (total_sec % 3600) / 60;
    if d > 0 {
        format!("{}d {}h", d, h)
    } else if h > 0 {
        format!("{}h {}m", h, m)
    } else {
        format!("{}m", m)
    }
}

pub fn same_month(a_ms: f64, b_ms: f64) -> bool {
    match (utc_ms_to_local(a_ms), utc_ms_to_local(b_ms)) {
        (Some(a), Some(b)) => a.year == b.year && a.month == b.month,
        _ => false,
    }
}

pub fn days_in_month(utc_ms: f64) -> u32 {
    match utc_ms_to_local(utc_ms) {
        Some(p) => days_in_month_ymd(p.year, p.month),
        None => 30,
    }
}

/// Shift local month by `delta` and return the 1st of that month at 12:00:00.000 local.
pub fn shift_month(utc_ms: f64, delta: i32) -> f64 {
    match utc_ms_to_local(utc_ms) {
        Some(p) => local_to_utc_ms(p.year, p.month as i32 + delta, 1, 12, 0, 0, 0),
        None => f64::NAN,
    }
}

/// Combine a chosen local day key with `now`'s local time-of-day.
pub fn iso_for_day(day_key: &str, now_ms: f64) -> String {
    let today = local_day_key(now_ms);
    if day_key.is_empty() || day_key == today {
        return format_iso_utc(now_ms);
    }
    let (y, m, d) = match parse_day_key_parts(day_key) {
        Some(parts) => parts,
        None => return format_iso_utc(now_ms),
    };
    let now_parts = match utc_ms_to_local(now_ms) {
        Some(p) => p,
        None => return format_iso_utc(now_ms),
    };
    let target_ms = local_to_utc_ms(
        y,
        m as i32,
        d as i32,
        now_parts.hour as i32,
        now_parts.minute as i32,
        now_parts.second as i32,
        0,
    );
    format_iso_utc(target_ms)
}

pub const WEEKDAY_LONG: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];

pub const WEEKDAY_SHORT: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

pub const MONTH_SHORT: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/// `"Today"`, `"Yesterday"`, or `"Sat, Oct 31"` (with year if different from `now`).
pub fn relative_day_label(day_key: &str, now_ms: f64) -> String {
    let today = local_day_key(now_ms);
    if day_key == today {
        return "Today".to_owned();
    }
    let yesterday = local_day_key(add_days(now_ms, -1));
    if day_key == yesterday {
        return "Yesterday".to_owned();
    }
    let target_ms = date_from_day_key(day_key);
    let (Some(d), Some(now_p)) = (utc_ms_to_local(target_ms), utc_ms_to_local(now_ms)) else {
        return day_key.to_owned();
    };
    let wd = WEEKDAY_SHORT[(d.weekday % 7) as usize];
    let mon = MONTH_SHORT[((d.month.saturating_sub(1)) % 12) as usize];
    if d.year != now_p.year {
        format!("{}, {} {}, {}", wd, mon, d.day, d.year)
    } else {
        format!("{}, {} {}", wd, mon, d.day)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::{set_test_tz, TestTz};

    #[test]
    fn uses_local_days_not_utc_in_toronto() {
        set_test_tz(TestTz::AmericaToronto);
        clear_tz_cache();
        // 9:30pm in Toronto on Oct 31 is Nov 1 in UTC.
        let ms = parse_iso_ms("2026-11-01T01:30:00.000Z");
        assert_eq!(format_iso_utc(ms), "2026-11-01T01:30:00.000Z");
        assert_eq!(local_day_key(ms), "2026-10-31");
    }

    #[test]
    fn finds_next_sunday_and_start_of_week_across_dst() {
        set_test_tz(TestTz::AmericaToronto);
        clear_tz_cache();
        let wed = local_to_utc_ms(2026, 10, 28, 15, 0, 0, 0);
        assert_eq!(local_day_key(get_next_sunday(wed)), "2026-11-01");
        let sun = local_to_utc_ms(2026, 11, 1, 9, 0, 0, 0);
        assert_eq!(local_day_key(get_next_sunday(sun)), "2026-11-08");
        let nov4 = local_to_utc_ms(2026, 11, 4, 0, 0, 0, 0);
        assert_eq!(local_day_key(start_of_week_sunday(nov4)), "2026-11-01");
    }

    #[test]
    fn formats_countdowns() {
        assert_eq!(format_countdown(2.0 * 86_400_000.0 + 3.0 * 3_600_000.0), "2d 3h");
        assert_eq!(format_countdown(5.0 * 60_000.0), "5m");
        assert_eq!(format_countdown(0.0), "0m");
        assert_eq!(format_countdown(-5000.0), "0m");
    }

    #[test]
    fn backdates_to_chosen_local_day() {
        set_test_tz(TestTz::AmericaToronto);
        clear_tz_cache();
        let now = local_to_utc_ms(2026, 11, 3, 20, 15, 0, 0);
        let back = iso_for_day("2026-11-01", now);
        assert_eq!(local_day_key(parse_iso_ms(&back)), "2026-11-01");
        assert_eq!(iso_for_day(&local_day_key(now), now), format_iso_utc(now));
    }
}
