//! Merchant clean-up, stable merchant keys, concept/category matching, and
//! learned categorization rules. Zero-dependency, allocation-conscious, panic-free
//! port of `app/src/lib/merchants.js`.

use std::collections::HashMap;

use crate::dates;
use crate::host;
use crate::json::{JsonObj, JsonValue};

// ---- Helper predicates matching JS regex classes ----

#[inline]
fn is_js_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

#[inline]
fn is_ascii_alnum_upper(b: u8) -> bool {
    b.is_ascii_uppercase() || b.is_ascii_digit()
}

/// True when there is a JS `\b` word boundary at byte offset `idx` in `bytes`.
/// Note: non-ASCII UTF-8 bytes are non-word characters in JS ASCII `\w`, which
/// matches `!is_js_word(b)`.
#[inline]
fn is_word_boundary(bytes: &[u8], idx: usize) -> bool {
    let prev = if idx > 0 { is_js_word(bytes[idx - 1]) } else { false };
    let curr = if idx < bytes.len() { is_js_word(bytes[idx]) } else { false };
    prev != curr
}

/// Collapse all Unicode whitespace runs to a single ASCII `' '` and trim.
pub(crate) fn collapse_ws_trim(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_ws = true;
    for ch in s.chars() {
        if ch.is_whitespace() {
            if !in_ws {
                out.push(' ');
                in_ws = true;
            }
        } else {
            out.push(ch);
            in_ws = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

/// Collapse all Unicode whitespace runs to a single `' '` (without trimming outer).
fn collapse_ws_keep_outer(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_ws = false;
    for ch in s.chars() {
        if ch.is_whitespace() {
            if !in_ws {
                out.push(' ');
                in_ws = true;
            }
        } else {
            out.push(ch);
            in_ws = false;
        }
    }
    out
}

// ---- Provinces, city prefixes, generic & unlearnable descriptors ----

fn is_province(w: &str) -> bool {
    matches!(
        w,
        "ON" | "QC"
            | "BC"
            | "AB"
            | "MB"
            | "SK"
            | "NS"
            | "NB"
            | "NL"
            | "PE"
            | "PEI"
            | "YT"
            | "NT"
            | "NU"
            | "CA"
            | "CAN"
            | "CANADA"
            | "US"
            | "USA"
    )
}

fn is_city_prefix(w: &str) -> bool {
    matches!(
        w,
        "NORTH"
            | "SOUTH"
            | "EAST"
            | "WEST"
            | "ST"
            | "STE"
            | "SAINT"
            | "SAINTE"
            | "NEW"
            | "PORT"
            | "FORT"
            | "RICHMOND"
            | "NIAGARA"
            | "THUNDER"
            | "RED"
            | "SAULT"
            | "PRINCE"
            | "MONT"
            | "POINTE"
            | "LA"
            | "LE"
            | "GRANDE"
            | "SHERWOOD"
            | "STONEY"
            | "WHITE"
            | "MAPLE"
            | "DEEP"
            | "ELLIOT"
            | "BLUE"
            | "SPRUCE"
            | "MEDICINE"
            | "CAPE"
            | "GRAND"
    )
}

fn generic_label(code: &str) -> Option<&'static str> {
    match code {
        "SPEND" => Some("Card purchase"),
        "IN" => Some("Interest"),
        "INTEREST" => Some("Interest"),
        "SC" => Some("Service charge"),
        _ => None,
    }
}

fn is_unlearnable(key: &str) -> bool {
    matches!(
        key,
        "CARD PURCHASE"
            | "PURCHASE"
            | "DEBIT"
            | "CREDIT"
            | "WITHDRAWAL"
            | "DEPOSIT"
            | "PAYMENT"
            | "TRANSFER"
            | "INTEREST"
            | "POS"
            | "ATM"
            | "FEE"
            | "SERVICE CHARGE"
            | "E TRANSFER"
            | "E TRANSFER TO"
            | "E TRANSFER FROM"
            | "MISC"
            | "OTHER"
    )
}

fn is_wordish(w: &str) -> bool {
    let bytes = w.as_bytes();
    if bytes.is_empty() || !bytes[0].is_ascii_uppercase() {
        return false;
    }
    bytes
        .iter()
        .all(|&b| b.is_ascii_uppercase() || b == b'\'' || b == b'-')
}

// ---- Prefix stripping ----

#[inline]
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

#[inline]
fn consume_ws_sep_ws(s: &str, mut i: usize) -> usize {
    i = skip_ws(s, i);
    if let Some(&b) = s.as_bytes().get(i) {
        if b == b'-' || b == b':' || b == b'#' {
            i += 1;
        }
    }
    skip_ws(s, i)
}

/// Prefix rule 1:
/// `^(?:POS|OPOS|IDP|INTERAC|VISA DEBIT|DEBIT CARD|MASTERCARD DEBIT|CONTACTLESS|APPLE PAY|GOOGLE PAY|E-?COMMERCE)\s+(?:PURCHASE|PUR|RETAIL PURCHASE|PMT|PAYMENT)?\s*[-:#]?\s*`
fn strip_prefix_1(s: &str) -> &str {
    const HEADS: &[&str] = &[
        "POS",
        "OPOS",
        "IDP",
        "INTERAC",
        "VISA DEBIT",
        "DEBIT CARD",
        "MASTERCARD DEBIT",
        "CONTACTLESS",
        "APPLE PAY",
        "GOOGLE PAY",
        "E-COMMERCE",
        "ECOMMERCE",
    ];
    const TAILS: &[&str] = &["PURCHASE", "PUR", "RETAIL PURCHASE", "PMT", "PAYMENT"];
    for head in HEADS {
        if let Some(rest_start) = s.strip_prefix(head).map(|_| head.len()) {
            let after_ws = skip_ws(s, rest_start);
            if after_ws > rest_start {
                let mut pos = after_ws;
                for tail in TAILS {
                    if s[pos..].starts_with(tail) {
                        pos += tail.len();
                        break;
                    }
                }
                pos = consume_ws_sep_ws(s, pos);
                return &s[pos..];
            }
        }
    }
    s
}

/// Prefix rule 2:
/// `^(?:PURCHASE|RETAIL PURCHASE|POINT OF SALE|ACHAT|PAIEMENT DIRECT|ACHAT PAR CARTE)\s*[-:#]?\s*`
fn strip_prefix_2(s: &str) -> &str {
    const HEADS: &[&str] = &[
        "PURCHASE",
        "RETAIL PURCHASE",
        "POINT OF SALE",
        "ACHAT PAR CARTE",
        "ACHAT",
        "PAIEMENT DIRECT",
    ];
    for head in HEADS {
        if s.starts_with(head) {
            let pos = consume_ws_sep_ws(s, head.len());
            return &s[pos..];
        }
    }
    s
}

/// Prefix rule 3:
/// `^(?:SQ|TST|SP|PY|PP|DD|PAYPAL|IZ|ZETTLE|CLV|CKE|SUMUP|HLU|HELCIM|WPY|BT|ZEFFY|MOL)\s*[*/]\s*`
fn strip_prefix_3(s: &str) -> &str {
    const HEADS: &[&str] = &[
        "SQ", "TST", "SP", "PY", "PP", "DD", "PAYPAL", "IZ", "ZETTLE", "CLV", "CKE", "SUMUP",
        "HLU", "HELCIM", "WPY", "BT", "ZEFFY", "MOL",
    ];
    let bytes = s.as_bytes();
    for head in HEADS {
        if s.starts_with(head) {
            let i = skip_ws(s, head.len());
            if let Some(&b) = bytes.get(i) {
                if b == b'*' || b == b'/' {
                    let pos = skip_ws(s, i + 1);
                    return &s[pos..];
                }
            }
        }
    }
    s
}

/// Prefix rule 4:
/// `^(?:FPOS|C-IDP PURCHASE-\d+|WWW|PRE-?AUTH(?:ORIZED)?(?:\s+DEBIT)?|PAP)\s*[-:#]?\s*`
fn strip_prefix_4(s: &str) -> &str {
    let bytes = s.as_bytes();
    let matched_end = if s.starts_with("FPOS") {
        Some(4)
    } else if s.starts_with("C-IDP PURCHASE-") {
        let mut i = "C-IDP PURCHASE-".len();
        let start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i > start { Some(i) } else { None }
    } else if s.starts_with("WWW") {
        Some(3)
    } else if s.starts_with("PRE") {
        let mut i = 3;
        if bytes.get(i) == Some(&b'-') {
            i += 1;
        }
        if s[i..].starts_with("AUTH") {
            i += 4;
            if s[i..].starts_with("ORIZED") {
                i += 6;
            }
            let ws_end = skip_ws(s, i);
            if ws_end > i && s[ws_end..].starts_with("DEBIT") {
                i = ws_end + 5;
            }
            Some(i)
        } else {
            None
        }
    } else if s.starts_with("PAP") {
        Some(3)
    } else {
        None
    };

    if let Some(end) = matched_end {
        let pos = consume_ws_sep_ws(s, end);
        &s[pos..]
    } else {
        s
    }
}

// ---- Token stripping helpers ----

/// Replace any match of `matcher(s, start) -> Option<end>` with `' '`, allocating
/// only when at least one match is actually found.
fn replace_matches_with_space_cow<'a, F>(s: &'a str, mut matcher: F) -> std::borrow::Cow<'a, str>
where
    F: FnMut(&str, usize) -> Option<usize>,
{
    let bytes = s.as_bytes();
    let mut out: Option<String> = None;
    let mut i = 0;
    let mut last = 0;
    while i < bytes.len() {
        if let Some(end) = matcher(s, i) {
            if end > i {
                let buf = out.get_or_insert_with(|| String::with_capacity(s.len()));
                buf.push_str(&s[last..i]);
                buf.push(' ');
                i = end;
                last = end;
                continue;
            }
        }
        let step = if bytes[i] < 0x80 {
            1
        } else {
            s[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1)
        };
        i += step;
    }
    match out {
        Some(mut buf) => {
            buf.push_str(&s[last..]);
            std::borrow::Cow::Owned(buf)
        }
        None => std::borrow::Cow::Borrowed(s),
    }
}

fn replace_matches_with_space<F>(s: &str, matcher: F) -> String
where
    F: FnMut(&str, usize) -> Option<usize>,
{
    replace_matches_with_space_cow(s, matcher).into_owned()
}

/// 1. `\b(?:X{2,}|\*{2,})\d{2,4}\b`
fn match_masked_card(s: &str, i: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    if !is_word_boundary(bytes, i) {
        return None;
    }
    let ch = *bytes.get(i)?;
    if ch != b'X' && ch != b'*' {
        return None;
    }
    let mut j = i;
    while j < bytes.len() && bytes[j] == ch {
        j += 1;
    }
    if j - i < 2 {
        return None;
    }
    let d_start = j;
    while j < bytes.len() && bytes[j].is_ascii_digit() && j - d_start < 4 {
        j += 1;
    }
    let d_len = j - d_start;
    if !(2..=4).contains(&d_len) {
        return None;
    }
    if is_word_boundary(bytes, j) { Some(j) } else { None }
}

/// 2. `\*[A-Z0-9]{6,}\b`
fn match_star_ref(s: &str, i: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    if bytes.get(i) != Some(&b'*') {
        return None;
    }
    let mut j = i + 1;
    while j < bytes.len() && is_ascii_alnum_upper(bytes[j]) {
        j += 1;
    }
    if j - (i + 1) >= 6 && is_word_boundary(bytes, j) {
        Some(j)
    } else {
        None
    }
}

/// 3. `\b\d{6,}\b`
fn match_long_digits(s: &str, i: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    if !bytes.get(i).is_some_and(|b| b.is_ascii_digit()) || !is_word_boundary(bytes, i) {
        return None;
    }
    let mut j = i;
    while j < bytes.len() && bytes[j].is_ascii_digit() {
        j += 1;
    }
    if j - i >= 6 && is_word_boundary(bytes, j) {
        Some(j)
    } else {
        None
    }
}

/// 4. `\b\d+\.\d{2}\b`
fn match_echoed_amount(s: &str, i: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    if !bytes.get(i).is_some_and(|b| b.is_ascii_digit()) || !is_word_boundary(bytes, i) {
        return None;
    }
    let mut j = i;
    while j < bytes.len() && bytes[j].is_ascii_digit() {
        j += 1;
    }
    if bytes.get(j) != Some(&b'.') {
        return None;
    }
    j += 1;
    if j + 2 <= bytes.len()
        && bytes[j].is_ascii_digit()
        && bytes[j + 1].is_ascii_digit()
        && is_word_boundary(bytes, j + 2)
    {
        Some(j + 2)
    } else {
        None
    }
}

/// 5. `\b[A-Z]{1,2}\d{4,}\b`
fn match_terminal_code(s: &str, i: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    if !bytes.get(i).is_some_and(|b| b.is_ascii_uppercase()) || !is_word_boundary(bytes, i) {
        return None;
    }
    let mut j = i;
    while j < bytes.len() && bytes[j].is_ascii_uppercase() && j - i < 2 {
        j += 1;
    }
    let d_start = j;
    while j < bytes.len() && bytes[j].is_ascii_digit() {
        j += 1;
    }
    if j - d_start >= 4 && is_word_boundary(bytes, j) {
        Some(j)
    } else {
        None
    }
}

/// 6. `\(?\d{3}\)?[- ]?\d{3}[- ]\d{4}\b`
fn match_phone_number(s: &str, i: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut j = i;
    if bytes.get(j) == Some(&b'(') {
        j += 1;
    }
    if j + 3 > bytes.len()
        || !bytes[j].is_ascii_digit()
        || !bytes[j + 1].is_ascii_digit()
        || !bytes[j + 2].is_ascii_digit()
    {
        return None;
    }
    j += 3;
    if bytes.get(j) == Some(&b')') {
        j += 1;
    }
    if matches!(bytes.get(j), Some(b'-' | b' ')) {
        j += 1;
    }
    if j + 3 > bytes.len()
        || !bytes[j].is_ascii_digit()
        || !bytes[j + 1].is_ascii_digit()
        || !bytes[j + 2].is_ascii_digit()
    {
        return None;
    }
    j += 3;
    if !matches!(bytes.get(j), Some(b'-' | b' ')) {
        return None;
    }
    j += 1;
    if j + 4 > bytes.len()
        || !bytes[j].is_ascii_digit()
        || !bytes[j + 1].is_ascii_digit()
        || !bytes[j + 2].is_ascii_digit()
        || !bytes[j + 3].is_ascii_digit()
    {
        return None;
    }
    j += 4;
    if is_word_boundary(bytes, j) { Some(j) } else { None }
}

/// 7. `#\s?\d+\b`
fn match_hash_store_num(s: &str, i: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    if bytes.get(i) != Some(&b'#') {
        return None;
    }
    let mut j = i + 1;
    if j < bytes.len() {
        if bytes[j].is_ascii_whitespace() {
            j += 1;
        } else if bytes[j] >= 0x80 {
            if let Some(ch) = s[j..].chars().next() {
                if ch.is_whitespace() {
                    j += ch.len_utf8();
                }
            }
        }
    }
    let d_start = j;
    while j < bytes.len() && bytes[j].is_ascii_digit() {
        j += 1;
    }
    if j > d_start && is_word_boundary(bytes, j) {
        Some(j)
    } else {
        None
    }
}

/// 8. `\b(?:STORE|STR|LOC|UNIT)\s?\d+\b`
fn match_store_word_num(s: &str, i: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    if !is_word_boundary(bytes, i) {
        return None;
    }
    let kw_len = if s[i..].starts_with("STORE") {
        5
    } else if s[i..].starts_with("STR") || s[i..].starts_with("LOC") {
        3
    } else if s[i..].starts_with("UNIT") {
        4
    } else {
        return None;
    };
    let mut j = i + kw_len;
    if j < bytes.len() {
        if bytes[j].is_ascii_whitespace() {
            j += 1;
        } else if bytes[j] >= 0x80 {
            if let Some(ch) = s[j..].chars().next() {
                if ch.is_whitespace() {
                    j += ch.len_utf8();
                }
            }
        }
    }
    let d_start = j;
    while j < bytes.len() && bytes[j].is_ascii_digit() {
        j += 1;
    }
    if j > d_start && is_word_boundary(bytes, j) {
        Some(j)
    } else {
        None
    }
}

/// `\b(?=[A-Z0-9]*\d)[A-Z0-9]{10,}\b` (for e-transfer reference codes)
fn match_etransfer_ref(s: &str, i: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    if !bytes.get(i).is_some_and(|&b| is_ascii_alnum_upper(b)) || !is_word_boundary(bytes, i) {
        return None;
    }
    let mut j = i;
    let mut has_digit = false;
    while j < bytes.len() && is_ascii_alnum_upper(bytes[j]) {
        if bytes[j].is_ascii_digit() {
            has_digit = true;
        }
        j += 1;
    }
    if has_digit && j - i >= 10 && is_word_boundary(bytes, j) {
        Some(j)
    } else {
        None
    }
}

// ---- Alias matching (exact order from merchants.js) ----

#[inline]
fn starts_with_word(s: &str, prefix: &str) -> bool {
    s.starts_with(prefix) && is_word_boundary(s.as_bytes(), prefix.len())
}

#[inline]
fn starts_with_ws_then(s: &str, a: &str, b: &str) -> bool {
    if let Some(rest) = s.strip_prefix(a) {
        let i = skip_ws(rest, 0);
        rest[i..].starts_with(b)
    } else {
        false
    }
}

fn contains_uber_eats(s: &str) -> bool {
    if s.contains("UBEREATS") {
        return true;
    }
    let mut offset = 0;
    while let Some(pos) = s[offset..].find("UBER") {
        let mut i = offset + pos + 4;
        i = skip_ws(s, i);
        if s.as_bytes().get(i) == Some(&b'*') {
            i += 1;
        }
        i = skip_ws(s, i);
        if s[i..].starts_with("EATS") {
            return true;
        }
        offset += pos + 1;
    }
    false
}

fn match_alias(s: &str) -> Option<&'static str> {
    let bytes = s.as_bytes();
    // 1 & 2: AMZN / AMAZON
    if starts_with_word(s, "AMZN") || starts_with_word(s, "AMAZON") {
        if !s.contains("PRIME") {
            return Some("Amazon");
        }
    }
    if (s.starts_with("AMZN") || s.starts_with("AMAZON")) && s.contains("PRIME") {
        return Some("Amazon Prime");
    }
    // 3: UBER * EATS | UBEREATS
    if contains_uber_eats(s) {
        return Some("Uber Eats");
    }
    // 4-5: UBER, LYFT
    if starts_with_word(s, "UBER") {
        return Some("Uber");
    }
    if starts_with_word(s, "LYFT") {
        return Some("Lyft");
    }
    // 6: ^APPLE\.?COM\/?BILL|^APPLE\.COM\b|^ITUNES
    if s.starts_with("APPLE") {
        let mut i = 5;
        if bytes.get(i) == Some(&b'.') {
            i += 1;
        }
        if s[i..].starts_with("COM") {
            let j = i + 3;
            let k = if bytes.get(j) == Some(&b'/') { j + 1 } else { j };
            if s[k..].starts_with("BILL") {
                return Some("Apple");
            }
        }
        if starts_with_word(s, "APPLE.COM") {
            return Some("Apple");
        }
    }
    if s.starts_with("ITUNES") {
        return Some("Apple");
    }
    // 7: ^GOOGLE\s*\*?\s*(YOUTUBE|YT)
    if s.starts_with("GOOGLE") {
        let mut i = skip_ws(s, 6);
        if bytes.get(i) == Some(&b'*') {
            i = skip_ws(s, i + 1);
        }
        if s[i..].starts_with("YOUTUBE") || s[i..].starts_with("YT") {
            return Some("YouTube");
        }
    }
    // 8: ^GOOGLE\b
    if starts_with_word(s, "GOOGLE") {
        return Some("Google");
    }
    // 9-11
    if s.starts_with("NETFLIX") {
        return Some("Netflix");
    }
    if s.starts_with("SPOTIFY") {
        return Some("Spotify");
    }
    if s.starts_with("DISNEY") {
        return Some("Disney+");
    }
    // 12: ^TIM\s*HORTON
    if starts_with_ws_then(s, "TIM", "HORTON") {
        return Some("Tim Hortons");
    }
    // 13-14
    if s.starts_with("STARBUCKS") {
        return Some("Starbucks");
    }
    if s.starts_with("MCDONALD") {
        return Some("McDonald's");
    }
    // 15: ^A\s?&\s?W\b
    if bytes.first() == Some(&b'A') {
        let mut i = 1;
        if bytes.get(i).is_some_and(|b| b.is_ascii_whitespace()) {
            i += 1;
        }
        if bytes.get(i) == Some(&b'&') {
            i += 1;
            if bytes.get(i).is_some_and(|b| b.is_ascii_whitespace()) {
                i += 1;
            }
            if bytes.get(i) == Some(&b'W') && is_word_boundary(bytes, i + 1) {
                return Some("A&W");
            }
        }
    }
    // 16: /PRESTO/
    if s.contains("PRESTO") {
        return Some("PRESTO");
    }
    // 17-20
    if s.starts_with("LCBO") {
        return Some("LCBO");
    }
    if starts_with_ws_then(s, "SHOPPERS", "DRUG") {
        return Some("Shoppers Drug Mart");
    }
    if starts_with_ws_then(s, "COSTCO", "GAS") {
        return Some("Costco Gas");
    }
    if s.starts_with("COSTCO") {
        return Some("Costco");
    }
    // 21: ^DOORDASH|^DD\s*[*/]?\s*DOORDASH
    if s.starts_with("DOORDASH") {
        return Some("DoorDash");
    }
    if s.starts_with("DD") {
        let mut i = skip_ws(s, 2);
        if matches!(bytes.get(i), Some(b'*' | b'/')) {
            i = skip_ws(s, i + 1);
        }
        if s[i..].starts_with("DOORDASH") {
            return Some("DoorDash");
        }
    }
    // 22-25
    if s.starts_with("METROLINX") || s.starts_with("GO TRANSIT") {
        return Some("GO Transit");
    }
    if s.starts_with("HELLOFRESH") {
        return Some("HelloFresh");
    }
    if s.starts_with("ALIEXPRESS") {
        return Some("AliExpress");
    }
    if s.starts_with("REMITLY") {
        return Some("Remitly");
    }
    // 26: /GST\/TPS|GST CREDIT|GST\/HST/
    if s.contains("GST/TPS") || s.contains("GST CREDIT") || s.contains("GST/HST") {
        return Some("GST/HST credit");
    }
    // 27: /^CANADA\s+PRO\b|^EFT CREDIT CANADA$/
    if s.starts_with("CANADA") {
        let i = skip_ws(s, 6);
        if i > 6 && starts_with_word(&s[i..], "PRO") {
            return Some("Government of Canada");
        }
    }
    if s == "EFT CREDIT CANADA" {
        return Some("Government of Canada");
    }
    // 28: ^CINEPLEX
    if s.starts_with("CINEPLEX") {
        return Some("Cineplex");
    }
    // 29: ^SKIP\s*THE\s*DISHES|^SKIPTHEDISHES
    if s.starts_with("SKIPTHEDISHES") {
        return Some("SkipTheDishes");
    }
    if s.starts_with("SKIP") {
        let i = skip_ws(s, 4);
        if s[i..].starts_with("THE") {
            let j = skip_ws(s, i + 3);
            if s[j..].starts_with("DISHES") {
                return Some("SkipTheDishes");
            }
        }
    }
    // 30: ^WAL-?MART|^WALMART
    if s.starts_with("WALMART") || s.starts_with("WAL-MART") {
        return Some("Walmart");
    }
    // 31-32: CANADIAN TIRE GAS / CANADIAN TIRE
    if s.starts_with("CANADIAN TIRE GAS") || s.starts_with("CDN TIRE GAS") {
        return Some("Canadian Tire Gas");
    }
    if s.starts_with("CANADIAN TIRE") || s.starts_with("CDN TIRE") {
        return Some("Canadian Tire");
    }
    // 33-41
    if s.starts_with("DOLLARAMA") {
        return Some("Dollarama");
    }
    if starts_with_ws_then(s, "NO", "FRILLS") {
        return Some("No Frills");
    }
    if s.starts_with("LOBLAW") {
        return Some("Loblaws");
    }
    if s.starts_with("REAL CDN SUPERSTORE") || s.starts_with("SUPERSTORE") {
        return Some("Superstore");
    }
    if starts_with_ws_then(s, "FARM", "BOY") {
        return Some("Farm Boy");
    }
    if starts_with_ws_then(s, "FOOD", "BASICS") {
        return Some("Food Basics");
    }
    if s.starts_with("SOBEYS") {
        return Some("Sobeys");
    }
    if starts_with_word(s, "METRO") {
        return Some("Metro");
    }
    if s.starts_with("ROGERS") {
        return Some("Rogers");
    }
    // 42: /^BELL\s*(CANADA|MOBILITY|MTS)?\b/
    if s.starts_with("BELL") {
        if is_word_boundary(bytes, 4) {
            return Some("Bell");
        }
        let i = skip_ws(s, 4);
        for suffix in ["CANADA", "MOBILITY", "MTS"] {
            if starts_with_word(&s[i..], suffix) {
                return Some("Bell");
            }
        }
    }
    // 43-45
    if s.starts_with("TELUS") {
        return Some("Telus");
    }
    if s.starts_with("FIDO") {
        return Some("Fido");
    }
    if s.starts_with("KOODO") {
        return Some("Koodo");
    }
    // 46: ^PETRO-?\s?CAN
    if s.starts_with("PETRO") {
        let mut i = 5;
        if bytes.get(i) == Some(&b'-') {
            i += 1;
        }
        if bytes.get(i).is_some_and(|b| b.is_ascii_whitespace()) {
            i += 1;
        }
        if s[i..].starts_with("CAN") {
            return Some("Petro-Canada");
        }
    }
    // 47-55
    if s.starts_with("ESSO") {
        return Some("Esso");
    }
    if starts_with_word(s, "SHELL") {
        return Some("Shell");
    }
    if starts_with_ws_then(s, "BEST", "BUY") {
        return Some("Best Buy");
    }
    if s.starts_with("IKEA") {
        return Some("IKEA");
    }
    if s.starts_with("WINNERS") {
        return Some("Winners");
    }
    if starts_with_ws_then(s, "HOME", "DEPOT") {
        return Some("Home Depot");
    }
    if s.starts_with("STAPLES") {
        return Some("Staples");
    }
    if s.starts_with("INDIGO") || s.starts_with("CHAPTERS") {
        return Some("Indigo");
    }
    // 56-65
    if starts_with_ws_then(s, "AIR", "CANADA") {
        return Some("Air Canada");
    }
    if s.starts_with("WESTJET") {
        return Some("WestJet");
    }
    if s.starts_with("AIRBNB") {
        return Some("Airbnb");
    }
    if starts_with_word(s, "TTC") {
        return Some("TTC");
    }
    if s.starts_with("GOODLIFE") {
        return Some("GoodLife Fitness");
    }
    if s.starts_with("OPENAI") || s.starts_with("CHATGPT") {
        return Some("OpenAI");
    }
    if s.starts_with("ANTHROPIC") || s.starts_with("CLAUDE.AI") {
        return Some("Anthropic");
    }
    if s.starts_with("MICROSOFT") || s.starts_with("MSFT") {
        return Some("Microsoft");
    }
    if s.starts_with("STEAM") {
        return Some("Steam");
    }
    if starts_with_word(s, "PAYPAL") {
        return Some("PayPal");
    }
    None
}

