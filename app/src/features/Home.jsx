import { useMemo, useState } from 'react';
import {
  Minus, Plus, Flame, Trophy, ChevronRight, CalendarClock, Wallet, Pin, PinOff,
  Pencil, ArrowLeftRight, Upload, ArrowDownLeft, ArrowUpRight, Repeat
} from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { overview, billsWithStatus, upcomingSubscriptions, cashFlow } from '../lib/analytics.js';
import { isSpending } from '../lib/transactions.js';
import { sameMonth, formatShortDate } from '../lib/dates.js';
import { formatMoneyCompact } from '../lib/money.js';
import { Card, Button, SectionHeader, Badge, EmptyState, Sheet, Ring, cx } from '../ui/primitives.jsx';
import { CatIcon, tintFor } from '../ui/icons.jsx';
import { CategoryBadge, TxRow, useMoney, useSortedCategories, StatTile } from './shared.jsx';
import CategoryEditor from './CategoryEditor.jsx';

const ACHIEVEMENTS = {
  '7day': '7-day streak',
  '30day': '30-day streak',
  no_overdraft: 'No overdraft'
};

const LinkButton = ({ onClick, children }) => (
  <button
    type="button"
    className="text-[13.5px] font-semibold text-brand hover:text-brand-strong h-8 px-2 -mr-2 rounded-[10px] hover:bg-brand-soft/60 inline-flex items-center gap-0.5 transition"
    onClick={onClick}
  >
    {children} <ChevronRight size={15} />
  </button>
);

