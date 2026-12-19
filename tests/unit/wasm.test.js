import { describe, it, expect } from 'vitest';
import {
  isWasmReady,
  wasmVersion,
  wasmExports,
  syncStateToWasm,
  invalidateWasmEngine,
  wasmHomeDashboard,
  wasmInsightsBundle,
  wasmQueryActivity,
  wasmCategoryDetail,
  wasmExportFilteredCsv,
  wasmAdvanceSchedule,
  wasmDebtPayoffPlan,
  wasmCashflowTrend,
  wasmDetectPatterns,
  wasmForecastCalendar
} from '../../app/src/lib/wasm.js';
import { createBackup, parseBackup } from '../../app/src/lib/backup.js';
import { normalizeState } from '../../app/src/lib/storage.js';
import {
  overview,
  cashFlow,
  categorySpending,
  merchantSpending,
  accountSpending,
  dailySeries,
  monthComparison,
  heatmap,
  insightsFor,
  monthlyHistory,
  spentOnDay
} from '../../app/src/lib/analytics.js';
import { parseStatement, buildReview, summarise } from '../../app/src/lib/importer.js';

const makeStressDataset = (count = 5000, now = new Date('2026-06-15T14:00:00Z')) => {
  const categories = [
    { id: '1', name: 'Grocery', limit: 120, balance: 48.5, icon: 'apple', frequency: 'weekly', color: 'emerald', pinned: false, order: 0 },
    { id: '2', name: 'Coffee', limit: 30, balance: 12, icon: 'coffee', frequency: 'weekly', color: 'amber', pinned: true, order: 1 },
    { id: '3', name: 'Dining', limit: 80, balance: 25, icon: 'utensils', frequency: 'weekly', color: 'rose', pinned: false, order: 2 },
    { id: '4', name: 'Shopping', limit: 100, balance: 64, icon: 'shopping-bag', frequency: 'weekly', color: 'sky', pinned: false, order: 3 },
    { id: '5', name: 'Transit', limit: 60, balance: 35, icon: 'car', frequency: 'weekly', color: 'teal', pinned: false, order: 4 },
    { id: '6', name: 'Rent', limit: 1600, balance: 0, icon: 'home', frequency: 'monthly', color: 'indigo', pinned: false, order: 5 }
  ];
  const merchants = [
    ['Costco Wholesale', '1', 'Grocery', 'Amex'],
    ['No Frills', '1', 'Grocery', 'TD'],
    ['Tim Hortons', '2', 'Coffee', 'Amex'],
    ['Starbucks', '2', 'Coffee', 'Neo Mastercard'],
    ['Chipotle', '3', 'Dining', 'Amex'],
    ['Uber Eats', '3', 'Dining', 'Neo Mastercard'],
    ['Amazon.ca', '4', 'Shopping', 'Amex'],
    ['Uniqlo', '4', 'Shopping', 'TD'],
    ['PRESTO Fare', '5', 'Transit', 'TD'],
    ['Shell Gas', '5', 'Transit', 'Amex']
  ];
  const transactions = [];
  const baseMs = now.getTime();
  for (let i = 0; i < count; i += 1) {
    const dt = new Date(baseMs - i * 3600 * 1000 * 1.6);
    if (i % 45 === 0) {
      transactions.push({
        id: `inc_${i}`,
        date: dt.toISOString(),
        amount: 2400,
        description: 'Payroll Deposit',
        categoryId: 'income',
        categoryName: 'Income',
        type: 'income',
        account: 'TD',
        tags: []
      });
    } else {
      const [desc, catId, catName, account] = merchants[i % merchants.length];
      transactions.push({
        id: `tx_${i}`,
        date: dt.toISOString(),
        amount: Math.round((3.25 + (i % 79) * 1.13) * 100) / 100,
        description: desc,
        categoryId: catId,
        categoryName: catName,
        type: 'expense',
        account,
        tags: i % 5 === 0 ? ['food'] : []
      });
    }
  }
  const bills = [
    { id: 'b1', name: 'Hydro', amount: 85, dueDay: 18, icon: 'file-text', categoryId: '', paid: false, lastPaidMonth: null },
    { id: 'b2', name: 'Internet', amount: 65, dueDay: 22, icon: 'wifi', categoryId: '', paid: false, lastPaidMonth: null }
  ];
  const subscriptions = [
    { id: 's1', name: 'Netflix', amount: 16.49, frequency: 'monthly', icon: 'credit-card', nextDue: '2026-06-18', active: true, categoryId: '4' }
  ];
  return {
    categories,
    transactions,
    bills,
    subscriptions,
    cycleStartDate: '2026-06-14T04:00:00.000Z',
    importRules: [],
    prefs: { name: 'Tester' }
  };
};

