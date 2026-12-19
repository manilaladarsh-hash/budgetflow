import { useMemo, useRef, useState } from 'react';
import {
  Upload, FileText, X, ChevronDown, ChevronRight, Check, CircleAlert, ArrowLeft,
  Sparkles, History, ShieldCheck, Wand2, Undo2, ListChecks, Plus, Link2, HelpCircle, SlidersHorizontal, UserCheck
} from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { useFeedback } from '../ui/feedback.jsx';
import {
  parseStatement, buildReview, assignCategory, buildImportTransactions, summarise, suggestAccountLabel, suggestBudgets
} from '../lib/importer.js';
import { learnRule } from '../lib/merchants.js';
import { decodePack } from '../lib/importpack.js';
import { localDayKey, dateFromDayKey, formatShortDate } from '../lib/dates.js';
import { newId } from '../lib/transactions.js';
import { roundMoney } from '../lib/money.js';
import {
  Card, SectionHeader, Eyebrow, Button, Sheet, TextInput, Segmented, Toggle, Badge, EmptyState, IconButton, cx
} from '../ui/primitives.jsx';
import { tintFor } from '../ui/icons.jsx';
import { CategoryBadge, CategoryPicker, useMoney, useSortedCategories } from './shared.jsx';
import CategoryEditor from './CategoryEditor.jsx';

const PAGE = 60;
const FORMATS = ['CSV', 'OFX', 'QFX', 'QBO'];
const SOURCE_LABEL = { rule: 'Your rule', history: 'Learned', guess: 'Suggested', bank: 'Bank category' };

const readFile = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(new Error('Could not read the file'));
  reader.readAsText(file);
});

