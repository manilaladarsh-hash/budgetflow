// Rust/WASM heavy-workload benchmark + 6x CPU throttled old-phone Playwright stress suite.
// Usage: CHROMIUM_PATH=/usr/bin/google-chrome node tests/e2e/perf.mjs

import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import {
  isWasmReady,
  wasmVersion,
  invalidateWasmEngine,
  syncStateToWasm,
  wasmHomeDashboard,
  wasmInsightsBundle,
  wasmQueryActivity
} from '../../app/src/lib/wasm.js';
import { parseStatement, buildReview, summarise } from '../../app/src/lib/importer.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const outDir = fileURLToPath(new URL('./out/', import.meta.url));
mkdirSync(outDir, { recursive: true });

const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
const fmt = (ms) => `${ms.toFixed(2)}ms`;

const buildSeedData = (txCount, now = new Date()) => {
  const sunday = new Date(now);
  sunday.setHours(0, 0, 0, 0);
  sunday.setDate(sunday.getDate() - sunday.getDay());

  const categories = [
    { id: '1', name: 'Grocery', limit: 120, balance: 48.5, icon: 'apple', frequency: 'weekly', color: 'emerald', pinned: false, order: 0 },
    { id: '2', name: 'Coffee', limit: 35, balance: 12.25, icon: 'coffee', frequency: 'weekly', color: 'amber', pinned: true, order: 1 },
    { id: '3', name: 'Dining', limit: 85, balance: 29, icon: 'utensils', frequency: 'weekly', color: 'rose', pinned: false, order: 2 },
    { id: '4', name: 'Shopping', limit: 95, balance: 61, icon: 'shopping-bag', frequency: 'weekly', color: 'sky', pinned: false, order: 3 },
    { id: '5', name: 'Transit', limit: 60, balance: 35, icon: 'car', frequency: 'weekly', color: 'teal', pinned: false, order: 4 },
    { id: '6', name: 'Rent', limit: 1600, balance: 0, icon: 'home', frequency: 'monthly', color: 'indigo', pinned: false, order: 5 }
  ];

  const merchants = [
    ['Costco Wholesale', '1', 'Grocery', 'Amex'],
    ['No Frills', '1', 'Grocery', 'TD'],
    ['Tim Hortons', '2', 'Coffee', 'Amex'],
    ['Starbucks Coffee', '2', 'Coffee', 'Neo Mastercard'],
    ['Chipotle Grill', '3', 'Dining', 'Amex'],
    ['Uber Eats', '3', 'Dining', 'Neo Mastercard'],
    ['Amazon.ca', '4', 'Shopping', 'Amex'],
    ['Uniqlo Toronto', '4', 'Shopping', 'TD'],
    ['PRESTO Transit', '5', 'Transit', 'TD'],
    ['Shell Service', '5', 'Transit', 'Amex']
  ];

  const baseMs = now.getTime();
  const transactions = [];
  for (let i = 0; i < txCount; i += 1) {
    const dt = new Date(baseMs - i * 3600 * 1000 * 1.8);
    if (i % 50 === 0) {
      transactions.push({
        id: `inc_${i}`,
        date: dt.toISOString(),
        amount: 2450,
        description: 'Payroll Deposit',
        categoryId: 'income',
        categoryName: 'Income',
        type: 'income',
        account: 'TD',
        tags: []
      });
    } else {
      const [desc, catId, catName, account] = merchants[i % merchants.length];
      transactions.push({
        id: `tx_${i}`,
        date: dt.toISOString(),
        amount: Math.round((3.45 + (i % 83) * 1.17) * 100) / 100,
        description: desc,
        categoryId: catId,
        categoryName: catName,
        type: 'expense',
        account,
        tags: i % 4 === 0 ? ['food'] : i % 7 === 0 ? ['fun'] : []
      });
    }
  }

  const dayStr = (offset) => {
    const d = new Date(now);
    d.setDate(d.getDate() + offset);
    return d.toISOString().slice(0, 10);
  };

  const bills = [
    { id: 'b1', name: 'Hydro', amount: 85, dueDay: Math.min(28, now.getDate() + 2), icon: 'file-text', categoryId: '', paid: false, lastPaidMonth: null },
    { id: 'b2', name: 'Internet', amount: 65, dueDay: Math.min(28, now.getDate() + 5), icon: 'wifi', categoryId: '', paid: false, lastPaidMonth: null }
  ];
  const subscriptions = [
    { id: 's1', name: 'Netflix', amount: 16.49, frequency: 'monthly', icon: 'credit-card', nextDue: dayStr(2), active: true, categoryId: '4' },
    { id: 's2', name: 'Spotify', amount: 11.99, frequency: 'monthly', icon: 'music', nextDue: dayStr(5), active: true, categoryId: '4' }
  ];

  const storage = {
    cats_v33: JSON.stringify(categories),
    tx_v33: JSON.stringify(transactions),
    meta_v33: '24',
    cycle_start_v2: sunday.toISOString(),
    cycle_history_v2: JSON.stringify([{ cycle: 23, startDate: new Date(sunday.getTime() - 7 * 86400000).toISOString(), endDate: sunday.toISOString(), totalSpent: 340 }]),
    savings_goals_v2: JSON.stringify([{ id: 'g1', name: 'Emergency fund', target: 5000, saved: 2450, icon: 'piggy-bank', color: '#10b981', deposits: [] }]),
    subscriptions_v2: JSON.stringify(subscriptions),
    bills_v2: JSON.stringify(bills),
    net_worth_v2: JSON.stringify([
      { id: 'n1', name: 'TFSA', amount: 18500, type: 'asset', icon: 'landmark' },
      { id: 'n2', name: 'Chequing', amount: 4200, type: 'asset', icon: 'wallet' },
      { id: 'n3', name: 'Student Loan', amount: 9800, type: 'liability', icon: 'landmark' }
    ]),
    wishlist_v2: JSON.stringify([{ id: 'w1', name: 'Running shoes', price: 160, priority: 'medium', url: '', purchased: false }]),
    tags_v2: JSON.stringify(['food', 'transport', 'fun', 'bills', 'health']),
    streak_v2: '12',
    onboarding_done_v2: 'true',
    user_name: 'Adarsh',
    currency: '$',
    cloud_sync: 'off'
  };

  return {
    state: {
      categories,
      transactions,
      bills,
      subscriptions,
      cycleStartDate: sunday.toISOString(),
      importRules: [],
      prefs: { name: 'Adarsh' }
    },
    storage
  };
};

