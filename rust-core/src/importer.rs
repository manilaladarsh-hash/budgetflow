//! Bank & credit card statement import engine: CSV (auto-detected layouts,
//! headerless inference, French/English dates & money formats), OFX/QFX/QBO,
//! bank detection, payment/transfer/self-transfer classification, duplicate &
//! manual-entry matching, cross-account transfer pairing, and budget suggestions.
//!
//! Zero-dependency, panic-free Rust port of `app/src/lib/importer.js`.

use std::collections::{HashMap, HashSet};

use crate::cycle;
use crate::dates;
use crate::host;
use crate::json::{parse_js_float_prefix, JsonObj, JsonValue};
use crate::merchants::{
    self, category_for_concept, clean_merchant, collapse_ws_trim, concept_for_text, history_index,
    match_etransfer_token_at, merchant_key, merchant_key_from_cleaned, strip_bmo_code,
    suggest_category,
};
use crate::money::round_money;
use crate::transactions::{new_id, INCOME_ID};

// ---- Helpers ----

#[inline]
fn is_js_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

#[inline]
fn is_word_boundary(bytes: &[u8], idx: usize) -> bool {
    let prev = if idx > 0 { is_js_word(bytes[idx - 1]) } else { false };
    let curr = if idx < bytes.len() { is_js_word(bytes[idx]) } else { false };
    prev != curr
}

fn contains_word(haystack: &str, word: &str) -> bool {
    let h = haystack.as_bytes();
    let w = word.as_bytes();
    if w.is_empty() || h.len() < w.len() {
        return false;
    }
    let mut offset = 0;
    while let Some(rel) = haystack[offset..].find(word) {
        let pos = offset + rel;
        if is_word_boundary(h, pos) && is_word_boundary(h, pos + w.len()) {
            return true;
        }
        offset = pos + 1;
    }
    false
}

fn find_word(haystack: &str, word: &str) -> Option<usize> {
    let h = haystack.as_bytes();
    let w = word.as_bytes();
    if w.is_empty() || h.len() < w.len() {
        return None;
    }
    let mut offset = 0;
    while let Some(rel) = haystack[offset..].find(word) {
        let pos = offset + rel;
        if is_word_boundary(h, pos) && is_word_boundary(h, pos + w.len()) {
            return Some(pos);
        }
        offset = pos + 1;
    }
    None
}

fn starts_with_word(s: &str, prefix: &str) -> bool {
    s.starts_with(prefix) && is_word_boundary(s.as_bytes(), prefix.len())
}

fn skip_ws(s: &str, mut i: usize) -> usize {
    let bytes = s.as_bytes();
    while i < bytes.len() {
        if bytes[i].is_ascii_whitespace() {
            i += 1;
        } else if bytes[i] >= 0x80 {
            if let Some(ch) = s[i..].chars().next() {
                if ch.is_whitespace() {
                    i += ch.len_utf8();
                    continue;
                }
            }
            break;
        } else {
            break;
        }
    }
    i
}

/// ASCII case-insensitive substring search returning byte offset in `haystack`.
fn find_ascii_ci(haystack: &str, needle_upper: &str) -> Option<usize> {
    let h = haystack.as_bytes();
    let n = needle_upper.as_bytes();
    if n.is_empty() {
        return Some(0);
    }
    if h.len() < n.len() {
        return None;
    }
    let first = n[0];
    let limit = h.len() - n.len();
    for i in 0..=limit {
        if h[i].to_ascii_uppercase() == first {
            let mut matched = true;
            for j in 1..n.len() {
                if h[i + j].to_ascii_uppercase() != n[j] {
                    matched = false;
                    break;
                }
            }
            if matched {
                return Some(i);
            }
        }
    }
    None
}

fn contains_ascii_ci(haystack: &str, needle_upper: &str) -> bool {
    find_ascii_ci(haystack, needle_upper).is_some()
}

/// Civil day count since Unix epoch for `"YYYY-MM-DD"`, DST-invariant.
pub(crate) fn civil_days_from_key(key: &str) -> Option<i64> {
    let mut parts = key.split('-');
    let y: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let d: i64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400) as u64;
    let m_u = m as u64;
    let d_u = d as u64;
    let doy = (153 * (if m_u > 2 { m_u - 3 } else { m_u + 9 }) + 2) / 5 + d_u - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe as i64 - 719_468)
}

pub(crate) fn day_diff(a: &str, b: &str) -> i64 {
    if let (Some(da), Some(db)) = (civil_days_from_key(a), civil_days_from_key(b)) {
        return da - db;
    }
    let ms_a = dates::date_from_day_key(a);
    let ms_b = dates::date_from_day_key(b);
    if ms_a.is_finite() && ms_b.is_finite() {
        ((ms_a - ms_b) / 86_400_000.0).round() as i64
    } else {
        0
    }
}

fn locale_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    if a.is_ascii() && b.is_ascii() {
        for (&ba, &bb) in a.as_bytes().iter().zip(b.as_bytes().iter()) {
            let ord = ba.to_ascii_lowercase().cmp(&bb.to_ascii_lowercase());
            if ord != std::cmp::Ordering::Equal {
                return ord;
            }
        }
        return a.len().cmp(&b.len()).then_with(|| a.cmp(b));
    }
    let la = a.to_lowercase();
    let lb = b.to_lowercase();
    la.cmp(&lb).then_with(|| a.cmp(b))
}

// ---------------------------------------------------------------- CSV ----

fn detect_delimiter(text: &str) -> char {
    let mut lines: Vec<&str> = Vec::with_capacity(8);
    for raw_line in text.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if !line.trim().is_empty() {
            lines.push(line);
            if lines.len() >= 8 {
                break;
            }
        }
    }
    const CANDIDATES: [char; 4] = [',', ';', '\t', '|'];
    let mut best_delim = ',';
    let mut best_score = 0usize;
    let mut has_best = false;
    for d in CANDIDATES {
        let score: usize = lines.iter().map(|l| l.matches(d).count()).sum();
        if !has_best || score > best_score {
            best_delim = d;
            best_score = score;
            has_best = true;
        }
    }
    best_delim
}

pub fn parse_csv(input: &str) -> Vec<Vec<String>> {
    let text = input.strip_prefix('\u{FEFF}').unwrap_or(input);
    let delim = detect_delimiter(text) as u8;
    let bytes = text.as_bytes();
    let mut rows: Vec<Vec<String>> = Vec::with_capacity((bytes.len() / 48).min(8192));
    let mut row: Vec<String> = Vec::with_capacity(8);
    let mut cell = String::new();
    let mut i = 0usize;
    let n = bytes.len();

    while i <= n {
        // Skip leading spaces only when checking if a quoted cell begins.
        let field_start = i;
        let mut q = i;
        while q < n && (bytes[q] == b' ' || bytes[q] == b'\t') && bytes[q] != delim {
            q += 1;
        }
        if q < n && bytes[q] == b'"' {
            // Quoted field
            i = q + 1;
            cell.clear();
            let mut seg_start = i;
            let mut in_quotes = true;
            while i < n {
                if in_quotes {
                    if bytes[i] == b'"' {
                        cell.push_str(&text[seg_start..i]);
                        if i + 1 < n && bytes[i + 1] == b'"' {
                            cell.push('"');
                            i += 2;
                            seg_start = i;
                        } else {
                            in_quotes = false;
                            i += 1;
                            seg_start = i;
                        }
                    } else {
                        i += 1;
                    }
                } else if bytes[i] == delim || bytes[i] == b'\n' || bytes[i] == b'\r' {
                    cell.push_str(&text[seg_start..i]);
                    break;
                } else {
                    i += 1;
                }
            }
            if i == n && seg_start < n {
                cell.push_str(&text[seg_start..n]);
            }
            row.push(cell.trim().to_owned());
        } else {
            // Unquoted field: zero-copy scan directly to delimiter or newline.
            while i < n && bytes[i] != delim && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            row.push(text[field_start..i].trim().to_owned());
        }

        if i < n && bytes[i] == delim {
            i += 1;
            continue;
        }
        if i < n && (bytes[i] == b'\r' || bytes[i] == b'\n') {
            if bytes[i] == b'\r' && i + 1 < n && bytes[i + 1] == b'\n' {
                i += 2;
            } else {
                i += 1;
            }
            if row.iter().any(|c| !c.is_empty()) {
                rows.push(row);
            }
            row = Vec::with_capacity(8);
            if i == n {
                break;
            }
        } else {
            // End of input
            if row.iter().any(|c| !c.is_empty()) {
                rows.push(row);
            }
            break;
        }
    }
    rows
}

// -------------------------------------------------------------- Dates ----

fn month_from_name(name: &str) -> Option<u32> {
    match name {
        "JAN" | "JANV" | "JANVIER" | "JANUARY" => Some(1),
        "FEB" | "FEV" | "F\u{00C9}V" | "FEVR" | "F\u{00C9}VR" | "FEBRUARY" | "F\u{00C9}VRIER"
        | "FEVRIER" => Some(2),
        "MAR" | "MARS" | "MARCH" => Some(3),
        "APR" | "AVR" | "APRIL" | "AVRIL" => Some(4),
        "MAY" | "MAI" => Some(5),
        "JUN" | "JUIN" | "JUNE" => Some(6),
        "JUL" | "JUIL" | "JULY" | "JUILLET" => Some(7),
        "AUG" | "AOU" | "AO\u{00DB}" | "AOUT" | "AO\u{00DB}T" | "AUGUST" => Some(8),
        "SEP" | "SEPT" | "SEPTEMBER" | "SEPTEMBRE" => Some(9),
        "OCT" | "OCTOBER" | "OCTOBRE" => Some(10),
        "NOV" | "NOVEMBER" | "NOVEMBRE" => Some(11),
        "DEC" | "D\u{00C9}C" | "DECEMBER" | "D\u{00C9}CEMBRE" | "DECEMBRE" => Some(12),
        _ => None,
    }
}

fn valid_day_key(mut y: i32, m: u32, d: u32) -> Option<String> {
    if y < 100 {
        y += 2000;
    }
    if !(1990..=2100).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let max_d = dates::days_in_month_ymd(y, m);
    if d > max_d {
        return None;
    }
    Some(format!("{:04}-{:02}-{:02}", y, m, d))
}

fn is_month_char(c: char) -> bool {
    c.is_ascii_uppercase() || c == '\u{00C9}' || c == '\u{00DB}'
}

/// Parses `^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$`.
fn parse_numeric_last_year(s: &str) -> Option<(u32, u32, i32)> {
    let b = s.as_bytes();
    let mut i = 0;
    let d1_start = i;
    while i < b.len() && b[i].is_ascii_digit() && i - d1_start < 2 {
        i += 1;
    }
    if i == d1_start || i >= b.len() || !matches!(b[i], b'-' | b'/' | b'.') {
        return None;
    }
    let g1: u32 = s[d1_start..i].parse().ok()?;
    i += 1;
    let d2_start = i;
    while i < b.len() && b[i].is_ascii_digit() && i - d2_start < 2 {
        i += 1;
    }
    if i == d2_start || i >= b.len() || !matches!(b[i], b'-' | b'/' | b'.') {
        return None;
    }
    let g2: u32 = s[d2_start..i].parse().ok()?;
    i += 1;
    let y_start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let y_len = i - y_start;
    if i != b.len() || !(2..=4).contains(&y_len) {
        return None;
    }
    let g3: i32 = s[y_start..i].parse().ok()?;
    Some((g1, g2, g3))
}

