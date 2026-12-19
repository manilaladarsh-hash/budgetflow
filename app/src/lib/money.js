// Currency formatting and amount parsing — delegated to the Rust WASM core.

import { wasmExports, callJsonToStr, callStrToF64 } from './wasm.js';

export const CURRENCIES = ['$', '€', '£', '¥', '₹', '₩', '₱', '₦', 'R', 'CHF'];

export const roundMoney = (value) => {
  const n = typeof value === 'number' ? value : parseFloat(value);
  return wasmExports().bf_round_money(Number.isFinite(n) ? n : 0);
};

// formatMoney(-12.5, '€') -> "−€12.50"; whole amounts drop the decimals
// unless `decimals` is given.
export const formatMoney = (value, symbol = '$', { decimals, signed = false } = {}) => {
  const payload = { value: value ?? 0, symbol, signed: !!signed };
  if (decimals !== undefined) payload.decimals = decimals;
  return callJsonToStr('bf_format_money', payload);
};

// Compact form for tight spaces: 1250 -> "$1.3k".
export const formatMoneyCompact = (value, symbol = '$') =>
  callJsonToStr('bf_format_money_compact', { value: value ?? 0, symbol });

// Accepts "12.50", "12,50", " $12 ", "1,234.5". Returns NaN when invalid.
export const parseAmount = (input) => {
  if (typeof input === 'number') return Number.isFinite(input) ? input : NaN;
  return callStrToF64('bf_parse_amount', String(input ?? ''));
};

export const isPositiveAmount = (input) => {
  const n = parseAmount(input);
  return Number.isFinite(n) && n > 0;
};
