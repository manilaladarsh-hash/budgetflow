// Bank / card statement import (CSV & OFX/QFX/QBO) — delegated to the Rust WASM core.

import {
  callJson, callJsonToStr, callStrToBool, callStrToF64, callStrToJson, toIsoStr, toMs
} from './wasm.js';

export const parseCsv = (input) =>
  callStrToJson('bf_parse_csv', String(input ?? ''));

export const parseDate = (value, order = 'MDY') =>
  callJson('bf_parse_date', { value: String(value ?? ''), order });

export const detectDateOrder = (values) =>
  callJson('bf_detect_date_order', values);

export const parseMoney = (value) => {
  const n = callStrToF64('bf_parse_money', String(value ?? ''));
  return Number.isFinite(n) ? n : null;
};

export const detectBank = ({ header = [], filename = '', ofxOrg = '', width = 0 } = {}) =>
  callJsonToStr('bf_detect_bank', { header, filename, ofxOrg, width });

export const isOfx = (text) =>
  callStrToBool('bf_is_ofx', String(text ?? ''));

export const classifyDescription = (raw) =>
  callStrToJson('bf_classify_description', String(raw ?? ''));

export const isSelfTransfer = (raw, ownerName) =>
  callJson('bf_is_self_transfer', { raw: String(raw ?? ''), ownerName: String(ownerName ?? '') });

export const looksLikeMovement = (raw) =>
  callStrToBool('bf_looks_like_movement', String(raw ?? ''));

export const parseStatement = (text, filename = '', options = {}) =>
  callJson('bf_parse_statement', { text: String(text ?? ''), filename, options });

export const fingerprintFor = (account, row) =>
  callJsonToStr('bf_fingerprint_for', { account: String(account ?? ''), row });

const reviewStateSlice = (state) => ({
  categories: state.categories || [],
  transactions: state.transactions || [],
  importRules: state.importRules || [],
  cycleStartDate: toIsoStr(state.cycleStartDate),
  prefs: { name: state.prefs?.name || '' }
});

export const buildReview = ({ files, state, now = new Date() }) =>
  callJson('bf_build_review', {
    files,
    state: reviewStateSlice(state),
    nowMs: toMs(now)
  });

export const pairTransfers = (items) => {
  const paired = callJson('bf_pair_transfers', items);
  items.splice(0, items.length, ...paired);
  return items;
};

export const assignCategory = (item, categoryId, state) =>
  callJson('bf_assign_category', {
    item,
    categoryId: categoryId ?? null,
    state: { categories: state.categories || [], cycleStartDate: toIsoStr(state.cycleStartDate) }
  });

export const buildImportTransactions = (items, state, batchId) =>
  callJson('bf_build_import_transactions', {
    items,
    state: { categories: state.categories || [] },
    ...(batchId ? { batchId } : {}),
    nowMs: Date.now()
  });

export const summarise = (items) =>
  callJson('bf_summarise', items);

export const suggestAccountLabel = (parsed, filename = '') =>
  callJsonToStr('bf_suggest_account_label', { parsed, filename });

export const suggestBudgets = (items, categories) =>
  callJson('bf_suggest_budgets', { items, categories });
