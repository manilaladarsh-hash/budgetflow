import { useMemo } from 'react';
import { Minus, Repeat, ArrowLeftRight, RefreshCw, Scissors, HandCoins } from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { formatMoney } from '../lib/money.js';
import { sortCategories } from '../lib/storage.js';
import { formatTime } from '../lib/dates.js';
import { txType } from '../lib/transactions.js';
import { CatIcon, tintFor } from '../ui/icons.jsx';
import { ProgressBar, cx } from '../ui/primitives.jsx';

export const useMoney = () => {
  const { state } = useStore();
  const symbol = state.prefs.currency || '$';
  return useMemo(() => {
    const fmt = (v, opts) => formatMoney(v, symbol, opts);
    fmt.symbol = symbol;
    return fmt;
  }, [symbol]);
};

export const useSortedCategories = () => {
  const { state } = useStore();
  return useMemo(() => sortCategories(state.categories), [state.categories]);
};

export function CategoryBadge({ category, size = 40, iconSize = 19, className }) {
  const tint = tintFor(category);
  return (
    <span
      className={cx('rounded-[13px] flex items-center justify-center shrink-0', className)}
      style={{
        width: size,
        height: size,
        background: `color-mix(in srgb, ${tint} 13%, var(--surface))`,
        border: `1px solid color-mix(in srgb, ${tint} 22%, transparent)`,
        color: tint
      }}
      aria-hidden="true"
    >
      <CatIcon name={category?.icon} size={iconSize} strokeWidth={2.05} />
    </span>
  );
}

// Fixed grid: [badge] [name + bar] [left] [44px quick-spend]
export function CategoryRow({ category, onOpen, onQuickSpend }) {
  const money = useMoney();
  const limit = Number(category.limit) || 0;
  const left = Number(category.balance) || 0;
  const spent = Math.max(0, limit - left);
  const ratio = limit > 0 ? left / limit : 0;
  const tone = left < 0 ? 'danger' : ratio < 0.2 ? 'warn' : 'accent';
  return (
    <div className="grid grid-cols-[1fr_auto] items-center">
      <button
        type="button"
        onClick={onOpen}
        className="grid grid-cols-[40px_1fr_auto] items-center gap-3.5 pl-4 pr-2 py-3 text-left min-h-[70px] hover:bg-surface-2/80 transition rounded-l-[22px]"
      >
        <CategoryBadge category={category} />
        <span className="min-w-0">
          <span className="flex items-center gap-2">
            <span className="text-[15px] font-medium tracking-[-0.01em] text-ink truncate">{category.name}</span>
            {category.pinned && (
              <span className="font-mono-num text-[10px] font-semibold uppercase tracking-[0.06em] px-1.5 py-0.5 rounded-md bg-surface-2 border border-line text-subtle shrink-0">
                Pinned
              </span>
            )}
          </span>
          <ProgressBar value={Math.max(0, left)} max={limit || 1} tone={tone} className="mt-2" height={5} />
          <span className="block font-mono-num text-[11.5px] text-muted mt-1.5">
            {money(spent)} of {money(limit)} · {category.frequency === 'monthly' ? 'monthly' : 'weekly'}
          </span>
        </span>
        <span className="text-right pl-1">
          <span className={cx('block num text-[15.5px] font-bold', left < 0 ? 'text-danger' : 'text-ink')}>{money(left)}</span>
          <span className="block font-mono-num text-[10.5px] uppercase tracking-[0.05em] text-subtle mt-0.5">{left < 0 ? 'over' : 'left'}</span>
        </span>
      </button>
      <div className="pr-3 pl-1 flex items-center">
        <button
          type="button"
          onClick={onQuickSpend}
          aria-label={`Add expense to ${category.name}`}
          className="press w-11 h-11 rounded-[13px] bg-surface-2 border border-line text-muted hover:text-danger hover:bg-danger-soft hover:border-danger/25 inline-flex items-center justify-center transition"
        >
          <Minus size={19} strokeWidth={2.2} />
        </button>
      </div>
    </div>
  );
}

const txIcon = (tx, category) => {
  const t = txType(tx);
  if (t === 'transfer') {
    return (
      <span
        className="w-10 h-10 rounded-[13px] bg-info-soft text-info flex items-center justify-center shrink-0"
        style={{ border: '1px solid color-mix(in srgb, var(--info) 22%, transparent)' }}
        aria-hidden="true"
      >
        <ArrowLeftRight size={17} strokeWidth={2.1} />
      </span>
    );
  }
  if (t === 'system' || tx.categoryId === 'system') {
    return (
      <span className="w-10 h-10 rounded-[13px] bg-surface-2 border border-line text-muted flex items-center justify-center shrink-0" aria-hidden="true">
        <RefreshCw size={16} strokeWidth={2.1} />
      </span>
    );
  }
  if (tx.categoryId === 'income') {
    return (
      <span
        className="w-10 h-10 rounded-[13px] bg-accent-soft text-accent-strong flex items-center justify-center shrink-0"
        style={{ border: '1px solid color-mix(in srgb, var(--accent) 22%, transparent)' }}
        aria-hidden="true"
      >
        <HandCoins size={17} strokeWidth={2.1} />
      </span>
    );
  }
  return <CategoryBadge category={category || { name: tx.categoryName, icon: 'circle' }} />;
};

