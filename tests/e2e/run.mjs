// End-to-end checks against the production build (`npm run build` first).
// Usage: npm run e2e            -> tests a local `vite preview` of dist/
//        npm run e2e -- <url>   -> tests a deployed URL (cloud sync stays off)
// Screenshots are written to tests/e2e/out/.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import { legacyStorage } from './fixtures.mjs';
import { SAMPLES, MORE_SAMPLES } from '../fixtures/statements.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const outDir = fileURLToPath(new URL('./out/', import.meta.url));
mkdirSync(outDir, { recursive: true });

const target = process.argv[2];
let server;
let base = target;
if (!base) {
  base = 'http://localhost:4174/';
  server = spawn('npx', ['vite', 'preview', '--port', '4174', '--strictPort'], { cwd: root, stdio: 'ignore' });
  for (let i = 0; i < 50; i += 1) {
    try { if ((await fetch(base)).ok) break; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 200));
  }
}

const results = [];
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});

const newPage = async ({ seed, viewport = { width: 390, height: 844 }, colorScheme = 'light' } = {}) => {
  const ctx = await browser.newContext({ viewport, colorScheme, deviceScaleFactor: 2, acceptDownloads: true, hasTouch: viewport.width < 900 });
  // Seed once per context (not on every reload).
  await ctx.addInitScript((s) => {
    if (sessionStorage.getItem('__seeded')) return;
    localStorage.clear();
    Object.entries(s).forEach(([k, v]) => localStorage.setItem(k, v));
    sessionStorage.setItem('__seeded', '1');
  }, { cloud_sync: 'off', ...(seed || {}) });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') page.errors.push(m.text()); });
  return page;
};

const test = async (name, fn) => {
  const started = Date.now();
  let page;
  try {
    page = await fn();
    if (page?.errors?.length) throw new Error(`Console errors: ${page.errors.join(' | ')}`);
    results.push({ name, ok: true, ms: Date.now() - started });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
    console.log(`  ✗ ${name}\n      ${err.message.split('\n')[0]}`);
    if (page) await page.screenshot({ path: `${outDir}FAIL-${name.replace(/\W+/g, '-')}.png`, fullPage: true }).catch(() => {});
  } finally {
    if (page) await page.context().close().catch(() => {});
  }
};

const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const ls = (page, key) => page.evaluate((k) => localStorage.getItem(k), key);
const cats = async (page) => JSON.parse(await ls(page, 'cats_v33'));
const balance = async (page, name) => (await cats(page)).find((c) => c.name === name)?.balance;
const dialog = (page) => page.getByRole('dialog').last();
const go = async (page, route) => { await page.goto(`${base}#/${route}`); await page.waitForTimeout(300); };

const addEntry = async (page, { amount, category, note, type, day }) => {
  await page.getByRole('button', { name: 'Add transaction' }).click();
  const d = dialog(page);
  if (type) await d.getByRole('radio', { name: type, exact: true }).click();
  await d.getByLabel('Amount', { exact: true }).fill(String(amount));
  if (category) await d.getByRole('radio', { name: new RegExp(`^${category}`) }).click();
  if (note) await d.getByPlaceholder(/e\.g\./).first().fill(note);
  if (day) await d.getByRole('button', { name: day, exact: true }).click();
  await d.getByRole('button', { name: /^Add (expense|income)/ }).click();
};

console.log(`Testing ${base}`);

