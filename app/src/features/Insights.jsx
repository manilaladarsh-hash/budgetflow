import { memo, useCallback, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Sparkles, TrendingUp, TrendingDown, CircleCheck, TriangleAlert, Info, ChartPie, ArrowDownLeft, ArrowUpRight, Calendar } from 'lucide-react';
import { useStoreDay, useStoreState } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import {
  spendingEntries, merchantMatcher, accountMatcher, categoryMatcher, dayMatcher
} from '../lib/analytics.js';
import { wasmInsightsBundle } from '../lib/wasm.js';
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
      tint: 'var(--brand)',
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
    <div className="space-y-6 pt-1 stagger">
      {/* Centered Compact Month Capsule */}
      <div className="flex justify-center">
        <div className="inline-flex items-center justify-between gap-1.5 w-full max-w-[360px] glass-pill rounded-full p-1">
          <IconButton label="Previous month" variant="secondary" size={36} onClick={() => { setMonth((m) => shiftMonth(m, -1)); setActiveSliceId(null); }}>
            <ChevronLeft size={18} />
          </IconButton>
          <div className="flex items-center justify-center gap-2 min-w-0 px-1.5">
            <p className="font-display text-[14.5px] font-bold tracking-[-0.015em] text-ink truncate">{monthLabel}</p>
            {!isCurrent && (
              <button
                type="button"
                onClick={() => { setMonth(new Date(todayDate.getFullYear(), todayDate.getMonth(), 1, 12)); setActiveSliceId(null); }}
                className="press h-7 px-2.5 rounded-full glass-btn-soft text-[11.5px] font-semibold shrink-0 transition"
              >
                This month
              </button>
            )}
          </div>
          <IconButton label="Next month" variant="secondary" size={36} disabled={isCurrent} onClick={() => { setMonth((m) => shiftMonth(m, 1)); setActiveSliceId(null); }} className="disabled:opacity-30">
            <ChevronRight size={18} />
          </IconButton>
        </div>
      </div>

      {/* Hero Financial Pulse with Concentric Dual-Ring Liquid Glass Gauge */}
      <section className="bg-hero hero-shine rounded-[28px] p-5 sm:p-6" aria-label="Money in and out">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[12.5px] font-medium text-hero-muted">{flow.net >= 0 ? 'You kept' : 'You spent more than came in by'}</p>
            <p className="num text-[38px] sm:text-[42px] leading-[1.02] font-extrabold mt-1 truncate">{money(Math.abs(Math.round(flow.net)))}</p>
            <div className="flex items-center flex-wrap gap-1.5 mt-1.5 text-[13px] text-hero-muted">
              {flow.savingsRate !== null ? (
                <>
                  <span className={cx('inline-flex items-center h-5 px-2 rounded-full text-[11.5px] font-bold tabular', flow.savingsRate >= 0 ? 'glass-badge-good' : 'glass-badge-bad')}>
                    {Math.round(flow.savingsRate)}%
                  </span>
                  <span>of your income saved</span>
                </>
              ) : flow.refunds > 0 ? (
                <span>From refunds & credits (no income logged)</span>
              ) : (
                <span>No income recorded this month</span>
              )}
            </div>
          </div>
          {(budget > 0 || hasSavingsRing) && (
            <div className="shrink-0 rounded-full p-1.5 glass-ring-well">
              <Ring
                value={budget > 0 ? spent : Math.min(100, flow.savingsRate)}
                max={budget > 0 ? budget : 100}
                size={86}
                stroke={6.5}
                color={budget > 0 ? budgetRingColor : 'var(--accent)'}
                track="var(--hero-track)"
                glow
                innerValue={budget > 0 && hasSavingsRing ? Math.min(100, flow.savingsRate) : undefined}
                innerMax={100}
                innerColor="var(--accent)"
                innerTrack="var(--hero-track)"
                label={budget > 0
                  ? `${budgetPct}% of monthly budget spent${hasSavingsRing ? `, ${Math.round(flow.savingsRate)}% of income saved` : ''}`
                  : `${Math.round(flow.savingsRate)}% of income saved`}
              >
                <span className="text-center leading-none">
                  <span className="num block text-[17px] font-extrabold text-hero-fg">
                    {budget > 0 ? `${budgetPct}%` : `${Math.round(flow.savingsRate)}%`}
                  </span>
                  <span className="block text-[8.5px] font-semibold uppercase tracking-[0.07em] text-hero-muted mt-0.5">
                    {budget > 0 ? 'budget' : 'saved'}
                  </span>
                </span>
              </Ring>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-4 pt-4 border-t border-[var(--hero-line)]">
          <FlowCapsule
            icon={<ArrowDownLeft size={14} />}
            label="Money in"
            value={money(Math.round(totalIn))}
            pct={totalIn / maxFlow}
            color="var(--accent)"
            sub={flow.refunds > 0 ? `incl. ${money(Math.round(flow.refunds))} refunds` : undefined}
          />
          <FlowCapsule
            icon={<ArrowUpRight size={14} />}
            label="Money out"
            value={money(Math.round(flow.spent))}
            pct={flow.spent / maxFlow}
            color="var(--danger)"
            sub={spentChange !== null ? `${spentChange > 0 ? '+' : ''}${Math.round(spentChange)}% vs ${monthShortFmt.format(prevMonth)}` : undefined}
          />
        </div>

        <div className="grid grid-cols-2 gap-4 mt-4 pt-3.5 border-t border-[var(--hero-line)] text-xs">
          <div className="min-w-0">
            <span className="text-hero-muted">Spent vs budget</span>
            <p className="mt-0.5 tabular truncate">
              <b className={cx('num text-[15px] font-bold', budget && spent > budget ? 'text-danger' : 'text-hero-fg')}>{money(Math.round(spent))}</b>
              {budget > 0 && <span className="text-hero-muted"> of ~{money(Math.round(budget))}</span>}
            </p>
          </div>
          <div className="min-w-0">
            <span className="text-hero-muted">Daily average</span>
            <p className="mt-0.5 tabular truncate">
              <b className={cx('num text-[15px] font-bold', dailyAvg > dailyTarget ? 'text-warn' : 'text-accent-strong')}>{money(dailyAvg)}</b>
              <span className="text-hero-muted"> · target {money(dailyTarget)}/day</span>
            </p>
          </div>
        </div>
      </section>

      {/* Primary analytics bento: Where it went + Daily spending & Highlights */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <section className="contain-card lg:col-span-7">
          <SectionHeader title="Where it went" />
          <Card as="div" className="p-4 sm:p-5">
            <Segmented
              ariaLabel="Group spending by"
              size="sm"
              value={view}
              onChange={handleViewChange}
              options={[{ value: 'budgets', label: 'Budgets' }, { value: 'merchants', label: 'Merchants' }, { value: 'cards', label: 'Cards' }]}
            />
            {rows.length === 0 ? (
              <EmptyState icon={<ChartPie size={24} />} title="No spending this month" body="Log expenses or import a statement to see where your money goes." />
            ) : (
              <>
                {view === 'cards' && !hasAccounts && (
                  <p className="text-[13px] text-muted mt-3">Entries you add by hand have no card. Imported statements and Apple Pay entries are grouped by card here.</p>
                )}
                <div className="flex flex-col sm:flex-row sm:items-start gap-5 mt-5">
                  <div className="flex flex-col items-center justify-center shrink-0 sm:pt-1">
                    <div className="rounded-full p-2.5 glass-ring-well">
                      <DonutRing
                        segments={donutSegments}
                        size={164}
                        stroke={14}
                        activeId={activeSlice?.id || null}
                        onSelect={handleDonutSelect}
                        label={`Spending breakdown by ${view}: ${money(Math.round(spent))} total`}
                      >
                        <div className="pointer-events-none text-center px-3 max-w-[126px]">
                          {activeSlice ? (
                            <>
                              <span className="inline-flex items-center justify-center gap-1 max-w-full">
                                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: activeSlice.tint }} aria-hidden="true" />
                                <span className="text-[11px] font-semibold text-muted truncate">{activeSlice.name}</span>
                              </span>
                              <span className="num block text-[20px] leading-tight font-extrabold text-ink mt-0.5 truncate">
                                {money(Math.round(activeSlice.amount))}
                              </span>
                              <span
                                className="inline-flex items-center justify-center mt-1 h-5 px-2 rounded-full text-[10.5px] font-bold tabular"
                                style={{ background: `color-mix(in srgb, ${activeSlice.tint} 16%, transparent)`, color: activeSlice.tint }}
                              >
                                {Math.round(activeSlice.percentage)}%
                              </span>
                            </>
                          ) : (
                            <>
                              <span className="block text-[10px] font-semibold uppercase tracking-[0.08em] text-subtle">
                                Total spent
                              </span>
                              <span className="num block text-[21px] leading-tight font-extrabold text-ink mt-0.5 truncate">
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

                  <ul className="flex-1 min-w-0 self-stretch space-y-0.5 -mx-2 sm:mx-0">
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
                              'press w-full flex items-center gap-3 px-2.5 py-2 rounded-[16px] transition text-left',
                              isFocused ? 'bg-[var(--glass-hover)]' : 'hover:bg-[var(--glass-hover)]'
                            )}
                            aria-label={`${r.name}: ${money(Math.round(r.amount))}, ${Math.round(r.percentage)}%. Show entries`}
                          >
                            <span
                              className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition"
                              style={{
                                background: `color-mix(in srgb, ${r.tint} 16%, transparent)`,
                                color: r.tint,
                                boxShadow: isFocused ? `inset 0 0 0 1.5px ${r.tint}, var(--glass-icon-rim)` : 'var(--glass-icon-rim)'
                              }}
                            >
                              <CatIcon name={r.icon} size={15} />
                            </span>
                            <span className="flex-1 min-w-0">
                              <span className="block text-[14px] font-semibold text-ink truncate leading-snug">{r.name}</span>
                              <span className="block text-[11.5px] text-muted tabular">
                                {r.count} {r.count === 1 ? 'entry' : 'entries'}
                              </span>
                            </span>
                            <span className="text-right shrink-0">
                              <span className="num block text-[14.5px] font-bold text-ink leading-snug">{money(Math.round(r.amount))}</span>
                              <span className="inline-flex items-center justify-end gap-1 text-[11px] font-semibold text-muted tabular">
                                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: r.tint }} aria-hidden="true" />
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

        <section className="contain-card lg:col-span-5">
          <SectionHeader title="Daily spending" action={<Segmented size="sm" ariaLabel="Range" value={range} onChange={setRange} className="w-40" options={[{ value: 7, label: '7d' }, { value: 14, label: '14d' }, { value: 30, label: '30d' }]} />} />
          <Card as="div" className="p-4 sm:p-5">
            <Bars key={range} series={series} money={money} />
          </Card>
        </section>
      </div>

      {/* Secondary analytics bento: Calendar + History | Highlights + Month Comparison (div wrapper keeps Calendar inside its own isolated <section>) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="space-y-5 lg:col-span-6">
          <section className="contain-card">
            <SectionHeader title="Calendar" />
            <Card as="div" className="p-4 sm:p-5">
              <div className="max-w-[380px] mx-auto">
                <Heatmap key={monthLabel} heat={heat} money={money} todayKey={todayKey} onSelectDay={openDayDrill} />
              </div>
            </Card>
          </section>

          {(history.length > 1 || state.cycleHistory.length > 0) && (
            <section className="contain-card">
              <SectionHeader title="History" />
              <Card as="div" className="divide-y divide-[var(--glass-divider)] overflow-hidden">
                {history.map((h) => (
                  <div key={h.key} className="px-4 py-3">
                    <div className="flex justify-between items-baseline gap-2 text-[14px]">
                      <span className="font-semibold text-ink">{formatMonth(h.month)}</span>
                      <span className="num font-bold text-ink">{money(Math.round(h.total))}</span>
                    </div>
                    <div className="h-[5px] mt-2 rounded-full bg-[var(--glass-track)] overflow-hidden">
                      <div className="h-full rounded-full bg-brand-grad anim-grow" style={{ width: `${Math.max(h.total > 0 ? 3 : 0, (h.total / historyMax) * 100)}%` }} />
                    </div>
                  </div>
                ))}
                {state.cycleHistory.slice(-6).reverse().map((c) => (
                  <div key={`${c.cycle}-${c.endDate}`} className="px-4 py-3 flex justify-between items-center gap-2 text-[13.5px]">
                    <span className="text-muted truncate">Cycle {c.cycle} · {formatShortDate(c.startDate)}–{formatShortDate(new Date(new Date(c.endDate) - 1))}</span>
                    <span className="num font-bold text-ink shrink-0">{money(Math.round(c.totalSpent || 0))}</span>
                  </div>
                ))}
              </Card>
            </section>
          )}
        </div>

        {(notes.length > 0 || comparison.rows.length > 0) && (
          <div className="space-y-5 lg:col-span-6">
            {notes.length > 0 && (
              <section className="contain-card">
                <SectionHeader title="Highlights" />
                <Card as="div" className="divide-y divide-[var(--glass-divider)] overflow-hidden">
                  {notes.map((n, i) => {
                    const Icon = n.tone === 'good' ? CircleCheck : n.tone === 'bad' ? TriangleAlert : n.tone === 'warn' ? TrendingUp : Info;
                    const color = { good: 'var(--accent)', bad: 'var(--danger)', warn: 'var(--warn)', info: 'var(--brand)' }[n.tone];
                    return (
                      <div key={i} className="flex items-start gap-3 px-4 py-3.5">
                        <span
                          className="w-9 h-9 rounded-full inline-flex items-center justify-center shrink-0"
                          style={{ background: `color-mix(in srgb, ${color} 15%, transparent)`, color, boxShadow: 'var(--glass-icon-rim)' }}
                        >
                          <Icon size={16} />
                        </span>
                        <p className="text-[13.5px] text-ink leading-snug pt-1.5 flex-1 min-w-0">
                          {n.text}
                          {n.amount !== undefined && <> <b className="font-bold tabular">{money(Math.round(n.amount))}</b>.</>}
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
                <Card as="div" className="p-4 sm:p-5 space-y-3.5">
                  {comparison.rows.slice(0, 8).map((r) => {
                    const max = Math.max(r.current, r.previous, 1);
                    const tint = tintFor(r);
                    return (
                      <div key={r.id}>
                        <div className="flex items-center justify-between gap-2 text-[14px]">
                          <span className="flex items-center gap-2.5 min-w-0">
                            <span
                              className="w-7 h-7 rounded-full inline-flex items-center justify-center shrink-0"
                              style={{ background: `color-mix(in srgb, ${tint} 15%, transparent)`, color: tint, boxShadow: 'var(--glass-icon-rim)' }}
                            >
                              <CatIcon name={r.icon} size={14} />
                            </span>
                            <span className="truncate font-semibold text-ink">{r.name}</span>
                          </span>
                          <span className="flex items-center gap-2 tabular shrink-0">
                            <span className="num font-bold text-ink">{money(Math.round(r.current))}</span>
                            {r.change !== null && (
                              <span className={cx('text-[11px] font-semibold inline-flex items-center gap-0.5 h-5 px-2 rounded-full', r.change > 0 ? 'glass-badge-bad' : 'glass-badge-good')}>
                                {r.change > 0 ? <TrendingUp size={11} /> : <TrendingDown size={11} />}{Math.abs(Math.round(r.change))}%
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="mt-2 pl-9 space-y-1">
                          <div className="h-[5px] rounded-full anim-grow shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]" style={{ width: `${(r.current / max) * 100}%`, minWidth: r.current ? 4 : 0, background: tint }} />
                          <div className="h-[4px] rounded-full bg-[var(--glass-handle)]/70" style={{ width: `${(r.previous / max) * 100}%`, minWidth: r.previous ? 4 : 0 }} />
                        </div>
                      </div>
                    );
                  })}
                  <div className="flex items-center gap-3 pt-1 text-[11px] text-subtle">
                    <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-brand/80" aria-hidden="true" />This month</span>
                    <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-[var(--glass-handle)]" aria-hidden="true" />Last month</span>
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
          className="press w-full text-left glass-envelope rounded-[24px] p-4 sm:p-5 flex items-center gap-4 transition"
          style={{ '--env-tint': 'var(--brand)' }}
        >
          <span className="w-11 h-11 rounded-[16px] bg-brand-grad flex items-center justify-center shrink-0"><Sparkles size={20} /></span>
          <span className="flex-1 min-w-0">
            <span className="block font-display font-bold text-ink">Ask about your spending</span>
            <span className="block text-[13.5px] text-muted">{state.prefs.geminiKey ? 'Chat, monthly report card and budget tune-up.' : 'Optional: add a Gemini key in Settings.'}</span>
          </span>
          <span className="h-8 px-3.5 rounded-full glass-btn-soft text-xs font-semibold inline-flex items-center gap-0.5 shrink-0">{state.prefs.geminiKey ? 'Open' : 'Set up'}<ChevronRight size={15} /></span>
        </button>
      </section>

      {drill && (
        <Sheet open onClose={() => setDrill(null)} title={drill.name}>
          <div className="flex items-center gap-3 mb-3">
            <span className="w-12 h-12 rounded-[16px] flex items-center justify-center shrink-0" style={{ background: `color-mix(in srgb, ${drill.tint} 15%, transparent)`, color: drill.tint, boxShadow: 'var(--glass-icon-rim)' }}>
              {drill.isDay ? <Calendar size={22} /> : <CatIcon name={drill.icon} size={22} />}
            </span>
            <div className="min-w-0">
              <p className="num text-2xl font-extrabold truncate">{money(drill.amount)}</p>
              <p className="text-sm text-muted">{drillEntries.length} {drillEntries.length === 1 ? 'entry' : 'entries'} · {Math.round(drill.percentage)}% of {monthLabel}</p>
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

const CARD_TINTS = ['#2563eb', '#0ea5e9', '#f97316', '#14b8a6', '#ec4899', '#f59e0b', '#64748b'];

const FlowCapsule = memo(function FlowCapsule({ icon, label, value, pct, color = 'var(--brand)', sub }) {
  const fillPct = Math.max(pct > 0 ? 8 : 0, Math.min(100, Math.round(pct * 100)));
  return (
    <div
      className="glass-envelope rounded-[18px] px-3.5 py-2.5 min-w-0"
      style={{ '--env-tint': color }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 min-w-0">
          <span
            className="w-6 h-6 rounded-full inline-flex items-center justify-center shrink-0"
            style={{ background: `color-mix(in srgb, ${color} 16%, transparent)`, color, boxShadow: 'var(--glass-icon-rim)' }}
            aria-hidden="true"
          >
            {icon}
          </span>
          <span className="text-[12.5px] font-semibold text-hero-muted truncate">{label}</span>
        </span>
        <span className="num text-[17px] font-bold text-hero-fg shrink-0">{value}</span>
      </div>
      <div className="flex items-center justify-between gap-2.5 mt-2">
        <div className="flex-1 max-w-[116px] h-[5px] rounded-full overflow-hidden" style={{ background: 'var(--hero-track)' }}>
          <div
            className="h-full rounded-full anim-grow shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]"
            style={{ width: `${fillPct}%`, background: color }}
          />
        </div>
        <span className="text-[11px] font-medium text-hero-muted truncate tabular">
          {sub || `${Math.round(pct * 100)}%`}
        </span>
      </div>
    </div>
  );
});

const Bars = memo(function Bars({ series, money }) {
  const { days, max, avg } = series;
  const [selected, setSelected] = useState(null);
  const h = 140;
  const top = Math.max(max, 1);
  const dense = days.length > 14;
  const picked = days.find((d) => d.key === selected) || null;
  const avgPct = Math.min(95, (avg / top) * 100);

  return (
    <div>
      <div className="flex items-center justify-between text-xs text-muted mb-3.5 min-h-6 gap-2">
        {picked ? (
          <>
            <span className="truncate">
              <b className="text-ink font-semibold">{weekdayDayFmt.format(picked.date)}</b>
              {' · '}
              <b className="text-ink tabular font-semibold">{money(picked.total)}</b>
            </span>
            <button type="button" onClick={() => setSelected(null)} className="press h-6 px-2.5 rounded-full glass-btn-soft text-xs font-semibold shrink-0 transition">Reset</button>
          </>
        ) : (
          <>
            <span>Average <b className="text-ink tabular">{money(Math.round(avg))}</b>/day</span>
            <span>Peak <b className="text-ink tabular">{money(Math.round(max))}</b></span>
          </>
        )}
      </div>
      <div className="relative border-b border-[var(--glass-divider)]" style={{ height: h }}>
        <div className="absolute inset-x-0 top-1/2 border-t border-[var(--glass-divider)]/60 pointer-events-none" aria-hidden="true" />
        {avg > 0 && (
          <div className="absolute inset-x-0 pointer-events-none z-[2]" style={{ bottom: `${avgPct}%` }} aria-hidden="true">
            <div className="w-full border-t border-dashed border-line-strong/80" />
            <span
              className={cx(
                'absolute right-0 h-5 px-2 rounded-full glass-tile text-[10px] font-semibold text-muted tabular inline-flex items-center',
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
            const pillarTint = isHigh ? 'var(--danger)' : 'var(--brand)';
            const pillarStyle = hasSpend ? {
              height: `${Math.max(7, (d.total / top) * 100)}%`,
              background: isHigh
                ? 'linear-gradient(180deg, color-mix(in srgb, var(--danger) 88%, #ffffff 12%) 0%, color-mix(in srgb, var(--danger) 44%, transparent) 100%)'
                : isLatest
                  ? 'linear-gradient(180deg, color-mix(in srgb, var(--brand) 92%, #ffffff 10%) 0%, color-mix(in srgb, var(--brand) 48%, transparent) 100%)'
                  : 'linear-gradient(180deg, color-mix(in srgb, var(--brand) 62%, transparent) 0%, color-mix(in srgb, var(--brand) 22%, transparent) 100%)',
              borderTop: `1px solid color-mix(in srgb, ${pillarTint} ${isHigh || isLatest ? '62%' : '42%'}, rgba(255, 255, 255, 0.72))`,
              boxShadow: active
                ? `inset 0 1.5px 0 rgba(255,255,255,0.85), 0 -3px 14px -2px color-mix(in srgb, ${pillarTint} 55%, transparent)`
                : isHigh || isLatest
                  ? `inset 0 1.5px 0 rgba(255,255,255,0.68), 0 -2px 10px -3px color-mix(in srgb, ${pillarTint} 42%, transparent)`
                  : 'inset 0 1.5px 0 rgba(255,255,255,0.52)'
            } : {
              height: '3px',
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
                    dense ? 'rounded-t-[5px] rounded-b-[2px]' : 'rounded-t-[9px] rounded-b-[3px]',
                    dimmed && 'opacity-30',
                    active && 'brightness-110'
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
const HEATMAP_LEGEND = [0, 0.33, 0.66, 1];

const Heatmap = memo(function Heatmap({ heat, money, todayKey, onSelectDay }) {
  const [selected, setSelected] = useState(null);
  const picked = heat.cells.find((c) => c && c.key === selected) || null;
  return (
    <div>
      <div className="grid grid-cols-7 gap-1.5">
        {HEATMAP_LABELS.map((l, i) => <span key={i} className="text-center text-[10.5px] font-semibold tracking-[0.06em] text-subtle pb-1">{l}</span>)}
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
                className={cx('aspect-square rounded-[13px] glass-well flex items-center justify-center text-[11px] tabular', isToday ? 'ring-1.5 ring-brand text-brand font-bold' : 'text-subtle')}
                title={`${cell.key}: ${money(0)}`}
              >
                {cell.day}
              </span>
            );
          }
          const spendStyle = {
            backgroundColor: `color-mix(in srgb, var(--brand) ${Math.round(24 + ratio * 72)}%, transparent)`,
            color: ratio > 0.48 ? '#ffffff' : 'var(--brand-strong)',
            borderColor: `color-mix(in srgb, var(--brand) ${Math.round(26 + ratio * 42)}%, transparent)`,
            textShadow: ratio > 0.48 ? '0 1px 1px rgba(10, 28, 84, 0.28)' : undefined
          };
          return (
            <button
              key={cell.key}
              type="button"
              onClick={() => setSelected((cur) => (cur === cell.key ? null : cell.key))}
              aria-pressed={active}
              aria-label={`${cell.key}: ${money(cell.total)}`}
              title={`${cell.key}: ${money(cell.total)}`}
              className={cx(
                'press aspect-square rounded-[13px] glass-squircle flex items-center justify-center text-[11px] font-semibold tabular hover:brightness-105 transition',
                isToday && 'ring-1.5 ring-brand',
                active && 'ring-2 ring-ink scale-[1.04]'
              )}
              style={spendStyle}
            >
              {cell.day}
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-2 mt-3.5 min-h-7">
        {picked ? (
          <div className="flex items-center gap-2 text-xs text-muted min-w-0">
            <span className="truncate">
              <b className="text-ink font-semibold">{shortMonthDayFmt.format(dateFromDayKey(picked.key))}</b>
              {' · '}
              <b className="text-ink tabular font-semibold">{money(picked.total)}</b>
            </span>
            <button type="button" onClick={() => onSelectDay(picked)} className="press h-7 px-2.5 rounded-full glass-btn-soft text-xs font-semibold shrink-0 transition">
              See entries
            </button>
          </div>
        ) : (
          <span className="text-[11px] text-subtle">Tap a shaded day for details</span>
        )}
        <div className="flex items-center gap-1.5 text-[11px] text-subtle shrink-0">
          Less
          {HEATMAP_LEGEND.map((r) => (
            <span
              key={r}
              className={cx('w-3.5 h-3.5 rounded-[5px]', r === 0 ? 'glass-well' : 'glass-squircle')}
              style={r > 0 ? {
                backgroundColor: `color-mix(in srgb, var(--brand) ${Math.round(24 + r * 72)}%, transparent)`,
                borderColor: `color-mix(in srgb, var(--brand) ${Math.round(26 + r * 42)}%, transparent)`
              } : undefined}
            />
          ))}
          More
        </div>
      </div>
    </div>
  );
});
