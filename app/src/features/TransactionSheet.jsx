import { useEffect, useState } from 'react';
import { Trash2, Copy, ArrowLeftRight, ArrowRight, Repeat } from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { useFeedback } from '../ui/feedback.jsx';
import { parseAmount, roundMoney } from '../lib/money.js';
import { localDayKey, isoForDay, formatDay, formatTime } from '../lib/dates.js';
import { txType, INCOME_CATEGORY, INCOME_ID } from '../lib/transactions.js';
import { Sheet, Segmented, TextInput, Chip, Button, Field, Eyebrow, cx } from '../ui/primitives.jsx';
import { CategoryBadge, CategoryPicker, useMoney, useSortedCategories } from './shared.jsx';

export default function TransactionSheet({ tx, onClose }) {
  const { state, actions } = useStore();
  const nav = useNav();
  const { notify } = useFeedback();
  const money = useMoney();
  const categories = useSortedCategories();
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!tx) return;
    setError('');
    setForm({
      type: txType(tx) === 'income' ? 'income' : 'expense',
      amount: String(tx.amount ?? ''),
      categoryId: tx.categoryId,
      description: tx.description || '',
      day: localDayKey(tx.date),
      recurring: tx.recurring || 'none',
      tags: tx.tags || []
    });
  }, [tx]);

  if (!tx || !form) return null;
  const isTransfer = txType(tx) === 'transfer';
  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setError(''); };
  const today = localDayKey(new Date());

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
      : state.categories.find((c) => c.id === form.categoryId);
    if (!Number.isFinite(amount) || amount <= 0) return setError('Enter an amount above zero.');
    if (!category) return setError('Choose a budget.');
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
    notify('Entry updated');
    return undefined;
  };

  if (isTransfer) {
    const from = state.categories.find((c) => c.id === tx.fromId);
    const to = state.categories.find((c) => c.id === tx.toId);
    return (
      <Sheet
        open
        onClose={onClose}
        title="Transfer"
        subtitle={`${formatDay(tx.date)} · ${formatTime(tx.date)}`}
        footer={
          <Button variant="danger-soft" size="lg" className="w-full" onClick={remove}>
            <Trash2 size={18} /> Delete transfer
          </Button>
        }
      >
        <div className="space-y-4">
          <div className="rounded-[20px] bg-surface-2/85 border border-line p-4 space-y-4">
            <div className="flex items-center gap-3.5">
              <span
                className="w-12 h-12 rounded-[14px] bg-info-soft text-info flex items-center justify-center shrink-0"
                style={{ border: '1px solid color-mix(in srgb, var(--info) 22%, transparent)' }}
                aria-hidden="true"
              >
                <ArrowLeftRight size={20} strokeWidth={2.1} />
              </span>
              <div className="min-w-0">
                <Eyebrow>Moved amount</Eyebrow>
                <p className="font-serif-display text-[30px] font-bold leading-tight text-ink mt-0.5 truncate">
                  {money(tx.amount)}
                </p>
                <p className="font-mono-num text-[11.5px] text-muted mt-1">
                  {formatDay(tx.date)} · {formatTime(tx.date)}
                </p>
              </div>
            </div>

            {(from || to) && (
              <div className="rounded-[14px] bg-surface border border-line p-2.5 flex items-center gap-2">
                <div className="flex items-center gap-2 flex-1 min-w-0">
                  {from && <CategoryBadge category={from} size={30} iconSize={14} className="rounded-[9px]!" />}
                  <div className="min-w-0">
                    <span className="block font-mono-num text-[10px] uppercase tracking-[0.06em] text-subtle">From</span>
                    <span className="block text-[13.5px] font-semibold text-ink truncate">{from?.name || 'Source'}</span>
                  </div>
                </div>
                <span className="w-7 h-7 rounded-full bg-surface-2 border border-line text-muted inline-flex items-center justify-center shrink-0" aria-hidden="true">
                  <ArrowRight size={14} strokeWidth={2.2} />
                </span>
                <div className="flex items-center gap-2 flex-1 min-w-0 justify-end text-right">
                  <div className="min-w-0">
                    <span className="block font-mono-num text-[10px] uppercase tracking-[0.06em] text-subtle">To</span>
                    <span className="block text-[13.5px] font-semibold text-ink truncate">{to?.name || 'Destination'}</span>
                  </div>
                  {to && <CategoryBadge category={to} size={30} iconSize={14} className="rounded-[9px]!" />}
                </div>
              </div>
            )}
          </div>

          {tx.description && (
            <div className="px-1">
              <Eyebrow className="mb-1">Details</Eyebrow>
              <p className="text-[15px] font-medium text-ink">{tx.description}</p>
            </div>
          )}

          <p className="text-[13.5px] text-muted rounded-[16px] bg-surface-2/60 border border-line px-4 py-3 leading-relaxed">
            {(from || to)
              ? `Deleting moves the money back from ${to?.name || 'the destination'} to ${from?.name || 'the source'}.`
              : 'This older transfer was recorded without amounts, so deleting it only removes it from history.'}
          </p>
        </div>
      </Sheet>
    );
  }

  const isUnbudgetedIncome = form.type === 'income' && (form.categoryId === INCOME_ID || !form.categoryId);

  return (
    <Sheet
      open
      onClose={onClose}
      title="Edit entry"
      subtitle={`${formatDay(tx.date)} · ${formatTime(tx.date)}`}
      footer={(
        <div className="flex items-center gap-2.5">
          <Button variant="danger-soft" size="lg" className="px-3.5" onClick={remove} aria-label="Delete entry">
            <Trash2 size={18} />
          </Button>
          <Button variant="secondary" size="lg" className="px-3.5" onClick={duplicate} aria-label="Duplicate entry">
            <Copy size={18} />
          </Button>
          <Button size="lg" className="flex-1" onClick={save}>Save changes</Button>
        </div>
      )}
    >
      <form onSubmit={save} className="space-y-5">
        <Segmented
          ariaLabel="Entry type"
          value={form.type}
          onChange={(type) => set({ type })}
          options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]}
        />

        <Field label="Amount">
          <div
            className="flex items-baseline gap-2 h-[64px] px-4 rounded-[18px] bg-surface-2 border border-line focus-within:border-brand transition"
            style={{
              background: `color-mix(in srgb, ${form.type === 'income' ? 'var(--accent)' : 'var(--brand)'} 4.5%, var(--surface-2))`
            }}
          >
            <span
              aria-hidden="true"
              className={cx(
                'font-serif-display text-[24px] font-semibold leading-none select-none shrink-0',
                form.type === 'income' ? 'text-accent-strong' : 'text-muted'
              )}
            >
              {money.symbol}
            </span>
            <input
              inputMode="decimal"
              autoComplete="off"
              value={form.amount}
              onChange={(e) => set({ amount: e.target.value })}
              placeholder="0.00"
              className={cx(
                'w-full min-w-0 h-full bg-transparent border-0 outline-none focus-visible:outline-none font-serif-display text-[32px] font-bold tracking-tight placeholder:text-subtle/50',
                form.type === 'income' ? 'text-accent-strong' : 'text-ink'
              )}
            />
          </div>
        </Field>

        {form.type === 'income' && (
          <div>
            <Eyebrow className="mb-2">Counts as</Eyebrow>
            <Segmented
              ariaLabel="Income or refund"
              size="sm"
              value={isUnbudgetedIncome ? 'income' : 'refund'}
              onChange={(v) => set({ categoryId: v === 'income' ? INCOME_ID : (state.categories[0]?.id || '') })}
              options={[{ value: 'income', label: 'Income (not budgeted)' }, { value: 'refund', label: 'Refund to a budget' }]}
            />
          </div>
        )}

        {!isUnbudgetedIncome && (
          <div>
            <Eyebrow className="mb-2">Budget</Eyebrow>
            <CategoryPicker categories={categories} value={form.categoryId} onChange={(categoryId) => set({ categoryId })} />
            {!state.categories.some((c) => c.id === tx.categoryId) && (
              <p className="text-xs font-medium text-warn bg-warn-soft border border-warn/20 rounded-[12px] px-3 py-2 mt-2.5">
                The original budget “{tx.categoryName}” was deleted. Pick one to keep editing.
              </p>
            )}
          </div>
        )}

        <Field label="Note">
          <TextInput value={form.description} onChange={(e) => set({ description: e.target.value })} maxLength={80} />
        </Field>

        <Field label="Date">
          <TextInput type="date" value={form.day} max={today} onChange={(e) => set({ day: e.target.value || form.day })} className="font-mono-num" />
        </Field>

        <div>
          <Eyebrow className="mb-2 flex items-center gap-1.5">
            <Repeat size={12} aria-hidden="true" /> Repeat each cycle
          </Eyebrow>
          <Segmented
            ariaLabel="Repeat"
            size="sm"
            value={tx.recurringSourceId ? 'none' : form.recurring}
            onChange={(recurring) => set({ recurring })}
            options={[{ value: 'none', label: 'Once' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }]}
          />
          {tx.recurringSourceId && (
            <p className="text-xs text-subtle mt-2">This entry was created automatically from a repeating one.</p>
          )}
        </div>

        {state.tags.length > 0 && (
          <div>
            <Eyebrow className="mb-2">Tags</Eyebrow>
            <div className="flex flex-wrap gap-2">
              {[...new Set([...state.tags, ...form.tags])].map((tag) => (
                <Chip
                  key={tag}
                  active={form.tags.includes(tag)}
                  onClick={() => set({ tags: form.tags.includes(tag) ? form.tags.filter((t) => t !== tag) : [...form.tags, tag] })}
                >
                  #{tag}
                </Chip>
              ))}
            </div>
          </div>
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