// ---- E-Transfer matching ----

/// Finds the end offset of `(?:E-?\s?TRA?NS?FE?R|ETRNSFR|E-TFR)` starting at `i`.
pub(crate) fn match_etransfer_token_at(s: &str, i: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    if bytes.get(i) != Some(&b'E') {
        return None;
    }
    // Try E-?\s?TRA?NS?FE?R first (also covers ETRNSFR)
    {
        let mut j = i + 1;
        if bytes.get(j) == Some(&b'-') {
            j += 1;
        }
        if j < bytes.len() && bytes[j].is_ascii_whitespace() {
            j += 1;
        }
        if bytes.get(j) == Some(&b'T') && bytes.get(j + 1) == Some(&b'R') {
            j += 2;
            if bytes.get(j) == Some(&b'A') {
                j += 1;
            }
            if bytes.get(j) == Some(&b'N') {
                j += 1;
                if bytes.get(j) == Some(&b'S') {
                    j += 1;
                }
                if bytes.get(j) == Some(&b'F') {
                    j += 1;
                    if bytes.get(j) == Some(&b'E') {
                        j += 1;
                    }
                    if bytes.get(j) == Some(&b'R') {
                        return Some(j + 1);
                    }
                }
            }
        }
    }
    if s[i..].starts_with("E-TFR") {
        return Some(i + 5);
    }
    None
}

