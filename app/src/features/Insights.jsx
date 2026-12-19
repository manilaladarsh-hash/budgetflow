import { memo, useCallback, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Sparkles, TrendingUp, TrendingDown, CircleCheck, TriangleAlert, Info, ChartPie, ArrowDownLeft, ArrowUpRight, Calendar } from 'lucide-react';
import { useStoreDay, useStoreState } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import {
  spendingEntries, merchantMatcher, accountMatcher, categoryMatcher, dayMatcher
} from '../lib/analytics.js';
import { wasmInsightsBundle, wasmCashflowTrend } from '../lib/wasm.js';
import { formatMoneyCompact } from '../lib/money.js';
import { formatMonth, sameMonth, shiftMonth, daysInMonth, formatShortDate, dateFromDayKey } from '../lib/dates.js';
import { Card, SectionHeader, Segmented, EmptyState, IconButton, Sheet, Ring, DonutRing, cx } from '../ui/primitives.jsx';
import { tintFor, CatIcon } from '../ui/icons.jsx';
import { useMoney, useCategoryMap, TxRow } from './shared.jsx';

const weekdayDayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const shortMonthDayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const monthShortFmt = new Intl.DateTimeFormat(undefined, { month: 'short' });
const monthLongFmt = new Intl.DateTimeFormat(undefined, { month: 'long' });
const weekdayNarrowFmt = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' });