// =========================================================================
// PART A: 5,000-Transaction Rust/WASM Engine Benchmark (Node V8 WASM)
// =========================================================================
console.log('=== Part A: 5,000-Transaction Rust/WASM Engine Benchmark ===');
expect(isWasmReady() && wasmVersion() === 500, 'Rust WASM core not ready');

const nowBench = new Date('2026-06-15T14:00:00Z');
const monthBench = new Date(2026, 5, 1, 12);
const { state: state5k } = buildSeedData(5000, nowBench);

// Warm up JIT + WASM caches once.
invalidateWasmEngine();
const syncStart = performance.now();
syncStateToWasm(state5k);
const syncMs = performance.now() - syncStart;

const bench = (iters, fn) => {
  fn(); // warm
  const times = [];
  for (let i = 0; i < iters; i += 1) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  return { med: median(times), avg: avg(times), min: Math.min(...times), max: Math.max(...times) };
};

const bHome = bench(25, () => wasmHomeDashboard(state5k, nowBench));
const bInsights = bench(25, () => wasmInsightsBundle(state5k, monthBench, nowBench, 30));
const bSearch = bench(25, () => wasmQueryActivity(state5k, { query: 'costco', limit: 60, now: nowBench }));
const bFilter = bench(25, () => wasmQueryActivity(state5k, { type: 'expense', account: 'Amex', tags: ['food'], limit: 60, now: nowBench }));

