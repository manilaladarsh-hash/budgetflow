import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles, Mic, Camera, Plus, X, Repeat, ArrowUpDown, Upload, Wand2, History, ChevronDown, ChevronRight, SlidersHorizontal } from 'lucide-react';
import { useNav } from '../state/nav.js';
import { suggestCategory, historyIndex } from '../lib/merchants.js';
import { useStoreActions, useStoreDay, useStoreState } from '../state/store.jsx';
import { useFeedback } from '../ui/feedback.jsx';
import { parseAmount, roundMoney } from '../lib/money.js';
import { localDayKey, addDays, isoForDay, dateFromDayKey } from '../lib/dates.js';
import { buildTransaction, buildTransfer, INCOME_CATEGORY } from '../lib/transactions.js';
import { spentOnDay } from '../lib/analytics.js';
import { callGemini, extractJson, prompts, fileToBase64 } from '../lib/gemini.js';
import { Sheet, Segmented, MoneyInput, TextInput, Chip, Button, Field, cx } from '../ui/primitives.jsx';
import { CatIcon, tintFor } from '../ui/icons.jsx';
import { CategoryPicker, useCategoryMap, useMoney, useSortedCategories } from './shared.jsx';

const loadCategoryEditor = () => import('./CategoryEditor.jsx');
const CategoryEditor = lazy(loadCategoryEditor);

const PRESETS = [5, 10, 20, 50];
const blankLine = () => ({ categoryId: '', amount: '', description: '' });

const initAddForm = (open) => {
  const p = open?.prefill || {};
  return {
    amount: p.amount !== undefined ? String(p.amount) : '',
    description: p.description || '',
    categoryId: open?.categoryId || p.categoryId || '',
    day: p.day || localDayKey(new Date()),
    recurring: p.recurring || 'none',
    tags: p.tags || [],
    extra: p.extra || null
  };
};