fn e_transfer_name(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut token_end = None;
    for i in 0..bytes.len() {
        if bytes[i] == b'E' {
            if let Some(end) = match_etransfer_token_at(s, i) {
                token_end = Some(end);
                break;
            }
        }
    }
    let mut pos = token_end?;
    // Optional ® (U+00AE)
    if s[pos..].starts_with('\u{00AE}') {
        pos += '\u{00AE}'.len_utf8();
    }
    pos = skip_ws(s, pos);

    // Optional direction keyword (exact JS alternation order):
    // SENT|SEND|RECVD|RECEIVED|AD RECVD|AUTODEPOSIT|AUTO-DEPOSIT|TO:?|FROM:?|REQUEST
    const DIRS: &[&str] = &[
        "SENT",
        "SEND",
        "RECVD",
        "RECEIVED",
        "AD RECVD",
        "AUTODEPOSIT",
        "AUTO-DEPOSIT",
        "TO:",
        "TO",
        "FROM:",
        "FROM",
        "REQUEST",
    ];
    let mut dir_match: Option<&str> = None;
    for &kw in DIRS {
        if s[pos..].starts_with(kw) {
            dir_match = Some(kw);
            pos += kw.len();
            break;
        }
    }
    pos = skip_ws(s, pos);

    let dir = match dir_match {
        Some(m) if m.contains("SENT") || m.contains("SEND") || m.contains("TO") => "to",
        Some(_) => "from",
        None => "",
    };

    let raw_name = &s[pos..];
    let without_refs = replace_matches_with_space(raw_name, match_etransfer_ref);
    let mut filtered = String::with_capacity(without_refs.len());
    for ch in without_refs.chars() {
        if ch.is_ascii_uppercase() || matches!(ch, '\'' | ' ' | '.' | '&' | '-') {
            filtered.push(ch);
        } else {
            filtered.push(' ');
        }
    }
    let name = collapse_ws_trim(&filtered);

    let title = if name.is_empty() {
        String::new()
    } else {
        let lower = name.to_lowercase();
        let mut out = String::with_capacity(lower.len());
        let mut cap_next = true;
        for ch in lower.chars() {
            if cap_next && ch.is_ascii_lowercase() {
                out.push(ch.to_ascii_uppercase());
                cap_next = false;
            } else {
                out.push(ch);
                cap_next = ch.is_whitespace() || ch == '\'' || ch == '-';
            }
        }
        out
    };

    if title.is_empty() {
        Some(match dir {
            "to" => "E-Transfer sent".to_owned(),
            "from" => "E-Transfer received".to_owned(),
            _ => "E-Transfer".to_owned(),
        })
    } else if dir.is_empty() {
        Some(format!("E-Transfer {}", title))
    } else {
        Some(format!("E-Transfer {} {}", dir, title))
    }
}

