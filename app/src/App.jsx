import { useCallback, useEffect, useMemo, useState } from 'react';
import { NavContext } from './state/nav.js';
import {
  House, ListOrdered, Plus, ChartPie, CalendarCheck, Settings as SettingsIcon,
  Cloud, CloudOff, RefreshCw, Timer, Sun, Moon, ChevronRight
} from 'lucide-react';
import { StoreProvider, useStore } from './state/store.jsx';
import { FeedbackProvider, useFeedback } from './ui/feedback.jsx';
import { IconButton, cx } from './ui/primitives.jsx';
import { DEFAULT_PALETTE, getPalette } from './lib/storage.js';
import { formatCountdown } from './lib/dates.js';
import { cycleEndFor } from './lib/cycle.js';
import Home from './features/Home.jsx';
import Activity from './features/Activity.jsx';
import Insights from './features/Insights.jsx';
import Plan from './features/Plan.jsx';
import Settings from './features/Settings.jsx';
import Assistant from './features/Assistant.jsx';
import Import from './features/Import.jsx';
import QuickAddLink from './features/QuickAddLink.jsx';
import Onboarding from './features/Onboarding.jsx';
import AddSheet from './features/AddSheet.jsx';
import TransactionSheet from './features/TransactionSheet.jsx';
import CycleSheet from './features/CycleSheet.jsx';

const ROUTES = ['home', 'activity', 'insights', 'plan', 'settings', 'assistant', 'import'];
const TITLES = { home: null, activity: 'Activity', insights: 'Insights', plan: 'Plan', settings: 'Settings', assistant: 'Assistant', import: 'Import' };
const routeFromHash = () => {
  const r = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  return ROUTES.includes(r) ? r : 'home';
};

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

function useThemeSync(pref, palette) {
  const [isDark, setIsDark] = useState(() => {
    if (pref === 'dark') return true;
    if (pref === 'light') return false;
    return !!window.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
  });

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const activePalette = getPalette(palette || DEFAULT_PALETTE);
    const apply = () => {
      const dark = pref === 'dark' || (pref === 'system' && !!mq?.matches);
      setIsDark(dark);
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
      document.documentElement.setAttribute('data-palette', activePalette.id);
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute('content', activePalette.swatches[dark ? 'dark' : 'light'].bg);
    };
    apply();
    mq?.addEventListener?.('change', apply);
    return () => mq?.removeEventListener?.('change', apply);
  }, [pref, palette]);

  return isDark;
}

