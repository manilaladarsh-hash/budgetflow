// Derived numbers for Home and Insights — delegated to the Rust WASM core.

import {
  callJson, callJsonToF64, callJsonToStr, callNumToStr,
  hydrateBills, hydratePace, toIsoStr, toMs
} from './wasm.js';
import { localDayKey } from './dates.js';

export const totalBalance = (categories) =>
  callJsonToF64('bf_total_balance', categories);

// Monthly budget: monthly envelopes once, weekly envelopes for every week in
// the month (days / 7), so it matches the daily rate used for projections.
export const monthlyBudget = (categories, month = new Date()) =>
  callJsonToF64('bf_monthly_budget', { categories, monthMs: toMs(month) });

export const weeklyBudget = (categories) =>
  callJsonToF64('bf_weekly_budget', categories);

export const dailyBudget = (categories) =>
  callJsonToF64('bf_daily_budget', categories);

export const spentInMonth = (txs, month) =>
  callJsonToF64('bf_spent_in_month', { txs, monthMs: toMs(month) });

export const incomeInMonth = (txs, month) =>
  callJsonToF64('bf_income_in_month', { txs, monthMs: toMs(month) });

export const spentOnDay = (txs, day = new Date()) =>
  callJsonToF64('bf_spent_on_day', { txs, dayMs: toMs(day) });

export const healthGrade = (ratio) =>
  JSON.parse(callNumToStr('bf_health_grade', Number(ratio) || 0));

// Weekly pace across weekly envelopes in the current cycle.
export const cyclePace = ({ categories, transactions, cycleStartDate, now = new Date() }) =>
  hydratePace(callJson('bf_cycle_pace', {
    categories,
    transactions,
    cycleStartDate: toIsoStr(cycleStartDate),
    nowMs: toMs(now)
  }));

export const billsWithStatus = (bills, now = new Date()) =>
  hydrateBills(callJson('bf_bills_with_status', { bills, nowMs: toMs(now) }));

export const subscriptionMonthly = (s) =>
  callJsonToF64('bf_subscription_monthly', s);

export const totalMonthlySubscriptions = (subs) =>
  callJsonToF64('bf_total_monthly_subscriptions', subs);

export const upcomingSubscriptions = (subs, now = new Date(), days = 7) =>
  callJson('bf_upcoming_subscriptions', { subs, nowMs: toMs(now), days });

export const advanceDue = (dayKey, frequency) =>
  callJsonToStr('bf_advance_due', { dayKey: String(dayKey ?? ''), frequency });

// Expected spending by month end.
export const projectMonthSpend = (categories, monthSpent, now = new Date()) =>
  callJsonToF64('bf_project_month_spend', { categories, monthSpent, nowMs: toMs(now) });

// Overview numbers for the Home hero.
export const overview = ({ categories, transactions, bills = [], cycleStartDate, now = new Date() }) => {
  const res = callJson('bf_overview', {
    categories,
    transactions,
    bills,
    cycleStartDate: toIsoStr(cycleStartDate),
    nowMs: toMs(now)
  });
  res.pace = hydratePace(res.pace);
  return res;
};

export const categorySpending = (txs, categories, month) =>
  callJson('bf_category_spending', { txs, categories, monthMs: toMs(month) });

export const dailySeries = (txs, now = new Date(), range = 7) => {
  const res = callJson('bf_daily_series', { txs, nowMs: toMs(now), range });
  for (let i = 0; i < res.days.length; i += 1) {
    res.days[i].date = new Date(res.days[i].dateMs);
  }
  return res;
};

export const monthComparison = (txs, categories, month) => {
  const res = callJson('bf_month_comparison', { txs, categories, monthMs: toMs(month) });
  res.previousMonth = new Date(res.previousMonthMs);
  return res;
};

export const heatmap = (txs, month) =>
  callJson('bf_heatmap', { txs, monthMs: toMs(month) });

export const insightsFor = ({ categories, transactions, month, now = new Date() }) =>
  callJson('bf_insights_for', {
    categories,
    transactions,
    monthMs: toMs(month),
    nowMs: toMs(now)
  });

export const monthlyHistory = (txs, limit = 12) => {
  const list = callJson('bf_monthly_history', { txs, limit });
  for (let i = 0; i < list.length; i += 1) {
    list[i].month = new Date(list[i].monthMs);
  }
  return list;
};

// Streak: consecutive days with spending at or under the daily budget.
export const updateStreak = ({ streak, lastDate, todaySpent, dailyLimit, now = new Date() }) =>
  callJson('bf_update_streak', {
    streak,
    lastDate: lastDate ?? null,
    todaySpent,
    dailyLimit,
    nowMs: toMs(now)
  });

export const goalPlan = (goal, now = new Date()) =>
  callJson('bf_goal_plan', { goal, nowMs: toMs(now) });

// ---- Money story (Insights) ----

export const cashFlow = (txs, month) =>
  callJson('bf_cash_flow', { txs, monthMs: toMs(month) });

export const merchantSpending = (txs, month, limit = 8) =>
  callJson('bf_merchant_spending', { txs, monthMs: toMs(month), limit });

export const accountSpending = (txs, month) =>
  callJson('bf_account_spending', { txs, monthMs: toMs(month) });

// The spending entries behind one slice, newest first.
// Accepts either a structured Rust filter ({ kind, value, categoryIds }),
// a matcher with `_wasmFilter` (merchantMatcher/accountMatcher/categoryMatcher/dayMatcher),
// or a custom JS predicate function.
export const spendingEntries = (txs, month, match) => {
  if (match && typeof match === 'object') {
    return callJson('bf_spending_entries', { txs, monthMs: toMs(month), filter: match });
  }
  if (match?._wasmFilter) {
    return callJson('bf_spending_entries', { txs, monthMs: toMs(month), filter: match._wasmFilter });
  }
  const monthSpending = callJson('bf_spending_entries', { txs, monthMs: toMs(month), filter: { kind: 'all' } });
  return typeof match === 'function' ? monthSpending.filter(match) : monthSpending;
};

export const merchantMatcher = (key) => {
  const fn = (t) => String(t.description || '').trim().toLowerCase().replace(/\s+/g, ' ') === key;
  fn._wasmFilter = { kind: 'merchant', value: key };
  return fn;
};

export const accountMatcher = (key) => {
  const fn = (t) => (t.account || 'Not set') === key;
  fn._wasmFilter = { kind: 'account', value: key };
  return fn;
};

export const categoryMatcher = (id, categoryIds = []) => {
  const idSet = new Set(categoryIds);
  const fn = (t) => t.categoryId === id || (!idSet.has(t.categoryId) && `name:${t.categoryName || 'Other'}` === id);
  fn._wasmFilter = { kind: 'category', value: id, categoryIds };
  return fn;
};

export const dayMatcher = (dayKey) => {
  const fn = (t) => localDayKey(t.date) === dayKey;
  fn._wasmFilter = { kind: 'day', value: dayKey };
  return fn;
};
