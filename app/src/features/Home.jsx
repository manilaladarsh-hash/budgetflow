import { Suspense, lazy, memo, useCallback, useMemo, useState } from 'react';
import {
  Minus, Plus, Flame, Trophy, ChevronRight, CalendarClock, Wallet, Pin, PinOff, Pencil, ArrowLeftRight, Upload, ArrowDownLeft, ArrowUpRight, Repeat, Info
} from 'lucide-react';
import { useStoreActions, useStoreDay, useStoreNow, useStoreState } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { wasmHomeDashboard, wasmCategoryDetail } from '../lib/wasm.js';
import { formatShortDate, dateFromDayKey } from '../lib/dates.js';
import { formatMoneyCompact } from '../lib/money.js';
import { Card, Button, SectionHeader, Badge, EmptyState, Sheet, Ring, cx } from '../ui/primitives.jsx';
import { CatIcon, tintFor } from '../ui/icons.jsx';
import { TxRow, useMoney, useSortedCategories, useCategoryMap, StatTile } from './shared.jsx';

const loadCategoryEditor = () => import('./CategoryEditor.jsx');
const CategoryEditor = lazy(loadCategoryEditor);

const monthLongFmt = new Intl.DateTimeFormat(undefined, { month: 'long' });

const ACHIEVEMENTS = {
  '7day': '7-day streak',
  '30day': '30-day streak',
  no_overdraft: 'No overdraft'
};

const LinkButton = memo(function LinkButton({ onClick, onPrefetch, children }) {
  return (
    <button
      type="button"
      className="text-sm font-semibold text-brand h-9 px-2 -mr-2 inline-flex items-center gap-0.5"
      onClick={onClick}
      onPointerEnter={onPrefetch}
      onTouchStart={onPrefetch}
    >
      {children} <ChevronRight size={16} />
    </button>
  );
});

