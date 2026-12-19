// localStorage persistence. The keys below are the ones the legacy app used;
// they are read and written unchanged so existing data carries over.

import { CURRENCIES } from './money.js';
import { startOfWeekSunday } from './dates.js';

export const KEYS = {
  categories: 'cats_v33',
  transactions: 'tx_v33',
  weeksTracked: 'meta_v33',
  cycleStartDate: 'cycle_start_v2',
  cycleHistory: 'cycle_history_v2',
  goals: 'savings_goals_v2',
  subscriptions: 'subscriptions_v2',
  bills: 'bills_v2',
  netWorth: 'net_worth_v2',
  wishlist: 'wishlist_v2',
  tags: 'tags_v2',
  streak: 'streak_v2',
  streakDate: 'last_streak_date_v2',
  achievements: 'achievements_v2',
  onboarded: 'onboarding_done_v2',
  name: 'user_name',
  currency: 'currency',
  dailyLimit: 'daily_spend_limit',
  alertThreshold: 'tx_alert_threshold',
  geminiKey: 'gemini_key',
  aiModel: 'ai_model',
  theme: 'theme_pref',
  palette: 'theme_palette',
  cloudSync: 'cloud_sync',
  importRules: 'import_rules_v1',
  importProfiles: 'import_profiles_v1',
  snapshot: 'bf_pre_v4_snapshot'
};

export const DEFAULT_PALETTE = 'sage';

export const THEME_PALETTES = [
  {
    id: 'sage',
    name: 'Sage Ledger',
    tagline: 'Forest ink & warm vellum',
    swatches: {
      light: { bg: '#f5f2eb', surface: '#ffffff', brand: '#0f7656', hero: '#163329' },
      dark: { bg: '#0c100e', surface: '#141a17', brand: '#34d399', hero: '#183027' }
    }
  },
  {
    id: 'slate',
    name: 'Nordic Slate',
    tagline: 'Deep fjord & mineral paper',
    swatches: {
      light: { bg: '#f2f4f5', surface: '#ffffff', brand: '#0e6678', hero: '#172e3d' },
      dark: { bg: '#0b1014', surface: '#131a20', brand: '#38bdf8', hero: '#192f40' }
    }
  },
  {
    id: 'terracotta',
    name: 'Warm Terracotta',
    tagline: 'Kiln sienna & raw linen',
    swatches: {
      light: { bg: '#f6f2eb', surface: '#fffdf9', brand: '#b54724', hero: '#382118' },
      dark: { bg: '#120e0c', surface: '#1b1512', brand: '#f08358', hero: '#392219' }
    }
  },
  {
    id: 'cobalt',
    name: 'Cobalt Ink',
    tagline: 'Prussian ink & archival folio',
    swatches: {
      light: { bg: '#f3f4f8', surface: '#ffffff', brand: '#2350c6', hero: '#18264a' },
      dark: { bg: '#0b0e16', surface: '#131826', brand: '#6ea0ff', hero: '#1c2b52' }
    }
  },
  {
    id: 'graphite',
    name: 'Atelier Ink',
    tagline: 'Carbon charcoal & bone',
    swatches: {
      light: { bg: '#f4f3ef', surface: '#ffffff', brand: '#1f1f1c', hero: '#242420' },
      dark: { bg: '#0d0d0c', surface: '#161614', brand: '#e7e5dd', hero: '#272723' }
    }
  }
];

export const getPalette = (id) => THEME_PALETTES.find((p) => p.id === id) || THEME_PALETTES[0];

export const GEMINI_MODELS = [
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', note: 'Best quality' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', note: 'Faster' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite', note: 'Lightest' }
];

export const DEFAULT_TAGS = ['food', 'transport', 'fun', 'bills', 'health'];