function Shell() {
  const { state, actions, now } = useStore();
  const [route, setRoute] = useState(routeFromHash);
  const [addSheet, setAddSheet] = useState(null);
  const [txSheet, setTxSheet] = useState(null);
  const [cycleOpen, setCycleOpen] = useState(false);
  const isDark = useThemeSync(state.prefs.theme, state.prefs.palette);

  useEffect(() => {
    const onHash = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [route]);

  const nav = useMemo(() => ({
    route,
    go: (r) => { if (window.location.hash !== `#/${r}`) window.location.hash = `/${r}`; else setRoute(r); },
    openAdd: (opts = {}) => setAddSheet({ key: Date.now(), ...opts }),
    openTransaction: (tx) => setTxSheet(tx),
    openCycle: () => setCycleOpen(true)
  }), [route]);

  if (!state.prefs.onboarded) {
    return <Onboarding />;
  }

  const Screen = { home: Home, activity: Activity, insights: Insights, plan: Plan, settings: Settings, assistant: Assistant, import: Import }[route];
  const msLeft = Math.max(0, cycleEndFor(state.cycleStartDate) - now);

  return (
    <NavContext.Provider value={nav}>
      <div className="min-h-dvh lg:pl-64">
        <SideRail
          route={route}
          go={nav.go}
          openAdd={nav.openAdd}
          openCycle={nav.openCycle}
          weeks={state.weeksTracked}
          msLeft={msLeft}
          isDark={isDark}
          onToggleTheme={() => actions.setPrefs({ theme: isDark ? 'light' : 'dark' })}
        />
        <Header route={route} msLeft={msLeft} weeks={state.weeksTracked} nav={nav} name={state.prefs.name} now={now} />
        <main key={route} className="anim-screen mx-auto w-full max-w-[1040px] px-4 sm:px-6 lg:px-8 pt-2 pb-36 lg:pb-14">
          <Screen />
        </main>
        <BottomNav route={route} go={nav.go} openAdd={nav.openAdd} />
      </div>
      <AddSheet state={addSheet} onClose={() => setAddSheet(null)} />
      <TransactionSheet tx={txSheet} onClose={() => setTxSheet(null)} />
      <CycleSheet open={cycleOpen} onClose={() => setCycleOpen(false)} />
      <QuickAddLink />
    </NavContext.Provider>
  );
}

const greeting = (now) => {
  const h = now.getHours();
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
};

const formatDesktopDate = (now) =>
  now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

const formatCompactDate = (now) =>
  now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

export function BrandMark({ size = 36 }) {
  return (
    <span
      className="bg-brand text-brand-fg shadow-brand inline-flex items-center justify-center shrink-0 rounded-[12px] border border-white/10"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg width={size * 0.6} height={size * 0.6} viewBox="0 0 24 24" fill="none">
        <rect x="3" y="4.5" width="18" height="15" rx="3.2" stroke="currentColor" strokeWidth="1.8" />
        <path d="M6.5 16h11" stroke="currentColor" strokeOpacity="0.38" strokeWidth="1.35" strokeLinecap="round" />
        <path d="M6.5 13.4c2.3 0 3.2-3.9 5.6-3.9 1.8 0 2.5-1.5 4.8-1.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="17.2" cy="8" r="1.4" fill="currentColor" />
      </svg>
    </span>
  );
}

function SyncDot() {
  const { syncStatus } = useStore();
  const map = {
    synced: { icon: <Cloud size={17} />, label: 'Synced to cloud backup', cls: 'text-accent' },
    connecting: { icon: <RefreshCw size={15} className="anim-spin" />, label: 'Connecting to cloud', cls: 'text-subtle' },
    offline: { icon: <CloudOff size={17} />, label: 'Offline — saved on this device', cls: 'text-subtle' },
    error: { icon: <CloudOff size={17} />, label: 'Cloud sync error — saved on this device', cls: 'text-warn' },
    off: null
  };
  const s = map[syncStatus];
  if (!s) return null;
  return <span className={cx('w-9 h-9 inline-flex items-center justify-center shrink-0', s.cls)} title={s.label} aria-label={s.label} role="img">{s.icon}</span>;
}

function Header({ route, msLeft, weeks, nav, name, now }) {
  const title = TITLES[route];
  return (
    <header className="sticky top-0 z-40 glass no-print safe-top lg:bg-bg/85 lg:backdrop-blur-md lg:border-b lg:border-line/60">
      <div className="mx-auto max-w-[1040px] h-[66px] lg:h-[74px] px-4 sm:px-6 lg:px-8 flex items-center gap-2 sm:gap-2.5">
        {title ? (
          <h1 className="flex-1 min-w-0 font-serif-display text-[26px] lg:text-[28px] font-semibold text-ink truncate leading-tight">
            {title}
          </h1>
        ) : (
          <div className="flex-1 min-w-0 flex items-center gap-2.5 sm:gap-3">
            <span className="lg:hidden"><BrandMark size={34} /></span>
            <div className="min-w-0">
              <p className="hidden lg:block font-mono-num text-[11px] uppercase tracking-[0.08em] text-subtle leading-none mb-1.5 truncate">
                {formatDesktopDate(now)}
              </p>
              <h1 className="font-serif-display text-[17px] sm:text-[23px] lg:text-[26px] font-semibold text-ink leading-none truncate">
                {greeting(now)}{name ? `, ${name}` : ''}
              </h1>
              <p className="lg:hidden font-mono-num text-[10.5px] sm:text-[11px] text-muted mt-1 leading-none truncate">
                {formatCompactDate(now)}
              </p>
            </div>
          </div>
        )}
        <SyncDot />
        <button
          type="button"
          onClick={nav.openCycle}
          className="press h-8 sm:h-9 px-2.5 sm:px-3 rounded-full bg-surface border border-line hover:border-line-strong shadow-card text-[11.5px] sm:text-[12.5px] font-mono-num font-medium text-ink inline-flex items-center gap-1 sm:gap-1.5 shrink-0 transition"
          aria-label={`Cycle ${weeks}, ends in ${formatCountdown(msLeft)}. Open cycle details`}
        >
          <Timer size={13} className="text-brand shrink-0 sm:w-[14px] sm:h-[14px]" aria-hidden="true" />
          <span>{formatCountdown(msLeft)}</span>
        </button>
        <IconButton
          label="Settings"
          onClick={() => nav.go('settings')}
          className={cx('lg:hidden bg-surface border border-line shadow-card', route === 'settings' && 'text-brand border-brand/30 bg-brand-soft')}
          size={36}
        >
          <SettingsIcon size={17} />
        </IconButton>
      </div>
    </header>
  );
}

const TABS = [
  { id: 'home', label: 'Home', Icon: House },
  { id: 'activity', label: 'Activity', Icon: ListOrdered },
  { id: 'add' },
  { id: 'insights', label: 'Insights', Icon: ChartPie },
  { id: 'plan', label: 'Plan', Icon: CalendarCheck }
];

function BottomNav({ route, go, openAdd }) {
  return (
    <nav className="fixed bottom-0 inset-x-0 z-50 no-print lg:hidden px-3.5 pointer-events-none" aria-label="Main" style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}>
      <div className="pointer-events-auto mx-auto max-w-[460px] grid grid-cols-5 h-[66px] px-1.5 rounded-[24px] glass border border-line-strong/60 shadow-pop">
        {TABS.map((t) => {
          if (t.id === 'add') {
            return (
              <div key="add" className="flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => openAdd({ type: 'expense' })}
                  aria-label="Add transaction"
                  className="press w-[54px] h-[54px] -mt-6 rounded-[18px] bg-brand-grad text-brand-fg shadow-brand inline-flex items-center justify-center ring-[3.5px] ring-[var(--bg)]"
                >
                  <Plus size={25} strokeWidth={2.5} />
                </button>
              </div>
            );
          }
          const active = route === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => go(t.id)}
              aria-current={active ? 'page' : undefined}
              className={cx('relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition', active ? 'text-brand-strong font-semibold' : 'text-subtle hover:text-ink')}
            >
              <span className={cx('w-11 h-7 rounded-[11px] inline-flex items-center justify-center transition', active && 'bg-brand-soft')}>
                <t.Icon size={19.5} strokeWidth={active ? 2.3 : 1.85} />
              </span>
              <span className="leading-none">{t.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

function SideRail({ route, go, openAdd, openCycle, weeks, msLeft, isDark, onToggleTheme }) {
  const items = [...TABS.filter((t) => t.id !== 'add'), { id: 'settings', label: 'Settings', Icon: SettingsIcon }];
  return (
    <aside className="hidden lg:flex fixed inset-y-0 left-0 w-64 flex-col border-r border-line bg-surface/85 backdrop-blur-xl px-4 py-6 no-print" aria-label="Main">
      <div className="px-2 mb-7 flex items-center gap-3">
        <BrandMark size={38} />
        <div className="min-w-0">
          <p className="font-serif-display text-[20px] font-semibold text-ink leading-none truncate">BudgetFlow</p>
          <p className="text-[11.5px] text-subtle mt-1 leading-none truncate">Know where it goes.</p>
        </div>
      </div>

      <button
        type="button"
        onClick={() => openAdd({ type: 'expense' })}
        className="press h-11 mb-6 px-4 rounded-[14px] bg-brand-grad text-brand-fg shadow-brand text-[14.5px] font-semibold tracking-[-0.01em] inline-flex items-center justify-center gap-2 hover:brightness-[1.06]"
      >
        <Plus size={18} strokeWidth={2.4} /> New entry
      </button>

      <p className="eyebrow px-3 mb-2">Ledger</p>
      <nav className="flex flex-col gap-1 flex-1">
        {items.map((t) => {
          const active = route === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => go(t.id)}
              aria-current={active ? 'page' : undefined}
              className={cx(
                'relative h-10 px-3 rounded-[13px] inline-flex items-center gap-3 text-[14.5px] transition',
                active ? 'bg-brand-soft text-brand-strong font-semibold' : 'text-muted font-medium hover:text-ink hover:bg-surface-2'
              )}
            >
              {active && <span className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-5 rounded-r-full bg-brand" aria-hidden="true" />}
              <t.Icon size={18.5} strokeWidth={active ? 2.25 : 1.85} />
              <span className="truncate">{t.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="mt-auto pt-4 flex flex-col gap-2.5">
        <button
          type="button"
          onClick={openCycle}
          aria-label={`Cycle ${weeks} status: ${formatCountdown(msLeft)} remaining`}
          className="press w-full text-left rounded-[16px] bg-surface-2/85 hover:bg-surface-2 border border-line hover:border-line-strong p-3.5 transition group"
        >
          <span className="flex items-center justify-between gap-2">
            <span className="eyebrow text-[10px] inline-flex items-center gap-1.5 text-muted">
              <Timer size={12} className="text-brand" aria-hidden="true" />
              Cycle {weeks}
            </span>
            <ChevronRight size={13} className="text-subtle group-hover:text-ink transition" aria-hidden="true" />
          </span>
          <span className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="font-mono-num text-[17px] font-semibold text-ink">{formatCountdown(msLeft)}</span>
            <span className="text-[11px] text-subtle">left</span>
          </span>
        </button>

        <div className="pt-2 border-t border-line">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="press w-full h-9 px-3 rounded-[12px] text-[13px] font-medium text-muted hover:text-ink hover:bg-surface-2 inline-flex items-center justify-between transition"
          >
            <span className="inline-flex items-center gap-2">
              {isDark ? <Sun size={15} className="text-brand" aria-hidden="true" /> : <Moon size={15} className="text-brand" aria-hidden="true" />}
              <span>{isDark ? 'Light mode' : 'Dark mode'}</span>
            </span>
            <span className="font-mono-num text-[10px] uppercase tracking-[0.08em] text-subtle">
              {isDark ? 'Dark' : 'Light'}
            </span>
          </button>
        </div>
      </div>
    </aside>
  );
}