// ---- Title casing ----

fn title_case(s: &str) -> String {
    // Pass 1: lowercase, capitalize ASCII [a-z] at start or after [\s/&(-]
    let mut buf: Vec<u8> = if s.is_ascii() {
        let mut v = Vec::with_capacity(s.len());
        let mut cap_next = true;
        for &b in s.as_bytes() {
            let lb = b.to_ascii_lowercase();
            if cap_next && lb.is_ascii_lowercase() {
                v.push(lb.to_ascii_uppercase());
                cap_next = false;
            } else {
                v.push(lb);
                cap_next = lb.is_ascii_whitespace() || matches!(lb, b'/' | b'&' | b'(' | b'-');
            }
        }
        v
    } else {
        let lower = s.to_lowercase();
        let mut out = String::with_capacity(lower.len());
        let mut cap_next = true;
        for ch in lower.chars() {
            if cap_next && ch.is_ascii_lowercase() {
                out.push(ch.to_ascii_uppercase());
                cap_next = false;
            } else {
                out.push(ch);
                cap_next = ch.is_whitespace() || matches!(ch, '/' | '&' | '(' | '-');
            }
        }
        out.into_bytes()
    };

    // Pass 2 (in-place ASCII): uppercase acronyms at word boundaries:
    // Ttc|Lcbo|Hbc|Td|Rbc|Bmo|Cibc|Kfc|Atm|Ups|Dhl|Saq|Ymca|Mec|Ca|Usa
    const ACRONYMS: &[&[u8]] = &[
        b"Ttc", b"Lcbo", b"Hbc", b"Td", b"Rbc", b"Bmo", b"Cibc", b"Kfc", b"Atm", b"Ups", b"Dhl",
        b"Saq", b"Ymca", b"Mec", b"Ca", b"Usa",
    ];
    let n = buf.len();
    let mut i = 0;
    while i < n {
        if buf[i].is_ascii_uppercase() && is_word_boundary(&buf, i) {
            for &acr in ACRONYMS {
                let end = i + acr.len();
                if end <= n && &buf[i..end] == acr && is_word_boundary(&buf, end) {
                    for b in &mut buf[i..end] {
                        b.make_ascii_uppercase();
                    }
                    i = end;
                    break;
                }
            }
        }
        i += 1;
    }

    // Pass 3 (in-place ASCII): lowercase \.(Com|Ca|Net|Org|Io|Co)\b
    if buf.contains(&b'.') {
        const TLDS: &[&[u8]] = &[b"Com", b"Ca", b"Net", b"Org", b"Io", b"Co"];
        let mut i = 0;
        while i < n {
            if buf[i] == b'.' {
                for &tld in TLDS {
                    let end = i + 1 + tld.len();
                    if end <= n && &buf[i + 1..end] == tld && is_word_boundary(&buf, end) {
                        for b in &mut buf[i + 1..end] {
                            b.make_ascii_lowercase();
                        }
                        i = end;
                        break;
                    }
                }
            }
            i += 1;
        }
    }

    // Pass 4 (in-place ASCII): \bMc([a-z]) -> Mc<UPPER>
    if n >= 3 {
        let mut i = 0;
        while i + 2 < n {
            if buf[i] == b'M'
                && buf[i + 1] == b'c'
                && buf[i + 2].is_ascii_lowercase()
                && is_word_boundary(&buf, i)
            {
                buf[i + 2].make_ascii_uppercase();
                i += 3;
                continue;
            }
            i += 1;
        }
    }

    // Safety: all edits only flip ASCII uppercase <-> lowercase on valid UTF-8 bytes.
    String::from_utf8(buf).unwrap_or_default()
}

// ---- Strip leading BMO code `[XX]` and `(EXECUTED AT ...)` ----

pub(crate) fn strip_bmo_code(upper_trimmed: &str) -> &str {
    let b = upper_trimmed.as_bytes();
    if b.len() >= 4
        && b[0] == b'['
        && b[1].is_ascii_uppercase()
        && b[2].is_ascii_uppercase()
        && b[3] == b']'
    {
        upper_trimmed[4..].trim_start()
    } else {
        upper_trimmed
    }
}

fn strip_executed_at(s: &str) -> std::borrow::Cow<'_, str> {
    if let Some(pos) = s.find("(EXECUTED AT ") {
        if let Some(rel_close) = s[pos..].find(')') {
            let mut start = pos;
            while start > 0 {
                let prev_ch = s[..start].chars().next_back();
                if prev_ch.is_some_and(|c| c.is_whitespace()) {
                    start -= prev_ch.unwrap().len_utf8();
                } else {
                    break;
                }
            }
            let end = pos + rel_close + 1;
            let mut out = String::with_capacity(s.len() - (end - start));
            out.push_str(&s[..start]);
            out.push_str(&s[end..]);
            return std::borrow::Cow::Owned(out);
        }
    }
    std::borrow::Cow::Borrowed(s)
}

fn collapse_ws_keep_outer_cow(s: &str) -> std::borrow::Cow<'_, str> {
    let bytes = s.as_bytes();
    let mut prev_space = false;
    let mut needs_collapse = false;
    for &b in bytes {
        if b == b' ' {
            if prev_space {
                needs_collapse = true;
                break;
            }
            prev_space = true;
        } else if b == b'\t' || b == b'\n' || b == b'\r' || b >= 0x80 {
            needs_collapse = true;
            break;
        } else {
            prev_space = false;
        }
    }
    if !needs_collapse {
        std::borrow::Cow::Borrowed(s)
    } else {
        std::borrow::Cow::Owned(collapse_ws_keep_outer(s))
    }
}

/// First column segment before 2+ whitespace characters or a tab.
fn split_first_column(s: &str) -> &str {
    if s.is_ascii() {
        let b = s.as_bytes();
        let mut prev_ws_start: Option<usize> = None;
        let mut ws_count = 0usize;
        for (idx, &ch) in b.iter().enumerate() {
            if ch == b'\t' {
                let split_at = prev_ws_start.unwrap_or(idx);
                return if split_at == 0 { s } else { &s[..split_at] };
            } else if ch.is_ascii_whitespace() {
                if prev_ws_start.is_none() {
                    prev_ws_start = Some(idx);
                }
                ws_count += 1;
                if ws_count >= 2 {
                    let split_at = prev_ws_start.unwrap_or(idx);
                    return if split_at == 0 { s } else { &s[..split_at] };
                }
            } else {
                prev_ws_start = None;
                ws_count = 0;
            }
        }
        return s;
    }
    let mut prev_ws_start: Option<usize> = None;
    let mut ws_count = 0usize;
    for (idx, ch) in s.char_indices() {
        if ch == '\t' {
            let split_at = prev_ws_start.unwrap_or(idx);
            return if split_at == 0 { s } else { &s[..split_at] };
        } else if ch.is_whitespace() {
            if prev_ws_start.is_none() {
                prev_ws_start = Some(idx);
            }
            ws_count += 1;
            if ws_count >= 2 {
                let split_at = prev_ws_start.unwrap_or(idx);
                return if split_at == 0 { s } else { &s[..split_at] };
            }
        } else {
            prev_ws_start = None;
            ws_count = 0;
        }
    }
    s
}