/// Parse bank dates. `order`: `"MDY"` or `"DMY"` for numeric dates with year last.
pub fn parse_date(value: &str, order: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Zero-alloc fast path for standard YYYY-MM-DD (or YYYY-MM-DDT...) dates.
    let tb = trimmed.as_bytes();
    if tb.len() >= 10
        && tb[4] == b'-'
        && tb[7] == b'-'
        && tb[0].is_ascii_digit()
        && tb[1].is_ascii_digit()
        && tb[2].is_ascii_digit()
        && tb[3].is_ascii_digit()
        && tb[5].is_ascii_digit()
        && tb[6].is_ascii_digit()
        && tb[8].is_ascii_digit()
        && tb[9].is_ascii_digit()
    {
        let y = ((tb[0] - b'0') as i32) * 1000
            + ((tb[1] - b'0') as i32) * 100
            + ((tb[2] - b'0') as i32) * 10
            + (tb[3] - b'0') as i32;
        let m = ((tb[5] - b'0') as u32) * 10 + (tb[6] - b'0') as u32;
        let d = ((tb[8] - b'0') as u32) * 10 + (tb[9] - b'0') as u32;
        if (1990..=2100).contains(&y)
            && (1..=12).contains(&m)
            && d >= 1
            && d <= dates::days_in_month_ymd(y, m)
        {
            return Some(trimmed[..10].to_owned());
        }
        return None;
    }

    let s = if trimmed.is_ascii() {
        collapse_ws_trim(&trimmed.to_ascii_uppercase())
    } else {
        collapse_ws_trim(&trimmed.to_uppercase())
    };
    if s.is_empty() {
        return None;
    }
    let b = s.as_bytes();

    // 1. ^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2}) (prefix match)
    if b.len() >= 8
        && b[0].is_ascii_digit()
        && b[1].is_ascii_digit()
        && b[2].is_ascii_digit()
        && b[3].is_ascii_digit()
        && matches!(b[4], b'-' | b'/' | b'.')
    {
        let y: i32 = s[0..4].parse().ok()?;
        let mut i = 5;
        let m_start = i;
        while i < b.len() && b[i].is_ascii_digit() && i - m_start < 2 {
            i += 1;
        }
        if i > m_start && i < b.len() && matches!(b[i], b'-' | b'/' | b'.') {
            let m: u32 = s[m_start..i].parse().ok()?;
            i += 1;
            let d_start = i;
            while i < b.len() && b[i].is_ascii_digit() && i - d_start < 2 {
                i += 1;
            }
            if i > d_start {
                let d: u32 = s[d_start..i].parse().ok()?;
                return valid_day_key(y, m, d);
            }
        }
    }

    // 2. ^(\d{4})(\d{2})(\d{2})(?:\d{6})?(?:\.\d+)?(?:\[.*\])?$
    if b.len() >= 8 && b[0..8].iter().all(|c| c.is_ascii_digit()) {
        let mut i = 8;
        if b.len() >= 14 && b[8..14].iter().all(|c| c.is_ascii_digit()) {
            i = 14;
        }
        if b.get(i) == Some(&b'.') {
            let frac_start = i + 1;
            let mut j = frac_start;
            while j < b.len() && b[j].is_ascii_digit() {
                j += 1;
            }
            if j > frac_start {
                i = j;
            }
        }
        if b.get(i) == Some(&b'[') && b.last() == Some(&b']') && i < b.len() - 1 {
            i = b.len();
        }
        if i == b.len() {
            let y: i32 = s[0..4].parse().ok()?;
            let m: u32 = s[4..6].parse().ok()?;
            let d: u32 = s[6..8].parse().ok()?;
            return valid_day_key(y, m, d);
        }
    }

    // 3. ^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$
    if let Some((g1, g2, g3)) = parse_numeric_last_year(&s) {
        return if order == "DMY" {
            valid_day_key(g3, g2, g1)
        } else {
            valid_day_key(g3, g1, g2)
        };
    }

    // 4. ^(\d{1,2})[ -]([A-ZÉÛ]{3,9})\.?,?[ -](\d{2,4})$
    {
        let mut i = 0;
        while i < b.len() && b[i].is_ascii_digit() && i < 2 {
            i += 1;
        }
        if i > 0 && matches!(b.get(i), Some(b' ' | b'-')) {
            if let Ok(day) = s[..i].parse::<u32>() {
                i += 1;
                let m_start = i;
                let mut m_chars = 0usize;
                for (rel, ch) in s[m_start..].char_indices() {
                    if is_month_char(ch) {
                        m_chars += 1;
                        i = m_start + rel + ch.len_utf8();
                    } else {
                        break;
                    }
                }
                if (3..=9).contains(&m_chars) {
                    let month_str = &s[m_start..i];
                    if b.get(i) == Some(&b'.') {
                        i += 1;
                    }
                    if b.get(i) == Some(&b',') {
                        i += 1;
                    }
                    if matches!(b.get(i), Some(b' ' | b'-')) {
                        i += 1;
                        let y_start = i;
                        while i < b.len() && b[i].is_ascii_digit() {
                            i += 1;
                        }
                        let y_len = i - y_start;
                        if i == b.len() && (2..=4).contains(&y_len) {
                            if let (Some(month), Ok(year)) =
                                (month_from_name(month_str), s[y_start..i].parse::<i32>())
                            {
                                return valid_day_key(year, month, day);
                            }
                        }
                    }
                }
            }
        }
    }

    // 5. ^([A-ZÉÛ]{3,9})\.? (\d{1,2}),? (\d{4})$
    {
        let mut i = 0;
        let mut m_chars = 0usize;
        for (rel, ch) in s.char_indices() {
            if is_month_char(ch) {
                m_chars += 1;
                i = rel + ch.len_utf8();
            } else {
                break;
            }
        }
        if (3..=9).contains(&m_chars) {
            let month_str = &s[..i];
            if b.get(i) == Some(&b'.') {
                i += 1;
            }
            if b.get(i) == Some(&b' ') {
                i += 1;
                let d_start = i;
                while i < b.len() && b[i].is_ascii_digit() && i - d_start < 2 {
                    i += 1;
                }
                if i > d_start {
                    if let Ok(day) = s[d_start..i].parse::<u32>() {
                        if b.get(i) == Some(&b',') {
                            i += 1;
                        }
                        if b.get(i) == Some(&b' ') {
                            i += 1;
                            let y_start = i;
                            while i < b.len() && b[i].is_ascii_digit() {
                                i += 1;
                            }
                            if i == b.len() && i - y_start == 4 {
                                if let (Some(month), Ok(year)) =
                                    (month_from_name(month_str), s[y_start..i].parse::<i32>())
                                {
                                    return valid_day_key(year, month, day);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    None
}

pub fn detect_date_order<'a, I>(values: I) -> (&'static str, bool)
where
    I: IntoIterator<Item = &'a str>,
{
    let mut mdy = false;
    let mut dmy = false;
    let mut numeric = false;
    for v in values {
        if let Some((g1, g2, _)) = parse_numeric_last_year(v.trim()) {
            numeric = true;
            if g1 > 12 {
                dmy = true;
            }
            if g2 > 12 {
                mdy = true;
            }
        }
    }
    if mdy && !dmy {
        ("MDY", false)
    } else if dmy && !mdy {
        ("DMY", false)
    } else {
        ("MDY", numeric)
    }
}

// ------------------------------------------------------------- Amounts ----

/// Parses "$1,234.56", "-12.34", "(12.34)", "12.34-", "1 234,56 $", "12.34 CR".
pub fn parse_money(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Zero-alloc fast path for plain `[+-]?\d+(\.\d+)?` (99% of CSV rows).
    {
        let b = trimmed.as_bytes();
        let mut i = if matches!(b[0], b'-' | b'+') { 1 } else { 0 };
        let mut digits = 0usize;
        let mut dots = 0usize;
        let mut plain = i < b.len();
        while i < b.len() {
            if b[i].is_ascii_digit() {
                digits += 1;
            } else if b[i] == b'.' && dots == 0 {
                dots = 1;
            } else {
                plain = false;
                break;
            }
            i += 1;
        }
        if plain && digits > 0 {
            let n = trimmed.parse::<f64>().ok()?;
            return if n.is_finite() {
                Some(if n == 0.0 { 0.0 } else { n })
            } else {
                None
            };
        }
    }

    let mut s = if trimmed.is_ascii() {
        trimmed.to_ascii_uppercase()
    } else {
        trimmed.to_uppercase()
    };
    let mut sign = 1.0f64;

    // /\bCR\b|CRÉDIT$/
    let cr_pos = find_word(&s, "CR");
    let credit_pos = if s.ends_with("CR\u{00C9}DIT") {
        Some(s.len() - "CR\u{00C9}DIT".len())
    } else {
        None
    };
    match (cr_pos, credit_pos) {
        (Some(p1), Some(p2)) => {
            sign = -1.0;
            if p1 <= p2 {
                s.replace_range(p1..p1 + 2, "");
            } else {
                s.truncate(p2);
            }
        }
        (Some(p), None) => {
            sign = -1.0;
            s.replace_range(p..p + 2, "");
        }
        (None, Some(p)) => {
            sign = -1.0;
            s.truncate(p);
        }
        (None, None) => {}
    }

    // Remove first /\bDR\b/
    if let Some(p) = find_word(&s, "DR") {
        s.replace_range(p..p + 2, "");
    }

    // /^\(.*\)$/
    if s.starts_with('(') && s.ends_with(')') && s.len() >= 2 {
        sign = -sign;
        s = s[1..s.len() - 1].to_owned();
    }

    // Remove /[A-Z$€£¥₹\s\u00a0]/g
    let mut cleaned = String::with_capacity(s.len());
    for ch in s.chars() {
        if ch.is_ascii_uppercase()
            || matches!(ch, '$' | '\u{20AC}' | '\u{00A3}' | '\u{00A5}' | '\u{20B9}' | '\u{00A0}')
            || ch.is_whitespace()
        {
            continue;
        }
        cleaned.push(ch);
    }

    let mut slice = cleaned.as_str();
    if let Some(rest) = slice.strip_suffix('-') {
        sign = -sign;
        slice = rest;
    }
    if let Some(rest) = slice.strip_prefix('-') {
        sign = -sign;
        slice = rest;
    } else if let Some(rest) = slice.strip_prefix('+') {
        slice = rest;
    }

    if slice.is_empty() || !slice.bytes().all(|b| b.is_ascii_digit() || b == b'.' || b == b',') {
        return None;
    }

    let bytes = slice.as_bytes();
    let ends_comma_2 = bytes.len() >= 3
        && bytes[bytes.len() - 3] == b','
        && bytes[bytes.len() - 2].is_ascii_digit()
        && bytes[bytes.len() - 1].is_ascii_digit();
    let ends_dot_2 = bytes.len() >= 3
        && bytes[bytes.len() - 3] == b'.'
        && bytes[bytes.len() - 2].is_ascii_digit()
        && bytes[bytes.len() - 1].is_ascii_digit();

    let num_str = if ends_comma_2 && !ends_dot_2 {
        slice.replace('.', "").replacen(',', ".", 1)
    } else {
        slice.replace(',', "")
    };

    let n = parse_js_float_prefix(&num_str)?;
    let res = sign * n;
    if res.is_finite() {
        Some(if res == 0.0 { 0.0 } else { res })
    } else {
        None
    }
}

// ------------------------------------------------------ Column roles ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Role {
    Date,
    PostedDate,
    Description,
    Description2,
    Amount,
    Debit,
    Credit,
    Balance,
    Category,
    Type,
    Currency,
    Status,
    Ignore,
}

fn is_credit_header(h: &str) -> bool {
    if matches!(
        h,
        "credit"
            | "credits"
            | "deposit"
            | "deposits"
            | "deposit amount"
            | "money in"
            | "funds in"
            | "credit amount"
            | "cr\u{00e9}dit"
            | "depot"
            | "depots"
            | "d\u{00e9}pot"
            | "d\u{00e9}pots"
            | "dep\u{00f4}t"
            | "dep\u{00f4}ts"
            | "d\u{00e9}p\u{00f4}t"
            | "d\u{00e9}p\u{00f4}ts"
    ) {
        return true;
    }
    // payments? ?(?:& )?credits?
    if let Some(rest) = h.strip_prefix("payment") {
        let rest = rest.strip_prefix('s').unwrap_or(rest);
        let rest = rest.strip_prefix(' ').unwrap_or(rest);
        let rest = rest.strip_prefix("& ").unwrap_or(rest);
        if rest == "credit" || rest == "credits" {
            return true;
        }
    }
    false
}

fn role_for(header: &str) -> Option<Role> {
    let replaced = header.to_lowercase().replace('_', " ");
    let h = collapse_ws_trim(&replaced);
    match h.as_str() {
        "transaction date"
        | "trans date"
        | "trans. date"
        | "date of transaction"
        | "date de transaction"
        | "date de la transaction"
        | "date d'operation"
        | "date d'op\u{00e9}ration"
        | "effective date"
        | "date" => Some(Role::Date),

        "posted date"
        | "posting date"
        | "date posted"
        | "post date"
        | "date processed"
        | "settlement date"
        | "date de comptabilisation"
        | "date d'inscription" => Some(Role::PostedDate),

        "description"
        | "description 1"
        | "merchant"
        | "merchant name"
        | "payee"
        | "name"
        | "details"
        | "transaction details"
        | "transaction description"
        | "transactions"
        | "narrative"
        | "libelle"
        | "libell\u{00e9}"
        | "description de la transaction"
        | "nom" => Some(Role::Description),

        "description 2"
        | "sub-description"
        | "subdescription"
        | "memo"
        | "note"
        | "notes"
        | "extended details"
        | "additional info"
        | "d\u{00e9}tails" => Some(Role::Description2),

        "amount"
        | "cad"
        | "cad$"
        | "amount (cad)"
        | "amount ($)"
        | "transaction amount"
        | "montant"
        | "amount cad"
        | "net amount"
        | "net cash amount"
        | "value" => Some(Role::Amount),

        "debit"
        | "debits"
        | "withdrawal"
        | "withdrawals"
        | "withdrawal amount"
        | "money out"
        | "funds out"
        | "debit amount"
        | "charge"
        | "charges"
        | "retrait"
        | "retraits"
        | "d\u{00e9}bit" => Some(Role::Debit),

        s if is_credit_header(s) => Some(Role::Credit),

        "balance" | "running balance" | "solde" => Some(Role::Balance),

        "category" | "categorie" | "cat\u{00e9}gorie" | "merchant category" => Some(Role::Category),

        "type"
        | "transaction type"
        | "type of transaction"
        | "credit/debit"
        | "debit/credit"
        | "transaction"
        | "dr/cr" => Some(Role::Type),

        "currency" | "devise" => Some(Role::Currency),

        "status" | "transaction status" | "statut" => Some(Role::Status),

        "account"
        | "account id"
        | "account number"
        | "account type"
        | "card"
        | "card no"
        | "card no."
        | "card number"
        | "card #"
        | "first bank card"
        | "card member"
        | "cardmember"
        | "item #"
        | "item"
        | "cheque number"
        | "check number"
        | "reference"
        | "reference number"
        | "filter"
        | "usd"
        | "usd$"
        | "foreign amount"
        | "exchange rate" => Some(Role::Ignore),

        _ => None,
    }
}

#[derive(Debug, Default, Clone)]
struct ColMap {
    date: Option<usize>,
    posted_date: Option<usize>,
    description: Option<usize>,
    description2: Option<usize>,
    amount: Option<usize>,
    debit: Option<usize>,
    credit: Option<usize>,
    balance: Option<usize>,
    category: Option<usize>,
    col_type: Option<usize>,
    currency: Option<usize>,
    status: Option<usize>,
}

impl ColMap {
    fn apply_overrides(&mut self, obj: &JsonValue) {
        let get_idx = |k: &str| -> Option<Option<usize>> {
            let v = obj.get(k)?;
            if v.is_null() {
                Some(None)
            } else {
                v.as_f64()
                    .filter(|&n| n >= 0.0)
                    .map(|n| Some(n as usize))
            }
        };
        if let Some(v) = get_idx("date") { self.date = v; }
        if let Some(v) = get_idx("postedDate") { self.posted_date = v; }
        if let Some(v) = get_idx("description") { self.description = v; }
        if let Some(v) = get_idx("description2") { self.description2 = v; }
        if let Some(v) = get_idx("amount") { self.amount = v; }
        if let Some(v) = get_idx("debit") { self.debit = v; }
        if let Some(v) = get_idx("credit") { self.credit = v; }
        if let Some(v) = get_idx("balance") { self.balance = v; }
        if let Some(v) = get_idx("category") { self.category = v; }
        if let Some(v) = get_idx("type") { self.col_type = v; }
        if let Some(v) = get_idx("currency") { self.currency = v; }
        if let Some(v) = get_idx("status") { self.status = v; }
    }

    fn to_json(&self) -> JsonValue {
        let mut o = JsonObj::new();
        if let Some(i) = self.date { o = o.field("date", i); }
        if let Some(i) = self.posted_date { o = o.field("postedDate", i); }
        if let Some(i) = self.description { o = o.field("description", i); }
        if let Some(i) = self.description2 { o = o.field("description2", i); }
        if let Some(i) = self.amount { o = o.field("amount", i); }
        if let Some(i) = self.debit { o = o.field("debit", i); }
        if let Some(i) = self.credit { o = o.field("credit", i); }
        if let Some(i) = self.balance { o = o.field("balance", i); }
        if let Some(i) = self.category { o = o.field("category", i); }
        if let Some(i) = self.col_type { o = o.field("type", i); }
        if let Some(i) = self.currency { o = o.field("currency", i); }
        if let Some(i) = self.status { o = o.field("status", i); }
        o.build()
    }
}

fn find_header_row(rows: &[Vec<String>]) -> Option<usize> {
    let mut best_idx: Option<usize> = None;
    let mut best_score: usize = 0;
    for (index, row) in rows.iter().take(25).enumerate() {
        let mut score = 0usize;
        let mut has_date = false;
        let mut has_amt = false;
        for cell in row {
            if let Some(role) = role_for(cell) {
                score += 1;
                match role {
                    Role::Date | Role::PostedDate => has_date = true,
                    Role::Amount | Role::Debit | Role::Credit => has_amt = true,
                    _ => {}
                }
            }
        }
        if has_date && has_amt && score > best_score {
            best_idx = Some(index);
            best_score = score;
        }
    }
    best_idx
}

fn map_from_header(header: &[String]) -> ColMap {
    let mut map = ColMap::default();
    for (i, h) in header.iter().enumerate() {
        let Some(role) = role_for(h) else { continue };
        match role {
            Role::Ignore => continue,
            Role::Date => { if map.date.is_none() { map.date = Some(i); } }
            Role::PostedDate => { if map.posted_date.is_none() { map.posted_date = Some(i); } }
            Role::Description => {
                if map.description.is_none() {
                    map.description = Some(i);
                } else if map.description2.is_none() {
                    map.description2 = Some(i);
                }
            }
            Role::Description2 => { if map.description2.is_none() { map.description2 = Some(i); } }
            Role::Amount => { if map.amount.is_none() { map.amount = Some(i); } }
            Role::Debit => { if map.debit.is_none() { map.debit = Some(i); } }
            Role::Credit => { if map.credit.is_none() { map.credit = Some(i); } }
            Role::Balance => { if map.balance.is_none() { map.balance = Some(i); } }
            Role::Category => { if map.category.is_none() { map.category = Some(i); } }
            Role::Type => { if map.col_type.is_none() { map.col_type = Some(i); } }
            Role::Currency => { if map.currency.is_none() { map.currency = Some(i); } }
            Role::Status => { if map.status.is_none() { map.status = Some(i); } }
        }
    }
    if map.date.is_none() && map.posted_date.is_some() {
        map.date = map.posted_date;
    }
    if map.description.is_none() {
        if map.description2.is_some() {
            map.description = map.description2.take();
        } else if map.col_type.is_some() {
            map.description = map.col_type.take();
        }
    }
    map
}

fn infer_columns(rows: &[Vec<String>]) -> ColMap {
    let sample = &rows[..rows.len().min(80)];
    if sample.is_empty() {
        return ColMap::default();
    }
    let width = sample.iter().map(|r| r.len()).max().unwrap_or(0);
    struct Stat {
        i: usize,
        filled: f64,
        date: f64,
        num: f64,
        len: f64,
    }
    let sample_len = sample.len() as f64;
    let mut stats = Vec::with_capacity(width);
    for i in 0..width {
        let mut count = 0usize;
        let mut date_hits = 0usize;
        let mut num_hits = 0usize;
        let mut char_sum = 0usize;
        for r in sample {
            if let Some(v) = r.get(i) {
                if !v.is_empty() {
                    count += 1;
                    if parse_date(v, "MDY").is_some() {
                        date_hits += 1;
                    }
                    if parse_money(v).is_some() {
                        num_hits += 1;
                    }
                    char_sum += v.chars().count();
                }
            }
        }
        let denom = count as f64;
        stats.push(Stat {
            i,
            filled: denom / sample_len,
            date: if count > 0 { date_hits as f64 / denom } else { 0.0 },
            num: if count > 0 { num_hits as f64 / denom } else { 0.0 },
            len: if count > 0 { char_sum as f64 / denom } else { 0.0 },
        });
    }

    let date_col = stats.iter().find(|s| s.date > 0.8).map(|s| s.i);
    let nums: Vec<usize> = stats
        .iter()
        .filter(|s| Some(s.i) != date_col && s.num > 0.9 && s.filled > 0.05)
        .map(|s| s.i)
        .collect();
    let mut texts: Vec<(usize, f64)> = stats
        .iter()
        .filter(|s| Some(s.i) != date_col && !nums.contains(&s.i) && s.filled > 0.5)
        .map(|s| (s.i, s.len))
        .collect();
    texts.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    let mut map = ColMap::default();
    map.date = date_col;
    if let Some(&(i, _)) = texts.first() {
        map.description = Some(i);
    }
    if let Some(&(i, _)) = texts.get(1) {
        map.description2 = Some(i);
    }
    if nums.len() >= 2 {
        let (a, b) = (nums[0], nums[1]);
        let both = sample
            .iter()
            .filter(|r| {
                r.get(a).is_some_and(|v| !v.is_empty()) && r.get(b).is_some_and(|v| !v.is_empty())
            })
            .count();
        if (both as f64 / sample_len) < 0.1 {
            map.debit = Some(a);
            map.credit = Some(b);
        } else {
            map.amount = Some(a);
        }
    } else if let Some(&a) = nums.first() {
        map.amount = Some(a);
    }
    map
}

// ------------------------------------------------------ Bank detection ----

pub fn detect_bank(header: &[String], filename: &str, ofx_org: &str, width: usize) -> &'static str {
    let org = ofx_org.to_uppercase();
    const FROM_ORG: &[(&str, &str)] = &[
        ("ROYAL BANK", "RBC"),
        ("RBC", "RBC"),
        ("TD ", "TD"),
        ("TORONTO-DOMINION", "TD"),
        ("SCOTIA", "Scotiabank"),
        ("CIBC", "CIBC"),
        ("BMO", "BMO"),
        ("BANK OF MONTREAL", "BMO"),
        ("TANGERINE", "Tangerine"),
        ("SIMPLII", "Simplii"),
        ("AMEX", "Amex"),
        ("AMERICAN EXPRESS", "Amex"),
        ("CAPITAL ONE", "Capital One"),
        ("DESJARDINS", "Desjardins"),
        ("NATIONAL BANK", "National Bank"),
        ("PC FINANCIAL", "PC Financial"),
        ("ROGERS", "Rogers Bank"),
        ("EQ BANK", "EQ Bank"),
        ("WEALTHSIMPLE", "Wealthsimple"),
        ("MBNA", "MBNA"),
        ("TRIANGLE", "Triangle"),
    ];
    for &(k, v) in FROM_ORG {
        if org.contains(k) {
            return v;
        }
    }

    let h: Vec<String> = header.iter().map(|x| x.trim().to_lowercase()).collect();
    let has = |x: &str| h.iter().any(|s| s == x);

    if has("description 1") && (has("cad$") || has("usd$")) {
        return "RBC";
    }
    if has("net_cash_amount") || has("activity_sub_type") {
        return "Wealthsimple";
    }
    if has("first bank card") {
        return "BMO bank";
    }
    if has("funds out") && has("funds in") {
        return "Simplii";
    }
    if has("date processed") || has("cardmember") || has("card member") {
        return "Amex";
    }
    if has("card no.") && has("debit") && has("credit") {
        return "Capital One";
    }
    if has("item #") && has("transaction amount") {
        return "BMO Mastercard";
    }
    if has("transaction") && has("name") && has("memo") {
        return "Tangerine";
    }
    if has("sub-description") || has("type of transaction") {
        return "Scotiabank";
    }

    let f = filename.to_lowercase();
    const FROM_NAME: &[(&str, &str)] = &[
        ("neo", "Neo Mastercard"),
        ("rogers", "Rogers Mastercard"),
        ("tangerine", "Tangerine"),
        ("amex", "Amex"),
        ("accountactivity", "TD"),
        ("cibc", "CIBC"),
        ("rbc", "RBC"),
        ("csv38", "RBC"),
        ("scotia", "Scotiabank"),
        ("bmo", "BMO"),
        ("simplii", "Simplii"),
        ("capitalone", "Capital One"),
        ("wealthsimple", "Wealthsimple"),
        ("eq", "EQ Bank"),
    ];
    for &(k, v) in FROM_NAME {
        if f.contains(k) {
            return v;
        }
    }

    if header.is_empty() && width == 5 {
        return "TD";
    }
    if header.is_empty() && width == 4 {
        return "CIBC";
    }
    ""
}

// ---------------------------------------------------------------- OFX ----

fn ofx_field(block: &str, tag_upper: &str) -> String {
    let needle = format!("<{}>", tag_upper);
    let Some(pos) = find_ascii_ci(block, &needle) else {
        return String::new();
    };
    let rest = &block[pos + needle.len()..];
    let end = rest
        .find(|c| c == '<' || c == '\r' || c == '\n')
        .unwrap_or(rest.len());
    rest[..end].trim().replace("&amp;", "&")
}

pub fn is_ofx(text: &str) -> bool {
    let mut end = text.len().min(4000);
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    let head = &text[..end];
    contains_ascii_ci(head, "<OFX>")
        || contains_ascii_ci(head, "OFXHEADER")
        || contains_ascii_ci(head, "<STMTTRN>")
}

struct RawRow {
    declined: bool,
    date: Option<String>,
    signed: Option<f64>,
    description: String,
    extra: String,
    fit_id: String,
    bank_category: String,
}

fn parse_ofx(text: &str) -> (Vec<RawRow>, String, bool) {
    let org = ofx_field(text, "ORG");
    let is_card = contains_ascii_ci(text, "<CCACCTFROM>") || contains_ascii_ci(text, "<CCSTMTRS>");
    let mut rows = Vec::new();
    let mut pos = 0;

    while let Some(rel) = find_ascii_ci(&text[pos..], "<STMTTRN>") {
        let start = pos + rel;
        let search_from = start + "<STMTTRN>".len();
        let tail = &text[search_from..];
        let e1 = find_ascii_ci(tail, "</STMTTRN>");
        let e2 = find_ascii_ci(tail, "<STMTTRN>");
        let e3 = find_ascii_ci(tail, "</BANKTRANLIST>");
        let end_rel = [e1, e2, e3].into_iter().flatten().min();
        let Some(er) = end_rel else { break };
        let block = &text[start..search_from + er];
        let amount = parse_money(&ofx_field(block, "TRNAMT"));
        let name = ofx_field(block, "NAME");
        let memo = ofx_field(block, "MEMO");
        let dt_raw = {
            let p = ofx_field(block, "DTPOSTED");
            if p.is_empty() { ofx_field(block, "DTUSER") } else { p }
        };
        let description = if !name.is_empty() { name.clone() } else { memo.clone() };
        let extra = if !name.is_empty() && !memo.is_empty() && memo != name {
            memo
        } else {
            String::new()
        };
        rows.push(RawRow {
            declined: false,
            date: parse_date(&dt_raw, "MDY"),
            signed: amount,
            description,
            extra,
            fit_id: ofx_field(block, "FITID"),
            bank_category: String::new(),
        });
        pos = search_from + er;
    }

    (rows, org, is_card)
}

// -------------------------------------------------- Description rules ----

/// Matches `CARD_ISSUERS` at byte offset `i`, returning `Some(end)`.
fn match_card_issuer_at(s: &str, i: usize) -> Option<usize> {
    let rest = &s[i..];
    // NEO(?: FINANCIAL)?
    if rest.starts_with("NEO FINANCIAL") {
        return Some(i + "NEO FINANCIAL".len());
    }
    if rest.starts_with("NEO") {
        return Some(i + 3);
    }
    // ROGERS\s?(?:BK|BANK)(?:\s?MC)?
    if rest.starts_with("ROGERS") {
        let mut j = 6;
        if rest.as_bytes().get(j).is_some_and(|b| b.is_ascii_whitespace()) {
            j += 1;
        }
        let after = if rest[j..].starts_with("BANK") {
            Some(j + 4)
        } else if rest[j..].starts_with("BK") {
            Some(j + 2)
        } else {
            None
        };
        if let Some(mut k) = after {
            let k2 = if rest.as_bytes().get(k).is_some_and(|b| b.is_ascii_whitespace()) {
                k + 1
            } else {
                k
            };
            if rest[k2..].starts_with("MC") {
                k = k2 + 2;
            }
            return Some(i + k);
        }
    }
    // CAPITAL\s?ONE(?:\s?(?:MC|MASTERCARD))?
    if rest.starts_with("CAPITAL") {
        let mut j = 7;
        if rest.as_bytes().get(j).is_some_and(|b| b.is_ascii_whitespace()) {
            j += 1;
        }
        if rest[j..].starts_with("ONE") {
            let mut k = j + 3;
            let k2 = if rest.as_bytes().get(k).is_some_and(|b| b.is_ascii_whitespace()) {
                k + 1
            } else {
                k
            };
            if rest[k2..].starts_with("MASTERCARD") {
                k = k2 + 10;
            } else if rest[k2..].starts_with("MC") {
                k = k2 + 2;
            }
            return Some(i + k);
        }
    }
    // SCOTIA(?:BANK)?\s?(?:VISA|MC|CARD|AMEX)
    if rest.starts_with("SCOTIA") {
        let mut j = 6;
        if rest[j..].starts_with("BANK") {
            j += 4;
        }
        if rest.as_bytes().get(j).is_some_and(|b| b.is_ascii_whitespace()) {
            j += 1;
        }
        for tok in ["VISA", "MC", "CARD", "AMEX"] {
            if rest[j..].starts_with(tok) {
                return Some(i + j + tok.len());
            }
        }
    }
    // AMEX | AMERICAN EXPRESS | MBNA | TRIANGLE
    for tok in ["AMERICAN EXPRESS", "AMEX", "MBNA", "TRIANGLE"] {
        if rest.starts_with(tok) {
            return Some(i + tok.len());
        }
    }
    // PC\s?(?:FINANCIAL\s?)?MC
    if rest.starts_with("PC") {
        let mut j = 2;
        if rest.as_bytes().get(j).is_some_and(|b| b.is_ascii_whitespace()) {
            j += 1;
        }
        if rest[j..].starts_with("FINANCIAL") {
            j += 9;
            if rest.as_bytes().get(j).is_some_and(|b| b.is_ascii_whitespace()) {
                j += 1;
            }
        }
        if rest[j..].starts_with("MC") {
            return Some(i + j + 2);
        }
    }
    // BMO\s?(?:MC|MASTERCARD)
    if rest.starts_with("BMO") {
        let mut j = 3;
        if rest.as_bytes().get(j).is_some_and(|b| b.is_ascii_whitespace()) {
            j += 1;
        }
        if rest[j..].starts_with("MASTERCARD") {
            return Some(i + j + 10);
        }
        if rest[j..].starts_with("MC") {
            return Some(i + j + 2);
        }
    }
    // CIBC\s?(?:VISA|MC)
    if rest.starts_with("CIBC") {
        let mut j = 4;
        if rest.as_bytes().get(j).is_some_and(|b| b.is_ascii_whitespace()) {
            j += 1;
        }
        if rest[j..].starts_with("VISA") {
            return Some(i + j + 4);
        }
        if rest[j..].starts_with("MC") {
            return Some(i + j + 2);
        }
    }
    // TD\s?VISA
    if rest.starts_with("TD") {
        let mut j = 2;
        if rest.as_bytes().get(j).is_some_and(|b| b.is_ascii_whitespace()) {
            j += 1;
        }
        if rest[j..].starts_with("VISA") {
            return Some(i + j + 4);
        }
    }
    // RBC\s?(?:VISA|MC)
    if rest.starts_with("RBC") {
        let mut j = 3;
        if rest.as_bytes().get(j).is_some_and(|b| b.is_ascii_whitespace()) {
            j += 1;
        }
        if rest[j..].starts_with("VISA") {
            return Some(i + j + 4);
        }
        if rest[j..].starts_with("MC") {
            return Some(i + j + 2);
        }
    }
    // TANGERINE\s?(?:MC|CC)
    if rest.starts_with("TANGERINE") {
        let mut j = 9;
        if rest.as_bytes().get(j).is_some_and(|b| b.is_ascii_whitespace()) {
            j += 1;
        }
        if rest[j..].starts_with("MC") || rest[j..].starts_with("CC") {
            return Some(i + j + 2);
        }
    }
    // HOME TRUST | BRIM | KOHO
    for tok in ["HOME TRUST", "BRIM", "KOHO"] {
        if rest.starts_with(tok) {
            return Some(i + tok.len());
        }
    }
    None
}

fn contains_card_issuer(s: &str) -> bool {
    for (idx, _) in s.char_indices() {
        if match_card_issuer_at(s, idx).is_some() {
            return true;
        }
    }
    false
}

fn is_exact_card_issuer(s: &str) -> bool {
    match_card_issuer_at(s, 0) == Some(s.len())
}

fn consume_dash_or_en_dash(s: &str, i: usize) -> usize {
    if s[i..].starts_with('-') {
        i + 1
    } else if s[i..].starts_with('\u{2013}') {
        i + '\u{2013}'.len_utf8()
    } else {
        i
    }
}

fn matches_payment_pattern(s: &str) -> bool {
    let has_pay = s.contains("PAY");
    let has_pmt = s.contains("PMT") || s.contains("PYMT");
    let has_paie = s.contains("PAIEMENT");

    if has_pay || has_paie {
        // Pattern 1:
        // PAYMENT\s*[-–]?\s*(?:RECEIVED\s*[-–]?\s*)?THANK\s*YOU | PAIEMENT\s*[-–]?\s*MERCI |
        // PAYMENT\s+RECEIVED | AUTO-?\s?PAY | PAYMENT FROM | ^PAYMENT$ | ^PAIEMENT$ | ONLINE (?:BANKING )?PAYMENT
        if s == "PAYMENT"
            || s == "PAIEMENT"
            || s.contains("PAYMENT RECEIVED")
            || s.contains("PAYMENT FROM")
            || s.contains("ONLINE PAYMENT")
            || s.contains("ONLINE BANKING PAYMENT")
        {
            return true;
        }
        // AUTO-?\s?PAY
        if has_pay && s.contains("AUTO") {
            let mut off = 0;
            while let Some(rel) = s[off..].find("AUTO") {
                let mut j = off + rel + 4;
                if s.as_bytes().get(j) == Some(&b'-') {
                    j += 1;
                }
                if s.as_bytes().get(j).is_some_and(|b| b.is_ascii_whitespace()) {
                    j += 1;
                }
                if s[j..].starts_with("PAY") {
                    return true;
                }
                off += rel + 1;
            }
        }
        // PAYMENT\s*[-–]?\s*(?:RECEIVED\s*[-–]?\s*)?THANK\s*YOU
        if has_pay && s.contains("THANK") {
            let mut off = 0;
            while let Some(rel) = s[off..].find("PAYMENT") {
                let mut j = skip_ws(s, off + rel + 7);
                j = consume_dash_or_en_dash(s, j);
                j = skip_ws(s, j);
                if s[j..].starts_with("RECEIVED") {
                    j = skip_ws(s, j + 8);
                    j = consume_dash_or_en_dash(s, j);
                    j = skip_ws(s, j);
                }
                if s[j..].starts_with("THANK") {
                    let k = skip_ws(s, j + 5);
                    if s[k..].starts_with("YOU") {
                        return true;
                    }
                }
                off += rel + 1;
            }
        }
        // PAIEMENT\s*[-–]?\s*MERCI
        if has_paie && s.contains("MERCI") {
            let mut off = 0;
            while let Some(rel) = s[off..].find("PAIEMENT") {
                let mut j = skip_ws(s, off + rel + 8);
                j = consume_dash_or_en_dash(s, j);
                j = skip_ws(s, j);
                if s[j..].starts_with("MERCI") {
                    return true;
                }
                off += rel + 1;
            }
        }
    }

    if has_pay || has_pmt {
        // Pattern 2:
        // (?:VISA|MASTERCARD|MC|AMEX|AMERICAN EXPRESS|CREDIT CARD|CC|CARD)\s*(?:PREAUTH(?:ORIZED)?\s*)?(?:PYMT|PMT|PAYMENT|PAY)\b
        const CARD_WORDS: &[&str] = &[
            "VISA",
            "MASTERCARD",
            "MC",
            "AMEX",
            "AMERICAN EXPRESS",
            "CREDIT CARD",
            "CC",
            "CARD",
        ];
        const PAY_WORDS: &[&str] = &["PAYMENT", "PYMT", "PMT", "PAY"];
        for &cw in CARD_WORDS {
            let mut off = 0;
            while let Some(rel) = s[off..].find(cw) {
                let mut j = skip_ws(s, off + rel + cw.len());
                if s[j..].starts_with("PREAUTH") {
                    j += 7;
                    if s[j..].starts_with("ORIZED") {
                        j += 6;
                    }
                    j = skip_ws(s, j);
                }
                for &pw in PAY_WORDS {
                    if starts_with_word(&s[j..], pw) {
                        return true;
                    }
                }
                off += rel + 1;
            }
        }

        // Pattern 3: (?:PYMT|PMT|PAYMENT|BILL PAYMENT)\s*(?:TO|-)?\s*.*<CARD_ISSUERS>
        for kw in ["BILL PAYMENT", "PAYMENT", "PYMT", "PMT"] {
            if let Some(pos) = s.find(kw) {
                if contains_card_issuer(&s[pos + kw.len()..]) {
                    return true;
                }
            }
        }
    }

    // Pattern 4: ^<CARD_ISSUERS>$
    if s.len() <= 24 && is_exact_card_issuer(s) {
        return true;
    }

    // Pattern 5: ^TRSF FROM/DE ACCT
    if s.starts_with("TRSF FROM/DE ACCT") {
        return true;
    }

    // Pattern 6: ^TF\s+\d{12,}
    if let Some(rest) = s.strip_prefix("TF ") {
        if rest.bytes().take_while(|b| b.is_ascii_digit()).count() >= 12 {
            return true;
        }
    }

    // Pattern 7: CARD/LOC PAY|CREDIT CARD/LOC|^MB-CREDIT CARD
    if (s.contains("/LOC") && (s.contains("CARD/LOC PAY") || s.contains("CREDIT CARD/LOC")))
        || s.starts_with("MB-CREDIT CARD")
    {
        return true;
    }

    false
}

fn matches_transfer_pattern(s: &str) -> bool {
    // Pattern 1:
    // ^(?:TFR|TRF|WWW TRF|TRANSFER|INTERNET TRANSFER|ONLINE TRANSFER|MOBILE TRANSFER|MB-TRANSFER|PTS TO|PTS FRM|SWEEP)\b
    match s.as_bytes().first() {
        Some(b'T') => {
            if starts_with_word(s, "TFR")
                || starts_with_word(s, "TRF")
                || starts_with_word(s, "TRANSFER")
            {
                return true;
            }
            // Pattern 3: ^TF\s+\d{4}#
            if let Some(rest) = s.strip_prefix("TF ") {
                let b = rest.as_bytes();
                if b.len() >= 5
                    && b[0].is_ascii_digit()
                    && b[1].is_ascii_digit()
                    && b[2].is_ascii_digit()
                    && b[3].is_ascii_digit()
                    && b[4] == b'#'
                {
                    return true;
                }
            }
        }
        Some(b'W') => {
            if starts_with_word(s, "WWW TRF") {
                return true;
            }
        }
        Some(b'I') => {
            if starts_with_word(s, "INTERNET TRANSFER") {
                return true;
            }
        }
        Some(b'O') => {
            if starts_with_word(s, "ONLINE TRANSFER") {
                return true;
            }
        }
        Some(b'M') => {
            if starts_with_word(s, "MOBILE TRANSFER") || starts_with_word(s, "MB-TRANSFER") {
                return true;
            }
        }
        Some(b'P') => {
            if starts_with_word(s, "PTS TO") || starts_with_word(s, "PTS FRM") {
                return true;
            }
        }
        Some(b'S') => {
            if starts_with_word(s, "SWEEP") {
                return true;
            }
        }
        _ => {}
    }

    // Pattern 2:
    // TRANSFER (?:TO|FROM) (?:SAVINGS|CHEQUING|CHECKING|ACCOUNT|\d) | VIREMENT (?:ENTRE|À|DE) (?:COMPTES?|ÉPARGNE)
    if s.contains("TRANSFER ") {
        for mid in ["TRANSFER TO ", "TRANSFER FROM "] {
            let mut off = 0;
            while let Some(rel) = s[off..].find(mid) {
                let after = &s[off + rel + mid.len()..];
                if after.starts_with("SAVINGS")
                    || after.starts_with("CHEQUING")
                    || after.starts_with("CHECKING")
                    || after.starts_with("ACCOUNT")
                    || after.as_bytes().first().is_some_and(|b| b.is_ascii_digit())
                {
                    return true;
                }
                off += rel + 1;
            }
        }
    }
    if s.contains("VIREMENT ") {
        for mid in ["VIREMENT ENTRE ", "VIREMENT \u{00C0} ", "VIREMENT DE "] {
            let mut off = 0;
            while let Some(rel) = s[off..].find(mid) {
                let after = &s[off + rel + mid.len()..];
                if after.starts_with("COMPTE") || after.starts_with("\u{00C9}PARGNE") {
                    return true;
                }
                off += rel + 1;
            }
        }
    }

    // Pattern 4: \b(?:TFSA|RRSP|FHSA|RESP)\s*(?:CONT|CONTRIBUTION|DEP)|WS INVESTMENTS|INV/PLA|QUESTRADE|WEALTHSIMPLE INV
    if s.contains("INV")
        && (s.contains("WS INVESTMENTS")
            || s.contains("INV/PLA")
            || s.contains("WEALTHSIMPLE INV"))
    {
        return true;
    }
    if s.contains("QUESTRADE") {
        return true;
    }
    if s.as_bytes().contains(&b'S') && (s.contains("CONT") || s.contains("DEP")) {
        for acct in ["TFSA", "RRSP", "FHSA", "RESP"] {
            let mut off = 0;
            while let Some(rel) = s[off..].find(acct) {
                let pos = off + rel;
                if is_word_boundary(s.as_bytes(), pos) {
                    let after = &s[skip_ws(s, pos + acct.len())..];
                    if after.starts_with("CONT") || after.starts_with("DEP") {
                        return true;
                    }
                }
                off = pos + 1;
            }
        }
    }

    false
}

fn strip_bank_codes_upper(raw: &str) -> String {
    let trimmed = raw.trim();
    let upper = if trimmed.is_ascii() {
        trimmed.to_ascii_uppercase()
    } else {
        trimmed.to_uppercase()
    };
    strip_bmo_code(&upper).trim().to_owned()
}

pub fn classify_description(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let upper = if trimmed.is_ascii() {
        trimmed.to_ascii_uppercase()
    } else {
        trimmed.to_uppercase()
    };
    let stripped = strip_bmo_code(&upper).trim();
    let s = if stripped.as_bytes().windows(2).any(|w| w == b"  ")
        || stripped.bytes().any(|b| b == b'\t' || b == b'\n' || b == b'\r' || b >= 0x80)
    {
        std::borrow::Cow::Owned(collapse_ws_trim(stripped))
    } else {
        std::borrow::Cow::Borrowed(stripped)
    };
    if matches_payment_pattern(&s) {
        return Some("card-payment");
    }
    if matches_transfer_pattern(&s) {
        return Some("transfer");
    }
    None
}

fn contains_etransfer_re(s: &str) -> bool {
    if s.contains("VIREMENT INTERAC") {
        return true;
    }
    let bytes = s.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b'E' && match_etransfer_token_at(s, i).is_some() {
            return true;
        }
    }
    false
}

pub fn is_self_transfer(raw: &str, owner_name: &str) -> bool {
    let s = strip_bank_codes_upper(raw);
    if !contains_etransfer_re(&s) {
        return false;
    }
    let upper_owner = owner_name.to_uppercase();
    let mut has_token = false;
    for tok in upper_owner.split(|c: char| !c.is_ascii_uppercase()) {
        if tok.len() >= 3 {
            has_token = true;
            if contains_word(&s, tok) {
                return true;
            }
        }
    }
    let _ = has_token;
    false
}

pub fn looks_like_movement(raw: &str) -> bool {
    let s = strip_bank_codes_upper(raw);
    if s.contains("TRANSFER")
        || s.contains("INTERAC")
        || s.contains("WS INVESTMENTS")
        || s.contains("INV/PLA")
        || s.contains("WEALTHSIMPLE")
        || s.contains("MOBILE CHEQUE")
        || s.starts_with("DEPOSIT")
        || contains_word(&s, "TF")
        || contains_word(&s, "EFT")
        || contains_word(&s, "SEND")
    {
        return true;
    }
    // DEPOSIT\b
    {
        let mut off = 0;
        while let Some(rel) = s[off..].find("DEPOSIT") {
            let end = off + rel + 7;
            if is_word_boundary(s.as_bytes(), end) {
                return true;
            }
            off += rel + 1;
        }
    }
    // E-?\s?TRA?NS?FE?R|ETRNSFR
    let bytes = s.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b'E' && match_etransfer_token_at(&s, i).is_some() && !s[i..].starts_with("E-TFR") {
            return true;
        }
    }
    false
}

fn is_debit_type(t: &str) -> bool {
    matches!(t, "DEBIT" | "DR" | "D" | "WITHDRAWAL" | "PURCHASE" | "EXPENSE")
}

fn is_credit_type(t: &str) -> bool {
    matches!(t, "CREDIT" | "CR" | "C" | "DEPOSIT" | "INCOME" | "REFUND")
}

fn is_declined_status(status: &str) -> bool {
    if status.is_empty() {
        return false;
    }
    let s = status.to_lowercase();
    s.contains("declin")
        || s.contains("fail")
        || s.contains("cancel")
        || s.contains("revers")
        || s.contains("void")
        || s.contains("reject")
}

// --------------------------------------------------------- Main parse ----

pub fn parse_statement(text: &str, filename: &str, options: &JsonValue) -> JsonValue {
    let mut warnings: Vec<JsonValue> = Vec::new();
    let format: &str;
    let raw: Vec<RawRow>;
    let mut header: Vec<String> = Vec::new();
    let mut map = ColMap::default();
    let signature: String;
    let mut expense_sign: Option<i32> = None;
    let mut width: usize = 0;
    let mut org = String::new();
    let mut is_card = false;
    let mut date_order: Option<&'static str> = None;

    let opt_date_order = options
        .get_str("dateOrder")
        .filter(|s| !s.is_empty());
    let opt_flip = options.get_bool("flip");

    if is_ofx(text) {
        let (ofx_rows, ofx_org, ofx_card) = parse_ofx(text);
        raw = ofx_rows;
        format = "OFX";
        org = ofx_org;
        is_card = ofx_card;
        expense_sign = Some(-1);
        signature = format!("ofx:{}", if org.is_empty() { "bank" } else { org.as_str() });
    } else {
        format = "CSV";
        let csv_rows = parse_csv(text);
        if csv_rows.is_empty() {
            return JsonObj::with_capacity(1)
                .field("error", "This file is empty.")
                .build();
        }
        let body: Vec<Vec<String>>;
        if let Some(header_idx) = find_header_row(&csv_rows) {
            header = csv_rows[header_idx].clone();
            map = map_from_header(&header);
            body = csv_rows[header_idx + 1..].to_vec();
        } else {
            body = csv_rows.into_iter().filter(|r| r.len() >= 3).collect();
            map = infer_columns(&body);
        }
        if let Some(cols_obj) = options.get("columns") {
            map.apply_overrides(cols_obj);
        }
        width = body.iter().take(20).map(|r| r.len()).max().unwrap_or(0);
        signature = if !header.is_empty() {
            let joined: Vec<String> = header.iter().map(|h| h.trim().to_lowercase()).collect();
            format!("csv:{}", joined.join("|"))
        } else {
            format!("csv:headerless:{}", width)
        };
        if map.date.is_none() || (map.amount.is_none() && map.debit.is_none() && map.credit.is_none()) {
            let hdr_json: Vec<JsonValue> = header.into_iter().map(JsonValue::Str).collect();
            let sample_json: Vec<JsonValue> = body
                .into_iter()
                .take(5)
                .map(|r| JsonValue::Array(r.into_iter().map(JsonValue::Str).collect()))
                .collect();
            return JsonObj::with_capacity(4)
                .field("error", "Couldn't find the date and amount columns in this file.")
                .field("header", JsonValue::Array(hdr_json))
                .field("sampleRows", JsonValue::Array(sample_json))
                .field("signature", signature)
                .build();
        }

        let date_col = map.date.unwrap();
        let (detected_order, detected_ambig) =
            detect_date_order(body.iter().map(|r| r.get(date_col).map(|s| s.as_str()).unwrap_or("")));
        let order: &'static str = match opt_date_order {
            Some("DMY") => "DMY",
            Some(_) => "MDY",
            None => detected_order,
        };
        let ambiguous_dates = opt_date_order.is_none() && detected_ambig;

        let mut parsed_raw = Vec::with_capacity(body.len());
        let mut typed_count = 0usize;
        for r in &body {
            if let Some(ti) = map.col_type {
                let tv = r.get(ti).map(|s| s.trim().to_uppercase()).unwrap_or_default();
                if is_debit_type(&tv) || is_credit_type(&tv) {
                    typed_count += 1;
                }
            }
            if let Some(si) = map.status {
                if let Some(st) = r.get(si) {
                    if is_declined_status(st) {
                        parsed_raw.push(RawRow {
                            declined: true,
                            date: None,
                            signed: None,
                            description: String::new(),
                            extra: String::new(),
                            fit_id: String::new(),
                            bank_category: String::new(),
                        });
                        continue;
                    }
                }
            }
            let mut signed = map
                .amount
                .and_then(|ai| r.get(ai))
                .and_then(|s| parse_money(s));
            if signed.is_none() && (map.debit.is_some() || map.credit.is_some()) {
                let debit = map.debit.and_then(|di| r.get(di)).and_then(|s| parse_money(s));
                let credit = map.credit.and_then(|ci| r.get(ci)).and_then(|s| parse_money(s));
                if let Some(d) = debit.filter(|&d| d != 0.0) {
                    signed = Some(-d.abs());
                } else if let Some(c) = credit.filter(|&c| c != 0.0) {
                    signed = Some(c.abs());
                }
            }
            if let (Some(sv), Some(ti), Some(_)) = (signed, map.col_type, map.amount) {
                let t = r.get(ti).map(|s| s.to_uppercase()).unwrap_or_default();
                if is_debit_type(&t) {
                    signed = Some(-sv.abs());
                } else if is_credit_type(&t) {
                    signed = Some(sv.abs());
                }
            }
            let desc = map
                .description
                .and_then(|di| r.get(di))
                .cloned()
                .unwrap_or_default();
            let extra = map
                .description2
                .and_then(|di| r.get(di))
                .cloned()
                .unwrap_or_default();
            let bank_category = map
                .category
                .and_then(|ci| r.get(ci))
                .cloned()
                .unwrap_or_default();
            let date = r.get(date_col).and_then(|v| parse_date(v, order));
            parsed_raw.push(RawRow {
                declined: false,
                date,
                signed,
                description: desc,
                extra,
                fit_id: String::new(),
                bank_category,
            });
        }
        if map.amount.is_none() {
            expense_sign = Some(-1);
        }
        if map.col_type.is_some() && (typed_count as f64) >= (body.len() as f64) * 0.5 {
            expense_sign = Some(-1);
        }
        if ambiguous_dates {
            warnings.push(JsonValue::Str("dates-ambiguous".to_owned()));
        }
        date_order = Some(order);
        raw = parsed_raw;
    }

    let raw_total = raw.len();
    let mut declined = 0usize;
    let mut valid_rows: Vec<RawRow> = Vec::with_capacity(raw_total);
    for r in raw {
        if r.declined {
            declined += 1;
            continue;
        }
        if r.date.is_some()
            && r.signed.is_some_and(|s| s != 0.0)
            && (!r.description.is_empty() || !r.extra.is_empty())
        {
            valid_rows.push(r);
        }
    }
    let dropped = raw_total - valid_rows.len() - declined;

    let bank = detect_bank(&header, filename, &org, width);
    let known_sign = match bank {
        "BMO Mastercard" | "Amex" => Some(1),
        "Neo Mastercard" | "Wealthsimple" | "RBC" | "Tangerine" => Some(-1),
        _ => None,
    };
    let inferred = match expense_sign.or(known_sign) {
        Some(s) => s,
        None => {
            let mut neg = 0usize;
            let mut pos = 0usize;
            let mut cls_cache: HashMap<(&str, &str), bool> = HashMap::new();
            for r in &valid_rows {
                let is_special = *cls_cache
                    .entry((r.description.as_str(), r.extra.as_str()))
                    .or_insert_with(|| {
                        if r.extra.is_empty() {
                            classify_description(&r.description).is_some()
                        } else {
                            let combined = format!("{} {}", r.description, r.extra);
                            classify_description(&combined).is_some()
                        }
                    });
                if !is_special {
                    if r.signed.unwrap_or(0.0) < 0.0 {
                        neg += 1;
                    } else {
                        pos += 1;
                    }
                }
            }
            if pos > neg { 1 } else { -1 }
        }
    };
    let out_sign = if opt_flip { -inferred } else { inferred };

    let mut occurrences: HashMap<(String, i64, bool, String), usize> =
        HashMap::with_capacity(valid_rows.len());
    let mut clean_cache: HashMap<String, (String, String)> = HashMap::new();
    let mut normalised: Vec<JsonValue> = Vec::with_capacity(valid_rows.len());
    let mut min_day: Option<String> = None;
    let mut max_day: Option<String> = None;

    for (index, r) in valid_rows.into_iter().enumerate() {
        let date = r.date.unwrap();
        if min_day.as_ref().is_none_or(|m| date < *m) {
            min_day = Some(date.clone());
        }
        if max_day.as_ref().is_none_or(|m| date > *m) {
            max_day = Some(date.clone());
        }
        let description = match (r.description.is_empty(), r.extra.is_empty()) {
            (false, false) => format!("{} {}", r.description, r.extra).trim().to_owned(),
            (false, true) => r.description.trim().to_owned(),
            (true, false) => r.extra.trim().to_owned(),
            (true, true) => String::new(),
        };
        let main_text = if !r.description.is_empty() {
            r.description.as_str()
        } else {
            r.extra.as_str()
        };
        let sv = r.signed.unwrap();
        let sv_sign = if sv > 0.0 { 1 } else { -1 };
        let is_out = sv_sign == out_sign;
        let direction = if is_out { "out" } else { "in" };
        let amount = round_money(sv.abs());

        let (mut merchant, mut key) = if let Some(hit) = clean_cache.get(main_text) {
            hit.clone()
        } else {
            let m = clean_merchant(main_text);
            let k = merchant_key_from_cleaned(&m);
            clean_cache.insert(main_text.to_owned(), (m.clone(), k.clone()));
            (m, k)
        };
        if key.is_empty() || merchant.is_empty() {
            let (dm, dk) = if let Some(hit) = clean_cache.get(description.as_str()) {
                hit.clone()
            } else {
                let m = clean_merchant(&description);
                let k = merchant_key_from_cleaned(&m);
                clean_cache.insert(description.clone(), (m.clone(), k.clone()));
                (m, k)
            };
            if merchant.is_empty() {
                merchant = dm;
            }
            if key.is_empty() {
                key = dk;
            }
        }

        let amt_cents = (amount * 100.0).round() as i64;
        let occ = occurrences
            .entry((date.clone(), amt_cents, is_out, key.clone()))
            .or_insert(0);
        *occ += 1;
        let occurrence = *occ;

        normalised.push(
            JsonObj::with_capacity(10)
                .field("index", index)
                .field("date", date)
                .field("amount", amount)
                .field("direction", direction)
                .field("raw", description)
                .field("merchant", merchant)
                .field("key", key)
                .field("bankCategory", r.bank_category)
                .field("fitId", r.fit_id)
                .field("occurrence", occurrence)
                .build(),
        );
    }

    let hdr_json: Vec<JsonValue> = header.into_iter().map(JsonValue::Str).collect();
    JsonObj::with_capacity(15)
        .field("format", format)
        .field("signature", signature)
        .field("bank", bank)
        .field("isCard", is_card)
        .field("header", JsonValue::Array(hdr_json))
        .field("columns", map.to_json())
        .nullable_str("dateOrder", date_order)
        .field("expenseSignInferred", inferred)
        .field("flipped", opt_flip)
        .field("rows", JsonValue::Array(normalised))
        .field("dropped", dropped)
        .field("declined", declined)
        .nullable_str("from", min_day.as_deref())
        .nullable_str("to", max_day.as_deref())
        .field("warnings", JsonValue::Array(warnings))
        .build()
}

// ---------------------------------------------------- Classification ----

pub(crate) fn slug(s: &str) -> String {
    let src = if s.is_empty() { "card" } else { s };
    let lower = src.to_lowercase();
    let mut out = String::with_capacity(lower.len());
    let mut prev_dash = false;
    for ch in lower.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        "card".to_owned()
    } else {
        out
    }
}

pub fn fingerprint_for(account: &str, row: &JsonValue) -> String {
    let s = slug(account);
    if let Some(fit_id) = row.get_str("fitId").filter(|x| !x.is_empty()) {
        format!("{}|fit|{}", s, fit_id)
    } else {
        let date = row.get_str("date").unwrap_or("");
        let amount = row.get_num("amount");
        let direction = row.get_str("direction").unwrap_or("out");
        let key = row.get_str("key").unwrap_or("");
        let occ = row.get_num("occurrence") as usize;
        format!("{}|{}|{:.2}|{}|{}|{}", s, date, amount, direction, key, occ)
    }
}

pub(crate) fn loose_fingerprint(fp: &str) -> &str {
    match fp.find('|') {
        Some(idx) => &fp[idx + 1..],
        None => "",
    }
}

fn contains_refund_word(raw: &str) -> bool {
    let up = raw.to_uppercase();
    for kw in ["REFUND", "RETURN", "REMBOURSEMENT", "CREDIT VOUCHER", "REVERSAL"] {
        if contains_word(&up, kw) {
            return true;
        }
    }
    false
}

struct ManualTx {
    id: String,
    tx_type: String,
    amount: f64,
    day_key: String,
    key: String,
    description: String,
}

fn is_transfer_side(item: &JsonValue) -> bool {
    if item.get_str("kind") != Some("payment") {
        return false;
    }
    let reason = item.get_str("reason").unwrap_or("");
    reason.contains("Transfer") || reason.contains("yourself")
}

pub fn pair_transfers(items: &mut [JsonValue]) {
    struct Cand {
        idx: usize,
        id: String,
        file_id: String,
        amount: f64,
        cents: i64,
        day: Option<i64>,
        date: String,
        ts: bool,
    }

    let mut ins: Vec<Cand> = Vec::new();
    let mut outs: Vec<Cand> = Vec::new();
    let mut outs_by_cents: HashMap<i64, Vec<usize>> = HashMap::new();

    for (idx, it) in items.iter().enumerate() {
        let ts = is_transfer_side(it);
        let status = it.get_str("status").unwrap_or("");
        let raw = it.get_str("raw").unwrap_or("");
        let cand = (status != "skipped" || ts) && (looks_like_movement(raw) || ts);
        if !cand {
            continue;
        }
        let dir = it.get_str("direction");
        if dir != Some("in") && dir != Some("out") {
            continue;
        }
        let amount = it.get_num("amount");
        let cents = (amount * 100.0).round() as i64;
        let date = it.get_str("date").unwrap_or("").to_owned();
        let day = civil_days_from_key(&date);
        let c = Cand {
            idx,
            id: it.get_string_loose("id").unwrap_or_default(),
            file_id: it.get_string_loose("fileId").unwrap_or_default(),
            amount,
            cents,
            day,
            date,
            ts,
        };
        if dir == Some("in") {
            ins.push(c);
        } else {
            let out_pos = outs.len();
            outs_by_cents.entry(cents).or_default().push(out_pos);
            outs.push(c);
        }
    }

    if ins.is_empty() || outs.is_empty() {
        return;
    }

    // Open rows (ts=false) before known transfers (ts=true).
    ins.sort_by_key(|c| c.ts);

    let mut used: HashSet<String> = HashSet::new();
    for in_c in &ins {
        if used.contains(&in_c.id) {
            continue;
        }
        let mut best: Option<(usize, i64)> = None;
        for bucket in (in_c.cents - 1)..=(in_c.cents + 1) {
            let Some(list) = outs_by_cents.get(&bucket) else {
                continue;
            };
            for &out_pos in list {
                let out_c = &outs[out_pos];
                if used.contains(&out_c.id)
                    || out_c.file_id == in_c.file_id
                    || (in_c.ts && out_c.ts)
                    || (out_c.amount - in_c.amount).abs() >= 0.01
                {
                    continue;
                }
                let diff = match (out_c.day, in_c.day) {
                    (Some(a), Some(b)) => (a - b).abs(),
                    _ => day_diff(&out_c.date, &in_c.date).abs(),
                };
                if diff <= 4 {
                    let better = match best {
                        None => true,
                        Some((b_pos, b_diff)) => {
                            diff < b_diff || (diff == b_diff && out_pos < b_pos)
                        }
                    };
                    if better {
                        best = Some((out_pos, diff));
                    }
                }
            }
        }

        if let Some((out_pos, _)) = best {
            let out_c = &outs[out_pos];
            used.insert(out_c.id.clone());
            used.insert(in_c.id.clone());
            for idx in [out_c.idx, in_c.idx] {
                if items[idx].get_str("kind") != Some("payment") {
                    items[idx].set("status", JsonValue::Str("skipped".to_owned()));
                    items[idx].set(
                        "reason",
                        JsonValue::Str("Transfer between your accounts".to_owned()),
                    );
                    items[idx].set("kind", JsonValue::Str("payment".to_owned()));
                    items[idx].set("include", JsonValue::Bool(false));
                    items[idx].set("categoryId", JsonValue::Null);
                    items[idx].set("suggestion", JsonValue::Null);
                }
            }
        }
    }
}

pub fn build_review(files: &[JsonValue], state: &JsonValue, now_ms: f64) -> Vec<JsonValue> {
    let categories = state.get_array("categories").unwrap_or(&[]);
    let transactions = state.get_array("transactions").unwrap_or(&[]);
    let rules = state.get_array("importRules").unwrap_or(&[]);
    let owner_name = state
        .get("prefs")
        .and_then(|p| p.get_str("name"))
        .unwrap_or("");
    let cycle_start_ms = state
        .get_str("cycleStartDate")
        .map(dates::parse_iso_ms)
        .unwrap_or(f64::NAN);

    // Precompute period start timestamp per category ID.
    let mut period_starts: HashMap<String, f64> = HashMap::with_capacity(categories.len());
    for c in categories {
        if let Some(id) = c.get_string_loose("id") {
            let monthly = c.get_str("frequency") == Some("monthly");
            period_starts.insert(id, cycle::period_start_for_ms(monthly, cycle_start_ms));
        }
    }

    let history = history_index(transactions);
    let mut existing_ids: HashSet<String> = HashSet::new();
    let mut existing_loose: HashSet<String> = HashSet::new();
    let mut manual: Vec<ManualTx> = Vec::new();
    let mut manual_by_cents: HashMap<i64, Vec<usize>> = HashMap::new();

    for t in transactions {
        if let Some(imp) = t.get_str("importId").filter(|s| !s.is_empty()) {
            existing_ids.insert(imp.to_owned());
            if !imp.contains("|fit|") {
                existing_loose.insert(loose_fingerprint(imp).to_owned());
            }
            continue;
        }
        let cat_id = t.get_string_loose("categoryId").unwrap_or_default();
        if cat_id == "system" {
            continue;
        }
        let ty = t.get_str("type").filter(|s| !s.is_empty()).unwrap_or("expense");
        if ty != "expense" && ty != "income" {
            continue;
        }
        let id = t.get_string_loose("id").unwrap_or_default();
        let amount = t.get_num("amount");
        let cents = (amount * 100.0).round() as i64;
        let date_ms = t.get_str("date").map(dates::parse_iso_ms).unwrap_or(f64::NAN);
        let dk = dates::local_day_key(date_ms);
        let desc = t.get_str("description").unwrap_or("").to_owned();
        let orig = t
            .get_str("originalDescription")
            .filter(|s| !s.is_empty())
            .unwrap_or(&desc);
        let mi = manual.len();
        manual.push(ManualTx {
            id,
            tx_type: ty.to_owned(),
            amount,
            day_key: dk,
            key: merchant_key(orig),
            description: desc,
        });
        manual_by_cents.entry(cents).or_default().push(mi);
    }

    let mut total_rows = 0usize;
    let mut out_keys: HashSet<&str> = HashSet::new();
    for f in files {
        if let Some(rows) = f.get("parsed").and_then(|p| p.get_array("rows")) {
            total_rows += rows.len();
            for r in rows {
                if r.get_str("direction") == Some("out") {
                    if let Some(k) = r.get_str("key").filter(|s| !s.is_empty()) {
                        out_keys.insert(k);
                    }
                }
            }
        }
    }

    let today = dates::local_day_key(now_ms);
    let mut used_manual: HashSet<String> = HashSet::new();
    let mut seen: HashSet<String> = HashSet::with_capacity(total_rows);
    let mut items: Vec<JsonValue> = Vec::with_capacity(total_rows);
    let mut sort_keys: Vec<(String, String, usize)> = Vec::with_capacity(total_rows);

    // Per-call memo caches eliminate redundant regex/keyword/TZ work on repeated merchants & dates.
    let mut cls_cache: HashMap<&str, Option<&'static str>> = HashMap::new();
    let mut sug_cache: HashMap<(&str, &str), Option<JsonValue>> = HashMap::new();
    let mut day_ms_cache: HashMap<&str, f64> = HashMap::new();

    for file in files {
        let file_id = file.get_string_loose("id").unwrap_or_default();
        let account = file.get_str("account").unwrap_or("");
        let account_slug = slug(account);
        let rows = file
            .get("parsed")
            .and_then(|p| p.get_array("rows"))
            .unwrap_or(&[]);

        for row in rows {
            let row_index = row.get_num("index") as usize;
            let date = row.get_str("date").unwrap_or("");
            let amount = row.get_num("amount");
            let direction = row.get_str("direction").unwrap_or("out");
            let raw = row.get_str("raw").unwrap_or("");
            let merchant = row.get_str("merchant").unwrap_or("");
            let key = row.get_str("key").unwrap_or("");
            let bank_category = row.get_str("bankCategory").unwrap_or("");
            let fit_id = row.get_str("fitId").unwrap_or("");
            let occurrence = row.get_num("occurrence") as usize;

            let fingerprint = if !fit_id.is_empty() {
                format!("{}|fit|{}", account_slug, fit_id)
            } else {
                format!(
                    "{}|{}|{:.2}|{}|{}|{}",
                    account_slug, date, amount, direction, key, occurrence
                )
            };

            let mut kind = if direction == "out" { "expense" } else { "income" };
            let mut category_id: Option<String> = None;
            let mut suggestion_val: Option<JsonValue> = None;
            let mut include = false;
            let mut status = "ready";
            let mut reason = String::new();
            let mut match_tx_id: Option<String> = None;

            let special = *cls_cache
                .entry(raw)
                .or_insert_with(|| classify_description(raw));
            if seen.contains(&fingerprint) {
                status = "skipped";
                reason = "Duplicate row in these files".to_owned();
            } else if existing_ids.contains(&fingerprint)
                || (fit_id.is_empty() && existing_loose.contains(loose_fingerprint(&fingerprint)))
            {
                status = "skipped";
                reason = "Already imported".to_owned();
            } else if special == Some("card-payment") {
                status = "skipped";
                reason = "Card payment".to_owned();
                kind = "payment";
            } else if special == Some("transfer") {
                status = "skipped";
                reason = "Transfer between your accounts".to_owned();
                kind = "payment";
            } else if !owner_name.is_empty() && is_self_transfer(raw, owner_name) {
                status = "skipped";
                reason = "E-transfer to/from yourself".to_owned();
                kind = "payment";
            }
            seen.insert(fingerprint.clone());

            if status != "skipped" && !manual.is_empty() {
                let want_type = if direction == "out" { "expense" } else { "income" };
                let row_cents = (amount * 100.0).round() as i64;
                let mut best: Option<(usize, bool, i64)> = None;
                for bucket in (row_cents - 1)..=(row_cents + 1) {
                    let Some(list) = manual_by_cents.get(&bucket) else {
                        continue;
                    };
                    for &mi in list {
                        let mt = &manual[mi];
                        if used_manual.contains(&mt.id)
                            || mt.tx_type != want_type
                            || (mt.amount - amount).abs() >= 0.01
                        {
                            continue;
                        }
                        let diff = day_diff(date, &mt.day_key);
                        if !(-1..=5).contains(&diff) {
                            continue;
                        }
                        let same = mt.key == key;
                        let better = match best {
                            None => true,
                            Some((b_mi, b_same, b_diff)) => {
                                (same && !b_same)
                                    || (same == b_same && diff.abs() < b_diff.abs())
                                    || (same == b_same && diff.abs() == b_diff.abs() && mi < b_mi)
                            }
                        };
                        if better {
                            best = Some((mi, same, diff));
                        }
                    }
                }
                if let Some((mi, _, _)) = best {
                    let mt = &manual[mi];
                    used_manual.insert(mt.id.clone());
                    status = "skipped";
                    reason = format!("Matches your entry \u{201C}{}\u{201D}", mt.description);
                    match_tx_id = Some(mt.id.clone());
                }
            }

            let sug = sug_cache
                .entry((raw, bank_category))
                .or_insert_with(|| {
                    suggest_category(
                        raw,
                        if bank_category.is_empty() { None } else { Some(bank_category) },
                        categories,
                        rules,
                        Some(&history),
                    )
                });
            let sug_skip = sug.as_ref().is_some_and(|s| s.get_bool("skip"));
            let sug_source = sug.as_ref().and_then(|s| s.get_str("source"));

            if sug_skip && status != "skipped" {
                status = "skipped";
                reason = "Your rule: always skip".to_owned();
            }

            if direction == "in" && kind == "income" {
                let looks_like_refund = (!key.is_empty()
                    && (out_keys.contains(key) || history.contains_key(key)))
                    || sug_source == Some("rule")
                    || contains_refund_word(raw);
                kind = if looks_like_refund { "refund" } else { "income" };
            }

            if let Some(ref s) = *sug {
                if !sug_skip && kind != "payment" && (kind != "income" || sug_source == Some("rule"))
                {
                    suggestion_val = Some(s.clone());
                    category_id = s.get_string_loose("categoryId");
                }
            }

            if kind == "income" && category_id.is_none() {
                category_id = Some(INCOME_ID.to_owned());
            }
            if status != "skipped" {
                if category_id.is_none() {
                    status = "needs";
                }
                include = category_id.is_some();
            }

            let history_only = category_id
                .as_deref()
                .and_then(|cid| period_starts.get(cid))
                .is_some_and(|&ps| {
                    let d_ms = *day_ms_cache
                        .entry(date)
                        .or_insert_with(|| dates::date_from_day_key(date));
                    d_ms < ps
                });

            let item_idx = items.len();
            sort_keys.push((date.to_owned(), merchant.to_owned(), item_idx));
            items.push(
                JsonObj::with_capacity(23)
                    .field("id", format!("{}:{}", file_id, row_index))
                    .field("fileId", file_id.as_str())
                    .field("account", account)
                    .field("index", row_index)
                    .field("date", date)
                    .field("amount", amount)
                    .field("direction", direction)
                    .field("raw", raw)
                    .field("merchant", merchant)
                    .field("key", key)
                    .field("bankCategory", bank_category)
                    .field("fitId", fit_id)
                    .field("occurrence", occurrence)
                    .field("fingerprint", fingerprint)
                    .field("kind", kind)
                    .nullable_str("categoryId", category_id.as_deref())
                    .field("suggestion", suggestion_val.unwrap_or(JsonValue::Null))
                    .field("include", include)
                    .field("status", status)
                    .field("reason", reason)
                    .nullable_str("matchTxId", match_tx_id.as_deref())
                    .field("historyOnly", history_only)
                    .field("future", date > today.as_str())
                    .build(),
            );
        }
    }

    pair_transfers(&mut items);

    sort_keys.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| locale_cmp(&a.1, &b.1)));
    let mut temp: Vec<Option<JsonValue>> = items.into_iter().map(Some).collect();
    let mut sorted = Vec::with_capacity(temp.len());
    for (_, _, idx) in sort_keys {
        if let Some(it) = temp[idx].take() {
            sorted.push(it);
        }
    }
    sorted
}