export default function Home() {
  const state = useStoreState();
  const dayKey = useStoreDay();
  const now = useStoreNow();
  const nav = useNav();
  const money = useMoney();
  const categories = useSortedCategories();
  const catMap = useCategoryMap();
  const [detail, setDetail] = useState(null);
  const [creatingBudget, setCreatingBudget] = useState(false);

  const dayDate = useMemo(() => dateFromDayKey(dayKey), [dayKey]);
  const monthName = useMemo(() => monthLongFmt.format(dayDate), [dayDate]);

  // Single-pass Rust/WASM computation for overview, monthly flow, recent entries, due bills & subs.
  const dashboard = useMemo(
    () => wasmHomeDashboard(state, now),
    [state.categories, state.transactions, state.bills, state.subscriptions, state.cycleStartDate, now]
  );
  const { overview: o, flow, recent, dueBills, dueSubs } = dashboard;

  const openInsights = useCallback(() => nav.go('insights'), [nav]);
  const openBills = useCallback(() => nav.go('plan', { section: 'bills' }), [nav]);
  const openSubs = useCallback(() => nav.go('plan', { section: 'subs' }), [nav]);
  const openActivity = useCallback(() => nav.go('activity'), [nav]);
  const openSettings = useCallback(() => nav.go('settings'), [nav]);
  const openCategory = useCallback((id) => setDetail(id), []);
  const quickSpend = useCallback((id) => nav.openAdd({ type: 'expense', categoryId: id }), [nav]);
  const closeDetail = useCallback(() => setDetail(null), []);
  const closeCreating = useCallback(() => setCreatingBudget(false), []);
  const prefetchPlan = useCallback(() => nav.prefetch?.('plan'), [nav]);
  const prefetchActivity = useCallback(() => nav.prefetch?.('activity'), [nav]);
  const prefetchSettings = useCallback(() => nav.prefetch?.('settings'), [nav]);
  const prefetchAdd = useCallback(() => nav.prefetch?.('add'), [nav]);
  const prefetchInsights = useCallback(() => nav.prefetch?.('insights'), [nav]);

  return (
    <div className="space-y-7 pt-1 stagger">
      <Hero o={o} streak={state.streak.count} money={money} nav={nav} />

      <QuickActions nav={nav} />

      <MonthStrip flow={flow} monthName={monthName} money={money} onOpen={openInsights} onPrefetch={prefetchInsights} />

      {(dueBills.length > 0 || dueSubs.length > 0) && (
        <section>
          <SectionHeader title="Coming up" action={<LinkButton onClick={dueBills.length ? openBills : openSubs} onPrefetch={prefetchPlan}>Plan</LinkButton>} />
          <div className="flex gap-3 overflow-x-auto no-scrollbar -mx-4 px-4 pb-1 snap-x">
            {dueBills.map((b) => (
              <DueCard
                key={`b${b.id}`}
                onClick={openBills}
                onPrefetch={prefetchPlan}
                tone={b.isOverdue ? 'danger' : 'warn'}
                kind="bill"
                name={b.name}
                when={b.isOverdue ? `Overdue ${-b.daysUntilDue}d` : b.daysUntilDue === 0 ? 'Due today' : `Due in ${b.daysUntilDue}d`}
                amount={b.amount}
                money={money}
              />
            ))}
            {dueSubs.map((s) => (
              <DueCard
                key={`s${s.id}`}
                onClick={openSubs}
                onPrefetch={prefetchPlan}
                tone="info"
                kind="sub"
                name={s.name}
                when={`Renews ${formatShortDate(`${s.nextDue}T12:00:00`)}`}
                amount={s.amount}
                money={money}
              />
            ))}
          </div>
        </section>
      )}

      <section>
        <SectionHeader
          title="Budgets"
          action={(
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setCreatingBudget(true)}
                onPointerEnter={loadCategoryEditor}
                onTouchStart={loadCategoryEditor}
                className="press h-8 px-2.5 rounded-full bg-brand-soft text-brand-strong text-xs font-semibold inline-flex items-center gap-1"
              >
                <Plus size={14} strokeWidth={2.5} /> New
              </button>
              <LinkButton onClick={openSettings} onPrefetch={prefetchSettings}>Manage</LinkButton>
            </div>
          )}
        />
        {categories.length === 0 ? (
          <Card><EmptyState icon={<Wallet size={24} />} title="No budgets yet" body="Create a budget to start tracking." action={<Button size="sm" onClick={() => setCreatingBudget(true)}>Add a budget</Button>} /></Card>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {categories.map((c) => (
              <BudgetTile
                key={c.id}
                category={c}
                money={money}
                onOpen={openCategory}
                onQuickSpend={quickSpend}
                onPrefetchAdd={prefetchAdd}
              />
            ))}
          </div>
        )}
      </section>

      <section>
        <SectionHeader title="Recent" action={<LinkButton onClick={openActivity} onPrefetch={prefetchActivity}>See all</LinkButton>} />
        <Card className="divide-y divide-[var(--border)] overflow-hidden">
          {recent.length === 0 ? (
            <EmptyState
              title="Nothing logged yet"
              body="Add your first expense or import a bank statement to populate your budget."
              action={(
                <div className="flex items-center gap-2">
                  <Button size="sm" onClick={() => nav.openAdd({ type: 'expense' })}><Plus size={15} /> Add expense</Button>
                  <Button size="sm" variant="secondary" onClick={() => nav.go('import')}><Upload size={15} /> Import</Button>
                </div>
              )}
            />
          ) : recent.map((t) => (
            <TxRow key={t.id} tx={t} category={catMap.get(t.categoryId) || null} money={money} onSelect={nav.openTransaction} showDate />
          ))}
        </Card>
      </section>

      {state.achievements.length > 0 && (
        <section className="flex flex-wrap gap-2 px-1">
          {state.achievements.map((a) => ACHIEVEMENTS[a] && <Badge key={a} tone="warn"><Trophy size={12} /> {ACHIEVEMENTS[a]}</Badge>)}
        </section>
      )}

      {detail && <CategoryDetail id={detail} onClose={closeDetail} />}
      {creatingBudget && (
        <Suspense fallback={null}>
          <CategoryEditor open={creatingBudget} category={null} onClose={closeCreating} />
        </Suspense>
      )}
    </div>
  );
}

