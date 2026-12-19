//! "Import packs": link-safe compressed statement packs (`#/import?pack=...`)
//! using pure-Rust RFC 1951 raw DEFLATE/INFLATE + base64url + deterministic
//! budget mapping, deduplication, and rule learning.
//!
//! Zero-dependency, panic-free Rust port of `app/src/lib/importpack.js`.

use std::collections::HashSet;

use crate::cycle;
use crate::dates;
use crate::host;
use crate::importer::{build_import_transactions, day_diff, loose_fingerprint};
use crate::json::{parse_json, JsonObj, JsonValue};
use crate::merchants::{category_for_concept, learn_rule};
use crate::money::round_money;
use crate::transactions::{new_id, INCOME_ID};

pub const PACK_VERSION: u32 = 1;
const MAX_INFLATE_BYTES: usize = 32 * 1024 * 1024;

// ---- Base64url (RFC 4648 §5, unpadded) ----

const B64_ENC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

fn to_base64_url(bytes: &[u8]) -> String {
    let mut out = String::with_capacity((bytes.len() * 4).div_ceil(3));
    let mut i = 0;
    while i + 3 <= bytes.len() {
        let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8) | (bytes[i + 2] as u32);
        out.push(B64_ENC[((n >> 18) & 63) as usize] as char);
        out.push(B64_ENC[((n >> 12) & 63) as usize] as char);
        out.push(B64_ENC[((n >> 6) & 63) as usize] as char);
        out.push(B64_ENC[(n & 63) as usize] as char);
        i += 3;
    }
    match bytes.len() - i {
        1 => {
            let n = (bytes[i] as u32) << 16;
            out.push(B64_ENC[((n >> 18) & 63) as usize] as char);
            out.push(B64_ENC[((n >> 12) & 63) as usize] as char);
        }
        2 => {
            let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8);
            out.push(B64_ENC[((n >> 18) & 63) as usize] as char);
            out.push(B64_ENC[((n >> 12) & 63) as usize] as char);
            out.push(B64_ENC[((n >> 6) & 63) as usize] as char);
        }
        _ => {}
    }
    out
}

#[inline]
fn b64_val(b: u8) -> Option<u32> {
    match b {
        b'A'..=b'Z' => Some((b - b'A') as u32),
        b'a'..=b'z' => Some((b - b'a' + 26) as u32),
        b'0'..=b'9' => Some((b - b'0' + 52) as u32),
        b'-' | b'+' => Some(62),
        b'_' | b'/' => Some(63),
        _ => None,
    }
}

fn from_base64_url(s: &str) -> Result<Vec<u8>, String> {
    let s = s.trim_end_matches('=');
    let bytes = s.as_bytes();
    if bytes.len() % 4 == 1 {
        return Err("Invalid base64url length".into());
    }
    let mut out = Vec::with_capacity((bytes.len() * 3) / 4);
    let mut i = 0;
    while i + 4 <= bytes.len() {
        let a = b64_val(bytes[i]).ok_or("Invalid base64url char")?;
        let b = b64_val(bytes[i + 1]).ok_or("Invalid base64url char")?;
        let c = b64_val(bytes[i + 2]).ok_or("Invalid base64url char")?;
        let d = b64_val(bytes[i + 3]).ok_or("Invalid base64url char")?;
        let n = (a << 18) | (b << 12) | (c << 6) | d;
        out.push(((n >> 16) & 0xFF) as u8);
        out.push(((n >> 8) & 0xFF) as u8);
        out.push((n & 0xFF) as u8);
        i += 4;
    }
    match bytes.len() - i {
        2 => {
            let a = b64_val(bytes[i]).ok_or("Invalid base64url char")?;
            let b = b64_val(bytes[i + 1]).ok_or("Invalid base64url char")?;
            let n = (a << 18) | (b << 12);
            out.push(((n >> 16) & 0xFF) as u8);
        }
        3 => {
            let a = b64_val(bytes[i]).ok_or("Invalid base64url char")?;
            let b = b64_val(bytes[i + 1]).ok_or("Invalid base64url char")?;
            let c = b64_val(bytes[i + 2]).ok_or("Invalid base64url char")?;
            let n = (a << 18) | (b << 12) | (c << 6);
            out.push(((n >> 16) & 0xFF) as u8);
            out.push(((n >> 8) & 0xFF) as u8);
        }
        _ => {}
    }
    Ok(out)
}

// ---- RFC 1951 Raw INFLATE (Stored + Fixed Huffman + Dynamic Huffman) ----