export const INITIAL_CATEGORIES = [
  { id: '1', name: 'Grocery', limit: 70, balance: 70, icon: 'apple', frequency: 'weekly', color: 'text-neon-green', pinned: false, order: 0 },
  { id: '2', name: 'Shopping', limit: 65, balance: 65, icon: 'shopping-bag', frequency: 'weekly', color: 'text-neon-blue', pinned: false, order: 1 },
  { id: '3', name: 'Rent', limit: 700, balance: 700, icon: 'home', frequency: 'monthly', color: 'text-neon-purple', pinned: false, order: 2 },
  { id: '4', name: 'Phone', limit: 65, balance: 65, icon: 'smartphone', frequency: 'monthly', color: 'text-neon-red', pinned: false, order: 3 }
];

const memoryStore = new Map();
const ls = () => {
  try {
    const s = globalThis.localStorage;
    if (s) return s;
  } catch { /* blocked storage */ }
  return {
    getItem: (k) => (memoryStore.has(k) ? memoryStore.get(k) : null),
    setItem: (k, v) => memoryStore.set(k, String(v)),
    removeItem: (k) => memoryStore.delete(k),
    clear: () => memoryStore.clear(),
    key: (i) => [...memoryStore.keys()][i] ?? null,
    get length() { return memoryStore.size; }
  };
};

const readJson = (key, fallback) => {
  try {
    const raw = ls().getItem(key);
    if (raw === null || raw === undefined || raw === '') return fallback;
    const v = JSON.parse(raw);
    return v ?? fallback;
  } catch {
    return fallback;
  }
};
const readNumber = (key, fallback) => {
  const n = parseFloat(ls().getItem(key));
  return Number.isFinite(n) ? n : fallback;
};
const readString = (key, fallback = '') => {
  const v = ls().getItem(key);
  return v === null || v === undefined ? fallback : v;
};

const num = (v, fallback = 0) => {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
};

// ---- Normalisation / migration (pure) ----

export const normalizeCategories = (cats) => {
  if (!Array.isArray(cats)) return null;
  const list = cats.filter((c) => c && c.id !== undefined && c.id !== null).map((c) => ({
    ...c,
    id: String(c.id),
    name: String(c.name ?? 'Untitled'),
    limit: num(c.limit),
    balance: num(c.balance),
    icon: c.icon || 'circle',
    frequency: c.frequency === 'monthly' ? 'monthly' : 'weekly',
    pinned: !!c.pinned
  }));
  const needsOrder = list.some((c) => typeof c.order !== 'number');
  if (needsOrder) {
    // Legacy order: by id (string compare), as the old app displayed them.
    [...list].sort((a, b) => a.id.localeCompare(b.id)).forEach((c, i) => {
      if (typeof c.order !== 'number') c.order = i;
    });
  }
  return list;
};

export const sortCategories = (cats) =>
  [...cats].sort((a, b) => (b.pinned - a.pinned) || (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));

export const normalizeTransactions = (txs) => {
  if (!Array.isArray(txs)) return [];
  return txs.filter((t) => t && t.id !== undefined && t.id !== null).map((t) => {
    const tx = { ...t, id: String(t.id), amount: num(t.amount) };
    if (!Array.isArray(tx.tags)) tx.tags = tx.tags ? [String(tx.tags)] : [];
    // Legacy bug: copies generated by the cycle kept their recurring flag and
    // multiplied every week. Copies are recognisable by the 🔁 prefix.
    if (tx.recurring && tx.recurring !== 'none' && !tx.recurringSourceId && typeof tx.description === 'string' && tx.description.startsWith('🔁')) {
      tx.recurring = 'none';
      tx.recurringSourceId = 'legacy';
    }
    return tx;
  }).sort((a, b) => new Date(b.date) - new Date(a.date));
};

const list = (v) => (Array.isArray(v) ? v : []);

