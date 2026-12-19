//! Currency rounding, formatting, and flexible user-input amount parsing.

use crate::json::JsonValue;

/// JavaScript-identical `Math.round(x)` (half toward +Infinity, `-0.0` normalized to `0.0`).
#[inline]
pub fn js_round(x: f64) -> f64 {
    if !x.is_finite() {
        return 0.0;
    }
    let r = (x + 0.5).floor();
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

/// Round a monetary amount to 2 decimal places (`Math.round(toNumber(value) * 100) / 100`).
#[inline]
pub fn round_money(value: f64) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    let r = js_round(value * 100.0) / 100.0;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

/// Format an unsigned non-negative finite number with US comma thousands grouping
/// and `places` fixed fractional digits, matching `toLocaleString('en-US', ...)`.
pub fn format_en_us_fixed(abs: f64, places: usize) -> String {
    let abs = if abs.is_finite() && abs >= 0.0 {
        abs
    } else {
        0.0
    };
    let capped_places = places.min(10);
    let factor = 10_f64.powi(capped_places as i32);
    let scaled = abs * factor;

    let (int_str, frac_str) = if scaled.is_finite() && scaled < 9_007_199_254_740_992.0 {
        let rounded = (scaled + 0.5).floor() as u64;
        if capped_places == 0 {
            (rounded.to_string(), String::new())
        } else {
            let div = 10_u64.pow(capped_places as u32);
            let int_part = rounded / div;
            let frac_part = rounded % div;
            (
                int_part.to_string(),
                format!("{:0width$}", frac_part, width = capped_places),
            )
        }
    } else {
        let s = format!("{:.*}", capped_places, abs);
        if let Some((i, f)) = s.split_once('.') {
            (i.to_owned(), f.to_owned())
        } else {
            (s, String::new())
        }
    };

    let bytes = int_str.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len + len / 3 + capped_places + 2);
    for (idx, &b) in bytes.iter().enumerate() {
        if idx > 0 && (len - idx) % 3 == 0 {
            out.push(',');
        }
        out.push(b as char);
    }
    if capped_places > 0 {
        out.push('.');
        out.push_str(&frac_str);
    }
    out
}

/// Format money matching `app/src/lib/money.js::formatMoney`.
/// `format_money(-12.5, "€", None, false)` -> `"−€12.50"`.
pub fn format_money(value: f64, symbol: &str, decimals: Option<usize>, signed: bool) -> String {
    let n = round_money(value);
    let abs = n.abs();
    let places = decimals.unwrap_or_else(|| if abs.fract() == 0.0 { 0 } else { 2 });
    let body = format_en_us_fixed(abs, places);
    let sep = if symbol.encode_utf16().count() > 1 {
        " "
    } else {
        ""
    };
    let sign = if n < 0.0 {
        "−"
    } else if signed && n > 0.0 {
        "+"
    } else {
        ""
    };
    let mut out = String::with_capacity(sign.len() + symbol.len() + sep.len() + body.len());
    out.push_str(sign);
    out.push_str(symbol);
    out.push_str(sep);
    out.push_str(&body);
    out
}

/// Compact form for tight spaces: `25400` -> `"$25.4k"`, `< 10000` -> rounded whole amount.
pub fn format_money_compact(value: f64, symbol: &str) -> String {
    let n = round_money(value);
    let abs = n.abs();
    if abs < 10_000.0 {
        return format_money(js_round(n), symbol, None, false);
    }
    let sign = if n < 0.0 { "−" } else { "" };
    let sep = if symbol.encode_utf16().count() > 1 {
        " "
    } else {
        ""
    };
    let places = if abs < 100_000.0 { 1 } else { 0 };
    let k = abs / 1000.0;
    let body = if places == 1 {
        let scaled = (k * 10.0 + 0.5).floor() as u64;
        format!("{}.{}", scaled / 10, scaled % 10)
    } else {
        ((k + 0.5).floor() as u64).to_string()
    };
    format!("{}{}{}{}k", sign, symbol, sep, body)
}