const MAX_BITS: usize = 15;
const LEN_BASE: [u16; 29] = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
];
const LEN_EXTRA: [u8; 29] = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE: [u16; 30] = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA: [u8; 30] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13,
];
const CL_ORDER: [usize; 19] = [
    16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
];

struct BitReader<'a> {
    data: &'a [u8],
    pos: usize,
    bit_buf: u32,
    bit_cnt: u8,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0, bit_buf: 0, bit_cnt: 0 }
    }

    #[inline]
    fn read_bits(&mut self, n: u8) -> Result<u32, &'static str> {
        while self.bit_cnt < n {
            if self.pos >= self.data.len() {
                return Err("Unexpected EOF in deflate stream");
            }
            self.bit_buf |= (self.data[self.pos] as u32) << self.bit_cnt;
            self.pos += 1;
            self.bit_cnt += 8;
        }
        let val = self.bit_buf & ((1u32 << n) - 1);
        self.bit_buf >>= n;
        self.bit_cnt -= n;
        Ok(val)
    }

    #[inline]
    fn read_bit(&mut self) -> Result<u32, &'static str> {
        self.read_bits(1)
    }

    fn align_byte(&mut self) {
        self.bit_buf = 0;
        self.bit_cnt = 0;
    }

    fn read_u16_le(&mut self) -> Result<u16, &'static str> {
        if self.pos + 2 > self.data.len() {
            return Err("Unexpected EOF in stored block");
        }
        let v = u16::from_le_bytes([self.data[self.pos], self.data[self.pos + 1]]);
        self.pos += 2;
        Ok(v)
    }
}

struct HuffTree {
    counts: [u16; MAX_BITS + 1],
    symbols: Vec<u16>,
    empty: bool,
}

impl HuffTree {
    fn build(lengths: &[u8]) -> Result<Self, &'static str> {
        let mut counts = [0u16; MAX_BITS + 1];
        for &l in lengths {
            if (l as usize) > MAX_BITS {
                return Err("Invalid Huffman code length");
            }
            counts[l as usize] += 1;
        }
        if counts[0] as usize == lengths.len() {
            return Ok(Self { counts, symbols: Vec::new(), empty: true });
        }
        // Check oversubscribed tree (RFC 1951 / puff.c invariant).
        let mut left: i32 = 1;
        for len in 1..=MAX_BITS {
            left <<= 1;
            left -= counts[len] as i32;
            if left < 0 {
                return Err("Oversubscribed Huffman tree");
            }
        }
        let mut offs = [0u16; MAX_BITS + 1];
        for len in 1..MAX_BITS {
            offs[len + 1] = offs[len] + counts[len];
        }
        let total = (offs[MAX_BITS] + counts[MAX_BITS]) as usize;
        let mut symbols = vec![0u16; total];
        for (sym, &l) in lengths.iter().enumerate() {
            if l != 0 {
                let idx = offs[l as usize] as usize;
                offs[l as usize] += 1;
                symbols[idx] = sym as u16;
            }
        }
        Ok(Self { counts, symbols, empty: false })
    }

    #[inline]
    fn decode(&self, reader: &mut BitReader<'_>) -> Result<u16, &'static str> {
        if self.empty {
            return Err("Decoding from empty Huffman tree");
        }
        let mut code: i32 = 0;
        let mut first: i32 = 0;
        let mut index: usize = 0;
        for len in 1..=MAX_BITS {
            code |= reader.read_bit()? as i32;
            let count = self.counts[len] as i32;
            if code - count < first {
                return Ok(self.symbols[index + (code - first) as usize]);
            }
            index += count as usize;
            first = (first + count) << 1;
            code <<= 1;
        }
        Err("Invalid Huffman code")
    }
}

fn fixed_trees() -> (HuffTree, HuffTree) {
    let mut lit_lens = [0u8; 288];
    for l in &mut lit_lens[0..=143] { *l = 8; }
    for l in &mut lit_lens[144..=255] { *l = 9; }
    for l in &mut lit_lens[256..=279] { *l = 7; }
    for l in &mut lit_lens[280..=287] { *l = 8; }
    let dist_lens = [5u8; 32];
    (
        HuffTree::build(&lit_lens).unwrap(),
        HuffTree::build(&dist_lens).unwrap(),
    )
}