pub fn assign_category(item: &JsonValue, category_id: Option<&str>, state: &JsonValue) -> JsonValue {
    let categories = state.get_array("categories").unwrap_or(&[]);
    let cycle_start_ms = state
        .get_str("cycleStartDate")
        .map(dates::parse_iso_ms)
        .unwrap_or(f64::NAN);

    let category = match category_id {
        Some(cid) if !cid.is_empty() && cid != INCOME_ID => categories
            .iter()
            .find(|c| c.get_string_loose("id").as_deref() == Some(cid)),
        _ => None,
    };

    let has_cat = category_id.is_some_and(|c| !c.is_empty());
    let cur_status = item.get_str("status").unwrap_or("ready");
    let next_status = if cur_status == "skipped" {
        cur_status
    } else if has_cat {
        "ready"
    } else {
        "needs"
    };

    let date_str = item.get_str("date").unwrap_or("");
    let history_only = category.is_some_and(|c| {
        let monthly = c.get_str("frequency") == Some("monthly");
        dates::date_from_day_key(date_str) < cycle::period_start_for_ms(monthly, cycle_start_ms)
    });

    let mut out = item.clone();
    out.set(
        "categoryId",
        match category_id {
            Some(c) => JsonValue::Str(c.to_owned()),
            None => JsonValue::Null,
        },
    );
    out.set("include", JsonValue::Bool(has_cat));
    out.set("status", JsonValue::Str(next_status.to_owned()));
    out.set("historyOnly", JsonValue::Bool(history_only));
    out
}

