import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  loadState, scheduleSaveState, hasStoredState, snapshotLegacyData, normalizeCategories, normalizeTransactions,
  normalizeState, clearAllData, sortCategories
} from '../lib/storage.js';
import { renewCycles, cycleEndFor } from '../lib/cycle.js';
import {
  addTransactions, removeTransaction, replaceTransaction, restoreTransaction, applyTransactionImpact,
  newId, buildTransaction, INCOME_CATEGORY
} from '../lib/transactions.js';
import { dailyBudget, updateStreak, advanceDue } from '../lib/analytics.js';
import { localDayKey, isoForDay } from '../lib/dates.js';
import { periodStartFor } from '../lib/cycle.js';
import { merchantKey, learnRule } from '../lib/merchants.js';
import { applyPack } from '../lib/importpack.js';
import { roundMoney } from '../lib/money.js';
import { wasmHomeDashboard, wasmAdvanceSchedule } from '../lib/wasm.js';

const StoreContext = createContext(null);
const StateContext = createContext(null);
const ActionsContext = createContext(null);
const NowContext = createContext(null);
const DayContext = createContext(null);
const CurrencyContext = createContext('$');
const SyncContext = createContext({ syncStatus: 'off', ready: true });

export const useStore = () => {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside StoreProvider');
  return ctx;
};

// Granular hooks so components only re-render when the slice they actually read changes.
export const useStoreState = () => {
  const s = useContext(StateContext);
  if (!s) throw new Error('useStoreState must be used inside StoreProvider');
  return s;
};
export const useStoreActions = () => {
  const a = useContext(ActionsContext);
  if (!a) throw new Error('useStoreActions must be used inside StoreProvider');
  return a;
};
export const useStoreNow = () => {
  const n = useContext(NowContext);
  if (!n) throw new Error('useStoreNow must be used inside StoreProvider');
  return n;
};
export const useStoreDay = () => useContext(DayContext);
export const useStoreCurrency = () => useContext(CurrencyContext);
export const useStoreSync = () => useContext(SyncContext);

// Ticks once per minute (matching countdown precision) and dedupes visibility wakeups.
const useNow = (intervalMs = 60000) => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => {
      const next = new Date();
      setNow((prev) => (Math.floor(prev.getTime() / 60000) === Math.floor(next.getTime() / 60000) ? prev : next));
    };
    const t = setInterval(tick, intervalMs);
    const onVisible = () => { if (document.visibilityState === 'visible') tick(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
  }, [intervalMs]);
  return now;
};

const listOps = (update, key) => ({
  add: (item) => {
    const full = { id: newId(), createdAt: new Date().toISOString(), ...item };
    update((s) => ({ ...s, [key]: [...s[key], full] }));
    return full;
  },
  update: (id, patch) => update((s) => ({ ...s, [key]: s[key].map((x) => (x.id === id ? { ...x, ...patch } : x)) })),
  remove: (id) => update((s) => ({ ...s, [key]: s[key].filter((x) => x.id !== id) }))
});