export default function Import() {
  const { state, actions, now } = useStore();
  const nav = useNav();
  const { notify } = useFeedback();
  const money = useMoney();
  const [files, setFiles] = useState([]); // { id, name, text, account, options, parsed }
  const [overrides, setOverrides] = useState({}); // itemId -> partial item
  const [choices, setChoices] = useState({}); // merchant key -> { categoryId, always, skip }
  const [tab, setTab] = useState('ready');
  const [limit, setLimit] = useState(PAGE);
  const [chooser, setChooser] = useState(null);
  const [done, setDone] = useState(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);

  const addFiles = async (list) => {
    const incoming = [...list].slice(0, 12);
    const loaded = await Promise.all(incoming.map(async (file) => {
      try {
        const text = await readFile(file);
        const first = parseStatement(text, file.name);
        const profile = first.signature ? state.importProfiles[first.signature] : null;
        const options = profile ? { flip: !!profile.flip, dateOrder: profile.dateOrder || undefined } : {};
        const parsed = profile ? parseStatement(text, file.name, options) : first;
        return {
          id: newId(), name: file.name, text, options, parsed,
          account: profile?.label || (parsed.error ? '' : suggestAccountLabel(parsed, file.name))
        };
      } catch (err) {
        return { id: newId(), name: file.name, text: '', options: {}, parsed: { error: err.message }, account: '' };
      }
    }));
    setFiles((f) => [...f, ...loaded]);
    setOverrides({});
    setLimit(PAGE);
    if (inputRef.current) inputRef.current.value = '';
  };

  const updateFile = (id, patch) => {
    setFiles((list) => list.map((f) => {
      if (f.id !== id) return f;
      const next = { ...f, ...patch };
      if (patch.options) next.parsed = parseStatement(f.text, f.name, { ...f.options, ...patch.options });
      if (patch.options) next.options = { ...f.options, ...patch.options };
      return next;
    }));
    setOverrides({});
  };

  const usable = files.filter((f) => !f.parsed.error && f.parsed.rows?.length);
  const baseItems = useMemo(
    () => buildReview({ files: usable.map((f) => ({ id: f.id, account: f.account.trim() || 'Card', parsed: f.parsed })), state, now }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [files, state.transactions, state.categories, state.importRules, state.cycleStartDate]
  );
  const items = useMemo(() => baseItems.map((it) => {
    let next = it;
    const choice = choices[it.key || `id:${it.id}`] || (!it.key && choices[`group:${it.account}|${it.merchant}`]);
    if (choice && it.status !== 'skipped' && it.kind !== 'payment') {
      next = choice.skip ? { ...next, include: false, status: 'skipped', reason: 'Skipped by you' } : assignCategory(next, choice.categoryId, state);
    }
    if (overrides[it.id]) next = { ...next, ...overrides[it.id] };
    return next;
  }), [baseItems, choices, overrides, state]);

  const summary = summarise(items);
  const groups = {
    ready: items.filter((i) => i.include && i.categoryId !== 'income'),
    needs: items.filter((i) => !i.include && i.status === 'needs'),
    income: items.filter((i) => i.include && i.categoryId === 'income'),
    skipped: items.filter((i) => !i.include && i.status === 'skipped')
  };
  const visible = groups[tab] || [];
  const budgetIdeas = useMemo(() => suggestBudgets(items, state.categories), [items, state.categories]);
  const hasETransfers = items.some((i) => /^E-Transfer (to|from) /.test(i.merchant));

  const toggle = (item) => {
    if (!item.categoryId) { setChooser(item); return; }
    setOverrides((o) => ({ ...o, [item.id]: { ...o[item.id], include: !item.include } }));
  };

  const confirm = () => {
    const batchId = newId();
    const txs = buildImportTransactions(items, state, batchId);
    if (!txs.length) return;
    let rules = state.importRules;
    let learned = 0;
    Object.entries(choices).forEach(([key, c]) => {
      if (!c.always || key.startsWith('id:') || key.startsWith('group:')) return;
      rules = learnRule(rules, { key, categoryId: c.skip ? null : c.categoryId, action: c.skip ? 'skip' : 'categorize' });
      learned += 1;
    });
    // Confirming a suggestion also teaches it, so next time it's automatic.
    items.forEach((it) => {
      if (!it.include || !it.key || choices[it.key] || it.suggestion?.source === 'rule' || it.direction !== 'out') return;
      const before = rules;
      rules = learnRule(rules, { key: it.key, categoryId: it.categoryId });
      if (rules !== before) learned += 1;
    });
    const profiles = {};
    usable.forEach((f) => {
      profiles[f.parsed.signature] = {
        label: f.account.trim() || 'Card',
        flip: !!f.options.flip,
        dateOrder: f.options.dateOrder || null,
        lastImport: localDayKey(now),
        lastTo: f.parsed.to,
        bank: f.parsed.bank || ''
      };
    });
    actions.importBatch({ transactions: txs, rules, profiles });
    const byBudget = {};
    txs.forEach((t) => {
      const b = byBudget[t.categoryId] || { spent: 0, credits: 0 };
      if (t.type === 'income') b.credits = roundMoney(b.credits + t.amount); else b.spent = roundMoney(b.spent + t.amount);
      byBudget[t.categoryId] = b;
    });
    setDone({
      batchId,
      count: txs.length,
      spend: summary.spend,
      credits: summary.credits,
      byBudget,
      learned,
      historyOnly: txs.filter((t) => t.affectsBalance === false).length
    });
    setFiles([]);
    setChoices({});
    setOverrides({});
    window.scrollTo({ top: 0 });
  };

  if (done) {
    const budgetEntries = Object.entries(done.byBudget).sort((a, b) => b[1].spent - a[1].spent);
    return (
      <div className="space-y-6 pt-2">
        <section className="bg-hero hero-card rounded-[26px] p-6 sm:p-7">
          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            <span className="w-13 h-13 rounded-[16px] hero-chip text-hero-accent inline-flex items-center justify-center shrink-0">
              <Check size={26} strokeWidth={2.5} />
            </span>
            <div className="min-w-0">
              <p className="font-mono-num text-[11px] font-semibold uppercase tracking-[0.09em] text-hero-muted">
                Import complete
              </p>
              <h2 className="font-serif-display text-[28px] sm:text-[32px] font-semibold text-hero-fg leading-tight mt-0.5">
                Added {done.count} {done.count === 1 ? 'entry' : 'entries'}
              </h2>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-hero-line grid grid-cols-2 sm:grid-cols-3 gap-4">
            <div className="min-w-0">
              <p className="font-mono-num text-[10.5px] uppercase tracking-[0.08em] text-hero-muted">Spent</p>
              <p className="num text-[20px] font-bold text-hero-fg mt-0.5 truncate">{money(done.spend)}</p>
            </div>
            <div className="min-w-0">
              <p className="font-mono-num text-[10.5px] uppercase tracking-[0.08em] text-hero-muted">Refunds / credits</p>
              <p className="num text-[20px] font-bold text-hero-accent mt-0.5 truncate">
                {done.credits ? money(done.credits) : '—'}
              </p>
            </div>
            <div className="col-span-2 sm:col-span-1 min-w-0">
              <p className="font-mono-num text-[10.5px] uppercase tracking-[0.08em] text-hero-muted">Rules learned</p>
              <p className="font-mono-num text-[18px] font-bold text-hero-fg mt-0.5 truncate">
                {done.learned ? `${done.learned} merchant${done.learned === 1 ? '' : 's'}` : 'None new'}
              </p>
            </div>
          </div>

          {done.historyOnly > 0 && (
            <div className="mt-4 rounded-[14px] hero-chip px-3.5 py-2.5 text-[12.5px] text-hero-muted flex items-start gap-2 leading-relaxed">
              <History size={15} className="text-hero-accent shrink-0 mt-0.5" />
              <span>
                {done.historyOnly} older {done.historyOnly === 1 ? 'entry was' : 'entries were'} added to history only, so current budgets weren't changed by them.
              </span>
            </div>
          )}
        </section>

        {budgetEntries.length > 0 && (
          <section>
            <SectionHeader
              eyebrow="Allocation"
              title="By budget"
              action={<Badge mono>{budgetEntries.length} {budgetEntries.length === 1 ? 'budget' : 'budgets'}</Badge>}
            />
            <Card className="divide-y divide-[var(--border)] overflow-hidden">
              {budgetEntries.map(([id, t]) => {
                const c = state.categories.find((x) => x.id === id);
                const share = done.spend > 0 && t.spent > 0 ? Math.round((t.spent / done.spend) * 100) : null;
                return (
                  <div key={id} className="flex items-center gap-3.5 px-4 py-3 min-h-[62px]">
                    <CategoryBadge category={c || { name: id === 'income' ? 'Income' : 'Budget', icon: 'circle' }} size={38} iconSize={18} />
                    <div className="flex-1 min-w-0">
                      <span className="block text-[15px] font-medium text-ink truncate">
                        {c?.name || (id === 'income' ? 'Income' : 'Budget')}
                      </span>
                      {share !== null && (
                        <span className="block font-mono-num text-[11px] text-subtle mt-0.5">{share}% of imported spend</span>
                      )}
                    </div>
                    <span className="text-right shrink-0">
                      {t.spent > 0 && <span className="block num text-[15.5px] font-bold text-ink">{money(t.spent)}</span>}
                      {t.credits > 0 && <span className="block font-mono-num text-[12px] font-semibold text-accent-strong">+{money(t.credits)} refunded</span>}
                    </span>
                  </div>
                );
              })}
            </Card>
          </section>
        )}

        <div className="space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Button
              variant="secondary"
              onClick={() => {
                actions.undoImport(done.batchId);
                notify(`Removed ${done.count} imported entries`);
                setDone(null);
              }}
            >
              <Undo2 size={16} /> Undo import
            </Button>
            <Button onClick={() => nav.go('activity')}>See in Activity</Button>
          </div>
          <Button variant="ghost" className="w-full" onClick={() => setDone(null)}>Import more files</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 pt-2 pb-28">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => nav.go('activity')}
          className="press inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-muted hover:text-ink h-9 px-2.5 -ml-2.5 rounded-full hover:bg-surface-2 transition"
        >
          <ArrowLeft size={16} /> Activity
        </button>
        {usable.length > 0 && (
          <Badge tone="brand" mono>
            {usable.length} {usable.length === 1 ? 'file' : 'files'} loaded
          </Badge>
        )}
      </div>

      {/* Atelier Import Dropzone */}
      <Card
        elevated={!files.length}
        className={cx(
          'border-dashed border-2 transition',
          files.length ? 'p-4 sm:p-5' : 'p-5 sm:p-6',
          dragging ? 'border-brand bg-brand-soft/60' : 'border-line-strong hover:border-brand/50'
        )}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}
      >
        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
          <div className="flex items-start gap-3.5 flex-1 min-w-0">
            <span className="w-12 h-12 rounded-[16px] bg-brand-grad text-brand-fg shadow-brand flex items-center justify-center shrink-0">
              <Upload size={22} />
            </span>
            <div className="flex-1 min-w-0">
              <Eyebrow className="mb-0.5">{files.length ? 'Add batch' : 'Statement workbench'}</Eyebrow>
              <p className="font-display text-[17px] sm:text-[18px] font-bold tracking-[-0.015em] text-ink leading-snug">
                {files.length ? 'Add more statements' : 'Import bank & card statements'}
              </p>
              <p className="text-[13.5px] text-muted mt-0.5 leading-snug">
                CSV, OFX, QFX or QBO from any bank. You can pick several files at once.
              </p>
              <div className="flex flex-wrap items-center gap-1.5 mt-3">
                {FORMATS.map((fmt) => <Badge key={fmt} mono>{fmt}</Badge>)}
              </div>
            </div>
          </div>

          <div className="sm:shrink-0">
            <Button className="w-full sm:w-auto" onClick={() => inputRef.current?.click()}>
              <FileText size={17} /> Choose files
            </Button>
          </div>
        </div>

        <input ref={inputRef} type="file" multiple hidden onChange={(e) => addFiles(e.target.files)} data-testid="import-input" />

        <div className="mt-4 pt-3.5 border-t border-line flex items-center justify-between gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
            <ShieldCheck size={14} className="text-accent-strong shrink-0" />
            Files are read on this device. Nothing is uploaded.
          </span>
          <Badge tone="good" mono className="hidden sm:inline-flex">Local only</Badge>
        </div>
      </Card>

      {!files.length && <LastImported profiles={state.importProfiles} />}
      {!files.length && (
        <div className="grid grid-cols-1 lg:grid-cols-2 lg:items-start gap-4">
          <PasteCode onDone={(r) => setDone(r)} />
          <HowTo />
        </div>
      )}

      {/* Loaded statement files */}
      {files.length > 0 && (
        <div className={cx(files.length > 1 ? 'grid grid-cols-1 lg:grid-cols-2 lg:items-start gap-4' : 'space-y-4')}>
          {files.map((f) => (
            <FileCard
              key={f.id}
              file={f}
              onChange={(patch) => updateFile(f.id, patch)}
              onRemove={() => { setFiles((l) => l.filter((x) => x.id !== f.id)); setOverrides({}); }}
            />
          ))}
        </div>
      )}

      {usable.length > 0 && (
        <div className="space-y-4">
          {!state.prefs.name && hasETransfers && <NamePrompt />}
          {budgetIdeas.length > 0 && <BudgetIdeas ideas={budgetIdeas} />}

          {/* Sculpted 4-tab Review Switcher */}
          <div className="grid grid-cols-4 gap-1.5 p-1.5 rounded-[18px] bg-surface-2 border border-line" role="tablist" aria-label="Review groups">
            {[
              ['ready', 'Adding', groups.ready.length],
              ['needs', 'Need budget', groups.needs.length],
              ['income', 'Income', groups.income.length],
              ['skipped', 'Skipped', groups.skipped.length]
            ].map(([id, label, n]) => {
              const active = tab === id;
              const warnNeeds = id === 'needs' && n > 0;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => { setTab(id); setLimit(PAGE); }}
                  className={cx(
                    'press rounded-[13px] py-2.5 px-1 sm:px-2 text-center border transition min-w-0',
                    active
                      ? 'bg-surface border-line shadow-card text-ink'
                      : 'border-transparent text-muted hover:text-ink hover:bg-surface/50'
                  )}
                >
                  <span className="inline-flex items-center justify-center gap-1.5">
                    {warnNeeds && (
                      <span className="w-2 h-2 rounded-full bg-warn shrink-0" aria-hidden="true" />
                    )}
                    <span className={cx('font-mono-num text-[18px] sm:text-[20px] font-bold leading-tight', warnNeeds && 'text-warn')}>
                      {n}
                    </span>
                  </span>
                  <span className="block text-[11px] sm:text-[12px] font-semibold mt-0.5 truncate">{label}</span>
                </button>
              );
            })}
          </div>

          <p className="text-[13.5px] text-muted px-1 leading-relaxed">
            {tab === 'ready' && 'These will be added. Tap a budget to change it, or the tick to leave one out.'}
            {tab === 'needs' && "BudgetFlow couldn't guess these. Pick a budget and it'll remember the merchant next time."}
            {tab === 'income' && "Pay, interest and other money in. It's recorded for your insights but never added to a budget, so it won't change what you have left to spend."}
            {tab === 'skipped' && 'Card payments, transfers, duplicates and entries you already logged. Tap the tick to add one anyway.'}
          </p>

          <Card className="divide-y divide-[var(--border)] overflow-hidden">
            {visible.length === 0 ? (
              <EmptyState icon={<ListChecks size={22} />} title="Nothing here" body={tab === 'needs' ? 'Every entry has a budget.' : undefined} />
            ) : visible.slice(0, limit).map((it) => (
              <ReviewRow
                key={it.id}
                item={it}
                onToggle={() => toggle(it)}
                onChoose={() => setChooser(it)}
                showAccount={usable.length > 1}
              />
            ))}
          </Card>

          {visible.length > limit && (
            <Button variant="secondary" className="w-full" onClick={() => setLimit((l) => l + PAGE)}>
              Show more ({visible.length - limit})
            </Button>
          )}
        </div>
      )}

      {usable.length > 0 && (
        <div className="fixed inset-x-0 lg:left-64 z-40 px-4 sm:px-6 lg:px-8 no-print bottom-[calc(env(safe-area-inset-bottom)+84px)] lg:bottom-6 pointer-events-none">
          <div className="mx-auto max-w-[976px] pointer-events-auto">
            <div className="rounded-[20px] glass border border-line-strong/60 p-1.5 shadow-pop">
              <Button size="lg" className="w-full" onClick={confirm} disabled={!summary.included}>
                {summary.included ? `Add ${summary.included} ${summary.included === 1 ? 'entry' : 'entries'} · ${money(summary.spend)}` : 'Nothing selected'}
              </Button>
            </div>
          </div>
        </div>
      )}

      <CategoryChooser
        item={chooser}
        count={chooser ? items.filter((i) => i.status !== 'skipped' && (chooser.key ? i.key === chooser.key : !i.key && i.account === chooser.account && i.merchant === chooser.merchant)).length : 0}
        onClose={() => setChooser(null)}
        onPick={({ categoryId, always, skip, applyAll }) => {
          const choiceKey = chooser.key || (applyAll ? `group:${chooser.account}|${chooser.merchant}` : `id:${chooser.id}`);
          setChoices((c) => ({ ...c, [choiceKey]: { categoryId, always: always && !!chooser.key, skip } }));
          setOverrides((o) => {
            const next = { ...o };
            items.filter((i) => (i.key || `id:${i.id}`) === choiceKey || (!i.key && choiceKey === `group:${i.account}|${i.merchant}`)).forEach((i) => { delete next[i.id]; });
            if (chooser.status === 'skipped' && !skip) next[chooser.id] = { ...assignCategory({ ...chooser, status: 'ready' }, categoryId, state), reason: '' };
            return next;
          });
          setChooser(null);
        }}
      />
    </div>
  );
}

