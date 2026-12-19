import { Suspense, lazy, memo, useCallback, useEffect, useMemo, useState } from 'react';
import { NavContext } from './state/nav.js';
import { House, ListOrdered, Plus, ChartPie, CalendarCheck, Settings as SettingsIcon, Cloud, CloudOff, RefreshCw, Timer, Sun, Moon, Keyboard } from 'lucide-react';
import { StoreProvider, useStoreActions, useStoreDay, useStoreNow, useStoreState, useStoreSync } from './state/store.jsx';
import { FeedbackProvider, useFeedback } from './ui/feedback.jsx';
import { IconButton, Sheet, Spinner, cx } from './ui/primitives.jsx';
import { formatCountdown, dateFromDayKey } from './lib/dates.js';
import { cycleEndFor } from './lib/cycle.js';
import { billsWithStatus } from './lib/analytics.js';
import Home from './features/Home.jsx';
import QuickAddLink from './features/QuickAddLink.jsx';

const LOADERS = {
  activity: () => import('./features/Activity.jsx'),
  insights: () => import('./features/Insights.jsx'),
  plan: () => import('./features/Plan.jsx'),
  settings: () => import('./features/Settings.jsx'),
  assistant: () => import('./features/Assistant.jsx'),
  import: () => import('./features/Import.jsx'),
  onboarding: () => import('./features/Onboarding.jsx'),
  add: () => import('./features/AddSheet.jsx'),
  tx: () => import('./features/TransactionSheet.jsx'),
  cycle: () => import('./features/CycleSheet.jsx')
};

const prefetched = new Set();
const prefetchChunk = (key) => {
  if (prefetched.has(key) || !LOADERS[key]) return;
  prefetched.add(key);
  LOADERS[key]().catch(() => { prefetched.delete(key); });
};

const Activity = lazy(LOADERS.activity);
const Insights = lazy(LOADERS.insights);
const Plan = lazy(LOADERS.plan);
const Settings = lazy(LOADERS.settings);
const Assistant = lazy(LOADERS.assistant);
const Import = lazy(LOADERS.import);
const Onboarding = lazy(LOADERS.onboarding);
const AddSheet = lazy(LOADERS.add);
const TransactionSheet = lazy(LOADERS.tx);
const CycleSheet = lazy(LOADERS.cycle);

const SCREENS = { home: Home, activity: Activity, insights: Insights, plan: Plan, settings: Settings, assistant: Assistant, import: Import };
const ROUTES = ['home', 'activity', 'insights', 'plan', 'settings', 'assistant', 'import'];
const TITLES = { home: null, activity: 'Activity', insights: 'Insights', plan: 'Plan', settings: 'Settings', assistant: 'Assistant', import: 'Import' };
const routeFromHash = () => {
  const r = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  return ROUTES.includes(r) ? r : 'home';
};

function ScreenFallback() {
  return (
    <div className="min-h-[42vh] flex items-center justify-center py-12 anim-fallback" aria-busy="true">
      <Spinner size={22} />
    </div>
  );
}

export default function App() {
  return (
    <FeedbackProvider>
      <StoreBridge />
    </FeedbackProvider>
  );
}

// Store events (cycle renewal, achievements) surface as toasts.
function StoreBridge() {
  const { notify } = useFeedback();
  const onEvent = useCallback((type, payload) => {
    if (type === 'cycle') notify(payload.renewed > 1 ? `Caught up ${payload.renewed} cycles — now on cycle ${payload.weeks}` : `New cycle ${payload.weeks} started`, { tone: 'info' });
    if (type === 'achievement') notify(payload === '30day' ? 'Achievement: 30-day under-budget streak' : 'Achievement: 7-day under-budget streak');
  }, [notify]);
  return (
    <StoreProvider onEvent={onEvent}>
      <Shell />
    </StoreProvider>
  );
}

