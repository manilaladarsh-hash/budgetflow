import { memo, useEffect, useMemo, useState } from 'react';
import { Plus, Target, CalendarClock, Repeat, Landmark, Star, Check, ExternalLink, Pencil, Trash2, Undo2, ArrowDownToLine, ArrowUpFromLine, History, ChevronDown, ChevronRight, CalendarDays, Zap } from 'lucide-react';
import { useStoreActions, useStoreDay, useStoreState } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { useFeedback } from '../ui/feedback.jsx';
import { parseAmount, roundMoney } from '../lib/money.js';
import { localDayKey, formatShortDate, dateFromDayKey } from '../lib/dates.js';
import { billsWithStatus, totalMonthlySubscriptions, subscriptionMonthly, goalPlan, overview } from '../lib/analytics.js';
import { Card, Button, Sheet, Field, TextInput, MoneyInput, Segmented, Toggle, Badge, EmptyState, IconButton, Chip, Ring, DonutRing, cx } from '../ui/primitives.jsx';
import { CatIcon, GOAL_ICON_CHOICES, PALETTE, PALETTE_CHOICES } from '../ui/icons.jsx';
import { CategoryPicker, useCategoryMap, useMoney, useSortedCategories } from './shared.jsx';
import { ForecastCalendar, SchedulesAndFavorites, DebtPayoffPlanner } from './PlanExtras.jsx';

const monthLongFmt = new Intl.DateTimeFormat(undefined, { month: 'long' });
const monthShortFmt = new Intl.DateTimeFormat(undefined, { month: 'short' });
const shortMonthLabel = (date) => monthShortFmt.format(date).replace(/\.$/, '').slice(0, 3).toUpperCase();

const SECTIONS = [
  { id: 'goals', label: 'Goals', Icon: Target },
  { id: 'calendar', label: 'Calendar', Icon: CalendarDays },
  { id: 'bills', label: 'Bills', Icon: CalendarClock },
  { id: 'subs', label: 'Subscriptions', Icon: Repeat },
  { id: 'schedules', label: 'Schedules', Icon: Zap },
  { id: 'worth', label: 'Net worth', Icon: Landmark },
  { id: 'wish', label: 'Wishlist', Icon: Star }
];

const goalColor = (g) => PALETTE[g.color] || (typeof g.color === 'string' && g.color.startsWith('#') ? g.color : PALETTE.emerald);

const CalendarBadge = memo(function CalendarBadge({ top, day, tone = 'neutral' }) {
  const muted = tone === 'neutral';
  return (
    <div
      className="glass-cal-badge w-11 h-11 sm:w-12 sm:h-12 shrink-0 select-none"
      aria-hidden="true"
    >
      <span className="h-[16px] w-full flex items-center justify-center text-[9px] font-bold uppercase tracking-[0.08em] leading-none text-subtle border-b border-[var(--glass-divider)]">
        {top}
      </span>
      <span
        className={cx(
          'flex-1 w-full flex items-center justify-center num text-[16px] font-extrabold leading-none',
          muted ? 'text-muted' : 'text-ink'
        )}
      >
        {day}
      </span>
    </div>
  );
});

