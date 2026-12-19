import { memo, useEffect, useMemo, useState } from 'react';
import { Plus, Target, CalendarClock, Repeat, Landmark, Star, Check, ExternalLink, Pencil, Trash2, Undo2, ArrowDownToLine, ArrowUpFromLine, History, ChevronDown, ChevronRight } from 'lucide-react';
import { useStoreActions, useStoreDay, useStoreState } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { useFeedback } from '../ui/feedback.jsx';
import { parseAmount, roundMoney } from '../lib/money.js';
import { localDayKey, formatShortDate, dateFromDayKey } from '../lib/dates.js';
import { billsWithStatus, totalMonthlySubscriptions, subscriptionMonthly, goalPlan, overview } from '../lib/analytics.js';
import { Card, Button, Sheet, Field, TextInput, MoneyInput, Segmented, Toggle, Badge, EmptyState, IconButton, Chip, Ring, cx } from '../ui/primitives.jsx';
import { CatIcon, GOAL_ICON_CHOICES, PALETTE, PALETTE_CHOICES } from '../ui/icons.jsx';
import { CategoryPicker, useCategoryMap, useMoney, useSortedCategories } from './shared.jsx';

const monthLongFmt = new Intl.DateTimeFormat(undefined, { month: 'long' });

const SECTIONS = [
  { id: 'goals', label: 'Goals', Icon: Target },
  { id: 'bills', label: 'Bills', Icon: CalendarClock },
  { id: 'subs', label: 'Subscriptions', Icon: Repeat },
  { id: 'worth', label: 'Net worth', Icon: Landmark },
  { id: 'wish', label: 'Wishlist', Icon: Star }
];

const goalColor = (g) => PALETTE[g.color] || (typeof g.color === 'string' && g.color.startsWith('#') ? g.color : PALETTE.emerald);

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
    bills: billList.filter((b) => !b.isPaid).length,
    subs: state.subscriptions.filter((s) => s.active).length,
    worth: state.netWorth.length,
    wish: state.wishlist.filter((w) => !w.purchased).length
  }), [state.goals.length, billList, state.subscriptions, state.netWorth.length, state.wishlist]);
  return (
    <div className="space-y-5 pt-1">
      <div className="overflow-x-auto no-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0 py-1">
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
                  'press h-9 px-3.5 rounded-full inline-flex items-center gap-1.5 text-[13.5px] font-semibold whitespace-nowrap shrink-0 transition',
                  active ? 'glass-btn-primary' : 'border border-transparent text-muted hover:text-ink'
                )}
              >
                <s.Icon size={15} />
                {s.label}
                {count > 0 && (
                  <span
                    aria-hidden="true"
                    className={cx(
                      'min-w-[18px] h-[18px] px-1 rounded-full text-[10.5px] font-semibold inline-flex items-center justify-center tabular',
                      active
                        ? 'bg-white/22 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.34)]'
                        : urgent
                          ? 'glass-badge-warn'
                          : 'glass-chip text-muted'
                    )}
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
      {section === 'bills' && <Bills />}
      {section === 'subs' && <Subscriptions />}
      {section === 'worth' && <NetWorth />}
      {section === 'wish' && <Wishlist />}
    </div>
  );
}

const SummaryCard = memo(function SummaryCard({ label, value, sub, action, ring, footer }) {
  return (
    <section className="bg-hero hero-shine rounded-[26px] p-5 sm:p-6 contain-card">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          {ring}
          <div className="min-w-0">
            <p className="text-[12.5px] font-medium text-hero-muted">{label}</p>
            <p className="num text-[34px] leading-[1.06] font-extrabold text-hero-fg mt-1 truncate">{value}</p>
            {sub && <p className="text-[13px] text-hero-muted mt-1 truncate">{sub}</p>}
          </div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {footer}
    </section>
  );
});

