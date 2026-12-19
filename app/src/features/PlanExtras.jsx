import { memo, useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft, ChevronRight, CalendarClock, Repeat, Zap, Play, Plus, Pencil, Trash2, Check, ArrowDownLeft, ArrowUpRight, Sparkles, TrendingDown, Pause
} from 'lucide-react';
import { useStoreActions, useStoreDay, useStoreState } from '../state/store.jsx';
import { useFeedback } from '../ui/feedback.jsx';
import { parseAmount, roundMoney, formatMoneyCompact } from '../lib/money.js';
import { formatMonth, sameMonth, shiftMonth, localDayKey, dateFromDayKey, formatShortDate } from '../lib/dates.js';
import { wasmDebtPayoffPlan, wasmForecastCalendar } from '../lib/wasm.js';
import {
  Card, Button, Sheet, Field, TextInput, MoneyInput, Segmented, Toggle, Badge, EmptyState, IconButton, Chip, DonutRing, SectionHeader, cx
} from '../ui/primitives.jsx';
import { CatIcon, tintFor } from '../ui/icons.jsx';
import { CategoryPicker, StatTile, useCategoryMap, useMoney, useSortedCategories } from './shared.jsx';

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const EXTRA_PRESETS = [0, 50, 100, 250, 500];
const monthYearFmt = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });
const shortDayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

