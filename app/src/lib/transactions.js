// Pure transaction operations — delegated to the Rust WASM core while preserving
// untouched state slice references for React memoization and storage diffing.

import { callJson, callNoArgStr } from './wasm.js';

export const newId = () => callNoArgStr('bf_new_id');

export const txType = (t) => t?.type || 'expense';

// Income is recorded (Activity, Insights, savings rate) but not put into a
// budget, so it never increases what you have left to spend.
export const INCOME_ID = 'income';
export const INCOME_CATEGORY = { id: INCOME_ID, name: 'Income' };
export const isBudgetFreeIncome = (t) => t?.categoryId === INCOME_ID;

export const isSystemTx = (t) => t?.categoryId === 'system' && txType(t) !== 'transfer';

// Counts as spending: real expenses (legacy records may have no type).
export const isSpending = (t) =>
  !!t && !!t.date && t.categoryId !== 'system' && txType(t) === 'expense';

export const isIncome = (t) => !!t && !!t.date && t.categoryId !== 'system' && txType(t) === 'income';

export const sortByDateDesc = (txs) => callJson('bf_sort_by_date_desc', txs);

// Apply (direction 1) or reverse (direction -1) a transaction's effect on
// category balances.
export const applyTransactionImpact = (categories, tx, direction = 1) =>
  callJson('bf_apply_transaction_impact', { categories, tx, direction });

export const buildTransaction = ({
  type = 'expense', amount, description = '', category, date, recurring = 'none', tags = [], extra = {}
}) => callJson('bf_build_transaction', { type, amount, description, category, date, recurring, tags, extra });

export const buildTransfer = ({ from, to, amount, date }) =>
  callJson('bf_build_transfer', { from, to, amount, date });

const txSlice = (state) => ({ categories: state.categories, transactions: state.transactions });

export const addTransactions = (state, txs) => {
  const res = callJson('bf_add_transactions', { state: txSlice(state), txs });
  return { ...state, categories: res.categories, transactions: res.transactions };
};

export const removeTransaction = (state, id) => {
  const res = callJson('bf_remove_transaction', { state: txSlice(state), id });
  if (res.transactions.length === state.transactions.length) return state;
  return { ...state, categories: res.categories, transactions: res.transactions };
};

export const replaceTransaction = (state, nextTx) => {
  const res = callJson('bf_replace_transaction', { state: txSlice(state), nextTx });
  return { ...state, categories: res.categories, transactions: res.transactions };
};

// Restore a previously removed transaction (undo).
export const restoreTransaction = (state, tx) => {
  const res = callJson('bf_restore_transaction', { state: txSlice(state), tx });
  if (res.transactions.length === state.transactions.length) return state;
  return { ...state, categories: res.categories, transactions: res.transactions };
};