/// Cleans a raw bank description into a readable merchant name.
pub fn clean_merchant(raw: &str) -> String {
    let raw_trimmed = raw.trim();
    if raw_trimmed.is_empty() {
        return String::new();
    }
    let upper = if raw_trimmed.is_ascii() {
        raw_trimmed.to_ascii_uppercase()
    } else {
        raw_trimmed.to_uppercase()
    };
    let no_code = strip_bmo_code(&upper);
    let no_exec = strip_executed_at(no_code);
    let original = no_exec.trim();

    if original.is_empty() {
        let letters: String = raw
            .chars()
            .filter(|c| c.is_ascii_alphabetic())
            .map(|c| c.to_ascii_uppercase())
            .collect();
        return generic_label(&letters).unwrap_or("").to_owned();
    }

    if let Some(label) = generic_label(original) {
        return label.to_owned();
    }

    let collapsed = collapse_ws_keep_outer_cow(original);
    // ^TF\s+\d{12,} -> Credit card payment
    // ^TF\s+\d{4}#  -> Transfer between accounts
    if let Some(rest) = collapsed.strip_prefix("TF ") {
        let digits = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits >= 12 {
            return "Credit card payment".to_owned();
        }
        if digits == 4 && rest.as_bytes().get(4) == Some(&b'#') {
            return "Transfer between accounts".to_owned();
        }
    }
    if collapsed.starts_with("TRSF FROM/DE ACCT") {
        return "Payment from bank account".to_owned();
    }

    if collapsed.starts_with("CANADA") || collapsed.starts_with("GST") || collapsed.starts_with("EFT") {
        if let Some(early) = match_alias(&collapsed) {
            return early.to_owned();
        }
    }

    if collapsed.as_bytes().contains(&b'E')
        && (collapsed.contains("TR") || collapsed.contains("E-TFR"))
    {
        if let Some(et) = e_transfer_name(&collapsed) {
            return et;
        }
    }

    // Banks often pad the location into its own column-like segment.
    let mut slice = split_first_column(original);
    for _ in 0..3 {
        slice = strip_prefix_1(slice);
        slice = strip_prefix_2(slice);
        slice = strip_prefix_3(slice);
        slice = strip_prefix_4(slice);
    }

    let mut cur = std::borrow::Cow::Borrowed(slice);
    let has_digit = cur.bytes().any(|b| b.is_ascii_digit());
    let has_star = cur.bytes().any(|b| b == b'*');
    if has_digit && (has_star || cur.bytes().any(|b| b == b'X')) {
        if let std::borrow::Cow::Owned(next) = replace_matches_with_space_cow(&cur, match_masked_card) {
            cur = std::borrow::Cow::Owned(next);
        }
    }
    if has_star && cur.bytes().any(|b| b == b'*') {
        if let std::borrow::Cow::Owned(next) = replace_matches_with_space_cow(&cur, match_star_ref) {
            cur = std::borrow::Cow::Owned(next);
        }
    }
    if has_digit {
        if let std::borrow::Cow::Owned(next) = replace_matches_with_space_cow(&cur, match_long_digits) {
            cur = std::borrow::Cow::Owned(next);
        }
        if cur.bytes().any(|b| b == b'.') {
            if let std::borrow::Cow::Owned(next) = replace_matches_with_space_cow(&cur, match_echoed_amount) {
                cur = std::borrow::Cow::Owned(next);
            }
        }
        if let std::borrow::Cow::Owned(next) = replace_matches_with_space_cow(&cur, match_terminal_code) {
            cur = std::borrow::Cow::Owned(next);
        }
        if cur.len() >= 10 && cur.bytes().any(|b| b == b'-' || b == b' ') {
            if let std::borrow::Cow::Owned(next) = replace_matches_with_space_cow(&cur, match_phone_number) {
                cur = std::borrow::Cow::Owned(next);
            }
        }
        if cur.bytes().any(|b| b == b'#') {
            if let std::borrow::Cow::Owned(next) = replace_matches_with_space_cow(&cur, match_hash_store_num) {
                cur = std::borrow::Cow::Owned(next);
            }
        }
        if cur.contains("STORE")
            || cur.contains("STR")
            || cur.contains("LOC")
            || cur.contains("UNIT")
        {
            if let std::borrow::Cow::Owned(next) = replace_matches_with_space_cow(&cur, match_store_word_num) {
                cur = std::borrow::Cow::Owned(next);
            }
        }
    }

    // Replace runs of [*#]+ with single space and collapse whitespace + trim in one pass.
    let cleaned = if cur.bytes().any(|b| b == b'*' || b == b'#') {
        let mut out = String::with_capacity(cur.len());
        let mut in_ws = true;
        for ch in cur.chars() {
            if ch == '*' || ch == '#' || ch.is_whitespace() {
                if !in_ws {
                    out.push(' ');
                    in_ws = true;
                }
            } else {
                out.push(ch);
                in_ws = false;
            }
        }
        if out.ends_with(' ') {
            out.pop();
        }
        std::borrow::Cow::Owned(out)
    } else {
        collapse_ws_keep_outer_cow(cur.trim())
    };

    if let Some(alias) = match_alias(&cleaned) {
        return alias.to_owned();
    }

    let mut words: Vec<&str> = cleaned.split(' ').collect();
    if words.len() > 2 && is_province(words[words.len() - 1]) {
        words.pop();
        if words.len() > 2 && is_wordish(words[words.len() - 1]) {
            words.pop();
            if words.len() > 2 && is_city_prefix(words[words.len() - 1]) {
                words.pop();
            }
        }
    } else if words.len() > 1
        && is_province(words[words.len() - 1])
        && words[words.len() - 1].len() >= 2
        && words[words.len() - 1] != "CA"
    {
        words.pop();
    }

    // Trailing store numbers ("LOBLAWS 1029").
    while words.len() > 1 {
        let last = words[words.len() - 1];
        if !last.is_empty() && last.len() <= 5 && last.bytes().all(|b| b.is_ascii_digit()) {
            words.pop();
        } else {
            break;
        }
    }

    let joined = words.join(" ");
    let final_src = joined.trim();
    let target = if final_src.is_empty() { original } else { final_src };
    title_case(target)
}

/// Fast path when `clean_merchant(raw)` has already been computed.
pub(crate) fn merchant_key_from_cleaned(cleaned_merchant: &str) -> String {
    let cleaned = if cleaned_merchant.is_ascii() {
        cleaned_merchant.to_ascii_uppercase()
    } else {
        cleaned_merchant.to_uppercase()
    };
    let mut words: Vec<&str> = Vec::with_capacity(6);
    let bytes = cleaned.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len()
            && !(bytes[i].is_ascii_uppercase() || bytes[i].is_ascii_digit() || bytes[i] == b'&')
        {
            i += 1;
        }
        let start = i;
        while i < bytes.len()
            && (bytes[i].is_ascii_uppercase() || bytes[i].is_ascii_digit() || bytes[i] == b'&')
        {
            i += 1;
        }
        if i > start {
            let w = &cleaned[start..i];
            if !w.bytes().all(|b| b.is_ascii_digit()) {
                words.push(w);
                if words.len() >= 5 {
                    break;
                }
            }
        }
    }
    let take = if words.first() == Some(&"E") && words.get(1) == Some(&"TRANSFER") {
        5
    } else {
        3
    };
    let key = words[..words.len().min(take)].join(" ");
    if is_unlearnable(&key) {
        String::new()
    } else {
        key
    }
}

/// Stable key used for rules and duplicate checks: letters only, first words.
pub fn merchant_key(raw: &str) -> String {
    merchant_key_from_cleaned(&clean_merchant(raw))
}

// ---- Concept & Category Guessing ----

struct ConceptDef {
    name: &'static str,
    synonyms: &'static [&'static str],
    words: &'static [&'static str],
}