const Hero = memo(function Hero({ o, streak, money, nav }) {
  const [showSafeInfo, setShowSafeInfo] = useState(false);
  const used = o.pace.budget > 0 ? o.pace.spent / o.pace.budget : 0;
  const paceLabel = { under: 'Under pace', on: 'On pace', over: 'Over pace' }[o.pace.status];
  const paceColor = { under: 'var(--accent)', on: 'var(--warn)', over: 'var(--danger)' }[o.pace.status];
  const weekRemaining = Math.max(0, o.pace.budget - o.pace.spent);
  const balText = money(o.balance);
  return (
    <section className="bg-hero hero-shine rounded-[28px] p-5 sm:p-6" aria-label="Overview">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] font-medium text-hero-muted">Left in your budgets</p>
        <div className="flex items-center gap-1.5">
          <Badge tone="hero" className="h-7 px-2.5 text-[12px]">Grade {o.grade.grade}</Badge>
          {streak > 0 && <Badge tone="hero" className="h-7 px-2.5 text-[12px]"><Flame size={12} /> {streak}d</Badge>}
        </div>
      </div>

      <div className="flex items-center justify-between gap-4 mt-2">
        <div className="min-w-0">
          <p className="num leading-[1.04] font-extrabold truncate" style={{ fontSize: heroSize(balText) }}>{balText}</p>
          <button
            type="button"
            onClick={() => setShowSafeInfo((v) => !v)}
            aria-expanded={showSafeInfo}
            className="mt-1.5 inline-flex items-center gap-1.5 text-[13.5px] text-hero-muted hover:text-hero-fg transition text-left"
          >
            <span><span className="font-semibold text-hero-fg tabular">{money(o.safeToSpend)}</span> safe to spend</span>
            <Info size={13} className="shrink-0 opacity-70" aria-hidden="true" />
          </button>
        </div>
        <button
          type="button"
          onClick={nav.openCycle}
          onPointerEnter={() => nav.prefetch?.('cycle')}
          onTouchStart={() => nav.prefetch?.('cycle')}
          className="press shrink-0 rounded-full"
          aria-label={`This week: ${Math.round(used * 100)}% of the weekly budget used. Open cycle details`}
        >
          <Ring value={o.pace.spent} max={o.pace.budget || 1} size={84} stroke={5.5} color={paceColor} track="var(--hero-track)">
            <span className="text-center leading-none">
              <span className="num block text-[18px] font-bold">{Math.round(used * 100)}%</span>
              <span className="block text-[9.5px] font-semibold uppercase tracking-[0.08em] text-hero-muted mt-1">of week</span>
            </span>
          </Ring>
        </button>
      </div>

      {showSafeInfo && (
        <div className="mt-3 rounded-2xl hero-chip px-3.5 py-2.5 text-xs space-y-1 anim-fade">
          <div className="flex justify-between text-hero-muted">
            <span>Left across budgets</span>
            <span className="tabular font-semibold text-hero-fg">{balText}</span>
          </div>
          {o.unpaidBills > 0 && (
            <div className="flex justify-between text-hero-muted">
              <button type="button" onClick={() => nav.go('plan', { section: 'bills' })} className="underline decoration-dotted hover:text-hero-fg">Unpaid monthly bills</button>
              <span className="tabular font-semibold">−{money(o.unpaidBills)}</span>
            </div>
          )}
          {weekRemaining > 0 && (
            <div className="flex justify-between text-hero-muted">
              <span>Reserved for rest of week</span>
              <span className="tabular font-semibold">−{money(weekRemaining)}</span>
            </div>
          )}
          <div className="flex justify-between pt-1 border-t border-[var(--hero-line)] font-semibold text-hero-fg">
            <span>Extra safe to spend</span>
            <span className="tabular">{money(o.safeToSpend)}</span>
          </div>
        </div>
      )}

      <div className="mt-5 flex items-center justify-between text-[12.5px]">
        <span className="text-hero-muted">This week · <b className="text-hero-fg tabular font-semibold">{money(o.pace.spent)}</b> of <span className="tabular">{money(o.pace.budget)}</span></span>
        <span className="inline-flex items-center gap-1.5 font-semibold text-hero-fg">
          <span className="w-2 h-2 rounded-full" style={{ background: paceColor }} />
          {paceLabel}
        </span>
      </div>
      <div className="relative mt-2 h-[5px] rounded-full overflow-hidden" style={{ background: 'var(--hero-track)' }} aria-hidden="true">
        <div className="h-full rounded-full anim-grow" style={{ width: `${Math.min(100, used * 100)}%`, background: paceColor }} />
        <div className="absolute top-0 bottom-0 w-[2px] rounded-full" style={{ left: `${Math.min(100, o.pace.elapsed * 100)}%`, background: 'var(--hero-marker)' }} />
      </div>

      <div className="grid grid-cols-3 divide-x divide-[var(--hero-line)] border-t border-[var(--hero-line)] pt-3.5 mt-4">
        <HeroStat label="Per day" value={money(Math.round(o.pace.perDayLeft))} sub={`${o.pace.daysLeft}d left`} />
        <HeroStat label="This month" value={money(Math.round(o.monthSpent))} sub="spent" />
        <HeroStat label="Month end" value={formatMoneyCompact(Math.abs(o.forecastMonthEnd), money.symbol)} sub={o.forecastMonthEnd < 0 ? 'over budget' : 'under budget'} />
      </div>
    </section>
  );
});