export function TxRow({ tx, onClick, showDate = false }) {
  const money = useMoney();
  const { state } = useStore();
  const category = state.categories.find((c) => c.id === tx.categoryId);
  const t = txType(tx);
  const isSystem = t === 'system' || (tx.categoryId === 'system' && t !== 'transfer');
  const amount = Number(tx.amount) || 0;
  const amountText = isSystem ? '' : t === 'income' ? money(amount, { signed: true }) : t === 'transfer' ? (amount ? money(amount) : '') : money(-amount);
  const meta = [
    t === 'transfer' ? 'Transfer' : isSystem ? 'Cycle' : (category?.name || tx.categoryName || 'Uncategorised'),
    tx.account,
    showDate ? new Date(tx.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : formatTime(tx.date),
    ...(tx.tags || []).slice(0, 2).map((x) => `#${x}`)
  ].filter(Boolean).join(' · ');
  return (
    <button
      type="button"
      onClick={isSystem ? undefined : onClick}
      disabled={isSystem}
      className="w-full grid grid-cols-[40px_1fr_auto] items-center gap-3.5 px-4 py-3 min-h-[64px] text-left enabled:hover:bg-surface-2/80 transition disabled:cursor-default"
    >
      {txIcon(tx, category)}
      <span className="min-w-0">
        <span className="flex items-center gap-1.5">
          <span className={cx('text-[15px] font-medium tracking-[-0.01em] truncate', isSystem ? 'text-muted' : 'text-ink')}>{tx.description || 'Entry'}</span>
          {tx.recurring && tx.recurring !== 'none' && <Repeat size={13} className="text-subtle shrink-0" aria-label={`Repeats ${tx.recurring}`} />}
          {tx.isSplit && <Scissors size={13} className="text-subtle shrink-0" aria-label="Split" />}
        </span>
        <span className="block text-[12.5px] text-muted truncate mt-0.5">{meta}</span>
      </span>
      <span className={cx('num text-[15px] font-bold text-right pl-1', t === 'income' ? 'text-accent-strong' : t === 'transfer' ? 'text-muted' : 'text-ink')}>
        {amountText}
      </span>
    </button>
  );
}

// Grid of category choices (replaces native <select>).
export function CategoryPicker({ value, onChange, categories, columns = 4, showBalance = true, exclude }) {
  const money = useMoney();
  const list = exclude ? categories.filter((c) => c.id !== exclude) : categories;
  return (
    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }} role="radiogroup" aria-label="Category">
      {list.map((c) => {
        const active = c.id === value;
        const tint = tintFor(c);
        return (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(c.id)}
            className={cx(
              'press flex flex-col items-center justify-center gap-1 rounded-[16px] border px-1.5 py-2.5 min-h-[78px] transition',
              active ? 'border-transparent' : 'border-line bg-surface hover:bg-surface-2 hover:border-line-strong'
            )}
            style={active ? {
              background: `color-mix(in srgb, ${tint} 13%, var(--surface))`,
              boxShadow: `inset 0 0 0 1.5px ${tint}`
            } : undefined}
          >
            <span style={{ color: tint }}><CatIcon name={c.icon} size={19} strokeWidth={2.1} /></span>
            <span className="text-[12px] font-medium text-ink truncate max-w-full px-0.5">{c.name}</span>
            {showBalance && <span className={cx('font-mono-num text-[10.5px]', c.balance < 0 ? 'text-danger' : 'text-subtle')}>{money(c.balance)}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function StatTile({ label, value, sub, tone, className }) {
  const toneCls = { good: 'text-accent-strong', warn: 'text-warn', bad: 'text-danger', brand: 'text-brand' }[tone] || 'text-ink';
  return (
    <div className={cx('rounded-[16px] bg-surface-2/85 border border-line px-3.5 py-3 min-w-0', className)}>
      <p className="text-[11.5px] font-medium text-muted truncate">{label}</p>
      <p className={cx('num text-[19px] font-bold mt-1 leading-tight truncate', toneCls)}>{value}</p>
      {sub && <p className="font-mono-num text-[11px] text-subtle mt-1 truncate">{sub}</p>}
    </div>
  );
}

export function MarkdownText({ text }) {
  if (!text) return null;
  return (
    <div className="space-y-2 text-[14.5px] leading-relaxed text-ink">
      {String(text).split('\n').map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;
        const bullet = /^[-*•]\s+/.test(trimmed);
        const heading = /^#{1,4}\s+/.test(trimmed);
        const content = trimmed.replace(/^[-*•]\s+/, '').replace(/^#{1,4}\s+/, '');
        const parts = content.split(/(\*\*[^*]+\*\*)/g).map((p, j) => (
          p.startsWith('**') && p.endsWith('**') ? <strong key={j} className="font-semibold text-ink">{p.slice(2, -2)}</strong> : <span key={j}>{p}</span>
        ));
        if (heading) return <p key={i} className="font-display font-bold text-ink pt-1.5 tracking-[-0.01em]">{parts}</p>;
        if (bullet) return <p key={i} className="pl-4 relative before:content-['•'] before:absolute before:left-0 before:text-subtle">{parts}</p>;
        return <p key={i}>{parts}</p>;
      })}
    </div>
  );
}
