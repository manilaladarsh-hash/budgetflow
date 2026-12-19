import { useEffect, useMemo, useState } from 'react';
import {
  Plus, Target, CalendarClock, Repeat, Landmark, Star, Check,
  ExternalLink, Pencil, Trash2, Undo2, ArrowDownToLine, ArrowUpFromLine, Sparkles
} from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { useFeedback } from '../ui/feedback.jsx';
import { parseAmount, roundMoney } from '../lib/money.js';
import { localDayKey, formatShortDate } from '../lib/dates.js';
import { billsWithStatus, totalMonthlySubscriptions, subscriptionMonthly, goalPlan, overview } from '../lib/analytics.js';
import {
  Card, Button, Sheet, Field, TextInput, MoneyInput, Segmented,
  Toggle, Badge, EmptyState, ProgressBar, IconButton, Eyebrow, Ring, cx
} from '../ui/primitives.jsx';
import { CatIcon, GOAL_ICON_CHOICES, PALETTE, PALETTE_CHOICES, PALETTE_LABELS } from '../ui/icons.jsx';
import { CategoryPicker, useMoney, useSortedCategories } from './shared.jsx';

const SECTIONS = [
  { id: 'goals', label: 'Goals', Icon: Target },
  { id: 'bills', label: 'Bills', Icon: CalendarClock },
  { id: 'subs', label: 'Subscriptions', Icon: Repeat },
  { id: 'worth', label: 'Net worth', Icon: Landmark },
  { id: 'wish', label: 'Wishlist', Icon: Star }
];

const goalColor = (g) => PALETTE[g.color] || (typeof g.color === 'string' && g.color.startsWith('#') ? g.color : PALETTE.emerald);

