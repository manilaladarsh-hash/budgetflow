import { Suspense, lazy, memo, useCallback, useMemo, useState } from 'react';
import {
  Minus, Plus, Flame, Trophy, ChevronRight, CalendarClock, Wallet, Pin, PinOff, Pencil, ArrowLeftRight, Upload, ArrowDownLeft, ArrowUpRight, Repeat, Info, Zap
} from 'lucide-react';
import { useStoreActions, useStoreDay, useStoreNow, useStoreState } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { useFeedback } from '../ui/feedback.jsx';
import { wasmHomeDashboard, wasmCategoryDetail } from '../lib/wasm.js';
import { formatShortDate, dateFromDayKey } from '../lib/dates.js';
import { formatMoneyCompact } from '../lib/money.js';
import { Card, Button, SectionHeader, Badge, EmptyState, Sheet, Ring, DonutRing, cx } from '../ui/primitives.jsx';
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
      className="press text-[13px] font-medium text-muted hover:text-ink h-7 px-2 -mr-1.5 rounded-full hover:bg-[var(--glass-hover)] inline-flex items-center gap-0.5 transition"
      onClick={onClick}
      onPointerEnter={onPrefetch}
      onTouchStart={onPrefetch}
    >
      {children} <ChevronRight size={15} />
    </button>
  );
});

