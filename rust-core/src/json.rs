//! Zero-dependency RFC 8259 JSON parser, DOM, fluent object builder, and fast
//! streaming writer tuned for minimal WASM size and JS parity.

use std::fmt::Write;

#[derive(Debug, Clone, PartialEq)]
pub enum JsonValue {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Array(Vec<JsonValue>),
    Object(Vec<(String, JsonValue)>),
}

impl JsonValue {
    #[inline]
    pub fn null() -> Self {
        JsonValue::Null
    }

    #[inline]
    pub fn empty_object() -> Self {
        JsonValue::Object(Vec::new())
    }

    #[inline]
    pub fn is_null(&self) -> bool {
        matches!(self, JsonValue::Null)
    }

    #[inline]
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            JsonValue::Bool(b) => Some(*b),
            _ => None,
        }
    }

    #[inline]
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            JsonValue::Num(n) if n.is_finite() => Some(*n),
            _ => None,
        }
    }

    /// JS-style numeric coercion: accepts finite numbers or numeric strings.
    pub fn as_num_loose(&self) -> Option<f64> {
        match self {
            JsonValue::Num(n) if n.is_finite() => Some(*n),
            JsonValue::Str(s) => {
                let t = s.trim();
                if t.is_empty() {
                    return None;
                }
                parse_js_float_prefix(t)
            }
            JsonValue::Bool(true) => Some(1.0),
            JsonValue::Bool(false) => Some(0.0),
            _ => None,
        }
    }

    /// Strict JS `Number(v)` coercion (empty string -> 0, non-numeric string -> None).
    pub fn as_js_number(&self) -> Option<f64> {
        match self {
            JsonValue::Num(n) if n.is_finite() => Some(*n),
            JsonValue::Str(s) => {
                let t = s.trim();
                if t.is_empty() {
                    return Some(0.0);
                }
                t.parse::<f64>().ok().filter(|v| v.is_finite())
            }
            JsonValue::Bool(true) => Some(1.0),
            JsonValue::Bool(false) => Some(0.0),
            JsonValue::Null => Some(0.0),
            _ => None,
        }
    }

    #[inline]
    pub fn as_i64(&self) -> Option<i64> {
        self.as_f64().map(|n| n as i64)
    }

    #[inline]
    pub fn as_str(&self) -> Option<&str> {
        match self {
            JsonValue::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }

    /// Coerces Str or Num to String (useful for legacy numeric IDs).
    pub fn as_string_loose(&self) -> Option<String> {
        match self {
            JsonValue::Str(s) => Some(s.clone()),
            JsonValue::Num(n) if n.is_finite() => {
                let mut out = String::new();
                format_js_f64(*n, &mut out);
                Some(out)
            }
            JsonValue::Bool(b) => Some(if *b { "true".into() } else { "false".into() }),
            _ => None,
        }
    }

    #[inline]
    pub fn as_array(&self) -> Option<&[JsonValue]> {
        match self {
            JsonValue::Array(a) => Some(a.as_slice()),
            _ => None,
        }
    }

    #[inline]
    pub fn as_array_mut(&mut self) -> Option<&mut Vec<JsonValue>> {
        match self {
            JsonValue::Array(a) => Some(a),
            _ => None,
        }
    }

    #[inline]
    pub fn as_object(&self) -> Option<&[(String, JsonValue)]> {
        match self {
            JsonValue::Object(entries) => Some(entries.as_slice()),
            _ => None,
        }
    }

    #[inline]
    pub fn as_object_mut(&mut self) -> Option<&mut Vec<(String, JsonValue)>> {
        match self {
            JsonValue::Object(entries) => Some(entries),
            _ => None,
        }
    }

    #[inline]
    pub fn get(&self, key: &str) -> Option<&JsonValue> {
        match self {
            JsonValue::Object(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    #[inline]
    pub fn get_mut(&mut self, key: &str) -> Option<&mut JsonValue> {
        match self {
            JsonValue::Object(entries) => {
                entries.iter_mut().find(|(k, _)| k == key).map(|(_, v)| v)
            }
            _ => None,
        }
    }

    #[inline]
    pub fn has_key(&self, key: &str) -> bool {
        self.get(key).is_some()
    }

    #[inline]
    pub fn get_str(&self, key: &str) -> Option<&str> {
        self.get(key).and_then(|v| v.as_str())
    }

    #[inline]
    pub fn get_string_loose(&self, key: &str) -> Option<String> {
        self.get(key).and_then(|v| v.as_string_loose())
    }

    #[inline]
    pub fn get_f64(&self, key: &str) -> Option<f64> {
        self.get(key).and_then(|v| v.as_f64())
    }

    /// Equivalent to JS `Number(obj[key]) || 0`.
    #[inline]
    pub fn get_num(&self, key: &str) -> f64 {
        self.get(key)
            .and_then(|v| v.as_js_number())
            .filter(|n| n.is_finite())
            .unwrap_or(0.0)
    }

    /// Equivalent to JS `parseFloat(obj[key])` fallback.
    #[inline]
    pub fn get_num_loose(&self, key: &str, fallback: f64) -> f64 {
        self.get(key)
            .and_then(|v| v.as_num_loose())
            .filter(|n| n.is_finite())
            .unwrap_or(fallback)
    }

    #[inline]
    pub fn get_bool(&self, key: &str) -> bool {
        self.get(key).map(|v| v.is_truthy()).unwrap_or(false)
    }

    #[inline]
    pub fn get_bool_opt(&self, key: &str) -> Option<bool> {
        self.get(key).and_then(|v| v.as_bool())
    }

    #[inline]
    pub fn get_array(&self, key: &str) -> Option<&[JsonValue]> {
        self.get(key).and_then(|v| v.as_array())
    }

    /// JS truthiness check.
    #[inline]
    pub fn is_truthy(&self) -> bool {
        match self {
            JsonValue::Null => false,
            JsonValue::Bool(b) => *b,
            JsonValue::Num(n) => *n != 0.0 && !n.is_nan(),
            JsonValue::Str(s) => !s.is_empty(),
            JsonValue::Array(_) | JsonValue::Object(_) => true,
        }
    }

    /// Inserts or replaces a key on a `JsonValue::Object`.
    pub fn set(&mut self, key: impl Into<String>, value: JsonValue) {
        if let JsonValue::Object(entries) = self {
            let key = key.into();
            if let Some(pair) = entries.iter_mut().find(|(k, _)| k == &key) {
                pair.1 = value;
            } else {
                entries.push((key, value));
            }
        }
    }

    /// Removes a key from a `JsonValue::Object`.
    pub fn remove(&mut self, key: &str) -> Option<JsonValue> {
        if let JsonValue::Object(entries) = self {
            if let Some(idx) = entries.iter().position(|(k, _)| k == key) {
                return Some(entries.remove(idx).1);
            }
        }
        None
    }

    pub fn to_json_string(&self) -> String {
        let mut out = String::with_capacity(64);
        write_json_value(self, &mut out);
        out
    }
}

impl From<bool> for JsonValue {
    #[inline]
    fn from(b: bool) -> Self {
        JsonValue::Bool(b)
    }
}
impl From<f64> for JsonValue {
    #[inline]
    fn from(n: f64) -> Self {
        if n.is_finite() {
            JsonValue::Num(if n == 0.0 { 0.0 } else { n })
        } else {
            JsonValue::Null
        }
    }
}
impl From<i32> for JsonValue {
    #[inline]
    fn from(n: i32) -> Self {
        JsonValue::Num(n as f64)
    }
}
impl From<i64> for JsonValue {
    #[inline]
    fn from(n: i64) -> Self {
        JsonValue::Num(n as f64)
    }
}
impl From<u32> for JsonValue {
    #[inline]
    fn from(n: u32) -> Self {
        JsonValue::Num(n as f64)
    }
}
impl From<usize> for JsonValue {
    #[inline]
    fn from(n: usize) -> Self {
        JsonValue::Num(n as f64)
    }
}
impl From<&str> for JsonValue {
    #[inline]
    fn from(s: &str) -> Self {
        JsonValue::Str(s.to_owned())
    }
}
impl From<String> for JsonValue {
    #[inline]
    fn from(s: String) -> Self {
        JsonValue::Str(s)
    }
}
impl From<Vec<JsonValue>> for JsonValue {
    #[inline]
    fn from(a: Vec<JsonValue>) -> Self {
        JsonValue::Array(a)
    }
}

/// Fluent builder for `JsonValue::Object`.
pub struct JsonObj(Vec<(String, JsonValue)>);

impl JsonObj {
    #[inline]
    pub fn new() -> Self {
        JsonObj(Vec::new())
    }

    #[inline]
    pub fn with_capacity(cap: usize) -> Self {
        JsonObj(Vec::with_capacity(cap))
    }

    #[inline]
    pub fn field(mut self, k: impl Into<String>, v: impl Into<JsonValue>) -> Self {
        self.0.push((k.into(), v.into()));
        self
    }

    #[inline]
    pub fn opt_str(mut self, k: impl Into<String>, v: Option<&str>) -> Self {
        if let Some(s) = v {
            self.0.push((k.into(), JsonValue::Str(s.to_owned())));
        }
        self
    }

    #[inline]
    pub fn opt_field(mut self, k: impl Into<String>, v: Option<JsonValue>) -> Self {
        if let Some(val) = v {
            self.0.push((k.into(), val));
        }
        self
    }

    #[inline]
    pub fn nullable_str(mut self, k: impl Into<String>, v: Option<&str>) -> Self {
        self.0.push((
            k.into(),
            match v {
                Some(s) => JsonValue::Str(s.to_owned()),
                None => JsonValue::Null,
            },
        ));
        self
    }

    #[inline]
    pub fn nullable_num(mut self, k: impl Into<String>, v: Option<f64>) -> Self {
        self.0.push((
            k.into(),
            match v {
                Some(n) if n.is_finite() => JsonValue::Num(if n == 0.0 { 0.0 } else { n }),
                _ => JsonValue::Null,
            },
        ));
        self
    }

    #[inline]
    pub fn build(self) -> JsonValue {
        JsonValue::Object(self.0)
    }
}

impl Default for JsonObj {
    fn default() -> Self {
        Self::new()
    }
}

/// Fast streaming JSON writer that avoids intermediate DOM allocations.
pub struct JsonWriter {
    pub buf: String,
    need_comma: Vec<bool>,
}

impl JsonWriter {
    pub fn with_capacity(cap: usize) -> Self {
        JsonWriter {
            buf: String::with_capacity(cap),
            need_comma: Vec::with_capacity(8),
        }
    }

    #[inline]
    fn comma_if_needed(&mut self) {
        if let Some(flag) = self.need_comma.last_mut() {
            if *flag {
                self.buf.push(',');
            } else {
                *flag = true;
            }
        }
    }

    #[inline]
    pub fn begin_obj(&mut self) {
        self.comma_if_needed();
        self.buf.push('{');
        self.need_comma.push(false);
    }

    #[inline]
    pub fn end_obj(&mut self) {
        self.need_comma.pop();
        self.buf.push('}');
    }

    #[inline]
    pub fn begin_arr(&mut self) {
        self.comma_if_needed();
        self.buf.push('[');
        self.need_comma.push(false);
    }

    #[inline]
    pub fn end_arr(&mut self) {
        self.need_comma.pop();
        self.buf.push(']');
    }

    #[inline]
    pub fn key(&mut self, k: &str) {
        self.comma_if_needed();
        write_escaped_str(k, &mut self.buf);
        self.buf.push(':');
        // Next value is the value for this key, so don't emit a comma before it.
        if let Some(flag) = self.need_comma.last_mut() {
            *flag = false;
        }
    }

    #[inline]
    fn mark_val_written(&mut self) {
        if let Some(flag) = self.need_comma.last_mut() {
            *flag = true;
        }
    }

    #[inline]
    pub fn str(&mut self, s: &str) {
        self.comma_if_needed();
        write_escaped_str(s, &mut self.buf);
        self.mark_val_written();
    }

    #[inline]
    pub fn num(&mut self, n: f64) {
        self.comma_if_needed();
        format_js_f64(n, &mut self.buf);
        self.mark_val_written();
    }

    #[inline]
    pub fn int(&mut self, n: i64) {
        self.comma_if_needed();
        let _ = write!(self.buf, "{}", n);
        self.mark_val_written();
    }

    #[inline]
    pub fn bool(&mut self, b: bool) {
        self.comma_if_needed();
        self.buf.push_str(if b { "true" } else { "false" });
        self.mark_val_written();
    }

    #[inline]
    pub fn null(&mut self) {
        self.comma_if_needed();
        self.buf.push_str("null");
        self.mark_val_written();
    }

    #[inline]
    pub fn value(&mut self, v: &JsonValue) {
        self.comma_if_needed();
        write_json_value(v, &mut self.buf);
        self.mark_val_written();
    }

    #[inline]
    pub fn kv_str(&mut self, k: &str, v: &str) {
        self.key(k);
        self.str(v);
    }

    #[inline]
    pub fn kv_num(&mut self, k: &str, v: f64) {
        self.key(k);
        self.num(v);
    }

    #[inline]
    pub fn kv_int(&mut self, k: &str, v: i64) {
        self.key(k);
        self.int(v);
    }

    #[inline]
    pub fn kv_bool(&mut self, k: &str, v: bool) {
        self.key(k);
        self.bool(v);
    }

    #[inline]
    pub fn kv_null(&mut self, k: &str) {
        self.key(k);
        self.null();
    }

    #[inline]
    pub fn kv_val(&mut self, k: &str, v: &JsonValue) {
        self.key(k);
        self.value(v);
    }

    pub fn finish(self) -> String {
        self.buf
    }
}

/// JS `parseFloat`-style prefix float parser.
pub fn parse_js_float_prefix(s: &str) -> Option<f64> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let start = i;
    if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
        i += 1;
    }
    let mut has_digit = false;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        has_digit = true;
        i += 1;
    }
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            has_digit = true;
            i += 1;
        }
    }
    if !has_digit {
        return None;
    }
    let exp_start = i;
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        let mut exp_digits = false;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            exp_digits = true;
            i += 1;
        }
        if !exp_digits {
            i = exp_start;
        }
    }
    s[start..i].parse::<f64>().ok().filter(|v| v.is_finite())
}