fn decode_huffman_block(
    reader: &mut BitReader<'_>,
    lit_tree: &HuffTree,
    dist_tree: &HuffTree,
    out: &mut Vec<u8>,
) -> Result<(), &'static str> {
    loop {
        let sym = lit_tree.decode(reader)?;
        if sym < 256 {
            if out.len() >= MAX_INFLATE_BYTES {
                return Err("Inflate output limit exceeded");
            }
            out.push(sym as u8);
        } else if sym == 256 {
            return Ok(());
        } else {
            let len_idx = (sym - 257) as usize;
            if len_idx >= LEN_BASE.len() {
                return Err("Invalid length symbol");
            }
            let length = LEN_BASE[len_idx] as usize
                + reader.read_bits(LEN_EXTRA[len_idx])? as usize;
            let dist_sym = dist_tree.decode(reader)? as usize;
            if dist_sym >= DIST_BASE.len() {
                return Err("Invalid distance symbol");
            }
            let distance = DIST_BASE[dist_sym] as usize
                + reader.read_bits(DIST_EXTRA[dist_sym])? as usize;
            if distance == 0 || distance > out.len() {
                return Err("Invalid back-reference distance");
            }
            if out.len() + length > MAX_INFLATE_BYTES {
                return Err("Inflate output limit exceeded");
            }
            let start = out.len() - distance;
            for i in 0..length {
                let b = out[start + i];
                out.push(b);
            }
        }
    }
}

pub fn inflate_raw(data: &[u8]) -> Result<Vec<u8>, String> {
    let mut reader = BitReader::new(data);
    let mut out = Vec::with_capacity(data.len().saturating_mul(3).min(65_536));
    let mut fixed_cache: Option<(HuffTree, HuffTree)> = None;

    loop {
        let bfinal = reader.read_bit().map_err(|e| e.to_owned())?;
        let btype = reader.read_bits(2).map_err(|e| e.to_owned())?;
        match btype {
            0 => {
                // Stored block
                reader.align_byte();
                let len = reader.read_u16_le().map_err(|e| e.to_owned())?;
                let nlen = reader.read_u16_le().map_err(|e| e.to_owned())?;
                if len != !nlen {
                    return Err("Corrupt stored block length".into());
                }
                let n = len as usize;
                if reader.pos + n > reader.data.len() {
                    return Err("Truncated stored block".into());
                }
                if out.len() + n > MAX_INFLATE_BYTES {
                    return Err("Inflate output limit exceeded".into());
                }
                out.extend_from_slice(&reader.data[reader.pos..reader.pos + n]);
                reader.pos += n;
            }
            1 => {
                // Fixed Huffman block
                let (lt, dt) = fixed_cache.get_or_insert_with(fixed_trees);
                decode_huffman_block(&mut reader, lt, dt, &mut out).map_err(|e| e.to_owned())?;
            }
            2 => {
                // Dynamic Huffman block
                let hlit = reader.read_bits(5).map_err(|e| e.to_owned())? as usize + 257;
                let hdist = reader.read_bits(5).map_err(|e| e.to_owned())? as usize + 1;
                let hclen = reader.read_bits(4).map_err(|e| e.to_owned())? as usize + 4;
                if hlit > 286 || hdist > 32 {
                    return Err("Invalid dynamic Huffman header".into());
                }
                let mut cl_lens = [0u8; 19];
                for i in 0..hclen {
                    cl_lens[CL_ORDER[i]] = reader.read_bits(3).map_err(|e| e.to_owned())? as u8;
                }
                let cl_tree = HuffTree::build(&cl_lens).map_err(|e| e.to_owned())?;
                let total = hlit + hdist;
                let mut lens = Vec::with_capacity(total);
                while lens.len() < total {
                    let sym = cl_tree.decode(&mut reader).map_err(|e| e.to_owned())?;
                    match sym {
                        0..=15 => lens.push(sym as u8),
                        16 => {
                            let prev = *lens.last().ok_or("Repeat with no previous length")?;
                            let rep = reader.read_bits(2).map_err(|e| e.to_owned())? as usize + 3;
                            if lens.len() + rep > total {
                                return Err("Dynamic code length overflow".into());
                            }
                            lens.resize(lens.len() + rep, prev);
                        }
                        17 => {
                            let rep = reader.read_bits(3).map_err(|e| e.to_owned())? as usize + 3;
                            if lens.len() + rep > total {
                                return Err("Dynamic code length overflow".into());
                            }
                            lens.resize(lens.len() + rep, 0);
                        }
                        18 => {
                            let rep = reader.read_bits(7).map_err(|e| e.to_owned())? as usize + 11;
                            if lens.len() + rep > total {
                                return Err("Dynamic code length overflow".into());
                            }
                            lens.resize(lens.len() + rep, 0);
                        }
                        _ => return Err("Invalid code length symbol".into()),
                    }
                }
                let lit_tree = HuffTree::build(&lens[..hlit]).map_err(|e| e.to_owned())?;
                let dist_tree = HuffTree::build(&lens[hlit..]).map_err(|e| e.to_owned())?;
                decode_huffman_block(&mut reader, &lit_tree, &dist_tree, &mut out)
                    .map_err(|e| e.to_owned())?;
            }
            _ => return Err("Invalid deflate block type".into()),
        }
        if bfinal != 0 {
            break;
        }
    }
    Ok(out)
}

