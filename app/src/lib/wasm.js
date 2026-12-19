// JS <-> Rust WebAssembly runtime bridge & stateful single-pass engine helpers.
//
// - Browser: loads `budgetflow_core.wasm` via `WebAssembly.instantiateStreaming`
//   with `ArrayBuffer` fallback (for older iOS Safari / Android WebViews or
//   servers without `application/wasm` MIME), awaited in `main.jsx` before render.
// - Node.js / Vitest: compiles & instantiates synchronously at module import
//   time via `process.getBuiltinModule('node:fs')` (invisible to Vite bundler).

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const hostImports = {
  env: {
    bf_tz_offset_min: (utcMs) => (Number.isFinite(utcMs) ? new Date(utcMs).getTimezoneOffset() : 0),
    bf_now_ms: () => Date.now(),
    bf_random_u32: () => (Math.random() * 0x100000000) >>> 0
  }
};

let exportsObj = null;
let cachedBuffer = null;
let cachedU8 = null;
let initPromise = null;

const bindExports = (exp) => {
  exportsObj = exp;
  cachedBuffer = null;
  cachedU8 = null;
  return exp;
};

const memU8 = () => {
  const buf = exportsObj.memory.buffer;
  if (buf !== cachedBuffer) {
    cachedBuffer = buf;
    cachedU8 = new Uint8Array(buf);
  }
  return cachedU8;
};

// Synchronously load the compiled Rust WASM binary in Node.js (Vitest / benchmarks).
const loadSyncInNode = () => {
  const proc = globalThis.process;
  if (!proc?.versions?.node || typeof proc.getBuiltinModule !== 'function') return false;
  const fs = proc.getBuiltinModule('node:fs');
  const bytes = fs.readFileSync(new URL('./budgetflow_core.wasm', import.meta.url));
  const mod = new WebAssembly.Module(bytes);
  const inst = new WebAssembly.Instance(mod, hostImports);
  bindExports(inst.exports);
  return true;
};

loadSyncInNode();

export const isWasmReady = () => exportsObj !== null;

export const initWasm = () => {
  if (exportsObj) return Promise.resolve(exportsObj);
  if (initPromise) return initPromise;

  initPromise = (async () => {
    if (loadSyncInNode()) return exportsObj;
    const wasmUrl = new URL('./budgetflow_core.wasm', import.meta.url).href;
    const res = await fetch(wasmUrl);
    if (!res.ok) throw new Error(`Failed to load Rust WASM core (${res.status})`);

    let inst;
    const contentType = res.headers.get('content-type') || '';
    if (typeof WebAssembly.instantiateStreaming === 'function' && contentType.includes('application/wasm')) {
      try {
        const streamed = await WebAssembly.instantiateStreaming(res.clone(), hostImports);
        inst = streamed.instance;
      } catch {
        const buf = await res.arrayBuffer();
        inst = (await WebAssembly.instantiate(buf, hostImports)).instance;
      }
    } else {
      const buf = await res.arrayBuffer();
      inst = (await WebAssembly.instantiate(buf, hostImports)).instance;
    }
    return bindExports(inst.exports);
  })().catch((err) => {
    initPromise = null;
    throw err;
  });

  return initPromise;
};

export const wasmExports = () => {
  if (!exportsObj) {
    throw new Error('BudgetFlow Rust WASM core not initialized — await initWasm() before calling.');
  }
  return exportsObj;
};

export const wasmVersion = () => wasmExports().bf_version();

// ---- Linear-memory UTF-8 marshaling ----

const writeStr = (str) => {
  const s = String(str ?? '');
  if (!s.length) return [0, 0];
  const exp = wasmExports();
  // Zero-allocation fast path for small/medium strings; exact-size encode for large JSON payloads.
  if (s.length <= 16384 && typeof encoder.encodeInto === 'function') {
    const maxLen = s.length * 3;
    const ptr = exp.bf_in_ptr(maxLen);
    const { written } = encoder.encodeInto(s, memU8().subarray(ptr, ptr + maxLen));
    return [ptr, written];
  }
  const bytes = encoder.encode(s);
  const ptr = exp.bf_in_ptr(bytes.length);
  memU8().set(bytes, ptr);
  return [ptr, bytes.length];
};