/// Mask any run of 8+ ASCII digits with `••XX` (last 2 digits).
pub(crate) fn mask_long_numbers(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0;
    let mut last = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i - start >= 8 {
                out.push_str(&raw[last..start]);
                out.push_str("\u{2022}\u{2022}");
                out.push_str(&raw[i - 2..i]);
                last = i;
            }
        } else {
            i += 1;
        }
    }
    out.push_str(&raw[last..]);
    out
}

pub fn build_import_transactions(
    items: &[JsonValue],
    state: &JsonValue,
    batch_id: &str,
    now_ms: f64,
) -> Vec<JsonValue> {
    let categories = state.get_array("categories").unwrap_or(&[]);
    let imported_at = dates::format_iso_utc(now_ms);
    let mut txs = Vec::new();

    for it in items {
        if !it.get_bool("include") {
            continue;
        }
        let Some(cat_id) = it.get_string_loose("categoryId").filter(|s| !s.is_empty()) else {
            continue;
        };
        let (resolved_id, resolved_name) = if cat_id == INCOME_ID {
            (INCOME_ID.to_owned(), "Income".to_owned())
        } else if let Some(cat) = categories
            .iter()
            .find(|c| c.get_string_loose("id").as_deref() == Some(cat_id.as_str()))
        {
            (cat_id, cat.get_str("name").unwrap_or("").to_owned())
        } else {
            continue;
        };

        let is_expense = it.get_str("direction") == Some("out");
        let date_str = it.get_str("date").unwrap_or("");
        let date_iso = dates::format_iso_utc(dates::date_from_day_key(date_str));
        let raw_desc = it.get_str("raw").unwrap_or("");
        let merchant = it.get_str("merchant").unwrap_or("");
        let chosen_desc = if !merchant.is_empty() { merchant } else { raw_desc };
        let desc_trimmed = chosen_desc.trim();
        let final_desc = if desc_trimmed.is_empty() {
            if is_expense { "Expense" } else { "Income" }
        } else {
            desc_trimmed
        };
        let history_only = it.get_bool("historyOnly");

        let mut obj = JsonObj::with_capacity(17)
            .field("id", new_id())
            .field("date", date_iso)
            .field("amount", round_money(it.get_num("amount")))
            .field("description", final_desc)
            .field("categoryId", resolved_id.as_str())
            .field("categoryName", resolved_name)
            .field("type", if is_expense { "expense" } else { "income" })
            .field("recurring", "none")
            .field("tags", JsonValue::Array(Vec::new()))
            .field("createdAt", imported_at.as_str())
            .field("importId", it.get_str("fingerprint").unwrap_or(""))
            .field("importBatch", batch_id)
            .field("importedAt", imported_at.as_str())
            .field("source", "import")
            .field("account", it.get_str("account").unwrap_or(""))
            .field("originalDescription", mask_long_numbers(raw_desc));

        if history_only && resolved_id != INCOME_ID {
            obj = obj.field("affectsBalance", false);
        }
        txs.push(obj.build());
    }
    txs
}