// 5,000-row realistic bank statement CSV import benchmark.
const csvMerchants = [
  'TIM HORTONS #4421 TORONTO ON',
  'COSTCO WHOLESALE W1234',
  'SQ *BLUE BOTTLE COFFEE',
  'UBER *EATS TORONTO',
  'AMAZON.CA*1A2B3C4D5',
  'PRESTO FARE PAYMENT',
  'NOFRILLS #3912',
  'NETFLIX.COM',
  'SHELL CANADA #0841',
  'SHOPPERS DRUG MART #0511'
];
const csvLines = [];
for (let i = 0; i < 5000; i += 1) {
  const m = String((i % 12) + 1).padStart(2, '0');
  const d = String((i % 28) + 1).padStart(2, '0');
  const desc = csvMerchants[i % csvMerchants.length];
  const amt = (4.25 + (i % 97) * 0.87).toFixed(2);
  csvLines.push(`${m}/${d}/2026,${desc},${amt},,`);
}
const csv5k = csvLines.join('\n');

let parsed5k;
const bParse = bench(5, () => { parsed5k = parseStatement(csv5k, 'accountactivity.csv'); });
let review5k;
const bReview = bench(5, () => {
  review5k = buildReview({
    files: [{ filename: 'accountactivity.csv', account: 'TD', parsed: parsed5k }],
    state: { ...state5k, transactions: state5k.transactions.slice(0, 500) },
    now: nowBench
  });
});
const sum5k = summarise(review5k);

console.log(`  syncStateToWasm (5,000 tx):           ${fmt(syncMs)}`);
console.log(`  wasmHomeDashboard (5,000 tx):         median ${fmt(bHome.med)} (avg ${fmt(bHome.avg)}, min ${fmt(bHome.min)})`);
console.log(`  wasmInsightsBundle 30d (5,000 tx):    median ${fmt(bInsights.med)} (avg ${fmt(bInsights.avg)}, min ${fmt(bInsights.min)})`);
console.log(`  wasmQueryActivity search (5,000 tx):  median ${fmt(bSearch.med)} (avg ${fmt(bSearch.avg)}, min ${fmt(bSearch.min)})`);
console.log(`  wasmQueryActivity filters (5,000 tx): median ${fmt(bFilter.med)} (avg ${fmt(bFilter.avg)}, min ${fmt(bFilter.min)})`);
console.log(`  parseStatement CSV (5,000 rows):      median ${fmt(bParse.med)} (rows=${parsed5k.rows.length})`);
console.log(`  buildReview CSV (5,000 rows):         median ${fmt(bReview.med)} (included=${sum5k.included}, needs=${sum5k.needs}, skipped=${sum5k.skipped})`);

expect(parsed5k.rows.length === 5000, `expected 5000 parsed rows, got ${parsed5k.rows.length}`);
expect(bHome.med < 10, `Home 5k too slow: ${fmt(bHome.med)}`);
expect(bInsights.med < 15, `Insights 5k too slow: ${fmt(bInsights.med)}`);
expect(bSearch.med < 15, `Activity search 5k too slow: ${fmt(bSearch.med)}`);
expect(bParse.med < 150, `CSV parse 5k too slow: ${fmt(bParse.med)}`);
expect(bReview.med < 400, `CSV review 5k too slow: ${fmt(bReview.med)}`);

// =========================================================================
// PART B: Playwright 6x CPU Throttling + Mobile 390x844 (2,200 transactions)
// =========================================================================
console.log('\n=== Part B: Old-Phone 6x CPU Throttled Playwright Stress Suite (2,200 tx, 390x844) ===');

const port = 4175;
const base = `http://localhost:${port}/`;
const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { cwd: root, stdio: 'ignore' });

