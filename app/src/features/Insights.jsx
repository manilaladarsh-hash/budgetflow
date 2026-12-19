import { useMemo, useState } from 'react';
import {
  ChevronLeft, ChevronRight, Sparkles, TrendingUp, TrendingDown,
  CircleCheck, TriangleAlert, Info, ChartPie, ArrowDownLeft, ArrowUpRight
} from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import {
  categorySpending, dailySeries, monthComparison, heatmap, insightsFor, monthlyBudget, monthlyHistory,
  cashFlow, merchantSpending, accountSpending, spendingEntries, merchantMatcher
} from '../lib/analytics.js';
import { formatMonth, sameMonth, shiftMonth, daysInMonth, formatShortDate, localDayKey } from '../lib/dates.js';
import { Card, SectionHeader, Eyebrow, Badge, Segmented, EmptyState, IconButton, Sheet, cx } from '../ui/primitives.jsx';
import { tintFor, CatIcon } from '../ui/icons.jsx';
import { useMoney, StatTile, TxRow } from './shared.jsx';

// Curated Atelier card pigments (zero legacy violet/pink).
const CARD_TINTS = [
  'var(--brand)',
  '#237d9b', // Ocean slate
  '#cb5c32', // Burnt terracotta
  '#c57f17', // Warm ochre
  '#158780', // Deep teal
  '#3d67bd', // Cobalt ink
  '#6b7982'  // Mineral slate
];

