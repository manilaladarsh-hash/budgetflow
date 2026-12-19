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
    if (type === 'schedule') {
      notify(payload.count === 1 ? `Auto-logged ${payload.names[0]}` : `Auto-logged ${payload.count} scheduled entries`, { tone: 'info' });
    }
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
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#050608' : '#f5f6f8');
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
      <div className="min-h-dvh lg:pl-[276px]">
        <SideRail
          route={route}
          go={go}
          openAdd={openAdd}
          urgentBills={urgentBills}
          isDark={isDark}
          onToggleTheme={toggleTheme}
          onOpenShortcuts={openShortcuts}
        />
        <Header route={route} cycleStartDate={state.cycleStartDate} weeks={state.weeksTracked} go={go} openCycle={openCycle} name={state.prefs.name} />
        <main key={route} className="anim-screen mx-auto w-full max-w-[960px] px-4 sm:px-6 pt-0.5 pb-28 lg:pb-14">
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

export const BrandMark = memo(function BrandMark({ size = 34 }) {
  return (
    <span className="bg-brand-grad inline-flex items-center justify-center shrink-0 rounded-[10px]" style={{ width: size, height: size }} aria-hidden="true">
      <svg width={size * 0.56} height={size * 0.56} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 17c3-6 6 2 9-4s4-6 7-6" />
        <circle cx="20" cy="7" r="1.2" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
});

const SyncDot = memo(function SyncDot() {
  const { syncStatus } = useStoreSync();
  const map = {
    synced: { icon: <Cloud size={15} />, label: 'Synced to cloud backup', cls: 'text-accent' },
    connecting: { icon: <RefreshCw size={13.5} className="anim-spin" />, label: 'Connecting to cloud', cls: 'text-subtle' },
    offline: { icon: <CloudOff size={15} />, label: 'Offline — saved on this device', cls: 'text-subtle' },
    error: { icon: <CloudOff size={15} />, label: 'Cloud sync error — saved on this device', cls: 'text-warn' },
    off: null
  };
  const s = map[syncStatus];
  if (!s) return null;
  return <span className={cx('w-7 h-7 rounded-full inline-flex items-center justify-center', s.cls)} title={s.label} aria-label={s.label} role="img">{s.icon}</span>;
});

const GreetingLine = memo(function GreetingLine({ name }) {
  const now = useStoreNow();
  return <p className="text-[10.5px] sm:text-[11px] font-medium text-subtle leading-none tracking-[-0.01em] truncate">{greeting(now)}{name ? `, ${name}` : ''}</p>;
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
      className="press h-7 sm:h-8 px-2.5 sm:px-3 rounded-full glass-pill text-[11.5px] sm:text-[12px] font-semibold text-ink inline-flex items-center gap-1.5 tabular transition"
      aria-label={`Cycle ${weeks}, ends in ${label}. Open cycle details`}
    >
      <Timer size={12.5} className="text-muted shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
});

const Header = memo(function Header({ route, cycleStartDate, weeks, go, openCycle, name }) {
  const title = TITLES[route];
  return (
    <header className="sticky top-0 z-40 glass no-print safe-top border-b border-[var(--glass-divider)] lg:bg-none! lg:bg-transparent! lg:[backdrop-filter:none]! lg:shadow-none! lg:border-b-0">
      <div className="mx-auto max-w-[960px] h-[48px] lg:h-[58px] px-4 sm:px-6 flex items-center gap-2">
        {title ? (
          <h1 className="flex-1 min-w-0 font-display text-[20px] lg:text-[24px] font-bold tracking-[-0.03em] text-ink truncate">{title}</h1>
        ) : (
          <div className="flex-1 min-w-0 flex items-center gap-2">
            <span className="lg:hidden"><BrandMark size={28} /></span>
            <div className="min-w-0">
              <GreetingLine name={name} />
              <h1 className="font-display text-[17px] lg:text-[23px] font-bold tracking-[-0.03em] text-ink leading-tight truncate">BudgetFlow</h1>
            </div>
          </div>
        )}
        <div className="flex items-center gap-1.5 shrink-0">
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
            size={32}
          >
            <SettingsIcon size={15.5} />
          </IconButton>
        </div>
      </div>
    </header>
  );
});

const NAV_TABS = [
  { id: 'home', label: 'Home', Icon: House, keyHint: '1' },
  { id: 'activity', label: 'Activity', Icon: ListOrdered, keyHint: '2' },
  { id: 'insights', label: 'Insights', Icon: ChartPie, keyHint: '3' },
  { id: 'plan', label: 'Plan', Icon: CalendarCheck, keyHint: '4' }
];

const BottomNav = memo(function BottomNav({ route, go, openAdd, urgentBills }) {
  const activeIdx = NAV_TABS.findIndex((t) => t.id === route);
  return (
    <nav className="fixed bottom-0 inset-x-0 z-50 no-print lg:hidden px-3.5 pointer-events-none" aria-label="Main" style={{ paddingBottom: 'max(14px, env(safe-area-inset-bottom))' }}>
      <div className="mx-auto max-w-[420px] flex items-center gap-2.5">
        <div className="pointer-events-auto relative flex-1 grid grid-cols-4 h-[56px] p-1 rounded-full glass border border-[var(--glass-card-border)]">
          {activeIdx >= 0 && (
            <span
              aria-hidden="true"
              className="glass-lens pointer-events-none absolute top-1 bottom-1 left-1 rounded-full"
              style={{
                width: 'calc((100% - 8px) / 4)',
                transform: `translate3d(${activeIdx * 100}%, 0, 0)`
              }}
            />
          )}
          {NAV_TABS.map((t) => {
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
                className={cx(
                  'press relative z-[1] rounded-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold tracking-[-0.01em] transition-colors',
                  active ? 'text-ink' : 'text-subtle hover:text-ink'
                )}
              >
                <span className="relative inline-flex items-center justify-center">
                  <t.Icon size={18} strokeWidth={active ? 2.3 : 1.8} />
                  {showDot && <span className="absolute -top-0.5 -right-1.5 w-1.5 h-1.5 rounded-full bg-warn shadow-[0_0_0_2px_var(--bg)]" aria-hidden="true" />}
                </span>
                <span className="leading-none">{t.label}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => openAdd({ type: 'expense' })}
          onPointerEnter={() => prefetchChunk('add')}
          onTouchStart={() => prefetchChunk('add')}
          onFocus={() => prefetchChunk('add')}
          aria-label="Add transaction"
          className="pointer-events-auto press w-[56px] h-[56px] rounded-full glass-btn-primary inline-flex items-center justify-center shrink-0"
        >
          <Plus size={24} strokeWidth={2.4} />
        </button>
      </div>
    </nav>
  );
});

const SIDE_ITEMS = [...NAV_TABS, { id: 'settings', label: 'Settings', Icon: SettingsIcon, keyHint: '5' }];

const SideRail = memo(function SideRail({ route, go, openAdd, urgentBills, isDark, onToggleTheme, onOpenShortcuts }) {
  return (
    <aside className="hidden lg:flex fixed top-3 bottom-3 left-3 w-[252px] rounded-[26px] flex-col glass border border-[var(--glass-card-border)] px-3.5 py-4 no-print" aria-label="Main">
      <div className="px-2 mb-5 flex items-center gap-2.5">
        <BrandMark size={34} />
        <p className="font-display text-[16px] font-bold tracking-[-0.025em] leading-none text-ink truncate">BudgetFlow</p>
      </div>
      <button
        type="button"
        onClick={() => openAdd({ type: 'expense' })}
        onPointerEnter={() => prefetchChunk('add')}
        onTouchStart={() => prefetchChunk('add')}
        onFocus={() => prefetchChunk('add')}
        className="press h-10 mb-4 rounded-full glass-btn-primary text-[14px] font-semibold inline-flex items-center justify-center gap-1.5 transition"
      >
        <Plus size={17} strokeWidth={2.5} /> New entry
      </button>
      <nav className="flex flex-col gap-0.5 flex-1">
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
              className={cx(
                'group press h-10 px-3 rounded-[14px] inline-flex items-center gap-3 text-[14px] transition',
                active ? 'glass-btn-soft font-semibold' : 'glass-btn-ghost font-medium'
              )}
            >
              <span className="inline-flex items-center justify-center shrink-0">
                <t.Icon size={18} strokeWidth={active ? 2.25 : 1.8} />
              </span>
              <span className="flex-1 text-left">{t.label}</span>
              {showDot ? (
                <span className="w-1.5 h-1.5 rounded-full bg-warn" aria-hidden="true" />
              ) : (
                <kbd aria-hidden="true" className={cx('text-[10px] font-mono transition', active ? 'text-muted opacity-75' : 'text-subtle opacity-0 group-hover:opacity-100')}>{t.keyHint}</kbd>
              )}
            </button>
          );
        })}
      </nav>
      <div className="pt-2.5 border-t border-[var(--glass-divider)] space-y-0.5">
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          className="press w-full h-9 px-3 rounded-[14px] glass-btn-ghost inline-flex items-center justify-between text-[13px] font-medium transition"
        >
          <span className="inline-flex items-center gap-2.5">
            {isDark ? <Moon size={14.5} /> : <Sun size={14.5} />}
            Appearance
          </span>
          <span className="px-2 py-0.5 rounded-full glass-well text-[11px] font-medium text-muted">{isDark ? 'Dark' : 'Light'}</span>
        </button>
        <button
          type="button"
          onClick={onOpenShortcuts}
          className="press w-full h-9 px-3 rounded-[14px] glass-btn-ghost inline-flex items-center justify-between text-[12.5px] font-medium transition"
        >
          <span className="inline-flex items-center gap-2.5">
            <Keyboard size={14.5} />
            Shortcuts
          </span>
          <kbd aria-hidden="true" className="px-1.5 py-0.5 rounded-lg glass-well text-muted font-mono text-[10px]">?</kbd>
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
          <div key={key} className="flex items-center justify-between gap-4 px-1 py-2.5">
            <span className="text-sm text-muted">{desc}</span>
            <kbd className="px-2.5 py-1 rounded-xl glass-tile text-xs font-mono font-semibold text-ink shrink-0">{key}</kbd>
          </div>
        ))}
      </div>
      <p className="text-xs text-subtle mt-4">Tip: In the Amount field you can type quick math like <code className="text-muted">12.50 + 3.25</code> or <code className="text-muted">15 * 1.13</code>.</p>
    </Sheet>
  );
});