const heroSize = (text) => (text.length > 11 ? 30 : text.length > 9 ? 36 : 44);

const HeroStat = memo(function HeroStat({ label, value, sub }) {
  return (
    <div className="px-3 first:pl-0 last:pr-0 min-w-0">
      <p className="text-[11px] font-medium text-hero-muted truncate">{label}</p>
      <p className="num text-[17px] font-bold text-hero-fg mt-0.5 truncate">{value}</p>
      <p className="text-[11px] text-hero-muted truncate">{sub}</p>
    </div>
  );
});

const QuickActions = memo(function QuickActions({ nav }) {
  const items = useMemo(() => [
    { label: 'Expense', Icon: Minus, color: 'var(--danger)', chunk: 'add', onClick: () => nav.openAdd({ type: 'expense' }) },
    { label: 'Income', Icon: Plus, color: 'var(--accent)', chunk: 'add', onClick: () => nav.openAdd({ type: 'income' }) },
    { label: 'Move', Icon: ArrowLeftRight, color: 'var(--info)', chunk: 'add', onClick: () => nav.openAdd({ type: 'transfer' }) },
    { label: 'Import', Icon: Upload, color: 'var(--brand)', chunk: 'import', onClick: () => nav.go('import') }
  ], [nav]);
  return (
    <section className="grid grid-cols-4 gap-2 no-print" aria-label="Quick actions">
      {items.map(({ label, Icon, color, chunk, onClick }) => (
        <button
          key={label}
          type="button"
          onClick={onClick}
          onPointerEnter={() => nav.prefetch?.(chunk)}
          onTouchStart={() => nav.prefetch?.(chunk)}
          className="press flex flex-col items-center gap-1.5 py-1"
        >
          <span
            className="w-14 h-14 rounded-[20px] inline-flex items-center justify-center border border-line shadow-card"
            style={{ background: `color-mix(in srgb, ${color} 13%, var(--surface))`, color }}
          >
            <Icon size={23} strokeWidth={2.4} />
          </span>
          <span className="text-[12.5px] font-semibold text-ink">{label}</span>
        </button>
      ))}
    </section>
  );
});

const MonthStrip = memo(function MonthStrip({ flow, monthName, money, onOpen, onPrefetch }) {
  const total = Math.max(flow.income + flow.refunds, flow.spent, 1);
  return (
    <section className="contain-card">
      <button
        type="button"
        onClick={onOpen}
        onPointerEnter={onPrefetch}
        onTouchStart={onPrefetch}
        className="press w-full text-left bg-surface border border-line rounded-[26px] shadow-card p-4"
        aria-label={`${monthName} so far: ${money(flow.income + flow.refunds)} in, ${money(flow.spent)} out. Open insights`}
      >
        <div className="flex items-center justify-between">
          <p className="font-display text-[15px] font-bold">{monthName} so far</p>
          <span className={cx('text-[13px] font-semibold tabular', flow.net >= 0 ? 'text-accent-strong' : 'text-danger')}>
            {flow.net >= 0 ? '+' : '−'}{money(Math.abs(flow.net))} net
          </span>
        </div>
        <div className="grid grid-cols-2 gap-3 mt-3">
          <FlowBar icon={<ArrowDownLeft size={14} />} label="Money in" value={money(Math.round(flow.income + flow.refunds))} pct={(flow.income + flow.refunds) / total} color="var(--accent)" />
          <FlowBar icon={<ArrowUpRight size={14} />} label="Money out" value={money(Math.round(flow.spent))} pct={flow.spent / total} color="var(--danger)" />
        </div>
      </button>
    </section>
  );
});