for (let i = 0; i < 50; i += 1) {
  try { if ((await fetch(base)).ok) break; } catch { /* starting */ }
  await new Promise((r) => setTimeout(r, 150));
}

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});

try {
  const { storage: seed2200 } = buildSeedData(2200);
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: 'dark',
    deviceScaleFactor: 2,
    hasTouch: true
  });

  await ctx.addInitScript((s) => {
    if (sessionStorage.getItem('__seeded_perf')) return;
    localStorage.clear();
    Object.entries(s).forEach(([k, v]) => localStorage.setItem(k, v));
    sessionStorage.setItem('__seeded_perf', '1');
  }, seed2200);

  const page = await ctx.newPage();
  const errors = [];
  const requestedUrls = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('response', (res) => {
    if (res.status() < 400) requestedUrls.push(res.url());
  });

  // Engage 6x CPU slowdown via CDP (simulates older mid/low-end mobile hardware).
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });

  // 1. Cold boot Home with 2,200 transactions under 6x CPU throttle.
  const tHomeBoot0 = performance.now();
  await page.goto(`${base}#/home`);
  await page.getByText('$185.75').first().waitFor({ timeout: 10000 });
  const homeBootMs = performance.now() - tHomeBoot0;

  const bootAssets = [...requestedUrls];
  const wasmLoaded = bootAssets.some((u) => /\.wasm(\?|$)/.test(u));
  const firebaseLoadedOnBoot = bootAssets.some((u) => /firebase/i.test(u));
  const lazyLoadedOnBoot = bootAssets.some((u) => /\/(Insights|Plan|Import|Settings|Activity)-/.test(u));

  expect(wasmLoaded, 'Real compiled .wasm binary was NOT loaded on boot!');
  expect(!firebaseLoadedOnBoot, 'Firebase was loaded on boot with cloud_sync=off!');
  expect(!lazyLoadedOnBoot, `Secondary lazy route chunks loaded eagerly on Home boot: ${bootAssets.join(', ')}`);

  // Verify GPU scroll-repaint killer fix + Liquid Glass preservation.
  const cssAudit = await page.evaluate(() => {
    const bodyStyle = getComputedStyle(document.body);
    const beforeStyle = getComputedStyle(document.body, '::before');
    const hero = document.querySelector('.bg-hero');
    const heroStyle = hero ? getComputedStyle(hero) : null;
    const heroBefore = hero ? getComputedStyle(hero, '::before') : null;
    const heroAfter = hero ? getComputedStyle(hero, '::after') : null;
    const glass = document.querySelector('.glass');
    const glassStyle = glass ? getComputedStyle(glass) : null;
    return {
      bodyBgAttach: bodyStyle.backgroundAttachment,
      beforePos: beforeStyle.position,
      beforeTransform: beforeStyle.transform,
      heroBackdrop: heroStyle?.backdropFilter || heroStyle?.webkitBackdropFilter || '',
      glassBackdrop: glassStyle?.backdropFilter || glassStyle?.webkitBackdropFilter || '',
      heroGlare: heroBefore?.backgroundImage || '',
      heroCaustic: heroAfter?.backgroundImage || '',
      overflow: document.documentElement.scrollWidth - window.innerWidth
    };
  });

  expect(cssAudit.bodyBgAttach !== 'fixed', `body still has background-attachment: fixed (${cssAudit.bodyBgAttach})`);
  expect(cssAudit.beforePos === 'fixed', `body::before is not position:fixed (${cssAudit.beforePos})`);
  expect(/gradient/.test(cssAudit.heroGlare), `Liquid Glass glare sheen missing on .hero-shine::before`);
  expect(/gradient/.test(cssAudit.heroCaustic), `Liquid Glass caustic glow missing on .hero-shine::after`);
  expect(cssAudit.overflow <= 0, `Home overflows horizontally by ${cssAudit.overflow}px`);

  // Measure scroll frame intervals on Home under 6x CPU throttling.
  const measureScrollFrames = () => page.evaluate(() => new Promise((resolve) => {
    const deltas = [];
    let last = performance.now();
    let step = 0;
    const tick = (now) => {
      deltas.push(now - last);
      last = now;
      step += 1;
      window.scrollTo(0, step <= 12 ? step * 45 : (24 - step) * 45);
      if (step < 24) requestAnimationFrame(tick);
      else {
        window.scrollTo(0, 0);
        // Drop first warm-up frame delta.
        const d = deltas.slice(1);
        const sorted = [...d].sort((a, b) => a - b);
        resolve({
          avgMs: d.reduce((a, b) => a + b, 0) / d.length,
          p95Ms: sorted[Math.floor(sorted.length * 0.95)],
          maxMs: sorted[sorted.length - 1],
          jankFrames: d.filter((x) => x > 50).length
        });
      }
    };
    requestAnimationFrame(tick);
  }));

  const homeScroll = await measureScrollFrames();
  await page.screenshot({ path: `${outDir}perf-2200tx-home.png` });

  // 2. Navigate to Activity (2,200 transactions) + keystroke responsiveness test + scroll smoothness.
  const tAct0 = performance.now();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Activity' }).click();
  await page.getByLabel('Search activity').waitFor({ timeout: 10000 });
  await page.getByText('2200').first().waitFor({ timeout: 10000 });
  const activityNavMs = performance.now() - tAct0;

  const activityScroll = await measureScrollFrames();

  const searchInput = page.getByLabel('Search activity');
  await searchInput.click();
  const keyLatencies = [];
  for (const ch of 'costco') {
    const tk0 = performance.now();
    await page.keyboard.type(ch);
    // Wait one rAF so input paint commits under 6x CPU throttle.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    keyLatencies.push(performance.now() - tk0);
  }
  await page.getByText('of 2200').waitFor({ timeout: 5000 });
  const searchVal = await searchInput.inputValue();
  expect(searchVal === 'costco', `Search dropped characters under 6x throttle: "${searchVal}"`);
  expect(await page.getByRole('button', { name: /Costco Wholesale/ }).first().isVisible(), 'Costco search result not visible');

  // 3. Navigate to Insights (2,200 transactions) and toggle tabs/ranges.
  const tIns0 = performance.now();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Insights' }).click();
  await page.getByText('Money out').first().waitFor({ timeout: 10000 });
  const insightsNavMs = performance.now() - tIns0;

  const tInsToggle0 = performance.now();
  await page.getByRole('radio', { name: 'Merchants' }).click();
  await page.getByRole('radio', { name: 'Cards' }).click();
  await page.getByRole('radio', { name: '30d' }).click();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  const insightsToggleMs = performance.now() - tInsToggle0;

  // 4. Navigate to Plan and switch sub-tabs.
  const tPlan0 = performance.now();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Plan' }).click();
  await page.getByRole('tab', { name: 'Goals' }).waitFor({ timeout: 10000 });
  const planNavMs = performance.now() - tPlan0;
  for (const tab of ['Bills', 'Subscriptions', 'Net worth', 'Wishlist']) {
    await page.getByRole('tab', { name: tab }).click();
  }

  // 5. Open AddSheet, type expense, save into 2,200-tx store, verify persistence.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Home' }).click();
  await page.getByText('$185.75').first().waitFor({ timeout: 10000 });

  const tAddOpen0 = performance.now();
  await page.getByRole('button', { name: 'Add transaction' }).click();
  const sheet = page.getByRole('dialog', { name: 'New expense' });
  await sheet.waitFor({ timeout: 10000 });
  const addOpenMs = performance.now() - tAddOpen0;

  await sheet.getByLabel('Amount', { exact: true }).fill('14.50');
  await sheet.getByRole('radio', { name: /^Grocery/ }).click();
  await sheet.getByPlaceholder('e.g. Coffee').fill('Stress check apples');

  const tSave0 = performance.now();
  await sheet.getByRole('button', { name: /^Add expense/ }).click();
  await page.getByRole('status').getByText('$14.50 spent on Grocery').waitFor({ timeout: 5000 });
  const addSaveMs = performance.now() - tSave0;

  await page.waitForTimeout(150);
  const persistedCount = await page.evaluate(() => JSON.parse(localStorage.getItem('tx_v33') || '[]').length);
  expect(persistedCount === 2201, `Expected 2201 persisted transactions, got ${persistedCount}`);
  expect(errors.length === 0, `Console/page errors during 6x stress run: ${errors.join(' | ')}`);

  console.log(`  WASM loaded: ${wasmLoaded} | Firebase on boot: ${firebaseLoadedOnBoot} | Lazy chunks on boot: ${lazyLoadedOnBoot}`);
  console.log(`  GPU CSS: bodyAttachment=${cssAudit.bodyBgAttach}, ::before=${cssAudit.beforePos}, heroBlur=${cssAudit.heroBackdrop}, glassBlur=${cssAudit.glassBackdrop}, overflow=${cssAudit.overflow}px`);
  console.log(`  Home boot (2,200 tx, 6x CPU):         ${fmt(homeBootMs)}`);
  console.log(`  Home scroll frames (6x CPU):          avg ${fmt(homeScroll.avgMs)}, p95 ${fmt(homeScroll.p95Ms)}, max ${fmt(homeScroll.maxMs)}, >50ms frames=${homeScroll.jankFrames}`);
  console.log(`  Activity nav (2,200 tx, 6x CPU):      ${fmt(activityNavMs)}`);
  console.log(`  Activity scroll frames (6x CPU):      avg ${fmt(activityScroll.avgMs)}, p95 ${fmt(activityScroll.p95Ms)}, max ${fmt(activityScroll.maxMs)}, >50ms frames=${activityScroll.jankFrames}`);
  console.log(`  Activity typing 6 chars (6x CPU):     median ${fmt(median(keyLatencies))}/key (max ${fmt(Math.max(...keyLatencies))})`);
  console.log(`  Insights nav (2,200 tx, 6x CPU):      ${fmt(insightsNavMs)} | Merchants+Cards+30d switch: ${fmt(insightsToggleMs)}`);
  console.log(`  Plan nav (2,200 tx, 6x CPU):          ${fmt(planNavMs)}`);
  console.log(`  AddSheet open (6x CPU):               ${fmt(addOpenMs)} | Save into 2,200 tx: ${fmt(addSaveMs)}`);

  // Assertions for calm, lag-free old-phone UX under 6x CPU throttling + real Liquid Glass blur.
  expect(/blur\(/.test(cssAudit.heroBackdrop), `Liquid Glass backdrop-filter missing on .bg-hero: ${cssAudit.heroBackdrop}`);
  expect(/blur\(/.test(cssAudit.glassBackdrop), `Liquid Glass backdrop-filter missing on .glass: ${cssAudit.glassBackdrop}`);
  expect(homeScroll.avgMs < 35 && homeScroll.jankFrames === 0, `Home scroll janky under 6x CPU: avg=${fmt(homeScroll.avgMs)}, jank=${homeScroll.jankFrames}`);
  expect(activityScroll.avgMs < 35 && activityScroll.jankFrames === 0, `Activity scroll janky under 6x CPU: avg=${fmt(activityScroll.avgMs)}, jank=${activityScroll.jankFrames}`);
  expect(median(keyLatencies) < 150, `Activity search typing sluggish under 6x CPU: median=${fmt(median(keyLatencies))}`);
  expect(addSaveMs < 600, `AddSheet save too slow under 6x CPU: ${fmt(addSaveMs)}`);

  await ctx.close();
  console.log('\nALL RUST/WASM + 6X CPU OLD-PHONE STRESS CHECKS PASSED!');
} finally {
  await browser.close();
  server?.kill();
}