pub fn summarise(items: &[JsonValue]) -> JsonValue {
    let mut included = 0usize;
    let mut needs = 0usize;
    let mut deposits = 0usize;
    let mut skipped = 0usize;
    let mut spend = 0.0f64;
    let mut credits = 0.0f64;
    let mut income = 0.0f64;
    let mut history_only = 0usize;

    for i in items {
        match i.get_str("status") {
            Some("needs") => needs += 1,
            Some("deposit") => deposits += 1,
            Some("skipped") => skipped += 1,
            _ => {}
        }
        let inc = i.get_bool("include");
        let cat_id = i.get_string_loose("categoryId").filter(|s| !s.is_empty());
        if inc && cat_id.is_some() {
            included += 1;
            let amt = i.get_num("amount");
            let dir = i.get_str("direction").unwrap_or("out");
            let is_inc_cat = cat_id.as_deref() == Some(INCOME_ID);
            if dir == "out" {
                spend += amt;
            }
            if dir == "in" && !is_inc_cat {
                credits += amt;
            }
            if is_inc_cat {
                income += amt;
            }
            if i.get_bool("historyOnly") {
                history_only += 1;
            }
        }
    }

    JsonObj::with_capacity(9)
        .field("total", items.len())
        .field("included", included)
        .field("needs", needs)
        .field("deposits", deposits)
        .field("skipped", skipped)
        .field("spend", round_money(spend))
        .field("credits", round_money(credits))
        .field("income", round_money(income))
        .field("historyOnly", history_only)
        .build()
}