const readResult = (code) => {
  const exp = exportsObj;
  const outPtr = exp.bf_out_ptr();
  if (code < 0) {
    const errLen = -code - 1;
    const msg = decoder.decode(memU8().subarray(outPtr, outPtr + errLen));
    throw new Error(msg);
  }
  if (code === 0) return '';
  return decoder.decode(memU8().subarray(outPtr, outPtr + code));
};

// ---- Typed call wrappers ----

export const toMs = (value) => {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (value === undefined) return Date.now();
  if (value === null) return 0;
  return new Date(value).getTime();
};

export const toIsoStr = (value) => (value instanceof Date ? value.toISOString() : String(value ?? ''));

export const callJson = (fnName, payload) => {
  const [ptr, len] = writeStr(JSON.stringify(payload));
  const raw = readResult(wasmExports()[fnName](ptr, len));
  return JSON.parse(raw);
};

export const callJsonToStr = (fnName, payload) => {
  const [ptr, len] = writeStr(JSON.stringify(payload));
  return readResult(wasmExports()[fnName](ptr, len));
};

export const callJsonToF64 = (fnName, payload) => {
  const [ptr, len] = writeStr(JSON.stringify(payload));
  return wasmExports()[fnName](ptr, len);
};

export const callStrToStr = (fnName, str) => {
  const [ptr, len] = writeStr(str);
  return readResult(wasmExports()[fnName](ptr, len));
};

export const callStrToJson = (fnName, str) => {
  const [ptr, len] = writeStr(str);
  const raw = readResult(wasmExports()[fnName](ptr, len));
  return JSON.parse(raw);
};

export const callStrToF64 = (fnName, str) => {
  const [ptr, len] = writeStr(str);
  return wasmExports()[fnName](ptr, len);
};

export const callStrToBool = (fnName, str) => {
  const [ptr, len] = writeStr(str);
  return wasmExports()[fnName](ptr, len) !== 0;
};

export const callNoArgStr = (fnName) => readResult(wasmExports()[fnName]());

export const callNumToStr = (fnName, num) => readResult(wasmExports()[fnName](num));

export const callStrNumToStr = (fnName, str, num) => {
  const [ptr, len] = writeStr(str);
  return readResult(wasmExports()[fnName](ptr, len, num));
};

// ---- Stateful Single-Pass Rust Engine ----
// Tracks slice references so repeated Home/Insights/Activity queries skip
// re-serializing state (0ms sync no-op) unless engine slices actually changed.

let syncedRefs = null;
let syncedMeta = null;

export const invalidateWasmEngine = () => {
  syncedRefs = null;
  syncedMeta = null;
};

export const syncStateToWasm = (state) => {
  if (
    syncedRefs
    && syncedRefs.categories === state.categories
    && syncedRefs.transactions === state.transactions
    && syncedRefs.bills === state.bills
    && syncedRefs.subscriptions === state.subscriptions
    && syncedRefs.cycleStartDate === state.cycleStartDate
  ) {
    return syncedMeta;
  }
  const payload = {
    categories: state.categories || [],
    transactions: state.transactions || [],
    bills: state.bills || [],
    subscriptions: state.subscriptions || [],
    cycleStartDate: toIsoStr(state.cycleStartDate)
  };
  syncedMeta = callJson('bf_engine_sync', payload);
  syncedRefs = {
    categories: state.categories,
    transactions: state.transactions,
    bills: state.bills,
    subscriptions: state.subscriptions,
    cycleStartDate: state.cycleStartDate
  };
  return syncedMeta;
};

export const hydratePace = (pace) => (pace ? { ...pace, end: new Date(pace.endMs) } : pace);
export const hydrateBills = (bills) => bills.map((b) => ({ ...b, dueDate: new Date(b.dueDateMs) }));

// Single-pass Home dashboard:
// returns { overview, flow, recent, dueBills, dueSubs, sortedCategories, todaySpent }
export const wasmHomeDashboard = (state, now = new Date()) => {
  syncStateToWasm(state);
  const raw = readResult(wasmExports().bf_engine_home(toMs(now)));
  const res = JSON.parse(raw);
  if (res.overview?.pace) res.overview.pace.end = new Date(res.overview.pace.endMs);
  if (Array.isArray(res.dueBills)) {
    for (let i = 0; i < res.dueBills.length; i += 1) {
      res.dueBills[i].dueDate = new Date(res.dueBills[i].dueDateMs);
    }
  }
  return res;
};