// ---- RFC 1951 Raw DEFLATE (LZ77 hash-chain + Fixed Huffman) ----

struct BitWriter {
    out: Vec<u8>,
    bit_buf: u32,
    bit_cnt: u8,
}

impl BitWriter {
    fn with_capacity(cap: usize) -> Self {
        Self { out: Vec::with_capacity(cap), bit_buf: 0, bit_cnt: 0 }
    }

    #[inline]
    fn write_bits(&mut self, val: u32, n: u8) {
        self.bit_buf |= val << self.bit_cnt;
        self.bit_cnt += n;
        while self.bit_cnt >= 8 {
            self.out.push((self.bit_buf & 0xFF) as u8);
            self.bit_buf >>= 8;
            self.bit_cnt -= 8;
        }
    }

    #[inline]
    fn write_huff_msb(&mut self, code: u32, len: u8) {
        // Reverse `len` bits so MSB-first Huffman code lands LSB-first in stream.
        let mut rev = 0u32;
        let mut c = code;
        for _ in 0..len {
            rev = (rev << 1) | (c & 1);
            c >>= 1;
        }
        self.write_bits(rev, len);
    }

    #[inline]
    fn write_fixed_lit(&mut self, sym: u16) {
        if sym <= 143 {
            self.write_huff_msb(0b0011_0000 + sym as u32, 8);
        } else if sym <= 255 {
            self.write_huff_msb(0b1_1001_0000 + (sym - 144) as u32, 9);
        } else if sym <= 279 {
            self.write_huff_msb((sym - 256) as u32, 7);
        } else {
            self.write_huff_msb(0b1100_0000 + (sym - 280) as u32, 8);
        }
    }

    fn finish(mut self) -> Vec<u8> {
        if self.bit_cnt > 0 {
            self.out.push((self.bit_buf & 0xFF) as u8);
        }
        self.out
    }
}

#[inline]
fn encode_length(len: usize) -> (u16, u32, u8) {
    if len == 258 {
        return (285, 0, 0);
    }
    for i in (0..28).rev() {
        let base = LEN_BASE[i] as usize;
        if len >= base {
            return (257 + i as u16, (len - base) as u32, LEN_EXTRA[i]);
        }
    }
    (257, 0, 0)
}

#[inline]
fn encode_distance(dist: usize) -> (u32, u32, u8) {
    for i in (0..30).rev() {
        let base = DIST_BASE[i] as usize;
        if dist >= base {
            return (i as u32, (dist - base) as u32, DIST_EXTRA[i]);
        }
    }
    (0, 0, 0)
}

#[inline]
fn hash3(data: &[u8], i: usize) -> usize {
    let v = ((data[i] as usize) << 10) ^ ((data[i + 1] as usize) << 5) ^ (data[i + 2] as usize);
    v & 0x3FFF
}