describe('Rust/WASM core integrity and stateful engine parity', () => {
  it('loads the real compiled Rust WebAssembly binary with expected exports', () => {
    expect(isWasmReady()).toBe(true);
    expect(wasmVersion()).toBe(500);
    const exp = wasmExports();
    expect(exp.memory).toBeInstanceOf(WebAssembly.Memory);
    expect(typeof exp.bf_engine_sync).toBe('function');
    expect(typeof exp.bf_engine_home).toBe('function');
    expect(typeof exp.bf_engine_insights).toBe('function');
    expect(typeof exp.bf_engine_query_activity).toBe('function');
    expect(typeof exp.bf_parse_statement).toBe('function');
    expect(typeof exp.bf_build_review).toBe('function');
    expect(typeof exp.bf_encode_pack).toBe('function');
    expect(typeof exp.bf_decode_pack).toBe('function');
    expect(typeof exp.bf_debt_payoff_plan).toBe('function');
    expect(typeof exp.bf_engine_cashflow_trend).toBe('function');
    expect(typeof exp.bf_engine_detect_patterns).toBe('function');
    expect(typeof exp.bf_engine_forecast_calendar).toBe('function');
    expect(typeof exp.bf_advance_schedule).toBe('function');
  });

  it('matches stateless analytics 100% in single-pass Home and Insights engines', () => {
    const now = new Date('2026-06-15T14:00:00Z');
    const month = new Date(2026, 5, 1, 12);
    const state = makeStressDataset(400, now);

    invalidateWasmEngine();
    const meta1 = syncStateToWasm(state);
    const meta2 = syncStateToWasm(state);
    // Reference-equality cache returns exact same meta object without re-syncing.
    expect(meta2).toBe(meta1);

    const home = wasmHomeDashboard(state, now);
    const directOverview = overview({
      categories: state.categories,
      transactions: state.transactions,
      bills: state.bills,
      cycleStartDate: state.cycleStartDate,
      now
    });
    expect(home.overview.balance).toBe(directOverview.balance);
    expect(home.overview.safeToSpend).toBe(directOverview.safeToSpend);
    expect(home.overview.pace.spent).toBe(directOverview.pace.spent);
    expect(home.overview.pace.end).toBeInstanceOf(Date);
    expect(home.overview.pace.end.getTime()).toBe(directOverview.pace.end.getTime());
    expect(home.todaySpent).toBe(spentOnDay(state.transactions, now));
    expect(home.flow).toEqual(cashFlow(state.transactions, now));
    expect(home.dueBills[0].dueDate).toBeInstanceOf(Date);

    const bundle = wasmInsightsBundle(state, month, now, 14);
    expect(bundle.flow).toEqual(cashFlow(state.transactions, month));
    expect(bundle.spending).toEqual(categorySpending(state.transactions, state.categories, month));
    expect(bundle.merchants).toEqual(merchantSpending(state.transactions, month, 10));
    expect(bundle.accounts).toEqual(accountSpending(state.transactions, month));
    expect(bundle.series.total).toBe(dailySeries(state.transactions, now, 14).total);
    expect(bundle.series.days[0].date).toBeInstanceOf(Date);
    expect(bundle.comparison.rows).toEqual(monthComparison(state.transactions, state.categories, month).rows);
    expect(bundle.comparison.previousMonth).toBeInstanceOf(Date);
    expect(bundle.heatmap).toEqual(heatmap(state.transactions, month));
    expect(bundle.notes).toEqual(insightsFor({ categories: state.categories, transactions: state.transactions, month, now }));
    expect(bundle.history.length).toBe(monthlyHistory(state.transactions, 12).length);
    expect(bundle.history[0].month).toBeInstanceOf(Date);
  });

  it('handles Activity search, category detail, and filtered CSV export inside Rust', () => {
    const now = new Date('2026-06-15T14:00:00Z');
    const state = makeStressDataset(300, now);

    const res = wasmQueryActivity(state, { query: 'costco', limit: 25, now });
    expect(res.totalAll).toBe(300);
    expect(res.totalCount).toBeGreaterThan(20);
    expect(res.groups.flatMap((g) => g.items).every((t) => /costco/i.test(t.description))).toBe(true);
    expect(res.accounts).toEqual(expect.arrayContaining(['Amex', 'TD', 'Neo Mastercard']));

    const detail = wasmCategoryDetail(state, '1', now, 5);
    expect(detail.recent.length).toBe(5);
    expect(detail.totalCount).toBeGreaterThan(50);
    expect(detail.monthSpent).toBeGreaterThan(0);

    const csv = wasmExportFilteredCsv(state, { query: 'costco' });
    expect(csv.startsWith('Date,Description,Category,Amount,Type,Recurring,Tags,Account')).toBe(true);
    expect(csv.includes('Costco Wholesale')).toBe(true);
    expect(csv.includes('Starbucks')).toBe(false);
  });

  it('executes 5,000-transaction analytics and 2,000-row CSV import well under mobile latency budgets', () => {
    const now = new Date('2026-06-15T14:00:00Z');
    const month = new Date(2026, 5, 1, 12);
    const state = makeStressDataset(5000, now);

    invalidateWasmEngine();
    syncStateToWasm(state);

    const t0 = performance.now();
    const home = wasmHomeDashboard(state, now);
    const tHome = performance.now() - t0;

    const t1 = performance.now();
    const insights = wasmInsightsBundle(state, month, now, 30);
    const tInsights = performance.now() - t1;

    const t2 = performance.now();
    const search = wasmQueryActivity(state, { query: 'costco', limit: 60, now });
    const tSearch = performance.now() - t2;

    expect(home.recent.length).toBe(5);
    expect(insights.spending.length).toBeGreaterThan(0);
    expect(search.totalCount).toBeGreaterThan(400);
    expect(tHome).toBeLessThan(50);
    expect(tInsights).toBeLessThan(80);
    expect(tSearch).toBeLessThan(60);

    const lines = [];
    for (let i = 0; i < 2000; i += 1) {
      const m = (i % 12) + 1;
      const d = (i % 28) + 1;
      lines.push(`${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}/2026,TIM HORTONS #${1000 + i},${(3.5 + (i % 20)).toFixed(2)},,`);
    }
    const csv = lines.join('\n');
    const t3 = performance.now();
    const parsed = parseStatement(csv, 'accountactivity.csv');
    const review = buildReview({
      files: [{ filename: 'accountactivity.csv', account: 'TD', parsed }],
      state: { ...state, transactions: state.transactions.slice(0, 200) },
      now
    });
    const summary = summarise(review);
    const tImport = performance.now() - t3;

    expect(parsed.rows.length).toBe(2000);
    expect(summary.total).toBe(2000);
    expect(tImport).toBeLessThan(400);
  });

  it('runs Debt Payoff Planner, 6-month Trend, Pattern Detector, Forecast Calendar, and Backup round-trip in Rust', () => {
    const plan = wasmDebtPayoffPlan([
      { id: 'd1', name: 'Small Loan', amount: 1200, apr: 5, minPayment: 60 },
      { id: 'd2', name: 'Credit Card', amount: 4500, apr: 22.99, minPayment: 135 }
    ], 150);
    expect(plan.totalDebt).toBe(5700);
    expect(plan.avalanche.totalInterest).toBeLessThan(plan.snowball.totalInterest);
    expect(plan.interestSaved).toBeGreaterThan(0);
    expect(plan.avalanche.points[0].balance).toBe(5700);
    expect(plan.avalanche.points.at(-1).balance).toBe(0);

    expect(wasmAdvanceSchedule('2026-01-31', 'monthly')).toBe('2026-02-28');
    expect(wasmAdvanceSchedule('2026-12-01', 'biweekly')).toBe('2026-12-15');

    const now = new Date('2026-12-19T18:00:00Z');
    const state = normalizeState({
      categories: [{ id: '1', name: 'Coffee', limit: 40, balance: 20, frequency: 'weekly' }],
      transactions: [
        { id: 'a1', date: '2026-12-18T14:00:00.000Z', amount: 15.99, description: 'Apple Music', type: 'expense', categoryId: '1' },
        { id: 'a2', date: '2026-11-18T14:00:00.000Z', amount: 15.99, description: 'Apple Music', type: 'expense', categoryId: '1' },
        { id: 'd1', date: '2026-12-19T11:00:00.000Z', amount: 5.25, description: 'Latte', type: 'expense', categoryId: '1' },
        { id: 'd2', date: '2026-12-19T12:30:00.000Z', amount: 5.25, description: 'Latte', type: 'expense', categoryId: '1' },
        { id: 'inc1', date: '2026-12-15T12:00:00.000Z', amount: 2000, description: 'Paycheque', type: 'income', categoryId: 'income' }
      ],
      bills: [{ id: 'b1', name: 'Hydro', amount: 85, dueDay: 21 }],
      subscriptions: [{ id: 's1', name: 'Netflix', amount: 16.49, frequency: 'monthly', nextDue: '2026-12-21', active: true }],
      netWorth: [
        { id: 'n1', name: 'Savings', amount: 5000, type: 'asset' },
        { id: 'n2', name: 'Visa', amount: 2500, type: 'liability', apr: 19.99, minPayment: 75 }
      ],
      templates: [{ id: 'tpl1', name: 'Daily Coffee', type: 'expense', amount: 4.5, categoryId: '1', description: 'Daily Coffee', tags: [] }],
      schedules: [{ id: 'sc1', name: 'Paycheque', type: 'income', amount: 1500, categoryId: 'income', frequency: 'biweekly', nextRun: '2026-12-15', autoPost: true, active: true, tags: [] }],
      cycleStartDate: '2026-12-13T05:00:00.000Z'
    }, now);

    invalidateWasmEngine();
    const trend = wasmCashflowTrend(state, 6, now);
    expect(trend.months.length).toBe(6);
    expect(trend.projected.length).toBe(3);
    expect(trend.currentNetWorth).toBe(2500);

    const patterns = wasmDetectPatterns(state, now);
    expect(patterns.duplicates.length).toBe(1);
    expect(patterns.duplicates[0].description).toBe('Latte');
    expect(patterns.recurring.length).toBe(1);
    expect(patterns.recurring[0].name).toBe('Apple Music');

    const cal = wasmForecastCalendar(state, 2026, 11, now);
    expect(cal.daysInMonth).toBe(31);
    expect(cal.totals.plannedIn).toBe(4500);
    expect(cal.totals.plannedOut).toBe(101.49);

    const backup = createBackup(state);
    const restored = parseBackup(JSON.stringify(backup), normalizeState({}), now);
    expect(restored.templates.length).toBe(1);
    expect(restored.schedules.length).toBe(1);
    expect(restored.netWorth.find((x) => x.id === 'n2').apr).toBe(19.99);
  });
});