function useThemeSync(pref) {
  const [isDark, setIsDark] = useState(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : null;
    return pref === 'dark' || (pref === 'system' && !!mq?.matches);
  });
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = pref === 'dark' || (pref === 'system' && !!mq?.matches);
      setIsDark(dark);
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#090b10' : '#eef1f6');
    };
    apply();
    mq?.addEventListener?.('change', apply);
    return () => mq?.removeEventListener?.('change', apply);
  }, [pref]);
  return isDark;
}

function Shell() {
  const state = useStoreState();
  const actions = useStoreActions();
  const dayKey = useStoreDay();
  const [route, setRoute] = useState(routeFromHash);
  const [addSheet, setAddSheet] = useState(null);
  const [txSheet, setTxSheet] = useState(null);
  const [cycleOpen, setCycleOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const isDark = useThemeSync(state.prefs.theme);

  useEffect(() => {
    const onHash = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [route]);

  const go = useCallback((r, opts = {}) => {
    prefetchChunk(r);
    if (opts.section) {
      try { sessionStorage.setItem('plan_section', opts.section); } catch { /* ignore */ }
    }
    if (opts.focusSearch) {
      try { sessionStorage.setItem('activity_focus_search', '1'); } catch { /* ignore */ }
    }
    if (opts.categoryId) {
      try { sessionStorage.setItem('activity_category_id', opts.categoryId); } catch { /* ignore */ }
    }
    if (window.location.hash !== `#/${r}`) window.location.hash = `/${r}`;
    else setRoute(r);
    if (opts.focusSearch) {
      window.dispatchEvent(new Event('budgetflow:focus-search'));
    }
    if (opts.categoryId) {
      window.dispatchEvent(new Event('budgetflow:activity-filter'));
    }
  }, []);

  const openAdd = useCallback((opts = {}) => {
    prefetchChunk('add');
    setAddSheet({ key: Date.now(), ...opts });
  }, []);
  const openTransaction = useCallback((tx) => {
    prefetchChunk('tx');
    setTxSheet(tx);
  }, []);
  const openCycle = useCallback(() => {
    prefetchChunk('cycle');
    setCycleOpen(true);
  }, []);
  const openShortcuts = useCallback(() => setShortcutsOpen(true), []);
  const closeAdd = useCallback(() => setAddSheet(null), []);
  const closeTx = useCallback(() => setTxSheet(null), []);
  const closeCycle = useCallback(() => setCycleOpen(false), []);
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), []);

  const nav = useMemo(() => ({
    route,
    go,
    openAdd,
    openTransaction,
    openCycle,
    prefetch: prefetchChunk
  }), [route, go, openAdd, openTransaction, openCycle]);

  // Desktop keyboard shortcuts: N = new entry, 1-5 = main tabs, / = search activity, ? = shortcuts help.
  useEffect(() => {
    if (!state.prefs.onboarded) return undefined;
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[role="dialog"]')) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        openAdd({ type: 'expense' });
      } else if (e.key === '/') {
        e.preventDefault();
        go('activity', { focusSearch: true });
      } else if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen(true);
      } else if (['1', '2', '3', '4', '5'].includes(e.key)) {
        const target = ['home', 'activity', 'insights', 'plan', 'settings'][Number(e.key) - 1];
        if (target) go(target);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.prefs.onboarded, go, openAdd]);

  const urgentBills = useMemo(
    () => billsWithStatus(state.bills, dateFromDayKey(dayKey)).filter((b) => b.isOverdue || b.daysUntilDue === 0).length,
    [state.bills, dayKey]
  );

  const toggleTheme = useCallback(
    () => actions.setPrefs({ theme: isDark ? 'light' : 'dark' }),
    [actions, isDark]
  );

  if (!state.prefs.onboarded) {
    return (
      <Suspense fallback={<ScreenFallback />}>
        <Onboarding />
      </Suspense>
    );
  }

  const Screen = SCREENS[route];

  return (
    <NavContext.Provider value={nav}>
      <div className="min-h-dvh lg:pl-64">
        <SideRail route={route} go={go} openAdd={openAdd} urgentBills={urgentBills} isDark={isDark} onToggleTheme={toggleTheme} onOpenShortcuts={openShortcuts} />
        <Header route={route} cycleStartDate={state.cycleStartDate} weeks={state.weeksTracked} go={go} openCycle={openCycle} name={state.prefs.name} />
        <main key={route} className="anim-screen mx-auto w-full max-w-[760px] px-4 pt-1 pb-40 lg:pb-16">
          <Suspense fallback={<ScreenFallback />}>
            <Screen />
          </Suspense>
        </main>
        <BottomNav route={route} go={go} openAdd={openAdd} urgentBills={urgentBills} />
      </div>
      {addSheet && (
        <Suspense fallback={null}>
          <AddSheet state={addSheet} onClose={closeAdd} />
        </Suspense>
      )}
      {txSheet && (
        <Suspense fallback={null}>
          <TransactionSheet tx={txSheet} onClose={closeTx} />
        </Suspense>
      )}
      {cycleOpen && (
        <Suspense fallback={null}>
          <CycleSheet open={cycleOpen} onClose={closeCycle} />
        </Suspense>
      )}
      <ShortcutsSheet open={shortcutsOpen} onClose={closeShortcuts} />
      <QuickAddLink />
    </NavContext.Provider>
  );
}

