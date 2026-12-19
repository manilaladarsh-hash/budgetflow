import { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles, Mic, Camera, Plus, X, Repeat, ArrowDown, Upload, Wand2, History, ChevronRight } from 'lucide-react';
import { useNav } from '../state/nav.js';
import { suggestCategory, historyIndex } from '../lib/merchants.js';
import { useStore } from '../state/store.jsx';
import { useFeedback } from '../ui/feedback.jsx';
import { parseAmount, roundMoney } from '../lib/money.js';
import { localDayKey, addDays, isoForDay } from '../lib/dates.js';
import { buildTransaction, buildTransfer, INCOME_CATEGORY } from '../lib/transactions.js';
import { spentOnDay } from '../lib/analytics.js';
import { callGemini, extractJson, prompts, fileToBase64 } from '../lib/gemini.js';
import { Sheet, Segmented, MoneyInput, TextInput, Chip, Button, Field, Eyebrow, cx } from '../ui/primitives.jsx';
import { CatIcon, tintFor } from '../ui/icons.jsx';
import { CategoryPicker, useMoney, useSortedCategories } from './shared.jsx';

const PRESETS = [5, 10, 20, 50];
const blankLine = () => ({ categoryId: '', amount: '', description: '' });

export default function AddSheet({ state: open, onClose }) {
  const { state, actions, now } = useStore();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const categories = useSortedCategories();
  const [mode, setMode] = useState('expense');
  const [form, setForm] = useState({});
  const [lines, setLines] = useState([blankLine(), blankLine()]);
  const [splitLabel, setSplitLabel] = useState('');
  const [transfer, setTransfer] = useState({ fromId: '', toId: '', amount: '' });
  const [newTag, setNewTag] = useState('');
  const [error, setError] = useState('');
  const [aiText, setAiText] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const fileRef = useRef(null);
  const nav = useNav();
  const [catTouched, setCatTouched] = useState(false);
  const [suggested, setSuggested] = useState(false);
  const history = useMemo(() => (open ? historyIndex(state.transactions) : null), [open, state.transactions]);
  // Recent distinct expenses, for one-tap repeat.
  const recents = useMemo(() => {
    if (!open) return [];
    const seen = new Set();
    const list = [];
    for (const t of state.transactions) {
      if (list.length >= 6) break;
      if ((t.type && t.type !== 'expense') || t.isSplit || !t.description || !state.categories.some((c) => c.id === t.categoryId)) continue;
      const key = `${t.description.toLowerCase()}|${t.categoryId}|${t.amount}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(t);
    }
    return list;
  }, [open, state.transactions, state.categories]);

  useEffect(() => {
    if (!open) return;
    const p = open.prefill || {};
    setMode(open.type || 'expense');
    setForm({
      amount: p.amount !== undefined ? String(p.amount) : '',
      description: p.description || '',
      categoryId: open.categoryId || p.categoryId || '',
      day: p.day || localDayKey(new Date()),
      recurring: p.recurring || 'none',
      tags: p.tags || [],
      extra: p.extra || null
    });
    setLines([blankLine(), blankLine()]);
    setSplitLabel('');
    setTransfer({ fromId: open.categoryId || '', toId: '', amount: '' });
    setError('');
    setAiText('');
    setNewTag('');
    setCatTouched(!!(open.categoryId || p.categoryId));
    setSuggested(false);
  }, [open]);

  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setError(''); };
  const pickCategory = (categoryId) => { setCatTouched(true); setSuggested(false); set({ categoryId }); };
  const setNote = (description) => {
    const patch = { description };
    // Until a budget is picked by hand, guess it from the note (rules, then history).
    if (mode === 'expense' && !catTouched && description.trim().length >= 3) {
      const hit = suggestCategory({ description, categories: state.categories, rules: state.importRules || [], history });
      if (hit?.categoryId && hit.categoryId !== form.categoryId) { patch.categoryId = hit.categoryId; setSuggested(true); }
    }
    set(patch);
  };
  const repeat = (t) => {
    setCatTouched(true);
    setSuggested(false);
    set({ amount: String(t.amount), description: t.description, categoryId: t.categoryId, tags: t.tags || [] });
  };
  const today = localDayKey(now);
  const yesterday = localDayKey(addDays(now, -1));
  const hasAI = !!state.prefs.geminiKey;

  const amountNum = parseAmount(form.amount);
  const splitTotal = useMemo(() => lines.reduce((s, l) => s + (parseAmount(l.amount) || 0), 0), [lines]);
  const validSplitCount = useMemo(() => lines.filter((l) => l.categoryId && parseAmount(l.amount) > 0).length, [lines]);

  const saveEntry = async () => {
    const category = mode === 'income' ? INCOME_CATEGORY : state.categories.find((c) => c.id === form.categoryId);
    if (!Number.isFinite(amountNum) || amountNum <= 0) return setError('Enter an amount above zero.');
    if (!category) return setError('Choose a budget.');
    const isExpense = mode === 'expense';
    if (isExpense) {
      const { alertThreshold, dailyLimit } = state.prefs;
      if (alertThreshold > 0 && amountNum > alertThreshold) {
        const ok = await ask({ title: 'Large expense', message: `${money(amountNum)} is above your ${money(alertThreshold)} alert. Save it anyway?`, confirmLabel: 'Save anyway' });
        if (!ok) return undefined;
      }
      if (dailyLimit > 0 && form.day === today) {
        const total = spentOnDay(state.transactions, now) + amountNum;
        if (total > dailyLimit) {
          const ok = await ask({ title: 'Daily limit', message: `This brings today's spending to ${money(total)}, over your ${money(dailyLimit)} daily limit. Save it anyway?`, confirmLabel: 'Save anyway' });
          if (!ok) return undefined;
        }
      }
    }
    const tx = buildTransaction({
      type: mode,
      amount: amountNum,
      description: form.description,
      category,
      date: isoForDay(form.day, new Date()),
      recurring: form.recurring,
      tags: form.tags,
      extra: form.extra || {}
    });
    actions.addTransactions([tx]);
    onClose();
    notify(isExpense ? `${money(tx.amount)} spent on ${category.name}` : `${money(tx.amount)} income recorded`, {
      actionLabel: 'Undo',
      onAction: () => actions.deleteTransaction(tx.id)
    });
    return undefined;
  };

  const saveTransfer = () => {
    const from = state.categories.find((c) => c.id === transfer.fromId);
    const to = state.categories.find((c) => c.id === transfer.toId);
    const amount = parseAmount(transfer.amount);
    if (!from || !to) return setError('Choose both budgets.');
    if (from.id === to.id) return setError('Pick two different budgets.');
    if (!Number.isFinite(amount) || amount <= 0) return setError('Enter an amount above zero.');
    const tx = buildTransfer({ from, to, amount });
    actions.addTransactions([tx]);
    onClose();
    notify(`Moved ${money(amount)} from ${from.name} to ${to.name}`, { actionLabel: 'Undo', onAction: () => actions.deleteTransaction(tx.id) });
    return undefined;
  };

  const saveSplit = () => {
    const valid = lines.filter((l) => l.categoryId && parseAmount(l.amount) > 0);
    if (valid.length < 2) return setError('Add at least two lines with a budget and an amount.');
    const date = new Date().toISOString();
    const label = splitLabel.trim() || 'Split';
    const txs = valid.map((l) => {
      const category = state.categories.find((c) => c.id === l.categoryId);
      return buildTransaction({
        type: 'expense', amount: parseAmount(l.amount), category, date,
        description: `${label}: ${l.description.trim() || category.name}`, extra: { isSplit: true }
      });
    });
    actions.addTransactions(txs);
    onClose();
    notify(`Split ${money(roundMoney(splitTotal))} across ${txs.length} budgets`, {
      actionLabel: 'Undo',
      onAction: () => txs.forEach((t) => actions.deleteTransaction(t.id))
    });
    return undefined;
  };

  const submit = (e) => {
    e?.preventDefault();
    if (mode === 'transfer') return saveTransfer();
    if (mode === 'split') return saveSplit();
    return saveEntry();
  };

  // ---- AI assist ----
  const applyParsed = (d) => {
    const amount = Number(d?.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('No amount found');
    const cat = state.categories.find((c) => c.id === String(d.categoryId)) || state.categories.find((c) => c.name.toLowerCase() === String(d.categoryId || '').toLowerCase());
    if (d.type === 'income' || d.type === 'expense') setMode(d.type);
    set({ amount: String(roundMoney(amount)), description: d.description || form.description, categoryId: cat?.id || form.categoryId });
  };
  const runMagic = async (text) => {
    const input = (text ?? aiText).trim();
    if (!input) return;
    setAiBusy(true);
    try {
      const reply = await callGemini({ apiKey: state.prefs.geminiKey, model: state.prefs.aiModel, prompt: prompts.parseEntry(input, state.categories) });
      applyParsed(extractJson(reply));
      setAiText('');
    } catch (err) {
      notify(err.message?.startsWith('Gemini') || err.message?.startsWith('Could not') ? err.message : 'Could not understand that — try "12.50 coffee".', { tone: 'bad' });
    } finally {
      setAiBusy(false);
    }
  };
  const scanReceipt = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAiBusy(true);
    try {
      const image = await fileToBase64(file);
      const reply = await callGemini({ apiKey: state.prefs.geminiKey, model: state.prefs.aiModel, prompt: prompts.receipt(state.categories), image });
      applyParsed(extractJson(reply));
      notify('Receipt read — check the details and save');
    } catch (err) {
      notify('Could not read that receipt.', { tone: 'bad' });
    } finally {
      setAiBusy(false);
    }
  };
  const SpeechRecognition = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
  const listen = () => {
    if (!SpeechRecognition) return;
    const rec = new SpeechRecognition();
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (ev) => {
      const said = ev.results[0][0].transcript;
      setAiText(said);
      runMagic(said);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  };

  const toggleTag = (tag) => set({ tags: form.tags?.includes(tag) ? form.tags.filter((t) => t !== tag) : [...(form.tags || []), tag] });
  const addTag = () => {
    const tag = newTag.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-');
    if (!tag) return;
    if (!state.tags.includes(tag)) actions.setTags([...state.tags, tag]);
    if (!form.tags?.includes(tag)) set({ tags: [...(form.tags || []), tag] });
    setNewTag('');
  };

  const title = { expense: 'New expense', income: 'New income', transfer: 'Move money', split: 'Split expense' }[mode];
  const cta = mode === 'transfer' ? 'Move money'
    : mode === 'split' ? `Save split${splitTotal > 0 ? ` · ${money(roundMoney(splitTotal))}` : ''}`
      : `${mode === 'income' ? 'Add income' : 'Add expense'}${amountNum > 0 ? ` · ${money(roundMoney(amountNum))}` : ''}`;

  const isCustomDay = form.day && form.day !== today && form.day !== yesterday;

  return (
    <Sheet open={!!open} onClose={onClose} title={title} footer={<Button size="lg" className="w-full" onClick={submit}>{cta}</Button>}>
      <form onSubmit={submit} className="space-y-5">
        <Segmented
          ariaLabel="Entry type"
          value={mode}
          onChange={(m) => { setMode(m); setError(''); }}
          options={[
            { value: 'expense', label: 'Expense' },
            { value: 'income', label: 'Income' },
            { value: 'transfer', label: 'Move' },
            { value: 'split', label: 'Split' }
          ]}
        />

        {(mode === 'expense' || mode === 'income') && (
          <>
            {hasAI && (
              <div className="rounded-[16px] bg-surface-2/85 border border-line-strong/70 focus-within:border-brand focus-within:bg-surface p-1.5 pl-2.5 flex items-center gap-1.5 transition">
                <span className="w-7 h-7 rounded-[9px] bg-brand-soft text-brand inline-flex items-center justify-center shrink-0" aria-hidden="true">
                  <Sparkles size={15} strokeWidth={2.2} />
                </span>
                <input
                  value={aiText}
                  onChange={(e) => setAiText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); runMagic(); } }}
                  placeholder={listening ? 'Listening…' : 'Describe it: "12.50 lunch with Sam"'}
                  aria-label="Describe the entry for AI"
                  className="flex-1 min-w-0 h-9 bg-transparent outline-none focus-visible:outline-none text-[14.5px] text-ink placeholder:text-subtle px-1"
                />
                {aiText.trim() ? (
                  <Button size="sm" onClick={() => runMagic()} loading={aiBusy}>Fill</Button>
                ) : (
                  <div className="flex items-center gap-0.5 shrink-0">
                    {SpeechRecognition && (
                      <button
                        type="button"
                        onClick={listen}
                        aria-label="Speak the entry"
                        className={cx(
                          'press w-9 h-9 rounded-[11px] inline-flex items-center justify-center transition',
                          listening ? 'bg-danger-soft text-danger' : 'text-muted hover:text-ink hover:bg-surface-3/70'
                        )}
                      >
                        <Mic size={17} strokeWidth={2.1} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => fileRef.current?.click()}
                      aria-label="Scan a receipt"
                      className="press w-9 h-9 rounded-[11px] inline-flex items-center justify-center text-muted hover:text-ink hover:bg-surface-3/70 transition"
                      disabled={aiBusy}
                    >
                      {aiBusy ? <span className="w-4 h-4 rounded-full border-2 border-current border-t-transparent anim-spin" /> : <Camera size={17} strokeWidth={2.1} />}
                    </button>
                    <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={scanReceipt} />
                  </div>
                )}
              </div>
            )}

            {/* Editorial Amount Stage */}
            <div
              className="rounded-[22px] bg-surface-2 border border-line focus-within:border-line-strong focus-within:shadow-card p-4 transition"
              style={{
                background: `color-mix(in srgb, ${mode === 'income' ? 'var(--accent)' : 'var(--brand)'} 5%, var(--surface-2))`
              }}
            >
              <div className="flex items-center justify-between gap-2 min-h-[22px] mb-1">
                <Eyebrow className={mode === 'income' ? 'text-accent-strong' : 'text-muted'}>
                  {mode === 'income' ? 'Income amount' : 'Expense amount'}
                </Eyebrow>
                {form.amount && (
                  <button
                    type="button"
                    onClick={() => set({ amount: '' })}
                    aria-label="Clear amount"
                    className="font-mono-num text-[11px] font-medium text-subtle hover:text-ink px-1.5 py-0.5 rounded-md hover:bg-surface/80 transition"
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex items-baseline gap-2 py-0.5">
                <span
                  aria-hidden="true"
                  className={cx(
                    'font-serif-display text-[30px] font-semibold leading-none select-none shrink-0 transition-colors',
                    amountNum > 0 ? (mode === 'income' ? 'text-accent-strong' : 'text-ink') : 'text-subtle'
                  )}
                >
                  {money.symbol}
                </span>
                <input
                  inputMode="decimal"
                  autoComplete="off"
                  value={form.amount ?? ''}
                  onChange={(e) => set({ amount: e.target.value })}
                  placeholder="0.00"
                  aria-label="Amount"
                  data-autofocus
                  className={cx(
                    'w-full min-w-0 bg-transparent border-0 outline-none focus-visible:outline-none font-serif-display text-[42px] leading-[1.08] font-bold tracking-tight placeholder:text-subtle/45',
                    mode === 'income' ? 'text-accent-strong' : 'text-ink'
                  )}
                />
              </div>
              <div className="grid grid-cols-4 gap-2 mt-3 pt-3 border-t border-line">
                {PRESETS.map((p) => {
                  const active = amountNum === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      aria-pressed={active}
                      onClick={() => set({ amount: String(p) })}
                      className={cx(
                        'press h-9 rounded-[11px] font-mono-num text-[13px] font-semibold border transition inline-flex items-center justify-center',
                        active
                          ? (mode === 'income'
                              ? 'bg-accent-soft text-accent-strong border-accent/35 shadow-card'
                              : 'bg-brand text-brand-fg border-transparent shadow-card')
                          : 'bg-surface text-ink border-line hover:border-line-strong hover:bg-surface/85 shadow-[0_1px_1px_rgba(0,0,0,0.03)]'
                      )}
                    >
                      {money(p)}
                    </button>
                  );
                })}
              </div>
            </div>

            {mode === 'expense' && recents.length > 0 && (
              <div>
                <Eyebrow className="mb-2 flex items-center gap-1.5">
                  <History size={12} aria-hidden="true" /> Repeat a recent one
                </Eyebrow>
                <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-5 px-5 pb-0.5">
                  {recents.map((t) => {
                    const c = state.categories.find((x) => x.id === t.categoryId);
                    const tint = tintFor(c);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => repeat(t)}
                        aria-label={`Repeat ${t.description}, ${money(t.amount)} in ${c?.name}`}
                        className="press shrink-0 h-11 pl-1.5 pr-3 rounded-[14px] border border-line bg-surface hover:border-line-strong hover:bg-surface-2/60 shadow-card inline-flex items-center gap-2 text-[13.5px] transition"
                      >
                        <span
                          className="w-8 h-8 rounded-[10px] inline-flex items-center justify-center shrink-0"
                          style={{
                            background: `color-mix(in srgb, ${tint} 13%, var(--surface))`,
                            border: `1px solid color-mix(in srgb, ${tint} 22%, transparent)`,
                            color: tint
                          }}
                          aria-hidden="true"
                        >
                          <CatIcon name={c?.icon} size={15} strokeWidth={2.1} />
                        </span>
                        <span className="max-w-28 truncate font-medium text-ink">{t.description}</span>
                        <span className="font-mono-num text-[12px] font-semibold text-muted">{money(t.amount)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <Field label="Note">
              <TextInput value={form.description ?? ''} onChange={(e) => setNote(e.target.value)} placeholder={mode === 'income' ? 'e.g. Paycheque' : 'e.g. Coffee'} maxLength={80} />
            </Field>

            {mode === 'income' ? (
              <p className="text-[13.5px] text-muted rounded-[16px] bg-surface-2/80 border border-line px-4 py-3 leading-relaxed">
                Income is recorded for your insights and savings rate. It isn't added to a budget, so it won't change what you have left to spend. To top up a budget, edit the budget or use <b className="text-ink font-semibold">Move</b>.
              </p>
            ) : (
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <Eyebrow>Budget</Eyebrow>
                  {suggested && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-brand-soft text-brand-strong text-[11.5px] font-semibold">
                      <Wand2 size={12} aria-hidden="true" /> Picked from your note
                    </span>
                  )}
                </div>
                <CategoryPicker categories={categories} value={form.categoryId} onChange={pickCategory} />
              </div>
            )}

            <div>
              <Eyebrow className="mb-2">Date</Eyebrow>
              <div className="flex gap-2 items-center min-w-0">
                <Chip active={form.day === today} onClick={() => set({ day: today })}>Today</Chip>
                <Chip active={form.day === yesterday} onClick={() => set({ day: yesterday })}>Yesterday</Chip>
                <input
                  type="date"
                  value={form.day || today}
                  max={today}
                  onChange={(e) => set({ day: e.target.value || today })}
                  aria-label="Pick a date"
                  className={cx(
                    'flex-1 min-w-0 min-h-0! h-9 px-2.5 rounded-full border font-mono-num text-[12.5px] outline-none focus:border-brand transition',
                    isCustomDay
                      ? 'border-brand/40 bg-brand-soft text-brand-strong font-medium'
                      : 'border-line bg-surface text-ink hover:border-line-strong'
                  )}
                />
              </div>
            </div>

            <div>
              <Eyebrow className="mb-2 flex items-center gap-1.5">
                <Repeat size={12} aria-hidden="true" /> Repeat each cycle
              </Eyebrow>
              <Segmented
                ariaLabel="Repeat"
                size="sm"
                value={form.recurring || 'none'}
                onChange={(recurring) => set({ recurring })}
                options={[{ value: 'none', label: 'Once' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }]}
              />
            </div>

            <div>
              <Eyebrow className="mb-2">Tags</Eyebrow>
              <div className="flex flex-wrap gap-2">
                {state.tags.map((tag) => (
                  <Chip key={tag} active={form.tags?.includes(tag)} onClick={() => toggleTag(tag)}>#{tag}</Chip>
                ))}
                <div className="flex items-center h-9 rounded-full border border-dashed border-line-strong bg-surface/60 focus-within:border-solid focus-within:border-brand focus-within:bg-surface pl-3 pr-1 transition">
                  <input
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }}
                    placeholder="New tag"
                    aria-label="New tag"
                    className="w-20 bg-transparent outline-none focus-visible:outline-none text-[13.5px] text-ink placeholder:text-subtle"
                  />
                  <button
                    type="button"
                    onClick={addTag}
                    aria-label="Add tag"
                    className="press w-7 h-7 rounded-full inline-flex items-center justify-center text-muted hover:text-ink hover:bg-surface-2 transition"
                  >
                    <Plus size={15} strokeWidth={2.2} />
                  </button>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => { onClose(); setTimeout(() => nav.go('import'), 50); }}
              className="press w-full flex items-center gap-3 rounded-[18px] border border-dashed border-line-strong bg-surface-2/40 hover:bg-surface-2/80 hover:border-brand/40 px-3.5 py-3 text-left transition"
            >
              <span
                className="w-9 h-9 rounded-[11px] bg-brand-soft text-brand inline-flex items-center justify-center shrink-0"
                style={{ border: '1px solid color-mix(in srgb, var(--brand) 20%, transparent)' }}
                aria-hidden="true"
              >
                <Upload size={16} strokeWidth={2.1} />
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-[14px] font-semibold text-ink">Import a bank or card statement</span>
                <span className="block text-[12px] text-muted mt-0.5">Add many entries at once, sorted automatically.</span>
              </span>
              <ChevronRight size={16} className="text-subtle shrink-0" aria-hidden="true" />
            </button>
          </>
        )}

        {mode === 'transfer' && (
          <>
            <p className="text-[13.5px] text-muted rounded-[14px] bg-surface-2/70 border border-line px-3.5 py-2.5 leading-relaxed">
              Move money between budgets. Nothing is counted as spending.
            </p>
            <div>
              <Eyebrow className="mb-2">From</Eyebrow>
              <CategoryPicker
                categories={categories}
                value={transfer.fromId}
                onChange={(fromId) => { setTransfer((t) => ({ ...t, fromId, toId: t.toId === fromId ? '' : t.toId })); setError(''); }}
              />
            </div>
            <div className="relative flex items-center justify-center py-0.5" aria-hidden="true">
              <div className="absolute inset-x-0 h-px bg-line" />
              <span className="relative w-8 h-8 rounded-full bg-surface border border-line shadow-card text-muted inline-flex items-center justify-center">
                <ArrowDown size={15} strokeWidth={2.2} />
              </span>
            </div>
            <div>
              <Eyebrow className="mb-2">To</Eyebrow>
              <CategoryPicker
                categories={categories}
                exclude={transfer.fromId}
                value={transfer.toId}
                onChange={(toId) => { setTransfer((t) => ({ ...t, toId })); setError(''); }}
              />
            </div>
            <Field label="Amount">
              <MoneyInput
                symbol={money.symbol}
                value={transfer.amount}
                onChange={(e) => { setTransfer((t) => ({ ...t, amount: e.target.value })); setError(''); }}
                placeholder="0.00"
                inputClassName="h-14 font-serif-display text-[26px] font-bold"
              />
            </Field>
          </>
        )}

        {mode === 'split' && (
          <>
            <div className="rounded-[16px] bg-surface-2 border border-line px-3.5 py-2.5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <Eyebrow>Split summary</Eyebrow>
                <p className="font-mono-num text-[12px] text-muted mt-0.5">
                  {validSplitCount} of {lines.length} parts ready
                </p>
              </div>
              <p className="font-serif-display text-[22px] font-bold text-ink shrink-0">
                {money(roundMoney(splitTotal))}
              </p>
            </div>

            <Field label="What was it?">
              <TextInput value={splitLabel} onChange={(e) => setSplitLabel(e.target.value)} placeholder="e.g. Costco run" maxLength={60} />
            </Field>

            <div className="space-y-3">
              {lines.map((line, i) => {
                const lineCat = categories.find((c) => c.id === line.categoryId);
                return (
                  <div key={i} className="rounded-[18px] bg-surface-2/55 border border-line p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono-num text-[11px] font-semibold uppercase tracking-[0.07em] text-muted">
                          Part {i + 1}
                        </span>
                        {lineCat && (
                          <span className="font-mono-num text-[11px] text-subtle truncate">· {lineCat.name}</span>
                        )}
                      </div>
                      {lines.length > 2 && (
                        <button
                          type="button"
                          onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
                          aria-label={`Remove part ${i + 1}`}
                          className="press w-7 h-7 rounded-full inline-flex items-center justify-center text-muted hover:text-danger hover:bg-danger-soft transition"
                        >
                          <X size={15} strokeWidth={2.2} />
                        </button>
                      )}
                    </div>
                    <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-3.5 px-3.5" role="radiogroup" aria-label={`Budget for part ${i + 1}`}>
                      {categories.map((c) => {
                        const active = line.categoryId === c.id;
                        const tint = tintFor(c);
                        return (
                          <button
                            key={c.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => { setLines((ls) => ls.map((l, j) => (j === i ? { ...l, categoryId: c.id } : l))); setError(''); }}
                            className={cx(
                              'press h-9 px-3 rounded-full border text-[13px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition',
                              active ? 'border-transparent' : 'border-line bg-surface text-muted hover:text-ink hover:border-line-strong'
                            )}
                            style={active ? { background: `color-mix(in srgb, ${tint} 14%, var(--surface))`, color: tint, boxShadow: `inset 0 0 0 1.5px ${tint}` } : undefined}
                          >
                            <CatIcon name={c.icon} size={14} strokeWidth={2.1} /> {c.name}
                          </button>
                        );
                      })}
                    </div>
                    <div className="grid grid-cols-[126px_1fr] gap-2">
                      <MoneyInput
                        symbol={money.symbol}
                        value={line.amount}
                        onChange={(e) => { setLines((ls) => ls.map((l, j) => (j === i ? { ...l, amount: e.target.value } : l))); setError(''); }}
                        placeholder="0.00"
                        aria-label={`Amount for part ${i + 1}`}
                        inputClassName="bg-surface h-11 min-w-0"
                      />
                      <TextInput
                        value={line.description}
                        onChange={(e) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, description: e.target.value } : l)))}
                        placeholder="Note (optional)"
                        aria-label={`Note for part ${i + 1}`}
                        className="bg-surface h-11 min-w-0"
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <Button variant="outline" className="w-full" onClick={() => setLines((ls) => [...ls, blankLine()])}>
              <Plus size={17} /> Add part
            </Button>
          </>
        )}

        {error && (
          <p className="text-[13.5px] font-medium text-danger bg-danger-soft border border-danger/20 rounded-[12px] px-3.5 py-2.5" role="alert">
            {error}
          </p>
        )}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}