export default function Home() {
  const state = useStoreState();
  const actions = useStoreActions();
  const dayKey = useStoreDay();
  const now = useStoreNow();
  const nav = useNav();
  const { notify } = useFeedback();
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
  const hasDue = dueBills.length > 0 || dueSubs.length > 0;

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

  const runFavorite = useCallback((tpl) => {
    const tx = actions.templates.run(tpl.id);
    if (!tx) return;
    notify(
      tpl.type === 'income' ? `${money(tx.amount)} income recorded` : `${money(tx.amount)} spent on ${tx.categoryName}`,
      { actionLabel: 'Undo', onAction: () => actions.deleteTransaction(tx.id) }
    );
  }, [actions, money, notify]);

  const recentSection = (
    <section className={cx(hasDue && 'lg:col-span-8 order-2 lg:order-1 min-w-0')}>
      <SectionHeader title="Recent" action={<LinkButton onClick={openActivity} onPrefetch={prefetchActivity}>See all</LinkButton>} />
      <Card className="divide-y divide-[var(--glass-divider)] overflow-hidden">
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
  );

  const templates = state.templates || [];

  return (
    <div className="space-y-3 sm:space-y-4 pt-0.5 stagger">
      <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 sm:gap-3.5 items-stretch">
        <div className="md:col-span-7">
          <Hero o={o} streak={state.streak.count} money={money} nav={nav} />
        </div>
        <div className="md:col-span-5">
          <MonthStrip flow={flow} monthName={monthName} money={money} onOpen={openInsights} onPrefetch={prefetchInsights} />
        </div>
      </div>

      <QuickActions nav={nav} />

      {templates.length > 0 && (
        <section className="no-print" aria-label="1-tap favorites">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0 py-0.5">
            {templates.map((tpl) => {
              const cat = tpl.type === 'income' ? null : catMap.get(tpl.categoryId);
              const tint = tpl.type === 'income' ? 'var(--accent)' : tintFor(cat);
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => runFavorite(tpl)}
                  aria-label={`Log favorite ${tpl.name || tpl.description}, ${money(tpl.amount)}`}
                  className="press shrink-0 h-8 pl-2 pr-2.5 rounded-full glass-btn-secondary inline-flex items-center gap-1.5 text-[12px] font-semibold text-ink transition"
                >
                  <Zap size={11.5} style={{ color: tint }} className="shrink-0" aria-hidden="true" />
                  <span className="max-w-28 truncate">{tpl.name || tpl.description}</span>
                  <span className={cx('num text-[11.5px] font-bold', tpl.type === 'income' ? 'text-accent-strong' : 'text-muted')}>
                    {tpl.type === 'income' ? '+' : ''}{money(tpl.amount)}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <section>
        <SectionHeader
          title="Budgets"
          action={(
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCreatingBudget(true)}
                onPointerEnter={loadCategoryEditor}
                onTouchStart={loadCategoryEditor}
                className="press h-7 px-2.5 rounded-full glass-btn-secondary text-[12px] font-semibold text-ink inline-flex items-center gap-1 transition"
              >
                <Plus size={13.5} strokeWidth={2.4} /> New
              </button>
              <LinkButton onClick={openSettings} onPrefetch={prefetchSettings}>Manage</LinkButton>
            </div>
          )}
        />
        {categories.length === 0 ? (
          <Card><EmptyState icon={<Wallet size={24} />} title="No budgets yet" body="Create a budget to start tracking." action={<Button size="sm" onClick={() => setCreatingBudget(true)}>Add a budget</Button>} /></Card>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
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

      {hasDue ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 sm:gap-4 items-start">
          {recentSection}
          <section className="lg:col-span-4 order-1 lg:order-2 min-w-0">
            <SectionHeader title="Coming up" action={<LinkButton onClick={dueBills.length ? openBills : openSubs} onPrefetch={prefetchPlan}>Plan</LinkButton>} />
            <div className="flex gap-2.5 overflow-x-auto no-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0 pb-1 snap-x lg:flex-col lg:overflow-visible lg:mx-0 lg:px-0 lg:pb-0 lg:gap-2">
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
        </div>
      ) : recentSection}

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
    <section className="bg-hero hero-shine rounded-[20px] sm:rounded-[22px] px-3.5 py-2.5 sm:px-4 sm:py-3.5 h-full flex flex-col justify-between" aria-label="Overview">
      <div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] sm:text-[11.5px] font-medium text-hero-muted leading-none">Left in your budgets</p>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-hero-fg leading-none">
            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: paceColor }} aria-hidden="true" />
            {paceLabel}
          </span>
        </div>

        <div className="flex items-center justify-between gap-3 mt-1.5">
          <div className="min-w-0">
            <p className={cx('num leading-[1.02] font-bold tracking-[-0.035em] truncate', heroSizeClass(balText))}>{balText}</p>
            <button
              type="button"
              onClick={() => setShowSafeInfo((v) => !v)}
              aria-expanded={showSafeInfo}
              className="mt-1 inline-flex items-center gap-1 text-[11.5px] sm:text-[12px] text-hero-muted hover:text-hero-fg transition text-left"
            >
              <span><span className="font-semibold text-hero-fg tabular">{money(o.safeToSpend)}</span> safe to spend</span>
              <Info size={11.5} className="shrink-0 opacity-65" aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            onClick={nav.openCycle}
            onPointerEnter={() => nav.prefetch?.('cycle')}
            onTouchStart={() => nav.prefetch?.('cycle')}
            className="press shrink-0 rounded-full p-0.5 glass-ring-well transition"
            aria-label={`This week: ${Math.round(used * 100)}% used, ${money(Math.round(o.pace.perDayLeft))} per day, ${o.pace.daysLeft} days left. Open cycle details`}
          >
            <Ring
              value={o.pace.spent}
              max={o.pace.budget || 1}
              size={60}
              stroke={4.75}
              color={paceColor}
              track="var(--hero-track)"
              marker={o.pace.budget > 0 ? o.pace.elapsed : null}
              innerValue={o.pace.budget > 0 ? o.pace.elapsed : 0}
              innerMax={1}
              innerColor="var(--hero-marker)"
              innerTrack="var(--hero-track)"
            >
              <span className="text-center leading-none">
                <span className="num block text-[12px] font-bold text-hero-fg">{Math.round(used * 100)}%</span>
                <span className="block text-[7px] font-semibold uppercase tracking-[0.06em] text-hero-muted mt-0.5">week</span>
              </span>
            </Ring>
          </button>
        </div>
      </div>

      <div>
        <div className="mt-2 pt-2 border-t border-[var(--hero-line)] flex items-center justify-between gap-2 text-[11px] text-hero-muted tabular">
          <span className="truncate">This week · <b className="text-hero-fg font-semibold">{money(o.pace.spent)}</b> of {money(o.pace.budget)}</span>
          <button
            type="button"
            onClick={nav.openCycle}
            onPointerEnter={() => nav.prefetch?.('cycle')}
            onTouchStart={() => nav.prefetch?.('cycle')}
            className="shrink-0 hover:text-hero-fg transition"
          >
            <b className="text-hero-fg font-semibold">{money(Math.round(o.pace.perDayLeft))}</b>/day · {o.pace.daysLeft}d left
          </button>
        </div>

        {showSafeInfo && (
          <div className="mt-2 rounded-2xl hero-chip px-3 py-2 text-xs space-y-1.5 anim-fade">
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
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--hero-line)] text-[11px] text-hero-muted">
              <span className="inline-flex items-center gap-2">
                <span>Grade <b className="text-hero-fg">{o.grade.grade}</b></span>
                {streak > 0 && <span className="inline-flex items-center gap-0.5"><Flame size={11} /> {streak}d</span>}
              </span>
              <button type="button" onClick={() => nav.go('insights')} className="hover:text-hero-fg underline decoration-dotted tabular">
                Month end: {formatMoneyCompact(Math.abs(o.forecastMonthEnd), money.symbol)} {o.forecastMonthEnd < 0 ? 'over' : 'under'}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
});

const heroSizeClass = (text) => (text.length > 11 ? 'text-[21px] sm:text-[25px]' : text.length > 9 ? 'text-[24px] sm:text-[29px]' : 'text-[28px] sm:text-[34px]');

const QuickActions = memo(function QuickActions({ nav }) {
  const items = useMemo(() => [
    { label: 'Expense', Icon: Minus, chunk: 'add', onClick: () => nav.openAdd({ type: 'expense' }) },
    { label: 'Income', Icon: Plus, chunk: 'add', onClick: () => nav.openAdd({ type: 'income' }) },
    { label: 'Move', Icon: ArrowLeftRight, chunk: 'add', onClick: () => nav.openAdd({ type: 'transfer' }) },
    { label: 'Import', Icon: Upload, chunk: 'import', onClick: () => nav.go('import') }
  ], [nav]);
  return (
    <section className="no-print" aria-label="Quick actions">
      <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
        {items.map(({ label, Icon, chunk, onClick }) => (
          <button
            key={label}
            type="button"
            onClick={onClick}
            onPointerEnter={() => nav.prefetch?.(chunk)}
            onTouchStart={() => nav.prefetch?.(chunk)}
            className="press h-9 sm:h-10 px-1.5 sm:px-3 rounded-full glass-btn-secondary inline-flex items-center justify-center gap-1 sm:gap-1.5 text-[11.5px] sm:text-[13px] font-semibold tracking-[-0.01em] text-ink min-w-0 transition"
          >
            <Icon className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-muted shrink-0" strokeWidth={2.25} aria-hidden="true" />
            <span className="truncate">{label}</span>
          </button>
        ))}
      </div>
    </section>
  );
});

const MonthStrip = memo(function MonthStrip({ flow, monthName, money, onOpen, onPrefetch }) {
  const incoming = flow.income + flow.refunds;
  const sum = incoming + flow.spent;
  const inShare = sum > 0 ? Math.round((incoming / sum) * 100) : 0;
  const segments = useMemo(() => [
    { id: 'in', value: Math.max(0, incoming), color: 'var(--accent)', label: 'Money in' },
    { id: 'out', value: Math.max(0, flow.spent), color: 'var(--danger)', label: 'Money out' }
  ], [incoming, flow.spent]);
  const netLabel = `${flow.net >= 0 ? '+' : '−'}${money(Math.abs(flow.net))} net`;
  return (
    <section className="contain-card h-full">
      <button
        type="button"
        onClick={onOpen}
        onPointerEnter={onPrefetch}
        onTouchStart={onPrefetch}
        className="press w-full h-full text-left glass-card rounded-[18px] md:rounded-[22px] px-3 py-2 md:px-4 md:py-3.5 transition flex items-center gap-2.5 md:flex-col md:items-stretch md:justify-between md:gap-0"
        aria-label={`${monthName} so far: ${money(incoming)} in, ${money(flow.spent)} out. Open insights`}
      >
        {/* Compact horizontal cashflow strip on phones */}
        <div className="md:hidden shrink-0 rounded-full p-0.5 glass-ring-well">
          <DonutRing
            segments={segments}
            size={40}
            stroke={4.5}
            track="var(--hero-track)"
            label={sum > 0 ? `${inShare}% money in, ${100 - inShare}% money out` : 'No cashflow yet'}
          >
            <span className={cx('num text-[10.5px] font-bold leading-none', sum > 0 ? (flow.net >= 0 ? 'text-accent-strong' : 'text-danger') : 'text-subtle')}>
              {sum > 0 ? `${inShare}%` : '—'}
            </span>
          </DonutRing>
        </div>
        <div className="md:hidden flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-muted truncate">{monthName} so far</p>
            <span className={cx('text-[11px] font-semibold tabular shrink-0', flow.net >= 0 ? 'text-accent-strong' : 'text-danger')}>
              {netLabel}
            </span>
          </div>
          <div className="flex items-center gap-3 mt-0.5 min-w-0">
            <span className="inline-flex items-baseline gap-1 min-w-0 truncate">
              <ArrowDownLeft size={11} className="text-accent shrink-0 self-center" aria-hidden="true" />
              <span className="num text-[13.5px] font-bold text-ink truncate">{money(Math.round(incoming))}</span>
              <span className="text-[10.5px] font-medium text-subtle">in</span>
            </span>
            <span className="inline-flex items-baseline gap-1 min-w-0 truncate">
              <ArrowUpRight size={11} className="text-danger shrink-0 self-center" aria-hidden="true" />
              <span className="num text-[13.5px] font-bold text-ink truncate">{money(Math.round(flow.spent))}</span>
              <span className="text-[10.5px] font-medium text-subtle">out</span>
            </span>
          </div>
        </div>
        <ChevronRight size={15} className="md:hidden text-subtle shrink-0" aria-hidden="true" />

        {/* Balanced compact companion card on tablet & desktop */}
        <div className="hidden md:flex items-center justify-between gap-2">
          <p className="text-[11.5px] font-medium text-muted leading-none">{monthName} so far</p>
          <span className={cx('text-[11.5px] font-semibold tabular leading-none', flow.net >= 0 ? 'text-accent-strong' : 'text-danger')}>
            {netLabel}
          </span>
        </div>

        <div className="hidden md:flex items-center justify-between gap-3 mt-1.5">
          <div className="grid grid-cols-2 gap-2.5 flex-1 min-w-0">
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-muted inline-flex items-center gap-1">
                <ArrowDownLeft size={11.5} className="text-accent shrink-0" aria-hidden="true" /> Money in
              </p>
              <p className="num text-[17px] lg:text-[18.5px] font-bold text-ink leading-tight truncate mt-0.5">{money(Math.round(incoming))}</p>
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-muted inline-flex items-center gap-1">
                <ArrowUpRight size={11.5} className="text-danger shrink-0" aria-hidden="true" /> Money out
              </p>
              <p className="num text-[17px] lg:text-[18.5px] font-bold text-ink leading-tight truncate mt-0.5">{money(Math.round(flow.spent))}</p>
            </div>
          </div>

          <div className="shrink-0 rounded-full p-0.5 glass-ring-well">
            <DonutRing
              segments={segments}
              size={58}
              stroke={5.5}
              track="var(--hero-track)"
              label={sum > 0 ? `${inShare}% money in, ${100 - inShare}% money out` : 'No cashflow yet'}
            >
              <span className="text-center leading-none">
                <span className={cx('num block text-[12px] font-bold', sum > 0 ? (flow.net >= 0 ? 'text-accent-strong' : 'text-danger') : 'text-subtle')}>
                  {sum > 0 ? `${inShare}%` : '—'}
                </span>
                <span className="block text-[7px] font-semibold uppercase tracking-[0.06em] text-subtle mt-0.5">
                  {sum > 0 ? 'inflow' : 'quiet'}
                </span>
              </span>
            </DonutRing>
          </div>
        </div>

        <div className="hidden md:flex mt-2 pt-2 border-t border-[var(--glass-divider)] items-center justify-between text-[11px] text-subtle">
          <span className="tabular">{sum > 0 ? `${inShare}% in · ${100 - inShare}% out` : 'No cashflow yet'}</span>
          <span className="inline-flex items-center gap-0.5 text-muted font-medium">Insights <ChevronRight size={12.5} /></span>
        </div>
      </button>
    </section>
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
      className="press snap-start shrink-0 w-[156px] lg:w-full text-left glass-tile rounded-[18px] p-2.5 lg:px-3.5 lg:py-2.5 transition flex flex-col lg:flex-row lg:items-center lg:gap-3"
    >
      <div className="flex items-center justify-between gap-2 lg:contents">
        <span className="w-7 h-7 lg:w-8 lg:h-8 rounded-full glass-well text-muted inline-flex items-center justify-center shrink-0" aria-hidden="true">
          {kind === 'sub' ? <Repeat size={13.5} /> : <CalendarClock size={13.5} />}
        </span>
        <span className="num text-[14.5px] lg:text-[15px] font-bold text-ink lg:order-3 lg:shrink-0">{money(amount)}</span>
      </div>
      <div className="mt-1.5 lg:mt-0 min-w-0 lg:flex-1 lg:order-2">
        <p className="text-[13px] lg:text-[13.5px] font-semibold text-ink truncate">{name}</p>
        <p className="text-[11px] font-medium truncate mt-0.5 flex items-center gap-1.5" style={{ color }}>
          <span className="hidden lg:inline-block w-1.5 h-1.5 rounded-full shrink-0" style={{ background: color }} aria-hidden="true" />
          <span className="truncate">{when}</span>
        </p>
      </div>
    </button>
  );
});

const BudgetTileView = memo(function BudgetTileView({ category, money, onOpen, onQuickSpend, onPrefetchAdd }) {
  const limit = Number(category.limit) || 0;
  const left = Number(category.balance) || 0;
  const isOver = left < 0;
  const ratio = limit > 0 ? left / limit : 0;
  const pctLeft = limit > 0 ? Math.max(0, Math.min(100, Math.round(ratio * 100))) : 0;
  const tint = tintFor(category);
  const ringColor = isOver ? 'var(--danger)' : ratio < 0.2 ? 'var(--warn)' : tint;
  return (
    <div
      className="relative glass-tile rounded-[20px] p-3 sm:p-3.5 min-w-0 transition-transform duration-200 hover:-translate-y-0.5"
      style={isOver ? { borderColor: 'color-mix(in srgb, var(--danger) 30%, var(--glass-tile-border))' } : undefined}
    >
      <button
        type="button"
        onClick={() => onOpen(category.id)}
        className="press absolute inset-0 rounded-[20px] hover:bg-[var(--glass-hover)] transition"
        aria-label={`${category.name}: ${money(left)} ${isOver ? 'over' : 'left'}. Open details`}
      />
      <div className="relative flex items-start justify-between pointer-events-none">
        <Ring
          value={Math.max(0, left)}
          max={limit || 1}
          size={40}
          stroke={4}
          color={ringColor}
          track="var(--glass-track)"
        >
          <span style={{ color: isOver ? 'var(--danger)' : tint }}><CatIcon name={category.icon} size={16.5} /></span>
        </Ring>
        <button
          type="button"
          onClick={() => onQuickSpend(category.id)}
          onPointerEnter={onPrefetchAdd}
          onTouchStart={onPrefetchAdd}
          aria-label={`Add expense to ${category.name}`}
          className="press pointer-events-auto w-7 h-7 sm:w-8 sm:h-8 -mr-0.5 -mt-0.5 rounded-full glass-btn-secondary text-muted hover:text-ink inline-flex items-center justify-center transition"
        >
          <Minus size={14} strokeWidth={2.3} />
        </button>
      </div>
      <div className="relative pointer-events-none mt-2 min-w-0">
        <div className="flex items-center justify-between gap-1.5">
          <p className="flex items-center gap-1 text-[12.5px] sm:text-[13px] font-semibold text-ink min-w-0">
            <span className="truncate">{category.name}</span>
            {category.pinned && <Pin size={10} className="text-subtle shrink-0" aria-label="Pinned" />}
          </p>
          <span className={cx('text-[10.5px] font-medium tabular shrink-0', isOver ? 'text-danger font-semibold' : ratio < 0.2 ? 'text-warn' : 'text-subtle')}>
            {isOver ? 'Over' : `${pctLeft}%`}
          </span>
        </div>
        <p className={cx('num text-[18px] sm:text-[19px] font-bold leading-tight mt-0.5 truncate', isOver ? 'text-danger' : 'text-ink')}>{money(left)}</p>
        <p className="text-[10.5px] sm:text-[11px] text-subtle truncate tabular mt-0.5">{isOver ? 'over' : 'left'} of {money(limit)} · {category.frequency === 'monthly' ? 'mo' : 'wk'}</p>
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
  const { recent: txs, monthSpent, totalCount } = useMemo(
    () => (id ? wasmCategoryDetail(state, id, dayDate, 8) : { recent: [], monthSpent: 0, totalCount: 0 }),
    [state.categories, state.transactions, state.bills, state.subscriptions, state.cycleStartDate, id, dayDate]
  );
  const donor = useMemo(() => {
    if (!id) return null;
    let best = null;
    for (let i = 0; i < state.categories.length; i += 1) {
      const c = state.categories[i];
      if (c.id !== id && Number(c.balance) > 0 && (!best || Number(c.balance) > Number(best.balance))) {
        best = c;
      }
    }
    return best;
  }, [state.categories, id]);
  if (!category) return null;
  const start = (action) => { onClose(); setTimeout(action, 50); };
  const limit = Number(category.limit) || 0;
  const left = Number(category.balance) || 0;
  const tint = tintFor(category);
  return (
    <>
      <Sheet open={!!id && !editing} onClose={onClose} title={category.name}>
        <div className="glass-stage rounded-[22px] p-4 flex items-center gap-4 mb-3.5">
          <div className="shrink-0 rounded-full p-1 glass-ring-well">
            <Ring
              value={Math.max(0, left)}
              max={limit || 1}
              size={68}
              stroke={6}
              color={left < 0 ? 'var(--danger)' : tint}
              track="var(--glass-track)"
            >
              <span style={{ color: left < 0 ? 'var(--danger)' : tint }}><CatIcon name={category.icon} size={24} /></span>
            </Ring>
          </div>
          <div className="min-w-0">
            <p className={cx('num text-[28px] font-bold leading-tight truncate', left < 0 ? 'text-danger' : 'text-ink')}>{money(left)}</p>
            <p className="text-[13px] text-muted truncate mt-0.5">{left < 0 ? 'over' : 'left'} of {money(limit)} · {category.frequency}</p>
          </div>
        </div>
        {left < 0 && donor && (
          <div className="mb-3.5 flex items-center justify-between gap-3 rounded-2xl glass-badge-bad px-3.5 py-2.5">
            <p className="text-xs font-medium">Over by {money(Math.abs(left))} — cover from {donor.name}?</p>
            <button
              type="button"
              onClick={() => start(() => nav.openAdd({ type: 'transfer', fromId: donor.id, toId: id, amount: Math.abs(left) }))}
              className="press shrink-0 h-8 px-3 rounded-full glass-btn-secondary text-danger-strong text-xs font-semibold transition"
            >
              Cover with Move
            </button>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2.5 mb-3.5">
          <StatTile label="Spent this month" value={money(Math.round(monthSpent))} />
          <StatTile label="Last rollover" value={category.lastRollover !== undefined && category.lastRollover !== null ? money(category.lastRollover, { signed: true }) : '—'} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="danger-soft" onClick={() => start(() => nav.openAdd({ type: 'expense', categoryId: id }))}><Minus size={17} /> Expense</Button>
          <Button variant="soft" onClick={() => start(() => nav.openAdd({ type: 'transfer', categoryId: id }))}><ArrowLeftRight size={16} /> Move</Button>
          <Button variant="secondary" onClick={() => setEditing(true)} onPointerEnter={loadCategoryEditor}><Pencil size={15} /> Edit</Button>
          <Button variant="secondary" onClick={() => actions.togglePin(id)}>{category.pinned ? <><PinOff size={15} /> Unpin</> : <><Pin size={15} /> Pin to top</>}</Button>
        </div>
        <div className="flex items-center justify-between mt-5 mb-1">
          <p className="font-display text-[14.5px] font-semibold text-ink">Recent in {category.name}</p>
          {(totalCount > 0 || txs.length > 0) && (
            <button
              type="button"
              onClick={() => start(() => nav.go('activity', { categoryId: id }))}
              className="text-xs font-medium text-muted hover:text-ink inline-flex items-center gap-0.5 transition"
            >
              See all <ChevronRight size={14} />
            </button>
          )}
        </div>
        <div className="-mx-5 divide-y divide-[var(--glass-divider)]">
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

