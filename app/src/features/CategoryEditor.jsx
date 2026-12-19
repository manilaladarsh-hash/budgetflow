import { useEffect, useState } from 'react';
import { Trash2, Check } from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { useFeedback } from '../ui/feedback.jsx';
import { parseAmount } from '../lib/money.js';
import { Sheet, Field, TextInput, MoneyInput, Segmented, Button, Eyebrow, cx } from '../ui/primitives.jsx';
import { CatIcon, CATEGORY_ICON_CHOICES, PALETTE, PALETTE_CHOICES, PALETTE_LABELS, tintFor } from '../ui/icons.jsx';
import { CategoryBadge, useMoney } from './shared.jsx';

const empty = { name: '', limit: '', balance: '', frequency: 'weekly', icon: 'shopping-bag', color: 'emerald' };

export default function CategoryEditor({ open, category, onClose, onDeleted, onCreated }) {
  const { actions } = useStore();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const [form, setForm] = useState(empty);
  const [error, setError] = useState('');
  const isNew = !category;

  useEffect(() => {
    if (!open) return;
    setError('');
    setForm(category ? {
      name: category.name,
      limit: String(category.limit),
      balance: String(category.balance),
      frequency: category.frequency,
      icon: category.icon,
      color: category.color
    } : empty);
  }, [open, category]);

  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setError(''); };
  const previewCategory = { ...category, color: form.color, icon: form.icon, id: category?.id || form.name || 'preview' };
  const tint = tintFor(previewCategory);
  const previewLimit = parseAmount(form.limit);
  const previewBalance = isNew ? previewLimit : parseAmount(form.balance);
  const previewAmount = Number.isFinite(previewBalance) ? previewBalance : (Number.isFinite(previewLimit) ? previewLimit : 0);

  const save = (e) => {
    e?.preventDefault();
    const name = form.name.trim();
    const limit = parseAmount(form.limit);
    const balance = isNew ? limit : parseAmount(form.balance);
    if (!name) return setError('Give the budget a name.');
    if (!Number.isFinite(limit) || limit < 0) return setError('Enter a budget amount.');
    if (!Number.isFinite(balance)) return setError('Enter the amount left.');
    if (isNew) {
      const id = actions.addCategory({ name, limit, balance, frequency: form.frequency, icon: form.icon, color: form.color });
      notify(`${name} budget added`);
      if (onCreated) { onCreated(id); return; }
    } else {
      actions.updateCategory(category.id, { name, limit, balance, frequency: form.frequency, icon: form.icon, color: form.color });
      notify(`${name} updated`);
    }
    onClose();
  };

  const remove = async () => {
    const ok = await ask({
      title: `Delete ${category.name}?`,
      message: 'The budget is removed. Its past transactions stay in your history.',
      confirmLabel: 'Delete',
      destructive: true
    });
    if (!ok) return;
    actions.deleteCategory(category.id);
    notify(`${category.name} deleted`);
    onDeleted?.();
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={isNew ? 'New budget' : 'Edit budget'}
      footer={(
        <div className="flex items-center gap-2.5">
          {!isNew && (
            <Button variant="danger-soft" size="lg" className="px-3.5" onClick={remove} aria-label="Delete budget">
              <Trash2 size={18} />
            </Button>
          )}
          <Button size="lg" className="flex-1" onClick={save}>{isNew ? 'Create budget' : 'Save changes'}</Button>
        </div>
      )}
    >
      <form onSubmit={save} className="space-y-5">
        {/* Live Budget Preview */}
        <div
          className="rounded-[20px] bg-surface-2/75 border border-line px-4 py-3.5 flex items-center gap-3.5"
          aria-hidden="true"
        >
          <CategoryBadge category={previewCategory} size={44} iconSize={20} />
          <div className="flex-1 min-w-0">
            <p className={cx('font-display text-[15.5px] font-bold tracking-[-0.015em] truncate', form.name.trim() ? 'text-ink' : 'text-subtle')}>
              {form.name.trim() || 'Budget name'}
            </p>
            <div className="flex items-center gap-2 mt-1">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ background: tint }}
              />
              <span className="font-mono-num text-[11px] uppercase tracking-[0.06em] text-muted truncate">
                {form.frequency === 'monthly' ? 'Resets monthly' : 'Resets weekly'}
              </span>
            </div>
          </div>
          <div className="text-right shrink-0">
            <p className={cx('num text-[16px] font-bold', previewAmount < 0 ? 'text-danger' : 'text-ink')}>
              {money(previewAmount)}
            </p>
            <p className="font-mono-num text-[10.5px] uppercase tracking-[0.05em] text-subtle mt-0.5">
              {isNew ? 'budget' : previewAmount < 0 ? 'over' : 'left'}
            </p>
          </div>
        </div>

        <Field label="Name">
          <TextInput
            value={form.name}
            onChange={(e) => set({ name: e.target.value })}
            placeholder="e.g. Groceries"
            maxLength={40}
            data-autofocus={isNew ? true : undefined}
          />
        </Field>

        <div>
          <Eyebrow className="mb-2">Renewal cadence</Eyebrow>
          <Segmented
            ariaLabel="Resets"
            value={form.frequency}
            onChange={(frequency) => set({ frequency })}
            options={[{ value: 'weekly', label: 'Resets weekly' }, { value: 'monthly', label: 'Resets monthly' }]}
          />
        </div>

        <div className={cx('grid gap-3', isNew ? 'grid-cols-1' : 'grid-cols-2')}>
          <Field label={form.frequency === 'monthly' ? 'Monthly budget' : 'Weekly budget'} className="min-w-0">
            <MoneyInput symbol={money.symbol} value={form.limit} onChange={(e) => set({ limit: e.target.value })} placeholder="0" inputClassName="min-w-0" />
          </Field>
          {!isNew && (
            <Field label="Left right now" className="min-w-0">
              <MoneyInput symbol={money.symbol} value={form.balance} onChange={(e) => set({ balance: e.target.value })} placeholder="0" inputClassName="min-w-0" />
            </Field>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <Eyebrow>Colour</Eyebrow>
            <span className="font-mono-num text-[11px] text-muted">{PALETTE_LABELS[form.color] || form.color}</span>
          </div>
          <div className="flex flex-wrap gap-2.5" role="radiogroup" aria-label="Colour">
            {PALETTE_CHOICES.map((k) => {
              const active = form.color === k;
              return (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={k}
                  title={PALETTE_LABELS[k] || k}
                  onClick={() => set({ color: k })}
                  className="press w-9 h-9 rounded-full transition inline-flex items-center justify-center text-white"
                  style={{
                    background: PALETTE[k],
                    boxShadow: active
                      ? `0 0 0 2.5px var(--surface), 0 0 0 4.5px ${PALETTE[k]}`
                      : 'inset 0 0 0 1px rgba(0, 0, 0, 0.1)'
                  }}
                >
                  {active && <Check size={15} strokeWidth={2.75} aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <Eyebrow className="mb-2.5">Icon</Eyebrow>
          <div className="grid grid-cols-6 gap-2" role="radiogroup" aria-label="Icon">
            {CATEGORY_ICON_CHOICES.map((name) => {
              const active = form.icon === name;
              return (
                <button
                  key={name}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={name}
                  onClick={() => set({ icon: name })}
                  className={cx(
                    'press h-11 rounded-[13px] flex items-center justify-center border transition',
                    active ? 'border-transparent' : 'border-line bg-surface text-muted hover:text-ink hover:bg-surface-2 hover:border-line-strong'
                  )}
                  style={active ? {
                    background: `color-mix(in srgb, ${tint} 14%, var(--surface))`,
                    color: tint,
                    boxShadow: `inset 0 0 0 1.5px ${tint}`
                  } : undefined}
                >
                  <CatIcon name={name} size={19} strokeWidth={2.05} />
                </button>
              );
            })}
          </div>
        </div>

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