export default function AddSheet({ state: open, onClose }) {
  const state = useStoreState();
  const actions = useStoreActions();
  const today = useStoreDay();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const categories = useSortedCategories();
  const catMap = useCategoryMap();
  const [mode, setMode] = useState(() => open?.type || 'expense');
  const [form, setForm] = useState(() => initAddForm(open));
  const [lines, setLines] = useState(() => [blankLine(), blankLine()]);
  const [splitLabel, setSplitLabel] = useState('');
  const [splitEvenInput, setSplitEvenInput] = useState('');
  const [transfer, setTransfer] = useState(() => ({ fromId: open?.categoryId || '', toId: '', amount: '' }));
  const [newTag, setNewTag] = useState('');
  const [error, setError] = useState('');
  const [aiText, setAiText] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [moreOpen, setMoreOpen] = useState(() => {
    const p = open?.prefill || {};
    return (p.tags || []).length > 0 || (p.recurring && p.recurring !== 'none');
  });
  const [creatingBudget, setCreatingBudget] = useState(false);
  const fileRef = useRef(null);
  const nav = useNav();
  const [catTouched, setCatTouched] = useState(() => !!(open?.categoryId || open?.prefill?.categoryId));
  const [suggested, setSuggested] = useState(false);
  const didInitRef = useRef(true);
  const history = useMemo(() => (open ? historyIndex(state.transactions) : null), [open, state.transactions]);
  // Recent distinct expenses, for one-tap repeat.
  const recents = useMemo(() => {
    if (!open) return [];
    const seen = new Set();
    const list = [];
    for (let i = 0; i < state.transactions.length && list.length < 6; i += 1) {
      const t = state.transactions[i];
      if ((t.type && t.type !== 'expense') || t.isSplit || !t.description || !catMap.has(t.categoryId)) continue;
      const key = `${t.description.toLowerCase()}|${t.categoryId}|${t.amount}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(t);
    }
    return list;
  }, [open, state.transactions, catMap]);

  useEffect(() => {
    if (didInitRef.current) { didInitRef.current = false; return; }
    if (!open) return;
    const p = open.prefill || {};
    const tags = p.tags || [];
    const recurring = p.recurring || 'none';
    setMode(open.type || 'expense');
    setForm(initAddForm(open));
    setLines([blankLine(), blankLine()]);
    setSplitLabel('');
    setSplitEvenInput('');
    setTransfer({ fromId: open.categoryId || '', toId: '', amount: '' });
    setError('');
    setAiText('');
    setNewTag('');
    setMoreOpen(tags.length > 0 || recurring !== 'none');
    setCreatingBudget(false);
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
    if ((t.tags || []).length > 0) setMoreOpen(true);
    set({ amount: String(t.amount), description: t.description, categoryId: t.categoryId, tags: t.tags || [] });
  };
  const todayDate = useMemo(() => dateFromDayKey(today), [today]);
  const yesterday = useMemo(() => localDayKey(addDays(todayDate, -1)), [todayDate]);
  const hasAI = !!state.prefs.geminiKey;

  const amountNum = parseAmount(form.amount);
  const selectedCategory = mode === 'expense' ? catMap.get(form.categoryId) : null;
  const afterExpense = selectedCategory && Number.isFinite(amountNum) && amountNum > 0
    ? roundMoney((Number(selectedCategory.balance) || 0) - amountNum)
    : null;
  const splitTotal = useMemo(() => lines.reduce((s, l) => s + (parseAmount(l.amount) || 0), 0), [lines]);
  const fromCat = catMap.get(transfer.fromId);
  const toCat = catMap.get(transfer.toId);
  const transferAmt = parseAmount(transfer.amount);

  const splitEvenly = () => {
    const total = parseAmount(splitEvenInput);
    if (!Number.isFinite(total) || total <= 0 || !lines.length) return;
    const base = Math.floor((total / lines.length) * 100) / 100;
    const remainder = roundMoney(total - base * lines.length);
    setLines((ls) => ls.map((l, i) => ({
      ...l,
      amount: String(roundMoney(i === 0 ? base + remainder : base))
    })));
    setError('');
  };

  const swapTransfer = () => {
    setTransfer((t) => ({ ...t, fromId: t.toId, toId: t.fromId }));
    setError('');
  };

  const saveEntry = async () => {
    const category = mode === 'income' ? INCOME_CATEGORY : catMap.get(form.categoryId);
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
        const total = spentOnDay(state.transactions, todayDate) + amountNum;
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
    const from = catMap.get(transfer.fromId);
    const to = catMap.get(transfer.toId);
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
      const category = catMap.get(l.categoryId);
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
  const moreSummary = [
    form.recurring && form.recurring !== 'none' ? `Repeats ${form.recurring}` : null,
    form.tags?.length ? form.tags.map((t) => `#${t}`).join(' ') : null
  ].filter(Boolean).join(' · ') || 'Repeat, tags & bank import';

  return (
    <>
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
                <div className="rounded-2xl bg-surface-2 border border-line p-2 flex items-center gap-1.5">
                  <Sparkles size={18} className="text-accent ml-2 shrink-0" aria-hidden="true" />
                  <input
                    value={aiText}
                    onChange={(e) => setAiText(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); runMagic(); } }}
                    placeholder={listening ? 'Listening…' : 'Describe it: "12.50 lunch with Sam"'}
                    aria-label="Describe the entry for AI"
                    className="flex-1 min-w-0 h-10 bg-transparent outline-none text-ink placeholder:text-subtle px-1"
                  />
                  {aiText.trim() ? (
                    <Button size="sm" onClick={() => runMagic()} loading={aiBusy}>Fill</Button>
                  ) : (
                    <>
                      {SpeechRecognition && (
                        <button type="button" onClick={listen} aria-label="Speak the entry" className={cx('w-10 h-10 rounded-xl inline-flex items-center justify-center', listening ? 'bg-danger-soft text-danger' : 'text-muted hover:text-ink')}>
                          <Mic size={18} />
                        </button>
                      )}
                      <button type="button" onClick={() => fileRef.current?.click()} aria-label="Scan a receipt" className="w-10 h-10 rounded-xl inline-flex items-center justify-center text-muted hover:text-ink" disabled={aiBusy}>
                        {aiBusy ? <span className="w-4 h-4 rounded-full border-2 border-current border-t-transparent anim-spin" /> : <Camera size={18} />}
                      </button>
                      <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={scanReceipt} />
                    </>
                  )}
                </div>
              )}

              <div className="rounded-[24px] p-3 -mx-1 border border-line" style={{ background: `color-mix(in srgb, ${mode === 'income' ? 'var(--accent)' : 'var(--brand)'} 7%, var(--surface-2))` }}>
                <div className="relative">
                  <MoneyInput
                    symbol={money.symbol}
                    value={form.amount ?? ''}
                    onChange={(e) => set({ amount: e.target.value })}
                    placeholder="0.00"
                    aria-label="Amount"
                    data-autofocus
                    inputClassName="h-[72px] num text-[40px] font-extrabold bg-transparent border-transparent focus:bg-transparent focus:border-transparent pr-10"
                    className="[&>span]:text-3xl [&>span]:font-bold [&>span]:font-display"
                  />
                  {form.amount && (
                    <button
                      type="button"
                      aria-label="Clear amount"
                      onClick={() => set({ amount: '' })}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full inline-flex items-center justify-center text-subtle hover:text-ink hover:bg-surface/70 transition"
                    >
                      <X size={16} />
                    </button>
                  )}
                </div>
                <div className="flex gap-2 mt-1">
                  {PRESETS.map((p) => (
                    <Chip key={p} active={amountNum === p} onClick={() => set({ amount: String(p) })} className="flex-1 justify-center bg-surface">{money(p)}</Chip>
                  ))}
                </div>
              </div>

              {mode === 'expense' && recents.length > 0 && (
                <div>
                  <p className="text-[13px] font-medium text-muted mb-2 flex items-center gap-1.5"><History size={14} /> Repeat a recent one</p>
                  <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-5 px-5">
                    {recents.map((t) => {
                      const c = catMap.get(t.categoryId);
                      const tint = tintFor(c);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => repeat(t)}
                          aria-label={`Repeat ${t.description}, ${money(t.amount)} in ${c?.name}`}
                          className="press shrink-0 h-11 pl-1.5 pr-3.5 rounded-full border border-line bg-surface inline-flex items-center gap-2 text-sm font-medium"
                        >
                          <span className="w-8 h-8 rounded-full inline-flex items-center justify-center" style={{ background: `color-mix(in srgb, ${tint} 15%, transparent)`, color: tint }}><CatIcon name={c?.icon} size={15} /></span>
                          <span className="max-w-32 truncate">{t.description}</span>
                          <span className="num font-bold text-muted">{money(t.amount)}</span>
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
                <p className="text-sm text-muted rounded-2xl bg-surface-2 border border-line px-4 py-3">Income is recorded for your insights and savings rate. It isn't added to a budget, so it won't change what you have left to spend. To top up a budget, edit the budget or use <b className="text-ink">Move</b>.</p>
              ) : (
                <div>
                  <div className="flex items-center justify-between mb-2 gap-2">
                    <span className="text-[13px] font-medium text-muted">Budget</span>
                    <div className="flex items-center gap-2">
                      {suggested && <span className="inline-flex items-center gap-1 text-brand text-xs font-semibold"><Wand2 size={13} /> Picked from your note</span>}
                      <button
                        type="button"
                        onClick={() => setCreatingBudget(true)}
                        onPointerEnter={loadCategoryEditor}
                        onTouchStart={loadCategoryEditor}
                        className="text-xs font-semibold text-brand hover:underline inline-flex items-center gap-0.5"
                      >
                        <Plus size={13} /> New
                      </button>
                    </div>
                  </div>
                  <CategoryPicker categories={categories} value={form.categoryId} onChange={pickCategory} />
                  {afterExpense !== null && selectedCategory && (
                    <div className={cx(
                      'mt-2.5 flex items-center justify-between rounded-2xl px-3.5 py-2 text-xs font-medium border anim-fade',
                      afterExpense < 0
                        ? 'bg-danger-soft text-danger border-transparent'
                        : selectedCategory.limit > 0 && afterExpense / selectedCategory.limit < 0.2
                          ? 'bg-warn-soft text-warn border-transparent'
                          : 'bg-surface-2 text-muted border-line'
                    )}>
                      <span>{selectedCategory.name} after this</span>
                      <span className="tabular font-semibold">
                        {afterExpense < 0 ? `${money(Math.abs(afterExpense))} over budget` : `${money(afterExpense)} left`}
                      </span>
                    </div>
                  )}
                </div>
              )}

              <div>
                <p className="text-[13px] font-medium text-muted mb-2">Date</p>
                <div className="flex gap-2 items-center">
                  <Chip active={form.day === today} onClick={() => set({ day: today })}>Today</Chip>
                  <Chip active={form.day === yesterday} onClick={() => set({ day: yesterday })}>Yesterday</Chip>
                  <input
                    type="date"
                    value={form.day || today}
                    max={today}
                    onChange={(e) => set({ day: e.target.value || today })}
                    aria-label="Pick a date"
                    className={cx('flex-1 min-w-0 h-9 px-3 rounded-full border text-sm bg-surface text-ink', form.day !== today && form.day !== yesterday ? 'border-accent' : 'border-line')}
                  />
                </div>
              </div>

              <div className="rounded-2xl border border-line bg-surface-2/60 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setMoreOpen((v) => !v)}
                  aria-expanded={moreOpen}
                  className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-surface-2 transition"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <SlidersHorizontal size={15} className="text-subtle shrink-0" />
                    <span className="text-[13px] font-semibold text-ink shrink-0">More options</span>
                    <span className="text-xs text-muted truncate">· {moreSummary}</span>
                  </span>
                  {moreOpen ? <ChevronDown size={16} className="text-subtle shrink-0" /> : <ChevronRight size={16} className="text-subtle shrink-0" />}
                </button>
                {moreOpen && (
                  <div className="px-3.5 pb-3.5 pt-2 space-y-4 border-t border-line bg-surface">
                    <div>
                      <p className="text-[13px] font-medium text-muted mb-2 flex items-center gap-1.5"><Repeat size={14} /> Repeat each cycle</p>
                      <Segmented
                        ariaLabel="Repeat"
                        size="sm"
                        value={form.recurring || 'none'}
                        onChange={(recurring) => set({ recurring })}
                        options={[{ value: 'none', label: 'Once' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }]}
                      />
                    </div>

                    <div>
                      <p className="text-[13px] font-medium text-muted mb-2">Tags</p>
                      <div className="flex flex-wrap gap-2">
                        {state.tags.map((tag) => (
                          <Chip key={tag} active={form.tags?.includes(tag)} onClick={() => toggleTag(tag)}>#{tag}</Chip>
                        ))}
                        <div className="flex items-center h-9 rounded-full border border-dashed border-line-strong pl-3 pr-1">
                          <input
                            value={newTag}
                            onChange={(e) => setNewTag(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }}
                            placeholder="New tag"
                            aria-label="New tag"
                            className="w-20 bg-transparent outline-none text-sm placeholder:text-subtle"
                          />
                          <button type="button" onClick={addTag} aria-label="Add tag" className="w-7 h-7 rounded-full inline-flex items-center justify-center text-muted hover:text-ink"><Plus size={16} /></button>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => { onClose(); setTimeout(() => nav.go('import'), 50); }}
                      onPointerEnter={() => nav.prefetch?.('import')}
                      className="press w-full flex items-center gap-3 rounded-[18px] border border-dashed border-line-strong px-3.5 py-2.5 text-left hover:bg-surface-2 transition"
                    >
                      <span className="w-9 h-9 rounded-[12px] bg-brand-soft text-brand inline-flex items-center justify-center shrink-0"><Upload size={17} /></span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm font-semibold">Import a bank or card statement</span>
                        <span className="block text-xs text-muted">Add many entries at once, sorted automatically.</span>
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </>
          )}

          {mode === 'transfer' && (
            <>
              <p className="text-sm text-muted -mt-1">Move money between budgets. Nothing is counted as spending.</p>
              <div>
                <p className="text-[13px] font-medium text-muted mb-2">From</p>
                <CategoryPicker categories={categories} value={transfer.fromId} onChange={(fromId) => { setTransfer((t) => ({ ...t, fromId, toId: t.toId === fromId ? '' : t.toId })); setError(''); }} />
              </div>
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={swapTransfer}
                  disabled={!transfer.fromId && !transfer.toId}
                  aria-label="Swap from and to budgets"
                  className="press h-9 px-3 rounded-full bg-surface-2 border border-line text-xs font-semibold text-muted hover:text-ink inline-flex items-center gap-1.5 disabled:opacity-40 transition"
                >
                  <ArrowUpDown size={14} /> Swap
                </button>
              </div>
              <div>
                <p className="text-[13px] font-medium text-muted mb-2">To</p>
                <CategoryPicker categories={categories} exclude={transfer.fromId} value={transfer.toId} onChange={(toId) => { setTransfer((t) => ({ ...t, toId })); setError(''); }} />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[13px] font-medium text-muted" htmlFor="transfer-amount">Amount</label>
                  {fromCat && fromCat.balance > 0 && (
                    <button
                      type="button"
                      onClick={() => { setTransfer((t) => ({ ...t, amount: String(roundMoney(fromCat.balance)) })); setError(''); }}
                      className="text-xs font-semibold text-brand hover:underline tabular"
                    >
                      Move all ({money(fromCat.balance)})
                    </button>
                  )}
                </div>
                <MoneyInput id="transfer-amount" symbol={money.symbol} value={transfer.amount} onChange={(e) => { setTransfer((t) => ({ ...t, amount: e.target.value })); setError(''); }} placeholder="0.00" />
              </div>
              {fromCat && toCat && Number.isFinite(transferAmt) && transferAmt > 0 && (
                <div className="rounded-2xl bg-surface-2 border border-line px-3.5 py-2.5 text-xs text-muted flex flex-wrap items-center justify-between gap-2 tabular anim-fade">
                  <span>{fromCat.name}: <b className="text-ink">{money(roundMoney(fromCat.balance - transferAmt))}</b></span>
                  <span>{toCat.name}: <b className="text-accent-strong">{money(roundMoney(toCat.balance + transferAmt))}</b></span>
                </div>
              )}
            </>
          )}

          {mode === 'split' && (
            <>
              <Field label="What was it?">
                <TextInput value={splitLabel} onChange={(e) => setSplitLabel(e.target.value)} placeholder="e.g. Costco run" maxLength={60} />
              </Field>
              <div className="flex items-center gap-2 rounded-2xl bg-surface-2 border border-line p-2">
                <MoneyInput
                  symbol={money.symbol}
                  value={splitEvenInput}
                  onChange={(e) => setSplitEvenInput(e.target.value)}
                  placeholder="Total to split"
                  aria-label="Total amount to split evenly"
                  className="flex-1"
                  inputClassName="h-9 bg-surface text-sm"
                />
                <Button size="sm" variant="secondary" onClick={splitEvenly} disabled={!(parseAmount(splitEvenInput) > 0)}>
                  Split evenly
                </Button>
              </div>
              <div className="space-y-3">
                {lines.map((line, i) => (
                  <div key={i} className="rounded-2xl border border-line p-3 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] font-medium text-muted">Part {i + 1}</span>
                      {lines.length > 2 && (
                        <button type="button" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label={`Remove part ${i + 1}`} className="w-8 h-8 rounded-full inline-flex items-center justify-center text-muted hover:text-danger"><X size={16} /></button>
                      )}
                    </div>
                    <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-3 px-3" role="radiogroup" aria-label={`Budget for part ${i + 1}`}>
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
                            className={cx('h-9 px-3 rounded-full border text-sm font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0', active ? 'border-transparent' : 'border-line text-muted')}
                            style={active ? { background: `color-mix(in srgb, ${tint} 16%, transparent)`, color: tint, boxShadow: `inset 0 0 0 1.5px ${tint}` } : undefined}
                          >
                            <CatIcon name={c.icon} size={15} /> {c.name}
                          </button>
                        );
                      })}
                    </div>
                    <div className="grid grid-cols-[120px_1fr] gap-2">
                      <MoneyInput symbol={money.symbol} value={line.amount} onChange={(e) => { setLines((ls) => ls.map((l, j) => (j === i ? { ...l, amount: e.target.value } : l))); setError(''); }} placeholder="0.00" aria-label={`Amount for part ${i + 1}`} />
                      <TextInput value={line.description} onChange={(e) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, description: e.target.value } : l)))} placeholder="Note (optional)" aria-label={`Note for part ${i + 1}`} />
                    </div>
                  </div>
                ))}
              </div>
              <Button variant="secondary" className="w-full" onClick={() => setLines((ls) => [...ls, blankLine()])}><Plus size={18} /> Add part</Button>
            </>
          )}

          {error && <p className="text-sm text-danger" role="alert">{error}</p>}
          <button type="submit" hidden aria-hidden="true" />
        </form>
      </Sheet>
      {creatingBudget && (
        <Suspense fallback={null}>
          <CategoryEditor
            open={creatingBudget}
            category={null}
            onClose={() => setCreatingBudget(false)}
            onCreated={(id) => {
              setCreatingBudget(false);
              pickCategory(id);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