await test('onboarding sets name, currency and starter budgets', async () => {
  const page = await newPage();
  await page.goto(base);
  await page.getByPlaceholder('Your name (optional)').fill('Sam');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('radio', { name: '€' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Grocery budget').fill('80');
  await page.getByRole('button', { name: 'Remove Phone' }).click();
  await page.screenshot({ path: `${outDir}onboarding.png` });
  await page.getByRole('button', { name: 'Start budgeting' }).click();
  await page.getByText('Good', { exact: false }).first().waitFor();
  expect(await ls(page, 'currency') === '€', 'currency not saved');
  expect(await ls(page, 'onboarding_done_v2') === 'true', 'onboarding flag not saved');
  const c = await cats(page);
  expect(!c.some((x) => x.name === 'Phone'), 'Phone budget not removed');
  expect(c.find((x) => x.name === 'Grocery').limit === 80, 'Grocery limit not updated');
  expect(await page.getByText('€80').first().isVisible(), 'euro amounts not shown');
  return page;
});

await test('legacy data loads unchanged and is snapshotted', async () => {
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'home');
  await page.getByText('$157.50').first().waitFor({ timeout: 5000 });
  const firstRow = await page.locator('section').filter({ hasText: 'Budgets' }).getByRole('button', { name: /Add expense to/ }).first().getAttribute('aria-label');
  expect(firstRow === 'Add expense to Phone', `pinned budget should be first, got ${firstRow}`);
  expect(await balance(page, 'Coffee') === -4, 'legacy balance changed');
  expect(!!(await ls(page, 'bf_pre_v4_snapshot')), 'legacy snapshot missing');
  expect(!(await ls(page, 'bf_pre_v4_snapshot')).includes('gemini_key'), 'snapshot should not include AI key');
  await page.screenshot({ path: `${outDir}home-legacy.png`, fullPage: true });
  return page;
});

await test('add expense, undo, backdated income and quick spend', async () => {
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'home');
  // Type key by key (like a person) to catch focus being stolen mid-entry.
  await page.getByRole('button', { name: 'Add transaction' }).click();
  const sheet = dialog(page);
  await sheet.getByLabel('Amount', { exact: true }).pressSequentially('12.50', { delay: 30 });
  await sheet.getByRole('radio', { name: /^Grocery/ }).click();
  await sheet.getByPlaceholder('e.g. Coffee').click();
  await page.keyboard.type('Lunch', { delay: 80 });
  await page.waitForTimeout(150);
  expect(await sheet.getByPlaceholder('e.g. Coffee').inputValue() === 'Lunch', 'typing in the note field lost focus');
  expect(await sheet.getByLabel('Amount', { exact: true }).inputValue() === '12.50', 'amount changed while typing the note');
  await sheet.getByRole('button', { name: /^Add expense/ }).click();
  await page.getByRole('status').getByText('$12.50 spent on Grocery').waitFor();
  expect(await balance(page, 'Grocery') === 19, 'expense not applied');
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Grocery') === 31.5, 'undo did not restore balance');

  // Income is recorded but never added to a budget (no budget picker).
  await page.getByRole('button', { name: 'Add transaction' }).click();
  await dialog(page).getByRole('radio', { name: 'Income', exact: true }).click();
  expect(!(await dialog(page).getByRole('radiogroup', { name: 'Category' }).count()), 'income should not ask for a budget');
  await dialog(page).getByLabel('Amount', { exact: true }).fill('40');
  await dialog(page).getByPlaceholder(/e\.g\./).first().fill('Refund');
  await dialog(page).getByRole('button', { name: 'Yesterday', exact: true }).click();
  await dialog(page).getByRole('button', { name: /^Add income/ }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Shopping') === 65, 'income must not change budgets');
  const tx = JSON.parse(await ls(page, 'tx_v33')).find((t) => t.description === 'Refund');
  const y = new Date(); y.setDate(y.getDate() - 1);
  expect(new Date(tx.date).getDate() === y.getDate(), 'backdated entry has wrong date');

  await page.getByRole('button', { name: 'Add expense to Shopping' }).click();
  const d = dialog(page);
  expect(await d.getByRole('radio', { name: /^Shopping/ }).getAttribute('aria-checked') === 'true', 'quick spend did not preselect budget');
  await d.getByRole('button', { name: '$5', exact: true }).click();
  await d.getByRole('button', { name: /^Add expense/ }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Shopping') === 60, 'quick spend not applied');
  return page;
});

await test('faster adding: budget picked from the note, repeat a recent entry', async () => {
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'home');
  await page.getByRole('button', { name: 'Add transaction' }).click();
  let d = dialog(page);
  await d.getByLabel('Amount', { exact: true }).fill('7');
  await d.getByPlaceholder('e.g. Coffee').fill('Coffee beans');
  await d.getByText('Picked from your note').waitFor();
  expect(await d.getByRole('radio', { name: /^Coffee/ }).getAttribute('aria-checked') === 'true', 'budget not suggested from note');
  await d.getByRole('button', { name: /^Add expense/ }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Coffee') === -11, `suggested expense not saved (${await balance(page, 'Coffee')})`);
  await page.getByRole('button', { name: 'Add transaction' }).click();
  d = dialog(page);
  await d.getByRole('button', { name: /^Repeat Groceries/ }).click();
  expect(await d.getByLabel('Amount', { exact: true }).inputValue() === '38.5', 'repeat did not fill amount');
  await d.getByRole('button', { name: /^Add expense/ }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Grocery') === -7, `repeat not saved (${await balance(page, 'Grocery')})`);
  return page;
});

await test('insights: money in/out and drill into a merchant', async () => {
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'insights');
  await page.getByText('Money out').first().waitFor();
  await page.getByRole('radio', { name: 'Merchants' }).click();
  // Today's entry, so it is always in the current month.
  await page.getByRole('button', { name: /^Coffee beans: .*Show entries/ }).click();
  await dialog(page).getByText('1 entry', { exact: false }).waitFor();
  await dialog(page).getByRole('button', { name: /Coffee beans/ }).click();
  await dialog(page).getByRole('button', { name: 'Save changes' }).waitFor();
  return page;
});

await test('home quick actions open import and move', async () => {
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'home');
  await page.getByRole('region', { name: 'Quick actions' }).getByRole('button', { name: 'Move' }).click();
  expect(await dialog(page).getByRole('radio', { name: 'Move', exact: true }).getAttribute('aria-checked') === 'true', 'move not preselected');
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await page.getByRole('region', { name: 'Quick actions' }).getByRole('button', { name: 'Import' }).click();
  await page.getByTestId('import-input').waitFor({ state: 'attached' });
  expect(page.url().endsWith('#/import'), 'import not opened');
  return page;
});

await test('edit, delete and restore an entry from Activity', async () => {
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'activity');
  await page.getByRole('button', { name: /Groceries/ }).click();
  const d = dialog(page);
  await d.getByLabel('Amount').fill('50');
  await d.getByRole('button', { name: 'Save changes' }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Grocery') === 20, `edit not applied (${await balance(page, 'Grocery')})`);
  await page.getByRole('button', { name: /Groceries/ }).click();
  await dialog(page).getByRole('button', { name: 'Delete entry' }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Grocery') === 70, 'delete did not refund');
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Grocery') === 20, 'restore failed');
  await page.getByLabel('Search activity').fill('costco');
  expect(await page.getByRole('button', { name: /Costco/ }).isVisible(), 'search failed');
  expect(!(await page.getByRole('button', { name: /Dinner out/ }).isVisible()), 'search did not filter');
  return page;
});

await test('move money and split an expense', async () => {
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'home');
  await page.getByRole('button', { name: 'Add transaction' }).click();
  let d = dialog(page);
  await d.getByRole('radio', { name: 'Move', exact: true }).click();
  const pickers = d.getByRole('radiogroup', { name: 'Category' });
  await pickers.nth(0).getByRole('radio', { name: /^Shopping/ }).click();
  await pickers.nth(1).getByRole('radio', { name: /^Coffee/ }).click();
  await d.getByPlaceholder('0.00').fill('10');
  await d.getByRole('button', { name: 'Move money' }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Coffee') === 6 && await balance(page, 'Shopping') === 55, 'transfer not applied');

  await page.getByRole('button', { name: 'Add transaction' }).click();
  d = dialog(page);
  await d.getByRole('radio', { name: 'Split', exact: true }).click();
  await d.getByPlaceholder('e.g. Costco run').fill('Market');
  await d.getByRole('radiogroup', { name: 'Budget for part 1' }).getByRole('radio', { name: 'Grocery' }).click();
  await d.getByLabel('Amount for part 1').fill('6');
  await d.getByRole('radiogroup', { name: 'Budget for part 2' }).getByRole('radio', { name: 'Shopping' }).click();
  await d.getByLabel('Amount for part 2').fill('4');
  await d.getByRole('button', { name: /^Save split/ }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Grocery') === 25.5 && await balance(page, 'Shopping') === 51, 'split not applied');
  return page;
});

await test('spending guards ask before saving', async () => {
  const page = await newPage({ seed: { ...legacyStorage(), daily_spend_limit: '30' } });
  await go(page, 'home');
  await addEntry(page, { amount: '50', category: 'Grocery' });
  await page.getByRole('dialog', { name: 'Daily limit' }).waitFor();
  await page.getByRole('dialog', { name: 'Daily limit' }).getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Grocery') === 31.5, 'expense saved despite cancel');
  return page;
});

await test('plan: goal deposit, bill paid, subscription renewal', async () => {
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'plan');
  await page.getByRole('button', { name: 'Deposit' }).click();
  await dialog(page).getByLabel('Amount').fill('50');
  await dialog(page).getByRole('button', { name: 'Deposit', exact: true }).click();
  await page.getByText('$500 of $2,000').first().waitFor();
  await page.getByRole('tab', { name: 'Bills' }).click();
  await page.getByRole('button', { name: 'Paid', exact: true }).first().click();
  await dialog(page).getByRole('button', { name: 'Mark paid' }).click();
  await page.waitForTimeout(200);
  expect(JSON.parse(await ls(page, 'bills_v2'))[0].lastPaidMonth, 'bill not marked paid');
  await page.getByRole('tab', { name: 'Subscriptions' }).click();
  const before = JSON.parse(await ls(page, 'subscriptions_v2'))[0].nextDue;
  await page.getByRole('button', { name: 'Paid', exact: true }).first().click();
  await dialog(page).getByRole('button', { name: 'Mark paid' }).click();
  await page.waitForTimeout(200);
  const sub = JSON.parse(await ls(page, 'subscriptions_v2'))[0];
  expect(sub.nextDue > before, 'subscription date did not advance');
  expect(await balance(page, 'Shopping') === 48.51, `subscription payment not logged (${await balance(page, 'Shopping')})`);
  for (const tab of ['Goals', 'Bills', 'Subscriptions', 'Net worth', 'Wishlist']) {
    await page.getByRole('tab', { name: tab }).click();
    await page.screenshot({ path: `${outDir}plan-${tab.replace(' ', '-').toLowerCase()}.png`, fullPage: true });
  }
  return page;
});

await test('currency change applies everywhere', async () => {
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'settings');
  await page.getByRole('radio', { name: '£' }).click();
  await go(page, 'home');
  expect(await page.getByText('£157.50').first().isVisible(), 'home not using new currency');
  await go(page, 'activity');
  expect(await page.getByText('−£24').first().isVisible(), 'activity not using new currency');
  return page;
});

await test('backup, erase, restore', async () => {
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'settings');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Backup' }).click()]);
  const file = `${outDir}backup.json`;
  await download.saveAs(file);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  expect(data.categories.length === 5 && data.transactions.length === 9, 'backup incomplete');
  await page.getByRole('button', { name: 'Erase all data' }).click();
  const d = page.getByRole('dialog', { name: 'Erase everything?' });
  await d.getByLabel('Confirmation text').fill('ERASE');
  await d.getByRole('button', { name: 'Erase all data' }).click();
  await page.getByPlaceholder('Your name (optional)').waitFor();
  await page.locator('input[type=file]').setInputFiles(file);
  await page.getByRole('dialog', { name: 'Restore this backup?' }).getByRole('button', { name: 'Restore' }).click();
  await page.getByText('$157.50').first().waitFor();
  expect((await cats(page)).length === 5, 'restore failed');
  return page;
});

