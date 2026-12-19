import { useMemo, useState } from 'react';
import { Search, X, SlidersHorizontal, Download, Receipt, Upload } from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { localDayKey, relativeDayLabel } from '../lib/dates.js';
import { txType, isSpending, isIncome } from '../lib/transactions.js';
import { transactionsToCsv, downloadFile } from '../lib/backup.js';
import { Card, Chip, EmptyState, Eyebrow, Sheet, Button, Field, TextInput, Segmented, IconButton, cx } from '../ui/primitives.jsx';
import { TxRow, useMoney, useSortedCategories, CategoryPicker } from './shared.jsx';

const PAGE = 60;
const emptyFilters = { type: 'all', categoryId: '', account: '', tags: [], from: '', to: '', showSystem: false };

export default function Activity() {
  const { state } = useStore();
  const nav = useNav();
  const money = useMoney();
  const categories = useSortedCategories();
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState(emptyFilters);
  const [filterOpen, setFilterOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return state.transactions.filter((t) => {
      const type = txType(t);
      if (type === 'system' && !filters.showSystem) return false;
      if (filters.type !== 'all' && type !== filters.type) return false;
      if (filters.categoryId && t.categoryId !== filters.categoryId && t.fromId !== filters.categoryId && t.toId !== filters.categoryId) return false;
      if (filters.account && t.account !== filters.account) return false;
      const day = localDayKey(t.date);
      if (filters.from && day < filters.from) return false;
      if (filters.to && day > filters.to) return false;
      if (filters.tags.length && !filters.tags.every((tag) => (t.tags || []).includes(tag))) return false;
      if (q) {
        const hay = `${t.description || ''} ${t.categoryName || ''} ${(t.tags || []).join(' ')} ${t.amount}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [state.transactions, query, filters]);

  const totals = useMemo(() => ({
    spent: filtered.filter(isSpending).reduce((s, t) => s + (Number(t.amount) || 0), 0),
    income: filtered.filter(isIncome).reduce((s, t) => s + (Number(t.amount) || 0), 0)
  }), [filtered]);

  const groups = useMemo(() => {
    const out = [];
    filtered.slice(0, limit).forEach((t) => {
      const key = localDayKey(t.date);
      let g = out[out.length - 1];
      if (!g || g.key !== key) { g = { key, items: [], net: 0 }; out.push(g); }
      g.items.push(t);
      if (isSpending(t)) g.net -= Number(t.amount) || 0;
      if (isIncome(t)) g.net += Number(t.amount) || 0;
    });
    return out;
  }, [filtered, limit]);

  const accounts = useMemo(() => [...new Set(state.transactions.map((t) => t.account).filter(Boolean))].sort(), [state.transactions]);
  const activeCount = Number(filters.type !== 'all') + Number(!!filters.categoryId) + Number(!!filters.account) + filters.tags.length + Number(!!filters.from) + Number(!!filters.to) + Number(!!filters.showSystem);
  const hasSecondaryFilters = Boolean(filters.account || filters.categoryId || filters.tags.length || filters.from || filters.to || filters.showSystem);
  const activeCategory = categories.find((c) => c.id === filters.categoryId);
  const exportCsv = () => downloadFile(`budgetflow-${localDayKey()}.csv`, transactionsToCsv(filtered), 'text/csv;charset=utf-8');
  const updateFilters = (updater) => {
    setFilters(updater);
    setLimit(PAGE);
  };

  return (
    <div className="space-y-4 pt-2">
      {/* Top command toolbar */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search size={17} strokeWidth={2.1} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }}
            placeholder="Search notes, budgets, tags"
            aria-label="Search activity"
            className="w-full h-11 pl-10 pr-10 rounded-[14px] bg-surface border border-line shadow-card outline-none focus:border-brand text-[15px] text-ink placeholder:text-subtle transition"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => { setQuery(''); setLimit(PAGE); }}
              className="press absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-surface-2 inline-flex items-center justify-center text-muted hover:text-ink transition"
            >
              <X size={14} strokeWidth={2.2} />
            </button>
          )}
        </div>
        <IconButton
          label="Filters"
          variant="ghost"
          onClick={() => setFilterOpen(true)}
          className={cx(
            'rounded-[14px]! border shadow-card relative',
            activeCount > 0
              ? 'bg-brand-soft border-brand/35 text-brand-strong hover:bg-brand-soft'
              : 'bg-surface border-line text-ink hover:bg-surface-2 hover:border-line-strong'
          )}
        >
          <SlidersHorizontal size={17} strokeWidth={2.1} />
          {activeCount > 0 && (
            <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 rounded-full bg-brand text-brand-fg font-mono-num text-[10.5px] font-bold inline-flex items-center justify-center shadow-sm">
              {activeCount}
            </span>
          )}
        </IconButton>
        <IconButton
          label="Import statements"
          variant="ghost"
          onClick={() => nav.go('import')}
          className="rounded-[14px]! bg-surface border border-line text-ink shadow-card hover:bg-surface-2 hover:border-line-strong"
        >
          <Upload size={17} strokeWidth={2.1} />
        </IconButton>
        <IconButton
          label="Export as CSV"
          variant="ghost"
          onClick={exportCsv}
          className="rounded-[14px]! bg-surface border border-line text-ink shadow-card hover:bg-surface-2 hover:border-line-strong hidden sm:inline-flex"
        >
          <Download size={17} strokeWidth={2.1} />
        </IconButton>
      </div>

      {/* Refined filter chip rail */}
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0 pb-0.5">
        {[['all', 'All'], ['expense', 'Expenses'], ['income', 'Income'], ['transfer', 'Transfers']].map(([v, l]) => (
          <Chip key={v} active={filters.type === v} onClick={() => updateFilters((f) => ({ ...f, type: v }))}>{l}</Chip>
        ))}
        {hasSecondaryFilters && <span className="w-px h-5 bg-line-strong shrink-0 mx-1" aria-hidden="true" />}
        {filters.account && (
          <Chip active onClick={() => updateFilters((f) => ({ ...f, account: '' }))}>
            {filters.account} <X size={13} strokeWidth={2.3} />
          </Chip>
        )}
        {activeCategory && (
          <Chip active onClick={() => updateFilters((f) => ({ ...f, categoryId: '' }))}>
            {activeCategory.name} <X size={13} strokeWidth={2.3} />
          </Chip>
        )}
        {filters.tags.map((tag) => (
          <Chip key={tag} active onClick={() => updateFilters((f) => ({ ...f, tags: f.tags.filter((t) => t !== tag) }))}>
            #{tag} <X size={13} strokeWidth={2.3} />
          </Chip>
        ))}
        {(filters.from || filters.to) && (
          <Chip active onClick={() => updateFilters((f) => ({ ...f, from: '', to: '' }))}>
            <span className="font-mono-num text-[12px]">{filters.from || '…'} → {filters.to || '…'}</span>
            <X size={13} strokeWidth={2.3} />
          </Chip>
        )}
        {filters.showSystem && (
          <Chip active onClick={() => updateFilters((f) => ({ ...f, showSystem: false }))}>
            Renewals <X size={13} strokeWidth={2.3} />
          </Chip>
        )}
      </div>

      {/* Unified 3-column Ledger Summary Strip */}
      <div className="bg-surface border border-line rounded-[20px] shadow-card divide-x divide-[var(--border)] grid grid-cols-3 overflow-hidden">
        <div className="px-3.5 py-3 min-w-0">
          <Eyebrow>Entries</Eyebrow>
          <p className="font-mono-num text-[17px] font-semibold text-ink mt-1 leading-tight truncate">{filtered.length}</p>
        </div>
        <div className="px-3.5 py-3 min-w-0">
          <Eyebrow>Spent</Eyebrow>
          <p className="num text-[17px] font-bold text-ink mt-1 leading-tight truncate">{money(Math.round(totals.spent))}</p>
        </div>
        <div className="px-3.5 py-3 min-w-0">
          <Eyebrow>Income</Eyebrow>
          <p className="num text-[17px] font-bold text-accent-strong mt-1 leading-tight truncate">{money(Math.round(totals.income))}</p>
        </div>
      </div>

      {/* Editorial Day-Grouped Ledger */}
      {groups.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Receipt size={22} />}
            title={state.transactions.length ? 'No matches' : 'No activity yet'}
            body={state.transactions.length ? 'Try a different search or clear the filters.' : 'Entries you add will show up here, grouped by day.'}
            action={state.transactions.length
              ? <Button size="sm" variant="secondary" onClick={() => { setQuery(''); updateFilters(emptyFilters); }}>Clear all</Button>
              : <Button size="sm" onClick={() => nav.openAdd({ type: 'expense' })}>Add an entry</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-5">
          {groups.map((g) => (
            <section key={g.key} className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-1">
                <Eyebrow as="h2" className="text-muted truncate">{relativeDayLabel(g.key)}</Eyebrow>
                {g.net !== 0 && (
                  <span
                    className={cx(
                      'font-mono-num text-[11.5px] font-semibold px-2.5 py-0.5 rounded-full border shrink-0',
                      g.net > 0
                        ? 'bg-accent-soft text-accent-strong border-accent/20'
                        : 'bg-surface-2/90 text-muted border-line'
                    )}
                  >
                    {money(Math.round(g.net * 100) / 100, { signed: true })}
                  </span>
                )}
              </div>
              <Card className="divide-y divide-[var(--border)] overflow-hidden">
                {g.items.map((t) => <TxRow key={t.id} tx={t} onClick={() => nav.openTransaction(t)} />)}
              </Card>
            </section>
          ))}
        </div>
      )}

      {filtered.length > limit && (
        <Button variant="secondary" className="w-full" onClick={() => setLimit((l) => l + PAGE)}>
          Show more <span className="font-mono-num text-muted">({filtered.length - limit} left)</span>
        </Button>
      )}

      <FilterSheet
        open={filterOpen}
        onClose={() => setFilterOpen(false)}
        filters={filters}
        setFilters={updateFilters}
        categories={categories}
        tags={state.tags}
        accounts={accounts}
        activeCount={activeCount}
        matchCount={filtered.length}
        onExport={exportCsv}
      />
    </div>
  );
}

function FilterSheet({ open, onClose, filters, setFilters, categories, tags, accounts, activeCount, matchCount, onExport }) {
  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Filters"
      subtitle={activeCount ? `${activeCount} active · ${matchCount} matching` : `${matchCount} entries`}
      footer={(
        <div className="grid grid-cols-2 gap-2.5">
          <Button variant="secondary" onClick={() => setFilters(emptyFilters)}>Reset</Button>
          <Button onClick={onClose}>Show results</Button>
        </div>
      )}
    >
      <div className="space-y-5">
        <div>
          <Eyebrow className="mb-2">Entry type</Eyebrow>
          <Segmented
            ariaLabel="Type"
            value={filters.type}
            onChange={(type) => set({ type })}
            options={[
              { value: 'all', label: 'All' },
              { value: 'expense', label: 'Expense' },
              { value: 'income', label: 'Income' },
              { value: 'transfer', label: 'Move' }
            ]}
          />
        </div>

        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <Eyebrow>Budget</Eyebrow>
            {filters.categoryId && (
              <button
                type="button"
                className="font-mono-num text-[11.5px] font-semibold text-brand hover:text-brand-strong px-2 py-0.5 rounded-md hover:bg-brand-soft transition"
                onClick={() => set({ categoryId: '' })}
              >
                Any budget
              </button>
            )}
          </div>
          <CategoryPicker
            categories={categories}
            value={filters.categoryId}
            onChange={(categoryId) => set({ categoryId: categoryId === filters.categoryId ? '' : categoryId })}
            showBalance={false}
          />
        </div>

        <div>
          <Eyebrow className="mb-2">Date range</Eyebrow>
          <div className="grid grid-cols-2 gap-2.5">
            <Field label="From" className="min-w-0">
              <TextInput type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} className="min-w-0 px-3 text-[13.5px] font-mono-num" />
            </Field>
            <Field label="To" className="min-w-0">
              <TextInput type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} className="min-w-0 px-3 text-[13.5px] font-mono-num" />
            </Field>
          </div>
        </div>

        {tags.length > 0 && (
          <div>
            <Eyebrow className="mb-2">Tags (all must match)</Eyebrow>
            <div className="flex flex-wrap gap-2">
              {tags.map((tag) => (
                <Chip
                  key={tag}
                  active={filters.tags.includes(tag)}
                  onClick={() => set({ tags: filters.tags.includes(tag) ? filters.tags.filter((t) => t !== tag) : [...filters.tags, tag] })}
                >
                  #{tag}
                </Chip>
              ))}
            </div>
          </div>
        )}

        {accounts.length > 0 && (
          <div>
            <Eyebrow className="mb-2">Card / account</Eyebrow>
            <div className="flex flex-wrap gap-2">
              {accounts.map((a) => (
                <Chip key={a} active={filters.account === a} onClick={() => set({ account: filters.account === a ? '' : a })}>{a}</Chip>
              ))}
            </div>
          </div>
        )}

        <div className="pt-1 border-t border-line flex flex-col gap-3">
          <div className="pt-2">
            <Chip active={filters.showSystem} onClick={() => set({ showSystem: !filters.showSystem })}>Show cycle renewals</Chip>
          </div>
          <Button variant="outline" className="w-full sm:hidden" onClick={onExport}>
            <Download size={16} /> Export these as CSV
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