export function StoreProvider({ children, onEvent }) {
  const bootRef = useRef(null);
  if (!bootRef.current) {
    snapshotLegacyData();
    const hadStorage = hasStoredState();
    const initial = loadState();
    const hadLegacyFix = initial.transactions.some((t) => t.recurringSourceId === 'legacy');
    bootRef.current = { initial, skipInitialSave: hadStorage && !hadLegacyFix };
  }
  const [state, setState] = useState(() => bootRef.current.initial);
  const [syncStatus, setSyncStatus] = useState('off');
  const [ready, setReady] = useState(() => !bootRef.current.initial.prefs.cloudSync);
  const [writeTick, setWriteTick] = useState(0);
  const now = useNow();
  const dayKey = useMemo(() => localDayKey(now), [now]);
  const savedRef = useRef(bootRef.current.skipInitialSave ? bootRef.current.initial : null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const sync = useRef({ phase: 'off', pending: [], base: null, lastRemote: null, handle: null });
  const eventRef = useRef(onEvent);
  eventRef.current = onEvent;
  const emit = (type, payload) => eventRef.current?.(type, payload);

  // Persist every change asynchronously (coalesced) to the legacy localStorage keys.
  // Existing installs with no legacy migration skip redundant boot-time serialization.
  useEffect(() => {
    if (savedRef.current === state) return;
    scheduleSaveState(state, savedRef.current);
    savedRef.current = state;
  }, [state]);

  const update = useCallback((fn) => {
    setState((s) => fn(s));
    if (sync.current.phase === 'pending') sync.current.pending.push(fn);
  }, []);

  // ---- Cloud sync lifecycle (lazy-loaded ONLY when cloudSync is enabled) ----
  const cloudSync = state.prefs.cloudSync;
  useEffect(() => {
    const s = sync.current;
    if (!cloudSync) {
      s.phase = 'off';
      setSyncStatus('off');
      setReady(true);
      return undefined;
    }
    let cancelled = false;
    let bootTimer = null;
    let bootIdle = null;
    let fallback = null;
    let onlineHandler = null;

    const beginSync = () => {
      if (cancelled) return;
      s.phase = 'pending';
      s.pending = [];
      s.base = stateRef.current;
      s.lastRemote = null;
      s.handle = null;
      fallback = setTimeout(() => {
        if (!cancelled && s.phase === 'pending') { setReady(true); setSyncStatus((st) => (st === 'connecting' ? 'offline' : st)); }
      }, 6000);

      const onRemote = (remote) => {
        if (cancelled) return;
        const slice = {
          categories: normalizeCategories(remote.categories) || [],
          transactions: normalizeTransactions(remote.transactions)
        };
        if (s.phase === 'pending') {
          if (slice.categories.length === 0) {
            // Nothing in the cloud yet: upload what this device has.
            s.lastRemote = { categories: [], transactions: [], weeksTracked: null };
            s.phase = 'live';
            s.pending = [];
            setWriteTick((n) => n + 1);
          } else {
            const base = { ...s.base, ...slice, weeksTracked: remote.weeksTracked || s.base.weeksTracked };
            const replayed = s.pending.reduce((acc, fn) => fn(acc), base);
            s.lastRemote = { ...slice, weeksTracked: remote.weeksTracked };
            s.phase = 'live';
            s.pending = [];
            setState(replayed);
          }
          setReady(true);
          setSyncStatus('synced');
          return;
        }
        const next = { ...slice, weeksTracked: remote.weeksTracked || stateRef.current.weeksTracked };
        s.lastRemote = next;
        setState((cur) => ({ ...cur, ...next }));
      };

      startCloud({ onRemote, onStatus: (st) => !cancelled && setSyncStatus(st) })
        .then((handle) => {
          if (cancelled) { handle.stop(); return; }
          s.handle = handle;
          setWriteTick((n) => n + 1);
        })
        .catch(() => {
          if (cancelled) return;
          setSyncStatus('offline');
          setReady(true);
        });
    };

    // Skip parsing Firebase (~580KB) while offline; wait until connectivity returns.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      s.phase = 'off';
      setSyncStatus('offline');
      setReady(true);
      onlineHandler = () => {
        if (onlineHandler && typeof window !== 'undefined') {
          window.removeEventListener('online', onlineHandler);
          onlineHandler = null;
        }
        beginSync();
      };
      if (typeof window !== 'undefined') window.addEventListener('online', onlineHandler);
    } else if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      // Defer loading Firebase until after initial paint so cold start stays instant on old phones.
      bootIdle = window.requestIdleCallback(() => { bootIdle = null; beginSync(); }, { timeout: 250 });
    } else {
      bootTimer = setTimeout(() => { bootTimer = null; beginSync(); }, 100);
    }

    return () => {
      cancelled = true;
      if (bootTimer !== null) clearTimeout(bootTimer);
      if (bootIdle !== null && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(bootIdle);
      }
      if (fallback !== null) clearTimeout(fallback);
      if (onlineHandler && typeof window !== 'undefined') window.removeEventListener('online', onlineHandler);
      s.handle?.stop();
      s.handle = null;
      s.phase = 'off';
    };
  }, [cloudSync]);

  // Mirror budget data to the cloud when it changes.
  useEffect(() => {
    const s = sync.current;
    if (s.phase !== 'live' || !s.handle) return;
    const next = { categories: state.categories, transactions: state.transactions, weeksTracked: state.weeksTracked };
    const prev = s.lastRemote;
    if (prev && prev.categories === next.categories && prev.transactions === next.transactions && prev.weeksTracked === next.weeksTracked) return;
    s.lastRemote = next;
    s.handle.write(prev, next)
      .then(() => setSyncStatus('synced'))
      .catch(() => setSyncStatus('error'));
  }, [state.categories, state.transactions, state.weeksTracked, writeTick]);

  // ---- Automatic cycle renewal ----
  useEffect(() => {
    if (!ready) return;
    const end = cycleEndFor(stateRef.current.cycleStartDate);
    if (Number.isNaN(end.getTime()) || now < end) return;
    const result = renewCycles(stateRef.current, now);
    if (!result.renewed) return;
    update((s) => {
      const r = renewCycles(s, now);
      if (!r.renewed) return s;
      const achievements = r.noOverdraft && !s.achievements.includes('no_overdraft') ? [...s.achievements, 'no_overdraft'] : s.achievements;
      return { ...r.state, achievements };
    });
    emit('cycle', { weeks: result.state.weeksTracked, renewed: result.renewed });
  }, [ready, now, update]);

  // ---- Under-budget streak ----
  useEffect(() => {
    if (!ready) return;
    const s = stateRef.current;
    // Fast-path: once today's streak is recorded, avoid scanning transactions again today.
    if (s.streak.lastDate === dayKey) return;
    const nowDate = new Date();
    const { todaySpent } = wasmHomeDashboard(s, nowDate);
    const next = updateStreak({
      streak: s.streak.count,
      lastDate: s.streak.lastDate,
      todaySpent,
      dailyLimit: dailyBudget(s.categories),
      now: nowDate
    });
    if (!next) return;
    const unlocked = [];
    if (next.streak >= 7 && !s.achievements.includes('7day')) unlocked.push('7day');
    if (next.streak >= 30 && !s.achievements.includes('30day')) unlocked.push('30day');
    update((cur) => ({
      ...cur,
      streak: { count: next.streak, lastDate: next.lastDate },
      achievements: unlocked.length ? [...cur.achievements, ...unlocked] : cur.achievements
    }));
    unlocked.forEach((a) => emit('achievement', a));
  }, [ready, dayKey, state.transactions, update]);

  // ---- Auto-post due recurring schedules (paycheques & scheduled expenses) ----
  useEffect(() => {
    if (!ready) return;
    const curState = stateRef.current;
    const list = curState.schedules || [];
    if (!list.length) return;
    const dueNames = [];
    for (let i = 0; i < list.length; i += 1) {
      const sc = list[i];
      if (sc.active !== false && sc.autoPost !== false && sc.nextRun && sc.nextRun <= dayKey && sc.amount > 0) {
        const isIncome = sc.type === 'income';
        const hasCat = isIncome || curState.categories.some((c) => c.id === sc.categoryId);
        if (hasCat) dueNames.push(sc.name || (isIncome ? 'Scheduled income' : 'Scheduled expense'));
      }
    }
    if (!dueNames.length) return;

    update((cur) => {
      const curSchedules = cur.schedules || [];
      const created = [];
      let changed = false;
      const nextSchedules = curSchedules.map((sc) => {
        if (sc.active === false || sc.autoPost === false || !sc.nextRun || sc.nextRun > dayKey || !(sc.amount > 0)) return sc;
        let runKey = sc.nextRun;
        let lastPosted = sc.lastRun || null;
        let steps = 0;
        while (runKey && runKey <= dayKey && steps < 12) {
          const isIncome = sc.type === 'income';
          const cat = isIncome ? INCOME_CATEGORY : cur.categories.find((c) => c.id === sc.categoryId);
          if (cat) {
            created.push(buildTransaction({
              type: isIncome ? 'income' : 'expense',
              amount: roundMoney(sc.amount),
              description: sc.name || (isIncome ? 'Scheduled income' : 'Scheduled expense'),
              category: cat,
              date: isoForDay(runKey),
              tags: sc.tags || [],
              extra: { scheduleId: sc.id }
            }));
          }
          lastPosted = runKey;
          const next = wasmAdvanceSchedule(runKey, sc.frequency || 'monthly');
          if (!next || next === runKey) break;
          runKey = next;
          steps += 1;
        }
        if (steps === 0) return sc;
        changed = true;
        return { ...sc, nextRun: runKey, lastRun: lastPosted };
      });
      if (!changed) return cur;
      const withTxs = created.length ? addTransactions(cur, created) : cur;
      return { ...withTxs, schedules: nextSchedules };
    });
    emit('schedule', { count: dueNames.length, names: dueNames });
  }, [ready, dayKey, state.schedules, update]);

  // ---- Actions ----
  const actions = useMemo(() => {
    const goals = listOps(update, 'goals');
    const subscriptions = listOps(update, 'subscriptions');
    const bills = listOps(update, 'bills');
    const netWorth = listOps(update, 'netWorth');
    const wishlist = listOps(update, 'wishlist');
    const templates = listOps(update, 'templates');
    const schedules = listOps(update, 'schedules');

    const logExpense = (s, { amount, description, categoryId, tags = [] }) => {
      const category = s.categories.find((c) => c.id === categoryId);
      if (!category || !(amount > 0)) return s;
      return addTransactions(s, [buildTransaction({ type: 'expense', amount, description, category, tags })]);
    };

    const removeMany = (s, match) => {
      const toRemove = s.transactions.filter(match);
      if (!toRemove.length) return s;
      let categories = s.categories;
      const ids = new Set();
      for (let i = 0; i < toRemove.length; i += 1) {
        ids.add(toRemove[i].id);
        categories = applyTransactionImpact(categories, toRemove[i], -1);
      }
      return { ...s, categories, transactions: s.transactions.filter((t) => !ids.has(t.id)) };
    };

    return {
      addTransactions: (txs) => update((s) => addTransactions(s, txs)),
      deleteTransaction: (id) => {
        const tx = stateRef.current.transactions.find((t) => t.id === id);
        update((s) => removeTransaction(s, id));
        return tx;
      },
      restoreTransaction: (tx) => update((s) => restoreTransaction(s, tx)),
      restoreTransactions: (txList) => update((s) => {
        if (!Array.isArray(txList) || !txList.length) return s;
        return txList.reduce((acc, tx) => restoreTransaction(acc, tx), s);
      }),
      restoreEditedTransactions: (prevList) => update((s) => {
        if (!Array.isArray(prevList) || !prevList.length) return s;
        return prevList.reduce((acc, prevTx) => replaceTransaction(acc, prevTx), s);
      }),
      bulkUpdateTransactions: (ids, { categoryId, addTag, removeTag } = {}) => {
        const set = new Set(ids);
        if (!set.size) return [];
        const cur = stateRef.current;
        const prevList = cur.transactions.filter((t) => set.has(t.id) && t.type !== 'system');
        if (!prevList.length) return [];
        update((s) => {
          const cat = categoryId ? s.categories.find((c) => c.id === categoryId) : null;
          let nextState = s;
          for (let i = 0; i < prevList.length; i += 1) {
            const orig = nextState.transactions.find((t) => t.id === prevList[i].id);
            if (!orig || orig.type === 'system') continue;
            const patch = { ...orig, updatedAt: new Date().toISOString() };
            if (cat && (orig.type || 'expense') === 'expense' && orig.categoryId !== cat.id) {
              patch.categoryId = cat.id;
              patch.categoryName = cat.name;
              if (patch.source === 'import') {
                const inPeriod = new Date(patch.date) >= periodStartFor(cat, nextState.cycleStartDate);
                if (inPeriod) delete patch.affectsBalance; else patch.affectsBalance = false;
              }
            }
            if (addTag) {
              const curTags = Array.isArray(patch.tags) ? patch.tags : [];
              if (!curTags.includes(addTag)) patch.tags = [...curTags, addTag];
            }
            if (removeTag) {
              const curTags = Array.isArray(patch.tags) ? patch.tags : [];
              patch.tags = curTags.filter((x) => x !== removeTag);
            }
            nextState = replaceTransaction(nextState, patch);
          }
          return nextState;
        });
        return prevList;
      },
      editTransaction: (tx) => update((s) => {
        const prev = s.transactions.find((t) => t.id === tx.id);
        let next = { ...tx, updatedAt: new Date().toISOString() };
        // Imported entries count toward balances only inside the current period.
        if (next.source === 'import') {
          const cat = s.categories.find((c) => c.id === next.categoryId);
          const inPeriod = cat && new Date(next.date) >= periodStartFor(cat, s.cycleStartDate);
          if (inPeriod) delete next.affectsBalance; else next = { ...next, affectsBalance: false };
        }
        let state = replaceTransaction(s, next);
        // Re-categorising an imported / Apple Pay entry teaches the auto-sort.
        if (prev && (next.source === 'import' || next.source === 'applepay') && prev.categoryId !== next.categoryId && (next.type || 'expense') === 'expense') {
          const key = merchantKey(next.originalDescription || next.description);
          if (key) state = { ...state, importRules: learnRule(state.importRules, { key, categoryId: next.categoryId }) };
        }
        return state;
      }),
      removeTransactions: (ids) => {
        const set = new Set(ids);
        const removed = stateRef.current.transactions.filter((t) => set.has(t.id));
        update((s) => removeMany(s, (t) => set.has(t.id)));
        return removed;
      },
      importBatch: ({ transactions, rules, profiles }) => update((s) => {
        const state = addTransactions(s, transactions);
        return { ...state, importRules: rules ?? s.importRules, importProfiles: profiles ? { ...s.importProfiles, ...profiles } : s.importProfiles };
      }),
      importPack: (pack) => {
        const batchId = newId();
        const preview = applyPack(stateRef.current, pack, batchId);
        update((s) => {
          const r = applyPack(s, pack, batchId);
          return addTransactions(r.state, r.transactions);
        });
        return preview;
      },
      undoImport: (batchId) => update((s) => removeMany(s, (t) => t.importBatch === batchId)),
      setRules: (rules) => update((s) => ({ ...s, importRules: rules })),

      addCategory: (cat) => {
        const id = newId();
        update((s) => ({
          ...s,
          categories: [...s.categories, {
            id, pinned: false, frequency: 'weekly', icon: 'circle', ...cat,
            limit: roundMoney(cat.limit), balance: roundMoney(cat.balance ?? cat.limit),
            order: Math.max(-1, ...s.categories.map((c) => c.order ?? 0)) + 1
          }]
        }));
        return id;
      },
      updateCategory: (id, patch) => update((s) => ({
        ...s,
        categories: s.categories.map((c) => (c.id === id ? { ...c, ...patch } : c)),
        transactions: patch.name
          ? s.transactions.map((t) => (t.categoryId === id ? { ...t, categoryName: patch.name } : t))
          : s.transactions
      })),
      deleteCategory: (id) => update((s) => ({ ...s, categories: s.categories.filter((c) => c.id !== id) })),
      togglePin: (id) => update((s) => ({ ...s, categories: s.categories.map((c) => (c.id === id ? { ...c, pinned: !c.pinned } : c)) })),
      moveCategory: (id, dir) => update((s) => {
        const ordered = sortCategories(s.categories.map((c) => ({ ...c, pinned: false }))).map((c) => c.id);
        const i = ordered.indexOf(id);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= ordered.length) return s;
        [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
        return { ...s, categories: s.categories.map((c) => ({ ...c, order: ordered.indexOf(c.id) })) };
      }),
      applyTuneUp: (proposals) => update((s) => ({
        ...s,
        categories: s.categories.map((c) => {
          const p = proposals.find((x) => String(x.id) === c.id);
          const limit = Number(p?.newLimit);
          return p && Number.isFinite(limit) && limit >= 0 ? { ...c, limit: roundMoney(limit) } : c;
        })
      })),

      setPrefs: (patch) => update((s) => ({ ...s, prefs: { ...s.prefs, ...patch } })),
      setTags: (tags) => update((s) => ({ ...s, tags })),

      goals: {
        ...goals,
        deposit: (id, amount) => {
          const goal = stateRef.current.goals.find((g) => g.id === id);
          const reached = goal && goal.saved < goal.target && goal.saved + amount >= goal.target;
          update((s) => ({
            ...s,
            goals: s.goals.map((g) => (g.id === id
              ? { ...g, saved: roundMoney(g.saved + amount), deposits: [...(g.deposits || []), { amount, date: new Date().toISOString() }] }
              : g))
          }));
          return reached;
        },
        withdraw: (id, amount) => update((s) => ({
          ...s,
          goals: s.goals.map((g) => (g.id === id
            ? { ...g, saved: roundMoney(Math.max(0, g.saved - amount)), deposits: [...(g.deposits || []), { amount: -amount, date: new Date().toISOString() }] }
            : g))
        }))
      },
      subscriptions: {
        ...subscriptions,
        toggle: (id) => update((s) => ({ ...s, subscriptions: s.subscriptions.map((x) => (x.id === id ? { ...x, active: !x.active } : x)) })),
        markPaid: (id, { log, amount, categoryId } = {}) => update((s) => {
          const sub = s.subscriptions.find((x) => x.id === id);
          if (!sub) return s;
          const next = {
            ...s,
            subscriptions: s.subscriptions.map((x) => (x.id === id
              ? { ...x, nextDue: advanceDue(x.nextDue || localDayKey(), x.frequency), lastPaid: localDayKey() }
              : x))
          };
          const paidAmount = Number.isFinite(amount) && amount > 0 ? roundMoney(amount) : sub.amount;
          return log ? logExpense(next, { amount: paidAmount, description: sub.name, categoryId: categoryId || sub.categoryId, tags: ['bills'] }) : next;
        })
      },
      bills: {
        ...bills,
        markPaid: (id, { log, amount, categoryId } = {}) => update((s) => {
          const d = new Date();
          const bill = s.bills.find((b) => b.id === id);
          if (!bill) return s;
          const next = { ...s, bills: s.bills.map((b) => (b.id === id ? { ...b, lastPaidMonth: `${d.getFullYear()}-${d.getMonth()}` } : b)) };
          const paidAmount = Number.isFinite(amount) && amount > 0 ? roundMoney(amount) : bill.amount;
          return log ? logExpense(next, { amount: paidAmount, description: bill.name, categoryId: categoryId || bill.categoryId, tags: ['bills'] }) : next;
        }),
        markUnpaid: (id) => update((s) => ({ ...s, bills: s.bills.map((b) => (b.id === id ? { ...b, lastPaidMonth: null } : b)) }))
      },
      netWorth,
      wishlist: {
        ...wishlist,
        togglePurchased: (id) => update((s) => ({ ...s, wishlist: s.wishlist.map((w) => (w.id === id ? { ...w, purchased: !w.purchased } : w)) }))
      },
      templates: {
        ...templates,
        run: (id) => {
          const cur = stateRef.current;
          const tpl = (cur.templates || []).find((x) => x.id === id);
          if (!tpl || !(tpl.amount > 0)) return null;
          const isIncome = tpl.type === 'income';
          const cat = isIncome ? INCOME_CATEGORY : cur.categories.find((c) => c.id === tpl.categoryId);
          if (!cat) return null;
          const tx = buildTransaction({
            type: isIncome ? 'income' : 'expense',
            amount: roundMoney(tpl.amount),
            description: tpl.description || tpl.name || (isIncome ? 'Income' : cat.name),
            category: cat,
            tags: tpl.tags || []
          });
          update((s) => addTransactions(s, [tx]));
          return tx;
        }
      },
      schedules: {
        ...schedules,
        toggle: (id) => update((s) => ({ ...s, schedules: (s.schedules || []).map((x) => (x.id === id ? { ...x, active: x.active === false } : x)) })),
        runNow: (id) => {
          const cur = stateRef.current;
          const sc = (cur.schedules || []).find((x) => x.id === id);
          if (!sc || !(sc.amount > 0)) return null;
          const isIncome = sc.type === 'income';
          const cat = isIncome ? INCOME_CATEGORY : cur.categories.find((c) => c.id === sc.categoryId);
          if (!cat) return null;
          const todayKey = localDayKey();
          const tx = buildTransaction({
            type: isIncome ? 'income' : 'expense',
            amount: roundMoney(sc.amount),
            description: sc.name || (isIncome ? 'Income' : cat.name),
            category: cat,
            tags: sc.tags || [],
            extra: { scheduleId: sc.id }
          });
          const nextRun = wasmAdvanceSchedule(sc.nextRun && sc.nextRun >= todayKey ? sc.nextRun : todayKey, sc.frequency || 'monthly');
          update((s) => ({
            ...addTransactions(s, [tx]),
            schedules: (s.schedules || []).map((x) => (x.id === id ? { ...x, nextRun, lastRun: todayKey } : x))
          }));
          return tx;
        }
      },

      restoreBackup: (restored) => update(() => restored),
      resetAll: () => {
        clearAllData();
        savedRef.current = null;
        update((s) => {
          const fresh = normalizeState({ prefs: { theme: s.prefs.theme, cloudSync: s.prefs.cloudSync } });
          fresh.cycleStartDate = new Date().toISOString();
          return fresh;
        });
      }
    };
  }, [update]);

  const syncMeta = useMemo(() => ({ syncStatus, ready }), [syncStatus, ready]);
  const value = useMemo(() => ({ state, actions, now, syncStatus, ready }), [state, actions, now, syncStatus, ready]);
  return (
    <ActionsContext.Provider value={actions}>
      <SyncContext.Provider value={syncMeta}>
        <NowContext.Provider value={now}>
          <DayContext.Provider value={dayKey}>
            <CurrencyContext.Provider value={state.prefs.currency}>
              <StateContext.Provider value={state}>
                <StoreContext.Provider value={value}>{children}</StoreContext.Provider>
              </StateContext.Provider>
            </CurrencyContext.Provider>
          </DayContext.Provider>
        </NowContext.Provider>
      </SyncContext.Provider>
    </ActionsContext.Provider>
  );
}

// Indirection so tests / offline builds can stub the cloud module.
const startCloud = async (opts) => {
  const mod = await import('../lib/sync.js');
  return mod.startSync(opts);
};
