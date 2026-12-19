import { memo, useMemo } from 'react';
import { Minus, Repeat, ArrowLeftRight, RefreshCw, Scissors, HandCoins } from 'lucide-react';
import { useStoreCurrency, useStoreState } from '../state/store.jsx';
import { formatMoney } from '../lib/money.js';
import { sortCategories } from '../lib/storage.js';
import { formatTime } from '../lib/dates.js';
import { txType } from '../lib/transactions.js';
import { CatIcon, tintFor } from '../ui/icons.jsx';
import { ProgressBar, cx } from '../ui/primitives.jsx';

const shortDateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const formatRowDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : shortDateFmt.format(d);
};

export const useMoney = () => {
  const currency = useStoreCurrency();
  const symbol = currency || '$';
  return useMemo(() => {
    const fmt = (v, opts) => formatMoney(v, symbol, opts);
    fmt.symbol = symbol;
    return fmt;
  }, [symbol]);
};

export const useSortedCategories = () => {
  const state = useStoreState();
  return useMemo(() => sortCategories(state.categories), [state.categories]);
};

export const useCategoryMap = () => {
  const state = useStoreState();
  return useMemo(() => new Map(state.categories.map((c) => [c.id, c])), [state.categories]);
};

export const CategoryBadge = memo(function CategoryBadge({ category, size = 36, iconSize = 17, className }) {
  const tint = tintFor(category);
  return (
    <span
      className={cx('rounded-full flex items-center justify-center shrink-0', className)}
      style={{
        width: size,
        height: size,
        background: `color-mix(in srgb, ${tint} 10%, transparent)`,
        color: tint
      }}
      aria-hidden="true"
    >
      <CatIcon name={category?.icon} size={iconSize} />
    </span>
  );
});

// Fixed grid: [badge] [name + bar] [left] [40px quick-spend]
export const CategoryRow = memo(function CategoryRow({ category, onOpen, onQuickSpend }) {
  const money = useMoney();
  const limit = Number(category.limit) || 0;
  const left = Number(category.balance) || 0;
  const spent = Math.max(0, limit - left);
  const ratio = limit > 0 ? left / limit : 0;
  const tone = left < 0 ? 'danger' : ratio < 0.2 ? 'warn' : 'accent';
  return (
    <div className="grid grid-cols-[1fr_auto] items-center contain-card">
      <button type="button" onClick={onOpen} className="group grid grid-cols-[36px_1fr_auto] items-center gap-3 pl-3.5 pr-2 py-2.5 text-left min-h-[60px] hover:bg-[var(--glass-hover)] transition-colors rounded-l-3xl">
        <CategoryBadge category={category} size={36} iconSize={17} />
        <span className="min-w-0">
          <span className="flex items-center gap-1.5">
            <span className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink truncate">{category.name}</span>
            {category.pinned && <span className="text-[10px] font-semibold uppercase tracking-wide text-subtle">Pinned</span>}
          </span>
          <ProgressBar value={Math.max(0, left)} max={limit || 1} tone={tone} className="mt-1.5" height={4} />
          <span className="block text-[11.5px] text-muted mt-1 tabular">
            {money(spent)} of {money(limit)} · {category.frequency === 'monthly' ? 'monthly' : 'weekly'}
          </span>
        </span>
        <span className="text-right pl-1">
          <span className={cx('block num text-[14.5px] font-bold tabular', left < 0 ? 'text-danger' : 'text-ink')}>{money(left)}</span>
          <span className="block text-[11px] text-subtle mt-0.5">{left < 0 ? 'over' : 'left'}</span>
        </span>
      </button>
      <div className="pr-3 pl-1 flex items-center">
        <button
          type="button"
          onClick={onQuickSpend}
          aria-label={`Add expense to ${category.name}`}
          className="press w-9 h-9 rounded-full glass-btn-secondary text-muted hover:text-ink inline-flex items-center justify-center transition"
        >
          <Minus size={17} />
        </button>
      </div>
    </div>
  );
});

const medallionStyle = (tint) => ({
  background: `color-mix(in srgb, ${tint} 10%, transparent)`,
  color: tint
});

const txIcon = (tx, category) => {
  const t = txType(tx);
  if (t === 'transfer') {
    return (
      <span className="w-9 h-9 rounded-full flex items-center justify-center shrink-0" style={medallionStyle('var(--info)')} aria-hidden="true">
        <ArrowLeftRight size={16} />
      </span>
    );
  }
  if (t === 'system' || tx.categoryId === 'system') {
    return (
      <span className="w-9 h-9 rounded-full bg-[var(--glass-track)] text-muted flex items-center justify-center shrink-0" aria-hidden="true">
        <RefreshCw size={15} />
      </span>
    );
  }
  if (tx.categoryId === 'income') {
    return (
      <span className="w-9 h-9 rounded-full flex items-center justify-center shrink-0" style={medallionStyle('var(--accent)')} aria-hidden="true">
        <HandCoins size={16} />
      </span>
    );
  }
  return <CategoryBadge category={category || { name: tx.categoryName, icon: 'circle' }} size={36} iconSize={17} />;
};