// Single-pass Insights bundle (replaces 11 separate JS scans):
// returns { spending, merchants, accounts, flow, prevFlow, series, comparison,
//           heatmap, notes, history, monthlyBudget, daysCounted, spentChange, hasAccounts }
export const wasmInsightsBundle = (state, month = new Date(), now = new Date(), range = 7) => {
  syncStateToWasm(state);
  const raw = readResult(wasmExports().bf_engine_insights(toMs(month), toMs(now), range | 0));
  const res = JSON.parse(raw);
  if (res.series?.days) {
    for (let i = 0; i < res.series.days.length; i += 1) {
      res.series.days[i].date = new Date(res.series.days[i].dateMs);
    }
  }
  if (res.comparison) {
    res.comparison.previousMonth = new Date(res.comparison.previousMonthMs);
  }
  if (Array.isArray(res.history)) {
    for (let i = 0; i < res.history.length; i += 1) {
      res.history[i].month = new Date(res.history[i].monthMs);
    }
  }
  return res;
};

// Single-pass Activity search, filter, totals, and paginated day-grouping:
// returns { totalCount, totalAll, spent, income, groups: [{ key, label, net, items }], accounts }
export const wasmQueryActivity = (state, {
  query = '',
  type = 'all',
  categoryId = '',
  account = '',
  tags = [],
  from = '',
  to = '',
  showSystem = false,
  limit = 60,
  now = new Date()
} = {}) => {
  syncStateToWasm(state);
  return callJson('bf_engine_query_activity', {
    query,
    type,
    categoryId,
    account,
    tags,
    from,
    to,
    showSystem: !!showSystem,
    limit,
    nowMs: toMs(now)
  });
};

// Direct filtered CSV export from cached Rust engine state.
export const wasmExportFilteredCsv = (state, {
  query = '',
  type = 'all',
  categoryId = '',
  account = '',
  tags = [],
  from = '',
  to = '',
  showSystem = false
} = {}) => {
  syncStateToWasm(state);
  return callJsonToStr('bf_engine_export_filtered_csv', {
    query,
    type,
    categoryId,
    account,
    tags,
    from,
    to,
    showSystem: !!showSystem
  });
};

// Single-pass Category detail sheet (month spent, total count, recent entries).
export const wasmCategoryDetail = (state, categoryId, now = new Date(), limit = 8) => {
  syncStateToWasm(state);
  return callJson('bf_engine_category_detail', {
    categoryId: String(categoryId ?? ''),
    nowMs: toMs(now),
    limit
  });
};

// Advance a recurring schedule day key (weekly / biweekly / monthly / yearly).
export const wasmAdvanceSchedule = (dayKey, frequency) =>
  callJsonToStr('bf_advance_schedule', { dayKey: String(dayKey ?? ''), frequency: String(frequency ?? 'monthly') });

// Debt Payoff Planner (Avalanche vs Snowball simulator with rollover & payoff curve).
export const wasmDebtPayoffPlan = (debts, extraMonthly = 0) =>
  callJson('bf_debt_payoff_plan', { debts: debts || [], extraMonthly: Number(extraMonthly) || 0 });

// 6-month Cashflow & Net Worth Trend (+ 3-month projection) from cached engine transactions.
export const wasmCashflowTrend = (state, months = 6, now = new Date()) => {
  syncStateToWasm(state);
  return callJson('bf_engine_cashflow_trend', {
    months,
    netWorth: state.netWorth || [],
    nowMs: toMs(now)
  });
};

// Sub-millisecond duplicate transaction & untracked recurring charge detector.
export const wasmDetectPatterns = (state, now = new Date()) => {
  syncStateToWasm(state);
  return callJson('bf_engine_detect_patterns', { nowMs: toMs(now) });
};

// Interactive Bill, Subscription & Payday Forecast Calendar for a given month.
export const wasmForecastCalendar = (state, year, month, now = new Date()) => {
  syncStateToWasm(state);
  return callJson('bf_engine_forecast_calendar', {
    year,
    month,
    schedules: state.schedules || [],
    nowMs: toMs(now)
  });
};