const AddButton = ({ onClick, label }) => <Button size="sm" onClick={onClick}><Plus size={16} /> {label}</Button>;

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
          <div className="shrink-0 rounded-full p-1 glass-ring-well">
            <Ring value={saved} max={target} size={64} stroke={5.5} color="var(--accent)" track="var(--hero-track)" label={`${totalPct}% of total goals saved`}>
              <span className="num text-[14px] font-bold text-hero-fg">{totalPct}%</span>
            </Ring>
          </div>
        )}
        action={<AddButton label="Goal" onClick={() => setEditing({})} />}
      />
      {state.goals.length === 0 ? (
        <Card><EmptyState icon={<Target size={22} />} title="No goals yet" body="Saving for a trip, a laptop or a rainy-day fund? Add a goal and log deposits as you go." /></Card>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2">
          {state.goals.map((g) => {
            const color = goalColor(g);
            const pct = g.target > 0 ? Math.min(100, (g.saved / g.target) * 100) : 0;
            const remaining = Math.max(0, roundMoney(g.target - g.saved));
            const plan = goalPlan(g, dayDate);
            const done = g.saved >= g.target && g.target > 0;
            const deposits = g.deposits || [];
            const historyExpanded = openHistory === g.id;
            return (
              <Card key={g.id} className="p-4 sm:p-5 contain-card flex flex-col justify-between">
                <div>
                  <div className="flex items-start gap-3.5">
                    <Ring value={g.saved} max={g.target || 1} size={54} stroke={5} color={color} track={`color-mix(in srgb, ${color} 18%, var(--glass-track))`}>
                      <span style={{ color }}><CatIcon name={g.icon} size={21} /></span>
                    </Ring>
                    <div className="flex-1 min-w-0 pt-0.5">
                      <p className="font-display text-[15.5px] font-bold text-ink truncate">{g.name}</p>
                      <p className="text-[13.5px] text-muted tabular mt-0.5">{money(g.saved)} of {money(g.target)}</p>
                      <p className="text-xs text-subtle mt-1 tabular">
                        {done ? 'Goal reached 🎉' : `${Math.round(pct)}% · ${money(remaining)} to go`}
                        {!done && plan.perWeek !== null ? ` · ${money(Math.ceil(plan.perWeek))}/wk by ${formatShortDate(`${g.deadline}T12:00:00`)}` : ''}
                      </p>
                    </div>
                    <IconButton label={`Edit ${g.name}`} size={36} onClick={() => setEditing(g)}><Pencil size={15} /></IconButton>
                  </div>
                </div>
                <div>
                  <div className="grid grid-cols-2 gap-2 mt-4">
                    <Button size="sm" variant="secondary" onClick={() => setMoving({ goal: g, dir: 'out' })} disabled={g.saved <= 0}><ArrowUpFromLine size={15} /> Withdraw</Button>
                    <Button size="sm" variant="soft" onClick={() => setMoving({ goal: g, dir: 'in' })}><ArrowDownToLine size={15} /> Deposit</Button>
                  </div>
                  {deposits.length > 0 && (
                    <div className="mt-3 pt-2.5 border-t border-[var(--glass-divider)]">
                      <button
                        type="button"
                        onClick={() => setOpenHistory((cur) => (cur === g.id ? null : g.id))}
                        aria-expanded={historyExpanded}
                        className="w-full flex items-center justify-between text-xs font-medium text-muted hover:text-ink transition"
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
              </Card>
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
              className={cx('press h-11 rounded-2xl flex items-center justify-center transition', form.icon === n ? 'border border-transparent' : 'glass-tile text-muted hover:text-ink')}
              style={form.icon === n ? { background: `color-mix(in srgb, ${color} 16%, transparent)`, color, boxShadow: `var(--glass-icon-rim), inset 0 0 0 1.5px ${color}` } : undefined}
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
      <form onSubmit={submit} className="space-y-3">
        <MoneyInput symbol={money.symbol} value={value} onChange={(e) => { setValue(e.target.value); setError(''); }} placeholder="0.00" aria-label="Amount" data-autofocus inputClassName="h-14 text-2xl font-semibold" />
        <div className="flex flex-wrap gap-2">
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
      <SummaryCard label={`Unpaid in ${monthName}`} value={money(Math.round(unpaid))} sub={`${paidCount} of ${list.length} paid`} action={<AddButton label="Bill" onClick={() => setEditing({})} />} />
      {list.length === 0 ? (
        <Card><EmptyState icon={<CalendarClock size={22} />} title="No bills yet" body="Add rent, utilities or loans with their due day and BudgetFlow will remind you each month." /></Card>
      ) : (
        <Card className="divide-y divide-[var(--glass-divider)] overflow-hidden">
          {list.map((b) => {
            const cat = catMap.get(b.categoryId);
            return (
              <div key={b.id} className="flex items-center gap-3 px-4 py-3 min-h-[64px] hover:bg-[var(--glass-hover)] transition">
                <button type="button" onClick={() => setEditing(b)} className="flex-1 min-w-0 text-left">
                  <span className={cx('block text-[15px] font-medium truncate', b.isPaid && 'text-muted line-through decoration-1')}>{b.name}</span>
                  <span className="flex items-center flex-wrap gap-x-2 gap-y-1 mt-1">
                    {status(b)}
                    <span className="text-[13px] text-muted tabular">{money(b.amount)}</span>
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
        <Field label="Amount paid" hint={effectiveAmount !== item.amount ? `Usual amount: ${money(item.amount)}` : undefined}>
          <MoneyInput symbol={money.symbol} value={amountStr} onChange={(e) => setAmountStr(e.target.value)} placeholder={String(item.amount || 0)} inputClassName="text-lg font-semibold" />
        </Field>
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
  const freqLabel = { weekly: '/wk', monthly: '/mo', yearly: '/yr' };

  return (
    <>
      <SummaryCard label="Subscriptions per month" value={money(Math.round(monthly))} sub={`${money(Math.round(monthly * 12))} a year`} action={<AddButton label="Subscription" onClick={() => setEditing({})} />} />
      {list.length === 0 ? (
        <Card><EmptyState icon={<Repeat size={22} />} title="No subscriptions" body="Track streaming, apps and memberships so renewals never surprise you." /></Card>
      ) : (
        <Card className="divide-y divide-[var(--glass-divider)] overflow-hidden">
          {list.map((s) => (
            <div key={s.id} className={cx('flex items-center gap-3 px-4 py-3 min-h-[64px] hover:bg-[var(--glass-hover)] transition', !s.active && 'opacity-55')}>
              <button type="button" onClick={() => setEditing(s)} className="flex-1 min-w-0 text-left">
                <span className="block text-[15px] font-medium truncate">{s.name}</span>
                <span className="block text-[13px] text-muted tabular mt-0.5 truncate">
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
          ))}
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
  const debtRatio = gross > 0 ? totalL / gross : 0;
  const assetPct = gross > 0 ? Math.round(assetRatio * 100) : 0;

  const group = (title, items, total, tone) => items.length > 0 && (
    <section className="contain-card">
      <div className="flex justify-between px-1 mb-2 text-[13px] font-semibold uppercase tracking-wide text-subtle"><span>{title}</span><span className={cx('tabular', tone)}>{money(Math.round(total))}</span></div>
      <Card className="divide-y divide-[var(--glass-divider)] overflow-hidden">
        {items.map((i) => (
          <button key={i.id} type="button" onClick={() => setEditing(i)} className="w-full flex items-center justify-between gap-3 px-4 py-3 min-h-[56px] text-left hover:bg-[var(--glass-hover)] transition">
            <span className="text-[15px] font-medium truncate">{i.name}</span>
            <span className="text-[15px] font-semibold tabular">{money(i.amount)}</span>
          </button>
        ))}
      </Card>
    </section>
  );

  return (
    <>
      <SummaryCard
        label="Net worth"
        value={money(Math.round(totalA - totalL))}
        sub={state.netWorth.length ? `${money(Math.round(totalA))} assets · ${money(Math.round(totalL))} debts` : 'Add accounts, savings and debts'}
        action={<AddButton label="Item" onClick={() => setEditing({ type: 'asset' })} />}
        footer={gross > 0 && (
          <div className="mt-4 pt-3.5 border-t border-[var(--glass-divider)]">
            <div className="relative h-2.5 rounded-full glass-well overflow-hidden" aria-hidden="true">
              {totalA > 0 && (
                <div
                  className="absolute inset-y-0 left-0 w-full bg-accent rounded-full origin-left transition-transform duration-300 ease-out shadow-[inset_0_1px_0_rgba(255,255,255,0.40)]"
                  style={{ transform: `scaleX(${assetRatio})` }}
                />
              )}
              {totalL > 0 && (
                <div
                  className="absolute inset-y-0 right-0 w-full bg-danger rounded-full origin-right transition-transform duration-300 ease-out shadow-[inset_0_1px_0_rgba(255,255,255,0.40)]"
                  style={{ transform: `scaleX(${debtRatio})` }}
                />
              )}
              {totalA > 0 && totalL > 0 && (
                <div className="absolute inset-y-0 w-0.5 bg-bg/85 -translate-x-1/2" style={{ left: `${assetRatio * 100}%` }} />
              )}
            </div>
            <div className="flex items-center justify-between text-xs text-muted mt-2 tabular">
              <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-accent" />Assets {assetPct}%</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-danger" />Debts {100 - assetPct}%</span>
            </div>
          </div>
        )}
      />
      {state.netWorth.length === 0 ? (
        <Card><EmptyState icon={<Landmark size={22} />} title="Nothing tracked yet" body="Add bank accounts, investments and loans to see your net worth in one number." /></Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
          {group('Assets', assets, totalA, 'text-accent-strong')}
          {group('Debts', debts, totalL, 'text-danger')}
        </div>
      )}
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
    type: item?.type || 'asset'
  }));
  const [error, setError] = useState('');
  useEffect(() => {
    if (!item) return;
    setError('');
    setForm({ name: item.name || '', amount: item.amount !== undefined ? String(item.amount) : '', type: item.type || 'asset' });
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
    <Sheet open={!!item} onClose={onClose} title={item?.id ? 'Edit item' : 'New item'}
      footer={<div className="flex gap-3">{item?.id && <Button variant="danger-soft" onClick={onDelete} aria-label="Delete item"><Trash2 size={18} /></Button>}<Button className="flex-1" onClick={save}>Save</Button></div>}>
      <form onSubmit={save} className="space-y-4">
        <Segmented ariaLabel="Kind" value={form.type} onChange={(type) => set({ type })} options={[{ value: 'asset', label: 'Asset' }, { value: 'liability', label: 'Debt' }]} />
        <Field label="Name"><TextInput value={form.name || ''} onChange={(e) => set({ name: e.target.value })} placeholder={form.type === 'asset' ? 'e.g. Savings account' : 'e.g. Student loan'} data-autofocus maxLength={40} /></Field>
        <Field label="Current value"><MoneyInput symbol={money.symbol} value={form.amount || ''} onChange={(e) => set({ amount: e.target.value })} placeholder="0" /></Field>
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
      <SummaryCard label="Wishlist total" value={money(Math.round(open))} sub={`${money(Math.round(safe))} safe to spend right now`} action={<AddButton label="Wish" onClick={() => setEditing({})} />} />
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
                    'press w-7 h-7 rounded-full inline-flex items-center justify-center shrink-0 transition',
                    w.purchased
                      ? 'bg-accent border border-accent text-accent-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.42),0_4px_10px_-3px_rgba(12,159,110,0.45)]'
                      : 'glass-well border-[1.5px] border-line-strong hover:border-brand'
                  )}
                >
                  {w.purchased && <Check size={15} strokeWidth={3} />}
                </button>
                <button type="button" onClick={() => setEditing(w)} className="flex-1 min-w-0 text-left">
                  <span className={cx('block text-[15px] font-medium truncate', w.purchased && 'line-through decoration-1')}>{w.name}</span>
                  <span className="flex items-center gap-2 mt-1">
                    <Badge tone={PRIORITY[w.priority]?.tone || 'neutral'}>{PRIORITY[w.priority]?.label || 'Medium'}</Badge>
                    {!w.purchased && (
                      <span className={cx('text-xs tabular', affordable ? 'text-accent-strong' : 'text-subtle')}>
                        {affordable ? 'Affordable now' : `Need ${money(Math.ceil(w.price - safe))} more`}
                      </span>
                    )}
                  </span>
                </button>
                {w.url && /^https?:\/\//i.test(w.url) && (
                  <a href={w.url} target="_blank" rel="noopener noreferrer" aria-label={`Open link for ${w.name}`} className="press w-10 h-10 rounded-full inline-flex items-center justify-center glass-btn-ghost transition"><ExternalLink size={17} /></a>
                )}
                <span className="text-[15px] font-semibold tabular">{money(w.price)}</span>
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