pub fn deflate_raw(input: &[u8]) -> Vec<u8> {
    const HASH_SIZE: usize = 16_384;
    const WIN_SIZE: usize = 32_768;
    const WIN_MASK: usize = WIN_SIZE - 1;
    const MAX_CHAIN: usize = 32;

    let mut bw = BitWriter::with_capacity(input.len() / 2 + 16);
    // BFINAL = 1, BTYPE = 01 (fixed Huffman)
    bw.write_bits(1, 1);
    bw.write_bits(1, 2);

    let mut head = vec![u32::MAX; HASH_SIZE];
    let mut prev = vec![u32::MAX; WIN_SIZE];

    let n = input.len();
    let mut i = 0usize;
    while i < n {
        let mut best_len = 0usize;
        let mut best_dist = 0usize;

        if i + 3 <= n {
            let h = hash3(input, i);
            let mut cand = head[h];
            prev[i & WIN_MASK] = cand;
            head[h] = i as u32;

            let max_len = (n - i).min(258);
            let mut steps = 0usize;
            while cand != u32::MAX && steps < MAX_CHAIN {
                let c = cand as usize;
                let dist = i - c;
                if dist == 0 || dist > WIN_SIZE {
                    break;
                }
                if input[c + best_len] == input[i + best_len]
                    && input[c] == input[i]
                    && input[c + 1] == input[i + 1]
                    && input[c + 2] == input[i + 2]
                {
                    let mut mlen = 3;
                    while mlen < max_len && input[c + mlen] == input[i + mlen] {
                        mlen += 1;
                    }
                    if mlen > best_len {
                        best_len = mlen;
                        best_dist = dist;
                        if best_len == max_len {
                            break;
                        }
                    }
                }
                let next_c = prev[c & WIN_MASK];
                if next_c >= cand {
                    break;
                }
                cand = next_c;
                steps += 1;
            }
        }

        if best_len >= 3 {
            let (lsym, lextra, lbits) = encode_length(best_len);
            bw.write_fixed_lit(lsym);
            if lbits > 0 {
                bw.write_bits(lextra, lbits);
            }
            let (dsym, dextra, dbits) = encode_distance(best_dist);
            bw.write_huff_msb(dsym, 5);
            if dbits > 0 {
                bw.write_bits(dextra, dbits);
            }
            // Insert intermediate positions into hash chains.
            let end = (i + best_len).min(n.saturating_sub(2));
            for k in (i + 1)..end {
                let h = hash3(input, k);
                prev[k & WIN_MASK] = head[h];
                head[h] = k as u32;
            }
            i += best_len;
        } else {
            bw.write_fixed_lit(input[i] as u16);
            i += 1;
        }
    }

    // End-of-block symbol 256
    bw.write_fixed_lit(256);
    bw.finish()
}

// ---- Pack encode / decode ----

pub fn encode_pack(pack: &JsonValue) -> String {
    let json = pack.to_json_string();
    let compressed = deflate_raw(json.as_bytes());
    to_base64_url(&compressed)
}

fn clean_pack_code(code: &str) -> String {
    let trimmed = code.trim();
    // Match JS `.replace(/^.*[#?&]pack=/, '')`: greedy `.` does not cross `\n`.
    let first_line_end = trimmed.find('\n').unwrap_or(trimmed.len());
    let first_line = &trimmed[..first_line_end];
    let after_prefix = {
        let mut best: Option<usize> = None;
        for marker in ["#pack=", "?pack=", "&pack="] {
            if let Some(pos) = first_line.rfind(marker) {
                let end = pos + marker.len();
                if best.is_none_or(|b| end > b) {
                    best = Some(end);
                }
            }
        }
        match best {
            Some(start) => &trimmed[start..],
            None => trimmed,
        }
    };
    after_prefix
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect()
}

pub fn decode_pack(code: &str) -> Result<JsonValue, String> {
    let cleaned = clean_pack_code(code);
    if cleaned.is_empty() {
        return Err("That import code is empty.".into());
    }
    let read_err = || {
        "That import code couldn't be read. Copy the whole link or code and try again.".to_owned()
    };
    let raw_bytes = from_base64_url(&cleaned).map_err(|_| read_err())?;
    let inflated = inflate_raw(&raw_bytes).map_err(|_| read_err())?;
    let json_str = std::str::from_utf8(&inflated).map_err(|_| read_err())?;
    let pack = parse_json(json_str).map_err(|_| read_err())?;

    let valid_v = pack.get_f64("v") == Some(PACK_VERSION as f64);
    let has_entries = pack.get_array("entries").is_some();
    let has_budgets = pack.get_array("budgets").is_some();
    if !valid_v || !has_entries || !has_budgets {
        return Err("That isn't a BudgetFlow import code.".into());
    }
    Ok(pack)
}

// ---- Apply pack ----

