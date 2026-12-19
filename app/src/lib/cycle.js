// Weekly budget cycle renewal — delegated to the Rust WASM core.

import { getNextSunday } from './dates.js';
import { wasmExports, callJson, callJsonToF64, toMs, toIsoStr } from './wasm.js';

export const ROLLOVER_CAP = 0.5;

export const isRecurringTemplate = (t) =>
  !!t && (t.recurring === 'weekly' || t.recurring === 'monthly') && !t.recurringSourceId;

export const cycleEndFor = (cycleStartDate) => getNextSunday(cycleStartDate);

export const rolloverFor = (category) =>
  wasmExports().bf_rollover_for(Number(category?.limit) || 0, Number(category?.balance) || 0);

// Returns { state, renewed, noOverdraft } — renewed is how many cycles ended.
export const renewCycles = (state, now = new Date()) => {
  const res = callJson('bf_renew_cycles', {
    state: {
      categories: state.categories,
      transactions: state.transactions,
      weeksTracked: state.weeksTracked,
      cycleStartDate: toIsoStr(state.cycleStartDate),
      cycleHistory: state.cycleHistory || []
    },
    nowMs: toMs(now)
  });
  if (!res.renewed) return { state, renewed: 0, noOverdraft: false };
  return {
    state: {
      ...state,
      categories: res.state.categories,
      transactions: res.state.transactions,
      weeksTracked: res.state.weeksTracked,
      cycleStartDate: res.state.cycleStartDate,
      cycleHistory: res.state.cycleHistory
    },
    renewed: res.renewed,
    noOverdraft: res.noOverdraft
  };
};

// Start of the budget period a category is currently in.
export const periodStartFor = (category, cycleStartDate) =>
  new Date(callJsonToF64('bf_period_start_for', {
    category: category || {},
    cycleStartDate: toIsoStr(cycleStartDate)
  }));

// What each category would hold after the next renewal (for the cycle sheet).
export const rolloverPreview = (categories, cycleStartDate) =>
  callJson('bf_rollover_preview', {
    categories,
    cycleStartDate: toIsoStr(cycleStartDate)
  });