pub fn suggest_account_label(parsed: &JsonValue, filename: &str) -> String {
    if let Some(bank) = parsed.get_str("bank").filter(|s| !s.is_empty()) {
        let card_only = matches!(
            bank,
            "Amex" | "Capital One" | "MBNA" | "Triangle" | "Rogers Bank"
        ) || bank.contains("Mastercard")
            || bank.contains("Visa");
        let is_card = parsed.get_bool("isCard");
        return if is_card && !card_only {
            format!("{} card", bank)
        } else {
            bank.to_owned()
        };
    }

    // filename.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim()
    let without_ext = if let Some(dot) = filename.rfind('.') {
        let ext = &filename[dot + 1..];
        if !ext.is_empty() && ext.bytes().all(|b| b.is_ascii_alphanumeric()) {
            &filename[..dot]
        } else {
            filename
        }
    } else {
        filename
    };
    let mut stem = String::with_capacity(without_ext.len());
    let mut prev_sep = false;
    for ch in without_ext.chars() {
        if ch == '_' || ch == '-' {
            if !prev_sep {
                stem.push(' ');
                prev_sep = true;
            }
        } else {
            stem.push(ch);
            prev_sep = false;
        }
    }
    let stem = stem.trim();
    if !stem.is_empty()
        && stem.chars().count() <= 24
        && !stem.bytes().all(|b| b.is_ascii_digit())
    {
        stem.to_owned()
    } else {
        "Card".to_owned()
    }
}

struct BudgetTemplate {
    concept: &'static str,
    name: &'static str,
    icon: &'static str,
    color: &'static str,
    frequency: &'static str,
}

const BUDGET_TEMPLATES: &[BudgetTemplate] = &[
    BudgetTemplate { concept: "dining", name: "Eating out", icon: "utensils", color: "orange", frequency: "weekly" },
    BudgetTemplate { concept: "coffee", name: "Coffee", icon: "coffee", color: "amber", frequency: "weekly" },
    BudgetTemplate { concept: "transport", name: "Transport", icon: "bus", color: "sky", frequency: "weekly" },
    BudgetTemplate { concept: "grocery", name: "Grocery", icon: "apple", color: "emerald", frequency: "weekly" },
    BudgetTemplate { concept: "shopping", name: "Shopping", icon: "shopping-bag", color: "pink", frequency: "weekly" },
    BudgetTemplate { concept: "subscriptions", name: "Subscriptions", icon: "tv", color: "indigo", frequency: "monthly" },
    BudgetTemplate { concept: "entertainment", name: "Fun", icon: "gamepad-2", color: "violet", frequency: "weekly" },
    BudgetTemplate { concept: "alcohol", name: "Drinks", icon: "popcorn", color: "rose", frequency: "weekly" },
    BudgetTemplate { concept: "health", name: "Health", icon: "heart", color: "rose", frequency: "monthly" },
    BudgetTemplate { concept: "education", name: "Education", icon: "graduation-cap", color: "teal", frequency: "monthly" },
    BudgetTemplate { concept: "travel", name: "Travel", icon: "plane", color: "sky", frequency: "monthly" },
    BudgetTemplate { concept: "remittance", name: "Family support", icon: "gift", color: "teal", frequency: "monthly" },
    BudgetTemplate { concept: "fees", name: "Bank fees", icon: "landmark", color: "indigo", frequency: "monthly" },
    BudgetTemplate { concept: "utilities", name: "Utilities", icon: "zap", color: "amber", frequency: "monthly" },
    BudgetTemplate { concept: "phone", name: "Phone", icon: "smartphone", color: "rose", frequency: "monthly" },
    BudgetTemplate { concept: "housing", name: "Rent", icon: "home", color: "violet", frequency: "monthly" },
];