export default function Plan() {
  const state = useStoreState();
  const dayKey = useStoreDay();
  const dayDate = useMemo(() => dateFromDayKey(dayKey), [dayKey]);
  const [section, setSection] = useState(() => {
    try { return sessionStorage.getItem('plan_section') || 'goals'; } catch { return 'goals'; }
  });
  useEffect(() => { try { sessionStorage.setItem('plan_section', section); } catch { /* ignore */ } }, [section]);
  const billList = useMemo(() => billsWithStatus(state.bills, dayDate), [state.bills, dayDate]);
  const dueBillCount = useMemo(() => billList.filter((b) => b.isOverdue || b.isDueSoon).length, [billList]);
  const counts = useMemo(() => ({
    goals: state.goals.length,
    calendar: 0,
    bills: billList.filter((b) => !b.isPaid).length,
    subs: state.subscriptions.filter((s) => s.active).length,
    schedules: (state.schedules || []).filter((s) => s.active !== false).length + (state.templates || []).length,
    worth: state.netWorth.length,
    wish: state.wishlist.filter((w) => !w.purchased).length
  }), [state.goals.length, billList, state.subscriptions, state.schedules, state.templates, state.netWorth.length, state.wishlist]);
  return (
    <div className="space-y-3 sm:space-y-4 pt-0.5">
      <div className="overflow-x-auto no-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0 py-0.5">
        <div className="inline-flex gap-1 p-1 rounded-full glass-well" role="tablist" aria-label="Plan sections">
          {SECTIONS.map((s) => {
            const active = section === s.id;
            const count = counts[s.id];
            const urgent = s.id === 'bills' && dueBillCount > 0;
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSection(s.id)}
                className={cx(
                  'press h-8 sm:h-9 px-3 sm:px-3.5 rounded-full inline-flex items-center gap-1.5 text-[13px] font-semibold whitespace-nowrap shrink-0 transition',
                  active ? 'glass-btn-primary' : 'border border-transparent text-muted hover:text-ink'
                )}
              >
                <s.Icon size={14} />
                {s.label}
                {count > 0 && (
                  <span
                    aria-hidden="true"
                    className={cx(
                      'min-w-[18px] h-[18px] px-1 rounded-full text-[10.5px] font-semibold inline-flex items-center justify-center tabular',
                      active
                        ? 'text-current'
                        : urgent
                          ? 'glass-badge-warn'
                          : 'bg-[var(--glass-track)] text-muted'
                    )}
                    style={active ? { backgroundColor: 'color-mix(in srgb, currentColor 16%, transparent)' } : undefined}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      {section === 'goals' && <Goals />}
      {section === 'calendar' && <ForecastCalendar SummaryCard={SummaryCard} />}
      {section === 'bills' && <Bills />}
      {section === 'subs' && <Subscriptions />}
      {section === 'schedules' && <SchedulesAndFavorites SummaryCard={SummaryCard} AddButton={AddButton} />}
      {section === 'worth' && <NetWorth />}
      {section === 'wish' && <Wishlist />}
    </div>
  );
}

const SummaryCard = memo(function SummaryCard({ label, value, sub, action, ring, footer }) {
  return (
    <section className="bg-hero hero-shine rounded-[20px] sm:rounded-[22px] px-3.5 py-2.5 sm:px-4 sm:py-3.5 contain-card">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[11.5px] sm:text-[12px] font-medium text-hero-muted truncate">{label}</p>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className="flex items-center gap-3 mt-1.5">
        {ring}
        <div className="min-w-0 flex-1">
          <p className="num text-[26px] sm:text-[32px] leading-[1.04] font-extrabold text-hero-fg truncate">{value}</p>
          {sub && <p className="text-[12px] sm:text-[12.5px] text-hero-muted mt-0.5 leading-snug">{sub}</p>}
        </div>
      </div>
      {footer}
    </section>
  );
});

const AddButton = ({ onClick, label }) => <Button size="sm" onClick={onClick}><Plus size={15} /> {label}</Button>;

// ---------------- Goals ----------------
function Goals() {
  const state = useStoreState();
  const actions = useStoreActions();
  const dayKey = useStoreDay();
  const dayDate = useMemo(() => dateFromDayKey(dayKey), [dayKey]);
  const { notify, ask, celebrate } = useFeedback();
  const money = useMoney();
  const [editing, setEditing] = useState(null);
  const [moving, setMoving] = useState(null);
  const [openHistory, setOpenHistory] = useState(null);
  const saved = useMemo(() => state.goals.reduce((s, g) => s + g.saved, 0), [state.goals]);
  const target = useMemo(() => state.goals.reduce((s, g) => s + g.target, 0), [state.goals]);
  const totalPct = target > 0 ? Math.min(100, Math.round((saved / target) * 100)) : 0;

  return (
    <>
      <SummaryCard
        label="Saved toward goals"
        value={money(Math.round(saved))}
        sub={target ? `of ${money(Math.round(target))}` : 'Set a goal to start saving'}
        ring={target > 0 && (
          <div className="shrink-0 rounded-full p-0.5 glass-ring-well">
            <Ring value={saved} max={target} size={54} stroke={5} color="var(--accent)" track="var(--hero-track)" label={`${totalPct}% of total goals saved`}>
              <span className="num text-[12px] font-extrabold text-hero-fg">{totalPct}%</span>
            </Ring>
          </div>
        )}
        action={<AddButton label="Goal" onClick={() => setEditing({})} />}
      />
      {state.goals.length === 0 ? (
        <Card><EmptyState icon={<Target size={22} />} title="No goals yet" body="Saving for a trip, a laptop or a rainy-day fund? Add a goal and log deposits as you go." /></Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {state.goals.map((g) => {
            const color = goalColor(g);
            const pct = g.target > 0 ? Math.min(100, (g.saved / g.target) * 100) : 0;
            const remaining = Math.max(0, roundMoney(g.target - g.saved));
            const plan = goalPlan(g, dayDate);
            const done = g.saved >= g.target && g.target > 0;
            const deposits = g.deposits || [];
            const historyExpanded = openHistory === g.id;
            return (
              <article
                key={g.id}
                className="glass-tile rounded-[22px] p-4 contain-card flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start gap-3">
                    <div className="shrink-0 rounded-full p-1 glass-ring-well">
                      <Ring
                        value={g.saved}
                        max={g.target || 1}
                        size={52}
                        stroke={4.5}
                        color={color}
                        track="var(--glass-track)"
                      >
                        <span style={{ color }}><CatIcon name={g.icon} size={19} /></span>
                      </Ring>
                    </div>
                    <div className="flex-1 min-w-0 pt-0.5">
                      <p className="font-display text-[15.5px] font-bold text-ink truncate">{g.name}</p>
                      <p className="text-[13px] font-medium text-muted tabular mt-0.5">{money(g.saved)} of {money(g.target)}</p>
                      <p className="text-xs text-subtle mt-1 tabular">
                        {done ? 'Goal reached 🎉' : `${Math.round(pct)}% · ${money(remaining)} to go`}
                        {!done && plan.perWeek !== null ? ` · ${money(Math.ceil(plan.perWeek))}/wk by ${formatShortDate(`${g.deadline}T12:00:00`)}` : ''}
                      </p>
                    </div>
                    <IconButton label={`Edit ${g.name}`} size={32} onClick={() => setEditing(g)}><Pencil size={14} /></IconButton>
                  </div>
                </div>
                <div>
                  <div className="grid grid-cols-2 gap-2 mt-3.5">
                    <Button size="sm" variant="secondary" onClick={() => setMoving({ goal: g, dir: 'out' })} disabled={g.saved <= 0}><ArrowUpFromLine size={14} /> Withdraw</Button>
                    <Button size="sm" variant="soft" onClick={() => setMoving({ goal: g, dir: 'in' })}><ArrowDownToLine size={14} /> Deposit</Button>
                  </div>
                  {deposits.length > 0 && (
                    <div className="mt-3 pt-2.5 border-t border-[var(--glass-divider)]">
                      <button
                        type="button"
                        onClick={() => setOpenHistory((cur) => (cur === g.id ? null : g.id))}
                        aria-expanded={historyExpanded}
                        className="w-full flex items-center justify-between text-xs font-semibold text-muted hover:text-ink transition"
                      >
                        <span className="inline-flex items-center gap-1.5"><History size={13} /> History ({deposits.length})</span>
                        {historyExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </button>
                      {historyExpanded && (
                        <ul className="mt-2 rounded-2xl glass-well px-3 py-2 space-y-1.5 anim-fade">
                          {[...deposits].reverse().slice(0, 6).map((d, idx) => (
                            <li key={`${d.date}-${idx}`} className="flex items-center justify-between text-xs tabular">
                              <span className="text-subtle">{formatShortDate(d.date)}</span>
                              <span className={cx('font-semibold', d.amount >= 0 ? 'text-accent-strong' : 'text-muted')}>
                                {money(d.amount, { signed: true })}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {editing && (
        <GoalEditor
          goal={editing}
          onClose={() => setEditing(null)}
          onSave={(data) => {
            if (editing?.id) { actions.goals.update(editing.id, data); notify('Goal updated'); } else { actions.goals.add({ ...data, saved: 0, deposits: [] }); notify(`Goal “${data.name}” created`); }
            setEditing(null);
          }}
          onDelete={async () => {
            const ok = await ask({ title: `Delete ${editing.name}?`, message: 'The goal and its deposit history are removed. Your budgets are not changed.', confirmLabel: 'Delete', destructive: true });
            if (!ok) return;
            actions.goals.remove(editing.id);
            setEditing(null);
            notify('Goal deleted');
          }}
        />
      )}
      {moving && (
        <AmountSheet
          open={!!moving}
          title={moving?.dir === 'in' ? `Deposit to ${moving?.goal.name}` : `Withdraw from ${moving?.goal.name}`}
          cta={moving?.dir === 'in' ? 'Deposit' : 'Withdraw'}
          max={moving?.dir === 'out' ? moving?.goal.saved : undefined}
          remaining={moving?.dir === 'in' ? Math.max(0, roundMoney((moving?.goal.target || 0) - (moving?.goal.saved || 0))) : undefined}
          onClose={() => setMoving(null)}
          onSubmit={(amount) => {
            if (moving.dir === 'in') {
              const reached = actions.goals.deposit(moving.goal.id, amount);
              if (reached) { celebrate(); notify(`You reached “${moving.goal.name}”!`); } else notify(`${money(amount)} saved`);
            } else {
              actions.goals.withdraw(moving.goal.id, amount);
              notify(`${money(amount)} withdrawn`);
            }
            setMoving(null);
          }}
        />
      )}
    </>
  );
}

function GoalEditor({ goal, onClose, onSave, onDelete }) {
  const money = useMoney();
  const [form, setForm] = useState(() => ({
    name: goal?.name || '',
    target: goal?.target ? String(goal.target) : '',
    icon: goal?.icon || 'target',
    color: PALETTE[goal?.color] ? goal.color : 'emerald',
    deadline: goal?.deadline || ''
  }));
  const [error, setError] = useState('');
  useEffect(() => {
    if (!goal) return;
    setError('');
    setForm({ name: goal.name || '', target: goal.target ? String(goal.target) : '', icon: goal.icon || 'target', color: PALETTE[goal.color] ? goal.color : 'emerald', deadline: goal.deadline || '' });
  }, [goal]);
  const set = (p) => { setForm((f) => ({ ...f, ...p })); setError(''); };
  const save = (e) => {
    e?.preventDefault();
    const target = parseAmount(form.target);
    if (!form.name.trim()) return setError('Name your goal.');
    if (!(target > 0)) return setError('Enter a target amount.');
    onSave({ name: form.name.trim(), target: roundMoney(target), icon: form.icon, color: form.color, deadline: form.deadline || null });
    return undefined;
  };
  const color = PALETTE[form.color] || PALETTE.emerald;
  return (
    <Sheet open={!!goal} onClose={onClose} title={goal?.id ? 'Edit goal' : 'New goal'}
      footer={<div className="flex gap-3">{goal?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete goal"><Trash2 size={18} /></Button>}<Button className="flex-1" onClick={save}>{goal?.id ? 'Save' : 'Create goal'}</Button></div>}>
      <form onSubmit={save} className="space-y-4">
        <Field label="Name"><TextInput value={form.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Japan trip" data-autofocus maxLength={40} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Target"><MoneyInput symbol={money.symbol} value={form.target || ''} onChange={(e) => set({ target: e.target.value })} placeholder="0" /></Field>
          <Field label="By (optional)"><TextInput type="date" value={form.deadline || ''} min={localDayKey()} onChange={(e) => set({ deadline: e.target.value })} /></Field>
        </div>
        <div className="flex flex-wrap gap-2.5" role="radiogroup" aria-label="Colour">
          {PALETTE_CHOICES.map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={form.color === k}
              aria-label={k}
              onClick={() => set({ color: k })}
              className="press w-9 h-9 rounded-full"
              style={{
                backgroundColor: PALETTE[k],
                backgroundImage: 'var(--glass-gloss)',
                boxShadow: form.color === k
                  ? `inset 0 1px 0 rgba(255,255,255,0.45), 0 0 0 3px var(--bg), 0 0 0 5px ${PALETTE[k]}`
                  : 'inset 0 1px 0 rgba(255,255,255,0.42), 0 3px 8px -2px rgba(0,0,0,0.22)'
              }}
            />
          ))}
        </div>
        <div className="grid grid-cols-6 gap-2" role="radiogroup" aria-label="Icon">
          {GOAL_ICON_CHOICES.map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={form.icon === n}
              aria-label={n}
              onClick={() => set({ icon: n })}
              className={cx('press h-11 rounded-2xl flex items-center justify-center transition', form.icon === n ? 'glass-tile-active' : 'glass-tile text-muted hover:text-ink')}
              style={form.icon === n ? { color } : undefined}
            >
              <CatIcon name={n} size={20} />
            </button>
          ))}
        </div>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

function AmountSheet({ open, title, cta, onClose, onSubmit, max, remaining }) {
  const money = useMoney();
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setValue(''); setError(''); } }, [open]);
  const submit = (e) => {
    e?.preventDefault();
    const n = parseAmount(value);
    if (!(n > 0)) return setError('Enter an amount above zero.');
    if (max !== undefined && n > max) return setError(`You can withdraw up to ${money(max)}.`);
    onSubmit(roundMoney(n));
    return undefined;
  };
  const presets = [25, 50, 100].filter((p) => max === undefined || p <= max);
  const currentNum = parseAmount(value);
  return (
    <Sheet open={open} onClose={onClose} title={title} size="sm" footer={<Button className="w-full" onClick={submit}>{cta}</Button>}>
      <form onSubmit={submit} className="space-y-3.5">
        <div className="glass-stage rounded-[20px] p-3.5">
          <MoneyInput
            symbol={money.symbol}
            value={value}
            onChange={(e) => { setValue(e.target.value); setError(''); }}
            placeholder="0.00"
            aria-label="Amount"
            data-autofocus
            inputClassName="h-14 num text-[28px] font-extrabold bg-none bg-transparent border-transparent shadow-none focus:bg-none focus:bg-transparent focus:border-transparent focus:shadow-none"
            className="[&>span]:text-2xl [&>span]:font-bold [&>span]:font-display"
          />
          <div className="flex flex-wrap gap-2 mt-2">
            {presets.map((p) => (
              <Chip key={p} active={currentNum === p} onClick={() => { setValue(String(p)); setError(''); }}>{money(p)}</Chip>
            ))}
            {remaining > 0 && (
              <Chip active={currentNum === remaining} onClick={() => { setValue(String(remaining)); setError(''); }}>Finish ({money(remaining)})</Chip>
            )}
            {max > 0 && (
              <Chip active={currentNum === max} onClick={() => { setValue(String(max)); setError(''); }}>All ({money(max)})</Chip>
            )}
          </div>
        </div>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

// ---------------- Bills ----------------
function Bills() {
  const state = useStoreState();
  const actions = useStoreActions();
  const dayKey = useStoreDay();
  const dayDate = useMemo(() => dateFromDayKey(dayKey), [dayKey]);
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const catMap = useCategoryMap();
  const [editing, setEditing] = useState(null);
  const [paying, setPaying] = useState(null);
  const list = useMemo(() => billsWithStatus(state.bills, dayDate), [state.bills, dayDate]);
  const unpaid = useMemo(() => list.filter((b) => !b.isPaid).reduce((s, b) => s + b.amount, 0), [list]);
  const paidCount = useMemo(() => list.filter((b) => b.isPaid).length, [list]);
  const monthName = useMemo(() => monthLongFmt.format(dayDate), [dayDate]);

  const status = (b) => {
    if (b.isPaid) return <Badge tone="good"><Check size={12} /> Paid</Badge>;
    if (b.isOverdue) return <Badge tone="bad">Overdue {-b.daysUntilDue}d</Badge>;
    if (b.daysUntilDue === 0) return <Badge tone="warn">Due today</Badge>;
    if (b.isDueSoon) return <Badge tone="warn">In {b.daysUntilDue}d</Badge>;
    return <Badge>{formatShortDate(b.dueDate)}</Badge>;
  };

  return (
    <>
      <SummaryCard
        label={`Unpaid in ${monthName}`}
        value={money(Math.round(unpaid))}
        sub={`${paidCount} of ${list.length} paid`}
        ring={list.length > 0 && (
          <div className="shrink-0 rounded-full p-0.5 glass-ring-well">
            <Ring
              value={paidCount}
              max={list.length}
              size={54}
              stroke={5}
              color="var(--accent)"
              track="var(--hero-track)"
              label={`${paidCount} of ${list.length} bills paid`}
            >
              <span className="num text-[12px] font-extrabold text-hero-fg">{paidCount}/{list.length}</span>
            </Ring>
          </div>
        )}
        action={<AddButton label="Bill" onClick={() => setEditing({})} />}
      />
      {list.length === 0 ? (
        <Card><EmptyState icon={<CalendarClock size={22} />} title="No bills yet" body="Add rent, utilities or loans with their due day and BudgetFlow will remind you each month." /></Card>
      ) : (
        <Card className="divide-y divide-[var(--glass-divider)] overflow-hidden">
          {list.map((b) => {
            const cat = catMap.get(b.categoryId);
            const hasDate = b.dueDate instanceof Date && !Number.isNaN(b.dueDate.getTime());
            const calTop = hasDate ? shortMonthLabel(b.dueDate) : 'DUE';
            const calDay = hasDate ? b.dueDate.getDate() : b.dueDay;
            return (
              <div key={b.id} className="flex items-center gap-3 px-4 py-2.5 min-h-[64px] hover:bg-[var(--glass-hover)] transition">
                <CalendarBadge top={calTop} day={calDay} tone={b.isPaid ? 'neutral' : 'active'} />
                <button type="button" onClick={() => setEditing(b)} className="flex-1 min-w-0 text-left">
                  <span className={cx('block text-[15px] font-semibold truncate', b.isPaid ? 'text-muted line-through decoration-1' : 'text-ink')}>{b.name}</span>
                  <span className="flex items-center flex-wrap gap-x-2 gap-y-1 mt-1">
                    {status(b)}
                    <span className="text-[13px] font-semibold text-muted tabular">{money(b.amount)}</span>
                    {cat && <span className="text-xs text-subtle truncate">· {cat.name}</span>}
                  </span>
                </button>
                {b.isPaid ? (
                  <IconButton label={`Mark ${b.name} unpaid`} onClick={() => actions.bills.markUnpaid(b.id)}><Undo2 size={18} /></IconButton>
                ) : (
                  <Button size="sm" variant="soft" onClick={() => setPaying(b)}>Paid</Button>
                )}
              </div>
            );
          })}
        </Card>
      )}
      {paying && (
        <PaySheet
          item={paying}
          onClose={() => setPaying(null)}
          onConfirm={({ log, amount, categoryId }) => {
            actions.bills.markPaid(paying.id, { log, amount, categoryId });
            notify(log ? `${paying.name} paid and logged` : `${paying.name} marked paid`);
            setPaying(null);
          }}
        />
      )}
      {editing && (
        <BillEditor
          bill={editing}
          onClose={() => setEditing(null)}
          onSave={(data) => { if (editing?.id) actions.bills.update(editing.id, data); else actions.bills.add({ ...data, paid: false, lastPaidMonth: null }); notify(editing?.id ? 'Bill updated' : 'Bill added'); setEditing(null); }}
          onDelete={async () => {
            const ok = await ask({ title: `Delete ${editing.name}?`, message: 'This removes the bill reminder.', confirmLabel: 'Delete', destructive: true });
            if (!ok) return;
            actions.bills.remove(editing.id);
            setEditing(null);
            notify('Bill deleted');
          }}
        />
      )}
    </>
  );
}

function PaySheet({ item, onClose, onConfirm }) {
  const catMap = useCategoryMap();
  const categories = useSortedCategories();
  const money = useMoney();
  const linked = item?.categoryId ? catMap.get(item.categoryId) : null;
  const [amountStr, setAmountStr] = useState(() => (item?.amount !== undefined ? String(item.amount) : ''));
  const [categoryId, setCategoryId] = useState(() => (linked ? linked.id : ''));
  const [log, setLog] = useState(() => !!linked);
  useEffect(() => {
    if (!item) return;
    setAmountStr(item.amount !== undefined ? String(item.amount) : '');
    setCategoryId(linked ? linked.id : '');
    setLog(!!linked);
  }, [item, linked]);
  if (!item) return null;
  const chosenCat = categoryId ? catMap.get(categoryId) : null;
  const parsedAmount = parseAmount(amountStr);
  const effectiveAmount = Number.isFinite(parsedAmount) && parsedAmount > 0 ? roundMoney(parsedAmount) : item.amount;
  const submit = (e) => {
    e?.preventDefault();
    onConfirm({ log: log && !!chosenCat, amount: effectiveAmount, categoryId: chosenCat?.id || '' });
  };
  return (
    <Sheet open onClose={onClose} title={`Mark ${item.name} paid`} size="sm" footer={<Button className="w-full" onClick={submit}>Mark paid</Button>}>
      <form onSubmit={submit} className="space-y-4">
        <div className="glass-stage rounded-[20px] p-3.5">
          <Field label="Amount paid" hint={effectiveAmount !== item.amount ? `Usual amount: ${money(item.amount)}` : undefined}>
            <MoneyInput symbol={money.symbol} value={amountStr} onChange={(e) => setAmountStr(e.target.value)} placeholder={String(item.amount || 0)} inputClassName="text-xl font-bold" />
          </Field>
        </div>
        {categories.length > 0 && (
          <div className="space-y-3">
            <Toggle
              checked={log}
              onChange={(checked) => {
                setLog(checked);
                if (checked && !categoryId && categories[0]) setCategoryId(categories[0].id);
              }}
              label="Also log as an expense"
              description={log && chosenCat ? `Subtracts ${money(effectiveAmount)} from ${chosenCat.name}.` : 'Keep budgets unchanged.'}
            />
            {log && !linked && (
              <div>
                <p className="text-xs font-medium text-muted mb-2">Log to budget</p>
                <CategoryPicker categories={categories} value={categoryId} onChange={setCategoryId} showBalance={false} />
              </div>
            )}
          </div>
        )}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

function BillEditor({ bill, onClose, onSave, onDelete }) {
  const money = useMoney();
  const categories = useSortedCategories();
  const [form, setForm] = useState(() => ({
    name: bill?.name || '',
    amount: bill?.amount ? String(bill.amount) : '',
    dueDay: bill?.dueDay ? String(bill.dueDay) : '',
    categoryId: bill?.categoryId || ''
  }));
  const [error, setError] = useState('');
  useEffect(() => {
    if (!bill) return;
    setError('');
    setForm({ name: bill.name || '', amount: bill.amount ? String(bill.amount) : '', dueDay: bill.dueDay ? String(bill.dueDay) : '', categoryId: bill.categoryId || '' });
  }, [bill]);
  const set = (p) => { setForm((f) => ({ ...f, ...p })); setError(''); };
  const save = (e) => {
    e?.preventDefault();
    const amount = parseAmount(form.amount);
    const dueDay = parseInt(form.dueDay, 10);
    if (!form.name.trim()) return setError('Name the bill.');
    if (!(amount > 0)) return setError('Enter the amount.');
    if (!(dueDay >= 1 && dueDay <= 31)) return setError('Due day must be 1–31.');
    onSave({ name: form.name.trim(), amount: roundMoney(amount), dueDay, categoryId: form.categoryId || '', icon: 'file-text' });
    return undefined;
  };
  return (
    <Sheet open={!!bill} onClose={onClose} title={bill?.id ? 'Edit bill' : 'New bill'}
      footer={<div className="flex gap-3">{bill?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete bill"><Trash2 size={18} /></Button>}<Button className="flex-1" onClick={save}>{bill?.id ? 'Save' : 'Add bill'}</Button></div>}>
      <form onSubmit={save} className="space-y-4">
        <Field label="Name"><TextInput value={form.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Hydro" data-autofocus maxLength={40} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount"><MoneyInput symbol={money.symbol} value={form.amount || ''} onChange={(e) => set({ amount: e.target.value })} placeholder="0" /></Field>
          <Field label="Due day of month"><TextInput inputMode="numeric" value={form.dueDay || ''} onChange={(e) => set({ dueDay: e.target.value.replace(/\D/g, '').slice(0, 2) })} placeholder="1–31" /></Field>
        </div>
        <div>
          <p className="text-[13px] font-medium text-muted mb-2">Paid from budget (optional)</p>
          <CategoryPicker categories={categories} value={form.categoryId} onChange={(categoryId) => set({ categoryId: categoryId === form.categoryId ? '' : categoryId })} showBalance={false} />
        </div>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

// ---------------- Subscriptions ----------------
function Subscriptions() {
  const state = useStoreState();
  const actions = useStoreActions();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const catMap = useCategoryMap();
  const [editing, setEditing] = useState(null);
  const [paying, setPaying] = useState(null);
  const monthly = useMemo(() => totalMonthlySubscriptions(state.subscriptions), [state.subscriptions]);
  const list = useMemo(() => [...state.subscriptions].sort((a, b) => (b.active - a.active) || String(a.nextDue).localeCompare(String(b.nextDue))), [state.subscriptions]);
  const activeCount = useMemo(() => list.filter((s) => s.active).length, [list]);
  const freqLabel = { weekly: '/wk', monthly: '/mo', yearly: '/yr' };

  return (
    <>
      <SummaryCard
        label="Subscriptions per month"
        value={money(Math.round(monthly))}
        sub={`${money(Math.round(monthly * 12))} a year`}
        ring={list.length > 0 && (
          <div className="shrink-0 rounded-full p-0.5 glass-ring-well">
            <Ring
              value={activeCount}
              max={list.length}
              size={54}
              stroke={5}
              color="var(--brand)"
              track="var(--hero-track)"
              label={`${activeCount} of ${list.length} active subscriptions`}
            >
              <span className="num text-[13px] font-extrabold text-hero-fg">{activeCount}</span>
            </Ring>
          </div>
        )}
        action={<AddButton label="Subscription" onClick={() => setEditing({})} />}
      />
      {list.length === 0 ? (
        <Card><EmptyState icon={<Repeat size={22} />} title="No subscriptions" body="Track streaming, apps and memberships so renewals never surprise you." /></Card>
      ) : (
        <Card className="divide-y divide-[var(--glass-divider)] overflow-hidden">
          {list.map((s) => {
            const dueDate = s.nextDue ? dateFromDayKey(s.nextDue) : null;
            const validDate = dueDate && !Number.isNaN(dueDate.getTime());
            const calTop = !s.active ? 'OFF' : validDate ? shortMonthLabel(dueDate) : 'SUB';
            const calDay = !s.active || !validDate ? '—' : dueDate.getDate();
            return (
              <div key={s.id} className={cx('flex items-center gap-3 px-4 py-2.5 min-h-[64px] hover:bg-[var(--glass-hover)] transition', !s.active && 'opacity-60')}>
                <CalendarBadge top={calTop} day={calDay} tone={s.active ? 'active' : 'neutral'} />
                <button type="button" onClick={() => setEditing(s)} className="flex-1 min-w-0 text-left">
                  <span className="block text-[15px] font-semibold text-ink truncate">{s.name}</span>
                  <span className="block text-[13px] text-muted tabular mt-0.5 leading-snug">
                    {money(s.amount)}{freqLabel[s.frequency] || ''} · {s.active ? (s.nextDue ? `renews ${formatShortDate(`${s.nextDue}T12:00:00`)}` : 'no date') : 'paused'}
                    {s.frequency !== 'monthly' && s.active ? ` · ≈${money(Math.round(subscriptionMonthly(s)))}/mo` : ''}
                    {catMap.get(s.categoryId) ? ` · ${catMap.get(s.categoryId).name}` : ''}
                  </span>
                </button>
                {s.active ? (
                  <Button size="sm" variant="soft" onClick={() => setPaying(s)}>Paid</Button>
                ) : (
                  <Button size="sm" variant="secondary" onClick={() => actions.subscriptions.toggle(s.id)}>Resume</Button>
                )}
              </div>
            );
          })}
        </Card>
      )}
      {paying && (
        <PaySheet
          item={paying}
          onClose={() => setPaying(null)}
          onConfirm={({ log, amount, categoryId }) => {
            actions.subscriptions.markPaid(paying.id, { log, amount, categoryId });
            notify(`${paying.name} paid — next renewal moved forward`);
            setPaying(null);
          }}
        />
      )}
      {editing && (
        <SubEditor
          sub={editing}
          onClose={() => setEditing(null)}
          onSave={(data) => { if (editing?.id) actions.subscriptions.update(editing.id, data); else actions.subscriptions.add({ ...data, active: true }); notify(editing?.id ? 'Subscription updated' : 'Subscription added'); setEditing(null); }}
          onToggle={() => { actions.subscriptions.toggle(editing.id); setEditing(null); }}
          onDelete={async () => {
            const ok = await ask({ title: `Delete ${editing.name}?`, message: 'This removes the subscription.', confirmLabel: 'Delete', destructive: true });
            if (!ok) return;
            actions.subscriptions.remove(editing.id);
            setEditing(null);
            notify('Subscription deleted');
          }}
        />
      )}
    </>
  );
}

function SubEditor({ sub, onClose, onSave, onDelete, onToggle }) {
  const money = useMoney();
  const categories = useSortedCategories();
  const [form, setForm] = useState(() => ({
    name: sub?.name || '',
    amount: sub?.amount ? String(sub.amount) : '',
    frequency: sub?.frequency || 'monthly',
    nextDue: sub?.nextDue || localDayKey(),
    categoryId: sub?.categoryId || ''
  }));
  const [error, setError] = useState('');
  useEffect(() => {
    if (!sub) return;
    setError('');
    setForm({ name: sub.name || '', amount: sub.amount ? String(sub.amount) : '', frequency: sub.frequency || 'monthly', nextDue: sub.nextDue || localDayKey(), categoryId: sub.categoryId || '' });
  }, [sub]);
  const set = (p) => { setForm((f) => ({ ...f, ...p })); setError(''); };
  const save = (e) => {
    e?.preventDefault();
    const amount = parseAmount(form.amount);
    if (!form.name.trim()) return setError('Name the subscription.');
    if (!(amount > 0)) return setError('Enter the price.');
    onSave({ name: form.name.trim(), amount: roundMoney(amount), frequency: form.frequency, nextDue: form.nextDue || localDayKey(), categoryId: form.categoryId || '', icon: 'credit-card' });
    return undefined;
  };
  return (
    <Sheet open={!!sub} onClose={onClose} title={sub?.id ? 'Edit subscription' : 'New subscription'}
      footer={(
        <div className="flex gap-3">
          {sub?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete subscription"><Trash2 size={18} /></Button>}
          {sub?.id && <Button variant="secondary" onClick={onToggle}>{sub.active ? 'Pause' : 'Resume'}</Button>}
          <Button className="flex-1" onClick={save}>{sub?.id ? 'Save' : 'Add'}</Button>
        </div>
      )}>
      <form onSubmit={save} className="space-y-4">
        <Field label="Name"><TextInput value={form.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Netflix" data-autofocus maxLength={40} /></Field>
        <Segmented ariaLabel="Billing" value={form.frequency} onChange={(frequency) => set({ frequency })} options={[{ value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }]} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Price"><MoneyInput symbol={money.symbol} value={form.amount || ''} onChange={(e) => set({ amount: e.target.value })} placeholder="0" /></Field>
          <Field label="Next renewal"><TextInput type="date" value={form.nextDue || ''} onChange={(e) => set({ nextDue: e.target.value })} /></Field>
        </div>
        <div>
          <p className="text-[13px] font-medium text-muted mb-2">Paid from budget (optional)</p>
          <CategoryPicker categories={categories} value={form.categoryId} onChange={(categoryId) => set({ categoryId: categoryId === form.categoryId ? '' : categoryId })} showBalance={false} />
        </div>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

// ---------------- Net worth ----------------
function NetWorth() {
  const state = useStoreState();
  const actions = useStoreActions();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const [editing, setEditing] = useState(null);
  const { assets, debts, totalA, totalL } = useMemo(() => {
    const a = [];
    const d = [];
    let ta = 0;
    let tl = 0;
    for (let i = 0; i < state.netWorth.length; i += 1) {
      const item = state.netWorth[i];
      if (item.type === 'asset') { a.push(item); ta += item.amount; }
      else if (item.type === 'liability') { d.push(item); tl += item.amount; }
    }
    return { assets: a, debts: d, totalA: ta, totalL: tl };
  }, [state.netWorth]);
  const gross = totalA + totalL;
  const assetRatio = gross > 0 ? totalA / gross : 0;
  const assetPct = gross > 0 ? Math.round(assetRatio * 100) : 0;
  const donutSegments = useMemo(() => [
    totalA > 0 ? { id: 'assets', value: totalA, color: 'var(--accent)', label: 'Assets' } : null,
    totalL > 0 ? { id: 'debts', value: totalL, color: 'var(--danger)', label: 'Debts' } : null
  ].filter(Boolean), [totalA, totalL]);

  const dayKey = useStoreDay();
  const dayDate = useMemo(() => dateFromDayKey(dayKey), [dayKey]);
  const vault = (title, items, total, tone, dotCls) => items.length > 0 && (
    <Card className="overflow-hidden contain-card">
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[var(--glass-divider)]">
        <span className="inline-flex items-center gap-2 text-[12px] font-bold uppercase tracking-[0.07em] text-muted">
          <span className={cx('w-2 h-2 rounded-full', dotCls)} aria-hidden="true" />
          {title}
        </span>
        <span className={cx('num text-[15px] font-bold', tone)}>{money(Math.round(total))}</span>
      </div>
      <div className="divide-y divide-[var(--glass-divider)]">
        {items.map((i) => (
          <button key={i.id} type="button" onClick={() => setEditing(i)} className="w-full flex items-center justify-between gap-3 px-4 py-3 min-h-[52px] text-left hover:bg-[var(--glass-hover)] transition">
            <div className="min-w-0">
              <p className="text-[14.5px] font-medium text-ink truncate">{i.name}</p>
              {i.type === 'liability' && (i.apr > 0 || i.minPayment > 0) && (
                <p className="text-[11px] text-subtle tabular mt-0.5">
                  {[i.apr > 0 ? `${i.apr}% APR` : null, i.minPayment > 0 ? `${money(i.minPayment)}/mo min` : null].filter(Boolean).join(' · ')}
                </p>
              )}
            </div>
            <span className="num text-[14.5px] font-semibold text-ink shrink-0">{money(i.amount)}</span>
          </button>
        ))}
      </div>
    </Card>
  );

  return (
    <>
      <SummaryCard
        label="Net worth"
        value={money(Math.round(totalA - totalL))}
        sub={state.netWorth.length ? `${money(Math.round(totalA))} assets · ${money(Math.round(totalL))} debts` : 'Add accounts, savings and debts'}
        ring={gross > 0 && (
          <div className="shrink-0 rounded-full p-0.5 glass-ring-well">
            <DonutRing
              segments={donutSegments}
              size={58}
              stroke={5.5}
              track="var(--hero-track)"
              label={`Assets ${assetPct}%, Debts ${100 - assetPct}%`}
            >
              <span className="num text-[12px] font-extrabold text-hero-fg">{assetPct}%</span>
            </DonutRing>
          </div>
        )}
        action={<AddButton label="Item" onClick={() => setEditing({ type: 'asset' })} />}
        footer={gross > 0 && (
          <div className="mt-2.5 pt-2 border-t border-[var(--hero-line)] flex flex-wrap items-center justify-between gap-2 text-xs tabular">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full hero-chip font-semibold">
              <span className="w-2 h-2 rounded-full bg-accent" aria-hidden="true" />Assets {assetPct}%
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full hero-chip font-semibold">
              <span className="w-2 h-2 rounded-full bg-danger" aria-hidden="true" />Debts {100 - assetPct}%
            </span>
          </div>
        )}
      />
      {state.netWorth.length === 0 ? (
        <Card><EmptyState icon={<Landmark size={22} />} title="Nothing tracked yet" body="Add bank accounts, investments and loans to see your net worth in one number." /></Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
          {vault('Assets', assets, totalA, 'text-accent-strong', 'bg-accent')}
          {vault('Debts', debts, totalL, 'text-danger', 'bg-danger')}
        </div>
      )}
      {debts.length > 0 && <DebtPayoffPlanner debts={debts} money={money} dayDate={dayDate} />}
      {editing && (
        <NetWorthEditor
          item={editing}
          onClose={() => setEditing(null)}
          onSave={(data) => { if (editing?.id) actions.netWorth.update(editing.id, data); else actions.netWorth.add({ ...data, icon: 'landmark' }); notify(editing?.id ? 'Updated' : 'Added'); setEditing(null); }}
          onDelete={async () => {
            const ok = await ask({ title: `Delete ${editing.name}?`, confirmLabel: 'Delete', destructive: true });
            if (!ok) return;
            actions.netWorth.remove(editing.id);
            setEditing(null);
          }}
        />
      )}
    </>
  );
}

function NetWorthEditor({ item, onClose, onSave, onDelete }) {
  const money = useMoney();
  const [form, setForm] = useState(() => ({
    name: item?.name || '',
    amount: item?.amount !== undefined ? String(item.amount) : '',
    type: item?.type || 'asset',
    apr: item?.apr ? String(item.apr) : '',
    minPayment: item?.minPayment ? String(item.minPayment) : ''
  }));
  const [error, setError] = useState('');
  useEffect(() => {
    if (!item) return;
    setError('');
    setForm({
      name: item.name || '',
      amount: item.amount !== undefined ? String(item.amount) : '',
      type: item.type || 'asset',
      apr: item.apr ? String(item.apr) : '',
      minPayment: item.minPayment ? String(item.minPayment) : ''
    });
  }, [item]);
  const set = (p) => { setForm((f) => ({ ...f, ...p })); setError(''); };
  const save = (e) => {
    e?.preventDefault();
    const amount = parseAmount(form.amount);
    if (!form.name.trim()) return setError('Add a name.');
    if (!Number.isFinite(amount) || amount < 0) return setError('Enter the current value.');
    const payload = { name: form.name.trim(), amount: roundMoney(amount), type: form.type };
    if (form.type === 'liability') {
      const apr = parseFloat(form.apr);
      const mp = parseAmount(form.minPayment);
      payload.apr = Number.isFinite(apr) && apr > 0 ? Math.min(100, roundMoney(apr)) : 0;
      payload.minPayment = Number.isFinite(mp) && mp > 0 ? roundMoney(mp) : 0;
    }
    onSave(payload);
    return undefined;
  };
  return (
    <Sheet open={!!item} onClose={onClose} title={item?.id ? 'Edit item' : 'New item'}
      footer={<div className="flex gap-3">{item?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete item"><Trash2 size={18} /></Button>}<Button className="flex-1" onClick={save}>Save</Button></div>}>
      <form onSubmit={save} className="space-y-4">
        <Segmented ariaLabel="Kind" value={form.type} onChange={(type) => set({ type })} options={[{ value: 'asset', label: 'Asset' }, { value: 'liability', label: 'Debt' }]} />
        <Field label="Name"><TextInput value={form.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder={form.type === 'asset' ? 'e.g. Savings account' : 'e.g. Student loan'} data-autofocus maxLength={40} /></Field>
        <Field label="Current value"><MoneyInput symbol={money.symbol} value={form.amount || ''} onChange={(e) => set({ amount: e.target.value })} placeholder="0" /></Field>
        {form.type === 'liability' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Interest rate (APR %)" hint="Optional">
              <TextInput inputMode="decimal" value={form.apr} onChange={(e) => set({ apr: e.target.value })} placeholder="e.g. 19.99" />
            </Field>
            <Field label="Min payment / mo" hint="Optional">
              <MoneyInput symbol={money.symbol} value={form.minPayment} onChange={(e) => set({ minPayment: e.target.value })} placeholder="Auto 2%" />
            </Field>
          </div>
        )}
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

// ---------------- Wishlist ----------------
const PRIORITY = { high: { label: 'High', tone: 'bad' }, medium: { label: 'Medium', tone: 'warn' }, low: { label: 'Low', tone: 'neutral' } };
const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };

function Wishlist() {
  const state = useStoreState();
  const actions = useStoreActions();
  const dayKey = useStoreDay();
  const dayDate = useMemo(() => dateFromDayKey(dayKey), [dayKey]);
  const nav = useNav();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const [editing, setEditing] = useState(null);
  const safe = useMemo(() => overview({
    categories: state.categories,
    transactions: state.transactions,
    bills: state.bills,
    cycleStartDate: state.cycleStartDate,
    now: dayDate
  }).safeToSpend, [state.categories, state.transactions, state.bills, state.cycleStartDate, dayDate]);
  const list = useMemo(() => [...state.wishlist].sort((a, b) => (a.purchased - b.purchased) || (PRIORITY_ORDER[a.priority] ?? 1) - (PRIORITY_ORDER[b.priority] ?? 1)), [state.wishlist]);
  const open = useMemo(() => list.filter((w) => !w.purchased).reduce((s, w) => s + w.price, 0), [list]);
  const affordPct = open > 0 ? Math.min(100, Math.max(0, Math.round((Math.max(0, safe) / open) * 100))) : 0;

  const toggleBought = (w) => {
    actions.wishlist.togglePurchased(w.id);
    if (!w.purchased) {
      notify(
        `Marked “${w.name}” as bought`,
        w.price > 0
          ? {
            actionLabel: `Log ${money(w.price)}`,
            onAction: () => nav.openAdd({ type: 'expense', prefill: { amount: w.price, description: w.name } })
          }
          : undefined
      );
    }
  };

  return (
    <>
      <SummaryCard
        label="Wishlist total"
        value={money(Math.round(open))}
        sub={`${money(Math.round(safe))} safe to spend right now`}
        ring={open > 0 && (
          <div className="shrink-0 rounded-full p-0.5 glass-ring-well">
            <Ring
              value={Math.max(0, Math.min(safe, open))}
              max={open}
              size={54}
              stroke={5}
              color="var(--accent)"
              track="var(--hero-track)"
              label={`${affordPct}% of wishlist covered by safe-to-spend`}
            >
              <span className="num text-[12px] font-extrabold text-hero-fg">{affordPct}%</span>
            </Ring>
          </div>
        )}
        action={<AddButton label="Wish" onClick={() => setEditing({})} />}
      />
      {list.length === 0 ? (
        <Card><EmptyState icon={<Star size={22} />} title="Wishlist is empty" body="Park things you want here and buy them when your budget says it's safe." /></Card>
      ) : (
        <Card className="divide-y divide-[var(--glass-divider)] overflow-hidden">
          {list.map((w) => {
            const affordable = w.price <= safe;
            return (
              <div key={w.id} className={cx('flex items-center gap-3 px-4 py-3 min-h-[64px] hover:bg-[var(--glass-hover)] transition', w.purchased && 'opacity-55')}>
                <button
                  type="button"
                  onClick={() => toggleBought(w)}
                  aria-label={w.purchased ? `Mark ${w.name} not bought` : `Mark ${w.name} bought`}
                  className={cx(
                    'press w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0 transition',
                    w.purchased
                      ? 'bg-accent border border-accent text-accent-fg'
                      : 'glass-tile hover:border-line-strong'
                  )}
                >
                  {w.purchased ? <Check size={15} strokeWidth={3} /> : <span className="w-2 h-2 rounded-full bg-[var(--glass-handle)]/45" aria-hidden="true" />}
                </button>
                <button type="button" onClick={() => setEditing(w)} className="flex-1 min-w-0 text-left">
                  <span className={cx('block text-[15px] font-semibold text-ink truncate', w.purchased && 'line-through decoration-1 text-muted')}>{w.name}</span>
                  <span className="flex items-center flex-wrap gap-2 mt-1">
                    <Badge tone={PRIORITY[w.priority]?.tone || 'neutral'}>{PRIORITY[w.priority]?.label || 'Medium'}</Badge>
                    {!w.purchased && (
                      <span className={cx('text-xs font-medium tabular', affordable ? 'text-accent-strong' : 'text-subtle')}>
                        {affordable ? 'Affordable now' : `Need ${money(Math.ceil(w.price - safe))} more`}
                      </span>
                    )}
                  </span>
                </button>
                {w.url && /^https?:\/\//i.test(w.url) && (
                  <a href={w.url} target="_blank" rel="noopener noreferrer" aria-label={`Open link for ${w.name}`} className="press w-9 h-9 rounded-full inline-flex items-center justify-center glass-btn-ghost transition"><ExternalLink size={16} /></a>
                )}
                <span className="num text-[15px] font-bold text-ink">{money(w.price)}</span>
              </div>
            );
          })}
        </Card>
      )}
      {editing && (
        <WishEditor
          item={editing}
          onClose={() => setEditing(null)}
          onSave={(data) => { if (editing?.id) actions.wishlist.update(editing.id, data); else actions.wishlist.add({ ...data, purchased: false }); notify(editing?.id ? 'Updated' : `“${data.name}” added`); setEditing(null); }}
          onDelete={async () => {
            const ok = await ask({ title: `Delete ${editing.name}?`, confirmLabel: 'Delete', destructive: true });
            if (!ok) return;
            actions.wishlist.remove(editing.id);
            setEditing(null);
          }}
        />
      )}
    </>
  );
}

function WishEditor({ item, onClose, onSave, onDelete }) {
  const money = useMoney();
  const [form, setForm] = useState(() => ({
    name: item?.name || '',
    price: item?.price !== undefined ? String(item.price) : '',
    priority: item?.priority || 'medium',
    url: item?.url || ''
  }));
  const [error, setError] = useState('');
  useEffect(() => {
    if (!item) return;
    setError('');
    setForm({ name: item.name || '', price: item.price !== undefined ? String(item.price) : '', priority: item.priority || 'medium', url: item.url || '' });
  }, [item]);
  const set = (p) => { setForm((f) => ({ ...f, ...p })); setError(''); };
  const save = (e) => {
    e?.preventDefault();
    const price = parseAmount(form.price);
    if (!form.name.trim()) return setError('What do you want?');
    if (!Number.isFinite(price) || price < 0) return setError('Enter a price.');
    const url = form.url.trim();
    onSave({ name: form.name.trim(), price: roundMoney(price), priority: form.priority, url: url && !/^https?:\/\//i.test(url) ? `https://${url}` : url });
    return undefined;
  };
  return (
    <Sheet open={!!item} onClose={onClose} title={item?.id ? 'Edit wish' : 'New wish'}
      footer={<div className="flex gap-3">{item?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete wish"><Trash2 size={18} /></Button>}<Button className="flex-1" onClick={save}>Save</Button></div>}>
      <form onSubmit={save} className="space-y-4">
        <Field label="Item"><TextInput value={form.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Running shoes" data-autofocus maxLength={60} /></Field>
        <Field label="Price"><MoneyInput symbol={money.symbol} value={form.price || ''} onChange={(e) => set({ price: e.target.value })} placeholder="0" /></Field>
        <Segmented ariaLabel="Priority" value={form.priority} onChange={(priority) => set({ priority })} options={[{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]} />
        <Field label="Link (optional)"><TextInput type="url" inputMode="url" value={form.url || ''} onChange={(e) => set({ url: e.target.value })} placeholder="https://" /></Field>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}