const FlowBar = memo(function FlowBar({ icon, label, value, pct, color }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted inline-flex items-center gap-1"><span style={{ color }}>{icon}</span>{label}</p>
      <p className="num text-lg font-bold mt-0.5 truncate">{value}</p>
      <div className="h-1.5 rounded-full bg-surface-3 mt-1.5 overflow-hidden">
        <div className="h-full rounded-full anim-grow" style={{ width: `${Math.max(pct > 0 ? 4 : 0, Math.min(100, pct * 100))}%`, background: color }} />
      </div>
    </div>
  );
});

const DueCard = memo(function DueCard({ onClick, onPrefetch, tone, kind, name, when, amount, money }) {
  const color = { danger: 'var(--danger)', warn: 'var(--warn)', info: 'var(--info)' }[tone];
  return (
    <button
      type="button"
      onClick={onClick}
      onPointerEnter={onPrefetch}
      onTouchStart={onPrefetch}
      className="press snap-start shrink-0 w-[152px] text-left bg-surface border border-line rounded-[22px] shadow-card p-3.5 contain-card"
    >
      <span className="w-9 h-9 rounded-[12px] inline-flex items-center justify-center" style={{ background: `color-mix(in srgb, ${color} 14%, transparent)`, color }}>
        {kind === 'sub' ? <Repeat size={18} /> : <CalendarClock size={18} />}
      </span>
      <p className="text-[15px] font-semibold truncate mt-2.5">{name}</p>
      <p className="text-xs font-medium truncate" style={{ color }}>{when}</p>
      <p className="num text-lg font-bold mt-1">{money(amount)}</p>
    </button>
  );
});

const BudgetTileView = memo(function BudgetTileView({ category, money, onOpen, onQuickSpend, onPrefetchAdd }) {
  const limit = Number(category.limit) || 0;
  const left = Number(category.balance) || 0;
  const ratio = limit > 0 ? left / limit : 0;
  const tint = tintFor(category);
  const ringColor = left < 0 ? 'var(--danger)' : ratio < 0.2 ? 'var(--warn)' : tint;
  return (
    <div className="relative bg-surface border border-line rounded-[24px] shadow-card p-3.5 min-w-0 contain-card">
      <button
        type="button"
        onClick={() => onOpen(category.id)}
        className="press absolute inset-0 rounded-[24px] hover:bg-surface-2/60 transition"
        aria-label={`${category.name}: ${money(left)} ${left < 0 ? 'over' : 'left'}. Open details`}
      />
      <div className="relative flex items-start justify-between pointer-events-none">
        <Ring value={Math.max(0, left)} max={limit || 1} size={50} stroke={5} color={ringColor} track={`color-mix(in srgb, ${tint} 16%, var(--surface-2))`}>
          <span style={{ color: tint }}><CatIcon name={category.icon} size={20} /></span>
        </Ring>
        <button
          type="button"
          onClick={() => onQuickSpend(category.id)}
          onPointerEnter={onPrefetchAdd}
          onTouchStart={onPrefetchAdd}
          aria-label={`Add expense to ${category.name}`}
          className="press pointer-events-auto w-10 h-10 -mr-1 -mt-1 rounded-full bg-surface-2 border border-line text-muted hover:text-danger hover:bg-danger-soft inline-flex items-center justify-center transition"
        >
          <Minus size={19} strokeWidth={2.4} />
        </button>
      </div>
      <div className="relative pointer-events-none mt-3 min-w-0">
        <p className="flex items-center gap-1 text-[14px] font-semibold text-ink">
          <span className="truncate">{category.name}</span>
          {category.pinned && <Pin size={12} className="text-subtle shrink-0" aria-label="Pinned" />}
        </p>
        <p className={cx('num text-[22px] font-extrabold leading-tight mt-0.5 truncate', left < 0 ? 'text-danger' : 'text-ink')}>{money(left)}</p>
        <p className="text-[11.5px] text-muted truncate tabular">{left < 0 ? 'over' : 'left'} of {money(limit)} · {category.frequency === 'monthly' ? 'month' : 'week'}</p>
      </div>
    </div>
  );
});