const CONCEPTS: &[ConceptDef] = &[
    ConceptDef {
        name: "grocery",
        synonyms: &["grocery", "groceries", "supermarket", "food"],
        words: &[
            "HELLOFRESH", "GOODFOOD", "LOBLAW", "NO FRILLS", "METRO", "SOBEYS", "FOOD BASICS",
            "FRESHCO", "COSTCO", "FARM BOY", "T&T", "LONGO", "ZEHRS", "FORTINOS", "SUPERSTORE",
            "IGA", "MAXI", "PROVIGO", "SAVE ON FOODS", "SAVE-ON", "WHOLE FOODS", "INSTACART",
            "VALU-MART", "YOUR INDEPENDENT", "SAFEWAY", "WALMART", "GIANT TIGER", "ADONIS",
            "NATIONS FRESH", "BULK BARN", "GROCERY", "SUPERMARKET", "MARKET", "VOILA",
            "PC EXPRESS", "FOODLAND", "COOP", "CO-OP", "TRADER JOE", "ALDI", "KROGER",
        ],
    },
    ConceptDef {
        name: "coffee",
        synonyms: &["coffee", "cafe", "caf\u{00e9}", "eating out", "dining", "food"],
        words: &[
            "TIM HORTON", "STARBUCKS", "BAKERY", "PATISSERIE", "BOULANGERIE", "DONUT",
            "BUBBLE TEA", "CHATIME", "GONG CHA", "SECOND CUP", "BALZAC", "COFFEE", "CAFE",
            "ESPRESSO", "DAVIDSTEA", "BLENZ", "COBS", "DUNKIN", "PILOT COFFEE", "BLACK CANARY",
        ],
    },
    ConceptDef {
        name: "dining",
        synonyms: &["dining", "restaurant", "eating out", "takeout", "food", "fun"],
        words: &[
            "MCDONALD", "STEAK", "DELI", "EATERY", "CANTINA", "TAVERN", "UBER EATS", "UBEREATS",
            "DOORDASH", "SKIP THE DISHES", "SKIPTHEDISHES", "A&W", "A & W", "SUBWAY", "PIZZA",
            "RESTAURANT", "SUSHI", "CHIPOTLE", "HARVEY", "WENDY", "BURGER", "KFC", "POPEYES",
            "MARY BROWN", "OSMOW", "FRESHII", "BARBURRITO", "MUCHO", "PHO", "RAMEN", "BISTRO",
            "GRILL", "KITCHEN", "TACO", "SHAWARMA", "THAI", "NOODLE", "DINER", "PUB", "BAR",
            "BREWERY", "BOSTON PIZZA", "EAST SIDE MARIO", "MONTANA", "KELSEY", "SWISS CHALET",
            "ST-HUBERT", "DAIRY QUEEN", "DOMINO", "PIZZA PIZZA", "PIZZA HUT", "PIZZAIOLO",
            "FANTUAN", "RITUAL",
        ],
    },
    ConceptDef {
        name: "transport",
        synonyms: &["transport", "transit", "commute", "gas", "fuel", "car", "auto", "travel"],
        words: &[
            "PRESTO", "TTC", "GO TRANSIT", "METROLINX", "OC TRANSPO", "STM", "COMPASS",
            "TRANSLINK", "UBER TRIP", "UBER CANADA", "UBER *TRIP", "LYFT", "PETRO", "ESSO",
            "SHELL", "PIONEER", "ULTRAMAR", "HUSKY", "CHEVRON", "MOBIL", "SUNOCO", "IRVING",
            "CANADIAN TIRE GAS", "GAS BAR", "COSTCO GAS", "IMPARK", "GREEN P", "PARKING",
            "INDIGO PARK", "EASYPARK", "HONK", "PAYBYPHONE", "407 ETR", "BIXI", "BIKE SHARE",
            "ZIPCAR", "COMMUNAUTO", "EVO CAR", "FLEXITI",
        ],
    },
    ConceptDef {
        name: "phone",
        synonyms: &["phone", "mobile", "cell", "internet", "bills", "utilities"],
        words: &[
            "ROGERS", "BELL CANADA", "BELL MOBILITY", "TELUS", "FIDO", "KOODO", "VIRGIN PLUS",
            "VIRGIN MOBILE", "FREEDOM MOBILE", "PUBLIC MOBILE", "CHATR", "LUCKY MOBILE",
            "VIDEOTRON", "SHAW", "COGECO", "EASTLINK", "TEKSAVVY", "START.CA", "DISTRIBUTEL",
            "FIZZ",
        ],
    },
    ConceptDef {
        name: "subscriptions",
        synonyms: &["subscriptions", "subscription", "streaming", "entertainment", "fun", "shopping"],
        words: &[
            "GOOGLE", "NETFLIX", "SPOTIFY", "DISNEY", "CRAVE", "PRIME VIDEO", "AMAZON PRIME",
            "YOUTUBE", "APPLE.COM", "APPLE COM BILL", "ITUNES", "GOOGLE STORAGE", "GOOGLE ONE",
            "GOOGLE PLAY", "MICROSOFT", "XBOX", "PLAYSTATION", "STEAM", "NINTENDO", "AUDIBLE",
            "PATREON", "OPENAI", "CHATGPT", "ANTHROPIC", "CLAUDE.AI", "DROPBOX", "ADOBE",
            "PARAMOUNT", "APPLE TV", "TWITCH", "NOTION", "ICLOUD",
        ],
    },
    ConceptDef {
        name: "shopping",
        synonyms: &["shopping", "clothes", "clothing", "personal", "misc", "household", "stuff"],
        words: &[
            "STYLEVANA", "FRAGRANCENET", "YESSTYLE", "GOLF TOWN", "AMAZON", "AMZN", "BEST BUY",
            "WINNERS", "MARSHALLS", "HOMESENSE", "H&M", "UNIQLO", "ZARA", "IKEA", "CANADIAN TIRE",
            "DOLLARAMA", "DOLLAR TREE", "HOME DEPOT", "RONA", "LOWE", "STAPLES", "INDIGO",
            "CHAPTERS", "SPORT CHEK", "SPORTCHEK", "MEC", "ROOTS", "GAP", "OLD NAVY", "SEPHORA",
            "LULULEMON", "ARITZIA", "SIMONS", "HUDSON", "HBC", "SHEIN", "TEMU", "ALIEXPRESS",
            "ETSY", "EBAY", "APPLE STORE", "MICHAELS", "MARK'S", "NIKE", "ADIDAS", "TOYS",
            "PET VALU", "PETSMART", "STRUCTUBE",
        ],
    },
    ConceptDef {
        name: "health",
        synonyms: &["health", "pharmacy", "medical", "fitness", "gym", "wellness", "personal care"],
        words: &[
            "SHOPPERS DRUG", "REXALL", "PHARMA", "PHARMACY", "JEAN COUTU", "LONDON DRUGS",
            "GUARDIAN", "DENTAL", "DENTIST", "CLINIC", "MEDICAL", "PHYSIO", "OPTOMETR",
            "GOODLIFE", "FIT4LESS", "PLANET FITNESS", "ANYTIME FITNESS", "YMCA", "YOGA",
            "CROSSFIT", "BARBER", "SALON", "SPA",
        ],
    },
    ConceptDef {
        name: "housing",
        synonyms: &["rent", "housing", "home", "mortgage"],
        words: &[
            "RENT", "PROPERTY MGMT", "PROPERTY MANAGEMENT", "MORTGAGE", "CONDO FEE", "STRATA",
            "REALTY", "APARTMENTS",
        ],
    },
    ConceptDef {
        name: "utilities",
        synonyms: &["utilities", "bills", "hydro", "electricity", "home"],
        words: &[
            "HYDRO", "ENBRIDGE", "ALECTRA", "FORTISBC", "FORTIS", "EPCOR", "ENMAX", "ATCO",
            "NB POWER", "NOVA SCOTIA POWER", "SASKPOWER", "MANITOBA HYDRO", "WATER BILL",
            "RELIANCE HOME", "INSURANCE", "INTACT", "SQUARE ONE INS", "TD INSURANCE", "SONNET",
            "BELAIR",
        ],
    },
    ConceptDef {
        name: "travel",
        synonyms: &["travel", "trips", "trip", "vacation", "holiday"],
        words: &[
            "FLIX", "AIR CANADA", "WESTJET", "PORTER", "FLAIR", "LYNX", "SWOOP", "AIRBNB",
            "EXPEDIA", "BOOKING.COM", "HOTEL", "MARRIOTT", "HILTON", "HYATT", "VIA RAIL",
            "FLIXBUS", "MEGABUS", "GREYHOUND", "AIRPORT", "DUTY FREE",
        ],
    },
    ConceptDef {
        name: "alcohol",
        synonyms: &["alcohol", "drinks", "fun", "entertainment"],
        words: &["LCBO", "BEER STORE", "SAQ", "BC LIQUOR", "WINE RACK", "LIQUOR", "WINE"],
    },
    ConceptDef {
        name: "entertainment",
        synonyms: &["entertainment", "fun", "leisure", "hobbies"],
        words: &[
            "TICKET", "RESIDENT ADVISOR", "CINEPLEX", "LANDMARK CINEMA", "TICKETMASTER",
            "EVENTBRITE", "BOWLING", "MUSEUM", "THEATRE", "THEATER", "CONCERT", "GAMES",
        ],
    },
    ConceptDef {
        name: "education",
        synonyms: &["education", "school", "tuition", "books", "learning"],
        words: &[
            "MCMASTER ACCT", "UNIVERSITY", "COLLEGE", "TUITION", "COURSERA", "UDEMY", "BOOKSTORE",
        ],
    },
    ConceptDef {
        name: "fees",
        synonyms: &["fees", "bank", "bills", "misc"],
        words: &[
            "CROSS-BORDER FEE", "SERVICE CHARGE", "ANNUAL FEE", "NSF", "OVERDRAFT", "ATM FEE",
            "MONTHLY FEE", "INTEREST CHARGE", "FOREIGN TRANSACTION FEE",
        ],
    },
    ConceptDef {
        name: "remittance",
        synonyms: &["family", "remittance", "support", "sent abroad", "transfers"],
        words: &[
            "REMITLY", "WISE", "WESTERN UNION", "MONEYGRAM", "INTERNATIONAL TRANSFER", "XOOM",
        ],
    },
];

fn icon_concept(icon: &str) -> Option<&'static str> {
    match icon {
        "apple" => Some("grocery"),
        "utensils" => Some("dining"),
        "coffee" => Some("coffee"),
        "car" | "fuel" | "bus" | "train" => Some("transport"),
        "smartphone" | "wifi" => Some("phone"),
        "shopping-bag" | "shirt" => Some("shopping"),
        "home" => Some("housing"),
        "zap" => Some("utilities"),
        "heart" | "stethoscope" | "pill" | "dumbbell" => Some("health"),
        "plane" => Some("travel"),
        "tv" => Some("subscriptions"),
        "film" | "gamepad-2" | "popcorn" => Some("entertainment"),
        "book" | "graduation-cap" => Some("education"),
        _ => None,
    }
}

/// Checks `(?:^|[^A-Z0-9])<word>(?![A-Z0-9])?` (end boundary when `word.len() <= 4`).
fn matches_concept_keyword(haystack: &str, word: &str) -> bool {
    let h = haystack.as_bytes();
    let w = word.as_bytes();
    if w.is_empty() || h.len() < w.len() {
        return false;
    }
    let need_end_boundary = w.len() <= 4;
    let mut offset = 0;
    while let Some(rel) = haystack[offset..].find(word) {
        let pos = offset + rel;
        let start_ok = pos == 0 || !is_ascii_alnum_upper(h[pos - 1]);
        if start_ok {
            let end = pos + w.len();
            let end_ok = !need_end_boundary || end == h.len() || !is_ascii_alnum_upper(h[end]);
            if end_ok {
                return true;
            }
        }
        offset = pos + 1;
    }
    false
}

#[inline]
fn alpha_mask_upper(s: &str) -> u32 {
    let mut mask = 0u32;
    for b in s.bytes() {
        if b.is_ascii_uppercase() {
            mask |= 1u32 << (b - b'A');
        }
    }
    mask
}

pub fn concept_for_text(text: &str) -> Option<&'static str> {
    if text.is_empty() {
        return None;
    }
    let s = if text.is_ascii() {
        text.to_ascii_uppercase()
    } else {
        text.to_uppercase()
    };
    let present = alpha_mask_upper(&s);
    let s_len = s.len();
    let mut best_concept: Option<&'static str> = None;
    let mut best_len: usize = 0;
    for def in CONCEPTS {
        for &w in def.words {
            let wl = w.len();
            if wl <= best_len || wl > s_len {
                continue;
            }
            let wb = w.as_bytes();
            let b0 = wb[0];
            if b0.is_ascii_uppercase() && (present & (1u32 << (b0 - b'A'))) == 0 {
                continue;
            }
            let b_last = wb[wl - 1];
            if b_last.is_ascii_uppercase() && (present & (1u32 << (b_last - b'A'))) == 0 {
                continue;
            }
            let b_mid = wb[wl / 2];
            if b_mid.is_ascii_uppercase() && (present & (1u32 << (b_mid - b'A'))) == 0 {
                continue;
            }
            if matches_concept_keyword(&s, w) {
                best_concept = Some(def.name);
                best_len = wl;
            }
        }
    }
    best_concept
}