#[inline]
pub fn format_js_f64(n: f64, out: &mut String) {
    if !n.is_finite() {
        out.push_str("null");
    } else if n == 0.0 {
        out.push('0');
    } else if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
        let _ = write!(out, "{}", n as i64);
    } else {
        let _ = write!(out, "{}", n);
    }
}

pub fn write_escaped_str(s: &str, out: &mut String) {
    out.push('"');
    let bytes = s.as_bytes();
    let mut last = 0;
    for (i, &b) in bytes.iter().enumerate() {
        let esc = match b {
            b'"' => "\\\"",
            b'\\' => "\\\\",
            0x08 => "\\b",
            0x0c => "\\f",
            b'\n' => "\\n",
            b'\r' => "\\r",
            b'\t' => "\\t",
            0x00..=0x1f => {
                if i > last {
                    out.push_str(&s[last..i]);
                }
                let _ = write!(out, "\\u{:04x}", b);
                last = i + 1;
                continue;
            }
            _ => continue,
        };
        if i > last {
            out.push_str(&s[last..i]);
        }
        out.push_str(esc);
        last = i + 1;
    }
    if last < bytes.len() {
        out.push_str(&s[last..]);
    }
    out.push('"');
}

pub fn write_json_value(v: &JsonValue, out: &mut String) {
    match v {
        JsonValue::Null => out.push_str("null"),
        JsonValue::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        JsonValue::Num(n) => format_js_f64(*n, out),
        JsonValue::Str(s) => write_escaped_str(s, out),
        JsonValue::Array(arr) => {
            out.push('[');
            for (i, item) in arr.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json_value(item, out);
            }
            out.push(']');
        }
        JsonValue::Object(entries) => {
            out.push('{');
            for (i, (k, val)) in entries.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_escaped_str(k, out);
                out.push(':');
                write_json_value(val, out);
            }
            out.push('}');
        }
    }
}

