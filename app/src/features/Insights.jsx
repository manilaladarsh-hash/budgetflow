import { memo, useCallback, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Sparkles, TrendingUp, TrendingDown, CircleCheck, TriangleAlert, Info, ChartPie, ArrowDownLeft, ArrowUpRight, Calendar } from 'lucide-react';
import { useStoreDay, useStoreState } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import {
  spendingEntries, merchantMatcher, accountMatcher, categoryMatcher, dayMatcher
} from '../lib/analytics.js';
import { wasmInsightsBundle } from '../lib/wasm.js';
import { formatMonth, sameMonth, shiftMonth, daysInMonth, formatShortDate, dateFromDayKey } from '../lib/dates.js';
import { Card, SectionHeader, Segmented, EmptyState, IconButton, Sheet, Ring, cx } from '../ui/primitives.jsx';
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
  const budgetPct = budget > 0 ? Math.round((spent / budget) * 100) : 0;
  const budgetRingColor = budget > 0 && spent > budget ? 'var(--danger)' : budget > 0 && spent / budget > 0.85 ? 'var(--warn)' : 'var(--accent)';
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

  return (
    <div className="space-y-6 pt-1 stagger">
      <div className="flex items-center justify-between gap-2 max-w-md mx-auto glass-pill rounded-full p-1">
        <IconButton label="Previous month" variant="secondary" size={38} onClick={() => setMonth((m) => shiftMonth(m, -1))}><ChevronLeft size={19} /></IconButton>
        <div className="flex items-center gap-2 min-w-0">
          <p className="font-display text-[15px] font-bold truncate">{monthLabel}</p>
          {!isCurrent && (
            <button
              type="button"
              onClick={() => setMonth(new Date(todayDate.getFullYear(), todayDate.getMonth(), 1, 12))}
              className="press h-7 px-3 rounded-full glass-btn-soft text-xs font-semibold shrink-0 transition"
            >
              This month
            </button>
          )}
        </div>
        <IconButton label="Next month" variant="secondary" size={38} disabled={isCurrent} onClick={() => setMonth((m) => shiftMonth(m, 1))} className="disabled:opacity-30"><ChevronRight size={19} /></IconButton>
      </div>

      {/* Unified Cashflow & Budget Pace Hero */}
      <section className="bg-hero hero-shine rounded-[26px] p-5 sm:p-6" aria-label="Money in and out">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[12.5px] font-medium text-hero-muted">{flow.net >= 0 ? 'You kept' : 'You spent more than came in by'}</p>
            <p className="num text-[38px] leading-[1.03] font-extrabold mt-1 truncate">{money(Math.abs(Math.round(flow.net)))}</p>
            <p className="text-[13px] text-hero-muted mt-1">
              {flow.savingsRate !== null
                ? <><b className="text-hero-fg font-semibold">{Math.round(flow.savingsRate)}%</b> of your income saved</>
                : flow.refunds > 0
                  ? 'From refunds & credits (no income logged)'
                  : 'No income recorded this month'}
            </p>
          </div>
          {budget > 0 && (
            <div className="shrink-0 rounded-full p-1 glass-ring-well">
              <Ring value={spent} max={budget} size={78} stroke={6.5} color={budgetRingColor} track="var(--hero-track)" label={`${budgetPct}% of monthly budget spent`}>
                <span className="text-center leading-none">
                  <span className="num block text-[16px] font-bold text-hero-fg">{budgetPct}%</span>
                  <span className="block text-[8.5px] font-semibold uppercase tracking-[0.06em] text-hero-muted mt-0.5">budget</span>
                </span>
              </Ring>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4 pt-4 border-t border-[var(--hero-line)]">
          <FlowRow icon={<ArrowDownLeft size={14} />} label="Money in" value={money(Math.round(flow.income + flow.refunds))} pct={(flow.income + flow.refunds) / Math.max(flow.income + flow.refunds, flow.spent, 1)} color="var(--accent)" sub={flow.refunds > 0 ? `incl. ${money(Math.round(flow.refunds))} refunds` : undefined} />
          <FlowRow icon={<ArrowUpRight size={14} />} label="Money out" value={money(Math.round(flow.spent))} pct={flow.spent / Math.max(flow.income + flow.refunds, flow.spent, 1)} color="var(--danger)" sub={spentChange !== null ? `${spentChange > 0 ? '+' : ''}${Math.round(spentChange)}% vs ${monthShortFmt.format(prevMonth)}` : undefined} />
        </div>

        <div className="grid grid-cols-2 gap-4 mt-4 pt-3.5 border-t border-[var(--hero-line)] text-xs">
          <div>
            <span className="text-hero-muted">Spent vs budget</span>
            <p className="mt-0.5 tabular">
              <b className={cx('num text-[15px] font-bold', budget && spent > budget ? 'text-danger' : 'text-hero-fg')}>{money(Math.round(spent))}</b>
              {budget > 0 && <span className="text-hero-muted"> of ~{money(Math.round(budget))}</span>}
            </p>
          </div>
          <div>
            <span className="text-hero-muted">Daily average</span>
            <p className="mt-0.5 tabular">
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
          <Card className="p-4 sm:p-5">
            <Segmented
              ariaLabel="Group spending by"
              size="sm"
              value={view}
              onChange={setView}
              options={[{ value: 'budgets', label: 'Budgets' }, { value: 'merchants', label: 'Merchants' }, { value: 'cards', label: 'Cards' }]}
            />
            {rows.length === 0 ? (
              <EmptyState icon={<ChartPie size={24} />} title="No spending this month" body="Log expenses or import a statement to see where your money goes." />
            ) : (
              <>
                {view === 'cards' && !hasAccounts && (
                  <p className="text-[13px] text-muted mt-3">Entries you add by hand have no card. Imported statements and Apple Pay entries are grouped by card here.</p>
                )}
                <div className="flex h-2.5 rounded-full overflow-hidden gap-[2px] mt-4" aria-hidden="true">
                  {rows.slice(0, 8).map((r) => <div key={r.id} className="anim-grow rounded-full" style={{ width: `${r.percentage}%`, background: r.tint, minWidth: 3 }} />)}
                </div>
                <ul className="mt-3 -mx-2">
                  {rows.slice(0, 10).map((r) => (
                    <li key={r.id}>
                      <button type="button" onClick={() => setDrill(r)} className="press w-full flex items-center gap-3 px-2 py-2.5 rounded-2xl hover:bg-[var(--glass-hover)] transition text-left" aria-label={`${r.name}: ${money(Math.round(r.amount))}, ${Math.round(r.percentage)}%. Show entries`}>
                        <span className="w-9 h-9 rounded-full flex items-center justify-center shrink-0" style={{ background: `color-mix(in srgb, ${r.tint} 15%, transparent)`, color: r.tint, boxShadow: 'var(--glass-icon-rim)' }}><CatIcon name={r.icon} size={17} /></span>
                        <span className="flex-1 min-w-0">
                          <span className="flex items-baseline justify-between gap-2">
                            <span className="text-[14.5px] font-semibold truncate">{r.name}</span>
                            <span className="num text-[14.5px] font-bold shrink-0">{money(Math.round(r.amount))}</span>
                          </span>
                          <span className="flex items-center gap-2 mt-1">
                            <span className="flex-1 h-1.5 rounded-full bg-[var(--glass-track)] overflow-hidden"><span className="block h-full rounded-full anim-grow" style={{ width: `${Math.max(2, r.percentage)}%`, background: r.tint }} /></span>
                            <span className="text-[11.5px] text-muted tabular w-16 text-right">{Math.round(r.percentage)}% · {r.count}</span>
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </section>

        <div className="space-y-5 lg:col-span-5">
          <section className="contain-card">
            <SectionHeader title="Daily spending" action={<Segmented size="sm" ariaLabel="Range" value={range} onChange={setRange} className="w-40" options={[{ value: 7, label: '7d' }, { value: 14, label: '14d' }, { value: 30, label: '30d' }]} />} />
            <Card className="p-4 sm:p-5">
              <Bars key={range} series={series} money={money} />
            </Card>
          </section>

          {notes.length > 0 && (
            <section className="contain-card">
              <SectionHeader title="Highlights" />
              <Card className="divide-y divide-[var(--glass-divider)] overflow-hidden">
                {notes.map((n, i) => {
                  const Icon = n.tone === 'good' ? CircleCheck : n.tone === 'bad' ? TriangleAlert : n.tone === 'warn' ? TrendingUp : Info;
                  const color = { good: 'var(--accent)', bad: 'var(--danger)', warn: 'var(--warn)', info: 'var(--brand)' }[n.tone];
                  return (
                    <div key={i} className="flex items-start gap-3 px-4 py-3">
                      <span className="w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0 mt-0.5" style={{ background: `color-mix(in srgb, ${color} 15%, transparent)`, color, boxShadow: 'var(--glass-icon-rim)' }}><Icon size={16} /></span>
                      <p className="text-[13.5px] text-ink leading-snug pt-1">{n.text}{n.amount !== undefined && <> <b className="font-bold tabular">{money(Math.round(n.amount))}</b>.</>}</p>
                    </div>
                  );
                })}
              </Card>
            </section>
          )}
        </div>
      </div>

      {/* Calendar + Month Comparison */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <section className="contain-card lg:col-span-6">
          <SectionHeader title="Calendar" />
          <Card className="p-4 sm:p-5">
            <div className="max-w-[380px] mx-auto">
              <Heatmap key={monthLabel} heat={heat} money={money} todayKey={todayKey} onSelectDay={openDayDrill} />
            </div>
          </Card>
        </section>

        <div className="space-y-5 lg:col-span-6">
          {comparison.rows.length > 0 && (
            <section className="contain-card">
              <SectionHeader title={`Compared with ${monthLongFmt.format(comparison.previousMonth)}`} />
              <Card className="p-4 sm:p-5 space-y-3.5">
                {comparison.rows.slice(0, 8).map((r) => {
                  const max = Math.max(r.current, r.previous, 1);
                  return (
                    <div key={r.id}>
                      <div className="flex items-center justify-between text-[14px]">
                        <span className="flex items-center gap-2 min-w-0"><span style={{ color: tintFor(r) }}><CatIcon name={r.icon} size={15} /></span><span className="truncate font-medium">{r.name}</span></span>
                        <span className="flex items-center gap-2 tabular">
                          <span className="num font-bold">{money(Math.round(r.current))}</span>
                          {r.change !== null && (
                            <span className={cx('text-[11px] font-semibold inline-flex items-center gap-0.5 h-5 px-2 rounded-full', r.change > 0 ? 'glass-badge-bad' : 'glass-badge-good')}>
                              {r.change > 0 ? <TrendingUp size={11} /> : <TrendingDown size={11} />}{Math.abs(Math.round(r.change))}%
                            </span>
                          )}
                        </span>
                      </div>
                      <div className="mt-1.5 space-y-1">
                        <div className="h-1.5 rounded-full anim-grow shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]" style={{ width: `${(r.current / max) * 100}%`, minWidth: r.current ? 4 : 0, background: tintFor(r) }} />
                        <div className="h-1.5 rounded-full bg-[var(--glass-handle)]" style={{ width: `${(r.previous / max) * 100}%`, minWidth: r.previous ? 4 : 0 }} />
                      </div>
                    </div>
                  );
                })}
                <p className="text-[11.5px] text-subtle">Coloured bar: this month · grey bar: last month</p>
              </Card>
            </section>
          )}

          {(history.length > 1 || state.cycleHistory.length > 0) && (
            <section className="contain-card">
              <SectionHeader title="History" />
              <Card className="divide-y divide-[var(--glass-divider)]">
                {history.map((h) => (
                  <div key={h.key} className="px-4 py-3">
                    <div className="flex justify-between text-[14.5px]"><span className="font-medium">{formatMonth(h.month)}</span><span className="num font-bold">{money(Math.round(h.total))}</span></div>
                    <div className="h-1.5 mt-2 rounded-full bg-brand-grad anim-grow" style={{ width: `${(h.total / historyMax) * 100}%` }} />
                  </div>
                ))}
                {state.cycleHistory.slice(-6).reverse().map((c) => (
                  <div key={`${c.cycle}-${c.endDate}`} className="px-4 py-3 flex justify-between text-[14px]">
                    <span className="text-muted">Cycle {c.cycle} · {formatShortDate(c.startDate)}–{formatShortDate(new Date(new Date(c.endDate) - 1))}</span>
                    <span className="num font-bold">{money(Math.round(c.totalSpent || 0))}</span>
                  </div>
                ))}
              </Card>
            </section>
          )}
        </div>
      </div>

      <section className="contain-card">
        <button
          type="button"
          onClick={() => nav.go(state.prefs.geminiKey ? 'assistant' : 'settings')}
          onPointerEnter={() => nav.prefetch?.(state.prefs.geminiKey ? 'assistant' : 'settings')}
          className="press w-full text-left glass-card rounded-[24px] p-4 sm:p-5 flex items-center gap-4 hover:brightness-[1.02] transition"
        >
          <span className="w-11 h-11 rounded-2xl bg-brand-grad flex items-center justify-center shrink-0"><Sparkles size={20} /></span>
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
            <span className="w-12 h-12 rounded-[16px] flex items-center justify-center" style={{ background: `color-mix(in srgb, ${drill.tint} 15%, transparent)`, color: drill.tint, boxShadow: 'var(--glass-icon-rim)' }}>
              {drill.isDay ? <Calendar size={22} /> : <CatIcon name={drill.icon} size={22} />}
            </span>
            <div>
              <p className="num text-2xl font-extrabold">{money(drill.amount)}</p>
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

const FlowRow = memo(function FlowRow({ icon, label, value, pct, color = 'var(--brand)', sub }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-medium text-hero-muted inline-flex items-center gap-1"><span style={{ color }}>{icon}</span>{label}</span>
        <span className="num text-lg font-bold text-hero-fg">{value}</span>
      </div>
      <div className="h-[5px] rounded-full mt-1.5 overflow-hidden" style={{ background: 'var(--hero-track)' }}>
        <div className="h-full rounded-full anim-grow" style={{ width: `${Math.max(pct > 0 ? 3 : 0, Math.min(100, pct * 100))}%`, background: color }} />
      </div>
      {sub && <p className="text-[11.5px] text-hero-muted mt-1">{sub}</p>}
    </div>
  );
});

const Bars = memo(function Bars({ series, money }) {
  const { days, max, avg } = series;
  const [selected, setSelected] = useState(null);
  const h = 132;
  const top = Math.max(max, 1);
  const dense = days.length > 14;
  const picked = days.find((d) => d.key === selected) || null;
  return (
    <div>
      <div className="flex items-center justify-between text-xs text-muted mb-3 min-h-5 gap-2">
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
      <div className="relative" style={{ height: h }}>
        {avg > 0 && <div className="absolute inset-x-0 border-t border-dashed border-line-strong pointer-events-none" style={{ bottom: `${(avg / top) * 100}%` }} aria-hidden="true" />}
        <div className={cx('absolute inset-0 flex items-end', dense ? 'gap-[3px]' : 'gap-2')}>
          {days.map((d, i) => {
            const label = weekdayDayFmt.format(d.date);
            const active = selected === d.key;
            const dimmed = selected && !active;
            return (
              <button
                key={d.key}
                type="button"
                onClick={() => setSelected((cur) => (cur === d.key ? null : d.key))}
                aria-pressed={active}
                aria-label={`${label}: ${money(d.total)}`}
                title={`${label}: ${money(d.total)}`}
                className="flex-1 h-full flex items-end rounded-md focus-visible:outline-offset-1"
              >
                <span
                  className={cx('block w-full rounded-md transition-opacity duration-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]', dimmed && 'opacity-35')}
                  style={{
                    height: `${d.total > 0 ? Math.max(5, (d.total / top) * 100) : 2}%`,
                    background: d.total > avg && avg > 0 ? 'var(--danger)' : i === days.length - 1 ? 'var(--brand)' : 'color-mix(in srgb, var(--brand) 44%, transparent)'
                  }}
                />
              </button>
            );
          })}
        </div>
      </div>
      <div className={cx('flex mt-2', dense ? 'gap-[3px]' : 'gap-2')}>
        {days.map((d, i) => (
          <span key={d.key} className={cx('flex-1 text-center text-[10px] tabular', selected === d.key ? 'text-ink font-semibold' : 'text-subtle')}>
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
        {HEATMAP_LABELS.map((l, i) => <span key={i} className="text-center text-[11px] font-medium text-subtle pb-1">{l}</span>)}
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
                className={cx('aspect-square rounded-xl glass-well flex items-center justify-center text-[11px] text-subtle tabular', isToday && 'ring-1.5 ring-brand')}
                title={`${cell.key}: ${money(0)}`}
              >
                {cell.day}
              </span>
            );
          }
          const spendStyle = {
            backgroundColor: `color-mix(in srgb, var(--brand) ${Math.round(22 + ratio * 74)}%, transparent)`,
            color: ratio > 0.5 ? '#ffffff' : 'var(--brand-strong)',
            borderColor: `color-mix(in srgb, var(--brand) ${Math.round(24 + ratio * 40)}%, transparent)`,
            textShadow: ratio > 0.5 ? '0 1px 1px rgba(10, 28, 84, 0.28)' : undefined
          };
          return (
            <button
              key={cell.key}
              type="button"
              onClick={() => setSelected((cur) => (cur === cell.key ? null : cell.key))}
              aria-pressed={active}
              aria-label={`${cell.key}: ${money(cell.total)}`}
              title={`${cell.key}: ${money(cell.total)}`}
              className={cx('press aspect-square rounded-xl glass-squircle flex items-center justify-center text-[11px] font-semibold tabular hover:brightness-105 transition', isToday && 'ring-1.5 ring-brand', active && 'ring-2 ring-ink')}
              style={spendStyle}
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
                backgroundColor: `color-mix(in srgb, var(--brand) ${Math.round(22 + r * 74)}%, transparent)`,
                borderColor: `color-mix(in srgb, var(--brand) ${Math.round(24 + r * 40)}%, transparent)`
              } : undefined}
            />
          ))}
          More
        </div>
      </div>
    </div>
  );
});