pub fn concept_for_bank_category(label: &str) -> Option<&'static str> {
    if label.is_empty() {
        return None;
    }
    let s = label.to_lowercase();
    const HINTS: &[(&[&str], &str)] = &[
        (&["grocer", "supermarket"], "grocery"),
        (&["restaurant", "dining", "fast food", "food", "bar"], "dining"),
        (&["coffee"], "coffee"),
        (&["gas", "fuel", "transport", "transit", "auto", "parking", "taxi", "rideshare"], "transport"),
        (&["phone", "telecom", "internet", "cable"], "phone"),
        (&["utilit", "insurance"], "utilities"),
        (&["health", "pharm", "medical", "fitness", "personal care"], "health"),
        (&["travel", "airline", "hotel", "lodging"], "travel"),
        (&["entertain", "recreation"], "entertainment"),
        (&["merchandise", "shopping", "retail", "general", "home improvement", "department"], "shopping"),
        (&["subscription", "digital", "software", "streaming"], "subscriptions"),
        (&["education"], "education"),
    ];
    for &(needles, concept) in HINTS {
        if needles.iter().any(|n| s.contains(n)) {
            return Some(concept);
        }
    }
    None
}

pub fn category_for_concept<'a>(
    concept: &str,
    categories: &'a [JsonValue],
    strict: bool,
) -> Option<&'a JsonValue> {
    let def = CONCEPTS.iter().find(|c| c.name == concept)?;
    let synonyms = if strict {
        &def.synonyms[..def.synonyms.len().min(3)]
    } else {
        def.synonyms
    };
    for &syn in synonyms {
        if let Some(hit) = categories.iter().find(|c| {
            c.get_str("name")
                .is_some_and(|n| n.to_lowercase().contains(syn))
        }) {
            return Some(hit);
        }
    }
    if strict {
        return None;
    }
    categories
        .iter()
        .find(|c| c.get_str("icon").and_then(icon_concept) == Some(concept))
}

// ---- Rules ----

pub fn rule_matches(rule: &JsonValue, key: &str, raw_description: &str) -> bool {
    let Some(rule_match) = rule.get_string_loose("match") else {
        return false;
    };
    if rule_match.is_empty() {
        return false;
    }
    if rule.get_str("mode") == Some("contains") {
        let needle = rule_match.to_uppercase();
        raw_description.to_uppercase().contains(&needle) || key.contains(&needle)
    } else {
        key == rule_match
    }
}

pub fn find_rule<'a>(
    rules: &'a [JsonValue],
    key: &str,
    raw_description: &str,
) -> Option<&'a JsonValue> {
    if let Some(exact) = rules
        .iter()
        .find(|r| r.get_str("mode") != Some("contains") && rule_matches(r, key, raw_description))
    {
        return Some(exact);
    }
    let mut best: Option<(&'a JsonValue, usize)> = None;
    for r in rules {
        if r.get_str("mode") == Some("contains") && rule_matches(r, key, raw_description) {
            let len = r
                .get_string_loose("match")
                .map(|m| m.chars().count())
                .unwrap_or(0);
            if best.is_none() || len > best.unwrap().1 {
                best = Some((r, len));
            }
        }
    }
    best.map(|(r, _)| r)
}

/// Build a lookup of merchant key -> most used categoryId from past expenses.
pub fn history_index(transactions: &[JsonValue]) -> HashMap<String, String> {
    let mut counts: HashMap<String, Vec<(String, usize)>> = HashMap::new();
    let mut key_cache: HashMap<&str, String> = HashMap::new();
    for t in transactions {
        if t.is_null() {
            continue;
        }
        let cat_id = match t.get_string_loose("categoryId") {
            Some(id) if !id.is_empty() => id,
            _ => continue,
        };
        if cat_id == "system" {
            continue;
        }
        if let Some(ty) = t.get_str("type") {
            if !ty.is_empty() && ty != "expense" {
                continue;
            }
        }
        let desc = t
            .get_str("originalDescription")
            .filter(|s| !s.is_empty())
            .or_else(|| t.get_str("description"))
            .unwrap_or("");
        let key = key_cache
            .entry(desc)
            .or_insert_with(|| merchant_key(desc));
        if key.is_empty() {
            continue;
        }
        let per = counts.entry(key.clone()).or_default();
        if let Some(pair) = per.iter_mut().find(|(c, _)| c == &cat_id) {
            pair.1 += 1;
        } else {
            per.push((cat_id, 1));
        }
    }
    let mut index = HashMap::with_capacity(counts.len());
    for (key, per) in counts {
        if let Some((best_cat, _)) = per.into_iter().reduce(|a, b| if b.1 > a.1 { b } else { a }) {
            index.insert(key, best_cat);
        }
    }
    index
}

/// Suggest a budget for a description.
/// Returns `{ categoryId, source, skip?, ruleId? }` or `None`.
pub fn suggest_category(
    description: &str,
    bank_category: Option<&str>,
    categories: &[JsonValue],
    rules: &[JsonValue],
    history: Option<&HashMap<String, String>>,
) -> Option<JsonValue> {
    let cleaned = clean_merchant(description);
    let key = merchant_key_from_cleaned(&cleaned);
    let valid = |id: &str| {
        categories
            .iter()
            .any(|c| c.get_string_loose("id").as_deref() == Some(id))
    };

    if let Some(rule) = find_rule(rules, &key, description) {
        let rule_id = rule.get("id").cloned();
        if rule.get_str("action") == Some("skip") {
            let mut obj = JsonObj::with_capacity(4)
                .field("categoryId", JsonValue::Null)
                .field("source", "rule")
                .field("skip", true);
            if let Some(rid) = rule_id {
                obj = obj.field("ruleId", rid);
            }
            return Some(obj.build());
        }
        if let Some(cid) = rule.get_string_loose("categoryId") {
            if valid(&cid) {
                let mut obj = JsonObj::with_capacity(3)
                    .field("categoryId", cid)
                    .field("source", "rule");
                if let Some(rid) = rule_id {
                    obj = obj.field("ruleId", rid);
                }
                return Some(obj.build());
            }
        }
    }

    if let Some(bc) = bank_category.filter(|s| !s.is_empty()) {
        let bc_norm = bc.trim().to_lowercase();
        if let Some(exact) = categories
            .iter()
            .find(|c| c.get_str("name").is_some_and(|n| n.to_lowercase() == bc_norm))
        {
            if let Some(id) = exact.get_string_loose("id") {
                return Some(
                    JsonObj::with_capacity(2)
                        .field("categoryId", id)
                        .field("source", "bank")
                        .build(),
                );
            }
        }
    }

    if let Some(hist) = history {
        if let Some(from_hist) = hist.get(&key) {
            if valid(from_hist) {
                return Some(
                    JsonObj::with_capacity(2)
                        .field("categoryId", from_hist.as_str())
                        .field("source", "history")
                        .build(),
                );
            }
        }
    }

    let concept = concept_for_text(&cleaned).or_else(|| concept_for_text(description));
    if let Some(c) = concept {
        if let Some(by_text) = category_for_concept(c, categories, false) {
            if let Some(id) = by_text.get_string_loose("id") {
                return Some(
                    JsonObj::with_capacity(2)
                        .field("categoryId", id)
                        .field("source", "guess")
                        .build(),
                );
            }
        }
    }

    if let Some(bc) = bank_category {
        if let Some(c) = concept_for_bank_category(bc) {
            if let Some(by_bank) = category_for_concept(c, categories, false) {
                if let Some(id) = by_bank.get_string_loose("id") {
                    return Some(
                        JsonObj::with_capacity(2)
                            .field("categoryId", id)
                            .field("source", "bank")
                            .build(),
                    );
                }
            }
        }
    }

    if let Some(named) = categories.iter().find(|c| {
        c.get_str("name")
            .is_some_and(|n| n.chars().count() >= 3 && key.contains(&n.to_uppercase()))
    }) {
        if let Some(id) = named.get_string_loose("id") {
            return Some(
                JsonObj::with_capacity(2)
                    .field("categoryId", id)
                    .field("source", "guess")
                    .build(),
            );
        }
    }

    None
}

fn to_base36(mut n: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".to_owned();
    }
    let mut buf = Vec::with_capacity(16);
    while n > 0 {
        buf.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    buf.reverse();
    String::from_utf8(buf).unwrap_or_else(|_| "0".to_owned())
}

/// Upsert a merchant rule (learned from a choice the user made).
pub fn learn_rule(
    rules: &[JsonValue],
    key: &str,
    category_id: Option<&str>,
    action: &str,
    now_ms: f64,
) -> Vec<JsonValue> {
    if key.is_empty() {
        return rules.to_vec();
    }
    let action = if action.is_empty() { "categorize" } else { action };
    let now_iso = dates::format_iso_utc(now_ms);

    if let Some(pos) = rules
        .iter()
        .position(|r| r.get_str("mode") != Some("contains") && r.get_str("match") == Some(key))
    {
        let existing = &rules[pos];
        let same_cat = match (existing.get_string_loose("categoryId").as_deref(), category_id) {
            (Some(a), Some(b)) => a == b,
            (None, None) => true,
            _ => false,
        };
        let same_action = existing.get_str("action") == Some(action);
        if same_cat && same_action {
            return rules.to_vec();
        }
        let mut next = rules.to_vec();
        let mut updated = existing.clone();
        updated.set(
            "categoryId",
            match category_id {
                Some(c) => JsonValue::Str(c.to_owned()),
                None => JsonValue::Null,
            },
        );
        updated.set("action", JsonValue::Str(action.to_owned()));
        updated.set("updatedAt", JsonValue::Str(now_iso));
        next[pos] = updated;
        return next;
    }

    let rand_suffix = host::random_u32() % 10_000;
    let id = format!("r{}{}", to_base36(now_ms.max(0.0) as u64), rand_suffix);
    let mut next = Vec::with_capacity(rules.len() + 1);
    next.extend_from_slice(rules);
    next.push(
        JsonObj::with_capacity(7)
            .field("id", id)
            .field("match", key)
            .field("mode", "merchant")
            .nullable_str("categoryId", category_id)
            .field("action", action)
            .field("hits", 0i32)
            .field("updatedAt", now_iso)
            .build(),
    );
    next
}