pub fn suggest_budgets(items: &[JsonValue], categories: &[JsonValue]) -> Vec<JsonValue> {
    if items.is_empty() {
        return Vec::new();
    }
    let mut min_day: Option<&str> = None;
    let mut max_day: Option<&str> = None;
    for it in items {
        let d = it.get_str("date").unwrap_or("");
        if min_day.is_none_or(|m| d < m) {
            min_day = Some(d);
        }
        if max_day.is_none_or(|m| d > m) {
            max_day = Some(d);
        }
    }
    let span_days = (day_diff(max_day.unwrap_or(""), min_day.unwrap_or("")) + 1).max(7) as f64;

    // Preserve first-seen insertion order (matching JS Map).
    let mut totals: Vec<(&'static str, f64, usize)> = Vec::new();
    for it in items {
        if it.get_str("status") != Some("needs") || it.get_str("direction") != Some("out") {
            continue;
        }
        let raw = it.get_str("raw").unwrap_or("");
        let concept = concept_for_text(&clean_merchant(raw)).or_else(|| concept_for_text(raw));
        let Some(c) = concept else { continue };
        if !BUDGET_TEMPLATES.iter().any(|t| t.concept == c) {
            continue;
        }
        if category_for_concept(c, categories, false).is_some() {
            continue;
        }
        let amt = it.get_num("amount");
        if let Some(entry) = totals.iter_mut().find(|(k, _, _)| *k == c) {
            entry.1 += amt;
            entry.2 += 1;
        } else {
            totals.push((c, amt, 1));
        }
    }

    struct Idea {
        concept: &'static str,
        name: &'static str,
        icon: &'static str,
        color: &'static str,
        frequency: &'static str,
        count: usize,
        amount: f64,
    }

    let mut ideas: Vec<Idea> = totals
        .into_iter()
        .filter_map(|(concept, amount, count)| {
            let tpl = BUDGET_TEMPLATES.iter().find(|t| t.concept == concept)?;
            Some(Idea {
                concept,
                name: tpl.name,
                icon: tpl.icon,
                color: tpl.color,
                frequency: tpl.frequency,
                count,
                amount,
            })
        })
        .collect();
    ideas.sort_by(|a, b| b.count.cmp(&a.count));

    let mut accepted: Vec<Idea> = Vec::new();
    for idea in ideas {
        let mut virt: Vec<JsonValue> = Vec::with_capacity(categories.len() + accepted.len());
        virt.extend_from_slice(categories);
        for a in &accepted {
            virt.push(
                JsonObj::with_capacity(3)
                    .field("id", a.concept)
                    .field("name", a.name)
                    .field("icon", a.icon)
                    .build(),
            );
        }
        let hit_id = category_for_concept(idea.concept, &virt, false)
            .and_then(|c| c.get_string_loose("id"));
        if let Some(hid) = hit_id {
            if let Some(cov) = accepted
                .iter_mut()
                .find(|a| a.concept != idea.concept && a.concept == hid)
            {
                cov.count += idea.count;
                cov.amount += idea.amount;
                continue;
            }
        }
        if categories.iter().any(|c| {
            c.get_str("name")
                .is_some_and(|n| n.to_lowercase() == idea.name.to_lowercase())
        }) {
            continue;
        }
        accepted.push(idea);
    }

    accepted
        .into_iter()
        .map(|idea| {
            let per = if idea.frequency == "weekly" {
                idea.amount / (span_days / 7.0)
            } else {
                idea.amount / (span_days / 30.4).max(1.0)
            };
            let limit = ((per / 5.0).ceil() * 5.0).max(5.0);
            JsonObj::with_capacity(7)
                .field("concept", idea.concept)
                .field("name", idea.name)
                .field("icon", idea.icon)
                .field("color", idea.color)
                .field("frequency", idea.frequency)
                .field("count", idea.count)
                .field("limit", limit)
                .build()
        })
        .collect()
}

// ------------------------------------------------------ WASM ABI hooks ----

pub fn wasm_parse_csv(input: &str) -> Result<JsonValue, String> {
    let rows = parse_csv(input);
    Ok(JsonValue::Array(
        rows.into_iter()
            .map(|r| JsonValue::Array(r.into_iter().map(JsonValue::Str).collect()))
            .collect(),
    ))
}

pub fn wasm_parse_date(arg: JsonValue) -> Result<JsonValue, String> {
    let value = arg.get_string_loose("value").unwrap_or_default();
    let order = arg.get_str("order").unwrap_or("MDY");
    Ok(match parse_date(&value, order) {
        Some(d) => JsonValue::Str(d),
        None => JsonValue::Null,
    })
}

pub fn wasm_detect_date_order(arg: JsonValue) -> Result<JsonValue, String> {
    let arr = arg
        .as_array()
        .or_else(|| arg.get_array("values"))
        .unwrap_or(&[]);
    let strings: Vec<String> = arr
        .iter()
        .map(|v| v.as_string_loose().unwrap_or_default())
        .collect();
    let (order, ambiguous) = detect_date_order(strings.iter().map(|s| s.as_str()));
    Ok(JsonObj::with_capacity(2)
        .field("order", order)
        .field("ambiguous", ambiguous)
        .build())
}

pub fn wasm_parse_money(value: &str) -> f64 {
    parse_money(value).unwrap_or(f64::NAN)
}

pub fn wasm_detect_bank(arg: JsonValue) -> Result<String, String> {
    let header: Vec<String> = arg
        .get_array("header")
        .unwrap_or(&[])
        .iter()
        .map(|v| v.as_string_loose().unwrap_or_default())
        .collect();
    let filename = arg.get_str("filename").unwrap_or("");
    let ofx_org = arg.get_str("ofxOrg").unwrap_or("");
    let width = arg.get_num("width") as usize;
    Ok(detect_bank(&header, filename, ofx_org, width).to_owned())
}

pub fn wasm_is_ofx(text: &str) -> bool {
    is_ofx(text)
}

pub fn wasm_classify_description(raw: &str) -> Result<JsonValue, String> {
    Ok(match classify_description(raw) {
        Some(c) => JsonValue::Str(c.to_owned()),
        None => JsonValue::Null,
    })
}

pub fn wasm_is_self_transfer(arg: JsonValue) -> Result<JsonValue, String> {
    let raw = arg.get_str("raw").unwrap_or("");
    let owner = arg.get_str("ownerName").unwrap_or("");
    Ok(JsonValue::Bool(is_self_transfer(raw, owner)))
}

pub fn wasm_looks_like_movement(raw: &str) -> bool {
    looks_like_movement(raw)
}

pub fn wasm_parse_statement(arg: JsonValue) -> Result<JsonValue, String> {
    let text = arg.get_str("text").unwrap_or("");
    let filename = arg.get_str("filename").unwrap_or("");
    let empty_obj = JsonValue::empty_object();
    let options = arg.get("options").unwrap_or(&empty_obj);
    Ok(parse_statement(text, filename, options))
}

pub fn wasm_fingerprint_for(arg: JsonValue) -> Result<String, String> {
    let account = arg.get_str("account").unwrap_or("");
    let row = arg.get("row").unwrap_or(&JsonValue::Null);
    Ok(fingerprint_for(account, row))
}

pub fn wasm_build_review(arg: JsonValue) -> Result<JsonValue, String> {
    let files = arg.get_array("files").unwrap_or(&[]);
    let state = arg.get("state").unwrap_or(&JsonValue::Null);
    let now_ms = arg.get_f64("nowMs").unwrap_or_else(host::now_ms);
    Ok(JsonValue::Array(build_review(files, state, now_ms)))
}

pub fn wasm_pair_transfers(arg: JsonValue) -> Result<JsonValue, String> {
    let mut items = arg
        .as_array()
        .or_else(|| arg.get_array("items"))
        .unwrap_or(&[])
        .to_vec();
    pair_transfers(&mut items);
    Ok(JsonValue::Array(items))
}

pub fn wasm_assign_category(arg: JsonValue) -> Result<JsonValue, String> {
    let item = arg.get("item").unwrap_or(&JsonValue::Null);
    let cat_id = arg.get_string_loose("categoryId");
    let state = arg.get("state").unwrap_or(&JsonValue::Null);
    Ok(assign_category(item, cat_id.as_deref(), state))
}

pub fn wasm_build_import_transactions(arg: JsonValue) -> Result<JsonValue, String> {
    let items = arg.get_array("items").unwrap_or(&[]);
    let state = arg.get("state").unwrap_or(&JsonValue::Null);
    let batch_id = arg
        .get_string_loose("batchId")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(new_id);
    let now_ms = arg.get_f64("nowMs").unwrap_or_else(host::now_ms);
    Ok(JsonValue::Array(build_import_transactions(
        items, state, &batch_id, now_ms,
    )))
}

pub fn wasm_summarise(arg: JsonValue) -> Result<JsonValue, String> {
    let items = arg
        .as_array()
        .or_else(|| arg.get_array("items"))
        .unwrap_or(&[]);
    Ok(summarise(items))
}

pub fn wasm_suggest_account_label(arg: JsonValue) -> Result<String, String> {
    let parsed = arg.get("parsed").unwrap_or(&JsonValue::Null);
    let filename = arg.get_str("filename").unwrap_or("");
    Ok(suggest_account_label(parsed, filename))
}

pub fn wasm_suggest_budgets(arg: JsonValue) -> Result<JsonValue, String> {
    let items = arg.get_array("items").unwrap_or(&[]);
    let categories = arg.get_array("categories").unwrap_or(&[]);
    Ok(JsonValue::Array(suggest_budgets(items, categories)))
}

// Keep unused import clean when merchants::* helper isn't directly referenced elsewhere.
#[allow(dead_code)]
fn _merchants_ref() {
    let _ = merchants::clean_merchant("");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::merchants::learn_rule;
    use std::time::Instant;

    const RBC: &str = "\"Account Type\",\"Account Number\",\"Transaction Date\",\"Cheque Number\",\"Description 1\",\"Description 2\",\"CAD$\",\"USD$\"\n\
Chequing,00000-1234567,10/28/2026,,\"TIM HORTONS #1234\",\"TORONTO ON\",-4.25,\n\
Chequing,00000-1234567,10/29/2026,,\"PAYROLL DEPOSIT\",\"ACME CORP\",2100.00,\n\
Chequing,00000-1234567,10/30/2026,,\"PAYMENT - VISA\",\"RBC VISA\",-350.00,\n\
Chequing,00000-1234567,10/31/2026,,\"LOBLAWS 1029\",\"\",-62.18,";

    const TD: &str = "10/28/2026,TIM HORTONS #1234,4.25,,1250.11\n\
10/29/2026,PRESTO FARE/ABCD1234,3.30,,1246.81\n\
10/30/2026,AMAZON.CA REFUND,,19.99,1266.80\n\
10/31/2026,TD VISA PREAUTH PYMT,200.00,,1066.80\n\
11/01/2026,TIM HORTONS #1234,4.25,,1062.55";

    const AMEX: &str = "Date,Date Processed,Description,Cardmember,Amount\n\
30 Oct. 2026,31 Oct. 2026,UBER EATS HELP.UBER.COM,A MEMBER,32.40\n\
29 Oct. 2026,30 Oct. 2026,NETFLIX.COM 866-579-7172,A MEMBER,16.49\n\
28 Oct. 2026,29 Oct. 2026,PAYMENT RECEIVED - THANK YOU,A MEMBER,-500.00\n\
27 Oct. 2026,28 Oct. 2026,UBER EATS HELP.UBER.COM,A MEMBER,-12.00";

    const CAPITAL_ONE: &str = "Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit\n\
2026-10-30,2026-10-31,1234,SHELL C12345 TORONTO ON,Gas/Automotive,45.00,\n\
2026-10-29,2026-10-30,1234,CINEPLEX 1234,Entertainment,28.50,\n\
2026-10-28,2026-10-29,1234,PAYMENT/CREDIT,Payment/Credit,,300.00";

    const TANGERINE: &str = "Transaction date,Transaction,Name,Memo,Amount\n\
10/30/2026,DEBIT,INTERAC e-Transfer To: J SMITH,Rent share,-650.00\n\
10/29/2026,OTHER,Interest Paid,,1.23\n\
10/28/2026,DEBIT,POS Purchase,FARM BOY #23 TORONTO,-41.10";

    const CIBC: &str = "2026-10-30,SPOTIFY P1234ABCD STOCKHOLM,11.99,\n\
2026-10-29,PAYMENT THANK YOU/PAIEMENT MERCI,,250.00\n\
2026-10-28,NO FRILLS #3412 TORONTO ON,38.45,";

    const BMO: &str = "Item #,Card #,Transaction Date,Posting Date,Transaction Amount,Description\n\
1,'5191********1234',20261030,20261031,23.10,STARBUCKS 12345 TORONTO ON\n\
2,'5191********1234',20261029,20261030,-150.00,TRSF FROM/DE ACCT/CPT 1234-XXXX-567\n\
3,'5191********1234',20261028,20261029,8.75,TTC PRESTO VENDING";

    const FRENCH_DMY: &str = "Date;Description;Montant\n\
30/10/2026;METRO PLUS #123 MONTREAL QC;-54,20\n\
15/10/2026;SAQ 23051;-28,95";

    const OFX: &str = "OFXHEADER:100\n\
DATA:OFXSGML\n\
<OFX><SIGNONMSGSRSV1><SONRS><FI><ORG>Scotiabank</ORG></FI></SONRS></SIGNONMSGSRSV1>\n\
<CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CCACCTFROM><ACCTID>XXXX</ACCTID></CCACCTFROM><BANKTRANLIST>\n\
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261030120000<TRNAMT>-18.75<FITID>A1<NAME>SUSHI SHOP #12\n\
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261029120000<TRNAMT>200.00<FITID>A2<NAME>PAYMENT FROM - THANK YOU\n\
</BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>";

    const NEO: &str = "Transaction Date,Posted Date,Status,Description,Amount\n\
2026-10-06,2026-10-07,Posted,FORTINOS               HAMILTON      CAN,-7.60\n\
2026-09-27,2026-09-29,Posted,DD/DOORDASHPOPULARPIZZ VANCOUVER     CAN,-33.22\n\
2026-09-27,,Declined,DD/DOORDASHPOPULARPIZZ VANCOUVER     CAN,-33.22\n\
2026-09-24,2026-09-24,Posted,Payment Received - Thank you,100.00\n\
2026-09-20,2026-09-20,Posted,Reward Cashed Out,3.20\n\
2026-09-16,2026-09-17,Posted,UBER CANADA/UBEREATS   TORONTO       CAN,-39.54";

    const BMO_BANK: &str = "Following data is valid as of 20261101224334 (Year/Month/Day/Hour/Minute/Second)\n\n\n\
First Bank Card,Transaction Type,Date Posted, Transaction Amount,Description\n\n\n\
'0000000000000000',DEBIT,20260810,-700.0,[CW] TF 0000#1111-222\n\
'0000000000000000',CREDIT,20260831,2.31,[IN]\n\n\
First Bank Card,Transaction Type,Date Posted, Transaction Amount,Description\n\n\n\
'0000000000000000',CREDIT,20260810,700.0,[CW] TF 0000#3333-444\n\
'0000000000000000',DEBIT,20260810,-500.0,[CW]INTERAC ETRNSFR SENT     SAM TESTER WEALTHSIMPLE  2026221040ABCDEF\n\
'0000000000000000',DEBIT,20260810,-400.0,[CW] TF 0000000000000001234\n\
'0000000000000000',DEBIT,20260818,-63.45,[DS]BELL MOBILITY   BPY/FAC\n\
'0000000000000000',DEBIT,20260826,-100.0,[CW]NEO\n\
'0000000000000000',DEBIT,20260831,-695.0,[CW]INTERAC ETRNSFR SENT     JANE LANDLORD            20262432358KFUVJQ\n\
'0000000000000000',DEBIT,20260831,-4000.0,[DS]TFSA CONT       FTD/RII";

    const BMO_CARD: &str = "Following data is valid as of 20261101224230:\n\n\
Item #,Card #,Transaction Date,Posting Date,Transaction Amount,Description\n\
1,'0000000000001234',20260801,20260803,315.95,AMAZON.CA* 5N2WZ0251 VANCOUVER BC\n\
2,'0000000000001234',20260810,20260810,-400.0,TRSF FROM/DE ACCT/CPT 0000-XXXX-444\n\
3,'0000000000001234',20260815,20260817,-101.69,AMAZON* GD5WJ5YK3 VANCOUVER BC";

    const WEALTHSIMPLE: &str = "effective_date,effective_time,settlement_date,account_id,account_type,activity_type,activity_sub_type,description,direction,symbol,name,currency,quantity,unit_price,commission,net_cash_amount\n\
2026-08-01,00:00:00,,TEST123CAD,Chequing,Interest,-,Interest received (executed at 2026-08-01),,,,CAD,0.14,,,0.14\n\
2026-08-09,04:05:59,,TEST123CAD,Chequing,MoneyMovement,E_TRFIN,Interac e-Transfer\u{00ae} Received,,,,CAD,500,,,500\n\
2026-08-12,04:20:25,,TEST123CAD,Chequing,MoneyMovement,SPEND,Spend,,,,CAD,-32.25,,,-32.25\n\
2026-08-12,12:57:56,,TEST123CAD,Chequing,MoneyMovement,SPEND,Spend,,,,CAD,-6.44,,,-6.44\n\
2026-08-20,05:29:47,,TEST123CAD,Chequing,Fee,-,Cross-border fee (executed at 2026-08-20),,,,CAD,-2.65,,,-2.65";

    fn sample_categories() -> Vec<JsonValue> {
        vec![
            JsonObj::new().field("id", "g").field("name", "Grocery").field("limit", 100.0).field("balance", 100.0).field("icon", "apple").field("frequency", "weekly").build(),
            JsonObj::new().field("id", "c").field("name", "Coffee").field("limit", 20.0).field("balance", 20.0).field("icon", "coffee").field("frequency", "weekly").build(),
            JsonObj::new().field("id", "t").field("name", "Transport").field("limit", 50.0).field("balance", 50.0).field("icon", "bus").field("frequency", "weekly").build(),
            JsonObj::new().field("id", "f").field("name", "Fun").field("limit", 80.0).field("balance", 80.0).field("icon", "gamepad-2").field("frequency", "weekly").build(),
            JsonObj::new().field("id", "s").field("name", "Shopping").field("limit", 120.0).field("balance", 120.0).field("icon", "shopping-bag").field("frequency", "weekly").build(),
            JsonObj::new().field("id", "r").field("name", "Rent").field("limit", 1500.0).field("balance", 1500.0).field("icon", "home").field("frequency", "monthly").build(),
        ]
    }

    fn state_with(name: &str, cycle_day: &str, rules: Vec<JsonValue>, txs: Vec<JsonValue>) -> JsonValue {
        let cycle_iso = dates::format_iso_utc(dates::date_from_day_key(cycle_day) - 12.0 * 3_600_000.0);
        JsonObj::new()
            .field("categories", JsonValue::Array(sample_categories()))
            .field("transactions", JsonValue::Array(txs))
            .field("importRules", JsonValue::Array(rules))
            .field("cycleStartDate", cycle_iso)
            .field("prefs", JsonObj::new().field("name", name).build())
            .build()
    }

    fn out_amounts(parsed: &JsonValue) -> Vec<f64> {
        parsed
            .get_array("rows")
            .unwrap()
            .iter()
            .filter(|r| r.get_str("direction") == Some("out"))
            .map(|r| r.get_num("amount"))
            .collect()
    }

    #[test]
    fn parses_csv_dates_and_money() {
        assert_eq!(
            parse_csv("a,\"b, c\",\"d \"\"e\"\"\"\n1,2,3"),
            vec![vec!["a", "b, c", "d \"e\""], vec!["1", "2", "3"]]
        );
        assert_eq!(
            parse_csv("x;y\n1,5;2"),
            vec![vec!["x", "y"], vec!["1,5", "2"]]
        );
        assert_eq!(parse_date("10/28/2026", "MDY").as_deref(), Some("2026-10-28"));
        assert_eq!(parse_date("28/10/2026", "DMY").as_deref(), Some("2026-10-28"));
        assert_eq!(parse_date("2026-10-28", "MDY").as_deref(), Some("2026-10-28"));
        assert_eq!(parse_date("20261028", "MDY").as_deref(), Some("2026-10-28"));
        assert_eq!(parse_date("30 Oct. 2026", "MDY").as_deref(), Some("2026-10-30"));
        assert_eq!(parse_date("Oct 30, 2026", "MDY").as_deref(), Some("2026-10-30"));
        assert_eq!(parse_date("30 octobre 2026", "MDY").as_deref(), Some("2026-10-30"));
        assert_eq!(parse_date("13/13/2026", "MDY"), None);

        assert_eq!(parse_money("$1,234.56"), Some(1234.56));
        assert_eq!(parse_money("(12.34)"), Some(-12.34));
        assert_eq!(parse_money("12.34-"), Some(-12.34));
        assert_eq!(parse_money("1 234,56 $"), Some(1234.56));
        assert_eq!(parse_money("-54,20"), Some(-54.2));
        assert_eq!(parse_money("12.00 CR"), Some(-12.0));
        assert_eq!(parse_money("abc"), None);
    }

    #[test]
    fn parses_all_canadian_bank_formats_and_ofx() {
        let empty = JsonValue::empty_object();

        let p = parse_statement(RBC, "csv38291.csv", &empty);
        assert_eq!(p.get_str("bank"), Some("RBC"));
        assert_eq!(p.get_array("rows").unwrap().len(), 4);
        assert_eq!(out_amounts(&p), vec![4.25, 350.0, 62.18]);
        assert_eq!(p.get_array("rows").unwrap()[0].get_str("merchant"), Some("Tim Hortons"));
        assert_eq!(p.get_array("rows").unwrap()[1].get_str("direction"), Some("in"));

        let p = parse_statement(TD, "accountactivity.csv", &empty);
        assert_eq!(p.get_str("bank"), Some("TD"));
        assert_eq!(out_amounts(&p), vec![4.25, 3.3, 200.0, 4.25]);
        assert_eq!(
            p.get_array("rows").unwrap().iter().find(|r| r.get_str("merchant") == Some("Amazon")).unwrap().get_str("direction"),
            Some("in")
        );

        let p = parse_statement(AMEX, "Summary.csv", &empty);
        assert_eq!(p.get_str("bank"), Some("Amex"));
        assert_eq!(p.get_f64("expenseSignInferred"), Some(1.0));
        assert_eq!(out_amounts(&p), vec![32.4, 16.49]);

        let p = parse_statement(CAPITAL_ONE, "", &empty);
        assert_eq!(p.get_str("bank"), Some("Capital One"));
        let r0 = &p.get_array("rows").unwrap()[0];
        assert_eq!(r0.get_num("amount"), 45.0);
        assert_eq!(r0.get_str("direction"), Some("out"));
        assert_eq!(r0.get_str("bankCategory"), Some("Gas/Automotive"));
        assert_eq!(r0.get_str("merchant"), Some("Shell"));

        let p = parse_statement(TANGERINE, "", &empty);
        assert_eq!(p.get_str("bank"), Some("Tangerine"));
        let farm = p.get_array("rows").unwrap().iter().find(|r| r.get_str("raw").unwrap().contains("FARM BOY")).unwrap();
        assert_eq!(farm.get_str("direction"), Some("out"));
        assert_eq!(farm.get_num("amount"), 41.1);

        let p = parse_statement(CIBC, "cibc.csv", &empty);
        assert_eq!(out_amounts(&p), vec![11.99, 38.45]);

        let p = parse_statement(BMO, "", &empty);
        assert_eq!(p.get_str("bank"), Some("BMO Mastercard"));
        let bmo_dates: Vec<&str> = p.get_array("rows").unwrap().iter().map(|r| r.get_str("date").unwrap()).collect();
        assert_eq!(bmo_dates, vec!["2026-10-30", "2026-10-29", "2026-10-28"]);
        assert_eq!(out_amounts(&p), vec![23.1, 8.75]);

        let p = parse_statement(FRENCH_DMY, "", &empty);
        assert_eq!(p.get_str("dateOrder"), Some("DMY"));
        let r0 = &p.get_array("rows").unwrap()[0];
        assert_eq!(r0.get_str("date"), Some("2026-10-30"));
        assert_eq!(r0.get_num("amount"), 54.2);

        let p = parse_statement(OFX, "statement.qfx", &empty);
        assert_eq!(p.get_str("format"), Some("OFX"));
        assert_eq!(p.get_str("bank"), Some("Scotiabank"));
        assert_eq!(p.get_bool("isCard"), true);
        assert_eq!(suggest_account_label(&p, "statement.qfx"), "Scotiabank card");
        let r0 = &p.get_array("rows").unwrap()[0];
        assert_eq!(r0.get_num("amount"), 18.75);
        assert_eq!(r0.get_str("fitId"), Some("A1"));

        let flipped = parse_statement(AMEX, "a.csv", &JsonObj::new().field("flip", true).build());
        let nf = flipped.get_array("rows").unwrap().iter().find(|r| r.get_str("raw").unwrap().starts_with("NETFLIX")).unwrap();
        assert_eq!(nf.get_str("direction"), Some("in"));

        let bad = parse_statement("hello,world\nfoo,bar", "", &empty);
        assert!(bad.get_str("error").is_some());
    }

    #[test]
    fn neo_bmo_wealthsimple_and_cross_account_pairing() {
        let empty = JsonValue::empty_object();
        let now_ms = dates::date_from_day_key("2026-11-01") + 8.0 * 3_600_000.0;

        // Neo
        let neo_p = parse_statement(NEO, "NeoWorldMastercard__2026-08-01_2026-11-01.csv", &empty);
        assert_eq!(suggest_account_label(&neo_p, "NeoWorldMastercard__2026-08-01_2026-11-01.csv"), "Neo Mastercard");
        assert_eq!(neo_p.get_f64("declined"), Some(1.0));
        assert_eq!(neo_p.get_array("rows").unwrap().len(), 5);

        // BMO bank
        let bmo_p = parse_statement(BMO_BANK, "bmochequingsaving.csv", &empty);
        assert_eq!(bmo_p.get_array("rows").unwrap().len(), 9);
        let bmo_file = JsonObj::new()
            .field("id", "bmoBank")
            .field("account", suggest_account_label(&bmo_p, "bmochequingsaving.csv"))
            .field("parsed", bmo_p.clone())
            .build();
        let st = state_with("Sam Tester", "2026-10-25", vec![], vec![]);
        let items = build_review(&[bmo_file.clone()], &st, now_ms);
        let by = |needle: &str| items.iter().find(|i| i.get_str("raw").unwrap().contains(needle)).unwrap();
        assert_eq!(by("TF 0000#1111").get_str("reason"), Some("Transfer between your accounts"));
        assert_eq!(by("TF 0000000000000001234").get_str("reason"), Some("Card payment"));
        assert_eq!(by("[CW]NEO").get_str("reason"), Some("Card payment"));
        assert_eq!(by("TFSA").get_str("reason"), Some("Transfer between your accounts"));
        assert_eq!(by("SAM TESTER").get_str("reason"), Some("E-transfer to/from yourself"));
        assert_eq!(by("JANE LANDLORD").get_str("merchant"), Some("E-Transfer to Jane Landlord"));
        assert_eq!(by("BELL").get_str("merchant"), Some("Bell"));
        assert_eq!(by("[IN]").get_str("categoryId"), Some("income"));

        // BMO card
        let bmo_card_p = parse_statement(BMO_CARD, "bmocreditaug.csv", &empty);
        let card_file = JsonObj::new().field("id", "bmoCard").field("account", "BMO Mastercard").field("parsed", bmo_card_p).build();
        let card_items = build_review(&[card_file], &st, now_ms);
        assert_eq!(card_items.iter().find(|i| i.get_num("amount") == 315.95).unwrap().get_str("categoryId"), Some("s"));
        assert_eq!(card_items.iter().find(|i| i.get_num("amount") == 400.0).unwrap().get_str("reason"), Some("Card payment"));
        assert_eq!(card_items.iter().find(|i| i.get_num("amount") == 101.69).unwrap().get_str("kind"), Some("refund"));

        // Wealthsimple + BMO cross-account pairing (even without owner name!)
        let ws_p = parse_statement(WEALTHSIMPLE, "activities-export-2026-11-01wealthsimple.csv", &empty);
        assert_eq!(ws_p.get_array("rows").unwrap().len(), 5);
        let ws_file = JsonObj::new().field("id", "ws").field("account", "Wealthsimple").field("parsed", ws_p).build();
        let st_anon = state_with("", "2026-10-25", vec![], vec![]);
        let paired = build_review(&[ws_file, bmo_file], &st_anon, now_ms);
        let ws_500 = paired.iter().find(|i| i.get_str("account") == Some("Wealthsimple") && i.get_num("amount") == 500.0).unwrap();
        assert_eq!(ws_500.get_str("status"), Some("skipped"));
        assert_eq!(ws_500.get_str("reason"), Some("Transfer between your accounts"));
        let bmo_sam = paired.iter().find(|i| i.get_str("raw").unwrap().contains("SAM TESTER")).unwrap();
        assert_eq!(bmo_sam.get_str("status"), Some("skipped"));
    }

    #[test]
    fn self_transfer_and_long_number_masking() {
        assert!(is_self_transfer("[CW]INTERAC ETRNSFR SENT SAM WEALTHSIMPLE", "Sam"));
        assert!(is_self_transfer("INTERAC E-TRANSFER SEND Sam Tester", "Sam Tester"));
        assert!(!is_self_transfer("INTERAC ETRNSFR SENT JOHN SMITH", "Sam Tester"));
        assert!(!is_self_transfer("SAM COFFEE", "Sam"));
        assert_eq!(mask_long_numbers("ACCT 1234567890 TEST"), "ACCT \u{2022}\u{2022}90 TEST");
        assert_eq!(classify_description("PAYMENT THANK YOU/PAIEMENT MERCI"), Some("card-payment"));
        assert_eq!(classify_description("TD VISA PREAUTH PYMT"), Some("card-payment"));
        assert_eq!(classify_description("TRSF FROM/DE ACCT/CPT 1234"), Some("card-payment"));
        assert_eq!(classify_description("INTERAC E-TRANSFER TO J SMITH"), None);
        assert_eq!(classify_description("WWW TRF DDA - 1234"), Some("transfer"));
    }

    #[test]
    fn budget_suggestions_and_skip_rules() {
        let empty = JsonValue::empty_object();
        let now_ms = dates::date_from_day_key("2026-11-01") + 8.0 * 3_600_000.0;
        let neo_f = JsonObj::new()
            .field("id", "neo")
            .field("account", "Neo Mastercard")
            .field("parsed", parse_statement(NEO, "neo.csv", &empty))
            .build();
        let ws_f = JsonObj::new()
            .field("id", "ws")
            .field("account", "Wealthsimple")
            .field("parsed", parse_statement(WEALTHSIMPLE, "ws.csv", &empty))
            .build();
        let only_grocery = JsonObj::new()
            .field("categories", JsonValue::Array(vec![sample_categories()[0].clone()]))
            .field("transactions", JsonValue::Array(vec![]))
            .field("importRules", JsonValue::Array(vec![]))
            .field("cycleStartDate", dates::format_iso_utc(now_ms))
            .build();
        let rev = build_review(&[neo_f, ws_f], &only_grocery, now_ms);
        let ideas = suggest_budgets(&rev, only_grocery.get_array("categories").unwrap());
        let names: Vec<&str> = ideas.iter().map(|i| i.get_str("name").unwrap()).collect();
        assert!(names.contains(&"Eating out"));
        assert!(names.contains(&"Bank fees"));
        assert!(ideas.iter().all(|i| i.get_num("limit") >= 5.0));

        // Skip rule + learned rule
        let mut rules = learn_rule(&[], &merchant_key("NETFLIX.COM"), Some("f"), "categorize", now_ms);
        rules = learn_rule(&rules, &merchant_key("UBER EATS"), None, "skip", now_ms);
        let st = state_with("", "2026-10-25", rules, vec![]);
        let amex_f = JsonObj::new().field("id", "amex").field("account", "Amex").field("parsed", parse_statement(AMEX, "amex.csv", &empty)).build();
        let amex_rev = build_review(&[amex_f], &st, now_ms);
        assert_eq!(amex_rev.iter().find(|i| i.get_str("raw").unwrap().starts_with("NETFLIX")).unwrap().get_str("categoryId"), Some("f"));
        assert_eq!(amex_rev.iter().find(|i| i.get_num("amount") == 32.4).unwrap().get_str("reason"), Some("Your rule: always skip"));
    }

    #[test]
    fn speed_test_5000_row_csv() {
        let mut csv = String::with_capacity(5000 * 64);
        csv.push_str("Transaction Date,Posted Date,Description,Category,Amount\n");
        let merchants = [
            "POS PURCHASE LOBLAWS 1029 TORONTO ON",
            "TIM HORTONS #1234 TORONTO ON",
            "UBER EATS HELP.UBER.COM",
            "SHELL C12345 TORONTO ON",
            "AMAZON.CA* 5N2WZ0251 VANCOUVER BC",
            "NETFLIX.COM 866-579-7172",
            "PRESTO FARE/ABCD1234",
            "SQ *PILOT COFFEE ROASTE",
            "PAYMENT RECEIVED - THANK YOU",
            "INTERAC E-TRANSFER TO J SMITH",
        ];
        for i in 0..5000 {
            let day = (i % 28) + 1;
            let month = ((i / 28) % 10) + 1;
            let m = merchants[i % merchants.len()];
            let amt = -((i % 97) as f64 + 1.25);
            csv.push_str(&format!("2026-{:02}-{:02},2026-{:02}-{:02},{},,{:.2}\n", month, day, month, day, m, amt));
        }

        let t0 = Instant::now();
        let parsed = parse_statement(&csv, "big.csv", &JsonValue::empty_object());
        let parse_ms = t0.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(parsed.get_array("rows").unwrap().len(), 5000);

        let st = state_with("Sam Tester", "2026-10-25", vec![], vec![]);
        let now_ms = dates::date_from_day_key("2026-11-01");
        let file = JsonObj::new().field("id", "big").field("account", "Card").field("parsed", parsed).build();
        let t1 = Instant::now();
        let review = build_review(&[file], &st, now_ms);
        let review_ms = t1.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(review.len(), 5000);
        // Debug build should easily run in < 500ms; release is single-digit ms.
        assert!(parse_ms < 5000.0 && review_ms < 5000.0, "parse={parse_ms:.1}ms review={review_ms:.1}ms");
    }
}