function PasteCode({ onDone }) {
  const { actions } = useStore();
  const { notify } = useFeedback();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      const pack = await decodePack(code);
      const r = actions.importPack(pack);
      if (!r.added) { notify('Everything in that code is already in BudgetFlow', { tone: 'info' }); return; }
      const byBudget = {};
      r.transactions.forEach((t) => {
        const b = byBudget[t.categoryId] || { spent: 0, credits: 0 };
        if (t.type === 'income') b.credits = roundMoney(b.credits + t.amount); else b.spent = roundMoney(b.spent + t.amount);
        byBudget[t.categoryId] = b;
      });
      onDone({
        batchId: r.batchId,
        count: r.added,
        byBudget,
        learned: (pack.rules || []).length,
        spend: roundMoney(r.transactions.filter((t) => t.type !== 'income').reduce((s2, t) => s2 + t.amount, 0)),
        credits: roundMoney(r.transactions.filter((t) => t.type === 'income').reduce((s2, t) => s2 + t.amount, 0)),
        historyOnly: r.transactions.filter((t) => t.affectsBalance === false).length
      });
      setCode('');
    } catch (err) {
      notify(err.message, { tone: 'bad' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-4 sm:p-5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-3 text-left min-h-10"
        aria-expanded={open}
      >
        <span className="flex items-center gap-3 min-w-0">
          <span className="w-9 h-9 rounded-[11px] bg-surface-2 border border-line text-muted flex items-center justify-center shrink-0" aria-hidden="true">
            <Link2 size={16} />
          </span>
          <span className="font-semibold text-[14.5px] tracking-[-0.01em] text-ink truncate">
            Have an import code or link?
          </span>
        </span>
        {open ? <ChevronDown size={17} className="text-muted shrink-0" /> : <ChevronRight size={17} className="text-muted shrink-0" />}
      </button>
      {open && (
        <div className="mt-3 pt-3 border-t border-line space-y-3">
          <p className="text-[13.5px] text-muted leading-relaxed">
            Paste the whole link or code. Entries already in BudgetFlow are skipped.
          </p>
          <textarea
            value={code}
            onChange={(e) => setCode(e.target.value)}
            rows={4}
            aria-label="Import code"
            placeholder="https://…#/import?pack=…"
            className="w-full px-3.5 py-3 rounded-[14px] bg-surface-2 border border-line text-ink text-[13px] font-mono outline-none focus:border-brand focus:bg-surface transition resize-none"
          />
          <Button className="w-full" onClick={run} loading={busy} disabled={!code.trim()}>Import</Button>
        </div>
      )}
    </Card>
  );
}

function NamePrompt() {
  const { actions } = useStore();
  const [name, setName] = useState('');
  return (
    <Card className="p-5 border-brand/25">
      <div className="flex items-start gap-3">
        <span className="w-9 h-9 rounded-[11px] bg-brand-soft text-brand-strong border border-brand/20 flex items-center justify-center shrink-0 mt-0.5" aria-hidden="true">
          <UserCheck size={17} />
        </span>
        <div className="flex-1 min-w-0">
          <Eyebrow className="mb-0.5">Transfer detection</Eyebrow>
          <p className="font-display text-[16px] font-bold tracking-[-0.015em] text-ink">What's your name?</p>
          <p className="text-[13.5px] text-muted mt-0.5 leading-relaxed">
            E-transfers to and from yourself (between your own banks) are then skipped instead of counted as spending.
          </p>
          <div className="flex gap-2 mt-3.5">
            <TextInput
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="First and last name"
              aria-label="Your name"
            />
            <Button
              variant="secondary"
              onClick={() => name.trim() && actions.setPrefs({ name: name.trim() })}
              disabled={!name.trim()}
            >
              Save
            </Button>
          </div>
        </div>
      </div>
    </Card>
  );
}

function BudgetIdeas({ ideas }) {
  const { actions } = useStore();
  const { notify } = useFeedback();
  const money = useMoney();
  const [picked, setPicked] = useState(() => new Set(ideas.map((i) => i.concept)));
  const toggle = (c) => setPicked((p) => { const n = new Set(p); if (n.has(c)) n.delete(c); else n.add(c); return n; });
  const create = () => {
    const chosen = ideas.filter((i) => picked.has(i.concept));
    chosen.forEach((i) => actions.addCategory({ name: i.name, limit: i.limit, balance: i.limit, frequency: i.frequency, icon: i.icon, color: i.color }));
    notify(`Added ${chosen.length} budget${chosen.length === 1 ? '' : 's'} — entries sorted`);
  };
  const total = ideas.reduce((s, i) => s + i.count, 0);

  return (
    <Card elevated className="p-5 border-brand/25 space-y-4">
      <div className="flex items-start gap-3">
        <span className="w-10 h-10 rounded-[13px] bg-brand-soft text-brand-strong border border-brand/20 flex items-center justify-center shrink-0" aria-hidden="true">
          <Sparkles size={18} />
        </span>
        <div className="min-w-0">
          <Eyebrow className="mb-0.5">Suggested envelopes</Eyebrow>
          <p className="font-display text-[16.5px] font-bold tracking-[-0.015em] text-ink">
            Add budgets for {total} unsorted entries?
          </p>
          <p className="text-[13.5px] text-muted mt-0.5 leading-relaxed">
            Amounts are based on what you spent in these statements. You can change them later.
          </p>
        </div>
      </div>

      <div className="rounded-[16px] border border-line bg-surface-2/45 divide-y divide-[var(--border)] overflow-hidden">
        {ideas.map((i) => (
          <label key={i.concept} className="flex items-center gap-3 px-3.5 py-2.5 cursor-pointer hover:bg-surface-2/80 transition">
            <input
              type="checkbox"
              checked={picked.has(i.concept)}
              onChange={() => toggle(i.concept)}
              className="w-4.5 h-4.5 accent-[var(--brand)] rounded shrink-0"
            />
            <CategoryBadge category={{ icon: i.icon, color: i.color, name: i.name }} size={34} iconSize={16} />
            <span className="flex-1 min-w-0">
              <span className="block text-[14.5px] font-medium text-ink truncate">{i.name}</span>
              <span className="block font-mono-num text-[11.5px] text-muted">
                {i.count} {i.count === 1 ? 'entry' : 'entries'}
              </span>
            </span>
            <span className="font-mono-num text-[13px] font-semibold text-ink shrink-0">
              {money(i.limit)}/{i.frequency === 'weekly' ? 'wk' : 'mo'}
            </span>
          </label>
        ))}
      </div>

      <Button className="w-full" onClick={create} disabled={!picked.size}>
        Add {picked.size} budget{picked.size === 1 ? '' : 's'}
      </Button>
    </Card>
  );
}

function ReviewRow({ item, onToggle, onChoose, showAccount }) {
  const { state } = useStore();
  const money = useMoney();
  const category = state.categories.find((c) => c.id === item.categoryId);
  const tint = category ? tintFor(category) : null;

  return (
    <div className="flex items-start gap-3 px-3.5 sm:px-4 py-3.5 hover:bg-surface-2/45 transition">
      <button
        type="button"
        onClick={onToggle}
        role="checkbox"
        aria-checked={item.include}
        aria-label={`${item.include ? 'Leave out' : 'Add'} ${item.merchant} ${money(item.amount)}`}
        className={cx(
          'press mt-0.5 w-7 h-7 rounded-[9px] border-2 inline-flex items-center justify-center shrink-0 transition',
          item.include
            ? 'bg-brand border-brand text-brand-fg shadow-card'
            : 'border-line-strong bg-surface hover:border-brand/60'
        )}
      >
        {item.include && <Check size={15} strokeWidth={3} />}
      </button>

      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-3">
          <p className="text-[15px] font-semibold tracking-[-0.01em] text-ink leading-snug truncate">
            {item.merchant || item.raw}
          </p>
          <p className={cx('num text-[15px] font-bold whitespace-nowrap shrink-0', item.direction === 'in' ? 'text-accent-strong' : 'text-ink')}>
            {item.direction === 'in' ? '+' : '−'}{money(item.amount).replace('−', '')}
          </p>
        </div>

        <p className="font-mono-num text-[11.5px] text-muted truncate mt-0.5" title={item.raw}>
          {formatShortDate(dateFromDayKey(item.date))}{showAccount ? ` · ${item.account}` : ''} · {item.raw}
        </p>

        <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
          {item.kind !== 'payment' && (
            <button
              type="button"
              onClick={onChoose}
              className={cx(
                'press h-8 pl-2 pr-2.5 rounded-full text-[13px] font-semibold inline-flex items-center gap-1.5 border transition',
                category
                  ? 'border-transparent'
                  : item.categoryId === 'income'
                    ? 'border-accent/20 bg-accent-soft text-accent-strong pl-3'
                    : 'border-dashed border-warn bg-warn-soft/55 text-warn hover:bg-warn-soft pl-3'
              )}
              style={category ? {
                background: `color-mix(in srgb, ${tint} 12%, var(--surface))`,
                borderColor: `color-mix(in srgb, ${tint} 25%, transparent)`,
                color: tint
              } : undefined}
              aria-label={category ? `Budget: ${category.name}. Change` : `Choose a budget for ${item.merchant}`}
            >
              {category ? (
                <><CategoryBadge category={category} size={20} iconSize={11} className="rounded-[7px]" />{category.name}</>
              ) : item.categoryId === 'income' ? (
                'Income · not budgeted'
              ) : (
                'Choose budget'
              )}
              <ChevronDown size={13} />
            </button>
          )}
          {item.suggestion && item.categoryId === item.suggestion.categoryId && (
            <Badge>
              {item.suggestion.source === 'rule' ? <Wand2 size={11} /> : <Sparkles size={11} />}
              {SOURCE_LABEL[item.suggestion.source]}
            </Badge>
          )}
          {item.kind === 'refund' && <Badge tone="good">Refund</Badge>}
          {item.status === 'skipped' && <Badge tone="neutral">{item.reason}</Badge>}
          {item.historyOnly && item.include && <Badge tone="info"><History size={11} /> History only</Badge>}
          {item.future && <Badge tone="warn">Future date</Badge>}
        </div>
      </div>
    </div>
  );
}

function FileCard({ file, onChange, onRemove }) {
  const [open, setOpen] = useState(false);
  const p = file.parsed;
  if (p.error) {
    return (
      <Card className="p-4 sm:p-5 border-danger/30">
        <div className="flex items-start gap-3">
          <span className="w-10 h-10 rounded-[13px] bg-danger-soft text-danger border border-danger/20 flex items-center justify-center shrink-0">
            <CircleAlert size={19} />
          </span>
          <div className="flex-1 min-w-0">
            <p className="font-display font-bold text-[15px] text-ink truncate">{file.name}</p>
            <p className="text-[13.5px] text-danger mt-0.5">{p.error}</p>
            <p className="text-xs text-muted mt-1 leading-relaxed">
              Make sure it's a CSV or OFX/QFX export of transactions (not a PDF statement). If your bank offers several CSV styles, try another.
            </p>
          </div>
          <IconButton label={`Remove ${file.name}`} size={36} onClick={onRemove}><X size={17} /></IconButton>
        </div>
      </Card>
    );
  }
  const dateLabel = p.from && p.to ? `${formatShortDate(dateFromDayKey(p.from))} – ${formatShortDate(dateFromDayKey(p.to))}` : '';
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span className="w-10 h-10 rounded-[13px] bg-brand-soft text-brand-strong border border-brand/20 flex items-center justify-center shrink-0">
          <FileText size={18} />
        </span>
        <div className="flex-1 min-w-0">
          <p className="font-display font-bold text-[15px] tracking-[-0.01em] text-ink truncate">{file.name}</p>
          <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
            {p.bank && <Badge tone="brand">{p.bank}</Badge>}
            <Badge mono>{p.format}</Badge>
            <Badge mono>{p.rows.length} entries</Badge>
            {dateLabel && <Badge mono>{dateLabel}</Badge>}
            {p.declined ? <Badge tone="warn" mono>{p.declined} declined left out</Badge> : null}
          </div>
        </div>
        <IconButton label={`Remove ${file.name}`} size={36} onClick={onRemove}><X size={17} /></IconButton>
      </div>

      <label className="block mt-4">
        <span className="block text-[12.5px] font-medium tracking-[-0.005em] text-muted mb-1.5">Which card or account is this?</span>
        <TextInput
          value={file.account}
          onChange={(e) => onChange({ account: e.target.value.slice(0, 30) })}
          placeholder="e.g. Amex Cobalt"
          aria-label={`Card name for ${file.name}`}
        />
      </label>

      {p.warnings?.includes('dates-ambiguous') && (
        <div className="mt-3.5 rounded-[16px] bg-warn-soft/75 border border-warn/25 p-3 space-y-2">
          <p className="text-[12.5px] font-semibold text-warn">Dates could be read either way. Which is right?</p>
          <Segmented
            size="sm"
            ariaLabel="Date order"
            value={p.dateOrder || 'MDY'}
            onChange={(dateOrder) => onChange({ options: { dateOrder } })}
            options={[{ value: 'MDY', label: 'Month/Day' }, { value: 'DMY', label: 'Day/Month' }]}
          />
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="mt-3 h-9 inline-flex items-center gap-1.5 text-[13px] font-semibold text-muted hover:text-ink transition"
        aria-expanded={open}
      >
        <SlidersHorizontal size={14} />
        <span>Amounts look wrong?</span>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>

      {open && (
        <div className="mt-1.5 rounded-[14px] bg-surface-2/80 border border-line p-3.5 space-y-3">
          <p className="text-xs text-muted leading-relaxed">
            If purchases show up as refunds (green, with +), flip the signs for this file. BudgetFlow remembers it for this bank.
          </p>
          <Toggle
            checked={!!p.flipped}
            onChange={(flip) => onChange({ options: { flip } })}
            label="Flip money in / money out"
          />
          {p.dateOrder && !p.warnings?.includes('dates-ambiguous') && (
            <Segmented
              size="sm"
              ariaLabel="Date order"
              value={p.dateOrder}
              onChange={(dateOrder) => onChange({ options: { dateOrder } })}
              options={[{ value: 'MDY', label: 'Month/Day' }, { value: 'DMY', label: 'Day/Month' }]}
            />
          )}
          {p.dropped > 0 && (
            <p className="font-mono-num text-[11.5px] text-subtle">
              {p.dropped} row{p.dropped === 1 ? '' : 's'} without a date or amount (like headers or totals) were ignored.
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

function CategoryChooser({ item, count, onClose, onPick }) {
  const categories = useSortedCategories();
  const money = useMoney();
  const [always, setAlways] = useState(true);
  const [applyAll, setApplyAll] = useState(true);
  const [creating, setCreating] = useState(false);
  if (!item) return null;
  const isIncome = item.direction === 'in';
  const learnable = !!item.key;
  const remember = always && learnable;
  const subtitle = `${isIncome ? '+' : '−'}${money(item.amount).replace('−', '')} · ${formatShortDate(dateFromDayKey(item.date))} · ${item.account}`;

  return (
    <>
      <Sheet open={!creating} onClose={onClose} title={item.merchant || 'Choose a budget'} subtitle={subtitle}>
        <CategoryPicker
          categories={categories}
          value={item.categoryId}
          onChange={(categoryId) => onPick({ categoryId, always: remember, applyAll })}
          showBalance={false}
        />
        {isIncome && (
          <Button
            variant={item.categoryId === 'income' ? 'soft' : 'secondary'}
            className="w-full mt-3"
            onClick={() => onPick({ categoryId: 'income', always: false, applyAll })}
          >
            Income · not added to a budget
          </Button>
        )}
        {isIncome && (
          <p className="text-xs text-subtle mt-2">
            Pick a budget above only if this is a refund for something you bought.
          </p>
        )}
        <Button variant="ghost" size="sm" className="mt-3" onClick={() => setCreating(true)}>
          <Plus size={16} /> New budget
        </Button>

        <div className="mt-4 rounded-[16px] bg-surface-2/75 border border-line p-3.5 space-y-3">
          {learnable ? (
            <Toggle
              checked={always}
              onChange={setAlways}
              label={`Always use this for ${item.merchant}`}
              description={count > 1 ? `Also applies to the other ${count - 1} ${item.merchant} entries in this import.` : 'Future imports and Apple Pay entries sort automatically.'}
            />
          ) : (
            <>
              {count > 1 && (
                <Toggle
                  checked={applyAll}
                  onChange={setApplyAll}
                  label={`Use for all ${count} “${item.merchant}” entries from ${item.account}`}
                  description="Your bank doesn't say where these were spent, so this applies to this import only."
                />
              )}
              {count <= 1 && (
                <p className="text-xs text-subtle leading-relaxed">
                  Your bank doesn't say where this was spent, so it can't be remembered for next time.
                </p>
              )}
            </>
          )}
          {!isIncome && (
            <Button
              variant="secondary"
              className="w-full"
              onClick={() => onPick({ categoryId: null, always: remember, skip: true, applyAll })}
            >
              {remember ? `Always skip ${item.merchant}` : !learnable && applyAll && count > 1 ? `Skip all ${count}` : 'Skip this one'}
            </Button>
          )}
        </div>
      </Sheet>
      <CategoryEditor
        open={creating}
        category={null}
        onClose={() => setCreating(false)}
        onCreated={(categoryId) => { setCreating(false); onPick({ categoryId, always: remember, applyAll }); }}
      />
    </>
  );
}

function LastImported({ profiles }) {
  const recent = Object.values(profiles || {})
    .filter((p) => p.lastImport)
    .sort((a, b) => b.lastImport.localeCompare(a.lastImport));
  if (!recent.length) return null;

  return (
    <section>
      <SectionHeader
        eyebrow="History"
        title="Last imported"
        action={<Badge mono>{recent.length} {recent.length === 1 ? 'account' : 'accounts'}</Badge>}
      />
      <Card className="divide-y divide-[var(--border)] overflow-hidden">
        {recent.map((p) => (
          <div key={`${p.label}-${p.lastImport}`} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 px-4 py-3">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[14.5px] font-semibold text-ink truncate">{p.label}</span>
              {p.bank && <Badge mono>{p.bank}</Badge>}
            </div>
            <span className="font-mono-num text-[12px] text-muted">
              up to {p.lastTo ? formatShortDate(dateFromDayKey(p.lastTo)) : '—'} · imported {formatShortDate(dateFromDayKey(p.lastImport))}
            </span>
          </div>
        ))}
        <p className="px-4 py-3 text-xs text-subtle bg-surface-2/40">
          Downloading overlapping dates is fine. Entries already imported are skipped automatically.
        </p>
      </Card>
    </section>
  );
}

function HowTo() {
  const [open, setOpen] = useState(false);
  return (
    <Card className="p-4 sm:p-5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-3 text-left min-h-10"
        aria-expanded={open}
      >
        <span className="flex items-center gap-3 min-w-0">
          <span className="w-9 h-9 rounded-[11px] bg-surface-2 border border-line text-muted flex items-center justify-center shrink-0" aria-hidden="true">
            <HelpCircle size={16} />
          </span>
          <span className="font-semibold text-[14.5px] tracking-[-0.01em] text-ink truncate">
            How do I get the file?
          </span>
        </span>
        {open ? <ChevronDown size={17} className="text-muted shrink-0" /> : <ChevronRight size={17} className="text-muted shrink-0" />}
      </button>
      {open && (
        <div className="text-[13.5px] text-muted space-y-3 mt-3 pt-3 border-t border-line leading-relaxed">
          <ol className="list-decimal pl-5 space-y-1.5">
            <li>Sign in to your bank or card <b className="text-ink">website</b> (banking apps usually can't export).</li>
            <li>Open the card or account and find <b className="text-ink">Download</b>, <b className="text-ink">Export</b> or the download icon near your transactions.</li>
            <li>Pick a date range (e.g. since your last import) and the <b className="text-ink">CSV</b> format. It may be called <i>Spreadsheet</i>, <i>Excel (CSV)</i> or <i>Comma-separated</i>. <b className="text-ink">QFX / OFX</b> (Quicken or Money) works too.</li>
            <li>Come back here and choose the files. On a phone they're usually in <i>Files → Downloads</i>.</li>
          </ol>
          <p>
            Works with exports from RBC, TD, Scotiabank, CIBC, BMO, Tangerine, Simplii, Amex, Capital One, PC Financial, National Bank, Desjardins and most others. PDF statements can't be read. Download the CSV instead.
          </p>
          <div className="flex items-start gap-2.5 rounded-[14px] bg-surface-2/80 border border-line p-3 text-[13px]">
            <Badge tone="brand" className="shrink-0 mt-0.5">Tip</Badge>
            <span className="text-ink">
              Do it once a week: download each card's recent activity and import them all together. It takes a couple of minutes.
            </span>
          </div>
        </div>
      )}
    </Card>
  );
}