// Produces a clean app state from any partial/legacy shape.
export const normalizeState = (raw, now = new Date()) => {
  const categories = normalizeCategories(raw.categories) ?? INITIAL_CATEGORIES.map((c) => ({ ...c }));
  const start = raw.cycleStartDate ? new Date(raw.cycleStartDate) : null;
  return {
    categories,
    transactions: normalizeTransactions(raw.transactions),
    weeksTracked: Math.max(1, Math.round(num(raw.weeksTracked, 1))),
    cycleStartDate: start && !Number.isNaN(start.getTime()) ? start.toISOString() : startOfWeekSunday(now).toISOString(),
    cycleHistory: list(raw.cycleHistory),
    goals: list(raw.goals).map((g) => ({ ...g, target: num(g.target), saved: num(g.saved), deposits: list(g.deposits) })),
    subscriptions: list(raw.subscriptions).map((s) => ({ ...s, amount: num(s.amount), active: s.active !== false })),
    bills: list(raw.bills).map((b) => ({ ...b, amount: num(b.amount), dueDay: Math.min(31, Math.max(1, Math.round(num(b.dueDay, 1)))) })),
    netWorth: list(raw.netWorth).map((i) => ({ ...i, amount: num(i.amount), type: i.type === 'liability' ? 'liability' : 'asset' })),
    wishlist: list(raw.wishlist).map((w) => ({ ...w, price: num(w.price) })),
    tags: Array.isArray(raw.tags) ? raw.tags.filter((t) => typeof t === 'string') : [...DEFAULT_TAGS],
    streak: { count: Math.max(0, Math.round(num(raw.streak?.count))), lastDate: raw.streak?.lastDate || null },
    achievements: list(raw.achievements),
    importRules: list(raw.importRules).filter((r) => r && r.match),
    importProfiles: raw.importProfiles && typeof raw.importProfiles === 'object' && !Array.isArray(raw.importProfiles) ? raw.importProfiles : {},
    prefs: {
      onboarded: !!raw.prefs?.onboarded,
      name: raw.prefs?.name || '',
      currency: raw.prefs?.currency && String(raw.prefs.currency).length <= 4 ? raw.prefs.currency : '$',
      theme: ['light', 'dark', 'system'].includes(raw.prefs?.theme) ? raw.prefs.theme : 'system',
      palette: THEME_PALETTES.some((p) => p.id === raw.prefs?.palette) ? raw.prefs.palette : DEFAULT_PALETTE,
      dailyLimit: Math.max(0, num(raw.prefs?.dailyLimit)),
      alertThreshold: Math.max(0, num(raw.prefs?.alertThreshold)),
      geminiKey: raw.prefs?.geminiKey || '',
      aiModel: GEMINI_MODELS.some((m) => m.id === raw.prefs?.aiModel) ? raw.prefs.aiModel : GEMINI_MODELS[0].id,
      cloudSync: raw.prefs?.cloudSync !== false
    }
  };
};

// ---- Read / write ----

export const loadState = (now = new Date()) => {
  const raw = {
    categories: readJson(KEYS.categories, null),
    transactions: readJson(KEYS.transactions, []),
    weeksTracked: readNumber(KEYS.weeksTracked, 1),
    cycleStartDate: readString(KEYS.cycleStartDate, '') || null,
    cycleHistory: readJson(KEYS.cycleHistory, []),
    goals: readJson(KEYS.goals, []),
    subscriptions: readJson(KEYS.subscriptions, []),
    bills: readJson(KEYS.bills, []),
    netWorth: readJson(KEYS.netWorth, []),
    wishlist: readJson(KEYS.wishlist, []),
    tags: readJson(KEYS.tags, null) ?? [...DEFAULT_TAGS],
    streak: { count: readNumber(KEYS.streak, 0), lastDate: readString(KEYS.streakDate, '') || null },
    achievements: readJson(KEYS.achievements, []),
    importRules: readJson(KEYS.importRules, []),
    importProfiles: readJson(KEYS.importProfiles, {}),
    prefs: {
      onboarded: !!readString(KEYS.onboarded, ''),
      name: readString(KEYS.name, ''),
      currency: readString(KEYS.currency, '$') || '$',
      theme: readString(KEYS.theme, 'system'),
      palette: readString(KEYS.palette, DEFAULT_PALETTE),
      dailyLimit: readNumber(KEYS.dailyLimit, 0),
      alertThreshold: readNumber(KEYS.alertThreshold, 0),
      geminiKey: readString(KEYS.geminiKey, ''),
      aiModel: readString(KEYS.aiModel, ''),
      cloudSync: readString(KEYS.cloudSync, 'on') !== 'off'
    }
  };
  // A brand-new install should start a fresh cycle "now", like the legacy app.
  if (!raw.cycleStartDate && !raw.categories) raw.cycleStartDate = now.toISOString();
  return normalizeState(raw, now);
};