export default function Insights() {
  const state = useStoreState();
  const todayKey = useStoreDay();
  const nav = useNav();
  const money = useMoney();
  const catMap = useCategoryMap();
  const todayDate = useMemo(() => dateFromDayKey(todayKey), [todayKey]);
  const [month, setMonth] = useState(() => new Date(todayDate.getFullYear(), todayDate.getMonth(), 1, 12));
  const [range, setRange] = useState(7);
  const [view, setView] = useState('budgets');
  const [activeSliceId, setActiveSliceId] = useState(null);
  const [drill, setDrill] = useState(null);
  const isCurrent = sameMonth(month, todayDate);
  const prevMonth = useMemo(() => shiftMonth(month, -1), [month]);

  // Single-pass Rust/WASM computation for the entire Insights screen.
  const bundle = useMemo(
    () => wasmInsightsBundle(state, month, todayDate, range),
    [state.categories, state.transactions, state.bills, state.subscriptions, state.cycleStartDate, month, todayDate, range]
  );
  const trend = useMemo(
    () => wasmCashflowTrend(state, 6, todayDate),
    [state.categories, state.transactions, state.bills, state.subscriptions, state.netWorth, state.cycleStartDate, todayDate]
  );
  const {
    spending,
    merchants,
    accounts,
    flow,
    series,
    comparison,
    heatmap: heat,
    notes,
    history,
    monthlyBudget: budget,
    daysCounted,
    spentChange,
    hasAccounts
  } = bundle;

  const historyMax = useMemo(() => Math.max(...history.map((x) => x.total), 1), [history]);
  const dim = daysInMonth(month);
  const spent = flow.spent;
  const totalIn = flow.income + flow.refunds;
  const maxFlow = Math.max(totalIn, flow.spent, 1);
  const budgetPct = budget > 0 ? Math.round((spent / budget) * 100) : 0;
  const budgetRingColor = budget > 0 && spent > budget ? 'var(--danger)' : budget > 0 && spent / budget > 0.85 ? 'var(--warn)' : 'var(--accent)';
  const hasSavingsRing = flow.savingsRate !== null && flow.savingsRate > 0;
  const categoryIds = useMemo(() => state.categories.map((c) => c.id), [state.categories]);

  const rows = useMemo(() => {
    if (view === 'merchants') {
      return merchants.map((m) => {
        const cat = catMap.get(m.categoryId);
        return {
          id: `m:${m.key}`,
          name: m.name || 'No note',
          amount: m.amount,
          percentage: m.percentage,
          count: m.count,
          tint: tintFor(cat),
          icon: cat?.icon || 'circle',
          match: merchantMatcher(m.key)
        };
      });
    }
    if (view === 'cards') {
      return accounts.map((a, i) => ({
        id: `a:${a.key}`,
        name: a.name,
        amount: a.amount,
        percentage: a.percentage,
        count: a.count,
        tint: CARD_TINTS[i % CARD_TINTS.length],
        icon: 'credit-card',
        match: accountMatcher(a.key)
      }));
    }
    return spending.map((c) => ({
      id: c.id,
      name: c.name,
      amount: c.amount,
      percentage: c.percentage,
      count: c.count,
      tint: tintFor(c),
      icon: c.icon,
      match: categoryMatcher(c.id, categoryIds)
    }));
  }, [view, merchants, accounts, spending, catMap, categoryIds]);

  const donutSegments = useMemo(
    () => rows.slice(0, 8).map((r) => ({
      id: r.id,
      value: r.amount,
      color: r.tint,
      label: `${r.name}: ${money(Math.round(r.amount))}, ${Math.round(r.percentage)}%`
    })),
    [rows, money]
  );

  const activeSlice = useMemo(
    () => (activeSliceId ? rows.find((r) => r.id === activeSliceId) || null : null),
    [activeSliceId, rows]
  );

  const handleDonutSelect = useCallback((seg) => {
    const found = rows.find((r) => r.id === seg?.id);
    if (found) setDrill(found);
  }, [rows]);

  const handleViewChange = useCallback((nextView) => {
    setView(nextView);
    setActiveSliceId(null);
  }, []);

  const drillEntries = useMemo(() => (drill ? spendingEntries(state.transactions, month, drill.match) : []), [drill, state.transactions, month]);

  const openDayDrill = useCallback((cell) => {
    const label = weekdayDayFmt.format(dateFromDayKey(cell.key));
    setDrill({
      name: label,
      amount: cell.total,
      percentage: spent > 0 ? (cell.total / spent) * 100 : 0,
      tint: 'var(--text)',
      icon: 'file-text',
      isDay: true,
      match: dayMatcher(cell.key)
    });
  }, [spent]);

  const openDrillTx = useCallback((tx) => {
    setDrill(null);
    setTimeout(() => nav.openTransaction(tx), 50);
  }, [nav]);

  const monthLabel = formatMonth(month);
  const dailyAvg = Math.round(spent / daysCounted);
  const dailyTarget = Math.round(budget / dim);
  const viewUnit = view === 'budgets'
    ? (rows.length === 1 ? 'budget' : 'budgets')
    : view === 'merchants'
      ? (rows.length === 1 ? 'merchant' : 'merchants')
      : (rows.length === 1 ? 'card' : 'cards');

  return (
    <div className="space-y-3 sm:space-y-4 pt-0.5 stagger">
      {/* Centered Compact Month Capsule */}
      <div className="flex justify-center">
        <div className="inline-flex items-center justify-between gap-1 w-full max-w-[290px] glass-pill rounded-full p-0.5">
          <IconButton label="Previous month" variant="ghost" size={30} className="text-ink/80" onClick={() => { setMonth((m) => shiftMonth(m, -1)); setActiveSliceId(null); }}>
            <ChevronLeft size={15} />
          </IconButton>
          <div className="flex items-center justify-center gap-1.5 min-w-0 px-1">
            <p className="font-display text-[13px] font-semibold tracking-[-0.015em] text-ink truncate">{monthLabel}</p>
            {!isCurrent && (
              <button
                type="button"
                onClick={() => { setMonth(new Date(todayDate.getFullYear(), todayDate.getMonth(), 1, 12)); setActiveSliceId(null); }}
                className="press h-6 px-2 rounded-full glass-btn-soft text-[11px] font-semibold shrink-0 transition"
              >
                This month
              </button>
            )}
          </div>
          <IconButton label="Next month" variant="ghost" size={30} disabled={isCurrent} onClick={() => { setMonth((m) => shiftMonth(m, 1)); setActiveSliceId(null); }} className="text-ink/80 disabled:opacity-30">
            <ChevronRight size={15} />
          </IconButton>
        </div>
      </div>

      {/* De-Nested Compact Hero Cashflow Card */}
      <section className="bg-hero hero-shine rounded-[20px] sm:rounded-[22px] px-3.5 py-3 sm:p-4" aria-label="Money in and out">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] sm:text-[11.5px] font-medium text-hero-muted leading-none">{flow.net >= 0 ? 'You kept' : 'You spent more than came in by'}</p>
            <p className="num text-[28px] sm:text-[34px] leading-[1.02] font-extrabold mt-1 truncate">{money(Math.abs(Math.round(flow.net)))}</p>
            <p className="flex items-center flex-wrap gap-x-1.5 mt-1 text-[11.5px] sm:text-[12px] text-hero-muted">
              {flow.savingsRate !== null ? (
                <>
                  <span className={cx('font-semibold tabular', flow.savingsRate >= 0 ? 'text-accent-strong' : 'text-danger')}>
                    {Math.round(flow.savingsRate)}%
                  </span>
                  <span>of your income saved</span>
                </>
              ) : flow.refunds > 0 ? (
                <span>From refunds &amp; credits (no income logged)</span>
              ) : (
                <span>No income recorded this month</span>
              )}
            </p>
          </div>
          {(budget > 0 || hasSavingsRing) && (
            <div className="shrink-0 rounded-full p-0.5 glass-ring-well">
              <Ring
                value={budget > 0 ? spent : Math.min(100, flow.savingsRate)}
                max={budget > 0 ? budget : 100}
                size={66}
                stroke={5.25}
                color={budget > 0 ? budgetRingColor : 'var(--accent)'}
                track="var(--hero-track)"
                innerValue={budget > 0 && hasSavingsRing ? Math.min(100, flow.savingsRate) : undefined}
                innerMax={100}
                innerColor="var(--accent)"
                innerTrack="var(--hero-track)"
                label={budget > 0
                  ? `${budgetPct}% of monthly budget spent${hasSavingsRing ? `, ${Math.round(flow.savingsRate)}% of income saved` : ''}`
                  : `${Math.round(flow.savingsRate)}% of income saved`}
              >
                <span className="text-center leading-none">
                  <span className="num block text-[13px] font-bold text-hero-fg">
                    {budget > 0 ? `${budgetPct}%` : `${Math.round(flow.savingsRate)}%`}
                  </span>
                  <span className="block text-[7.5px] font-semibold uppercase tracking-[0.08em] text-hero-muted mt-0.5">
                    {budget > 0 ? 'budget' : 'saved'}
                  </span>
                </span>
              </Ring>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3.5 sm:gap-4 mt-2.5 pt-2.5 border-t border-[var(--hero-line)]">
          <FlowMetric
            icon={<ArrowDownLeft size={12.5} />}
            label="Money in"
            value={money(Math.round(totalIn))}
            pct={totalIn / maxFlow}
            color="var(--accent)"
            valueClass="text-accent-strong"
            sub={flow.refunds > 0 ? `incl. ${money(Math.round(flow.refunds))} refunds` : undefined}
          />
          <FlowMetric
            icon={<ArrowUpRight size={12.5} />}
            label="Money out"
            value={money(Math.round(flow.spent))}
            pct={flow.spent / maxFlow}
            color="var(--danger)"
            valueClass="text-hero-fg"
            sub={spentChange !== null ? `${spentChange > 0 ? '+' : ''}${Math.round(spentChange)}% vs ${monthShortFmt.format(prevMonth)}` : undefined}
          />
        </div>

        <div className="mt-2.5 pt-2.5 border-t border-[var(--hero-line)] grid grid-cols-2 gap-3.5 sm:gap-4 text-xs">
          <div className="min-w-0">
            <span className="text-[11px] font-medium text-hero-muted">Spent vs budget</span>
            <p className="mt-0.5 tabular truncate">
              <b className={cx('num text-[14.5px] font-bold', budget && spent > budget ? 'text-danger' : 'text-hero-fg')}>{money(Math.round(spent))}</b>
              {budget > 0 && <span className="text-hero-muted"> of ~{money(Math.round(budget))}</span>}
            </p>
          </div>
          <div className="min-w-0">
            <span className="text-[11px] font-medium text-hero-muted">Daily average</span>
            <p className="mt-0.5 tabular truncate">
              <b className={cx('num text-[14.5px] font-bold', dailyAvg > dailyTarget ? 'text-warn' : 'text-accent-strong')}>{money(dailyAvg)}</b>
              <span className="text-hero-muted"> · target {money(dailyTarget)}/day</span>
            </p>
          </div>
        </div>
      </section>

      {/* Row 1 Bento: Where it went + Daily spending (Daily spending kept inside its own isolated <section>) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <section className="contain-card lg:col-span-7 flex flex-col">
          <SectionHeader title="Where it went" />
          <Card as="div" className="p-4 flex-1 flex flex-col">
            <Segmented
              ariaLabel="Group spending by"
              size="sm"
              value={view}
              onChange={handleViewChange}
              options={[{ value: 'budgets', label: 'Budgets' }, { value: 'merchants', label: 'Merchants' }, { value: 'cards', label: 'Cards' }]}
            />
            {rows.length === 0 ? (
              <EmptyState icon={<ChartPie size={22} />} title="No spending this month" body="Log expenses or import a statement to see where your money goes." />
            ) : (
              <>
                {view === 'cards' && !hasAccounts && (
                  <p className="text-[12.5px] text-muted mt-3">Entries you add by hand have no card. Imported statements and Apple Pay entries are grouped by card here.</p>
                )}
                <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-5 mt-4 flex-1">
                  <div className="flex flex-col items-center justify-center shrink-0">
                    <div className="rounded-full p-2 glass-ring-well">
                      <DonutRing
                        segments={donutSegments}
                        size={156}
                        stroke={12}
                        activeId={activeSlice?.id || null}
                        onSelect={handleDonutSelect}
                        label={`Spending breakdown by ${view}: ${money(Math.round(spent))} total`}
                      >
                        <div className="pointer-events-none text-center px-2.5 max-w-[116px]">
                          {activeSlice ? (
                            <>
                              <span className="block text-[11px] font-medium text-muted truncate">
                                {activeSlice.name}
                              </span>
                              <span className="num block text-[19px] leading-tight font-bold text-ink mt-0.5 truncate">
                                {money(Math.round(activeSlice.amount))}
                              </span>
                              <span
                                className="block text-[11px] font-semibold tabular mt-0.5"
                                style={{ color: activeSlice.tint }}
                              >
                                {Math.round(activeSlice.percentage)}%
                              </span>
                            </>
                          ) : (
                            <>
                              <span className="block text-[9.5px] font-semibold uppercase tracking-[0.08em] text-subtle">
                                Total spent
                              </span>
                              <span className="num block text-[20px] leading-tight font-bold text-ink mt-0.5 truncate">
                                {money(Math.round(spent))}
                              </span>
                              <span className="block text-[11px] font-medium text-muted mt-0.5 tabular">
                                {rows.length} {viewUnit}
                              </span>
                            </>
                          )}
                        </div>
                      </DonutRing>
                    </div>
                  </div>

                  <ul className="flex-1 min-w-0 self-stretch space-y-0.5 -mx-1.5 sm:mx-0">
                    {rows.slice(0, 10).map((r) => {
                      const isFocused = activeSlice?.id === r.id;
                      return (
                        <li key={r.id}>
                          <button
                            type="button"
                            onClick={() => setDrill(r)}
                            onMouseEnter={() => setActiveSliceId(r.id)}
                            onMouseLeave={() => setActiveSliceId((cur) => (cur === r.id ? null : cur))}
                            onFocus={() => setActiveSliceId(r.id)}
                            onBlur={() => setActiveSliceId((cur) => (cur === r.id ? null : cur))}
                            className={cx(
                              'press w-full flex items-center gap-2.5 px-2 py-1.5 rounded-[14px] transition text-left',
                              isFocused ? 'bg-[var(--glass-hover)]' : 'hover:bg-[var(--glass-hover)]'
                            )}
                            aria-label={`${r.name}: ${money(Math.round(r.amount))}, ${Math.round(r.percentage)}%. Show entries`}
                          >
                            <span
                              className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 transition"
                              style={{
                                background: `color-mix(in srgb, ${r.tint} 12%, transparent)`,
                                color: r.tint,
                                boxShadow: isFocused ? `inset 0 0 0 1.25px ${r.tint}, var(--glass-icon-rim)` : 'var(--glass-icon-rim)'
                              }}
                            >
                              <CatIcon name={r.icon} size={14} />
                            </span>
                            <span className="flex-1 min-w-0">
                              <span className="block text-[13.5px] font-semibold text-ink truncate leading-snug">{r.name}</span>
                              <span className="block text-[11px] text-subtle tabular">
                                {r.count} {r.count === 1 ? 'entry' : 'entries'}
                              </span>
                            </span>
                            <span className="text-right shrink-0">
                              <span className="num block text-[14px] font-bold text-ink leading-snug">{money(Math.round(r.amount))}</span>
                              <span className="block text-[11px] font-medium text-subtle tabular">
                                {Math.round(r.percentage)}%
                              </span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </>
            )}
          </Card>
        </section>

        <section className="contain-card lg:col-span-5 flex flex-col">
          <SectionHeader title="Daily spending" action={<Segmented size="sm" ariaLabel="Range" value={range} onChange={setRange} className="w-[144px]" options={[{ value: 7, label: '7d' }, { value: 14, label: '14d' }, { value: 30, label: '30d' }]} />} />
          <Card as="div" className="p-4 flex-1 flex flex-col justify-between">
            <Bars key={range} series={series} money={money} />
          </Card>
        </section>
      </div>

      {/* 6-Month Cashflow & Net Worth Trend (+ 3-Month Projection) */}
      <TrendSection trend={trend} money={money} hasNetWorth={state.netWorth.length > 0} />

      {/* Row 2 Bento: Calendar + History | Highlights + Month Comparison (div wrapper keeps Calendar inside its own isolated <section>) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="space-y-4 lg:col-span-6">
          <section className="contain-card">
            <SectionHeader title="Calendar" />
            <Card as="div" className="p-4">
              <div className="max-w-[360px] mx-auto">
                <Heatmap key={monthLabel} heat={heat} money={money} todayKey={todayKey} onSelectDay={openDayDrill} />
              </div>
            </Card>
          </section>

          {(history.length > 1 || state.cycleHistory.length > 0) && (
            <section className="contain-card">
              <SectionHeader title="History" />
              <Card as="div" className="divide-y divide-[var(--glass-divider)] overflow-hidden">
                {history.map((h) => (
                  <div key={h.key} className="px-4 py-2.5">
                    <div className="flex justify-between items-baseline gap-2 text-[13.5px]">
                      <span className="font-semibold text-ink">{formatMonth(h.month)}</span>
                      <span className="num font-bold text-ink">{money(Math.round(h.total))}</span>
                    </div>
                    <div className="h-[3.5px] mt-1.5 rounded-full bg-[var(--glass-track)] overflow-hidden">
                      <div
                        className="h-full rounded-full anim-grow"
                        style={{
                          width: `${Math.max(h.total > 0 ? 3 : 0, (h.total / historyMax) * 100)}%`,
                          background: 'color-mix(in srgb, var(--text) 72%, transparent)'
                        }}
                      />
                    </div>
                  </div>
                ))}
                {state.cycleHistory.slice(-6).reverse().map((c) => (
                  <div key={`${c.cycle}-${c.endDate}`} className="px-4 py-2.5 flex justify-between items-center gap-2 text-[13px]">
                    <span className="text-muted truncate">Cycle {c.cycle} · {formatShortDate(c.startDate)}–{formatShortDate(new Date(new Date(c.endDate) - 1))}</span>
                    <span className="num font-bold text-ink shrink-0">{money(Math.round(c.totalSpent || 0))}</span>
                  </div>
                ))}
              </Card>
            </section>
          )}
        </div>

        {(notes.length > 0 || comparison.rows.length > 0) && (
          <div className="space-y-4 lg:col-span-6">
            {notes.length > 0 && (
              <section className="contain-card">
                <SectionHeader title="Highlights" />
                <Card as="div" className="divide-y divide-[var(--glass-divider)] overflow-hidden">
                  {notes.map((n, i) => {
                    const Icon = n.tone === 'good' ? CircleCheck : n.tone === 'bad' ? TriangleAlert : n.tone === 'warn' ? TrendingUp : Info;
                    return (
                      <div key={i} className="flex items-start gap-3 px-4 py-2.5">
                        <span className="w-7 h-7 rounded-full glass-well text-ink/75 inline-flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
                          <Icon size={14} />
                        </span>
                        <p className="text-[13px] text-ink leading-snug pt-1 flex-1 min-w-0">
                          {n.text}
                          {n.amount !== undefined && <> <b className="font-semibold tabular">{money(Math.round(n.amount))}</b>.</>}
                        </p>
                      </div>
                    );
                  })}
                </Card>
              </section>
            )}

            {comparison.rows.length > 0 && (
              <section className="contain-card">
                <SectionHeader title={`Compared with ${monthLongFmt.format(comparison.previousMonth)}`} />
                <Card as="div" className="p-4 space-y-3">
                  {comparison.rows.slice(0, 8).map((r) => {
                    const max = Math.max(r.current, r.previous, 1);
                    const tint = tintFor(r);
                    return (
                      <div key={r.id}>
                        <div className="flex items-center justify-between gap-2 text-[13.5px]">
                          <span className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-6 h-6 rounded-full inline-flex items-center justify-center shrink-0"
                              style={{ background: `color-mix(in srgb, ${tint} 12%, transparent)`, color: tint, boxShadow: 'var(--glass-icon-rim)' }}
                            >
                              <CatIcon name={r.icon} size={13} />
                            </span>
                            <span className="truncate font-semibold text-ink">{r.name}</span>
                          </span>
                          <span className="flex items-center gap-1.5 tabular shrink-0">
                            <span className="num font-bold text-ink">{money(Math.round(r.current))}</span>
                            {r.change !== null && (
                              <span className={cx('text-[10.5px] font-semibold inline-flex items-center gap-0.5 h-[19px] px-1.5 rounded-full', r.change > 0 ? 'glass-badge-bad' : 'glass-badge-good')}>
                                {r.change > 0 ? <TrendingUp size={10} /> : <TrendingDown size={10} />}{Math.abs(Math.round(r.change))}%
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="mt-1.5 pl-8 space-y-1">
                          <div className="h-[4px] rounded-full anim-grow" style={{ width: `${(r.current / max) * 100}%`, minWidth: r.current ? 4 : 0, background: tint }} />
                          <div className="h-[3px] rounded-full bg-[var(--glass-handle)]/60" style={{ width: `${(r.previous / max) * 100}%`, minWidth: r.previous ? 4 : 0 }} />
                        </div>
                      </div>
                    );
                  })}
                  <div className="flex items-center gap-3 pt-1 text-[11px] text-subtle">
                    <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-ink/75" aria-hidden="true" />This month</span>
                    <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-[var(--glass-handle)]/60" aria-hidden="true" />Last month</span>
                  </div>
                </Card>
              </section>
            )}
          </div>
        )}
      </div>

      <section className="contain-card">
        <button
          type="button"
          onClick={() => nav.go(state.prefs.geminiKey ? 'assistant' : 'settings')}
          onPointerEnter={() => nav.prefetch?.(state.prefs.geminiKey ? 'assistant' : 'settings')}
          className="press w-full text-left glass-tile rounded-[20px] p-3.5 sm:p-4 flex items-center gap-3 transition"
        >
          <span className="w-9 h-9 rounded-full glass-well text-ink inline-flex items-center justify-center shrink-0">
            <Sparkles size={16} />
          </span>
          <span className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-2">
            <span className="font-display text-[14px] font-semibold text-ink truncate">Ask about your spending</span>
            <span className="text-[12.5px] text-muted truncate">{state.prefs.geminiKey ? 'Chat, monthly report card and budget tune-up.' : 'Optional: add a Gemini key in Settings.'}</span>
          </span>
          <span className="h-7 px-3 rounded-full glass-btn-soft text-[12px] font-semibold inline-flex items-center gap-0.5 shrink-0">{state.prefs.geminiKey ? 'Open' : 'Set up'}<ChevronRight size={14} /></span>
        </button>
      </section>

      {drill && (
        <Sheet open onClose={() => setDrill(null)} title={drill.name}>
          <div className="flex items-center gap-3 mb-3">
            <span
              className={cx('w-10 h-10 rounded-full flex items-center justify-center shrink-0', drill.isDay && 'glass-well text-ink')}
              style={drill.isDay ? undefined : { background: `color-mix(in srgb, ${drill.tint} 12%, transparent)`, color: drill.tint, boxShadow: 'var(--glass-icon-rim)' }}
            >
              {drill.isDay ? <Calendar size={18} /> : <CatIcon name={drill.icon} size={18} />}
            </span>
            <div className="min-w-0">
              <p className="num text-[22px] font-bold truncate">{money(drill.amount)}</p>
              <p className="text-[13px] text-muted">{drillEntries.length} {drillEntries.length === 1 ? 'entry' : 'entries'} · {Math.round(drill.percentage)}% of {monthLabel}</p>
            </div>
          </div>
          <div className="-mx-5 divide-y divide-[var(--glass-divider)]">
            {drillEntries.map((t) => (
              <TxRow key={t.id} tx={t} category={catMap.get(t.categoryId) || null} money={money} showDate onSelect={openDrillTx} />
            ))}
          </div>
        </Sheet>
      )}
    </div>
  );
}

const CARD_TINTS = ['#475569', '#0ea5e9', '#10b981', '#f59e0b', '#e11d48', '#8b5cf6', '#14b8a6'];

const FlowMetric = memo(function FlowMetric({ icon, label, value, pct, color, valueClass = 'text-hero-fg', sub }) {
  const fillPct = Math.max(pct > 0 ? 6 : 0, Math.min(100, Math.round(pct * 100)));
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1 text-[11px] font-medium text-hero-muted">
        <span style={{ color }} aria-hidden="true">{icon}</span>
        <span className="truncate">{label}</span>
      </div>
      <p className={cx('num text-[17px] sm:text-[19px] font-bold mt-0.5 leading-tight truncate', valueClass)}>
        {value}
      </p>
      <div className="h-[3px] mt-1.5 rounded-full overflow-hidden" style={{ background: 'var(--hero-track)' }}>
        <div className="h-full rounded-full anim-grow" style={{ width: `${fillPct}%`, background: color }} />
      </div>
      {sub && <p className="text-[10.5px] sm:text-[11px] text-hero-muted mt-1 truncate tabular">{sub}</p>}
    </div>
  );
});

const Bars = memo(function Bars({ series, money }) {
  const { days, max, avg } = series;
  const [selected, setSelected] = useState(null);
  const h = 152;
  const top = Math.max(max, 1);
  const dense = days.length > 14;
  const picked = days.find((d) => d.key === selected) || null;
  const avgPct = Math.min(94, (avg / top) * 100);

  return (
    <div className="flex flex-col flex-1 justify-between">
      <div className="flex items-center justify-between text-xs text-muted mb-3 min-h-6 gap-2">
        {picked ? (
          <>
            <span className="truncate">
              <b className="text-ink font-semibold">{weekdayDayFmt.format(picked.date)}</b>
              {' · '}
              <b className="text-ink tabular font-semibold">{money(picked.total)}</b>
            </span>
            <button type="button" onClick={() => setSelected(null)} className="press h-6 px-2.5 rounded-full glass-btn-soft text-[11.5px] font-semibold shrink-0 transition">Reset</button>
          </>
        ) : (
          <>
            <span>Average <b className="text-ink font-semibold tabular">{money(Math.round(avg))}</b>/day</span>
            <span>Peak <b className="text-ink font-semibold tabular">{money(Math.round(max))}</b></span>
          </>
        )}
      </div>
      <div className="relative border-b border-[var(--glass-divider)]" style={{ height: h }}>
        <div className="absolute inset-x-0 top-1/2 border-t border-[var(--glass-divider)]/50 pointer-events-none" aria-hidden="true" />
        {avg > 0 && (
          <div className="absolute inset-x-0 pointer-events-none z-[2]" style={{ bottom: `${avgPct}%` }} aria-hidden="true">
            <div className="w-full border-t border-dashed border-line-strong/75" />
            <span
              className={cx(
                'absolute right-0 h-[18px] px-1.5 rounded-full bg-bg/85 border border-[var(--glass-divider)] text-[10px] font-medium text-muted tabular inline-flex items-center leading-none',
                avgPct > 82 ? 'top-1' : 'bottom-1'
              )}
            >
              avg {money(Math.round(avg))}
            </span>
          </div>
        )}
        <div className={cx('absolute inset-0 flex items-end pt-2', dense ? 'gap-[3px]' : 'gap-2')}>
          {days.map((d, i) => {
            const label = weekdayDayFmt.format(d.date);
            const active = selected === d.key;
            const dimmed = selected && !active;
            const isHigh = d.total > avg && avg > 0;
            const isLatest = i === days.length - 1;
            const hasSpend = d.total > 0;
            const pillarStyle = hasSpend ? {
              height: `${Math.max(6, (d.total / top) * 100)}%`,
              background: isHigh
                ? 'linear-gradient(180deg, color-mix(in srgb, var(--danger) 82%, transparent) 0%, color-mix(in srgb, var(--danger) 36%, transparent) 100%)'
                : isLatest
                  ? 'linear-gradient(180deg, color-mix(in srgb, var(--text) 62%, transparent) 0%, color-mix(in srgb, var(--text) 26%, transparent) 100%)'
                  : 'linear-gradient(180deg, color-mix(in srgb, var(--text) 32%, transparent) 0%, color-mix(in srgb, var(--text) 12%, transparent) 100%)',
              borderTop: isHigh
                ? '1px solid color-mix(in srgb, var(--danger) 58%, rgba(255, 255, 255, 0.36))'
                : '1px solid color-mix(in srgb, var(--text) 24%, rgba(255, 255, 255, 0.28))',
              boxShadow: active
                ? `inset 0 1px 0 rgba(255,255,255,0.45), 0 0 0 1px ${isHigh ? 'var(--danger)' : 'var(--text)'}`
                : 'inset 0 1px 0 rgba(255,255,255,0.28)'
            } : {
              height: '2px',
              background: 'var(--glass-track)'
            };
            return (
              <button
                key={d.key}
                type="button"
                onClick={() => setSelected((cur) => (cur === d.key ? null : d.key))}
                aria-pressed={active}
                aria-label={`${label}: ${money(d.total)}`}
                title={`${label}: ${money(d.total)}`}
                className="flex-1 h-full flex items-end rounded-t-lg focus-visible:outline-offset-1"
              >
                <span
                  className={cx(
                    'block w-full transition-all duration-200',
                    dense ? 'rounded-t-[4px] rounded-b-[1px]' : 'rounded-t-[7px] rounded-b-[2px]',
                    dimmed && 'opacity-30'
                  )}
                  style={pillarStyle}
                />
              </button>
            );
          })}
        </div>
      </div>
      <div className={cx('flex mt-2', dense ? 'gap-[3px]' : 'gap-2')}>
        {days.map((d, i) => (
          <span key={d.key} className={cx('flex-1 text-center text-[10px] tabular', selected === d.key ? 'text-ink font-bold' : 'text-subtle')}>
            {dense ? (i % 5 === 0 || i === days.length - 1 ? d.date.getDate() : '') : weekdayNarrowFmt.format(d.date)}
          </span>
        ))}
      </div>
    </div>
  );
});

const HEATMAP_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const HEATMAP_LEGEND = [0, 0.2, 0.5, 0.75, 1];

const heatmapCellStyle = (ratio) => {
  if (ratio > 0.85) {
    return {
      backgroundColor: 'color-mix(in srgb, var(--text) 90%, transparent)',
      borderColor: 'color-mix(in srgb, var(--text) 78%, transparent)',
      color: 'var(--bg)',
      boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.14)'
    };
  }
  if (ratio > 0.6) {
    return {
      backgroundColor: 'color-mix(in srgb, var(--text) 68%, transparent)',
      borderColor: 'color-mix(in srgb, var(--text) 52%, transparent)',
      color: 'var(--bg)',
      boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.16)'
    };
  }
  if (ratio > 0.28) {
    return {
      backgroundColor: 'color-mix(in srgb, var(--text) 24%, transparent)',
      borderColor: 'color-mix(in srgb, var(--text) 28%, transparent)',
      color: 'var(--text)',
      boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.22)'
    };
  }
  return {
    backgroundColor: 'color-mix(in srgb, var(--text) 11%, transparent)',
    borderColor: 'color-mix(in srgb, var(--text) 16%, transparent)',
    color: 'var(--text)',
    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.24)'
  };
};

const Heatmap = memo(function Heatmap({ heat, money, todayKey, onSelectDay }) {
  const [selected, setSelected] = useState(null);
  const picked = heat.cells.find((c) => c && c.key === selected) || null;
  return (
    <div>
      <div className="grid grid-cols-7 gap-1.5">
        {HEATMAP_LABELS.map((l, i) => <span key={i} className="text-center text-[10px] font-semibold tracking-[0.06em] text-subtle pb-0.5">{l}</span>)}
        {heat.cells.map((cell, i) => {
          if (!cell) return <span key={`e${i}`} />;
          const ratio = heat.max > 0 ? cell.total / heat.max : 0;
          const isToday = cell.key === todayKey;
          const active = selected === cell.key;
          const hasSpend = cell.total > 0;
          if (!hasSpend) {
            return (
              <span
                key={cell.key}
                className={cx('aspect-square rounded-[11px] glass-well flex items-center justify-center text-[11px] tabular', isToday ? 'ring-1.5 ring-ink/70 text-ink font-bold' : 'text-subtle')}
                title={`${cell.key}: ${money(0)}`}
              >
                {cell.day}
              </span>
            );
          }
          return (
            <button
              key={cell.key}
              type="button"
              onClick={() => setSelected((cur) => (cur === cell.key ? null : cell.key))}
              aria-pressed={active}
              aria-label={`${cell.key}: ${money(cell.total)}`}
              title={`${cell.key}: ${money(cell.total)}`}
              className={cx(
                'press aspect-square rounded-[11px] border flex items-center justify-center text-[11px] font-semibold tabular hover:brightness-105 transition',
                isToday && 'ring-1.5 ring-ink/70',
                active && 'ring-2 ring-ink scale-[1.04]'
              )}
              style={heatmapCellStyle(ratio)}
            >
              {cell.day}
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-2 mt-3 min-h-7">
        {picked ? (
          <div className="flex items-center gap-2 text-xs text-muted min-w-0">
            <span className="truncate">
              <b className="text-ink font-semibold">{shortMonthDayFmt.format(dateFromDayKey(picked.key))}</b>
              {' · '}
              <b className="text-ink tabular font-semibold">{money(picked.total)}</b>
            </span>
            <button type="button" onClick={() => onSelectDay(picked)} className="press h-7 px-2.5 rounded-full glass-btn-soft text-[11.5px] font-semibold shrink-0 transition">
              See entries
            </button>
          </div>
        ) : (
          <span className="text-[11px] text-subtle">Tap a shaded day for details</span>
        )}
        <div className="flex items-center gap-1 text-[10.5px] text-subtle shrink-0">
          Less
          {HEATMAP_LEGEND.map((r) => (
            <span
              key={r}
              className={cx('w-3 h-3 rounded-[4px] border', r === 0 && 'glass-well border-transparent')}
              style={r > 0 ? heatmapCellStyle(r) : undefined}
            />
          ))}
          More
        </div>
      </div>
    </div>
  );
});

const TrendSection = memo(function TrendSection({ trend, money, hasNetWorth }) {
  const [tab, setTab] = useState('cashflow');
  const [pickedIdx, setPickedIdx] = useState(null);
  const months = trend?.months || [];
  const projected = trend?.projected || [];
  const hasAnyFlow = months.some((m) => m.incoming > 0 || m.spent > 0);
  if (!hasAnyFlow && !hasNetWorth) return null;

  const maxFlow = Math.max(1, ...months.map((m) => Math.max(m.incoming, m.spent)));
  const picked = pickedIdx !== null ? months[pickedIdx] || null : months[months.length - 1] || null;

  // Net worth combined points (6 historical + 3 projected).
  const allNw = [...months.map((m) => m.netWorth), ...projected.map((p) => p.netWorth)];
  const minNw = Math.min(...allNw, 0);
  const maxNw = Math.max(...allNw, 1);
  const spanNw = Math.max(1, maxNw - minNw);
  const totalPts = Math.max(1, months.length + projected.length - 1);
  const nwCoord = (idx, val) => ({
    x: 10 + (idx / totalPts) * 280,
    y: 88 - ((val - minNw) / spanNw) * 76
  });
  const histCoords = months.map((m, i) => nwCoord(i, m.netWorth));
  const projCoords = [
    histCoords[histCoords.length - 1],
    ...projected.map((p, j) => nwCoord(months.length + j, p.netWorth))
  ].filter(Boolean);
  const toLine = (pts) => pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  return (
    <section className="contain-card" aria-label="6-month trend">
      <SectionHeader
        title="6-month trend"
        action={(
          <Segmented
            size="sm"
            ariaLabel="Trend view"
            value={tab}
            onChange={(v) => { setTab(v); setPickedIdx(null); }}
            className="w-[186px]"
            options={[{ value: 'cashflow', label: 'Cashflow' }, { value: 'networth', label: 'Net worth' }]}
          />
        )}
      />
      <Card as="div" className="p-4">
        {tab === 'cashflow' ? (
          <div>
            <div className="flex items-center justify-between gap-2 text-xs mb-3 flex-wrap">
              {picked ? (
                <div className="flex items-center gap-2.5 tabular flex-wrap">
                  <span className="font-semibold text-ink">{picked.label} {picked.year}</span>
                  <span className="text-accent-strong font-semibold">+{money(Math.round(picked.incoming))}</span>
                  <span className="text-muted">−{money(Math.round(picked.spent))}</span>
                  <span className={cx('font-bold', picked.net >= 0 ? 'text-accent-strong' : 'text-danger')}>
                    ({picked.net >= 0 ? '+' : '−'}{money(Math.abs(Math.round(picked.net)))})
                  </span>
                </div>
              ) : <span className="text-muted">Monthly cashflow</span>}
              <span className="text-[11.5px] text-subtle tabular">
                Avg net <b className={cx('font-semibold', trend.avgMonthlyNet >= 0 ? 'text-accent-strong' : 'text-danger')}>
                  {trend.avgMonthlyNet >= 0 ? '+' : '−'}{formatMoneyCompact(Math.abs(trend.avgMonthlyNet), money.symbol)}/mo
                </b>
              </span>
            </div>

            <div className="grid grid-cols-6 gap-2 sm:gap-3 items-end h-[126px] pt-2">
              {months.map((m, i) => {
                const inH = m.incoming > 0 ? Math.max(6, Math.round((m.incoming / maxFlow) * 92)) : 3;
                const outH = m.spent > 0 ? Math.max(6, Math.round((m.spent / maxFlow) * 92)) : 3;
                const active = (pickedIdx ?? months.length - 1) === i;
                return (
                  <button
                    key={`${m.year}-${m.month}`}
                    type="button"
                    onClick={() => setPickedIdx(i)}
                    aria-pressed={active}
                    aria-label={`${m.label} ${m.year}: ${money(m.incoming)} in, ${money(m.spent)} out`}
                    className={cx(
                      'press flex flex-col items-center justify-end h-full rounded-xl px-1 py-1 transition',
                      active ? 'bg-[var(--glass-hover)]' : 'hover:bg-[var(--glass-hover)]/60'
                    )}
                  >
                    <div className="flex items-end justify-center gap-1 w-full flex-1 pb-1.5">
                      <span
                        className="w-2.5 sm:w-3.5 rounded-t-full transition-all"
                        style={{
                          height: inH,
                          background: m.incoming > 0 ? 'var(--accent)' : 'var(--glass-track)',
                          opacity: active ? 1 : 0.78
                        }}
                      />
                      <span
                        className="w-2.5 sm:w-3.5 rounded-t-full transition-all"
                        style={{
                          height: outH,
                          background: m.spent > 0 ? 'var(--danger)' : 'var(--glass-track)',
                          opacity: active ? 0.92 : 0.65
                        }}
                      />
                    </div>
                    <span className={cx('text-[10.5px] font-semibold leading-none', active ? 'text-ink' : 'text-subtle')}>{m.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between text-[11px] text-subtle mt-2.5 pt-2 border-t border-[var(--glass-divider)]">
              <span className="inline-flex items-center gap-3">
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-accent" />Money in</span>
                <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-danger" />Money out</span>
              </span>
              <span>Tap a month</span>
            </div>
          </div>
        ) : (
          <div>
            <div className="flex items-center justify-between gap-2 text-xs mb-3 flex-wrap">
              <span className="text-muted">
                Now <b className="num font-bold text-ink">{money(Math.round(trend.currentNetWorth))}</b>
              </span>
              <span className="text-muted tabular">
                3-month forecast{' '}
                <b className={cx('num font-bold', trend.projectedNetWorth3m >= trend.currentNetWorth ? 'text-accent-strong' : 'text-danger')}>
                  {money(Math.round(trend.projectedNetWorth3m))}
                </b>
              </span>
            </div>

            <div className="rounded-2xl glass-well px-3 pt-3 pb-2">
              <svg viewBox="0 0 300 98" className="w-full h-[102px] overflow-visible" role="img" aria-label={`Net worth trend from ${money(Math.round(months[0]?.netWorth || 0))} to ${money(Math.round(trend.projectedNetWorth3m))}`}>
                <line x1="10" y1="88" x2="290" y2="88" stroke="var(--glass-divider)" strokeWidth="1" />
                {histCoords.length >= 2 && (
                  <path d={toLine(histCoords)} fill="none" stroke="var(--text)" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
                )}
                {projCoords.length >= 2 && (
                  <path d={toLine(projCoords)} fill="none" stroke="var(--accent)" strokeWidth="2" strokeDasharray="4 4" strokeLinecap="round" strokeLinejoin="round" />
                )}
                {histCoords.map((p, i) => (
                  <circle key={`h-${i}`} cx={p.x} cy={p.y} r={i === histCoords.length - 1 ? 3.5 : 2.5} fill="var(--text)" />
                ))}
                {projCoords.slice(1).map((p, i) => (
                  <circle key={`p-${i}`} cx={p.x} cy={p.y} r={2.5} fill="var(--accent)" />
                ))}
              </svg>
              <div className="grid grid-cols-9 text-center text-[10px] text-subtle tabular mt-1">
                {months.map((m) => <span key={`${m.year}-${m.month}`}>{m.label}</span>)}
                {projected.map((p) => <span key={`p-${p.year}-${p.month}`} className="text-accent-strong font-medium">{p.label}</span>)}
              </div>
            </div>

            <div className="flex items-center justify-between text-[11px] text-subtle mt-2.5">
              <span className="inline-flex items-center gap-3">
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-0.5 bg-ink inline-block rounded-full" />History (estimated)</span>
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-0.5 bg-accent inline-block rounded-full" />3m pace forecast</span>
              </span>
              <span className="tabular">{trend.avgMonthlyNet >= 0 ? '+' : '−'}{formatMoneyCompact(Math.abs(trend.avgMonthlyNet), money.symbol)}/mo</span>
            </div>
          </div>
        )}
      </Card>
    </section>
  );
});