export default function Insights() {
  const { state, now } = useStore();
  const nav = useNav();
  const money = useMoney();
  const [month, setMonth] = useState(() => new Date(now.getFullYear(), now.getMonth(), 1, 12));
  const [range, setRange] = useState(7);
  const [view, setView] = useState('budgets');
  const [activeSlice, setActiveSlice] = useState(null);
  const [drill, setDrill] = useState(null);
  const isCurrent = sameMonth(month, now);

  const spending = useMemo(() => categorySpending(state.transactions, state.categories, month), [state.transactions, state.categories, month]);
  const merchants = useMemo(() => merchantSpending(state.transactions, month, 10), [state.transactions, month]);
  const accounts = useMemo(() => accountSpending(state.transactions, month), [state.transactions, month]);
  const flow = useMemo(() => cashFlow(state.transactions, month), [state.transactions, month]);
  const prevFlow = useMemo(() => cashFlow(state.transactions, shiftMonth(month, -1)), [state.transactions, month]);
  const series = useMemo(() => dailySeries(state.transactions, now, range), [state.transactions, now, range]);
  const comparison = useMemo(() => monthComparison(state.transactions, state.categories, month), [state.transactions, state.categories, month]);
  const heat = useMemo(() => heatmap(state.transactions, month), [state.transactions, month]);
  const notes = useMemo(() => insightsFor({ categories: state.categories, transactions: state.transactions, month, now }), [state, month, now]);
  const history = useMemo(() => monthlyHistory(state.transactions, 6), [state.transactions]);
  const budget = monthlyBudget(state.categories, month);
  const daysCounted = isCurrent ? Math.max(1, now.getDate()) : daysInMonth(month);
  const spent = flow.spent;
  const inflow = flow.income + flow.refunds;
  const hasAccounts = accounts.some((a) => a.key !== 'Not set');

  const rows = useMemo(() => (
    view === 'merchants'
      ? merchants.map((m) => {
        const cat = state.categories.find((c) => c.id === m.categoryId);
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
      })
      : view === 'cards'
        ? accounts.map((a, i) => ({
          id: `a:${a.key}`,
          name: a.name,
          amount: a.amount,
          percentage: a.percentage,
          count: a.count,
          tint: CARD_TINTS[i % CARD_TINTS.length],
          icon: 'credit-card',
          match: (t) => (t.account || 'Not set') === a.key
        }))
        : spending.map((c) => ({
          id: c.id,
          name: c.name,
          amount: c.amount,
          percentage: c.percentage,
          count: c.count,
          tint: tintFor(c),
          icon: c.icon,
          match: (t) => (
            t.categoryId === c.id
            || (!state.categories.some((x) => x.id === t.categoryId) && `name:${t.categoryName || 'Other'}` === c.id)
          )
        }))
  ), [view, merchants, accounts, spending, state.categories]);

  const drillEntries = drill ? spendingEntries(state.transactions, month, drill.match) : [];
  const spentChange = prevFlow.spent > 0 ? ((flow.spent - prevFlow.spent) / prevFlow.spent) * 100 : null;
  const prevShort = shiftMonth(month, -1).toLocaleDateString(undefined, { month: 'short' });
  const prevLong = comparison.previousMonth.toLocaleDateString(undefined, { month: 'long' });
  const hasHistory = history.length > 1 || state.cycleHistory.length > 0;
  const hasComparison = comparison.rows.length > 0;
  const viewUnit = view === 'merchants' ? 'merchants' : view === 'cards' ? 'cards' : 'budgets';

  return (
    <div className="space-y-6 lg:space-y-7 pt-1 stagger">
      {/* Period Switcher */}
      <div className="flex items-center justify-between gap-3 bg-surface border border-line shadow-card rounded-[20px] p-1.5 sm:px-2">
        <IconButton label="Previous month" variant="secondary" size={40} onClick={() => setMonth((m) => shiftMonth(m, -1))}>
          <ChevronLeft size={19} />
        </IconButton>
        <div className="text-center min-w-0 px-1">
          <p className="font-serif-display text-[19px] sm:text-[21px] font-semibold text-ink leading-tight truncate">
            {formatMonth(month)}
          </p>
          <p className="font-mono-num text-[11px] text-subtle mt-0.5 truncate">
            {flow.count} {flow.count === 1 ? 'expense' : 'expenses'}
            {isCurrent ? ' · current period' : ''}
          </p>
        </div>
        <IconButton
          label="Next month"
          variant="secondary"
          size={40}
          disabled={isCurrent}
          onClick={() => setMonth((m) => shiftMonth(m, 1))}
          className="disabled:opacity-30"
        >
          <ChevronRight size={19} />
        </IconButton>
      </div>

      {/* Upper 12-Col Executive Band: Cashflow Monolith + KPIs & Daily Spending */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-stretch">
        <section
          className="lg:col-span-6 bg-hero hero-card rounded-[26px] p-5 sm:p-6 shadow-hero flex flex-col justify-between"
          aria-label="Money in and out"
        >
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono-num text-[11px] font-semibold uppercase tracking-[0.09em] text-hero-muted">
                {flow.net >= 0 ? 'Monthly cashflow' : 'Monthly deficit'}
              </span>
              <Badge tone="hero" mono>
                {flow.savingsRate !== null ? `${Math.round(flow.savingsRate)}% saved` : 'No income'}
              </Badge>
            </div>

            <p className="text-[13px] font-medium text-hero-muted mt-3.5">
              {flow.net >= 0 ? 'You kept' : 'You spent more than came in by'}
            </p>
            <p className="font-serif-display text-[40px] sm:text-[46px] leading-[1.02] font-semibold text-hero-fg mt-1 truncate">
              {money(Math.abs(Math.round(flow.net)))}
            </p>
            <p className="text-[13.5px] text-hero-muted mt-1.5">
              {flow.savingsRate !== null
                ? <><b className="font-mono-num font-semibold text-hero-accent">{Math.round(flow.savingsRate)}%</b> of your income saved</>
                : 'No income recorded this month'}
            </p>
          </div>

          <div className="mt-5 pt-5 border-t border-hero-line space-y-4">
            <FlowRow
              icon={<ArrowDownLeft size={14} aria-hidden="true" />}
              label="Money in"
              value={money(Math.round(inflow))}
              pct={inflow / Math.max(inflow, flow.spent, 1)}
              barColor="var(--hero-accent)"
              sub={flow.refunds > 0 ? `incl. ${money(Math.round(flow.refunds))} refunds` : undefined}
            />
            <FlowRow
              icon={<ArrowUpRight size={14} aria-hidden="true" />}
              label="Money out"
              value={money(Math.round(flow.spent))}
              pct={flow.spent / Math.max(inflow, flow.spent, 1)}
              barColor={inflow > 0 && flow.spent > inflow ? '#f56c7c' : 'var(--hero-fg)'}
              delta={spentChange !== null ? `${spentChange > 0 ? '+' : ''}${Math.round(spentChange)}% vs ${prevShort}` : undefined}
              deltaTone={spentChange !== null ? (spentChange > 0 ? 'up' : 'down') : undefined}
            />
          </div>
        </section>

        <div className="lg:col-span-6 flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <StatTile
              label="Spent vs budget"
              value={money(Math.round(spent))}
              sub={budget ? `of ~${money(Math.round(budget))}` : 'No budget set'}
              tone={budget && spent > budget ? 'bad' : undefined}
              className="bg-surface! shadow-card"
            />
            <StatTile
              label="Daily average"
              value={money(Math.round(spent / daysCounted))}
              sub={budget ? `target ${money(Math.round(budget / daysInMonth(month)))}/day` : `${daysCounted}d elapsed`}
              tone={budget && spent / daysCounted > budget / daysInMonth(month) ? 'warn' : 'good'}
              className="bg-surface! shadow-card"
            />
          </div>

          <Card className="p-5 flex-1 flex flex-col justify-between">
            <div className="flex items-start justify-between gap-3 mb-3">
              <div className="min-w-0">
                <Eyebrow className="mb-0.5">Cadence</Eyebrow>
                <h2 className="font-display text-[17px] font-bold tracking-[-0.015em] text-ink leading-snug">Daily spending</h2>
              </div>
              <Segmented
                size="sm"
                ariaLabel="Range"
                value={range}
                onChange={setRange}
                className="w-36 sm:w-40 shrink-0"
                options={[{ value: 7, label: '7d' }, { value: 14, label: '14d' }, { value: 30, label: '30d' }]}
              />
            </div>
            <Bars series={series} money={money} />
          </Card>
        </div>
      </div>

      {/* Where It Went — Donut Allocation Ring + Segmented Bar + Ranked Breakdown */}
      <section>
        <SectionHeader eyebrow="Allocation" title="Where it went" />
        <Card className="p-4 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <Segmented
              ariaLabel="Group spending by"
              size="sm"
              value={view}
              onChange={(next) => { setView(next); setActiveSlice(null); }}
              className="w-full sm:w-72"
              options={[
                { value: 'budgets', label: 'Budgets' },
                { value: 'merchants', label: 'Merchants' },
                { value: 'cards', label: 'Cards' }
              ]}
            />
            {rows.length > 0 && (
              <p className="hidden sm:block font-mono-num text-[11px] text-subtle">
                Select a row to inspect entries
              </p>
            )}
          </div>

          {rows.length === 0 ? (
            <EmptyState
              icon={<ChartPie size={22} />}
              title="No spending this month"
              body="Log expenses or import a statement to see where your money goes."
            />
          ) : (
            <>
              {view === 'cards' && !hasAccounts && (
                <p className="text-[13px] text-muted bg-surface-2/80 border border-line rounded-[14px] px-3.5 py-2.5 mt-4">
                  Entries you add by hand have no card. Imported statements and Apple Pay entries are grouped by card here.
                </p>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start mt-5">
                {/* SVG Donut Allocation Ring */}
                <div className="lg:col-span-4 flex flex-col items-center justify-center lg:py-2">
                  <DonutRing
                    rows={rows}
                    total={spent}
                    money={money}
                    unit={viewUnit}
                    activeId={activeSlice}
                    onHover={setActiveSlice}
                  />
                  {/* Compact top-3 swatch chips on desktop */}
                  <div className="hidden lg:flex flex-wrap justify-center gap-1.5 mt-4 max-w-[260px]">
                    {rows.slice(0, 4).map((r) => (
                      <span
                        key={r.id}
                        className={cx(
                          'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] transition',
                          activeSlice === r.id ? 'bg-surface-2 border-line-strong text-ink' : 'bg-surface border-line text-muted'
                        )}
                      >
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: r.tint }} aria-hidden="true" />
                        <span className="truncate max-w-[92px]">{r.name}</span>
                        <span className="font-mono-num text-subtle">{Math.round(r.percentage)}%</span>
                      </span>
                    ))}
                  </div>
                </div>

                {/* Multi-Segment Bar + Ranked Breakdown Rows */}
                <div className="lg:col-span-8 min-w-0">
                  <div className="flex h-2.5 rounded-full overflow-hidden gap-[2px] bg-surface-2 mb-3" aria-hidden="true">
                    {rows.slice(0, 8).map((r) => (
                      <div
                        key={r.id}
                        className="anim-grow transition-opacity duration-200"
                        style={{
                          width: `${r.percentage}%`,
                          background: r.tint,
                          minWidth: 3,
                          opacity: activeSlice && activeSlice !== r.id ? 0.35 : 1
                        }}
                      />
                    ))}
                  </div>

                  <ul className="divide-y divide-[var(--border)] -mx-2">
                    {rows.slice(0, 10).map((r) => {
                      const highlighted = activeSlice === r.id;
                      return (
                        <li key={r.id}>
                          <button
                            type="button"
                            onClick={() => setDrill(r)}
                            onMouseEnter={() => setActiveSlice(r.id)}
                            onMouseLeave={() => setActiveSlice(null)}
                            onFocus={() => setActiveSlice(r.id)}
                            onBlur={() => setActiveSlice(null)}
                            className={cx(
                              'press w-full flex items-center gap-3 px-2.5 py-2.5 rounded-[16px] text-left transition',
                              highlighted ? 'bg-surface-2/90' : 'hover:bg-surface-2/70'
                            )}
                            aria-label={`${r.name}: ${money(Math.round(r.amount))}, ${Math.round(r.percentage)}%. Show entries`}
                          >
                            <span
                              className="w-10 h-10 rounded-[13px] flex items-center justify-center shrink-0"
                              style={{
                                background: `color-mix(in srgb, ${r.tint} 13%, var(--surface))`,
                                border: `1px solid color-mix(in srgb, ${r.tint} 22%, transparent)`,
                                color: r.tint
                              }}
                              aria-hidden="true"
                            >
                              <CatIcon name={r.icon} size={18} strokeWidth={2.05} />
                            </span>
                            <span className="flex-1 min-w-0">
                              <span className="flex items-baseline justify-between gap-2">
                                <span className="text-[15px] font-semibold tracking-[-0.01em] text-ink truncate">{r.name}</span>
                                <span className="num text-[15px] font-bold text-ink shrink-0">{money(Math.round(r.amount))}</span>
                              </span>
                              <span className="flex items-center gap-2.5 mt-1.5">
                                <span className="flex-1 h-1.5 rounded-full bg-surface-3 overflow-hidden">
                                  <span
                                    className="block h-full rounded-full anim-grow"
                                    style={{ width: `${Math.max(2, r.percentage)}%`, background: r.tint }}
                                  />
                                </span>
                                <span className="font-mono-num text-[11.5px] text-muted w-16 text-right shrink-0">
                                  {Math.round(r.percentage)}% · {r.count}
                                </span>
                              </span>
                            </span>
                            <ChevronRight size={15} className="text-subtle shrink-0 hidden sm:block" aria-hidden="true" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
            </>
          )}
        </Card>
      </section>

      {/* Lower Band 1: Month Comparison + Spending Calendar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
        {hasComparison && (
          <section className="lg:col-span-7">
            <SectionHeader
              eyebrow="Period delta"
              title={`Compared with ${prevLong}`}
              action={comparison.totalChange !== null && (
                <Badge tone={comparison.totalChange > 0 ? 'bad' : 'good'} mono>
                  {comparison.totalChange > 0 ? <TrendingUp size={12} aria-hidden="true" /> : <TrendingDown size={12} aria-hidden="true" />}
                  {comparison.totalChange > 0 ? '+' : ''}{Math.round(comparison.totalChange)}%
                </Badge>
              )}
            />
            <Card className="p-5 space-y-4">
              {comparison.rows.slice(0, 8).map((r) => {
                const max = Math.max(r.current, r.previous, 1);
                const tint = tintFor(r);
                return (
                  <div key={r.id}>
                    <div className="flex items-center justify-between gap-2 text-[14.5px]">
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-7 h-7 rounded-[9px] inline-flex items-center justify-center shrink-0"
                          style={{ background: `color-mix(in srgb, ${tint} 14%, var(--surface))`, color: tint }}
                          aria-hidden="true"
                        >
                          <CatIcon name={r.icon} size={14} strokeWidth={2.1} />
                        </span>
                        <span className="truncate font-medium text-ink">{r.name}</span>
                      </span>
                      <span className="flex items-center gap-2 shrink-0">
                        <span className="num font-bold text-ink">{money(Math.round(r.current))}</span>
                        {r.change !== null && (
                          <span
                            className={cx(
                              'font-mono-num text-[11px] font-semibold inline-flex items-center gap-0.5 h-6 px-2 rounded-full',
                              r.change > 0 ? 'text-danger bg-danger-soft' : 'text-accent-strong bg-accent-soft'
                            )}
                          >
                            {r.change > 0 ? <TrendingUp size={11} aria-hidden="true" /> : <TrendingDown size={11} aria-hidden="true" />}
                            {Math.abs(Math.round(r.change))}%
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="mt-2 space-y-1.5">
                      <div
                        className="h-2 rounded-full anim-grow"
                        style={{ width: `${(r.current / max) * 100}%`, minWidth: r.current ? 4 : 0, background: tint }}
                      />
                      <div
                        className="h-1.5 rounded-full bg-surface-3"
                        style={{ width: `${(r.previous / max) * 100}%`, minWidth: r.previous ? 4 : 0 }}
                      />
                    </div>
                  </div>
                );
              })}
              <div className="flex items-center gap-4 pt-2 border-t border-line font-mono-num text-[11px] text-subtle">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-1.5 rounded-full bg-brand" aria-hidden="true" /> This month
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-1.5 rounded-full bg-surface-3 border border-line" aria-hidden="true" /> {prevShort}
                </span>
              </div>
            </Card>
          </section>
        )}

        <section className={hasComparison ? 'lg:col-span-5' : 'lg:col-span-12'}>
          <SectionHeader eyebrow="Intensity" title="Calendar" />
          <Card className="p-5">
            <Heatmap heat={heat} money={money} todayKey={isCurrent ? localDayKey(now) : null} month={month} />
          </Card>
        </section>
      </div>

      {/* Lower Band 2: Highlights + History */}
      {(notes.length > 0 || hasHistory) && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
          {notes.length > 0 && (
            <section className={hasHistory ? 'lg:col-span-6' : 'lg:col-span-12'}>
              <SectionHeader eyebrow="Signals" title="Highlights" />
              <div className="space-y-2.5">
                {notes.map((n, i) => {
                  const Icon = n.tone === 'good' ? CircleCheck : n.tone === 'bad' ? TriangleAlert : n.tone === 'warn' ? TrendingUp : Info;
                  const color = { good: 'var(--accent)', bad: 'var(--danger)', warn: 'var(--warn)', info: 'var(--brand)' }[n.tone];
                  return (
                    <div
                      key={i}
                      className="flex items-start gap-3.5 bg-surface border border-line shadow-card rounded-[20px] px-4 py-3.5"
                    >
                      <span
                        className="w-9 h-9 rounded-[12px] inline-flex items-center justify-center shrink-0 mt-0.5"
                        style={{
                          background: `color-mix(in srgb, ${color} 13%, var(--surface))`,
                          border: `1px solid color-mix(in srgb, ${color} 22%, transparent)`,
                          color
                        }}
                        aria-hidden="true"
                      >
                        <Icon size={17} strokeWidth={2.1} />
                      </span>
                      <p className="text-[14.5px] text-ink leading-snug pt-1">
                        {n.text}
                        {n.amount !== undefined && (
                          <> <b className="font-mono-num font-bold text-ink">{money(Math.round(n.amount))}</b>.</>
                        )}
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {hasHistory && (
            <section className={notes.length > 0 ? 'lg:col-span-6' : 'lg:col-span-12'}>
              <SectionHeader eyebrow="Archive" title="History" />
              <Card className="divide-y divide-[var(--border)] overflow-hidden">
                {history.map((h) => {
                  const max = Math.max(...history.map((x) => x.total), 1);
                  const activeMonth = sameMonth(h.month, month);
                  return (
                    <div key={h.key} className="px-4 sm:px-5 py-3.5">
                      <div className="flex items-baseline justify-between gap-2 text-[14.5px]">
                        <span className={cx('font-medium truncate', activeMonth ? 'text-brand-strong font-semibold' : 'text-ink')}>
                          {formatMonth(h.month)}
                        </span>
                        <span className="num font-bold text-ink shrink-0">{money(Math.round(h.total))}</span>
                      </div>
                      <div className="h-1.5 mt-2 rounded-full bg-surface-3 overflow-hidden">
                        <div
                          className="h-full rounded-full anim-grow"
                          style={{
                            width: `${Math.max(3, (h.total / max) * 100)}%`,
                            background: activeMonth ? 'var(--brand)' : 'color-mix(in srgb, var(--brand) 48%, var(--surface-3))'
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
                {state.cycleHistory.slice(-6).reverse().map((c) => (
                  <div key={`${c.cycle}-${c.endDate}`} className="px-4 sm:px-5 py-3 flex items-center justify-between gap-2 text-[14px]">
                    <span className="text-muted truncate">
                      <span className="font-mono-num text-[11px] font-semibold uppercase tracking-[0.05em] text-subtle mr-2">
                        C{c.cycle}
                      </span>
                      {formatShortDate(c.startDate)}–{formatShortDate(new Date(new Date(c.endDate) - 1))}
                    </span>
                    <span className="num font-bold text-ink shrink-0">{money(Math.round(c.totalSpent || 0))}</span>
                  </div>
                ))}
              </Card>
            </section>
          )}
        </div>
      )}

      {/* AI Assistant Banner */}
      <section>
        <button
          type="button"
          onClick={() => nav.go(state.prefs.geminiKey ? 'assistant' : 'settings')}
          className="press w-full text-left bg-surface border border-line hover:border-line-strong shadow-card rounded-[22px] p-4 sm:p-5 flex items-center gap-4 transition"
        >
          <span className="w-11 h-11 rounded-[14px] bg-brand-grad text-brand-fg shadow-brand flex items-center justify-center shrink-0" aria-hidden="true">
            <Sparkles size={20} strokeWidth={2.1} />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block font-display text-[15.5px] font-bold tracking-[-0.015em] text-ink">
              Ask about your spending
            </span>
            <span className="block text-[13.5px] text-muted mt-0.5 truncate">
              {state.prefs.geminiKey ? 'Chat, monthly report card and budget tune-up.' : 'Optional: add a Gemini key in Settings.'}
            </span>
          </span>
          <span className="text-[13.5px] font-semibold text-brand-strong inline-flex items-center gap-0.5 shrink-0">
            {state.prefs.geminiKey ? 'Open' : 'Set up'}
            <ChevronRight size={16} aria-hidden="true" />
          </span>
        </button>
      </section>

      {/* Drill-down Sheet */}
      <Sheet open={!!drill} onClose={() => setDrill(null)} title={drill?.name}>
        {drill && (
          <>
            <div className="flex items-center gap-3.5 p-3.5 rounded-[18px] bg-surface-2/85 border border-line mb-4">
              <span
                className="w-12 h-12 rounded-[15px] flex items-center justify-center shrink-0"
                style={{
                  background: `color-mix(in srgb, ${drill.tint} 15%, var(--surface))`,
                  border: `1px solid color-mix(in srgb, ${drill.tint} 24%, transparent)`,
                  color: drill.tint
                }}
                aria-hidden="true"
              >
                <CatIcon name={drill.icon} size={22} />
              </span>
              <div className="min-w-0">
                <p className="font-serif-display text-[28px] leading-tight font-semibold text-ink truncate">
                  {money(drill.amount)}
                </p>
                <p className="font-mono-num text-[12px] text-muted mt-0.5 truncate">
                  {drillEntries.length} {drillEntries.length === 1 ? 'entry' : 'entries'} · {Math.round(drill.percentage)}% of {formatMonth(month)}
                </p>
              </div>
            </div>
            <div className="-mx-5 divide-y divide-[var(--border)]">
              {drillEntries.map((t) => (
                <TxRow
                  key={t.id}
                  tx={t}
                  showDate
                  onClick={() => { setDrill(null); setTimeout(() => nav.openTransaction(t), 50); }}
                />
              ))}
            </div>
          </>
        )}
      </Sheet>
    </div>
  );
}

function FlowRow({ icon, label, value, pct, barColor, sub, delta, deltaTone }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-medium text-hero-muted inline-flex items-center gap-1.5">
          {icon}
          {label}
        </span>
        <span className="flex items-baseline gap-2 min-w-0">
          <span className="num text-[18px] font-bold text-hero-fg">{value}</span>
        </span>
      </div>
      <div className="h-2 rounded-full mt-2 overflow-hidden" style={{ background: 'var(--hero-line)' }}>
        <div
          className="h-full rounded-full anim-grow"
          style={{
            width: `${Math.max(pct > 0 ? 3 : 0, Math.min(100, pct * 100))}%`,
            background: barColor
          }}
        />
      </div>
      {(sub || delta) && (
        <div className="flex items-center justify-between gap-2 mt-1.5">
          {sub ? <p className="font-mono-num text-[11px] text-hero-muted">{sub}</p> : <span />}
          {delta && (
            <p className={cx('font-mono-num text-[11px]', deltaTone === 'down' ? 'text-hero-accent' : 'text-hero-muted')}>
              {delta}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function DonutRing({ rows, total, money, unit, activeId, onHover }) {
  const size = 188;
  const center = size / 2;
  const stroke = 18;
  const r = 72;
  const circ = 2 * Math.PI * r;

  const segments = useMemo(() => {
    const visible = rows.filter((x) => x.percentage > 0);
    const top = visible.slice(0, 7);
    const rest = visible.slice(7);
    const restPct = rest.reduce((s, x) => s + x.percentage, 0);
    const restAmt = rest.reduce((s, x) => s + x.amount, 0);
    const list = restPct > 0.5
      ? [...top, { id: '__other', name: 'Other', amount: restAmt, percentage: restPct, tint: 'var(--subtle)' }]
      : top;
    const sumPct = list.reduce((s, x) => s + x.percentage, 0) || 1;
    const gap = list.length > 1 ? 3.2 : 0;
    let offset = 0;
    return list.map((seg) => {
      const segLen = (seg.percentage / sumPct) * circ;
      const drawLen = list.length > 1
        ? (segLen > gap + 1 ? segLen - gap : Math.max(1, segLen * 0.72))
        : circ;
      const start = offset;
      offset += segLen;
      return { ...seg, drawLen, start };
    });
  }, [rows, circ]);

  const active = activeId ? rows.find((x) => x.id === activeId) : null;

  return (
    <div className="relative flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        {/* Outer precision hairline */}
        <circle cx={center} cy={center} r={r + stroke / 2 + 5} fill="none" stroke="var(--border)" strokeWidth="1" />
        {/* Recessed track */}
        <circle cx={center} cy={center} r={r} fill="none" stroke="var(--surface-2)" strokeWidth={stroke} />
        {segments.map((seg) => {
          const isFocused = activeId === seg.id;
          const isDimmed = activeId && activeId !== seg.id;
          return (
            <circle
              key={seg.id}
              cx={center}
              cy={center}
              r={r}
              fill="none"
              stroke={seg.tint}
              strokeWidth={isFocused ? stroke + 2.5 : stroke}
              strokeLinecap="butt"
              strokeDasharray={`${seg.drawLen} ${Math.max(0, circ - seg.drawLen)}`}
              strokeDashoffset={-seg.start}
              transform={`rotate(-90 ${center} ${center})`}
              className="transition-all duration-200 cursor-pointer"
              style={{ opacity: isDimmed ? 0.3 : 1 }}
              onMouseEnter={() => seg.id !== '__other' && onHover(seg.id)}
              onMouseLeave={() => onHover(null)}
            />
          );
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-6 pointer-events-none">
        <span className="font-mono-num text-[10px] font-semibold uppercase tracking-[0.08em] text-subtle truncate max-w-full">
          {active ? active.name : 'Total spent'}
        </span>
        <span className="font-serif-display text-[25px] leading-tight font-semibold text-ink mt-0.5 truncate max-w-full">
          {money(Math.round(active ? active.amount : total))}
        </span>
        <span className="font-mono-num text-[11px] text-muted mt-0.5 truncate max-w-full">
          {active ? `${Math.round(active.percentage)}% share` : `${rows.length} ${unit}`}
        </span>
      </div>
    </div>
  );
}

function Bars({ series, money }) {
  const { days, max, avg } = series;
  const [hoveredKey, setHoveredKey] = useState(null);
  const [pinnedKey, setPinnedKey] = useState(null);
  const h = 148;
  const top = Math.max(max, 1);
  const dense = days.length > 14;
  const activeKey = hoveredKey || pinnedKey;
  const activeDay = activeKey ? days.find((d) => d.key === activeKey) : null;
  const avgPct = avg > 0 ? Math.min(96, Math.max(6, (avg / top) * 100)) : 0;

  return (
    <div>
      {/* Inline interactive readout — never overflows horizontally */}
      <div className="min-h-[26px] flex items-center justify-between gap-2 text-xs mb-3">
        {activeDay ? (
          <>
            <span className="inline-flex items-center gap-1.5 min-w-0 text-ink">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{
                  background: activeDay.total > avg && avg > 0
                    ? 'var(--danger)'
                    : activeDay.key === days[days.length - 1]?.key
                      ? 'var(--brand)'
                      : 'color-mix(in srgb, var(--brand) 55%, var(--surface-3))'
                }}
                aria-hidden="true"
              />
              <span className="font-medium truncate">
                {activeDay.date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
              </span>
            </span>
            <span className="font-mono-num font-bold text-ink shrink-0">
              {money(activeDay.total)}
              {avg > 0 && activeDay.total > 0 && (
                <span className={cx('ml-1.5 font-medium', activeDay.total > avg ? 'text-danger' : 'text-accent-strong')}>
                  {activeDay.total > avg ? `+${Math.round(((activeDay.total - avg) / avg) * 100)}%` : `${Math.round(((activeDay.total - avg) / avg) * 100)}%`}
                </span>
              )}
            </span>
          </>
        ) : (
          <>
            <span className="text-muted">
              Avg <b className="font-mono-num font-semibold text-ink">{money(Math.round(avg))}</b>/day
            </span>
            <span className="text-muted">
              Peak <b className="font-mono-num font-semibold text-ink">{money(Math.round(max))}</b>
            </span>
          </>
        )}
      </div>

      {/* Plotting frame */}
      <div className="relative border-b border-line-strong/70" style={{ height: h }}>
        {/* Subtle top reference hairline */}
        <div className="absolute inset-x-0 top-0 border-t border-line/70 pointer-events-none" aria-hidden="true" />

        {/* Dashed average line with inline avg mono badge */}
        {avg > 0 && (
          <div
            className="absolute inset-x-0 border-t border-dashed border-line-strong flex justify-end pointer-events-none z-10"
            style={{ bottom: `${avgPct}%` }}
            aria-hidden="true"
          >
            <span className="font-mono-num text-[9.5px] font-semibold uppercase tracking-[0.06em] px-1.5 py-0.5 -mt-2.5 rounded bg-surface border border-line text-muted leading-none">
              avg
            </span>
          </div>
        )}

        {/* Bars */}
        <div className={cx('absolute inset-0 flex items-end pt-3', dense ? 'gap-[3px]' : 'gap-2')}>
          {days.map((d, i) => {
            const isToday = i === days.length - 1;
            const isSpike = d.total > avg && avg > 0;
            const isSelected = activeDay?.key === d.key;
            const barBg = d.total <= 0
              ? 'var(--surface-3)'
              : isSpike
                ? 'var(--danger)'
                : isToday
                  ? 'var(--brand)'
                  : 'color-mix(in srgb, var(--brand) 38%, var(--surface-3))';
            const dayLabel = d.date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
            return (
              <button
                key={d.key}
                type="button"
                onMouseEnter={() => setHoveredKey(d.key)}
                onMouseLeave={() => setHoveredKey(null)}
                onFocus={() => setHoveredKey(d.key)}
                onBlur={() => setHoveredKey(null)}
                onClick={() => setPinnedKey((prev) => (prev === d.key ? null : d.key))}
                aria-label={`${dayLabel}: ${money(d.total)}`}
                title={`${dayLabel}: ${money(d.total)}`}
                className="flex-1 min-w-0 h-full flex items-end group focus:outline-none"
              >
                <span
                  className={cx(
                    'block w-full transition-all duration-300',
                    dense ? 'rounded-t-[4px]' : 'rounded-t-[7px]',
                    isSelected && 'brightness-110 ring-1 ring-ink/35'
                  )}
                  style={{
                    height: d.total > 0 ? `${Math.max(6, (d.total / top) * 100)}%` : '3px',
                    background: barBg,
                    opacity: activeDay && !isSelected ? 0.55 : 1
                  }}
                />
              </button>
            );
          })}
        </div>
      </div>

      {/* X-axis ticks */}
      <div className={cx('flex mt-2', dense ? 'gap-[3px]' : 'gap-2')}>
        {days.map((d, i) => {
          const isToday = i === days.length - 1;
          const label = dense
            ? (i % 5 === 0 || isToday ? d.date.getDate() : '')
            : d.date.toLocaleDateString(undefined, { weekday: 'narrow' });
          return (
            <span
              key={d.key}
              className={cx(
                'flex-1 min-w-0 text-center font-mono-num text-[10.5px] whitespace-nowrap',
                isToday ? 'text-brand font-semibold' : 'text-subtle'
              )}
            >
              {label}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function Heatmap({ heat, money, todayKey, month }) {
  const [selected, setSelected] = useState(null);
  const labels = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const activeCell = selected && heat.cells.find((c) => c?.key === selected);
  const monthShort = month.toLocaleDateString(undefined, { month: 'short' });

  return (
    <div>
      <div className="grid grid-cols-7 gap-1.5">
        {labels.map((l, i) => (
          <span key={i} className="text-center font-mono-num text-[10.5px] font-semibold text-subtle pb-1">
            {l}
          </span>
        ))}
        {heat.cells.map((cell, i) => {
          if (!cell) return <span key={`e${i}`} />;
          const ratio = heat.max > 0 ? cell.total / heat.max : 0;
          const isToday = todayKey && cell.key === todayKey;
          const isSelected = selected === cell.key;
          const bg = cell.total > 0
            ? `color-mix(in srgb, var(--brand) ${Math.round(20 + ratio * 76)}%, var(--surface-2))`
            : 'var(--surface-2)';
          const fg = ratio > 0.48 ? 'var(--brand-fg)' : cell.total > 0 ? 'var(--text)' : 'var(--subtle)';
          return (
            <button
              key={cell.key}
              type="button"
              onClick={() => setSelected((prev) => (prev === cell.key ? null : cell.key))}
              className={cx(
                'aspect-square rounded-[10px] flex items-center justify-center font-mono-num text-[11px] transition',
                isToday && 'ring-2 ring-brand ring-offset-2 ring-offset-surface font-bold',
                isSelected && !isToday && 'ring-2 ring-ink/50 ring-offset-1 ring-offset-surface font-bold'
              )}
              title={`${monthShort} ${cell.day}: ${money(cell.total)}`}
              aria-label={`${monthShort} ${cell.day}: ${money(cell.total)}`}
              style={{ background: bg, color: fg }}
            >
              {cell.day}
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-2 mt-3.5 pt-3 border-t border-line text-[11px]">
        <span className="font-mono-num text-muted truncate">
          {activeCell
            ? <>{monthShort} {activeCell.day} · <b className="text-ink">{money(activeCell.total)}</b></>
            : heat.max > 0 ? <>Peak day <b className="text-ink">{money(Math.round(heat.max))}</b></> : 'No spending yet'}
        </span>
        <div className="flex items-center gap-1 text-subtle shrink-0">
          <span>Less</span>
          {[0, 0.25, 0.55, 0.8, 1].map((r) => (
            <span
              key={r}
              className="w-3 h-3 rounded-[4px]"
              style={{
                background: r === 0
                  ? 'var(--surface-2)'
                  : `color-mix(in srgb, var(--brand) ${Math.round(20 + r * 76)}%, var(--surface-2))`
              }}
              aria-hidden="true"
            />
          ))}
          <span>More</span>
        </div>
      </div>
    </div>
  );
}