await test('works offline after the first visit', async () => {
  if (target && !target.startsWith('http://localhost')) {
    // Service workers need the real origin; covered by the local run.
  }
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'home');
  await page.evaluate(() => navigator.serviceWorker?.ready);
  await page.reload();
  await page.waitForTimeout(500);
  await page.context().setOffline(true);
  await page.reload();
  await page.getByText('$157.50').first().waitFor({ timeout: 5000 });
  await page.context().setOffline(false);
  return page;
});

await test('import bank + card statements, learn a rule, undo, no duplicates', async () => {
  const td = `${outDir}accountactivity.csv`;
  const amex = `${outDir}Summary.csv`;
  writeFileSync(td, SAMPLES.td);
  writeFileSync(amex, SAMPLES.amex);
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'activity');
  await page.getByRole('button', { name: 'Import statements' }).click();
  await page.getByTestId('import-input').setInputFiles([td, amex]);
  await page.getByText('accountactivity.csv').waitFor();
  expect(await page.getByLabel('Card name for accountactivity.csv').inputValue() === 'TD', 'TD not detected');
  expect(await page.getByLabel('Card name for Summary.csv').inputValue() === 'Amex', 'Amex not detected');
  await page.screenshot({ path: `${outDir}import-review.png`, fullPage: true });
  await page.getByRole('tab', { name: /Need budget/ }).click();
  await page.getByRole('button', { name: 'Choose a budget for PRESTO' }).click();
  await dialog(page).getByRole('radio', { name: 'Shopping' }).click();
  await page.getByRole('tab', { name: /Skipped/ }).click();
  expect(await page.getByText('Card payment').first().isVisible(), 'card payment not skipped');
  await page.getByRole('button', { name: /^Add \d+ entr/ }).click();
  await page.getByText(/^Added \d+ entries$/).waitFor();
  await page.screenshot({ path: `${outDir}import-done.png`, fullPage: true });
  const txs = JSON.parse(await ls(page, 'tx_v33'));
  const imported = txs.filter((t) => t.source === 'import');
  expect(imported.find((t) => t.description === 'PRESTO')?.categoryName === 'Shopping', 'chosen budget not used');
  expect(imported.find((t) => t.description === 'Netflix')?.account === 'Amex', 'card label missing');
  expect(JSON.parse(await ls(page, 'import_rules_v1')).some((r) => r.match === 'PRESTO'), 'rule not learned');
  // Only entries inside the current cycle change the balance; older ones are history.
  const coffeeLive = imported.filter((t) => t.categoryName === 'Coffee' && t.affectsBalance !== false).reduce((s, t) => s + (t.type === 'income' ? -t.amount : t.amount), 0);
  expect(imported.some((t) => t.affectsBalance === false), 'older entries should be history-only');
  expect(Math.abs(await balance(page, 'Coffee') - (-4 - coffeeLive)) < 0.001, `coffee balance ${await balance(page, 'Coffee')} (live ${coffeeLive})`);
  await page.getByRole('button', { name: 'Undo import' }).click();
  await page.waitForTimeout(200);
  expect(JSON.parse(await ls(page, 'tx_v33')).every((t) => t.source !== 'import'), 'undo left imported entries');
  expect(await balance(page, 'Coffee') === -4, 'undo did not restore balance');
  // Import again, then a third time: nothing new the third time.
  await go(page, 'import');
  await page.getByTestId('import-input').setInputFiles([td, amex]);
  await page.getByRole('button', { name: /^Add \d+ entr/ }).click();
  await page.getByText(/^Added \d+ entries$/).waitFor();
  await page.getByRole('button', { name: 'Import more files' }).click();
  await page.getByTestId('import-input').setInputFiles([td, amex]);
  await page.getByRole('button', { name: 'Nothing selected' }).waitFor();
  await page.getByRole('tab', { name: /Skipped/ }).click();
  expect(await page.getByText('Already imported').first().isVisible(), 'duplicates not flagged');
  return page;
});