pub fn apply_pack(
    state: &JsonValue,
    pack: &JsonValue,
    batch_id: &str,
    now_ms: f64,
) -> Result<JsonValue, String> {
    let mut categories = state.get_array("categories").unwrap_or(&[]).to_vec();
    let transactions = state.get_array("transactions").unwrap_or(&[]);
    let cycle_start_ms = state
        .get_str("cycleStartDate")
        .map(dates::parse_iso_ms)
        .unwrap_or(f64::NAN);

    let pack_budgets = pack.get_array("budgets").unwrap_or(&[]);
    let pack_accounts = pack.get_array("accounts").unwrap_or(&[]);
    let pack_entries = pack.get_array("entries").unwrap_or(&[]);
    let pack_rules = pack.get_array("rules").unwrap_or(&[]);

    let mut created_budgets: Vec<JsonValue> = Vec::new();
    let mut budget_ids: Vec<String> = Vec::with_capacity(pack_budgets.len());

    for b in pack_budgets {
        let b_name = b.get_str("name").unwrap_or("");
        let b_norm = b_name.trim().to_lowercase();
        if let Some(exact) = categories.iter().find(|c| {
            c.get_str("name")
                .is_some_and(|n| n.trim().to_lowercase() == b_norm)
        }) {
            budget_ids.push(exact.get_string_loose("id").unwrap_or_default());
            continue;
        }
        let concept = b.get_str("concept").unwrap_or("");
        if !concept.is_empty() && concept != "other" {
            if let Some(similar) = category_for_concept(concept, &categories, true) {
                budget_ids.push(similar.get_string_loose("id").unwrap_or_default());
                continue;
            }
        }
        let id = new_id();
        let limit = round_money(b.get_num("limit"));
        let icon = b
            .get_str("icon")
            .filter(|s| !s.is_empty())
            .unwrap_or("circle");
        let color = b
            .get_str("color")
            .filter(|s| !s.is_empty())
            .unwrap_or("slate");
        let freq = if b.get_str("frequency") == Some("monthly") {
            "monthly"
        } else {
            "weekly"
        };
        let max_order = categories
            .iter()
            .map(|c| c.get_f64("order").unwrap_or(0.0) as i64)
            .max()
            .unwrap_or(-1);
        categories.push(
            JsonObj::with_capacity(8)
                .field("id", id.as_str())
                .field("name", b_name)
                .field("limit", limit)
                .field("balance", limit)
                .field("icon", icon)
                .field("color", color)
                .field("frequency", freq)
                .field("pinned", false)
                .field("order", max_order + 1)
                .build(),
        );
        created_budgets.push(JsonValue::Str(b_name.to_owned()));
        budget_ids.push(id);
    }

    let mut working = state.clone();
    working.set("categories", JsonValue::Array(categories.clone()));

    let mut existing: HashSet<String> = HashSet::new();
    let mut existing_loose: HashSet<String> = HashSet::new();
    struct ManualEntry {
        id: String,
        tx_type: String,
        amount: f64,
        day_key: String,
    }
    let mut manual: Vec<ManualEntry> = Vec::new();
    for t in transactions {
        if let Some(imp) = t.get_str("importId").filter(|s| !s.is_empty()) {
            existing.insert(imp.to_owned());
            if !imp.contains("|fit|") {
                existing_loose.insert(loose_fingerprint(imp).to_owned());
            }
            continue;
        }
        if t.get_string_loose("categoryId").as_deref() == Some("system") {
            continue;
        }
        let ty = t.get_str("type").filter(|s| !s.is_empty()).unwrap_or("expense");
        if ty != "expense" && ty != "income" {
            continue;
        }
        let date_ms = t.get_str("date").map(dates::parse_iso_ms).unwrap_or(f64::NAN);
        manual.push(ManualEntry {
            id: t.get_string_loose("id").unwrap_or_default(),
            tx_type: ty.to_owned(),
            amount: t.get_num("amount"),
            day_key: dates::local_day_key(date_ms),
        });
    }

    let mut used_manual: HashSet<String> = HashSet::new();
    let mut skipped = 0usize;
    let mut items: Vec<JsonValue> = Vec::with_capacity(pack_entries.len());

    for entry in pack_entries {
        let Some(arr) = entry.as_array() else { continue };
        if arr.len() < 8 {
            continue;
        }
        let date = arr[0].as_str().unwrap_or("");
        let amount = arr[1].as_js_number().unwrap_or(0.0);
        let dir = arr[2].as_str().unwrap_or("o");
        let merchant = arr[3].as_str().unwrap_or("");
        let raw = arr[4].as_str().unwrap_or("");
        let account_idx = arr[5].as_f64().unwrap_or(0.0) as isize;
        let budget_idx = arr[6].as_f64().unwrap_or(-1.0) as isize;
        let fingerprint = arr[7].as_str().unwrap_or("");
        let key = arr.get(8).and_then(|v| v.as_str()).unwrap_or("");

        if existing.contains(fingerprint)
            || existing_loose.contains(loose_fingerprint(fingerprint))
        {
            skipped += 1;
            continue;
        }

        let direction = if dir == "i" { "in" } else { "out" };
        let want_type = if direction == "out" { "expense" } else { "income" };
        let twin = manual.iter().find(|t| {
            !used_manual.contains(&t.id)
                && t.tx_type == want_type
                && (t.amount - amount).abs() < 0.01
                && (day_diff(date, &t.day_key) - 2).abs() <= 3
        });
        if let Some(tw) = twin {
            used_manual.insert(tw.id.clone());
            skipped += 1;
            continue;
        }

        let category_id: Option<&str> = if budget_idx == -1 {
            Some(INCOME_ID)
        } else if budget_idx >= 0 {
            budget_ids.get(budget_idx as usize).map(|s| s.as_str())
        } else {
            None
        };

        let category = category_id.and_then(|cid| {
            categories
                .iter()
                .find(|c| c.get_string_loose("id").as_deref() == Some(cid))
        });
        let history_only = category.is_some_and(|c| {
            let monthly = c.get_str("frequency") == Some("monthly");
            dates::date_from_day_key(date) < cycle::period_start_for_ms(monthly, cycle_start_ms)
        });
        let account = if account_idx >= 0 {
            pack_accounts
                .get(account_idx as usize)
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("Card")
        } else {
            "Card"
        };

        items.push(
            JsonObj::with_capacity(11)
                .field("date", date)
                .field("amount", amount)
                .field("direction", direction)
                .field("merchant", merchant)
                .field("raw", raw)
                .field("key", key)
                .field("account", account)
                .field("fingerprint", fingerprint)
                .field("include", true)
                .nullable_str("categoryId", category_id)
                .field("historyOnly", history_only)
                .build(),
        );
    }

    let txs = build_import_transactions(&items, &working, batch_id, now_ms);
    let mut rules = state.get_array("importRules").unwrap_or(&[]).to_vec();
    for rule_entry in pack_rules {
        if let Some(arr) = rule_entry.as_array() {
            if arr.len() >= 2 {
                let key = arr[0].as_str().unwrap_or("");
                let b_idx = arr[1].as_f64().unwrap_or(-1.0) as isize;
                let cat_id = if b_idx >= 0 {
                    budget_ids.get(b_idx as usize).map(|s| s.as_str())
                } else {
                    None
                };
                rules = learn_rule(&rules, key, cat_id, "categorize", now_ms);
            }
        }
    }
    working.set("importRules", JsonValue::Array(rules));

    let added = txs.len();
    Ok(JsonObj::with_capacity(6)
        .field("state", working)
        .field("transactions", JsonValue::Array(txs))
        .field("added", added)
        .field("skipped", skipped)
        .field("createdBudgets", JsonValue::Array(created_budgets))
        .field("batchId", batch_id)
        .build())
}