export default function Plan() {
  const { state } = useStore();
  const [section, setSection] = useState(() => {
    try { return sessionStorage.getItem('plan_section') || 'goals'; } catch { return 'goals'; }
  });
  useEffect(() => { try { sessionStorage.setItem('plan_section', section); } catch { /* ignore */ } }, [section]);

  const counts = useMemo(() => ({
    goals: state.goals.length,
    bills: state.bills.length,
    subs: state.subscriptions.filter((s) => s.active).length,
    worth: state.netWorth.length,
    wish: state.wishlist.filter((w) => !w.purchased).length
  }), [state.goals, state.bills, state.subscriptions, state.netWorth, state.wishlist]);

  return (
    <div className="space-y-5 pt-1">
      {/* Sculpted horizontal tab switcher (accessible names stay exact) */}
      <div
        className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5 max-w-full"
        role="tablist"
        aria-label="Plan sections"
      >
        {SECTIONS.map((s) => {
          const active = section === s.id;
          const count = counts[s.id];
          return (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSection(s.id)}
              className={cx(
                'press h-10 px-4 rounded-full inline-flex items-center gap-2 text-[13.5px] font-semibold tracking-[-0.01em] whitespace-nowrap border transition shrink-0',
                active
                  ? 'bg-brand text-brand-fg border-transparent shadow-brand'
                  : 'bg-surface border-line text-muted hover:text-ink hover:border-line-strong shadow-card'
              )}
            >
              <s.Icon size={15} strokeWidth={active ? 2.2 : 1.9} aria-hidden="true" />
              <span>{s.label}</span>
              {count > 0 && (
                <span
                  aria-hidden="true"
                  className={cx(
                    'font-mono-num text-[11px] leading-none px-1.5 py-0.5 rounded-full',
                    active ? 'text-brand-fg' : 'bg-surface-2 text-subtle'
                  )}
                  style={active ? { background: 'color-mix(in srgb, var(--brand-fg) 18%, transparent)' } : undefined}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {section === 'goals' && <Goals />}
      {section === 'bills' && <Bills />}
      {section === 'subs' && <Subscriptions />}
      {section === 'worth' && <NetWorth />}
      {section === 'wish' && <Wishlist />}
    </div>
  );
}

function SummaryCard({ eyebrow, label, value, valueTone, sub, action, footer }) {
  const toneCls = { good: 'text-accent-strong', bad: 'text-danger' }[valueTone] || 'text-ink';
  return (
    <Card elevated className="p-5 sm:p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <Eyebrow>{eyebrow || label}</Eyebrow>
          <p className={cx('font-serif-display text-[34px] sm:text-[40px] leading-[1.06] font-semibold mt-1.5 truncate', toneCls)}>
            {value}
          </p>
          {sub && <p className="text-[13.5px] text-muted mt-1.5">{sub}</p>}
        </div>
        {action && <div className="shrink-0 pt-0.5">{action}</div>}
      </div>
      {footer && <div className="mt-4 pt-4 border-t border-line">{footer}</div>}
    </Card>
  );
}

const AddButton = ({ onClick, label }) => (
  <Button size="sm" onClick={onClick}>
    <Plus size={15} strokeWidth={2.4} aria-hidden="true" /> {label}
  </Button>
);

// ---------------- Goals ----------------
function Goals() {
  const { state, actions, now } = useStore();
  const { notify, ask, celebrate } = useFeedback();
  const money = useMoney();
  const [editing, setEditing] = useState(null);
  const [moving, setMoving] = useState(null);
  const saved = state.goals.reduce((s, g) => s + g.saved, 0);
  const target = state.goals.reduce((s, g) => s + g.target, 0);
  const overallPct = target > 0 ? Math.min(100, (saved / target) * 100) : 0;

  return (
    <>
      <SummaryCard
        eyebrow="Savings goals"
        value={money(Math.round(saved))}
        sub={target ? `of ${money(Math.round(target))} combined target` : 'Set a goal to start saving'}
        action={<AddButton label="Goal" onClick={() => setEditing({})} />}
        footer={target > 0 ? (
          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <span className="text-muted">Overall progress</span>
              <span className="font-mono-num font-semibold text-ink">{Math.round(overallPct)}% funded</span>
            </div>
            <ProgressBar value={overallPct} max={100} tone="brand" height={6} />
          </div>
        ) : undefined}
      />

      {state.goals.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Target size={22} />}
            title="No goals yet"
            body="Saving for a trip, a laptop or a rainy-day fund? Add a goal and log deposits as you go."
          />
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {state.goals.map((g) => {
            const color = goalColor(g);
            const pct = g.target > 0 ? Math.min(100, (g.saved / g.target) * 100) : 0;
            const plan = goalPlan(g, now);
            const done = g.saved >= g.target && g.target > 0;
            return (
              <Card key={g.id} className="p-5 flex flex-col justify-between">
                <div>
                  <div className="flex items-start gap-3.5">
                    <Ring value={pct} max={100} size={56} stroke={5} color={done ? 'var(--accent)' : color} track="var(--surface-3)">
                      <span style={{ color: done ? 'var(--accent)' : color }}>
                        <CatIcon name={g.icon} size={20} strokeWidth={2.05} />
                      </span>
                    </Ring>
                    <div className="flex-1 min-w-0 pt-0.5">
                      <p className="font-display text-[16px] font-bold tracking-[-0.015em] text-ink truncate">{g.name}</p>
                      <p className="font-mono-num text-[12.5px] text-muted mt-0.5">{money(g.saved)} of {money(g.target)}</p>
                    </div>
                    <IconButton label={`Edit ${g.name}`} size={36} onClick={() => setEditing(g)} className="-mr-1.5 -mt-1">
                      <Pencil size={15} />
                    </IconButton>
                  </div>

                  <ProgressBar value={pct} max={100} tone={done ? 'accent' : color} className="mt-4" height={6} />

                  <div className="flex flex-wrap items-center justify-between gap-2 mt-2.5">
                    {done ? (
                      <Badge tone="good"><Check size={12} strokeWidth={2.6} aria-hidden="true" /> Goal reached</Badge>
                    ) : (
                      <span className="font-mono-num text-[12px] font-semibold text-ink">{Math.round(pct)}%</span>
                    )}
                    {!done && plan.perWeek !== null ? (
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-surface-2 border border-line font-mono-num text-[11px] text-muted">
                        {money(Math.ceil(plan.perWeek))}/wk · {formatShortDate(`${g.deadline}T12:00:00`)}
                      </span>
                    ) : !done && plan.remaining > 0 ? (
                      <span className="font-mono-num text-[11.5px] text-subtle">{money(plan.remaining)} left</span>
                    ) : null}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5 mt-4 pt-3.5 border-t border-line">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setMoving({ goal: g, dir: 'out' })}
                    disabled={g.saved <= 0}
                  >
                    <ArrowUpFromLine size={14} aria-hidden="true" /> Withdraw
                  </Button>
                  <Button
                    size="sm"
                    variant="soft"
                    onClick={() => setMoving({ goal: g, dir: 'in' })}
                  >
                    <ArrowDownToLine size={14} aria-hidden="true" /> Deposit
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <GoalEditor
        goal={editing}
        onClose={() => setEditing(null)}
        onSave={(data) => {
          if (editing?.id) { actions.goals.update(editing.id, data); notify('Goal updated'); }
          else { actions.goals.add({ ...data, saved: 0, deposits: [] }); notify(`Goal “${data.name}” created`); }
          setEditing(null);
        }}
        onDelete={async () => {
          const ok = await ask({
            title: `Delete ${editing.name}?`,
            message: 'The goal and its deposit history are removed. Your budgets are not changed.',
            confirmLabel: 'Delete',
            destructive: true
          });
          if (!ok) return;
          actions.goals.remove(editing.id);
          setEditing(null);
          notify('Goal deleted');
        }}
      />

      <AmountSheet
        open={!!moving}
        title={moving?.dir === 'in' ? `Deposit to ${moving?.goal.name}` : `Withdraw from ${moving?.goal.name}`}
        subtitle={moving ? `${money(moving.goal.saved)} of ${money(moving.goal.target)} saved` : undefined}
        cta={moving?.dir === 'in' ? 'Deposit' : 'Withdraw'}
        max={moving?.dir === 'out' ? moving?.goal.saved : undefined}
        onClose={() => setMoving(null)}
        onSubmit={(amount) => {
          if (moving.dir === 'in') {
            const reached = actions.goals.deposit(moving.goal.id, amount);
            if (reached) { celebrate(); notify(`You reached “${moving.goal.name}”!`); }
            else notify(`${money(amount)} saved`);
          } else {
            actions.goals.withdraw(moving.goal.id, amount);
            notify(`${money(amount)} withdrawn`);
          }
          setMoving(null);
        }}
      />
    </>
  );
}

function GoalEditor({ goal, onClose, onSave, onDelete }) {
  const money = useMoney();
  const [form, setForm] = useState({});
  const [error, setError] = useState('');
  useEffect(() => {
    if (!goal) return;
    setError('');
    setForm({
      name: goal.name || '',
      target: goal.target ? String(goal.target) : '',
      icon: goal.icon || 'target',
      color: PALETTE[goal.color] ? goal.color : 'emerald',
      deadline: goal.deadline || ''
    });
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
    <Sheet
      open={!!goal}
      onClose={onClose}
      title={goal?.id ? 'Edit goal' : 'New goal'}
      footer={(
        <div className="flex gap-3">
          {goal?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete goal"><Trash2 size={18} /></Button>}
          <Button className="flex-1" onClick={save}>{goal?.id ? 'Save' : 'Create goal'}</Button>
        </div>
      )}
    >
      <form onSubmit={save} className="space-y-4">
        <Field label="Name">
          <TextInput value={form.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Japan trip" data-autofocus maxLength={40} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Target">
            <MoneyInput symbol={money.symbol} value={form.target || ''} onChange={(e) => set({ target: e.target.value })} placeholder="0" />
          </Field>
          <Field label="By (optional)">
            <TextInput type="date" value={form.deadline || ''} min={localDayKey()} onChange={(e) => set({ deadline: e.target.value })} />
          </Field>
        </div>
        <div>
          <Eyebrow className="mb-2">Pigment</Eyebrow>
          <div className="flex flex-wrap gap-2.5" role="radiogroup" aria-label="Colour">
            {PALETTE_CHOICES.map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={form.color === k}
                aria-label={PALETTE_LABELS[k] || k}
                onClick={() => set({ color: k })}
                className="press w-9 h-9 rounded-full transition"
                style={{
                  background: PALETTE[k],
                  boxShadow: form.color === k ? `0 0 0 3px var(--surface), 0 0 0 5px ${PALETTE[k]}` : 'none'
                }}
              />
            ))}
          </div>
        </div>
        <div>
          <Eyebrow className="mb-2">Emblem</Eyebrow>
          <div className="grid grid-cols-6 gap-2" role="radiogroup" aria-label="Icon">
            {GOAL_ICON_CHOICES.map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={form.icon === n}
                aria-label={n}
                onClick={() => set({ icon: n })}
                className={cx(
                  'press h-11 rounded-[14px] flex items-center justify-center border transition',
                  form.icon === n ? 'border-transparent' : 'border-line bg-surface text-muted hover:text-ink hover:bg-surface-2'
                )}
                style={form.icon === n ? {
                  background: `color-mix(in srgb, ${color} 15%, var(--surface))`,
                  color,
                  boxShadow: `inset 0 0 0 1.5px ${color}`
                } : undefined}
              >
                <CatIcon name={n} size={19} />
              </button>
            ))}
          </div>
        </div>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

function AmountSheet({ open, title, subtitle, cta, onClose, onSubmit, max }) {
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
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      size="sm"
      footer={<Button className="w-full" onClick={submit}>{cta}</Button>}
    >
      <form onSubmit={submit}>
        <MoneyInput
          symbol={money.symbol}
          value={value}
          onChange={(e) => { setValue(e.target.value); setError(''); }}
          placeholder="0.00"
          aria-label="Amount"
          data-autofocus
          inputClassName="h-14 text-2xl font-semibold"
        />
        {max !== undefined && (
          <p className="font-mono-num text-xs text-subtle mt-2">Available to withdraw: {money(max)}</p>
        )}
        {error && <p className="text-sm text-danger mt-2" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

// ---------------- Bills ----------------
function Bills() {
  const { state, actions, now } = useStore();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const [editing, setEditing] = useState(null);
  const [paying, setPaying] = useState(null);
  const list = useMemo(() => billsWithStatus(state.bills, now), [state.bills, now]);
  const unpaid = list.filter((b) => !b.isPaid).reduce((s, b) => s + b.amount, 0);
  const paidCount = list.filter((b) => b.isPaid).length;
  const monthName = now.toLocaleDateString(undefined, { month: 'long' });
  const catById = useMemo(() => new Map(state.categories.map((c) => [c.id, c])), [state.categories]);

  const statusBadge = (b) => {
    if (b.isPaid) return <Badge tone="good" mono><Check size={11} strokeWidth={2.6} aria-hidden="true" /> Paid</Badge>;
    if (b.isOverdue) return <Badge tone="bad" mono>Overdue {-b.daysUntilDue}d</Badge>;
    if (b.daysUntilDue === 0) return <Badge tone="warn" mono>Due today</Badge>;
    if (b.isDueSoon) return <Badge tone="warn" mono>In {b.daysUntilDue}d</Badge>;
    return <Badge mono>{formatShortDate(b.dueDate)}</Badge>;
  };

  const dayTone = (b) => {
    if (b.isPaid) return 'bg-accent-soft text-accent-strong border-transparent';
    if (b.isOverdue) return 'bg-danger-soft text-danger border-transparent';
    if (b.daysUntilDue === 0 || b.isDueSoon) return 'bg-warn-soft text-warn border-transparent';
    return 'bg-surface-2 text-ink border-line';
  };

  return (
    <>
      <SummaryCard
        eyebrow={`Unpaid in ${monthName}`}
        value={money(Math.round(unpaid))}
        sub={`${paidCount} of ${list.length} paid`}
        action={<AddButton label="Bill" onClick={() => setEditing({})} />}
        footer={list.length > 0 ? (
          <div>
            <div className="flex items-center justify-between text-xs mb-2">
              <span className="text-muted">Monthly settlement</span>
              <span className="font-mono-num font-semibold text-ink">{Math.round((paidCount / list.length) * 100)}% complete</span>
            </div>
            <ProgressBar value={paidCount} max={list.length} tone="accent" height={6} />
          </div>
        ) : undefined}
      />

      {list.length === 0 ? (
        <Card>
          <EmptyState
            icon={<CalendarClock size={22} />}
            title="No bills yet"
            body="Add rent, utilities or loans with their due day and BudgetFlow will remind you each month."
          />
        </Card>
      ) : (
        <Card className="divide-y divide-[var(--border)] overflow-hidden">
          {list.map((b) => {
            const linked = b.categoryId ? catById.get(b.categoryId) : null;
            return (
              <div key={b.id} className="flex items-center gap-3 sm:gap-3.5 px-4 sm:px-5 py-3.5 min-h-[68px]">
                <span
                  className={cx('w-10 h-10 rounded-[13px] border flex flex-col items-center justify-center shrink-0 leading-none', dayTone(b))}
                  aria-hidden="true"
                >
                  <span className="font-mono-num text-[9px] uppercase opacity-75">Day</span>
                  <span className="font-mono-num text-[14px] font-bold mt-0.5">{b.dueDay}</span>
                </span>
                <button type="button" onClick={() => setEditing(b)} className="flex-1 min-w-0 text-left group">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className={cx('block text-[15px] font-medium tracking-[-0.01em] truncate group-hover:text-brand-strong transition', b.isPaid ? 'text-muted line-through decoration-1' : 'text-ink')}>
                      {b.name}
                    </span>
                    <span className={cx('sm:hidden num text-[14.5px] font-bold shrink-0', b.isPaid ? 'text-muted' : 'text-ink')}>
                      {money(b.amount)}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2 mt-1">
                    {statusBadge(b)}
                    {linked && <span className="text-[12px] text-subtle truncate">{linked.name}</span>}
                  </span>
                </button>
                <span className={cx('hidden sm:block num text-[15.5px] font-bold shrink-0 mr-1', b.isPaid ? 'text-muted' : 'text-ink')}>
                  {money(b.amount)}
                </span>
                {b.isPaid ? (
                  <IconButton label={`Mark ${b.name} unpaid`} size={38} onClick={() => actions.bills.markUnpaid(b.id)}>
                    <Undo2 size={17} />
                  </IconButton>
                ) : (
                  <Button size="sm" variant="soft" onClick={() => setPaying(b)}>Paid</Button>
                )}
              </div>
            );
          })}
        </Card>
      )}

      <PaySheet
        item={paying}
        onClose={() => setPaying(null)}
        onConfirm={(log) => {
          actions.bills.markPaid(paying.id, { log });
          notify(log ? `${paying.name} paid and logged` : `${paying.name} marked paid`);
          setPaying(null);
        }}
      />

      <BillEditor
        bill={editing}
        onClose={() => setEditing(null)}
        onSave={(data) => {
          if (editing?.id) actions.bills.update(editing.id, data);
          else actions.bills.add({ ...data, paid: false, lastPaidMonth: null });
          notify(editing?.id ? 'Bill updated' : 'Bill added');
          setEditing(null);
        }}
        onDelete={async () => {
          const ok = await ask({
            title: `Delete ${editing.name}?`,
            message: 'This removes the bill reminder.',
            confirmLabel: 'Delete',
            destructive: true
          });
          if (!ok) return;
          actions.bills.remove(editing.id);
          setEditing(null);
          notify('Bill deleted');
        }}
      />
    </>
  );
}

function PaySheet({ item, onClose, onConfirm }) {
  const { state } = useStore();
  const money = useMoney();
  const category = state.categories.find((c) => c.id === item?.categoryId);
  const [log, setLog] = useState(true);
  useEffect(() => { if (item) setLog(!!category); }, [item, category]);
  if (!item) return null;
  return (
    <Sheet
      open
      onClose={onClose}
      title={`Mark ${item.name} paid`}
      size="sm"
      footer={<Button className="w-full" onClick={() => onConfirm(log && !!category)}>Mark paid</Button>}
    >
      <div className="rounded-[16px] bg-surface-2/85 border border-line px-4 py-3 flex items-baseline justify-between gap-2">
        <span className="text-[13px] text-muted">{category ? category.name : 'Unlinked bill'}</span>
        <span className="font-serif-display text-[24px] font-semibold text-ink">{money(item.amount)}</span>
      </div>
      <div className="mt-4">
        {category ? (
          <Toggle
            checked={log}
            onChange={setLog}
            label="Also log as an expense"
            description={`Subtracts ${money(item.amount)} from ${category.name}.`}
          />
        ) : (
          <p className="text-[13.5px] text-subtle leading-relaxed">
            Link this to a budget (edit it) to log payments automatically.
          </p>
        )}
      </div>
    </Sheet>
  );
}

function BillEditor({ bill, onClose, onSave, onDelete }) {
  const money = useMoney();
  const categories = useSortedCategories();
  const [form, setForm] = useState({});
  const [error, setError] = useState('');
  useEffect(() => {
    if (!bill) return;
    setError('');
    setForm({
      name: bill.name || '',
      amount: bill.amount ? String(bill.amount) : '',
      dueDay: bill.dueDay ? String(bill.dueDay) : '',
      categoryId: bill.categoryId || ''
    });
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
    <Sheet
      open={!!bill}
      onClose={onClose}
      title={bill?.id ? 'Edit bill' : 'New bill'}
      footer={(
        <div className="flex gap-3">
          {bill?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete bill"><Trash2 size={18} /></Button>}
          <Button className="flex-1" onClick={save}>{bill?.id ? 'Save' : 'Add bill'}</Button>
        </div>
      )}
    >
      <form onSubmit={save} className="space-y-4">
        <Field label="Name">
          <TextInput value={form.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Hydro" data-autofocus maxLength={40} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount">
            <MoneyInput symbol={money.symbol} value={form.amount || ''} onChange={(e) => set({ amount: e.target.value })} placeholder="0" />
          </Field>
          <Field label="Due day of month">
            <TextInput inputMode="numeric" value={form.dueDay || ''} onChange={(e) => set({ dueDay: e.target.value.replace(/\D/g, '').slice(0, 2) })} placeholder="1–31" />
          </Field>
        </div>
        <div>
          <p className="text-[12.5px] font-medium text-muted mb-2">Paid from budget (optional)</p>
          <CategoryPicker
            categories={categories}
            value={form.categoryId}
            onChange={(categoryId) => set({ categoryId: categoryId === form.categoryId ? '' : categoryId })}
            showBalance={false}
          />
        </div>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

// ---------------- Subscriptions ----------------
function Subscriptions() {
  const { state, actions } = useStore();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const [editing, setEditing] = useState(null);
  const [paying, setPaying] = useState(null);
  const monthly = totalMonthlySubscriptions(state.subscriptions);
  const list = [...state.subscriptions].sort((a, b) => (b.active - a.active) || String(a.nextDue).localeCompare(String(b.nextDue)));
  const activeCount = list.filter((s) => s.active).length;
  const freqLabel = { weekly: '/wk', monthly: '/mo', yearly: '/yr' };
  const freqPill = { weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' };

  return (
    <>
      <SummaryCard
        eyebrow="Subscriptions per month"
        value={money(Math.round(monthly))}
        sub={`${money(Math.round(monthly * 12))} a year · ${activeCount} active`}
        action={<AddButton label="Subscription" onClick={() => setEditing({})} />}
      />

      {list.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Repeat size={22} />}
            title="No subscriptions"
            body="Track streaming, apps and memberships so renewals never surprise you."
          />
        </Card>
      ) : (
        <Card className="divide-y divide-[var(--border)] overflow-hidden">
          {list.map((s) => (
            <div key={s.id} className={cx('flex items-center gap-3 sm:gap-3.5 px-4 sm:px-5 py-3.5 min-h-[68px]', !s.active && 'opacity-60')}>
              <span
                className={cx(
                  'w-10 h-10 rounded-[13px] border flex items-center justify-center shrink-0',
                  s.active ? 'bg-brand-soft text-brand-strong border-transparent' : 'bg-surface-2 text-subtle border-line'
                )}
                aria-hidden="true"
              >
                <Repeat size={17} strokeWidth={2.05} />
              </span>
              <button type="button" onClick={() => setEditing(s)} className="flex-1 min-w-0 text-left group">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="block text-[15px] font-medium tracking-[-0.01em] text-ink truncate group-hover:text-brand-strong transition">
                    {s.name}
                  </span>
                  <span className="sm:hidden num text-[14.5px] font-bold text-ink shrink-0">
                    {money(s.amount)}<span className="font-mono-num text-[10.5px] font-normal text-subtle">{freqLabel[s.frequency] || '/mo'}</span>
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1">
                  <Badge tone={s.active ? 'neutral' : 'warn'} mono>
                    {s.active ? (freqPill[s.frequency] || 'Monthly') : 'Paused'}
                  </Badge>
                  <span className="font-mono-num text-[12px] text-muted truncate">
                    {s.active ? (s.nextDue ? `renews ${formatShortDate(`${s.nextDue}T12:00:00`)}` : 'no date') : 'renewal paused'}
                    {s.frequency !== 'monthly' && s.active ? ` · ≈${money(Math.round(subscriptionMonthly(s)))}/mo` : ''}
                  </span>
                </span>
              </button>
              <span className="hidden sm:block text-right shrink-0 mr-1">
                <span className="block num text-[15.5px] font-bold text-ink">{money(s.amount)}</span>
                <span className="block font-mono-num text-[10.5px] text-subtle">{freqLabel[s.frequency] || '/mo'}</span>
              </span>
              {s.active ? (
                <Button size="sm" variant="soft" onClick={() => setPaying(s)}>Paid</Button>
              ) : (
                <Button size="sm" variant="secondary" onClick={() => actions.subscriptions.toggle(s.id)}>Resume</Button>
              )}
            </div>
          ))}
        </Card>
      )}

      <PaySheet
        item={paying}
        onClose={() => setPaying(null)}
        onConfirm={(log) => {
          actions.subscriptions.markPaid(paying.id, { log });
          notify(`${paying.name} paid — next renewal moved forward`);
          setPaying(null);
        }}
      />

      <SubEditor
        sub={editing}
        onClose={() => setEditing(null)}
        onSave={(data) => {
          if (editing?.id) actions.subscriptions.update(editing.id, data);
          else actions.subscriptions.add({ ...data, active: true });
          notify(editing?.id ? 'Subscription updated' : 'Subscription added');
          setEditing(null);
        }}
        onToggle={() => { actions.subscriptions.toggle(editing.id); setEditing(null); }}
        onDelete={async () => {
          const ok = await ask({
            title: `Delete ${editing.name}?`,
            message: 'This removes the subscription.',
            confirmLabel: 'Delete',
            destructive: true
          });
          if (!ok) return;
          actions.subscriptions.remove(editing.id);
          setEditing(null);
          notify('Subscription deleted');
        }}
      />
    </>
  );
}

function SubEditor({ sub, onClose, onSave, onDelete, onToggle }) {
  const money = useMoney();
  const categories = useSortedCategories();
  const [form, setForm] = useState({});
  const [error, setError] = useState('');
  useEffect(() => {
    if (!sub) return;
    setError('');
    setForm({
      name: sub.name || '',
      amount: sub.amount ? String(sub.amount) : '',
      frequency: sub.frequency || 'monthly',
      nextDue: sub.nextDue || localDayKey(),
      categoryId: sub.categoryId || ''
    });
  }, [sub]);
  const set = (p) => { setForm((f) => ({ ...f, ...p })); setError(''); };
  const save = (e) => {
    e?.preventDefault();
    const amount = parseAmount(form.amount);
    if (!form.name.trim()) return setError('Name the subscription.');
    if (!(amount > 0)) return setError('Enter the price.');
    onSave({
      name: form.name.trim(),
      amount: roundMoney(amount),
      frequency: form.frequency,
      nextDue: form.nextDue || localDayKey(),
      categoryId: form.categoryId || '',
      icon: 'credit-card'
    });
    return undefined;
  };
  return (
    <Sheet
      open={!!sub}
      onClose={onClose}
      title={sub?.id ? 'Edit subscription' : 'New subscription'}
      footer={(
        <div className="flex gap-3">
          {sub?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete subscription"><Trash2 size={18} /></Button>}
          {sub?.id && <Button variant="secondary" onClick={onToggle}>{sub.active ? 'Pause' : 'Resume'}</Button>}
          <Button className="flex-1" onClick={save}>{sub?.id ? 'Save' : 'Add'}</Button>
        </div>
      )}
    >
      <form onSubmit={save} className="space-y-4">
        <Field label="Name">
          <TextInput value={form.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Netflix" data-autofocus maxLength={40} />
        </Field>
        <Segmented
          ariaLabel="Billing"
          value={form.frequency}
          onChange={(frequency) => set({ frequency })}
          options={[{ value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }]}
        />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Price">
            <MoneyInput symbol={money.symbol} value={form.amount || ''} onChange={(e) => set({ amount: e.target.value })} placeholder="0" />
          </Field>
          <Field label="Next renewal">
            <TextInput type="date" value={form.nextDue || ''} onChange={(e) => set({ nextDue: e.target.value })} />
          </Field>
        </div>
        <div>
          <p className="text-[12.5px] font-medium text-muted mb-2">Paid from budget (optional)</p>
          <CategoryPicker
            categories={categories}
            value={form.categoryId}
            onChange={(categoryId) => set({ categoryId: categoryId === form.categoryId ? '' : categoryId })}
            showBalance={false}
          />
        </div>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

// ---------------- Net worth ----------------
function NetWorth() {
  const { state, actions } = useStore();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const [editing, setEditing] = useState(null);
  const assets = state.netWorth.filter((i) => i.type === 'asset');
  const debts = state.netWorth.filter((i) => i.type === 'liability');
  const totalA = assets.reduce((s, i) => s + i.amount, 0);
  const totalL = debts.reduce((s, i) => s + i.amount, 0);
  const net = totalA - totalL;
  const gross = totalA + totalL;
  const assetShare = gross > 0 ? (totalA / gross) * 100 : 0;
  const debtShare = gross > 0 ? (totalL / gross) * 100 : 0;

  const renderColumn = (title, items, total, tone, dotColor, emptyLabel, type) => (
    <section className="min-w-0">
      <div className="flex items-baseline justify-between px-1 mb-2.5">
        <span className="inline-flex items-center gap-2">
          <span className="w-2 h-2 rounded-full" style={{ background: dotColor }} aria-hidden="true" />
          <Eyebrow as="span">{title}</Eyebrow>
        </span>
        <span className={cx('num text-[15px] font-bold', tone)}>{money(Math.round(total))}</span>
      </div>
      {items.length > 0 ? (
        <Card className="divide-y divide-[var(--border)] overflow-hidden">
          {items.map((i) => (
            <button
              key={i.id}
              type="button"
              onClick={() => setEditing(i)}
              className="w-full flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 min-h-[58px] text-left hover:bg-surface-2/80 transition"
            >
              <span className="text-[15px] font-medium tracking-[-0.01em] text-ink truncate">{i.name}</span>
              <span className="num text-[15.5px] font-bold text-ink shrink-0">{money(i.amount)}</span>
            </button>
          ))}
        </Card>
      ) : (
        <button
          type="button"
          onClick={() => setEditing({ type })}
          className="press w-full rounded-[22px] border border-dashed border-line-strong bg-surface/60 hover:bg-surface-2/70 px-4 py-7 text-center transition"
        >
          <span className="block text-sm font-medium text-muted">{emptyLabel}</span>
          <span className="inline-flex items-center gap-1 font-mono-num text-xs text-brand-strong mt-1">
            <Plus size={12} aria-hidden="true" /> Add {type === 'asset' ? 'asset' : 'debt'}
          </span>
        </button>
      )}
    </section>
  );

  return (
    <>
      <SummaryCard
        eyebrow="Net worth"
        value={money(Math.round(net))}
        valueTone={net < 0 ? 'bad' : totalA > 0 ? 'good' : undefined}
        sub={state.netWorth.length ? `${money(Math.round(totalA))} assets · ${money(Math.round(totalL))} debts` : 'Add accounts, savings and debts'}
        action={<AddButton label="Item" onClick={() => setEditing({ type: 'asset' })} />}
        footer={state.netWorth.length > 0 && gross > 0 ? (
          <div>
            <div className="flex h-2.5 rounded-full overflow-hidden gap-[2px] bg-surface-3" aria-hidden="true">
              {totalA > 0 && <div className="h-full bg-accent anim-grow" style={{ width: `${assetShare}%`, minWidth: 4 }} />}
              {totalL > 0 && <div className="h-full bg-danger anim-grow" style={{ width: `${debtShare}%`, minWidth: 4 }} />}
            </div>
            <div className="flex items-center justify-between gap-2 mt-2.5 text-xs">
              <span className="inline-flex items-center gap-1.5 text-muted">
                <span className="w-2 h-2 rounded-full bg-accent" aria-hidden="true" />
                Assets <b className="font-mono-num text-accent-strong">{Math.round(assetShare)}%</b>
              </span>
              <span className="inline-flex items-center gap-1.5 text-muted">
                <span className="w-2 h-2 rounded-full bg-danger" aria-hidden="true" />
                Debts <b className="font-mono-num text-danger">{Math.round(debtShare)}%</b>
              </span>
            </div>
          </div>
        ) : undefined}
      />

      {state.netWorth.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Landmark size={22} />}
            title="Nothing tracked yet"
            body="Add bank accounts, investments and loans to see your net worth in one number."
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
          {renderColumn('Assets', assets, totalA, 'text-accent-strong', 'var(--accent)', 'No assets listed', 'asset')}
          {renderColumn('Debts', debts, totalL, 'text-danger', 'var(--danger)', 'No debts listed', 'liability')}
        </div>
      )}

      <NetWorthEditor
        item={editing}
        onClose={() => setEditing(null)}
        onSave={(data) => {
          if (editing?.id) actions.netWorth.update(editing.id, data);
          else actions.netWorth.add({ ...data, icon: 'landmark' });
          notify(editing?.id ? 'Updated' : 'Added');
          setEditing(null);
        }}
        onDelete={async () => {
          const ok = await ask({ title: `Delete ${editing.name}?`, confirmLabel: 'Delete', destructive: true });
          if (!ok) return;
          actions.netWorth.remove(editing.id);
          setEditing(null);
        }}
      />
    </>
  );
}

function NetWorthEditor({ item, onClose, onSave, onDelete }) {
  const money = useMoney();
  const [form, setForm] = useState({});
  const [error, setError] = useState('');
  useEffect(() => {
    if (!item) return;
    setError('');
    setForm({
      name: item.name || '',
      amount: item.amount !== undefined ? String(item.amount) : '',
      type: item.type || 'asset'
    });
  }, [item]);
  const set = (p) => { setForm((f) => ({ ...f, ...p })); setError(''); };
  const save = (e) => {
    e?.preventDefault();
    const amount = parseAmount(form.amount);
    if (!form.name.trim()) return setError('Add a name.');
    if (!Number.isFinite(amount) || amount < 0) return setError('Enter the current value.');
    onSave({ name: form.name.trim(), amount: roundMoney(amount), type: form.type });
    return undefined;
  };
  return (
    <Sheet
      open={!!item}
      onClose={onClose}
      title={item?.id ? 'Edit item' : 'New item'}
      footer={(
        <div className="flex gap-3">
          {item?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete item"><Trash2 size={18} /></Button>}
          <Button className="flex-1" onClick={save}>Save</Button>
        </div>
      )}
    >
      <form onSubmit={save} className="space-y-4">
        <Segmented
          ariaLabel="Kind"
          value={form.type}
          onChange={(type) => set({ type })}
          options={[{ value: 'asset', label: 'Asset' }, { value: 'liability', label: 'Debt' }]}
        />
        <Field label="Name">
          <TextInput
            value={form.name || ''}
            onChange={(e) => set({ name: e.target.value })}
            placeholder={form.type === 'asset' ? 'e.g. Savings account' : 'e.g. Student loan'}
            data-autofocus
            maxLength={40}
          />
        </Field>
        <Field label="Current value">
          <MoneyInput symbol={money.symbol} value={form.amount || ''} onChange={(e) => set({ amount: e.target.value })} placeholder="0" />
        </Field>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

// ---------------- Wishlist ----------------
const PRIORITY = {
  high: { label: 'High', tone: 'bad' },
  medium: { label: 'Medium', tone: 'warn' },
  low: { label: 'Low', tone: 'neutral' }
};

function Wishlist() {
  const { state, actions, now } = useStore();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const [editing, setEditing] = useState(null);
  const safe = useMemo(() => overview({ ...state, now }).safeToSpend, [state, now]);
  const order = { high: 0, medium: 1, low: 2 };
  const list = [...state.wishlist].sort((a, b) => (a.purchased - b.purchased) || (order[a.priority] ?? 1) - (order[b.priority] ?? 1));
  const openItems = list.filter((w) => !w.purchased);
  const open = openItems.reduce((s, w) => s + w.price, 0);
  const affordableCount = openItems.filter((w) => w.price <= safe).length;
  const boughtCount = list.length - openItems.length;

  return (
    <>
      <SummaryCard
        eyebrow="Wishlist total"
        value={money(Math.round(open))}
        sub={`${money(Math.round(safe))} safe to spend right now`}
        action={<AddButton label="Wish" onClick={() => setEditing({})} />}
        footer={list.length > 0 ? (
          <div className="flex items-center justify-between gap-2 text-xs font-mono-num">
            <span className="inline-flex items-center gap-1.5 text-accent-strong">
              <Sparkles size={12} aria-hidden="true" />
              {affordableCount} affordable now
            </span>
            <span className="text-subtle">{boughtCount} purchased</span>
          </div>
        ) : undefined}
      />

      {list.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Star size={22} />}
            title="Wishlist is empty"
            body="Park things you want here and buy them when your budget says it's safe."
          />
        </Card>
      ) : (
        <Card className="divide-y divide-[var(--border)] overflow-hidden">
          {list.map((w) => {
            const affordable = w.price <= safe;
            return (
              <div key={w.id} className={cx('flex items-center gap-3.5 px-4 sm:px-5 py-3.5 min-h-[68px]', w.purchased && 'opacity-55')}>
                <button
                  type="button"
                  onClick={() => actions.wishlist.togglePurchased(w.id)}
                  aria-label={w.purchased ? `Mark ${w.name} not bought` : `Mark ${w.name} bought`}
                  className={cx(
                    'press w-7 h-7 rounded-full border-2 inline-flex items-center justify-center shrink-0 transition',
                    w.purchased ? 'bg-accent border-accent text-accent-fg' : 'border-line-strong hover:border-brand bg-surface'
                  )}
                >
                  {w.purchased && <Check size={14} strokeWidth={3} aria-hidden="true" />}
                </button>
                <button type="button" onClick={() => setEditing(w)} className="flex-1 min-w-0 text-left group">
                  <span className={cx('block text-[15px] font-medium tracking-[-0.01em] truncate group-hover:text-brand-strong transition', w.purchased ? 'text-muted line-through decoration-1' : 'text-ink')}>
                    {w.name}
                  </span>
                  <span className="flex flex-wrap items-center gap-2 mt-1">
                    <Badge tone={PRIORITY[w.priority]?.tone || 'neutral'}>{PRIORITY[w.priority]?.label || 'Medium'}</Badge>
                    {!w.purchased && (
                      <span className={cx('inline-flex items-center gap-1.5 text-[12px] font-medium', affordable ? 'text-accent-strong' : 'text-subtle')}>
                        <span className={cx('w-1.5 h-1.5 rounded-full', affordable ? 'bg-accent' : 'bg-line-strong')} aria-hidden="true" />
                        {affordable ? 'Affordable now' : 'Not yet'}
                      </span>
                    )}
                  </span>
                </button>
                {w.url && /^https?:\/\//i.test(w.url) && (
                  <a
                    href={w.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open link for ${w.name}`}
                    className="press w-9 h-9 rounded-[12px] bg-surface-2 border border-line inline-flex items-center justify-center text-muted hover:text-ink hover:border-line-strong shrink-0 transition"
                  >
                    <ExternalLink size={16} aria-hidden="true" />
                  </a>
                )}
                <span className="num text-[15.5px] font-bold text-ink shrink-0">{money(w.price)}</span>
              </div>
            );
          })}
        </Card>
      )}

      <WishEditor
        item={editing}
        onClose={() => setEditing(null)}
        onSave={(data) => {
          if (editing?.id) actions.wishlist.update(editing.id, data);
          else actions.wishlist.add({ ...data, purchased: false });
          notify(editing?.id ? 'Updated' : `“${data.name}” added`);
          setEditing(null);
        }}
        onDelete={async () => {
          const ok = await ask({ title: `Delete ${editing.name}?`, confirmLabel: 'Delete', destructive: true });
          if (!ok) return;
          actions.wishlist.remove(editing.id);
          setEditing(null);
        }}
      />
    </>
  );
}

function WishEditor({ item, onClose, onSave, onDelete }) {
  const money = useMoney();
  const [form, setForm] = useState({});
  const [error, setError] = useState('');
  useEffect(() => {
    if (!item) return;
    setError('');
    setForm({
      name: item.name || '',
      price: item.price !== undefined ? String(item.price) : '',
      priority: item.priority || 'medium',
      url: item.url || ''
    });
  }, [item]);
  const set = (p) => { setForm((f) => ({ ...f, ...p })); setError(''); };
  const save = (e) => {
    e?.preventDefault();
    const price = parseAmount(form.price);
    if (!form.name.trim()) return setError('What do you want?');
    if (!Number.isFinite(price) || price < 0) return setError('Enter a price.');
    const url = form.url.trim();
    onSave({
      name: form.name.trim(),
      price: roundMoney(price),
      priority: form.priority,
      url: url && !/^https?:\/\//i.test(url) ? `https://${url}` : url
    });
    return undefined;
  };
  return (
    <Sheet
      open={!!item}
      onClose={onClose}
      title={item?.id ? 'Edit wish' : 'New wish'}
      footer={(
        <div className="flex gap-3">
          {item?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete wish"><Trash2 size={18} /></Button>}
          <Button className="flex-1" onClick={save}>Save</Button>
        </div>
      )}
    >
      <form onSubmit={save} className="space-y-4">
        <Field label="Item">
          <TextInput value={form.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Running shoes" data-autofocus maxLength={60} />
        </Field>
        <Field label="Price">
          <MoneyInput symbol={money.symbol} value={form.price || ''} onChange={(e) => set({ price: e.target.value })} placeholder="0" />
        </Field>
        <Segmented
          ariaLabel="Priority"
          value={form.priority}
          onChange={(priority) => set({ priority })}
          options={[{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]}
        />
        <Field label="Link (optional)">
          <TextInput type="url" inputMode="url" value={form.url || ''} onChange={(e) => set({ url: e.target.value })} placeholder="https://" />
        </Field>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}