/// Accepts `"12.50"`, `"12,50"`, `" $12 "`, `"1,234.5"`. Returns `f64::NAN` when invalid.
pub fn parse_amount(input: &str) -> f64 {
    let mut cleaned = String::with_capacity(input.len());
    for ch in input.trim().chars() {
        if ch.is_ascii_digit() || ch == '.' || ch == ',' || ch == '-' {
            cleaned.push(ch);
        }
    }
    if cleaned.is_empty() {
        return f64::NAN;
    }
    let normalized = if cleaned.contains(',') && !cleaned.contains('.') {
        // "12,50" is a decimal comma; "1,234" is a thousands separator.
        if is_trailing_decimal_comma(&cleaned) {
            cleaned.replacen(',', ".", 1)
        } else {
            cleaned.replace(',', "")
        }
    } else {
        cleaned.replace(',', "")
    };
    crate::json::parse_js_float_prefix(&normalized).unwrap_or(f64::NAN)
}

fn is_trailing_decimal_comma(s: &str) -> bool {
    let bytes = s.as_bytes();
    let len = bytes.len();
    if len >= 2 && bytes[len - 2] == b',' && bytes[len - 1].is_ascii_digit() {
        return true;
    }
    if len >= 3
        && bytes[len - 3] == b','
        && bytes[len - 2].is_ascii_digit()
        && bytes[len - 1].is_ascii_digit()
    {
        return true;
    }
    false
}

#[inline]
pub fn is_positive_amount(input: &str) -> bool {
    let n = parse_amount(input);
    n.is_finite() && n > 0.0
}

// ---- WASM JSON entry points ----

pub fn wasm_format_money(args: JsonValue) -> Result<String, String> {
    let value = args
        .get("value")
        .and_then(|v| v.as_num_loose())
        .unwrap_or(0.0);
    let symbol = args.get_str("symbol").unwrap_or("$");
    let decimals = args
        .get("decimals")
        .and_then(|v| v.as_f64())
        .map(|d| d.max(0.0) as usize);
    let signed = args.get_bool("signed");
    Ok(format_money(value, symbol, decimals, signed))
}

pub fn wasm_format_money_compact(args: JsonValue) -> Result<String, String> {
    let value = args
        .get("value")
        .and_then(|v| v.as_num_loose())
        .unwrap_or(0.0);
    let symbol = args.get_str("symbol").unwrap_or("$");
    Ok(format_money_compact(value, symbol))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_with_chosen_symbol() {
        assert_eq!(format_money(12.5, "€", None, false), "€12.50");
        assert_eq!(format_money(-1200.0, "$", None, false), "−$1,200");
        assert_eq!(format_money(5.0, "₹", None, true), "+₹5");
        assert_eq!(format_money(9.999, "CHF", None, false), "CHF 10");
        assert_eq!(format_money_compact(25400.0, "$"), "$25.4k");
        assert_eq!(format_money_compact(125000.0, "$"), "$125k");
        assert_eq!(format_money_compact(9999.0, "$"), "$9,999");
        assert_eq!(format_money_compact(-25400.0, "CHF"), "−CHF 25.4k");
        assert_eq!(format_money(0.0, "$", Some(2), false), "$0.00");
        assert_eq!(format_money(-0.001, "$", None, false), "$0");
    }

    #[test]
    fn parses_user_input() {
        assert_eq!(parse_amount("12,50"), 12.5);
        assert_eq!(parse_amount("1,234.5"), 1234.5);
        assert_eq!(parse_amount(" $40 "), 40.0);
        assert_eq!(parse_amount("1,234"), 1234.0);
        assert!(parse_amount("abc").is_nan());
        assert!(parse_amount("").is_nan());
        assert!(is_positive_amount("12,50"));
        assert!(!is_positive_amount("-5"));
        assert!(!is_positive_amount("0"));
    }
}