const greeting = (now) => {
  const h = now.getHours();
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
};

export const BrandMark = memo(function BrandMark({ size = 36 }) {
  return (
    <span className="bg-brand-grad inline-flex items-center justify-center shrink-0 rounded-[12px]" style={{ width: size, height: size }} aria-hidden="true">
      <svg width={size * 0.56} height={size * 0.56} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 17c3-6 6 2 9-4s4-6 7-6" />
        <circle cx="20" cy="7" r="1.2" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
});

const SyncDot = memo(function SyncDot() {
  const { syncStatus } = useStoreSync();
  const map = {
    synced: { icon: <Cloud size={18} />, label: 'Synced to cloud backup', cls: 'text-accent' },
    connecting: { icon: <RefreshCw size={16} className="anim-spin" />, label: 'Connecting to cloud', cls: 'text-subtle' },
    offline: { icon: <CloudOff size={18} />, label: 'Offline — saved on this device', cls: 'text-subtle' },
    error: { icon: <CloudOff size={18} />, label: 'Cloud sync error — saved on this device', cls: 'text-warn' },
    off: null
  };
  const s = map[syncStatus];
  if (!s) return null;
  return <span className={cx('w-9 h-9 inline-flex items-center justify-center', s.cls)} title={s.label} aria-label={s.label} role="img">{s.icon}</span>;
});

const GreetingLine = memo(function GreetingLine({ name }) {
  const now = useStoreNow();
  return <p className="text-[13px] text-muted leading-none truncate">{greeting(now)}{name ? `, ${name}` : ''}</p>;
});

const CycleCountdown = memo(function CycleCountdown({ cycleStartDate, weeks, openCycle }) {
  const now = useStoreNow();
  const msLeft = Math.max(0, cycleEndFor(cycleStartDate) - now);
  const label = formatCountdown(msLeft);
  return (
    <button
      type="button"
      onClick={openCycle}
      onPointerEnter={() => prefetchChunk('cycle')}
      onTouchStart={() => prefetchChunk('cycle')}
      onFocus={() => prefetchChunk('cycle')}
      className="press h-9 px-3 rounded-full glass-pill text-[13px] font-semibold text-ink inline-flex items-center gap-1.5 tabular transition"
      aria-label={`Cycle ${weeks}, ends in ${label}. Open cycle details`}
    >
      <Timer size={15} className="text-brand" aria-hidden="true" />
      {label}
    </button>
  );
});

const Header = memo(function Header({ route, cycleStartDate, weeks, go, openCycle, name }) {
  const title = TITLES[route];
  return (
    <header className="sticky top-0 z-40 glass no-print safe-top border-b border-[var(--glass-divider)] lg:bg-none! lg:bg-transparent! lg:[backdrop-filter:none]! lg:shadow-none! lg:border-b-0">
      <div className="mx-auto max-w-[760px] h-[68px] px-4 flex items-center gap-2.5">
        {title ? (
          <h1 className="flex-1 min-w-0 font-display text-[26px] font-extrabold tracking-tight text-ink truncate">{title}</h1>
        ) : (
          <div className="flex-1 min-w-0 flex items-center gap-3">
            <span className="lg:hidden"><BrandMark /></span>
            <div className="min-w-0">
              <GreetingLine name={name} />
              <p className="font-display text-xl font-extrabold tracking-tight text-ink mt-1 leading-none">BudgetFlow</p>
            </div>
          </div>
        )}
        <SyncDot />
        <CycleCountdown cycleStartDate={cycleStartDate} weeks={weeks} openCycle={openCycle} />
        <IconButton
          label="Settings"
          variant={route === 'settings' ? 'soft' : 'secondary'}
          onClick={() => go('settings')}
          onPointerEnter={() => prefetchChunk('settings')}
          onTouchStart={() => prefetchChunk('settings')}
          onFocus={() => prefetchChunk('settings')}
          className="lg:hidden"
          size={40}
        >
          <SettingsIcon size={19} />
        </IconButton>
      </div>
    </header>
  );
});

const TABS = [
  { id: 'home', label: 'Home', Icon: House },
  { id: 'activity', label: 'Activity', Icon: ListOrdered },
  { id: 'add' },
  { id: 'insights', label: 'Insights', Icon: ChartPie },
  { id: 'plan', label: 'Plan', Icon: CalendarCheck }
];

const BottomNav = memo(function BottomNav({ route, go, openAdd, urgentBills }) {
  return (
    <nav className="fixed bottom-0 inset-x-0 z-50 no-print lg:hidden px-3 pointer-events-none" aria-label="Main" style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}>
      <div className="pointer-events-auto mx-auto max-w-[480px] grid grid-cols-5 h-[68px] px-1.5 rounded-[28px] glass border border-[var(--glass-card-border)]">
        {TABS.map((t) => {
          if (t.id === 'add') {
            return (
              <div key="add" className="flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => openAdd({ type: 'expense' })}
                  onPointerEnter={() => prefetchChunk('add')}
                  onTouchStart={() => prefetchChunk('add')}
                  onFocus={() => prefetchChunk('add')}
                  aria-label="Add transaction"
                  className="press w-[58px] h-[58px] -mt-7 rounded-[22px] glass-btn-primary inline-flex items-center justify-center"
                >
                  <Plus size={28} strokeWidth={2.6} />
                </button>
              </div>
            );
          }
          const active = route === t.id;
          const showDot = t.id === 'plan' && urgentBills > 0;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => go(t.id)}
              onPointerEnter={() => prefetchChunk(t.id)}
              onTouchStart={() => prefetchChunk(t.id)}
              onFocus={() => prefetchChunk(t.id)}
              aria-current={active ? 'page' : undefined}
              className={cx('relative flex flex-col items-center justify-center gap-1 text-[11px] font-semibold transition', active ? 'text-brand-strong' : 'text-subtle hover:text-ink')}
            >
              <span className={cx('relative w-12 h-8 rounded-full inline-flex items-center justify-center transition', active && 'glass-chip-active')}>
                <t.Icon size={21} strokeWidth={active ? 2.4 : 1.9} />
                {showDot && <span className="absolute top-1 right-2.5 w-2 h-2 rounded-full bg-warn shadow-[0_0_0_2px_var(--bg)]" aria-hidden="true" />}
              </span>
              {t.label}
            </button>
          );
        })}
      </div>
    </nav>
  );
});