pub fn to_json(v: &JsonValue) -> String {
    v.to_json_string()
}

pub fn parse_json(input: &str) -> Result<JsonValue, String> {
    let mut parser = Parser {
        bytes: input.as_bytes(),
        src: input,
        pos: 0,
        depth: 0,
    };
    let val = parser.parse_value()?;
    parser.skip_ws();
    if parser.pos != parser.bytes.len() {
        return Err(format!("Unexpected trailing data at byte {}", parser.pos));
    }
    Ok(val)
}

/// Extract the first JSON object or array out of a chatty LLM reply (matches `gemini.js`).
pub fn extract_json(text: &str) -> Result<JsonValue, String> {
    if text.is_empty() {
        return Err("Empty response".into());
    }
    // Strip ```json (case-insensitive) and ``` fences.
    let mut cleaned = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(idx) = rest.find("```") {
        cleaned.push_str(&rest[..idx]);
        rest = &rest[idx + 3..];
        if rest.len() >= 4 && rest[..4].eq_ignore_ascii_case("json") {
            rest = &rest[4..];
        }
    }
    cleaned.push_str(rest);
    let trimmed = cleaned.trim();
    if let Ok(v) = parse_json(trimmed) {
        return Ok(v);
    }
    let start = trimmed
        .find(|c| c == '{' || c == '[')
        .ok_or_else(|| "No JSON found".to_owned())?;
    let open = trimmed.as_bytes()[start];
    let close = if open == b'{' { '}' } else { ']' };
    let end = trimmed
        .rfind(close)
        .ok_or_else(|| "No JSON found".to_owned())?;
    if end <= start {
        return Err("No JSON found".into());
    }
    parse_json(&trimmed[start..=end])
}