export default function Home() {
  const { state, now } = useStore();
  const nav = useNav();
  const categories = useSortedCategories();
  const [detail, setDetail] = useState(null);
  const o = useMemo(() => overview({ ...state, now }), [state, now]);
  const flow = useMemo(() => cashFlow(state.transactions, now), [state.transactions, now]);

  const recent = useMemo(() => state.transactions.filter((t) => t.type !== 'system').slice(0, 5), [state.transactions]);
  const dueBills = useMemo(() => billsWithStatus(state.bills, now).filter((b) => b.isOverdue || b.isDueSoon), [state.bills, now]);
  const dueSubs = useMemo(() => upcomingSubscriptions(state.subscriptions, now, 7), [state.subscriptions, now]);

  return (
    <div className="space-y-7 pt-1 stagger">
      {/* Composed 12-column upper band on desktop, calm stacked rhythm on mobile */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-5 lg:items-stretch">
        <div className="lg:col-span-7 min-w-0 flex">
          <Hero o={o} streak={state.streak.count} />
        </div>
        <div className="lg:col-span-5 min-w-0 h-full flex flex-col gap-4">
          <QuickActions />
          <MonthStrip flow={flow} now={now} onOpen={() => nav.go('insights')} />
        </div>
      </div>

      {(dueBills.length > 0 || dueSubs.length > 0) && (
        <section>
          <SectionHeader eyebrow="Schedule" title="Coming up" action={<LinkButton onClick={() => nav.go('plan')}>Plan</LinkButton>} />
          <div className="flex gap-3 overflow-x-auto no-scrollbar -mx-4 px-4 sm:-mx-6 sm:px-6 lg:mx-0 lg:px-0 pb-1 snap-x">
            {dueBills.map((b) => (
              <DueCard
                key={`b${b.id}`}
                onClick={() => nav.go('plan')}
                tone={b.isOverdue ? 'danger' : 'warn'}
                icon={<CalendarClock size={17} />}
                name={b.name}
                when={b.isOverdue ? `Overdue ${-b.daysUntilDue}d` : b.daysUntilDue === 0 ? 'Due today' : `Due in ${b.daysUntilDue}d`}
                amount={b.amount}
              />
            ))}
            {dueSubs.map((s) => (
              <DueCard
                key={`s${s.id}`}
                onClick={() => nav.go('plan')}
                tone="info"
                icon={<Repeat size={17} />}
                name={s.name}
                when={`Renews ${formatShortDate(`${s.nextDue}T12:00:00`)}`}
                amount={s.amount}
              />
            ))}
          </div>
        </section>
      )}

      <section>
        <SectionHeader eyebrow="Envelopes" title="Budgets" action={<LinkButton onClick={() => nav.go('settings')}>Manage</LinkButton>} />
        {categories.length === 0 ? (
          <Card>
            <EmptyState
              icon={<Wallet size={22} />}
              title="No budgets yet"
              body="Create a budget to start tracking."
              action={<Button size="sm" onClick={() => nav.go('settings')}>Add a budget</Button>}
            />
          </Card>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {categories.map((c) => (
              <BudgetTile
                key={c.id}
                category={c}
                onOpen={() => setDetail(c.id)}
                onQuickSpend={() => nav.openAdd({ type: 'expense', categoryId: c.id })}
              />
            ))}
          </div>
        )}
      </section>

      <section>
        <SectionHeader eyebrow="Ledger" title="Recent" action={<LinkButton onClick={() => nav.go('activity')}>See all</LinkButton>} />
        <Card className="divide-y divide-[var(--border)] overflow-hidden">
          {recent.length === 0 ? (
            <EmptyState title="Nothing logged yet" body="Tap + to add your first expense, or import a bank statement." />
          ) : recent.map((t) => <TxRow key={t.id} tx={t} onClick={() => nav.openTransaction(t)} showDate />)}
        </Card>
      </section>

      {state.achievements.length > 0 && (
        <section className="flex flex-wrap items-center gap-2 px-0.5">
          <span className="eyebrow mr-1">Milestones</span>
          {state.achievements.map((a) => ACHIEVEMENTS[a] && (
            <Badge key={a} tone="warn" mono>
              <Trophy size={11.5} /> {ACHIEVEMENTS[a]}
            </Badge>
          ))}
        </section>
      )}

      <CategoryDetail id={detail} onClose={() => setDetail(null)} />
    </div>
  );
}

const heroSize = (text) => (text.length > 11 ? 30 : text.length > 9 ? 36 : 44);

function Hero({ o, streak }) {
  const money = useMoney();
  const nav = useNav();
  const balanceText = money(o.balance);
  const used = o.pace.budget > 0 ? o.pace.spent / o.pace.budget : 0;
  const paceLabel = { under: 'Under pace', on: 'On pace', over: 'Over pace' }[o.pace.status];
  const paceDot = { under: '#5eead4', on: '#f2b444', over: '#f56c7c' }[o.pace.status];

  return (
    <section
      className="w-full h-full bg-hero hero-card rounded-[26px] p-5 sm:p-6 shadow-hero flex flex-col justify-between min-w-0"
      aria-label="Overview"
    >
      <div>
        <div className="flex items-center justify-between gap-2">
          <p className="font-mono-num text-[11px] font-semibold uppercase tracking-[0.09em] text-hero-muted truncate">
            Left in budgets
          </p>
          <div className="flex items-center gap-1.5 shrink-0">
            <Badge tone="hero" mono className="h-[26px] px-2.5 text-[11px]">Grade {o.grade.grade}</Badge>
            {streak > 0 && (
              <Badge tone="hero" mono className="h-[26px] px-2.5 text-[11px]">
                <Flame size={11.5} className="text-hero-accent" /> {streak}d
              </Badge>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 mt-3.5">
          <div className="min-w-0 flex-1">
            <p
              className="font-serif-display font-semibold leading-[1.03] text-hero-fg truncate"
              style={{ fontSize: `clamp(28px, 9.5vw, ${heroSize(balanceText)}px)` }}
            >
              {balanceText}
            </p>
            <p className="text-[13.5px] text-hero-muted mt-2 flex items-baseline gap-1.5 flex-wrap">
              <span className="font-mono-num font-semibold text-hero-accent">{money(o.safeToSpend)}</span>
              <span>safe to spend</span>
            </p>
          </div>
          <button
            type="button"
            onClick={nav.openCycle}
            className="press shrink-0 rounded-full"
            aria-label={`This week: ${Math.round(used * 100)}% of the weekly budget used. Open cycle details`}
          >
            <Ring
              value={o.pace.spent}
              max={o.pace.budget || 1}
              size={104}
              stroke={6.5}
              ticks={24}
              color="var(--hero-accent)"
              track="rgba(255,255,255,0.16)"
              tickColor="rgba(255,255,255,0.34)"
            >
              <span className="text-center leading-none">
                <span className="font-mono-num block text-[19px] font-bold text-hero-fg">{Math.round(used * 100)}%</span>
                <span className="block font-mono-num text-[9.5px] font-medium uppercase tracking-[0.09em] text-hero-muted mt-1">of week</span>
              </span>
            </Ring>
          </button>
        </div>

        <div className="mt-5 flex items-center justify-between gap-2 text-[12.5px]">
          <span className="text-hero-muted truncate">
            This week · <b className="font-mono-num font-semibold text-hero-fg">{money(o.pace.spent)}</b> of <span className="font-mono-num">{money(o.pace.budget)}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono-num text-[11.5px] font-medium text-hero-fg shrink-0">
            <span className="w-2 h-2 rounded-full shrink-0" style={{ background: paceDot }} />
            {paceLabel}
          </span>
        </div>
        <div className="relative mt-2.5 h-[5px] rounded-full bg-white/15" aria-hidden="true">
          <div
            className="h-full rounded-full anim-grow"
            style={{ width: `${Math.min(100, used * 100)}%`, background: paceDot }}
          />
          <div
            className="absolute -top-[3px] -bottom-[3px] w-[1.5px] bg-hero-fg/85 rounded-full"
            style={{ left: `${Math.min(100, o.pace.elapsed * 100)}%` }}
          />
        </div>
      </div>

      <div className="grid grid-cols-3 mt-5 pt-4 border-t border-hero-line divide-x divide-hero-line">
        <HeroStat label="Per day" value={money(Math.round(o.pace.perDayLeft))} sub={`${o.pace.daysLeft}d left`} />
        <HeroStat label="This month" value={money(Math.round(o.monthSpent))} sub="spent" />
        <HeroStat
          label="Month end"
          value={formatMoneyCompact(Math.abs(o.forecastMonthEnd), money.symbol)}
          sub={o.forecastMonthEnd < 0 ? 'over budget' : 'under budget'}
        />
      </div>
    </section>
  );
}

function HeroStat({ label, value, sub }) {
  return (
    <div className="min-w-0 px-3 first:pl-0 last:pr-0">
      <p className="font-mono-num text-[10px] font-medium uppercase tracking-[0.07em] text-hero-muted truncate">{label}</p>
      <p className="num text-[16px] sm:text-[18px] font-bold text-hero-fg mt-1 leading-tight truncate">{value}</p>
      <p className="text-[11px] text-hero-muted mt-0.5 truncate">{sub}</p>
    </div>
  );
}

function QuickActions() {
  const nav = useNav();
  const items = [
    { label: 'Expense', sub: 'Log spend', Icon: Minus, color: 'var(--danger)', onClick: () => nav.openAdd({ type: 'expense' }) },
    { label: 'Income', sub: 'Add funds', Icon: Plus, color: 'var(--accent)', onClick: () => nav.openAdd({ type: 'income' }) },
    { label: 'Move', sub: 'Reallocate', Icon: ArrowLeftRight, color: 'var(--info)', onClick: () => nav.openAdd({ type: 'transfer' }) },
    { label: 'Import', sub: 'Bank CSV', Icon: Upload, color: 'var(--brand)', onClick: () => nav.go('import') }
  ];

  return (
    <section className="grid grid-cols-4 lg:grid-cols-2 gap-2 lg:gap-2.5 shrink-0 no-print" aria-label="Quick actions">
      {items.map(({ label, sub, Icon, color, onClick }) => (
        <button
          key={label}
          type="button"
          onClick={onClick}
          className="press flex flex-col lg:flex-row items-center text-center lg:text-left gap-1.5 lg:gap-3 px-1.5 py-2.5 sm:px-2.5 lg:px-3.5 lg:py-3 rounded-[18px] bg-surface border border-line hover:border-line-strong shadow-card transition min-w-0"
        >
          <span
            className="w-10 h-10 rounded-[12px] inline-flex items-center justify-center shrink-0"
            style={{
              background: `color-mix(in srgb, ${color} 13%, var(--surface))`,
              border: `1px solid color-mix(in srgb, ${color} 22%, transparent)`,
              color
            }}
            aria-hidden="true"
          >
            <Icon size={19} strokeWidth={2.25} />
          </span>
          <span className="min-w-0">
            <span className="block text-[12.5px] lg:text-[14px] font-semibold tracking-[-0.01em] text-ink leading-tight truncate">{label}</span>
            <span className="hidden lg:block text-[11.5px] text-muted leading-tight mt-0.5 truncate" aria-hidden="true">{sub}</span>
          </span>
        </button>
      ))}
    </section>
  );
}

function MonthStrip({ flow, now, onOpen }) {
  const money = useMoney();
  const inflow = flow.income + flow.refunds;
  const total = Math.max(inflow, flow.spent, 1);
  const monthName = now.toLocaleDateString(undefined, { month: 'long' });

  return (
    <button
      type="button"
      onClick={onOpen}
      className="press w-full flex-1 flex flex-col justify-between text-left bg-surface border border-line hover:border-line-strong rounded-[22px] shadow-card p-4 sm:p-5 transition"
      aria-label={`${monthName} so far: ${money(inflow)} in, ${money(flow.spent)} out. Open insights`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="eyebrow text-[10px]">Cashflow</p>
          <p className="font-display text-[15.5px] font-bold tracking-[-0.015em] text-ink mt-0.5 truncate">{monthName} so far</p>
        </div>
        <Badge tone={flow.net >= 0 ? 'good' : 'bad'} mono className="shrink-0">
          {flow.net >= 0 ? '+' : '−'}{money(Math.abs(flow.net))} net
        </Badge>
      </div>
      <div className="grid grid-cols-2 gap-4 mt-4 pt-3.5 border-t border-line">
        <FlowBar icon={<ArrowDownLeft size={13.5} />} label="Money in" value={money(Math.round(inflow))} pct={inflow / total} color="var(--accent)" />
        <FlowBar icon={<ArrowUpRight size={13.5} />} label="Money out" value={money(Math.round(flow.spent))} pct={flow.spent / total} color="var(--danger)" />
      </div>
    </button>
  );
}

function FlowBar({ icon, label, value, pct, color }) {
  return (
    <div className="min-w-0">
      <p className="text-[12px] text-muted inline-flex items-center gap-1">
        <span style={{ color }}>{icon}</span>
        <span className="truncate">{label}</span>
      </p>
      <p className="num text-[18px] font-bold text-ink mt-0.5 leading-tight truncate">{value}</p>
      <div className="h-[5px] rounded-full bg-surface-3 mt-2 overflow-hidden">
        <div
          className="h-full rounded-full anim-grow"
          style={{ width: `${Math.max(pct > 0 ? 5 : 0, Math.min(100, pct * 100))}%`, background: color }}
        />
      </div>
    </div>
  );
}

function DueCard({ onClick, tone, icon, name, when, amount }) {
  const money = useMoney();
  const color = { danger: 'var(--danger)', warn: 'var(--warn)', info: 'var(--info)' }[tone];
  return (
    <button
      type="button"
      onClick={onClick}
      className="press snap-start shrink-0 w-[166px] text-left bg-surface border border-line hover:border-line-strong rounded-[20px] shadow-card p-3.5 transition"
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className="w-8 h-8 rounded-[10px] inline-flex items-center justify-center shrink-0"
          style={{
            background: `color-mix(in srgb, ${color} 13%, var(--surface))`,
            border: `1px solid color-mix(in srgb, ${color} 22%, transparent)`,
            color
          }}
        >
          {icon}
        </span>
        <span className="font-mono-num text-[10.5px] font-medium truncate" style={{ color }}>{when}</span>
      </div>
      <p className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink truncate mt-3">{name}</p>
      <p className="num text-[18px] font-bold text-ink mt-0.5 leading-tight truncate">{money(amount)}</p>
    </button>
  );
}

export function BudgetTile({ category, onOpen, onQuickSpend }) {
  const money = useMoney();
  const limit = Number(category.limit) || 0;
  const left = Number(category.balance) || 0;
  const ratio = limit > 0 ? left / limit : 0;
  const isOver = left < 0;
  const isLow = !isOver && ratio < 0.2;
  const barColor = isOver ? 'var(--danger)' : isLow ? 'var(--warn)' : 'var(--accent)';
  const barWidth = isOver ? 100 : limit > 0 ? Math.max(0, Math.min(100, ratio * 100)) : 0;

  return (
    <div className="group relative bg-surface border border-line hover:border-line-strong rounded-[22px] shadow-card hover:shadow-elevated p-4 min-w-0 transition">
      <button
        type="button"
        onClick={onOpen}
        className="press absolute inset-0 rounded-[22px]"
        aria-label={`${category.name}: ${money(left)} ${isOver ? 'over' : 'left'}. Open details`}
      />
      <div className="relative flex items-center justify-between gap-2.5 pointer-events-none">
        <div className="flex items-center gap-2.5 min-w-0">
          <CategoryBadge category={category} size={38} iconSize={18} />
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[14.5px] font-semibold tracking-[-0.01em] text-ink">
              <span className="truncate">{category.name}</span>
              {category.pinned && <Pin size={11.5} className="text-brand shrink-0" aria-label="Pinned" />}
            </p>
            <p className="font-mono-num text-[10px] uppercase tracking-[0.07em] text-subtle mt-0.5">
              {category.frequency === 'monthly' ? 'Monthly' : 'Weekly'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onQuickSpend}
          aria-label={`Add expense to ${category.name}`}
          className="press relative z-10 pointer-events-auto w-9 h-9 rounded-[11px] bg-surface-2 border border-line text-muted hover:text-danger hover:bg-danger-soft hover:border-danger/25 inline-flex items-center justify-center shrink-0 transition"
        >
          <Minus size={17} strokeWidth={2.3} />
        </button>
      </div>

      <div className="relative pointer-events-none mt-4 min-w-0">
        <div className="flex items-baseline justify-between gap-2">
          <p className={cx('num text-[24px] font-bold leading-none truncate', isOver ? 'text-danger' : 'text-ink')}>
            {money(left)}
          </p>
          <span className={cx('font-mono-num text-[11px] font-medium shrink-0', isOver ? 'text-danger' : isLow ? 'text-warn' : 'text-subtle')}>
            {isOver ? 'Over' : limit > 0 ? `${Math.round(Math.max(0, ratio) * 100)}%` : '—'}
          </span>
        </div>
        <div className="mt-2.5 h-[5px] w-full rounded-full bg-surface-3 overflow-hidden" aria-hidden="true">
          <div
            className="h-full rounded-full transition-[width] duration-500 ease-out"
            style={{ width: `${barWidth}%`, background: barColor }}
          />
        </div>
        <p className="mt-2 font-mono-num text-[11.5px] text-muted truncate">
          {isOver ? 'over' : 'left'} of {money(limit)} · {category.frequency === 'monthly' ? 'month' : 'week'}
        </p>
      </div>
    </div>
  );
}

function CategoryDetail({ id, onClose }) {
  const { state, actions, now } = useStore();
  const nav = useNav();
  const money = useMoney();
  const [editing, setEditing] = useState(false);
  const category = state.categories.find((c) => c.id === id);
  const txs = useMemo(() => (id ? state.transactions.filter((t) => t.categoryId === id) : []), [state.transactions, id]);
  if (!category) return null;
  const monthSpent = txs.filter((t) => isSpending(t) && sameMonth(t.date, now)).reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const start = (action) => { onClose(); setTimeout(action, 50); };
  const limit = Number(category.limit) || 0;
  const left = Number(category.balance) || 0;
  const tint = tintFor(category);

  return (
    <>
      <Sheet
        open={!!id && !editing}
        onClose={onClose}
        title={category.name}
        subtitle={`${category.frequency === 'monthly' ? 'Monthly' : 'Weekly'} envelope · ${money(limit)} limit`}
      >
        <div className="flex items-center gap-4 mb-5 p-4 rounded-[18px] bg-surface-2/65 border border-line">
          <Ring
            value={Math.max(0, left)}
            max={limit || 1}
            size={74}
            stroke={6.5}
            color={left < 0 ? 'var(--danger)' : tint}
            track={`color-mix(in srgb, ${tint} 16%, var(--surface-3))`}
          >
            <span style={{ color: tint }}><CatIcon name={category.icon} size={26} strokeWidth={2.1} /></span>
          </Ring>
          <div className="min-w-0">
            <p className={cx('font-serif-display text-[32px] font-semibold leading-none truncate', left < 0 ? 'text-danger' : 'text-ink')}>
              {money(left)}
            </p>
            <p className="font-mono-num text-[12px] text-muted mt-1.5 truncate">
              {left < 0 ? 'over' : 'left'} of {money(limit)} · {category.frequency}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 mb-4">
          <StatTile label="Spent this month" value={money(Math.round(monthSpent))} />
          <StatTile
            label="Last rollover"
            value={category.lastRollover !== undefined && category.lastRollover !== null ? money(category.lastRollover, { signed: true }) : '—'}
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <Button variant="danger-soft" onClick={() => start(() => nav.openAdd({ type: 'expense', categoryId: id }))}>
            <Minus size={17} /> Expense
          </Button>
          <Button variant="good" onClick={() => start(() => nav.openAdd({ type: 'income', categoryId: id }))}>
            <Plus size={17} /> Income
          </Button>
          <Button variant="secondary" onClick={() => setEditing(true)}>
            <Pencil size={15} /> Edit
          </Button>
          <Button variant="secondary" onClick={() => actions.togglePin(id)}>
            {category.pinned ? <><PinOff size={15} /> Unpin</> : <><Pin size={15} /> Pin to top</>}
          </Button>
        </div>

        <div className="mt-6 pt-5 border-t border-line">
          <p className="eyebrow mb-2">Recent in {category.name}</p>
          <div className="-mx-5 divide-y divide-[var(--border)]">
            {txs.length === 0 ? (
              <p className="px-5 py-4 text-sm text-muted">No entries yet.</p>
            ) : txs.slice(0, 8).map((t) => (
              <TxRow key={t.id} tx={t} showDate onClick={() => start(() => nav.openTransaction(t))} />
            ))}
          </div>
        </div>
      </Sheet>
      <CategoryEditor
        open={editing}
        category={category}
        onClose={() => setEditing(false)}
        onDeleted={() => { setEditing(false); onClose(); }}
      />
    </>
  );
}