const SIDE_ITEMS = [...TABS.filter((t) => t.id !== 'add'), { id: 'settings', label: 'Settings', Icon: SettingsIcon }];

const SideRail = memo(function SideRail({ route, go, openAdd, urgentBills, isDark, onToggleTheme, onOpenShortcuts }) {
  return (
    <aside className="hidden lg:flex fixed inset-y-0 left-0 w-64 flex-col glass border-r border-[var(--glass-card-border)] px-4 py-6 no-print" aria-label="Main">
      <div className="px-2 mb-8 flex items-center gap-3">
        <BrandMark size={40} />
        <div>
          <p className="font-display text-lg font-extrabold tracking-tight leading-none">BudgetFlow</p>
          <p className="text-xs text-subtle mt-1">Know where it goes.</p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => openAdd({ type: 'expense' })}
        onPointerEnter={() => prefetchChunk('add')}
        onTouchStart={() => prefetchChunk('add')}
        onFocus={() => prefetchChunk('add')}
        className="press h-12 mb-5 rounded-full glass-btn-primary font-semibold inline-flex items-center justify-center gap-2 transition"
      >
        <Plus size={19} strokeWidth={2.5} /> New entry
      </button>
      <nav className="flex flex-col gap-1 flex-1">
        {SIDE_ITEMS.map((t) => {
          const active = route === t.id;
          const showDot = t.id === 'plan' && urgentBills > 0;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => go(t.id)}
              onPointerEnter={() => prefetchChunk(t.id)}
              onTouchStart={() => prefetchChunk(t.id)}
              onFocus={() => prefetchChunk(t.id)}
              aria-current={active ? 'page' : undefined}
              className={cx('press h-11 px-3 rounded-2xl inline-flex items-center gap-3 text-[15px] font-semibold transition', active ? 'glass-btn-soft' : 'glass-btn-ghost')}
            >
              <t.Icon size={20} />
              <span className="flex-1 text-left">{t.label}</span>
              {showDot && <span className="w-2 h-2 rounded-full bg-warn" aria-hidden="true" />}
            </button>
          );
        })}
      </nav>
      <div className="pt-4 mt-4 border-t border-[var(--glass-divider)] space-y-1.5">
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          className="press w-full h-10 px-3 rounded-2xl glass-btn-ghost inline-flex items-center justify-between text-[13.5px] font-medium transition"
        >
          <span className="inline-flex items-center gap-2.5">
            {isDark ? <Moon size={16} /> : <Sun size={16} />}
            Appearance
          </span>
          <span className="px-2.5 py-0.5 rounded-full glass-chip text-[11px] font-semibold text-ink">{isDark ? 'Dark' : 'Light'}</span>
        </button>
        <button
          type="button"
          onClick={onOpenShortcuts}
          className="press w-full h-9 px-3 rounded-2xl glass-btn-ghost inline-flex items-center justify-between text-xs transition"
        >
          <span className="inline-flex items-center gap-2">
            <Keyboard size={14} />
            Shortcuts
          </span>
          <kbd className="px-1.5 py-0.5 rounded-lg glass-well text-muted font-mono text-[10px]">?</kbd>
        </button>
      </div>
    </aside>
  );
});

const SHORTCUT_LIST = [
  ['N', 'New expense or entry'],
  ['/', 'Search Activity'],
  ['1 – 5', 'Switch between tabs'],
  ['?', 'Show keyboard shortcuts'],
  ['Esc', 'Close sheet or clear search']
];

const ShortcutsSheet = memo(function ShortcutsSheet({ open, onClose }) {
  return (
    <Sheet open={open} onClose={onClose} title="Keyboard shortcuts" size="sm">
      <div className="divide-y divide-[var(--glass-divider)] -mx-1">
        {SHORTCUT_LIST.map(([key, desc]) => (
          <div key={key} className="flex items-center justify-between gap-4 px-1 py-3">
            <span className="text-sm text-muted">{desc}</span>
            <kbd className="px-2.5 py-1 rounded-xl glass-tile text-xs font-mono font-semibold text-ink shrink-0">{key}</kbd>
          </div>
        ))}
      </div>
      <p className="text-xs text-subtle mt-4">Tip: In the Amount field you can type quick math like <code className="text-muted">12.50 + 3.25</code> or <code className="text-muted">15 * 1.13</code>.</p>
    </Sheet>
  );
});
