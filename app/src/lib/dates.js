// Local-time date calculations — delegated to the Rust WASM core.
// Locale string formatting stays on browser Intl/Date methods so user locale is respected.

import { wasmExports, callNumToStr, callStrToF64, callStrNumToStr, toMs } from './wasm.js';

export const localDayKey = (value = new Date()) =>
  callNumToStr('bf_local_day_key', toMs(value));

// "2026-11-01" -> Date at local noon (stable against DST edges).
export const dateFromDayKey = (key) =>
  new Date(callStrToF64('bf_date_from_day_key', String(key ?? '')));

export const startOfDay = (value) =>
  new Date(wasmExports().bf_start_of_day(toMs(value)));

export const addDays = (value, days) =>
  new Date(wasmExports().bf_add_days(toMs(value), days | 0));

// Next Sunday 00:00 strictly after the given day (a Sunday returns +7 days).
export const getNextSunday = (fromDate) =>
  new Date(wasmExports().bf_get_next_sunday(toMs(fromDate)));

export const startOfWeekSunday = (value) =>
  new Date(wasmExports().bf_start_of_week_sunday(toMs(value)));

export const formatCountdown = (ms) =>
  callNumToStr('bf_format_countdown', Number(ms) || 0);

export const sameMonth = (a, b) =>
  wasmExports().bf_same_month(toMs(a), toMs(b)) !== 0;

export const daysInMonth = (value) =>
  wasmExports().bf_days_in_month(toMs(value));

export const shiftMonth = (value, delta) =>
  new Date(wasmExports().bf_shift_month(toMs(value), delta | 0));

export const formatDay = (value) =>
  new Date(value).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

export const formatMonth = (value) =>
  new Date(value).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

export const formatShortDate = (value) =>
  new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

export const formatTime = (value) =>
  new Date(value).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

// "Today", "Yesterday" or a short weekday date for list headers.
export const relativeDayLabel = (dayKey, now = new Date()) =>
  callStrNumToStr('bf_relative_day_label', String(dayKey ?? ''), toMs(now));

// Combine a chosen day with the current time-of-day so backdated entries keep
// a sensible order; today's entries keep the exact current time.
export const isoForDay = (dayKey, now = new Date()) =>
  callStrNumToStr('bf_iso_for_day', String(dayKey ?? ''), toMs(now));