const TxRowView = memo(function TxRowView({ tx, category, money, onClick, onSelect, showDate = false, className }) {
  const t = txType(tx);
  const isSystem = t === 'system' || (tx.categoryId === 'system' && t !== 'transfer');
  const amount = Number(tx.amount) || 0;
  const amountText = isSystem ? '' : t === 'income' ? money(amount, { signed: true }) : t === 'transfer' ? (amount ? money(amount) : '') : money(-amount);
  const meta = [
    t === 'transfer' ? 'Transfer' : isSystem ? 'Cycle' : (category?.name || tx.categoryName || 'Uncategorised'),
    tx.account,
    showDate ? formatRowDate(tx.date) : formatTime(tx.date),
    ...(tx.tags || []).slice(0, 2).map((x) => `#${x}`)
  ].filter(Boolean).join(' · ');
  const handleClick = isSystem ? undefined : (onSelect ? () => onSelect(tx) : onClick);
  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={isSystem}
      className={cx('group w-full grid grid-cols-[36px_1fr_auto] items-center gap-3 px-3.5 py-2.5 min-h-[56px] text-left enabled:hover:bg-[var(--glass-hover)] transition-colors disabled:cursor-default contain-card', className)}
    >
      {txIcon(tx, category)}
      <span className="min-w-0">
        <span className="flex items-center gap-1.5">
          <span className={cx('text-[14px] tracking-[-0.01em] truncate', isSystem ? 'font-medium text-muted' : 'font-semibold text-ink')}>{tx.description || 'Entry'}</span>
          {tx.recurring && tx.recurring !== 'none' && <Repeat size={12.5} className="text-subtle shrink-0" aria-label={`Repeats ${tx.recurring}`} />}
          {tx.isSplit && <Scissors size={12.5} className="text-subtle shrink-0" aria-label="Split" />}
        </span>
        <span className="block text-[12px] text-muted truncate mt-0.5">{meta}</span>
      </span>
      <span className={cx('num text-[14.5px] font-bold tabular text-right', t === 'income' ? 'text-accent-strong' : t === 'transfer' ? 'text-muted' : 'text-ink')}>
        {amountText}
      </span>
    </button>
  );
});

function TxRowConnected({ tx, onClick, onSelect, showDate = false, className }) {
  const money = useMoney();
  const state = useStoreState();
  const category = state.categories.find((c) => c.id === tx.categoryId) || null;
  return <TxRowView tx={tx} category={category} money={money} onClick={onClick} onSelect={onSelect} showDate={showDate} className={className} />;
}

export const TxRow = memo(function TxRow(props) {
  if (props.money !== undefined && props.category !== undefined) {
    return <TxRowView {...props} />;
  }
  return <TxRowConnected {...props} />;
});

// Grid of category choices (replaces native <select>).
export const CategoryPicker = memo(function CategoryPicker({ value, onChange, categories, columns = 4, showBalance = true, exclude }) {
  const money = useMoney();
  const list = useMemo(() => (exclude ? categories.filter((c) => c.id !== exclude) : categories), [categories, exclude]);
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
              'press flex flex-col items-center justify-center gap-1 rounded-[18px] px-1.5 py-2 min-h-[76px] transition',
              active ? 'glass-tile-active' : 'glass-tile'
            )}
          >
            <span
              className="w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0"
              style={{
                background: `color-mix(in srgb, ${tint} ${active ? 16 : 10}%, transparent)`,
                color: tint
              }}
              aria-hidden="true"
            >
              <CatIcon name={c.icon} size={16} />
            </span>
            <span className="text-[11.5px] font-semibold text-ink truncate max-w-full px-0.5 leading-tight">{c.name}</span>
            {showBalance && <span className={cx('text-[10.5px] tabular leading-none', c.balance < 0 ? 'text-danger font-semibold' : 'text-subtle')}>{money(c.balance)}</span>}
          </button>
        );
      })}
    </div>
  );
});

export const StatTile = memo(function StatTile({ label, value, sub, tone }) {
  const toneCls = { good: 'text-accent-strong', warn: 'text-warn', bad: 'text-danger' }[tone] || 'text-ink';
  return (
    <div className="rounded-[18px] glass-tile px-3.5 py-2.5 min-w-0">
      <p className="text-[11.5px] font-medium text-muted truncate">{label}</p>
      <p className={cx('num text-[18px] font-bold mt-0.5 truncate', toneCls)}>{value}</p>
      {sub && <p className="text-[11px] text-subtle mt-0.5 truncate">{sub}</p>}
    </div>
  );
});

export function MarkdownText({ text }) {
  if (!text) return null;
  return (
    <div className="space-y-1.5">
      {String(text).split('\n').map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return <div key={i} className="h-1" />;
        const bullet = /^[-*•]\s+/.test(trimmed);
        const heading = /^#{1,4}\s+/.test(trimmed);
        const content = trimmed.replace(/^[-*•]\s+/, '').replace(/^#{1,4}\s+/, '');
        const parts = content.split(/(\*\*[^*]+\*\*)/g).map((p, j) => (
          p.startsWith('**') && p.endsWith('**') ? <strong key={j} className="font-semibold text-ink">{p.slice(2, -2)}</strong> : <span key={j}>{p}</span>
        ));
        if (heading) return <p key={i} className="font-semibold text-ink pt-1">{parts}</p>;
        if (bullet) return <p key={i} className="pl-4 relative before:content-['•'] before:absolute before:left-0 before:text-subtle">{parts}</p>;
        return <p key={i}>{parts}</p>;
      })}
    </div>
  );
}