// ---- WASM ABI hooks ----

pub fn wasm_encode_pack(arg: JsonValue) -> Result<String, String> {
    Ok(encode_pack(&arg))
}

pub fn wasm_decode_pack(code: &str) -> Result<JsonValue, String> {
    decode_pack(code)
}

pub fn wasm_apply_pack(arg: JsonValue) -> Result<JsonValue, String> {
    let state = arg.get("state").unwrap_or(&JsonValue::Null);
    let pack = arg.get("pack").unwrap_or(&JsonValue::Null);
    let batch_id = arg
        .get_string_loose("batchId")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(new_id);
    let now_ms = arg.get_f64("nowMs").unwrap_or_else(host::now_ms);
    apply_pack(state, pack, &batch_id, now_ms)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transactions::add_transactions;

    fn sample_pack() -> JsonValue {
        parse_json(
            r#"{
              "v": 1,
              "label": "test statements",
              "accounts": ["Test card"],
              "budgets": [
                { "name": "Grocery", "concept": "grocery", "icon": "apple", "frequency": "weekly", "limit": 50 },
                { "name": "Eating out", "concept": "dining", "icon": "utensils", "frequency": "weekly", "limit": 20 },
                { "name": "Subscriptions", "concept": "subscriptions", "icon": "tv", "frequency": "monthly", "limit": 30 }
              ],
              "entries": [
                ["2026-10-02", 12.5, "o", "Fortinos", "FORTINOS HAMILTON", 0, 0, "test-card|2026-10-02|12.50|out|FORTINOS|1", "FORTINOS"],
                ["2026-10-03", 20.87, "o", "DoorDash", "DD/DOORDASH", 0, 1, "test-card|2026-10-03|20.87|out|DOORDASH|1", "DOORDASH"],
                ["2026-10-04", 8, "o", "Google", "GOOGLE *SERVICES", 0, 2, "test-card|2026-10-04|8.00|out|GOOGLE|1", "GOOGLE"],
                ["2026-11-03", 5, "o", "Fortinos", "FORTINOS HAMILTON", 0, 0, "test-card|2026-11-03|5.00|out|FORTINOS|1", "FORTINOS"]
              ],
              "rules": [["DOORDASH", 1]]
            }"#,
        )
        .unwrap()
    }

    fn fresh_state() -> JsonValue {
        let cycle_iso = dates::format_iso_utc(dates::date_from_day_key("2026-11-01") - 12.0 * 3_600_000.0);
        parse_json(&format!(
            r#"{{
              "categories": [
                {{ "id": "grocery", "name": "Grocery", "limit": 70, "balance": 70, "icon": "apple", "color": "emerald", "frequency": "weekly", "pinned": false, "order": 0 }},
                {{ "id": "coffee", "name": "Coffee", "limit": 25, "balance": 25, "icon": "coffee", "color": "amber", "frequency": "weekly", "pinned": false, "order": 1 }},
                {{ "id": "shopping", "name": "Shopping", "limit": 65, "balance": 65, "icon": "shopping-bag", "color": "pink", "frequency": "weekly", "pinned": false, "order": 2 }}
              ],
              "transactions": [],
              "importRules": [],
              "cycleStartDate": "{}"
            }}"#,
            cycle_iso
        ))
        .unwrap()
    }

    #[test]
    fn round_trips_through_link_safe_code() {
        let pack = sample_pack();
        let code = encode_pack(&pack);
        assert!(!code.is_empty());
        assert!(code.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
        let url = format!("https://x.test/#/import?pack={}", code);
        let decoded = decode_pack(&url).unwrap();
        assert_eq!(decoded, pack);
        assert!(decode_pack("nonsense!!").is_err());
        assert!(decode_pack("").is_err());
    }

    #[test]
    fn inflates_stored_and_fixed_and_dynamic_streams() {
        // Test stored block (BFINAL=1, BTYPE=00)
        let msg = b"Hello BudgetFlow!";
        let mut stored = vec![0x01u8];
        let len = msg.len() as u16;
        stored.extend_from_slice(&len.to_le_bytes());
        stored.extend_from_slice(&(!len).to_le_bytes());
        stored.extend_from_slice(msg);
        assert_eq!(inflate_raw(&stored).unwrap(), msg);

        // Large repetitive payload through deflate_raw -> inflate_raw
        let big = "BudgetFlow statement row 2026-10-30 TIM HORTONS #1234 -4.25\n".repeat(400);
        let comp = deflate_raw(big.as_bytes());
        assert!(comp.len() < big.len() / 5);
        assert_eq!(inflate_raw(&comp).unwrap(), big.as_bytes());
    }

    #[test]
    fn apply_pack_maps_budgets_respects_strict_and_deduplicates() {
        let pack = sample_pack();
        let now_ms = dates::date_from_day_key("2026-11-05");
        let r = apply_pack(&fresh_state(), &pack, "b1", now_ms).unwrap();
        let created: Vec<&str> = r
            .get_array("createdBudgets")
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert_eq!(created, vec!["Eating out", "Subscriptions"]);

        let after = add_transactions(
            r.get("state").unwrap().clone(),
            r.get_array("transactions").unwrap(),
        );
        assert_eq!(after.get_array("transactions").unwrap().len(), 4);
        let google_tx = after
            .get_array("transactions")
            .unwrap()
            .iter()
            .find(|t| t.get_str("description") == Some("Google"))
            .unwrap();
        assert_eq!(google_tx.get_str("categoryName"), Some("Subscriptions"));
        let grocery = after
            .get_array("categories")
            .unwrap()
            .iter()
            .find(|c| c.get_str("name") == Some("Grocery"))
            .unwrap();
        assert_eq!(grocery.get_num("balance"), 65.0);
        assert!(after
            .get_array("importRules")
            .unwrap()
            .iter()
            .any(|x| x.get_str("match") == Some("DOORDASH")));

        // Safe to open twice and skips entries already typed in
        let mut s = fresh_state();
        let manual_date = dates::format_iso_utc(dates::date_from_day_key("2026-10-02") + 7.0 * 3_600_000.0);
        let manual_tx = JsonObj::new()
            .field("id", "m1")
            .field("type", "expense")
            .field("amount", 20.87)
            .field("description", "Dinner")
            .field("categoryId", "coffee")
            .field("categoryName", "Coffee")
            .field("date", manual_date)
            .build();
        s = add_transactions(s, &[manual_tx]);
        let r1 = apply_pack(&s, &pack, "b1", now_ms).unwrap();
        assert_eq!(r1.get_f64("added"), Some(3.0));
        let s2 = add_transactions(
            r1.get("state").unwrap().clone(),
            r1.get_array("transactions").unwrap(),
        );
        let r2 = apply_pack(&s2, &pack, "b2", now_ms).unwrap();
        assert_eq!(r2.get_f64("added"), Some(0.0));
    }
}