struct Parser<'a> {
    bytes: &'a [u8],
    src: &'a str,
    pos: usize,
    depth: usize,
}

const MAX_DEPTH: usize = 256;

impl<'a> Parser<'a> {
    #[inline]
    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b' ' | b'\t' | b'\r' | b'\n' => self.pos += 1,
                _ => break,
            }
        }
    }

    #[inline]
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self) -> Result<JsonValue, String> {
        self.skip_ws();
        let b = self
            .peek()
            .ok_or_else(|| "Unexpected end of JSON".to_owned())?;
        match b {
            b'n' => self.parse_literal(b"null", JsonValue::Null),
            b't' => self.parse_literal(b"true", JsonValue::Bool(true)),
            b'f' => self.parse_literal(b"false", JsonValue::Bool(false)),
            b'"' => self.parse_string().map(JsonValue::Str),
            b'[' => self.parse_array(),
            b'{' => self.parse_object(),
            b'-' | b'0'..=b'9' => self.parse_number(),
            _ => Err(format!("Unexpected byte 0x{:02x} at {}", b, self.pos)),
        }
    }

    fn parse_literal(&mut self, lit: &[u8], val: JsonValue) -> Result<JsonValue, String> {
        if self.bytes.len() - self.pos >= lit.len()
            && &self.bytes[self.pos..self.pos + lit.len()] == lit
        {
            self.pos += lit.len();
            Ok(val)
        } else {
            Err(format!("Invalid literal at {}", self.pos))
        }
    }

    fn parse_number(&mut self) -> Result<JsonValue, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => {
                self.pos += 1;
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(format!("Invalid number at {}", start)),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(format!("Invalid decimal at {}", self.pos));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(format!("Invalid exponent at {}", self.pos));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        let s = &self.src[start..self.pos];
        let n = s
            .parse::<f64>()
            .map_err(|_| format!("Invalid float '{}'", s))?;
        Ok(JsonValue::Num(if n == 0.0 { 0.0 } else { n }))
    }

    fn parse_string(&mut self) -> Result<String, String> {
        if self.peek() != Some(b'"') {
            return Err(format!("Expected '\"' at {}", self.pos));
        }
        self.pos += 1;
        let start = self.pos;
        // Fast path: scan for closing quote with no escapes.
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                let s = self.src[start..self.pos].to_owned();
                self.pos += 1;
                return Ok(s);
            }
            if b == b'\\' || b < 0x20 {
                break;
            }
            self.pos += 1;
        }
        let mut out = String::from(&self.src[start..self.pos]);
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                self.pos += 1;
                return Ok(out);
            }
            if b < 0x20 {
                return Err(format!("Unescaped control char at {}", self.pos));
            }
            if b == b'\\' {
                self.pos += 1;
                let esc = self
                    .peek()
                    .ok_or_else(|| "Unexpected end in escape".to_owned())?;
                self.pos += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\u{0008}'),
                    b'f' => out.push('\u{000c}'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let code = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&code) {
                            // High surrogate: expect \uXXXX low surrogate.
                            if self.pos + 6 <= self.bytes.len()
                                && self.bytes[self.pos] == b'\\'
                                && self.bytes[self.pos + 1] == b'u'
                            {
                                self.pos += 2;
                                let low = self.parse_hex4()?;
                                if (0xDC00..=0xDFFF).contains(&low) {
                                    let cp = 0x10000
                                        + (((code as u32 - 0xD800) << 10) | (low as u32 - 0xDC00));
                                    if let Some(ch) = char::from_u32(cp) {
                                        out.push(ch);
                                    } else {
                                        out.push(char::REPLACEMENT_CHARACTER);
                                    }
                                } else {
                                    out.push(char::REPLACEMENT_CHARACTER);
                                }
                            } else {
                                out.push(char::REPLACEMENT_CHARACTER);
                            }
                        } else if (0xDC00..=0xDFFF).contains(&code) {
                            out.push(char::REPLACEMENT_CHARACTER);
                        } else if let Some(ch) = char::from_u32(code as u32) {
                            out.push(ch);
                        } else {
                            out.push(char::REPLACEMENT_CHARACTER);
                        }
                    }
                    _ => return Err(format!("Invalid escape '\\{}' at {}", esc as char, self.pos)),
                }
            } else {
                let seg_start = self.pos;
                self.pos += 1;
                while self.pos < self.bytes.len() {
                    let c = self.bytes[self.pos];
                    if c == b'"' || c == b'\\' || c < 0x20 {
                        break;
                    }
                    self.pos += 1;
                }
                out.push_str(&self.src[seg_start..self.pos]);
            }
        }
        Err("Unterminated string".into())
    }

    fn parse_hex4(&mut self) -> Result<u16, String> {
        if self.pos + 4 > self.bytes.len() {
            return Err("Truncated \\u escape".into());
        }
        let mut val: u16 = 0;
        for _ in 0..4 {
            let b = self.bytes[self.pos];
            self.pos += 1;
            let d = match b {
                b'0'..=b'9' => (b - b'0') as u16,
                b'a'..=b'f' => (b - b'a' + 10) as u16,
                b'A'..=b'F' => (b - b'A' + 10) as u16,
                _ => return Err(format!("Invalid hex digit at {}", self.pos - 1)),
            };
            val = (val << 4) | d;
        }
        Ok(val)
    }

    fn parse_array(&mut self) -> Result<JsonValue, String> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err("JSON nesting too deep".into());
        }
        self.pos += 1; // '['
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            self.depth -= 1;
            return Ok(JsonValue::Array(items));
        }
        loop {
            items.push(self.parse_value()?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    self.depth -= 1;
                    return Ok(JsonValue::Array(items));
                }
                _ => return Err(format!("Expected ',' or ']' at {}", self.pos)),
            }
        }
    }

    fn parse_object(&mut self) -> Result<JsonValue, String> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err("JSON nesting too deep".into());
        }
        self.pos += 1; // '{'
        let mut entries = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            self.depth -= 1;
            return Ok(JsonValue::Object(entries));
        }
        loop {
            self.skip_ws();
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(format!("Expected ':' at {}", self.pos));
            }
            self.pos += 1;
            let val = self.parse_value()?;
            // Duplicate key: last one wins (JS JSON.parse behavior).
            if let Some(existing) = entries.iter_mut().find(|(k, _)| k == &key) {
                existing.1 = val;
            } else {
                entries.push((key, val));
            }
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    self.depth -= 1;
                    return Ok(JsonValue::Object(entries));
                }
                _ => return Err(format!("Expected ',' or '}}' at {}", self.pos)),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_surrogates() {
        let raw = r#"{"a":1,"b":"hello \"world\" \uD83D\uDD01 \u2192 €","c":[true,false,null,-12.5,0]}"#;
        let v = parse_json(raw).unwrap();
        assert_eq!(v.get_str("b").unwrap(), "hello \"world\" 🔁 → €");
        let ser = to_json(&v);
        let v2 = parse_json(&ser).unwrap();
        assert_eq!(v, v2);
    }

    #[test]
    fn extract_json_from_chatty_text() {
        let v = extract_json("```json\n{\"amount\": 5}\n```").unwrap();
        assert_eq!(v.get_num("amount"), 5.0);
        let arr = extract_json("Sure! [{\"id\":\"1\",\"newLimit\":50}] hope that helps").unwrap();
        assert_eq!(arr.as_array().unwrap().len(), 1);
    }

    #[test]
    fn writer_produces_valid_json() {
        let mut w = JsonWriter::with_capacity(64);
        w.begin_obj();
        w.kv_str("name", "Grocery");
        w.kv_num("amount", 12.5);
        w.key("tags");
        w.begin_arr();
        w.str("food");
        w.str("weekly");
        w.end_arr();
        w.end_obj();
        let out = w.finish();
        assert_eq!(out, r#"{"name":"Grocery","amount":12.5,"tags":["food","weekly"]}"#);
    }
}
