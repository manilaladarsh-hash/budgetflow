// Quick-add links (Apple Pay via iPhone Shortcuts / automations)
// — delegated to the Rust WASM core.

import { callJson, callStrToJson, toMs } from './wasm.js';

export const parseQuickAdd = (query) =>
  callStrToJson('bf_parse_quick_add', String(query ?? ''));

// Decide what to do with a quick-add request:
// add (automatic), confirm (open the add sheet), duplicate, or skipped (by a rule).
export const planQuickAdd = (request, state, now = new Date()) =>
  callJson('bf_plan_quick_add', {
    request,
    state: {
      categories: state.categories || [],
      transactions: state.transactions || [],
      importRules: state.importRules || []
    },
    nowMs: toMs(now)
  });

export const quickAddTemplate = (base) => `${base}#/add?auto=1&amount=AMOUNT&merchant=MERCHANT&card=CARD`;