await test('Neo/BMO/Wealthsimple import: suggested budgets and own-name transfers', async () => {
  const files = { 'NeoWorldMastercard.csv': MORE_SAMPLES.neo, 'bmochequingsaving.csv': MORE_SAMPLES.bmoBank, 'activities-export-wealthsimple.csv': MORE_SAMPLES.wealthsimple };
  const paths = Object.entries(files).map(([name, text]) => { writeFileSync(`${outDir}${name}`, text); return `${outDir}${name}`; });
  const seed = { ...legacyStorage(), user_name: '' };
  const page = await newPage({ seed });
  await go(page, 'import');
  await page.getByTestId('import-input').setInputFiles(paths);
  expect(await page.getByLabel('Card name for NeoWorldMastercard.csv').inputValue() === 'Neo Mastercard', 'Neo not detected');
  await page.getByText('1 declined left out', { exact: false }).waitFor();
  await page.getByLabel('Your name').fill('Sam Tester');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText(/^Add budgets for \d+ unsorted/).waitFor();
  await page.screenshot({ path: `${outDir}import-budget-ideas.png`, fullPage: true });
  await page.getByRole('button', { name: /^Add \d+ budgets?$/ }).click();
  await page.waitForTimeout(300);
  const cats = JSON.parse(await ls(page, 'cats_v33')).map((c) => c.name);
  expect(cats.includes('Eating out'), `budgets not created: ${cats}`);
  await page.getByRole('tab', { name: /Skipped/ }).click();
  expect(await page.getByText('E-transfer to/from yourself').first().isVisible(), 'own e-transfer not skipped');
  await page.getByRole('tab', { name: /Need budget/ }).click();
  // Wealthsimple "Spend" rows: one choice for all of them.
  await page.getByRole('button', { name: 'Choose a budget for Card purchase' }).first().click();
  await dialog(page).getByText(/Use for all 2 “Card purchase” entries/).waitFor();
  await dialog(page).getByRole('radio', { name: 'Shopping' }).click();
  await page.waitForTimeout(200);
  expect(!(await page.getByRole('button', { name: 'Choose a budget for Card purchase' }).count()), 'card purchases not all assigned');
  await page.getByRole('button', { name: /^Add \d+ entr/ }).click();
  await page.getByText(/^Added \d+ entries$/).waitFor();
  const txs = JSON.parse(await ls(page, 'tx_v33')).filter((t) => t.source === 'import');
  expect(txs.some((t) => t.description === 'Uber Eats' && t.categoryName === 'Eating out'), 'Uber Eats not sorted into new budget');
  expect(!txs.some((t) => /declined/i.test(t.originalDescription || '')) && txs.filter((t) => t.description === 'DoorDash').length === 1, 'declined charge imported');
  return page;
});

