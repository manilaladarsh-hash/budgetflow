import { useEffect, useRef, useState } from 'react';
import { Trash2, Copy, ArrowLeftRight, Calendar, Repeat, Tag } from 'lucide-react';
import { useStoreActions, useStoreState } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { useFeedback } from '../ui/feedback.jsx';
import { parseAmount, roundMoney } from '../lib/money.js';
import { localDayKey, addDays, isoForDay, formatDay, formatTime } from '../lib/dates.js';
import { txType, INCOME_CATEGORY, INCOME_ID } from '../lib/transactions.js';
import { Sheet, Segmented, TextInput, Chip, Button, Field, cx } from '../ui/primitives.jsx';
import { CategoryPicker, useCategoryMap, useMoney, useSortedCategories } from './shared.jsx';

const initForm = (tx) => (tx ? {
  type: txType(tx) === 'income' ? 'income' : 'expense',
  amount: String(tx.amount ?? ''),
  categoryId: tx.categoryId,
  description: tx.description || '',
  day: localDayKey(tx.date),
  recurring: tx.recurring || 'none',
  tags: tx.tags || []
} : null);

export default function TransactionSheet({ tx, onClose }) {
  const state = useStoreState();
  const actions = useStoreActions();
  const nav = useNav();
  const { notify } = useFeedback();
  const money = useMoney();
  const categories = useSortedCategories();
  const catMap = useCategoryMap();
  const [form, setForm] = useState(() => initForm(tx));
  const [error, setError] = useState('');
  const amountRef = useRef(null);

  useEffect(() => {
    if (!tx) return;
    setError('');
    setForm(initForm(tx));
  }, [tx]);

  if (!tx || !form) return null;
  const isTransfer = txType(tx) === 'transfer';
  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setError(''); };
  const nowDate = new Date();
  const today = localDayKey(nowDate);
  const yesterday = localDayKey(addDays(nowDate, -1));

  const remove = () => {
    const removed = actions.deleteTransaction(tx.id);
    onClose();
    notify('Entry deleted', { actionLabel: 'Undo', onAction: () => removed && actions.restoreTransaction(removed) });
  };

  const duplicate = () => {
    onClose();
    setTimeout(() => nav.openAdd({
      type: form.type,
      categoryId: form.categoryId,
      prefill: { amount: form.amount, description: form.description.replace(/^🔁\s*/, ''), tags: form.tags }
    }), 50);
  };

  const save = (e) => {
    e?.preventDefault();
    const amount = parseAmount(form.amount);
    // Income stays out of budgets; a credit you file under a budget is a refund.
    const category = form.type === 'income' && (form.categoryId === INCOME_ID || !form.categoryId)
      ? INCOME_CATEGORY
      : catMap.get(form.categoryId);
    if (!Number.isFinite(amount) || amount <= 0) return setError('Enter an amount above zero.');
    if (!category) return setError('Choose a budget.');
    const prevTx = { ...tx };
    const sameDay = localDayKey(tx.date) === form.day;
    actions.editTransaction({
      ...tx,
      type: form.type,
      amount: roundMoney(amount),
      categoryId: category.id,
      categoryName: category.name,
      description: form.description.trim() || (form.type === 'income' ? 'Income' : 'Expense'),
      date: sameDay ? tx.date : isoForDay(form.day, new Date(tx.date)),
      recurring: form.recurring,
      tags: form.tags
    });
    onClose();
    notify('Entry updated', { actionLabel: 'Undo', onAction: () => actions.editTransaction(prevTx) });
    return undefined;
  };

  if (isTransfer) {
    const from = catMap.get(tx.fromId);
    const to = catMap.get(tx.toId);
    return (
      <Sheet open onClose={onClose} title="Transfer" footer={<Button variant="danger-soft" className="w-full" onClick={remove}><Trash2 size={18} /> Delete transfer</Button>}>
        <div className="space-y-4">
          <div className="glass-stage rounded-[24px] p-5 text-center" style={{ '--stage-tint': 'var(--brand)' }}>
            <span
              className="w-12 h-12 rounded-2xl glass-squircle inline-flex items-center justify-center"
              style={{ backgroundColor: 'var(--info-soft)', borderColor: 'color-mix(in srgb, var(--info) 30%, var(--glass-tile-border))', color: 'var(--info)' }}
            >
              <ArrowLeftRight size={22} />
            </span>
            <p className="num text-[34px] font-extrabold text-ink mt-3 leading-none">{money(tx.amount)}</p>
            <p className="text-xs font-medium text-muted mt-2">{formatDay(tx.date)} · {formatTime(tx.date)}</p>
          </div>
          <div className="rounded-2xl glass-tile p-4 space-y-1.5">
            <p className="text-[15px] font-semibold text-ink">{tx.description}</p>
            {(from || to) ? (
              <p className="text-sm text-muted">Deleting moves the money back from {to?.name || 'the destination'} to {from?.name || 'the source'}.</p>
            ) : (
              <p className="text-sm text-muted">This older transfer was recorded without amounts, so deleting it only removes it from history.</p>
            )}
          </div>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="Edit entry"
      footer={(
        <div className="flex gap-2.5">
          <Button variant="danger-soft" onClick={remove} aria-label="Delete entry"><Trash2 size={18} /></Button>
          <Button variant="secondary" onClick={duplicate} aria-label="Duplicate entry"><Copy size={18} /></Button>
          <Button className="flex-1" onClick={save}>Save changes</Button>
        </div>
      )}
    >
      <form onSubmit={save} className="space-y-5">
        {(tx.source || tx.account) && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted rounded-2xl glass-tile px-3.5 py-2.5">
            <span>{tx.source === 'applepay' ? 'Logged via Apple Pay' : tx.source === 'import' ? 'Imported from statement' : 'Recorded entry'}</span>
            {tx.account && <span className="font-semibold text-ink">· {tx.account}</span>}
            {tx.affectsBalance === false && <span className="text-subtle">· History only</span>}
          </div>
        )}
        <Segmented ariaLabel="Entry type" value={form.type} onChange={(type) => set({ type })} options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} />
        <div
          className="glass-stage rounded-[24px] p-4 text-center focus-within:ring-2 focus-within:ring-brand/25 transition-shadow"
          style={{ '--stage-tint': form.type === 'income' ? 'var(--accent)' : 'var(--danger)' }}
          onClick={(e) => {
            if (e.target.closest('button, input')) return;
            amountRef.current?.focus();
          }}
        >
          <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">
            {form.type === 'income' ? 'Income amount' : 'Expense amount'}
          </p>
          <div className="flex items-center justify-center min-h-[60px] mt-1">
            <div className="inline-flex items-baseline justify-center max-w-full overflow-hidden">
              <span
                className={cx(
                  'font-display text-[26px] sm:text-[30px] font-bold mr-1 select-none shrink-0',
                  form.amount ? (form.type === 'income' ? 'text-accent' : 'text-ink') : 'text-subtle/75'
                )}
                aria-hidden="true"
              >
                {money.symbol}
              </span>
              <span className="inline-grid items-center min-w-0 max-w-full">
                <span aria-hidden="true" className="col-start-1 row-start-1 invisible whitespace-pre num text-[38px] sm:text-[42px] font-extrabold leading-none px-0.5">
                  {form.amount || '0.00'}
                </span>
                <input
                  ref={amountRef}
                  size={1}
                  inputMode="decimal"
                  autoComplete="off"
                  value={form.amount}
                  onChange={(e) => set({ amount: e.target.value })}
                  placeholder="0.00"
                  aria-label="Amount"
                  className="col-start-1 row-start-1 w-full min-w-0 bg-transparent border-0 outline-none focus:outline-none focus-visible:outline-none num text-[38px] sm:text-[42px] font-extrabold leading-none text-ink placeholder:text-subtle/50 text-left px-0.5"
                />
              </span>
            </div>
          </div>
        </div>
        {form.type === 'income' && (
          <div>
            <p className="text-[13px] font-medium text-muted mb-2">Counts as</p>
            <Segmented ariaLabel="Income or refund" size="sm" value={form.categoryId === INCOME_ID || !form.categoryId ? 'income' : 'refund'}
              onChange={(v) => set({ categoryId: v === 'income' ? INCOME_ID : (state.categories[0]?.id || '') })}
              options={[{ value: 'income', label: 'Income (not budgeted)' }, { value: 'refund', label: 'Refund to a budget' }]} />
          </div>
        )}
        {!(form.type === 'income' && (form.categoryId === INCOME_ID || !form.categoryId)) && (
        <div>
          <p className="text-[13px] font-medium text-muted mb-2">Budget</p>
          <CategoryPicker categories={categories} value={form.categoryId} onChange={(categoryId) => set({ categoryId })} />
          {!catMap.has(tx.categoryId) && (
            <p className="text-xs text-warn mt-2">The original budget “{tx.categoryName}” was deleted. Pick one to keep editing.</p>
          )}
        </div>
        )}
        <Field label="Note">
          <TextInput value={form.description} onChange={(e) => set({ description: e.target.value })} maxLength={80} />
        </Field>
        <div className="rounded-2xl glass-tile p-3.5 space-y-4">
          <div>
            <p className="text-[12.5px] font-semibold text-muted mb-2 flex items-center gap-1.5"><Calendar size={14} className="text-subtle" /> Date</p>
            <div className="flex gap-2 items-center">
              <Chip active={form.day === today} onClick={() => set({ day: today })}>Today</Chip>
              <Chip active={form.day === yesterday} onClick={() => set({ day: yesterday })}>Yesterday</Chip>
              <input
                type="date"
                value={form.day}
                max={today}
                onChange={(e) => set({ day: e.target.value || form.day })}
                aria-label="Date"
                className={cx('flex-1 min-w-0 h-9 px-3 rounded-full glass-input text-sm text-ink transition', form.day !== today && form.day !== yesterday && 'border-accent')}
              />
            </div>
          </div>
          <div className="pt-3 border-t border-[var(--glass-divider)]">
            <p className="text-[12.5px] font-semibold text-muted mb-2 flex items-center gap-1.5"><Repeat size={14} className="text-subtle" /> Repeat each cycle</p>
            <Segmented ariaLabel="Repeat" size="sm" value={tx.recurringSourceId ? 'none' : form.recurring} onChange={(recurring) => set({ recurring })}
              options={[{ value: 'none', label: 'Once' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }]} />
            {tx.recurringSourceId && <p className="text-xs text-subtle mt-2">This entry was created automatically from a repeating one.</p>}
          </div>
          {state.tags.length > 0 && (
            <div className="pt-3 border-t border-[var(--glass-divider)]">
              <p className="text-[12.5px] font-semibold text-muted mb-2 flex items-center gap-1.5"><Tag size={14} className="text-subtle" /> Tags</p>
              <div className="flex flex-wrap gap-2">
                {[...new Set([...state.tags, ...form.tags])].map((tag) => (
                  <Chip key={tag} active={form.tags.includes(tag)} onClick={() => set({ tags: form.tags.includes(tag) ? form.tags.filter((t) => t !== tag) : [...form.tags, tag] })}>#{tag}</Chip>
                ))}
              </div>
            </div>
          )}
        </div>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" />
      </form>
    </Sheet>
  );
}
