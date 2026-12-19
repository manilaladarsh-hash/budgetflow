import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Search, X, SlidersHorizontal, Download, Receipt, Upload } from 'lucide-react';
import { useStoreDay, useStoreState } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { localDayKey, relativeDayLabel, dateFromDayKey } from '../lib/dates.js';
import { downloadFile } from '../lib/backup.js';
import { wasmQueryActivity, wasmExportFilteredCsv } from '../lib/wasm.js';
import { Card, Chip, EmptyState, Sheet, Button, Field, TextInput, Segmented, IconButton, cx } from '../ui/primitives.jsx';
import { TxRow, useMoney, useSortedCategories, useCategoryMap, CategoryPicker } from './shared.jsx';

const PAGE = 60;
const emptyFilters = { type: 'all', categoryId: '', account: '', tags: [], from: '', to: '', showSystem: false };

const DayGroup = memo(function DayGroup({ group, index, catMap, money, onSelect }) {
  const virtualizeGroup = index >= 10;
  return (
    <section
      className={virtualizeGroup ? 'cv-group' : 'contain-card'}
      style={virtualizeGroup ? { containIntrinsicSize: `auto ${34 + group.items.length * 64}px` } : undefined}
    >
      <div className="flex items-center justify-between px-1 mb-2">
        <h2 className="text-[13px] font-semibold text-muted">{group.label || relativeDayLabel(group.key)}</h2>
        {group.net !== 0 && (
          <span className={cx('text-[13px] font-medium tabular', group.net > 0 ? 'text-accent-strong' : 'text-muted')}>
            {money(Math.round(group.net * 100) / 100, { signed: true })}
          </span>
        )}
      </div>
      <Card className="divide-y divide-[var(--border)] overflow-hidden">
        {group.items.map((t, i) => (
          <TxRow key={t.id} tx={t} category={catMap.get(t.categoryId) || null} money={money} onSelect={onSelect} className={i >= 12 ? 'cv-row' : undefined} />
        ))}
      </Card>
    </section>
  );
});