// ---------------- Forecast Calendar ----------------
export function ForecastCalendar({ SummaryCard }) {
  const state = useStoreState();
  const actions = useStoreActions();
  const dayKey = useStoreDay();
  const dayDate = useMemo(() => dateFromDayKey(dayKey), [dayKey]);
  const { notify } = useFeedback();
  const money = useMoney();
  const [month, setMonth] = useState(() => new Date(dayDate.getFullYear(), dayDate.getMonth(), 1, 12));
  const [selectedDay, setSelectedDay] = useState(null);
  const isCurrent = sameMonth(month, dayDate);

  const cal = useMemo(
    () => wasmForecastCalendar(state, month.getFullYear(), month.getMonth(), dayDate),
    [state.categories, state.transactions, state.bills, state.subscriptions, state.schedules, state.cycleStartDate, month, dayDate]
  );

  const totals = cal.totals || { plannedIn: 0, plannedOut: 0, plannedNet: 0, eventCount: 0 };
  const sumFlow = totals.plannedIn + totals.plannedOut;
  const inShare = sumFlow > 0 ? Math.round((totals.plannedIn / sumFlow) * 100) : 0;
  const donutSegments = useMemo(() => [
    totals.plannedIn > 0 ? { id: 'in', value: totals.plannedIn, color: 'var(--accent)', label: 'Planned in' } : null,
    totals.plannedOut > 0 ? { id: 'out', value: totals.plannedOut, color: 'var(--danger)', label: 'Planned out' } : null
  ].filter(Boolean), [totals.plannedIn, totals.plannedOut]);

  const picked = useMemo(
    () => (selectedDay ? (cal.days || []).find((d) => d.key === selectedDay) || null : null),
    [cal.days, selectedDay]
  );

  const allEvents = useMemo(() => {
    const out = [];
    for (const d of cal.days || []) {
      for (const ev of d.events || []) {
        out.push({ ...ev, day: d.day, key: d.key });
      }
    }
    return out;
  }, [cal.days]);

  const handleQuickAction = (ev) => {
    if (ev.kind === 'bill') {
      if (ev.paid) {
        actions.bills.markUnpaid(ev.id);
        notify(`${ev.name} marked unpaid`);
      } else {
        actions.bills.markPaid(ev.id, { log: false });
        notify(`${ev.name} marked paid`);
      }
    } else if (ev.kind === 'sub') {
      actions.subscriptions.markPaid(ev.id, { log: false });
      notify(`${ev.name} renewed`);
    } else if (ev.kind === 'schedule') {
      const tx = actions.schedules.runNow(ev.id);
      if (tx) {
        notify(
          ev.type === 'income' ? `${money(tx.amount)} income recorded` : `${money(tx.amount)} logged for ${ev.name}`,
          { actionLabel: 'Undo', onAction: () => actions.deleteTransaction(tx.id) }
        );
      }
    }
  };

  return (
    <div className="space-y-3 sm:space-y-4">
      <div className="flex justify-center">
        <div className="inline-flex items-center justify-between gap-1 w-full max-w-[290px] glass-pill rounded-full p-0.5">
          <IconButton label="Previous month" variant="ghost" size={30} className="text-ink/80" onClick={() => { setMonth((m) => shiftMonth(m, -1)); setSelectedDay(null); }}>
            <ChevronLeft size={15} />
          </IconButton>
          <div className="flex items-center justify-center gap-1.5 min-w-0 px-1">
            <p className="font-display text-[13px] font-semibold tracking-[-0.015em] text-ink truncate">{formatMonth(month)}</p>
            {!isCurrent && (
              <button
                type="button"
                onClick={() => { setMonth(new Date(dayDate.getFullYear(), dayDate.getMonth(), 1, 12)); setSelectedDay(null); }}
                className="press h-6 px-2 rounded-full glass-btn-soft text-[11px] font-semibold shrink-0 transition"
              >
                Today
              </button>
            )}
          </div>
          <IconButton label="Next month" variant="ghost" size={30} className="text-ink/80" onClick={() => { setMonth((m) => shiftMonth(m, 1)); setSelectedDay(null); }}>
            <ChevronRight size={15} />
          </IconButton>
        </div>
      </div>

      <SummaryCard
        label={`Planned cashflow · ${formatMonth(month)}`}
        value={`${totals.plannedNet >= 0 ? '+' : '−'}${money(Math.abs(Math.round(totals.plannedNet)))}`}
        sub={`${money(Math.round(totals.plannedIn))} incoming · ${money(Math.round(totals.plannedOut))} due (${totals.eventCount} ${totals.eventCount === 1 ? 'event' : 'events'})`}
        ring={(
          <div className="shrink-0 rounded-full p-0.5 glass-ring-well">
            <DonutRing
              segments={donutSegments}
              size={56}
              stroke={5.25}
              track="var(--hero-track)"
              label={sumFlow > 0 ? `${inShare}% incoming, ${100 - inShare}% outgoing` : 'No scheduled events'}
            >
              <span className={cx('num text-[11.5px] font-extrabold', sumFlow > 0 ? (totals.plannedNet >= 0 ? 'text-accent-strong' : 'text-danger') : 'text-subtle')}>
                {sumFlow > 0 ? `${inShare}%` : '—'}
              </span>
            </DonutRing>
          </div>
        )}
      />

      <Card className="p-3.5 sm:p-4 contain-card">
        <div className="grid grid-cols-7 gap-1 mb-1.5">
          {WEEKDAYS.map((d, i) => (
            <span key={i} className="text-center text-[10.5px] font-semibold text-subtle py-0.5">{d}</span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: cal.firstWeekday || 0 }).map((_, i) => <span key={`pad-${i}`} aria-hidden="true" />)}
          {(cal.days || []).map((d) => {
            const isToday = d.key === dayKey;
            const active = selectedDay === d.key;
            const hasIn = d.plannedIn > 0;
            const hasOut = d.plannedOut > 0;
            const hasAny = (d.events?.length || 0) > 0;
            return (
              <button
                key={d.key}
                type="button"
                onClick={() => setSelectedDay((cur) => (cur === d.key ? null : d.key))}
                aria-pressed={active}
                aria-label={`${d.key}: ${d.events.length} scheduled events, ${money(d.plannedIn)} in, ${money(d.plannedOut)} out`}
                className={cx(
                  'press min-h-[44px] sm:min-h-[48px] rounded-[12px] flex flex-col items-center justify-center gap-1 transition border',
                  active
                    ? 'glass-btn-primary border-transparent'
                    : hasAny
                      ? 'glass-tile border-[var(--glass-tile-border)] text-ink'
                      : 'border-transparent text-muted hover:bg-[var(--glass-hover)]',
                  isToday && !active && 'ring-1.5 ring-ink/60'
                )}
              >
                <span className={cx('num text-[12px] font-semibold leading-none', active ? 'text-current' : isToday ? 'text-ink font-bold' : '')}>
                  {d.day}
                </span>
                <span className="flex items-center justify-center gap-1 h-1.5">
                  {hasIn && <span className="w-1.5 h-1.5 rounded-full bg-accent" aria-hidden="true" />}
                  {hasOut && <span className="w-1.5 h-1.5 rounded-full bg-danger" aria-hidden="true" />}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2 mt-3 pt-2.5 border-t border-[var(--glass-divider)] text-[11px] text-subtle">
          <span className="inline-flex items-center gap-3">
            <span className="inline-flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-accent" /> Payday / income</span>
            <span className="inline-flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-danger" /> Bill / sub / due</span>
          </span>
          <span>Tap a day</span>
        </div>

        {picked && (
          <div className="mt-3 pt-3 border-t border-[var(--glass-divider)] space-y-2 anim-fade">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[12.5px] font-semibold text-ink">{shortDayFmt.format(dateFromDayKey(picked.key))}</p>
              <div className="flex items-center gap-2 text-[11.5px] tabular">
                {picked.plannedIn > 0 && <span className="font-semibold text-accent-strong">+{money(picked.plannedIn)}</span>}
                {picked.plannedOut > 0 && <span className="font-semibold text-danger">−{money(picked.plannedOut)}</span>}
              </div>
            </div>
            {picked.events.length === 0 ? (
              <p className="text-xs text-muted">Nothing scheduled on this day{picked.actualOut > 0 ? ` · ${money(picked.actualOut)} spent` : ''}.</p>
            ) : (
              <div className="rounded-2xl glass-well divide-y divide-[var(--glass-divider)] overflow-hidden">
                {picked.events.map((ev, idx) => (
                  <div key={`${ev.kind}-${ev.id}-${idx}`} className="flex items-center justify-between gap-2.5 px-3 py-2">
                    <div className="min-w-0 flex items-center gap-2">
                      <span className={cx('w-6 h-6 rounded-full inline-flex items-center justify-center shrink-0', ev.type === 'income' ? 'bg-accent/15 text-accent-strong' : 'bg-[var(--glass-track)] text-muted')}>
                        {ev.type === 'income' ? <ArrowDownLeft size={12.5} /> : ev.kind === 'sub' ? <Repeat size={12} /> : <CalendarClock size={12} />}
                      </span>
                      <div className="min-w-0">
                        <p className={cx('text-[13px] font-semibold text-ink truncate', ev.paid && 'line-through text-muted')}>{ev.name}</p>
                        <p className="text-[11px] text-subtle capitalize">{ev.kind === 'sub' ? 'Subscription' : ev.kind}{ev.paid ? ' · Paid' : ''}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className={cx('num text-[13px] font-bold', ev.type === 'income' ? 'text-accent-strong' : 'text-ink')}>
                        {ev.type === 'income' ? '+' : '−'}{money(ev.amount)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleQuickAction(ev)}
                        className="press h-7 px-2.5 rounded-full glass-btn-secondary text-[11px] font-semibold transition"
                      >
                        {ev.kind === 'bill' ? (ev.paid ? 'Undo' : 'Paid') : ev.kind === 'sub' ? 'Renew' : 'Log'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Card>

      {allEvents.length > 0 && (
        <section>
          <SectionHeader title="On the schedule" />
          <Card as="div" className="divide-y divide-[var(--glass-divider)] overflow-hidden">
            {allEvents.slice(0, 14).map((ev, idx) => (
              <div key={`${ev.key}-${ev.kind}-${ev.id}-${idx}`} className="flex items-center justify-between gap-3 px-4 py-2.5 min-h-[54px]">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-full glass-well text-[12px] font-bold num text-ink inline-flex items-center justify-center shrink-0">
                    {ev.day}
                  </span>
                  <div className="min-w-0">
                    <p className={cx('text-[13.5px] font-semibold text-ink truncate', ev.paid && 'line-through text-muted')}>{ev.name}</p>
                    <p className="text-[11.5px] text-subtle capitalize">
                      {ev.kind === 'sub' ? 'Subscription' : ev.kind === 'schedule' ? (ev.type === 'income' ? 'Scheduled payday' : 'Auto-expense') : 'Monthly bill'}
                      {ev.paid && ' · Paid'}
                    </p>
                  </div>
                </div>
                <span className={cx('num text-[14px] font-bold shrink-0', ev.type === 'income' ? 'text-accent-strong' : 'text-ink')}>
                  {ev.type === 'income' ? '+' : '−'}{money(ev.amount)}
                </span>
              </div>
            ))}
          </Card>
        </section>
      )}
    </div>
  );
}

// ---------------- Recurring Auto-Schedules & 1-Tap Favorites ----------------
const FREQ_MULT = { weekly: 52 / 12, biweekly: 26 / 12, monthly: 1 };
const FREQ_TEXT = { weekly: 'Weekly', biweekly: 'Biweekly', monthly: 'Monthly' };

export function SchedulesAndFavorites({ SummaryCard, AddButton }) {
  const state = useStoreState();
  const actions = useStoreActions();
  const dayKey = useStoreDay();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const catMap = useCategoryMap();
  const categories = useSortedCategories();
  const [editingSchedule, setEditingSchedule] = useState(null);
  const [editingTemplate, setEditingTemplate] = useState(null);

  const schedules = state.schedules || [];
  const templates = state.templates || [];

  const { monthlyIn, monthlyOut } = useMemo(() => {
    let inc = 0;
    let out = 0;
    for (const s of schedules) {
      if (s.active === false) continue;
      const m = (Number(s.amount) || 0) * (FREQ_MULT[s.frequency] || 1);
      if (s.type === 'income') inc += m; else out += m;
    }
    return { monthlyIn: inc, monthlyOut: out };
  }, [schedules]);

  return (
    <div className="space-y-4">
      <SummaryCard
        label="Monthly auto-scheduled net"
        value={`${monthlyIn - monthlyOut >= 0 ? '+' : '−'}${money(Math.abs(Math.round(monthlyIn - monthlyOut)))}`}
        sub={schedules.length
          ? `${money(Math.round(monthlyIn))}/mo income · ${money(Math.round(monthlyOut))}/mo expenses`
          : 'Auto-post paycheques and fixed expenses on schedule'}
        action={<AddButton label="Schedule" onClick={() => setEditingSchedule({ type: 'income', frequency: 'biweekly', nextRun: dayKey, autoPost: true })} />}
      />

      <section>
        <SectionHeader title="Recurring paycheques & expenses" />
        {schedules.length === 0 ? (
          <Card as="div">
            <EmptyState
              icon={<Repeat size={22} />}
              title="No schedules yet"
              body="Set up biweekly paycheques or monthly expenses to log automatically and project your forecast calendar."
              action={<Button size="sm" onClick={() => setEditingSchedule({ type: 'income', frequency: 'biweekly', nextRun: dayKey, autoPost: true })}><Plus size={14} /> Add paycheque or schedule</Button>}
            />
          </Card>
        ) : (
          <Card as="div" className="divide-y divide-[var(--glass-divider)] overflow-hidden">
            {schedules.map((sc) => {
              const cat = sc.type === 'income' ? null : catMap.get(sc.categoryId);
              const isIncome = sc.type === 'income';
              return (
                <div key={sc.id} className={cx('flex items-center gap-3 px-4 py-3 min-h-[62px] hover:bg-[var(--glass-hover)] transition', sc.active === false && 'opacity-50')}>
                  <span className={cx('w-9 h-9 rounded-full inline-flex items-center justify-center shrink-0', isIncome ? 'bg-accent/15 text-accent-strong' : 'glass-well text-muted')}>
                    {isIncome ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />}
                  </span>
                  <button type="button" onClick={() => setEditingSchedule(sc)} className="flex-1 min-w-0 text-left">
                    <p className="text-[14px] font-semibold text-ink truncate">{sc.name}</p>
                    <p className="text-[11.5px] text-muted truncate mt-0.5 tabular">
                      {FREQ_TEXT[sc.frequency] || 'Monthly'} · {sc.nextRun ? formatShortDate(`${sc.nextRun}T12:00:00`) : '—'}
                      {cat ? ` · ${cat.name}` : ''}
                      {sc.autoPost !== false ? ' · Auto' : ''}
                    </p>
                  </button>
                  <span className={cx('num text-[14.5px] font-bold shrink-0', isIncome ? 'text-accent-strong' : 'text-ink')}>
                    {isIncome ? '+' : '−'}{money(sc.amount)}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    <IconButton
                      label={`Run ${sc.name} now`}
                      size={32}
                      variant="secondary"
                      onClick={() => {
                        const tx = actions.schedules.runNow(sc.id);
                        if (!tx) return;
                        notify(
                          isIncome ? `${money(tx.amount)} income recorded` : `${money(tx.amount)} logged for ${sc.name}`,
                          { actionLabel: 'Undo', onAction: () => actions.deleteTransaction(tx.id) }
                        );
                      }}
                    >
                      <Play size={13} />
                    </IconButton>
                    <IconButton
                      label={sc.active === false ? `Resume ${sc.name}` : `Pause ${sc.name}`}
                      size={32}
                      variant="ghost"
                      onClick={() => actions.schedules.toggle(sc.id)}
                    >
                      {sc.active === false ? <Check size={14} /> : <Pause size={14} />}
                    </IconButton>
                  </div>
                </div>
              );
            })}
          </Card>
        )}
      </section>

      <section>
        <SectionHeader
          title="1-tap favorite templates"
          action={<Button size="sm" variant="secondary" onClick={() => setEditingTemplate({ type: 'expense', categoryId: categories[0]?.id || '' })}><Plus size={14} /> Favorite</Button>}
        />
        {templates.length === 0 ? (
          <Card as="div">
            <EmptyState
              icon={<Zap size={22} />}
              title="No favorite templates yet"
              body="Pin your go-to coffee, lunch, or transit fare for instant 1-tap logging from Home or New Entry."
            />
          </Card>
        ) : (
          <Card as="div" className="divide-y divide-[var(--glass-divider)] overflow-hidden">
            {templates.map((tpl) => {
              const isIncome = tpl.type === 'income';
              const cat = isIncome ? null : catMap.get(tpl.categoryId);
              const tint = isIncome ? 'var(--accent)' : tintFor(cat);
              return (
                <div key={tpl.id} className="flex items-center gap-3 px-4 py-2.5 min-h-[58px] hover:bg-[var(--glass-hover)] transition">
                  <span className="w-9 h-9 rounded-full inline-flex items-center justify-center shrink-0" style={{ background: `color-mix(in srgb, ${tint} 12%, transparent)`, color: tint }}>
                    {isIncome ? <Zap size={16} /> : <CatIcon name={cat?.icon || 'zap'} size={16} />}
                  </span>
                  <button type="button" onClick={() => setEditingTemplate(tpl)} className="flex-1 min-w-0 text-left">
                    <p className="text-[14px] font-semibold text-ink truncate">{tpl.name || tpl.description}</p>
                    <p className="text-[11.5px] text-muted truncate">{isIncome ? 'Income' : (cat?.name || 'Budget')}</p>
                  </button>
                  <span className={cx('num text-[14px] font-bold shrink-0', isIncome ? 'text-accent-strong' : 'text-ink')}>
                    {isIncome ? '+' : ''}{money(tpl.amount)}
                  </span>
                  <Button
                    size="sm"
                    variant="soft"
                    onClick={() => {
                      const tx = actions.templates.run(tpl.id);
                      if (!tx) return;
                      notify(
                        isIncome ? `${money(tx.amount)} income recorded` : `${money(tx.amount)} spent on ${tx.categoryName}`,
                        { actionLabel: 'Undo', onAction: () => actions.deleteTransaction(tx.id) }
                      );
                    }}
                  >
                    Log
                  </Button>
                </div>
              );
            })}
          </Card>
        )}
      </section>

      {editingSchedule && (
        <ScheduleEditor
          item={editingSchedule}
          categories={categories}
          onClose={() => setEditingSchedule(null)}
          onSave={(data) => {
            if (editingSchedule.id) actions.schedules.update(editingSchedule.id, data);
            else actions.schedules.add(data);
            notify(editingSchedule.id ? 'Schedule updated' : 'Schedule added');
            setEditingSchedule(null);
          }}
          onDelete={async () => {
            const ok = await ask({ title: `Delete ${editingSchedule.name}?`, confirmLabel: 'Delete', destructive: true });
            if (!ok) return;
            actions.schedules.remove(editingSchedule.id);
            setEditingSchedule(null);
          }}
        />
      )}

      {editingTemplate && (
        <TemplateEditor
          item={editingTemplate}
          categories={categories}
          onClose={() => setEditingTemplate(null)}
          onSave={(data) => {
            if (editingTemplate.id) actions.templates.update(editingTemplate.id, data);
            else actions.templates.add(data);
            notify(editingTemplate.id ? 'Favorite updated' : 'Favorite saved');
            setEditingTemplate(null);
          }}
          onDelete={async () => {
            const ok = await ask({ title: `Delete ${editingTemplate.name}?`, confirmLabel: 'Delete', destructive: true });
            if (!ok) return;
            actions.templates.remove(editingTemplate.id);
            setEditingTemplate(null);
          }}
        />
      )}
    </div>
  );
}

function ScheduleEditor({ item, categories, onClose, onSave, onDelete }) {
  const money = useMoney();
  const [form, setForm] = useState(() => ({
    name: item?.name || '',
    type: item?.type || 'income',
    amount: item?.amount !== undefined ? String(item.amount) : '',
    frequency: item?.frequency || 'biweekly',
    nextRun: item?.nextRun || localDayKey(),
    categoryId: item?.categoryId || categories[0]?.id || '',
    autoPost: item?.autoPost !== false
  }));
  const [error, setError] = useState('');
  useEffect(() => {
    if (!item) return;
    setError('');
    setForm({
      name: item.name || '',
      type: item.type || 'income',
      amount: item.amount !== undefined ? String(item.amount) : '',
      frequency: item.frequency || 'biweekly',
      nextRun: item.nextRun || localDayKey(),
      categoryId: item.categoryId || categories[0]?.id || '',
      autoPost: item.autoPost !== false
    });
  }, [item, categories]);

  const set = (p) => { setForm((f) => ({ ...f, ...p })); setError(''); };
  const save = (e) => {
    e?.preventDefault();
    const amount = parseAmount(form.amount);
    if (!form.name.trim()) return setError('Give this schedule a name.');
    if (!Number.isFinite(amount) || amount <= 0) return setError('Enter an amount above zero.');
    if (form.type === 'expense' && !form.categoryId) return setError('Pick a budget.');
    onSave({
      name: form.name.trim(),
      type: form.type,
      amount: roundMoney(amount),
      frequency: form.frequency,
      nextRun: form.nextRun || localDayKey(),
      categoryId: form.type === 'income' ? 'income' : form.categoryId,
      autoPost: form.autoPost,
      active: item?.active !== false,
      tags: item?.tags || []
    });
    return undefined;
  };

  return (
    <Sheet
      open={!!item}
      onClose={onClose}
      title={item?.id ? 'Edit schedule' : 'New schedule'}
      footer={(
        <div className="flex gap-3">
          {item?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete schedule"><Trash2 size={18} /></Button>}
          <Button className="flex-1" onClick={save}>Save schedule</Button>
        </div>
      )}
    >
      <form onSubmit={save} className="space-y-4">
        <Segmented ariaLabel="Schedule type" value={form.type} onChange={(type) => set({ type })} options={[{ value: 'income', label: 'Paycheque / Income' }, { value: 'expense', label: 'Expense' }]} />
        <Field label="Name"><TextInput value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder={form.type === 'income' ? 'e.g. Paycheque' : 'e.g. Gym pass'} data-autofocus maxLength={40} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount"><MoneyInput symbol={money.symbol} value={form.amount} onChange={(e) => set({ amount: e.target.value })} placeholder="0.00" /></Field>
          <Field label="Next date"><TextInput type="date" value={form.nextRun} onChange={(e) => set({ nextRun: e.target.value })} /></Field>
        </div>
        <div>
          <p className="text-[13px] font-medium text-muted mb-2">Frequency</p>
          <Segmented ariaLabel="Schedule frequency" size="sm" value={form.frequency} onChange={(frequency) => set({ frequency })} options={[{ value: 'weekly', label: 'Weekly' }, { value: 'biweekly', label: 'Biweekly' }, { value: 'monthly', label: 'Monthly' }]} />
        </div>
        {form.type === 'expense' && (
          <div>
            <p className="text-[13px] font-medium text-muted mb-2">Budget</p>
            <CategoryPicker categories={categories} value={form.categoryId} onChange={(categoryId) => set({ categoryId })} showBalance={false} />
          </div>
        )}
        <Toggle
          checked={form.autoPost}
          onChange={(autoPost) => set({ autoPost })}
          label="Auto-post on due date"
          description="Logs automatically when the date arrives; otherwise tap Run anytime."
        />
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

function TemplateEditor({ item, categories, onClose, onSave, onDelete }) {
  const money = useMoney();
  const [form, setForm] = useState(() => ({
    name: item?.name || item?.description || '',
    type: item?.type || 'expense',
    amount: item?.amount !== undefined ? String(item.amount) : '',
    categoryId: item?.categoryId || categories[0]?.id || ''
  }));
  const [error, setError] = useState('');
  useEffect(() => {
    if (!item) return;
    setError('');
    setForm({
      name: item.name || item.description || '',
      type: item.type || 'expense',
      amount: item.amount !== undefined ? String(item.amount) : '',
      categoryId: item.categoryId || categories[0]?.id || ''
    });
  }, [item, categories]);

  const set = (p) => { setForm((f) => ({ ...f, ...p })); setError(''); };
  const save = (e) => {
    e?.preventDefault();
    const amount = parseAmount(form.amount);
    if (!form.name.trim()) return setError('Give this favorite a name.');
    if (!Number.isFinite(amount) || amount <= 0) return setError('Enter an amount above zero.');
    if (form.type === 'expense' && !form.categoryId) return setError('Pick a budget.');
    onSave({
      name: form.name.trim(),
      description: form.name.trim(),
      type: form.type,
      amount: roundMoney(amount),
      categoryId: form.type === 'income' ? 'income' : form.categoryId,
      tags: item?.tags || []
    });
    return undefined;
  };

  return (
    <Sheet
      open={!!item}
      onClose={onClose}
      title={item?.id ? 'Edit favorite' : 'New 1-tap favorite'}
      footer={(
        <div className="flex gap-3">
          {item?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete favorite"><Trash2 size={18} /></Button>}
          <Button className="flex-1" onClick={save}>Save favorite</Button>
        </div>
      )}
    >
      <form onSubmit={save} className="space-y-4">
        <Segmented ariaLabel="Favorite type" value={form.type} onChange={(type) => set({ type })} options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} />
        <Field label="Name"><TextInput value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Morning coffee" data-autofocus maxLength={40} /></Field>
        <Field label="Amount"><MoneyInput symbol={money.symbol} value={form.amount} onChange={(e) => set({ amount: e.target.value })} placeholder="0.00" /></Field>
        {form.type === 'expense' && (
          <div>
            <p className="text-[13px] font-medium text-muted mb-2">Budget</p>
            <CategoryPicker categories={categories} value={form.categoryId} onChange={(categoryId) => set({ categoryId })} showBalance={false} />
          </div>
        )}
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

// ---------------- Debt Payoff Planner (Avalanche vs Snowball) ----------------
export const DebtPayoffPlanner = memo(function DebtPayoffPlanner({ debts, money, dayDate }) {
  const [strategy, setStrategy] = useState('avalanche');
  const [extraMonthly, setExtraMonthly] = useState(100);

  const plan = useMemo(
    () => wasmDebtPayoffPlan(debts, extraMonthly),
    [debts, extraMonthly]
  );

  if (!debts || debts.length === 0) return null;

  const activeSim = strategy === 'snowball' ? plan.snowball : plan.avalanche;
  const maxMonths = Math.max(plan.avalanche.months, plan.snowball.months, 1);
  const maxBal = Math.max(plan.totalDebt, 1);

  const payoffDateLabel = (months) => {
    if (!months) return 'Paid off';
    const d = new Date(dayDate.getFullYear(), dayDate.getMonth() + months, 1);
    return monthYearFmt.format(d);
  };

  const toPath = (pts) => {
    if (!pts || pts.length < 2) return '';
    return pts
      .map((p, idx) => {
        const x = (p.month / maxMonths) * 280;
        const y = 92 - (p.balance / maxBal) * 84;
        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  const avPath = toPath(plan.avalanche.points);
  const sbPath = toPath(plan.snowball.points);

  return (
    <section className="contain-card space-y-2.5" aria-label="Debt payoff planner">
      <div className="flex items-center justify-between gap-2 px-1">
        <h2 className="font-display text-[15px] sm:text-[15.5px] font-semibold tracking-[-0.02em] text-ink inline-flex items-center gap-1.5">
          <TrendingDown size={15} className="text-muted" /> Debt payoff planner
        </h2>
        {plan.interestSaved > 1 && (
          <Badge tone="good"><Sparkles size={11} /> Avalanche saves {money(Math.round(plan.interestSaved))}</Badge>
        )}
      </div>

      <Card as="div" className="p-4 space-y-4">
        <div>
          <Segmented
            ariaLabel="Debt payoff strategy"
            size="sm"
            value={strategy}
            onChange={setStrategy}
            options={[
              { value: 'avalanche', label: 'Avalanche' },
              { value: 'snowball', label: 'Snowball' }
            ]}
          />
          <p className="text-[11px] text-subtle text-center mt-1.5">
            {strategy === 'avalanche' ? 'Highest APR first — minimizes total interest' : 'Smallest balance first — quickest wins'}
          </p>
        </div>

        <div>
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label htmlFor="debt-extra-slider" className="text-[12.5px] font-medium text-muted">Extra monthly payment</label>
            <span className="num text-[14px] font-bold text-ink">+{money(extraMonthly)}/mo</span>
          </div>
          <input
            id="debt-extra-slider"
            type="range"
            min={0}
            max={1000}
            step={25}
            value={extraMonthly}
            onChange={(e) => setExtraMonthly(Number(e.target.value))}
            className="w-full accent-[var(--text)] cursor-pointer"
          />
          <div className="grid grid-cols-5 gap-1.5 mt-2">
            {EXTRA_PRESETS.map((amt) => (
              <Chip key={amt} active={extraMonthly === amt} onClick={() => setExtraMonthly(amt)} className="h-7 px-1 justify-center text-[11px] tabular">
                +{money(amt)}
              </Chip>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <StatTile
            label="Debt-free"
            value={activeSim.neverPaidOff ? '30+ yrs' : `${activeSim.months} mo`}
            sub={activeSim.neverPaidOff ? 'Raise payment' : payoffDateLabel(activeSim.months)}
            tone={activeSim.neverPaidOff ? 'bad' : 'good'}
          />
          <StatTile
            label="Total interest"
            value={formatMoneyCompact(activeSim.totalInterest, money.symbol)}
            sub={strategy === 'avalanche' ? 'Lowest cost' : (plan.interestSaved > 1 ? `+${money(Math.round(plan.interestSaved))} vs Av.` : 'Same interest')}
          />
          <StatTile
            label="Monthly total"
            value={formatMoneyCompact(plan.totalMonthlyBudget, money.symbol)}
            sub={plan.hasEstimatedMin ? 'Est. 2% min' : 'Min + extra'}
          />
        </div>

        {/* Pure-SVG dual-strategy payoff trajectory curve */}
        <div className="rounded-2xl glass-well px-3 pt-3 pb-2">
          <svg viewBox="0 0 280 96" className="w-full h-[96px] overflow-visible" role="img" aria-label={`Payoff curve reaching zero in ${activeSim.months} months`}>
            <line x1="0" y1="92" x2="280" y2="92" stroke="var(--glass-divider)" strokeWidth="1" />
            <line x1="0" y1="50" x2="280" y2="50" stroke="var(--glass-divider)" strokeDasharray="3 3" strokeWidth="1" />
            {sbPath && (
              <path
                d={sbPath}
                fill="none"
                stroke={strategy === 'snowball' ? 'var(--accent)' : 'var(--subtle)'}
                strokeWidth={strategy === 'snowball' ? 2.5 : 1.5}
                strokeDasharray={strategy === 'snowball' ? undefined : '4 3'}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={strategy === 'snowball' ? 1 : 0.65}
              />
            )}
            {avPath && (
              <path
                d={avPath}
                fill="none"
                stroke={strategy === 'avalanche' ? 'var(--accent)' : 'var(--subtle)'}
                strokeWidth={strategy === 'avalanche' ? 2.5 : 1.5}
                strokeDasharray={strategy === 'avalanche' ? undefined : '4 3'}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={strategy === 'avalanche' ? 1 : 0.65}
              />
            )}
          </svg>
          <div className="flex items-center justify-between text-[10.5px] text-subtle tabular mt-1">
            <span>Now ({formatMoneyCompact(plan.totalDebt, money.symbol)})</span>
            <span className="inline-flex items-center gap-3">
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-0.5 bg-accent inline-block rounded-full" />{strategy === 'avalanche' ? 'Avalanche' : 'Snowball'}</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-0.5 bg-subtle inline-block rounded-full opacity-70" />{strategy === 'avalanche' ? 'Snowball' : 'Avalanche'}</span>
            </span>
            <span>{activeSim.neverPaidOff ? '360m' : `${activeSim.months}m`}</span>
          </div>
        </div>

        <div className="divide-y divide-[var(--glass-divider)] -mx-4 border-t border-[var(--glass-divider)]">
          {activeSim.payoffOrder.map((d, idx) => (
            <div key={d.id || idx} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-6 h-6 rounded-full glass-well text-[11px] font-bold text-muted inline-flex items-center justify-center shrink-0 tabular">
                  {idx + 1}
                </span>
                <div className="min-w-0">
                  <p className="font-semibold text-ink truncate">{d.name}</p>
                  <p className="text-[11px] text-subtle tabular">
                    {d.interest > 0 ? `${money(Math.round(d.interest))} interest` : '0% interest'}
                  </p>
                </div>
              </div>
              <span className="num text-[12.5px] font-semibold text-ink shrink-0">
                {activeSim.neverPaidOff && d.months >= 360 ? '30+ yrs' : `${d.months} mo · ${payoffDateLabel(d.months)}`}
              </span>
            </div>
          ))}
        </div>

        {plan.hasEstimatedMin && (
          <p className="text-[11px] text-subtle">Tip: Tap any debt above to enter its exact APR % and minimum monthly payment for precise interest math.</p>
        )}
      </Card>
    </section>
  );
});