await test('Apple Pay link logs known merchants and asks about new ones', async () => {
  const page = await newPage({ seed: legacyStorage() });
  await page.goto(`${base}#/add?auto=1&amount=CA%244.50&merchant=Tim%20Hortons&card=Amex`);
  await page.getByRole('status').getByText('$4.50 at Tim Hortons → Coffee').waitFor();
  expect(page.url().endsWith('#/home'), 'link not cleared from the address bar');
  const tx = JSON.parse(await ls(page, 'tx_v33')).find((t) => t.source === 'applepay');
  expect(tx && tx.account === 'Amex' && tx.categoryName === 'Coffee', 'apple pay entry wrong');
  await page.goto(`${base}#/add?auto=1&amount=4.50&merchant=Tim%20Hortons`);
  await page.getByRole('status').getByText(/Already logged/).waitFor();
  await page.goto(`${base}#/add?auto=1&amount=19&merchant=Zorblax%20Ltd&card=Visa`);
  const d = dialog(page);
  await d.getByRole('radio', { name: /^Shopping/ }).click();
  expect(await d.getByLabel('Amount', { exact: true }).inputValue() === '19', 'amount not prefilled');
  await d.getByRole('button', { name: /^Add expense/ }).click();
  await page.waitForTimeout(200);
  const z = JSON.parse(await ls(page, 'tx_v33')).find((t) => t.description === 'Zorblax Ltd');
  expect(z && z.source === 'applepay' && z.account === 'Visa', 'confirmed apple pay entry missing source/card');
  await go(page, 'settings');
  await page.getByRole('button', { name: 'Set-up steps' }).click();
  await page.getByTestId('quickadd-template').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${outDir}settings-applepay.png`, fullPage: true });
  return page;
});

await test('user-friendly flows: safe-to-spend, inline budget, stacked Escape, form helpers', async () => {
  const page = await newPage({ seed: legacyStorage() });
  await go(page, 'home');

  // Tappable safe-to-spend math breakdown & direct link to Plan -> Bills.
  await page.getByRole('button', { name: /safe to spend/ }).click();
  await page.getByText('Left across budgets').waitFor();
  await page.getByText('Extra safe to spend').waitFor();
  await page.getByRole('button', { name: 'Unpaid monthly bills' }).click();
  await page.waitForTimeout(200);
  expect(page.url().endsWith('#/plan'), 'unpaid bills link did not open Plan');
  expect(await page.getByRole('tab', { name: 'Bills' }).getAttribute('aria-selected') === 'true', 'Bills tab not auto-selected');

  // Coming up subscription deep-links directly to Plan -> Subscriptions.
  await go(page, 'home');
  await page.getByRole('button', { name: /Netflix/ }).click();
  await page.waitForTimeout(200);
  expect(await page.getByRole('tab', { name: 'Subscriptions' }).getAttribute('aria-selected') === 'true', 'Subscriptions tab not auto-selected');

  // Home + New budget shortcut opens CategoryEditor directly with live preview.
  await go(page, 'home');
  await page.locator('section').filter({ hasText: 'Budgets' }).getByRole('button', { name: 'New' }).click();
  await page.getByRole('dialog', { name: 'New budget' }).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  expect(!(await page.getByRole('dialog').count()), 'Escape did not close New budget dialog');

  // AddSheet: balance preview, Clear amount, collapsible More options, stacked Escape & inline budget creation.
  await page.getByRole('button', { name: 'Add transaction' }).click();
  const sheet = page.getByRole('dialog', { name: 'New expense' });
  await sheet.getByLabel('Amount', { exact: true }).fill('12.50');
  await sheet.getByRole('radio', { name: /^Grocery/ }).click();
  await sheet.getByText('Grocery after this').waitFor();
  await sheet.getByText('$19 left').waitFor();
  await sheet.getByRole('button', { name: 'Clear amount' }).click();
  expect(await sheet.getByLabel('Amount', { exact: true }).inputValue() === '', 'Clear amount did not empty field');

  await sheet.getByRole('button', { name: /More options/ }).click();
  await sheet.getByRole('radiogroup', { name: 'Repeat' }).getByRole('radio', { name: 'Weekly' }).click();
  await sheet.getByRole('button', { name: /More options/ }).click();
  await sheet.getByText(/Repeats weekly/).waitFor();

  // Stacked Escape closes only the topmost dialog (New budget), keeping AddSheet open.
  await sheet.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('dialog', { name: 'New budget' }).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  expect(await page.getByRole('dialog', { name: 'New budget' }).count() === 0, 'topmost dialog did not close on Escape');
  expect(await sheet.isVisible(), 'Escape closed underlying AddSheet');

  // Inline budget creation auto-selects the newly created budget.
  await sheet.getByRole('button', { name: 'New', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'New budget' });
  await editor.getByPlaceholder('e.g. Groceries').fill('Transit');
  await editor.getByPlaceholder('0').fill('40');
  await editor.getByRole('button', { name: 'Create budget' }).click();
  await page.waitForTimeout(200);
  expect(await sheet.getByRole('radio', { name: /^Transit/ }).getAttribute('aria-checked') === 'true', 'new budget was not auto-selected');

  // Move helpers: Move all + live preview + Swap.
  await sheet.getByRole('radio', { name: 'Move', exact: true }).click();
  const moveSheet = dialog(page);
  const pickers = moveSheet.getByRole('radiogroup', { name: 'Category' });
  await pickers.nth(0).getByRole('radio', { name: /^Shopping/ }).click();
  await pickers.nth(1).getByRole('radio', { name: /^Coffee/ }).click();
  await moveSheet.getByRole('button', { name: /Move all \(\$65\)/ }).click();
  expect(await moveSheet.getByPlaceholder('0.00').inputValue() === '65', 'Move all did not fill balance');
  await moveSheet.getByText('Shopping:').waitFor();
  await moveSheet.getByRole('button', { name: 'Swap from and to budgets' }).click();
  expect(await pickers.nth(0).getByRole('radio', { name: /^Coffee/ }).getAttribute('aria-checked') === 'true', 'Swap did not exchange From/To');

  // Split helper: Split evenly divides across parts cleanly.
  await moveSheet.getByRole('radio', { name: 'Split', exact: true }).click();
  const splitSheet = dialog(page);
  await splitSheet.getByLabel('Total amount to split evenly').fill('25');
  await splitSheet.getByRole('button', { name: 'Split evenly' }).click();
  expect(await splitSheet.getByLabel('Amount for part 1').inputValue() === '12.5', 'Split evenly part 1 wrong');
  expect(await splitSheet.getByLabel('Amount for part 2').inputValue() === '12.5', 'Split evenly part 2 wrong');
  return page;
});

await test('user-friendly charts, filters, plan presets & desktop shortcuts', async () => {
  const page = await newPage({ seed: legacyStorage(), viewport: { width: 1280, height: 860 }, colorScheme: 'light' });
  await go(page, 'home');

  // Keyboard shortcuts: N opens AddSheet, Escape closes it, / jumps to Activity search.
  await page.keyboard.press('n');
  await page.getByRole('dialog', { name: 'New expense' }).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  expect(!(await page.getByRole('dialog').count()), 'N shortcut sheet did not close');

  await page.keyboard.press('/');
  await page.waitForTimeout(200);
  expect(page.url().endsWith('#/activity'), '/ shortcut did not open Activity');
  const search = page.getByLabel('Search activity');
  expect(await search.evaluate((el) => document.activeElement === el), '/ shortcut did not focus search');
  await search.fill('costco');
  await page.getByRole('button', { name: 'Clear filters' }).waitFor();
  await page.getByText('of 9').waitFor();
  await search.press('Escape');
  expect(await search.inputValue() === '', 'Escape inside search did not clear query');

  // One-tap theme toggle in desktop sidebar.
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme')) === 'dark', 'sidebar theme toggle did not switch to dark');

  // Insights: This month jump, interactive Daily spending bar, interactive Calendar day drill-down.
  await go(page, 'insights');
  await page.getByRole('button', { name: 'Previous month' }).click();
  await page.getByRole('button', { name: 'This month' }).waitFor();
  await page.getByRole('button', { name: 'This month' }).click();
  await page.waitForTimeout(150);
  expect(!(await page.getByRole('button', { name: 'This month' }).count()), 'This month button did not hide on current month');

  await page.locator('section').filter({ hasText: 'Daily spending' }).getByRole('button', { name: /\$24/ }).first().click();
  await page.locator('section').filter({ hasText: 'Daily spending' }).getByRole('button', { name: 'Reset' }).waitFor();
  await page.locator('section').filter({ hasText: 'Daily spending' }).getByRole('button', { name: 'Reset' }).click();

  await page.locator('section').filter({ hasText: 'Calendar' }).getByRole('button', { name: /\$24/ }).first().click();
  await page.getByRole('button', { name: 'See entries' }).click();
  await dialog(page).getByRole('button', { name: /Coffee beans/ }).waitFor();
  await page.keyboard.press('Escape');

  // Plan: Goal remaining + preset deposit + toast dismiss; Net worth ratio bar; Wishlist shortfall.
  await go(page, 'plan');
  await page.getByRole('tab', { name: 'Goals' }).click();
  await page.getByText('$1,550 to go').waitFor();
  await page.getByRole('button', { name: 'Deposit' }).click();
  await dialog(page).getByRole('button', { name: '$100', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Deposit', exact: true }).click();
  await page.getByText('$550 of $2,000').first().waitFor();
  await page.getByRole('button', { name: 'Dismiss notification' }).click();
  await page.waitForTimeout(150);
  expect(!(await page.getByRole('status').count()), 'toast dismiss button did not close toast');

  await page.getByRole('tab', { name: 'Net worth' }).click();
  await page.getByText('Assets 31%').waitFor();
  await page.getByText('Debts 69%').waitFor();

  await page.getByRole('tab', { name: 'Wishlist' }).click();
  await page.getByText(/Need \$\d+ more/).waitFor();
  return page;
});

await test('user-friendly power flows: inline math, note autocomplete, multi-add, rebalance, undo edit, variable bill, wishlist log', async () => {
  const page = await newPage({ seed: legacyStorage(), viewport: { width: 1280, height: 860 }, colorScheme: 'dark' });
  await go(page, 'home');

  // Keyboard ? opens Keyboard shortcuts reference sheet.
  await page.keyboard.press('?');
  await page.getByRole('dialog', { name: 'Keyboard shortcuts' }).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);

  // Over-budget category offers 1-tap "Cover with Move" prefilled.
  await page.getByRole('button', { name: /^Coffee: .*Open details/ }).click();
  await dialog(page).getByRole('button', { name: 'Cover with Move' }).click();
  await page.waitForTimeout(150);
  const moveDlg = page.getByRole('dialog', { name: 'Move money' });
  expect(await moveDlg.getByPlaceholder('0.00').inputValue() === '4', 'rebalance did not prefill $4');
  await moveDlg.getByRole('button', { name: 'Move money' }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Coffee') === 0, `Coffee should be rebalanced to 0, got ${await balance(page, 'Coffee')}`);

  // CategoryDetail "See all" jumps to Activity pre-filtered to that budget.
  await page.getByRole('button', { name: /^Grocery: .*Open details/ }).click();
  await dialog(page).getByRole('button', { name: 'See all' }).click();
  await page.waitForTimeout(200);
  expect(page.url().endsWith('#/activity'), 'See all did not navigate to Activity');
  await page.getByRole('button', { name: 'Grocery', exact: true }).waitFor();

  // Activity FilterSheet quick date preset ("This month").
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'This month', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Show results' }).click();
  await page.waitForTimeout(150);
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();

  // Edit entry + Undo on "Entry updated" toast restores previous amount & balance.
  await page.getByRole('button', { name: /Groceries/ }).click();
  await dialog(page).getByLabel('Amount').fill('50');
  await dialog(page).getByRole('button', { name: 'Save changes' }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Grocery') === 20, 'edit not applied before undo');
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Grocery') === 31.5, 'undo on edit did not restore Grocery balance');

  // AddSheet: inline math ("12.50 + 3.25"), note autocomplete ("cos" -> "Costco"), and Save & add another.
  await page.getByRole('button', { name: 'New entry' }).click();
  const addDlg = page.getByRole('dialog', { name: 'New expense' });
  await addDlg.getByLabel('Amount', { exact: true }).fill('12.50 + 3.25');
  await addDlg.getByRole('button', { name: /Apply calculated amount \$15\.75/ }).waitFor();
  await addDlg.getByPlaceholder('e.g. Coffee').fill('cos');
  await addDlg.getByRole('button', { name: 'Costco', exact: true }).click();
  expect(await addDlg.getByPlaceholder('e.g. Coffee').inputValue() === 'Costco', 'note autocomplete did not fill Costco');
  await addDlg.getByRole('button', { name: 'Save and add another' }).click();
  await page.waitForTimeout(200);
  expect(await addDlg.isVisible(), 'Save and add another closed the sheet');
  expect(await addDlg.getByLabel('Amount', { exact: true }).inputValue() === '', 'Save and add another did not reset amount');
  expect(await balance(page, 'Grocery') === 15.75, `inline math expense not applied (${await balance(page, 'Grocery')})`);
  await page.keyboard.press('Escape');

  // Plan: Goal deposit history, variable bill amount + inline budget log, Wishlist 1-tap Log expense.
  await go(page, 'plan');
  await page.getByRole('tab', { name: 'Goals' }).click();
  await page.getByRole('button', { name: 'Deposit' }).click();
  await dialog(page).getByRole('button', { name: '$50', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Deposit', exact: true }).click();
  await page.getByRole('button', { name: /History \(1\)/ }).click();
  await page.getByText('+$50').waitFor();

  await page.getByRole('tab', { name: 'Bills' }).click();
  await page.getByRole('button', { name: 'Paid', exact: true }).first().click();
  const payDlg = dialog(page);
  await payDlg.getByLabel('Amount paid').fill('92');
  await payDlg.getByRole('switch', { name: /Also log as an expense/ }).click();
  await payDlg.getByRole('radio', { name: 'Phone' }).click();
  await payDlg.getByRole('button', { name: 'Mark paid' }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Phone') === -27, `variable bill log failed (${await balance(page, 'Phone')})`);

  await page.getByRole('tab', { name: 'Wishlist' }).click();
  await page.getByRole('button', { name: 'Mark Headphones bought' }).click();
  await page.getByRole('status').getByRole('button', { name: 'Log $120' }).click();
  await page.waitForTimeout(150);
  const wishAdd = page.getByRole('dialog', { name: 'New expense' });
  expect(await wishAdd.getByLabel('Amount', { exact: true }).inputValue() === '120', 'wishlist log did not prefill price');
  expect(await wishAdd.getByPlaceholder('e.g. Coffee').inputValue() === 'Headphones', 'wishlist log did not prefill name');
  return page;
});

await test('new features: favorites, auto-scheduler, forecast calendar, debt planner, 6m trend, bulk edit & scanner', async () => {
  const seed = legacyStorage();
  // Inject a duplicate + recurring monthly charge to verify the Rust pattern detector end-to-end.
  const txs = JSON.parse(seed.tx_v33);
  const now = new Date();
  const prevMo = new Date(now);
  prevMo.setDate(prevMo.getDate() - 30);
  txs.unshift(
    { id: 'dup_1', date: new Date(now.getTime() - 3600000).toISOString(), amount: 6.5, description: 'Blue Bottle', categoryId: '2', categoryName: 'Coffee', type: 'expense', tags: [] },
    { id: 'dup_2', date: new Date(now.getTime() - 7200000).toISOString(), amount: 6.5, description: 'Blue Bottle', categoryId: '2', categoryName: 'Coffee', type: 'expense', tags: [] },
    { id: 'rec_1', date: new Date(now.getTime() - 86400000).toISOString(), amount: 14.99, description: 'Spotify Duo', categoryId: '3', categoryName: 'Shopping', type: 'expense', tags: [] },
    { id: 'rec_2', date: prevMo.toISOString(), amount: 14.99, description: 'Spotify Duo', categoryId: '3', categoryName: 'Shopping', type: 'expense', tags: [] }
  );
  seed.tx_v33 = JSON.stringify(txs);

  const page = await newPage({ seed, viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await go(page, 'home');

  // 1. Save a 1-tap Favorite from AddSheet and trigger it directly from Home.
  await page.getByRole('button', { name: 'Add transaction' }).click();
  const addDlg = dialog(page);
  await addDlg.getByLabel('Amount', { exact: true }).fill('4.50');
  await addDlg.getByPlaceholder('e.g. Coffee').fill('Morning espresso');
  await addDlg.getByRole('radio', { name: /^Coffee/ }).click();
  await addDlg.getByRole('button', { name: 'Save as favorite' }).click();
  await page.getByRole('status').getByText(/1-tap favorite/).waitFor();
  await addDlg.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: /Log favorite Morning espresso/ }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Coffee') === -8.5, `1-tap favorite did not deduct balance (${await balance(page, 'Coffee')})`);
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await page.waitForTimeout(200);
  expect(await balance(page, 'Coffee') === -4, '1-tap favorite undo failed');

  // 2. Plan -> Schedules: create biweekly Paycheque & run it once.
  await go(page, 'plan');
  await page.getByRole('tab', { name: /Schedules/ }).click();
  await page.getByRole('button', { name: /Schedule/ }).first().click();
  const scDlg = dialog(page);
  await scDlg.getByPlaceholder(/Paycheque/).fill('Biweekly Pay');
  await scDlg.getByPlaceholder('0.00').fill('1500');
  const nextMonthDay = new Date(now.getFullYear(), now.getMonth(), Math.min(28, now.getDate() + 1)).toISOString().slice(0, 10);
  await scDlg.getByLabel('Next date').fill(nextMonthDay);
  await scDlg.getByRole('button', { name: 'Save schedule' }).click();
  await page.getByText('Biweekly Pay').waitFor();
  await page.screenshot({ path: `${outDir}feature-schedules-favorites.png`, fullPage: true });
  await page.getByRole('button', { name: 'Run Biweekly Pay now' }).click();
  await page.getByRole('status').getByText('$1,500 income recorded').waitFor();

  // 3. Plan -> Calendar: verify projected bills + paycheque on forecast calendar.
  await page.getByRole('tab', { name: /Calendar/ }).click();
  await page.getByText('Planned cashflow').waitFor();
  await page.getByText('Biweekly Pay').first().waitFor();
  await page.screenshot({ path: `${outDir}feature-forecast-calendar.png`, fullPage: true });

  // 4. Plan -> Net worth: edit Student loan APR & inspect Debt Payoff Planner (Avalanche vs Snowball).
  await page.getByRole('tab', { name: /Net worth/ }).click();
  await page.getByRole('button', { name: /Student loan/ }).click();
  const nwDlg = dialog(page);
  await nwDlg.getByLabel('Interest rate (APR %)').fill('8.5');
  await nwDlg.getByLabel('Min payment / mo').fill('260');
  await nwDlg.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('region', { name: 'Debt payoff planner' }).waitFor();
  await page.getByRole('radio', { name: /Snowball/ }).click();
  await page.getByRole('radio', { name: /Avalanche/ }).click();
  await page.getByRole('button', { name: '+$250' }).click();
  await page.screenshot({ path: `${outDir}feature-debt-planner.png`, fullPage: true });

  // 5. Insights: verify 6-month Cashflow & Net worth trend chart.
  await go(page, 'insights');
  const trendRegion = page.getByRole('region', { name: '6-month trend' });
  await trendRegion.waitFor();
  await trendRegion.getByRole('radio', { name: 'Net worth' }).click();
  await trendRegion.getByText('3-month forecast').waitFor();
  await page.screenshot({ path: `${outDir}feature-insights-trend.png`, fullPage: true });

  // 6. Activity: Bulk select + tag + Undo + Rust Pattern Scanner (duplicates + recurring).
  await go(page, 'activity');
  await page.getByRole('button', { name: 'Select entries' }).click();
  await page.getByRole('button', { name: /^Select Blue Bottle/ }).first().click();
  await page.getByRole('button', { name: /^Select Coffee beans/ }).first().click();
  await page.getByRole('region', { name: 'Bulk actions' }).getByRole('button', { name: 'Tag' }).click();
  await dialog(page).getByRole('button', { name: '#bills' }).click();
  await page.getByRole('status').getByText(/Tagged 2 entries with #bills/).waitFor();
  await page.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await page.waitForTimeout(150);

  await page.getByRole('button', { name: 'Scan recurring and duplicates' }).click();
  const scanDlg = dialog(page);
  await scanDlg.getByText('Blue Bottle').waitFor();
  await scanDlg.getByText('Spotify Duo').waitFor();
  await page.screenshot({ path: `${outDir}feature-bulk-scanner.png` });
  await scanDlg.getByRole('button', { name: 'Track' }).first().click();
  await page.getByRole('status').getByText(/Now tracking Spotify Duo/).waitFor();
  return page;
});

// Cloud sync round-trip against the real Firebase project (opt-in, creates
// one anonymous user): E2E_CLOUD=1 npm run e2e
if (process.env.E2E_CLOUD) {
  await test('cloud sync uploads, then restores from Firestore', async () => {
    const page = await newPage({ seed: { ...legacyStorage(), cloud_sync: 'on' } });
    await go(page, 'home');
    await page.getByRole('img', { name: 'Synced to cloud backup' }).waitFor({ timeout: 20000 });
    await addEntry(page, { amount: '7', category: 'Grocery', note: 'Cloud check' });
    await page.waitForTimeout(2500);
    // Wipe the local copy; the cloud copy must bring it back.
    await page.evaluate(() => { localStorage.removeItem('tx_v33'); localStorage.removeItem('cats_v33'); });
    await page.reload();
    await page.getByRole('img', { name: 'Synced to cloud backup' }).waitFor({ timeout: 20000 });
    await page.waitForTimeout(800);
    const txs = JSON.parse(await ls(page, 'tx_v33') || '[]');
    expect(txs.some((t) => t.description === 'Cloud check'), 'entry did not come back from the cloud');
    expect(await balance(page, 'Grocery') === 24.5, `cloud balance wrong (${await balance(page, 'Grocery')})`);
    return page;
  });
}

for (const [label, viewport] of [['phone', { width: 390, height: 844 }], ['ipad', { width: 820, height: 1180 }], ['desktop', { width: 1280, height: 860 }]]) {
  for (const scheme of ['light', 'dark']) {
    await test(`screens render (${label}, ${scheme})`, async () => {
      const page = await newPage({ seed: legacyStorage(), viewport, colorScheme: scheme });
      for (const r of ['home', 'activity', 'insights', 'plan', 'settings', 'import']) {
        await go(page, r);
        await page.waitForTimeout(250);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow <= 0, `${r} scrolls sideways by ${overflow}px`);
        await page.screenshot({ path: `${outDir}${label}-${scheme}-${r}.png`, fullPage: true });
      }
      await go(page, 'home');
      await page.getByRole('button', { name: label === 'desktop' ? 'New entry' : 'Add transaction' }).click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${outDir}${label}-${scheme}-add.png` });
      return page;
    });
  }
}

await browser.close();
server?.kill();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