function BudgetTileConnected(props) {
  const money = useMoney();
  return <BudgetTileView {...props} money={money} />;
}

export const BudgetTile = memo(function BudgetTile(props) {
  if (props.money !== undefined) return <BudgetTileView {...props} />;
  return <BudgetTileConnected {...props} />;
});

function CategoryDetail({ id, onClose }) {
  const state = useStoreState();
  const actions = useStoreActions();
  const dayKey = useStoreDay();
  const nav = useNav();
  const money = useMoney();
  const [editing, setEditing] = useState(false);
  const category = useMemo(() => state.categories.find((c) => c.id === id), [state.categories, id]);
  const dayDate = useMemo(() => dateFromDayKey(dayKey), [dayKey]);
  const { recent: txs, monthSpent } = useMemo(
    () => (id ? wasmCategoryDetail(state, id, dayDate, 8) : { recent: [], monthSpent: 0 }),
    [state.categories, state.transactions, state.bills, state.subscriptions, state.cycleStartDate, id, dayDate]
  );
  if (!category) return null;
  const start = (action) => { onClose(); setTimeout(action, 50); };
  const limit = Number(category.limit) || 0;
  const left = Number(category.balance) || 0;
  const tint = tintFor(category);
  return (
    <>
      <Sheet open={!!id && !editing} onClose={onClose} title={category.name}>
        <div className="flex items-center gap-4 mb-5">
          <Ring value={Math.max(0, left)} max={limit || 1} size={76} stroke={7} color={left < 0 ? 'var(--danger)' : tint} track={`color-mix(in srgb, ${tint} 16%, var(--surface-2))`}>
            <span style={{ color: tint }}><CatIcon name={category.icon} size={28} /></span>
          </Ring>
          <div>
            <p className={cx('num text-3xl font-extrabold', left < 0 ? 'text-danger' : 'text-ink')}>{money(left)}</p>
            <p className="text-sm text-muted">{left < 0 ? 'over' : 'left'} of {money(limit)} · {category.frequency}</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 mb-4">
          <StatTile label="Spent this month" value={money(Math.round(monthSpent))} />
          <StatTile label="Last rollover" value={category.lastRollover !== undefined && category.lastRollover !== null ? money(category.lastRollover, { signed: true }) : '—'} />
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <Button variant="danger-soft" onClick={() => start(() => nav.openAdd({ type: 'expense', categoryId: id }))}><Minus size={18} /> Expense</Button>
          <Button variant="soft" onClick={() => start(() => nav.openAdd({ type: 'transfer', categoryId: id }))}><ArrowLeftRight size={17} /> Move</Button>
          <Button variant="secondary" onClick={() => setEditing(true)} onPointerEnter={loadCategoryEditor}><Pencil size={16} /> Edit</Button>
          <Button variant="secondary" onClick={() => actions.togglePin(id)}>{category.pinned ? <><PinOff size={16} /> Unpin</> : <><Pin size={16} /> Pin to top</>}</Button>
        </div>
        <p className="font-display text-[15px] font-bold mt-6 mb-1">Recent in {category.name}</p>
        <div className="-mx-5 divide-y divide-[var(--border)]">
          {txs.length === 0 ? <p className="px-5 py-4 text-sm text-muted">No entries yet.</p>
            : txs.map((t) => <TxRow key={t.id} tx={t} category={category} money={money} showDate onSelect={(tx) => start(() => nav.openTransaction(tx))} />)}
        </div>
      </Sheet>
      {editing && (
        <Suspense fallback={null}>
          <CategoryEditor open={editing} category={category} onClose={() => setEditing(false)} onDeleted={() => { setEditing(false); onClose(); }} />
        </Suspense>
      )}
    </>
  );
}