// Serialises each slice to its legacy key. Only slices whose reference
// changed since `prev` are written.
const writers = {
  categories: (s) => [[KEYS.categories, JSON.stringify(s.categories)]],
  transactions: (s) => [[KEYS.transactions, JSON.stringify(s.transactions)]],
  weeksTracked: (s) => [[KEYS.weeksTracked, String(s.weeksTracked)]],
  cycleStartDate: (s) => [[KEYS.cycleStartDate, s.cycleStartDate]],
  cycleHistory: (s) => [[KEYS.cycleHistory, JSON.stringify(s.cycleHistory)]],
  goals: (s) => [[KEYS.goals, JSON.stringify(s.goals)]],
  subscriptions: (s) => [[KEYS.subscriptions, JSON.stringify(s.subscriptions)]],
  bills: (s) => [[KEYS.bills, JSON.stringify(s.bills)]],
  netWorth: (s) => [[KEYS.netWorth, JSON.stringify(s.netWorth)]],
  wishlist: (s) => [[KEYS.wishlist, JSON.stringify(s.wishlist)]],
  tags: (s) => [[KEYS.tags, JSON.stringify(s.tags)]],
  streak: (s) => [[KEYS.streak, String(s.streak.count)], [KEYS.streakDate, s.streak.lastDate || '']],
  achievements: (s) => [[KEYS.achievements, JSON.stringify(s.achievements)]],
  importRules: (s) => [[KEYS.importRules, JSON.stringify(s.importRules)]],
  importProfiles: (s) => [[KEYS.importProfiles, JSON.stringify(s.importProfiles)]],
  prefs: (s) => [
    [KEYS.onboarded, s.prefs.onboarded ? 'true' : null],
    [KEYS.name, s.prefs.name],
    [KEYS.currency, s.prefs.currency],
    [KEYS.theme, s.prefs.theme],
    [KEYS.palette, s.prefs.palette],
    [KEYS.dailyLimit, String(s.prefs.dailyLimit)],
    [KEYS.alertThreshold, String(s.prefs.alertThreshold)],
    [KEYS.geminiKey, s.prefs.geminiKey || null],
    [KEYS.aiModel, s.prefs.aiModel],
    [KEYS.cloudSync, s.prefs.cloudSync ? 'on' : 'off']
  ]
};

export const saveState = (state, prev = null) => {
  const store = ls();
  let ok = true;
  Object.entries(writers).forEach(([slice, write]) => {
    if (prev && prev[slice] === state[slice]) return;
    write(state).forEach(([key, value]) => {
      try {
        if (value === null || value === undefined) store.removeItem(key);
        else store.setItem(key, value);
      } catch {
        ok = false;
      }
    });
  });
  return ok;
};

// One-time copy of the legacy data before the new version first writes.
// The Gemini key is deliberately left out.
export const snapshotLegacyData = () => {
  const store = ls();
  try {
    if (store.getItem(KEYS.snapshot)) return false;
    const data = {};
    Object.entries(KEYS).forEach(([name, key]) => {
      if (name === 'geminiKey' || name === 'snapshot') return;
      const v = store.getItem(key);
      if (v !== null) data[key] = v;
    });
    if (!data[KEYS.categories] && !data[KEYS.transactions]) return false;
    store.setItem(KEYS.snapshot, JSON.stringify({ takenAt: new Date().toISOString(), data }));
    return true;
  } catch {
    return false;
  }
};

export const clearAllData = () => {
  const store = ls();
  Object.values(KEYS).forEach((key) => {
    if (key === KEYS.snapshot) return;
    try { store.removeItem(key); } catch { /* ignore */ }
  });
};