export default function Activity() {
  const state = useStoreState();
  const dayKey = useStoreDay();
  const dayDate = useMemo(() => dateFromDayKey(dayKey), [dayKey]);
  const nav = useNav();
  const money = useMoney();
  const categories = useSortedCategories();
  const catMap = useCategoryMap();
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [filters, setFilters] = useState(emptyFilters);
  const [filterOpen, setFilterOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const searchRef = useRef(null);

  useEffect(() => {
    const tryFocus = () => {
      try {
        if (sessionStorage.getItem('activity_focus_search')) {
          sessionStorage.removeItem('activity_focus_search');
          searchRef.current?.focus();
        }
      } catch { /* ignore */ }
    };
    tryFocus();
    window.addEventListener('budgetflow:focus-search', tryFocus);
    return () => window.removeEventListener('budgetflow:focus-search', tryFocus);
  }, []);

  // Single-pass Rust/WASM query: filter + search + totals + paginated day grouping + accounts.
  const result = useMemo(
    () => wasmQueryActivity(state, { query: deferredQuery, ...filters, limit, now: dayDate }),
    [state.categories, state.transactions, state.bills, state.subscriptions, state.cycleStartDate, deferredQuery, filters, limit, dayDate]
  );
  const { totalCount, totalAll, spent, income, groups, accounts } = result;

  const activeCount = (filters.type !== 'all') + !!filters.categoryId + !!filters.account + filters.tags.length + !!filters.from + !!filters.to + filters.showSystem;
  const hasQueryOrFilters = activeCount > 0 || !!query.trim();
  const activeCategory = filters.categoryId ? catMap.get(filters.categoryId) : null;
  const exportCsv = useCallback(() => {
    const csv = wasmExportFilteredCsv(state, { query: deferredQuery, ...filters });
    downloadFile(`budgetflow-${localDayKey()}.csv`, csv, 'text/csv;charset=utf-8');
  }, [state, deferredQuery, filters]);
  const clearAll = useCallback(() => { setQuery(''); setFilters(emptyFilters); setLimit(PAGE); }, []);
  const closeFilter = useCallback(() => setFilterOpen(false), []);

  return (
    <div className="space-y-4 pt-2">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }}
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery(''); } }}
            placeholder="Search notes, budgets…"
            aria-label="Search activity"
            className={cx('w-full h-11 pl-10 rounded-2xl bg-surface border border-line outline-none focus:border-brand text-ink placeholder:text-subtle', query ? 'pr-10' : 'pr-3.5')}
          />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full inline-flex items-center justify-center text-subtle hover:text-ink"><X size={16} /></button>
          )}
        </div>
        <IconButton label="Filters" variant="secondary" onClick={() => setFilterOpen(true)} className="rounded-2xl relative">
          <SlidersHorizontal size={18} />
          {activeCount > 0 && <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-brand text-brand-fg text-[11px] font-semibold inline-flex items-center justify-center">{activeCount}</span>}
        </IconButton>
        <IconButton label="Import statements" variant="secondary" onClick={() => nav.go('import')} onPointerEnter={() => nav.prefetch?.('import')} className="rounded-2xl"><Upload size={18} /></IconButton>
        <span className="hidden sm:inline-flex"><IconButton label="Export as CSV" variant="secondary" onClick={exportCsv} className="rounded-2xl"><Download size={18} /></IconButton></span>
      </div>

      <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-4 px-4">
        {[['all', 'All'], ['expense', 'Expenses'], ['income', 'Income'], ['transfer', 'Transfers']].map(([v, l]) => (
          <Chip key={v} active={filters.type === v} onClick={() => setFilters((f) => ({ ...f, type: v }))}>{l}</Chip>
        ))}
        {accounts.length > 0 && !filters.account && accounts.slice(0, 3).map((a) => (
          <Chip key={a} active={false} onClick={() => setFilters((f) => ({ ...f, account: a }))}>{a}</Chip>
        ))}
        {filters.account && <Chip active onClick={() => setFilters((f) => ({ ...f, account: '' }))}>{filters.account} <X size={14} /></Chip>}
        {activeCategory && <Chip active onClick={() => setFilters((f) => ({ ...f, categoryId: '' }))}>{activeCategory.name} <X size={14} /></Chip>}
        {filters.tags.map((tag) => <Chip key={tag} active onClick={() => setFilters((f) => ({ ...f, tags: f.tags.filter((t) => t !== tag) }))}>#{tag} <X size={14} /></Chip>)}
        {(filters.from || filters.to) && <Chip active onClick={() => setFilters((f) => ({ ...f, from: '', to: '' }))}>{filters.from || '…'} → {filters.to || '…'} <X size={14} /></Chip>}
        {hasQueryOrFilters && (
          <button type="button" onClick={clearAll} className="h-9 px-3 rounded-full text-xs font-semibold text-brand hover:bg-brand-soft transition whitespace-nowrap shrink-0">
            Clear filters
          </button>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-2xl bg-surface border border-line px-3.5 py-2.5 contain-card">
          <p className="text-xs text-muted">Entries</p>
          <p className="font-semibold tabular">
            {totalCount}
            {hasQueryOrFilters && totalAll > totalCount && <span className="text-xs font-normal text-subtle"> of {totalAll}</span>}
          </p>
        </div>
        <div className="rounded-2xl bg-surface border border-line px-3.5 py-2.5 contain-card"><p className="text-xs text-muted">Spent</p><p className="font-semibold tabular truncate">{money(Math.round(spent))}</p></div>
        <div className="rounded-2xl bg-surface border border-line px-3.5 py-2.5 contain-card"><p className="text-xs text-muted">Income</p><p className="font-semibold tabular text-accent-strong truncate">{money(Math.round(income))}</p></div>
      </div>

      {groups.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Receipt size={22} />}
            title={totalAll ? 'No matches' : 'No activity yet'}
            body={totalAll ? 'Try a different search or clear the filters.' : 'Entries you add will show up here, grouped by day.'}
            action={totalAll
              ? <Button size="sm" variant="secondary" onClick={clearAll}>Clear all</Button>
              : <Button size="sm" onClick={() => nav.openAdd({ type: 'expense' })}>Add an entry</Button>}
          />
        </Card>
      ) : groups.map((g, i) => (
        <DayGroup key={g.key} group={g} index={i} catMap={catMap} money={money} onSelect={nav.openTransaction} />
      ))}

      {totalCount > limit && (
        <Button variant="secondary" className="w-full" onClick={() => setLimit((l) => l + PAGE)}>Show more ({totalCount - limit} left)</Button>
      )}

      {filterOpen && (
        <FilterSheet open={filterOpen} onClose={closeFilter} filters={filters} setFilters={setFilters} categories={categories} tags={state.tags} accounts={accounts} onExport={exportCsv} />
      )}
    </div>
  );
}

function FilterSheet({ open, onClose, filters, setFilters, categories, tags, accounts, onExport }) {
  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Filters"
      footer={(
        <div className="grid grid-cols-2 gap-3">
          <Button variant="secondary" onClick={() => setFilters(emptyFilters)}>Reset</Button>
          <Button onClick={onClose}>Show results</Button>
        </div>
      )}
    >
      <div className="space-y-5">
        <Segmented ariaLabel="Type" value={filters.type} onChange={(type) => set({ type })}
          options={[{ value: 'all', label: 'All' }, { value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Move' }]} />
        <div>
          <div className="flex items-center justify-between mb-2">
            <p className="text-[13px] font-medium text-muted">Budget</p>
            {filters.categoryId && <button type="button" className="text-sm text-brand h-8 px-2" onClick={() => set({ categoryId: '' })}>Any budget</button>}
          </div>
          <CategoryPicker categories={categories} value={filters.categoryId} onChange={(categoryId) => set({ categoryId: categoryId === filters.categoryId ? '' : categoryId })} showBalance={false} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="From"><TextInput type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} /></Field>
          <Field label="To"><TextInput type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} /></Field>
        </div>
        {tags.length > 0 && (
          <div>
            <p className="text-[13px] font-medium text-muted mb-2">Tags (all must match)</p>
            <div className="flex flex-wrap gap-2">
              {tags.map((tag) => (
                <Chip key={tag} active={filters.tags.includes(tag)} onClick={() => set({ tags: filters.tags.includes(tag) ? filters.tags.filter((t) => t !== tag) : [...filters.tags, tag] })}>#{tag}</Chip>
              ))}
            </div>
          </div>
        )}
        {accounts.length > 0 && (
          <div>
            <p className="text-[13px] font-medium text-muted mb-2">Card / account</p>
            <div className="flex flex-wrap gap-2">
              {accounts.map((a) => <Chip key={a} active={filters.account === a} onClick={() => set({ account: filters.account === a ? '' : a })}>{a}</Chip>)}
            </div>
          </div>
        )}
        <Chip active={filters.showSystem} onClick={() => set({ showSystem: !filters.showSystem })}>Show cycle renewals</Chip>
        <Button variant="secondary" className="w-full sm:hidden" onClick={onExport}><Download size={17} /> Export these as CSV</Button>
      </div>
    </Sheet>
  );
}