// ---- WASM ABI entry points ----

pub fn wasm_clean_merchant(raw: &str) -> Result<String, String> {
    Ok(clean_merchant(raw))
}

pub fn wasm_merchant_key(raw: &str) -> Result<String, String> {
    Ok(merchant_key(raw))
}

pub fn wasm_concept_for_text(text: &str) -> Result<JsonValue, String> {
    Ok(match concept_for_text(text) {
        Some(c) => JsonValue::Str(c.to_owned()),
        None => JsonValue::Null,
    })
}

pub fn wasm_concept_for_bank_category(label: &str) -> Result<JsonValue, String> {
    Ok(match concept_for_bank_category(label) {
        Some(c) => JsonValue::Str(c.to_owned()),
        None => JsonValue::Null,
    })
}

pub fn wasm_category_for_concept(arg: JsonValue) -> Result<JsonValue, String> {
    let concept = arg.get_str("concept").unwrap_or("");
    let categories = arg.get_array("categories").unwrap_or(&[]);
    let strict = arg.get_bool("strict");
    Ok(category_for_concept(concept, categories, strict)
        .cloned()
        .unwrap_or(JsonValue::Null))
}

pub fn wasm_rule_matches(arg: JsonValue) -> Result<JsonValue, String> {
    let rule = arg.get("rule").unwrap_or(&JsonValue::Null);
    let key = arg.get_str("key").unwrap_or("");
    let raw_desc = arg.get_str("rawDescription").unwrap_or("");
    Ok(JsonValue::Bool(rule_matches(rule, key, raw_desc)))
}

pub fn wasm_find_rule(arg: JsonValue) -> Result<JsonValue, String> {
    let rules = arg.get_array("rules").unwrap_or(&[]);
    let key = arg.get_str("key").unwrap_or("");
    let raw_desc = arg.get_str("rawDescription").unwrap_or("");
    Ok(find_rule(rules, key, raw_desc)
        .cloned()
        .unwrap_or(JsonValue::Null))
}

pub fn wasm_history_index(arg: JsonValue) -> Result<JsonValue, String> {
    let txs = arg
        .as_array()
        .or_else(|| arg.get_array("transactions"))
        .unwrap_or(&[]);
    let map = history_index(txs);
    let mut entries: Vec<(String, JsonValue)> = map
        .into_iter()
        .map(|(k, v)| (k, JsonValue::Str(v)))
        .collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(JsonValue::Object(entries))
}

pub fn wasm_suggest_category(arg: JsonValue) -> Result<JsonValue, String> {
    let description = arg.get_str("description").unwrap_or("");
    let bank_category = arg.get_str("bankCategory");
    let categories = arg.get_array("categories").unwrap_or(&[]);
    let rules = arg.get_array("rules").unwrap_or(&[]);
    let hist_map = arg.get("history").and_then(parse_history_arg);
    Ok(
        suggest_category(description, bank_category, categories, rules, hist_map.as_ref())
            .unwrap_or(JsonValue::Null),
    )
}

fn parse_history_arg(val: &JsonValue) -> Option<HashMap<String, String>> {
    match val {
        JsonValue::Object(entries) => {
            let mut map = HashMap::with_capacity(entries.len());
            for (k, v) in entries {
                if let Some(s) = v.as_string_loose() {
                    map.insert(k.clone(), s);
                }
            }
            Some(map)
        }
        JsonValue::Array(pairs) => {
            let mut map = HashMap::with_capacity(pairs.len());
            for pair in pairs {
                if let Some(arr) = pair.as_array() {
                    if arr.len() >= 2 {
                        if let (Some(k), Some(v)) = (arr[0].as_str(), arr[1].as_string_loose()) {
                            map.insert(k.to_owned(), v);
                        }
                    }
                }
            }
            Some(map)
        }
        _ => None,
    }
}

pub fn wasm_learn_rule(arg: JsonValue) -> Result<JsonValue, String> {
    let rules = arg.get_array("rules").unwrap_or(&[]);
    let key = arg.get_str("key").unwrap_or("");
    let category_id = arg.get_string_loose("categoryId");
    let action = arg.get_str("action").unwrap_or("categorize");
    let now_ms = arg.get_f64("nowMs").unwrap_or_else(host::now_ms);
    let next = learn_rule(rules, key, category_id.as_deref(), action, now_ms);
    Ok(JsonValue::Array(next))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_categories() -> Vec<JsonValue> {
        vec![
            JsonObj::new().field("id", "g").field("name", "Grocery").field("icon", "apple").build(),
            JsonObj::new().field("id", "c").field("name", "Coffee").field("icon", "coffee").build(),
            JsonObj::new().field("id", "t").field("name", "Transport").field("icon", "bus").build(),
            JsonObj::new().field("id", "f").field("name", "Fun").field("icon", "gamepad-2").build(),
            JsonObj::new().field("id", "s").field("name", "Shopping").field("icon", "shopping-bag").build(),
            JsonObj::new().field("id", "r").field("name", "Rent").field("icon", "home").build(),
        ]
    }

    #[test]
    fn cleans_bank_descriptors() {
        assert_eq!(clean_merchant("POS PURCHASE LOBLAWS 1029 TORONTO ON"), "Loblaws");
        assert_eq!(clean_merchant("SQ *PILOT COFFEE ROASTE"), "Pilot Coffee Roaste");
        assert_eq!(clean_merchant("THE KEG STEAKHOUSE NORTH YORK ON"), "The Keg Steakhouse");
        assert_eq!(clean_merchant("TIM HORTONS #1234 TORONTO ON"), "Tim Hortons");
        assert_eq!(clean_merchant("AMAZON.CA* 5N2WZ0251 VANCOUVER BC"), "Amazon");
        assert_eq!(clean_merchant("AMAZON PRIME*123456"), "Amazon Prime");
        assert_eq!(clean_merchant("DD/DOORDASHPOPULARPIZZ VANCOUVER     CAN"), "DoorDash");
        assert_eq!(clean_merchant("UBER CANADA/UBEREATS   TORONTO       CAN"), "Uber Eats");
        assert_eq!(clean_merchant("[IN]"), "Interest");
        assert_eq!(clean_merchant("[DS]BELL MOBILITY   BPY/FAC"), "Bell");
        assert_eq!(clean_merchant("Spend"), "Card purchase");
        assert_eq!(clean_merchant("Interest received (executed at 2026-08-01)"), "Interest Received");
        assert_eq!(clean_merchant("[CW]INTERAC ETRNSFR SENT     JANE LANDLORD            20262432358KFUVJQ"), "E-Transfer to Jane Landlord");
        assert_eq!(clean_merchant("Interac e-Transfer\u{00ae} Received"), "E-Transfer received");
        assert_eq!(clean_merchant("INTERAC e-Transfer To: J SMITH"), "E-Transfer to J Smith");
        assert_eq!(clean_merchant("[CW] TF 0000#1111-222"), "Transfer between accounts");
        assert_eq!(clean_merchant("[CW] TF 0000000000000001234"), "Credit card payment");
        assert_eq!(clean_merchant("TRSF FROM/DE ACCT/CPT 1234-XXXX-567"), "Payment from bank account");
        assert_eq!(clean_merchant("SHELL C12345 TORONTO ON"), "Shell");
        assert_eq!(clean_merchant("SAQ 23051"), "SAQ");
        assert_eq!(clean_merchant("MCMASTER ACCT"), "McMaster Acct");
    }

    #[test]
    fn merchant_key_normalizes_and_filters_unlearnable() {
        assert_eq!(
            merchant_key("TIM HORTONS #1234 TORONTO ON"),
            merchant_key("TIM HORTONS #9876 OTTAWA ON")
        );
        assert_eq!(merchant_key("Spend"), "");
        assert_eq!(merchant_key("[IN]"), "");
        assert_eq!(
            merchant_key("[CW]INTERAC ETRNSFR SENT     JANE LANDLORD            20262432358KFUVJQ"),
            "E TRANSFER TO JANE LANDLORD"
        );
    }

    #[test]
    fn concept_matching_avoids_false_word_matches() {
        assert_eq!(concept_for_text("RENT JAN"), Some("housing"));
        assert_eq!(concept_for_text("PARENT COUNCIL"), None);
        assert_eq!(concept_for_text("UBER EATS"), Some("dining"));
        assert_eq!(concept_for_text("UBER CANADA/UBEREATS"), Some("transport")); // UBER CANADA (11) > UBEREATS (8) on raw, cleanMerchant -> Uber Eats -> dining!
        assert_eq!(concept_for_text(&clean_merchant("UBER CANADA/UBEREATS   TORONTO       CAN")), Some("dining"));
    }

    #[test]
    fn suggestion_priority_rules_history_guess_bank() {
        let cats = sample_categories();
        let rules = learn_rule(&[], "TIM HORTONS", Some("f"), "categorize", 1_793_000_000_000.0);
        let r1 = suggest_category("TIM HORTONS #1", None, &cats, &rules, None).unwrap();
        assert_eq!(r1.get_str("categoryId"), Some("f"));
        assert_eq!(r1.get_str("source"), Some("rule"));

        let r2 = suggest_category("TIM HORTONS #1", None, &cats, &[], None).unwrap();
        assert_eq!(r2.get_str("categoryId"), Some("c"));
        assert_eq!(r2.get_str("source"), Some("guess"));

        let mut hist = HashMap::new();
        hist.insert("TIM HORTONS".to_owned(), "g".to_owned());
        let r3 = suggest_category("TIM HORTONS #1", None, &cats, &[], Some(&hist)).unwrap();
        assert_eq!(r3.get_str("categoryId"), Some("g"));
        assert_eq!(r3.get_str("source"), Some("history"));

        let contains = vec![JsonObj::new()
            .field("id", "x")
            .field("mode", "contains")
            .field("match", "E-TRANSFER")
            .field("categoryId", "r")
            .field("action", "categorize")
            .build()];
        let r4 = suggest_category("INTERAC E-TRANSFER TO J", None, &cats, &contains, None).unwrap();
        assert_eq!(r4.get_str("categoryId"), Some("r"));
    }
}
