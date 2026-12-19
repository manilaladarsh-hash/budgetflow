import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Search, X, SlidersHorizontal, Download, Receipt, Upload } from 'lucide-react';
import { useStoreDay, useStoreState } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { localDayKey, relativeDayLabel, dateFromDayKey, addDays, startOfWeekSunday, shiftMonth, daysInMonth } from '../lib/dates.js';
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
      style={virtualizeGroup ? { containIntrinsicSize: `auto ${28 + group.items.length * 56}px` } : undefined}
    >
      <div className="flex items-baseline justify-between gap-2 px-1.5 mb-1.5">
        <div className="flex items-baseline gap-1.5 min-w-0">
          <h2 className="text-[12.5px] font-semibold tracking-[-0.01em] text-muted truncate">
            {group.label || relativeDayLabel(group.key)}
          </h2>
          {group.items.length > 1 && (
            <span className="text-[11px] font-medium text-subtle tabular shrink-0">
              · {group.items.length}
            </span>
          )}
        </div>
        {group.net !== 0 && (
          <span
            className={cx(
              'num text-[12px] font-semibold tabular shrink-0',
              group.net > 0 ? 'text-accent-strong' : 'text-subtle'
            )}
          >
            {money(Math.round(group.net * 100) / 100, { signed: true })}
          </span>
        )}
      </div>
      <div className="glass-tile rounded-[20px] divide-y divide-[var(--glass-divider)] overflow-hidden">
        {group.items.map((t, i) => (
          <TxRow key={t.id} tx={t} category={catMap.get(t.categoryId) || null} money={money} onSelect={onSelect} className={i >= 12 ? 'cv-row' : undefined} />
        ))}
      </div>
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
  const [filters, setFilters] = useState(() => {
    try {
      const catId = sessionStorage.getItem('activity_category_id');
      if (catId) {
        sessionStorage.removeItem('activity_category_id');
        return { ...emptyFilters, categoryId: catId };
      }
    } catch { /* ignore */ }
    return emptyFilters;
  });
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
    const tryCategoryFilter = () => {
      try {
        const catId = sessionStorage.getItem('activity_category_id');
        if (catId) {
          sessionStorage.removeItem('activity_category_id');
          setFilters({ ...emptyFilters, categoryId: catId });
          setQuery('');
          setLimit(PAGE);
        }
      } catch { /* ignore */ }
    };
    tryFocus();
    tryCategoryFilter();
    window.addEventListener('budgetflow:focus-search', tryFocus);
    window.addEventListener('budgetflow:activity-filter', tryCategoryFilter);
    return () => {
      window.removeEventListener('budgetflow:focus-search', tryFocus);
      window.removeEventListener('budgetflow:activity-filter', tryCategoryFilter);
    };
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
  const hasExtraChips = (accounts.length > 0 && !filters.account) || !!filters.account || !!activeCategory || filters.tags.length > 0 || !!(filters.from || filters.to) || filters.showSystem || hasQueryOrFilters;
  const exportCsv = useCallback(() => {
    const csv = wasmExportFilteredCsv(state, { query: deferredQuery, ...filters });
    downloadFile(`budgetflow-${localDayKey()}.csv`, csv, 'text/csv;charset=utf-8');
  }, [state, deferredQuery, filters]);
  const clearAll = useCallback(() => { setQuery(''); setFilters(emptyFilters); setLimit(PAGE); }, []);
  const closeFilter = useCallback(() => setFilterOpen(false), []);

  return (
    <div className="space-y-3 pt-0.5">
      {/* Ultra-Clean Minimal Command Deck */}
      <div className="glass-card rounded-[20px] p-2.5 sm:p-3">
        <div className="flex items-center gap-1.5 sm:gap-2">
          <div className="relative flex-1 min-w-0">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none z-[1]" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }}
              onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery(''); } }}
              placeholder="Search entries…"
              aria-label="Search activity"
              className={cx('w-full h-[36px] sm:h-[38px] pl-9 rounded-full glass-input sm:text-[14px] text-ink placeholder:text-subtle transition', query ? 'pr-9' : 'pr-3.5')}
            />
            {query && (
              <button type="button" aria-label="Clear search" onClick={() => setQuery('')} className="press absolute right-1 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full inline-flex items-center justify-center glass-btn-ghost"><X size={15} /></button>
            )}
          </div>
          <IconButton label="Filters" size={36} variant={activeCount > 0 ? 'soft' : 'secondary'} onClick={() => setFilterOpen(true)} className="relative">
            <SlidersHorizontal size={15.5} />
            {activeCount > 0 && <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-brand-grad text-[10.5px] font-bold tabular leading-none inline-flex items-center justify-center">{activeCount}</span>}
          </IconButton>
          <IconButton label="Import statements" size={36} variant="secondary" onClick={() => nav.go('import')} onPointerEnter={() => nav.prefetch?.('import')}><Upload size={15.5} /></IconButton>
          <span className="hidden sm:inline-flex"><IconButton label="Export as CSV" size={36} variant="secondary" onClick={exportCsv}><Download size={15.5} /></IconButton></span>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar -mx-2.5 px-2.5 sm:-mx-3 sm:px-3 mt-2 py-0.5">
          {[['all', 'All'], ['expense', 'Expenses'], ['income', 'Income'], ['transfer', 'Transfers']].map(([v, l]) => (
            <Chip key={v} active={filters.type === v} onClick={() => setFilters((f) => ({ ...f, type: v }))} className="h-7 px-2.5 text-[12px] sm:text-[12.5px] shrink-0">{l}</Chip>
          ))}
          {hasExtraChips && <span className="w-px h-3.5 bg-[var(--glass-divider)] shrink-0 mx-0.5" aria-hidden="true" />}
          {accounts.length > 0 && !filters.account && accounts.slice(0, 3).map((a) => (
            <Chip key={a} active={false} onClick={() => setFilters((f) => ({ ...f, account: a }))} className="h-7 px-2.5 text-[12px] sm:text-[12.5px] shrink-0">{a}</Chip>
          ))}
          {filters.account && <Chip active onClick={() => setFilters((f) => ({ ...f, account: '' }))} className="h-7 px-2.5 text-[12px] sm:text-[12.5px] shrink-0">{filters.account} <X size={12} aria-hidden="true" /></Chip>}
          {activeCategory && <Chip active onClick={() => setFilters((f) => ({ ...f, categoryId: '' }))} className="h-7 px-2.5 text-[12px] sm:text-[12.5px] shrink-0">{activeCategory.name} <X size={12} aria-hidden="true" /></Chip>}
          {filters.tags.map((tag) => <Chip key={tag} active onClick={() => setFilters((f) => ({ ...f, tags: f.tags.filter((t) => t !== tag) }))} className="h-7 px-2.5 text-[12px] sm:text-[12.5px] shrink-0">#{tag} <X size={12} aria-hidden="true" /></Chip>)}
          {(filters.from || filters.to) && <Chip active onClick={() => setFilters((f) => ({ ...f, from: '', to: '' }))} className="h-7 px-2.5 text-[12px] sm:text-[12.5px] shrink-0">{filters.from || '…'} → {filters.to || '…'} <X size={12} aria-hidden="true" /></Chip>}
          {filters.showSystem && <Chip active onClick={() => setFilters((f) => ({ ...f, showSystem: false }))} className="h-7 px-2.5 text-[12px] sm:text-[12.5px] shrink-0">Renewals <X size={12} aria-hidden="true" /></Chip>}
          {hasQueryOrFilters && (
            <button type="button" onClick={clearAll} className="press h-7 px-2.5 rounded-full glass-btn-soft text-[12px] font-semibold transition whitespace-nowrap shrink-0">
              Clear filters
            </button>
          )}
        </div>

        <div className="pt-2 mt-2 border-t border-[var(--glass-divider)] grid grid-cols-3 divide-x divide-[var(--glass-divider)]">
          <div className="pr-2.5 sm:pr-3 pl-0.5 min-w-0">
            <p className="text-[10.5px] sm:text-[11px] font-medium text-subtle leading-none">Entries</p>
            <p className="num text-[14.5px] sm:text-[15.5px] font-bold text-ink mt-1 truncate">
              {totalCount}
              {hasQueryOrFilters && totalAll > totalCount && <span className="text-[11px] font-medium text-subtle"> of {totalAll}</span>}
            </p>
          </div>
          <div className="px-2.5 sm:px-3 min-w-0">
            <p className="text-[10.5px] sm:text-[11px] font-medium text-subtle leading-none">Spent</p>
            <p className="num text-[14.5px] sm:text-[15.5px] font-bold text-ink mt-1 truncate">{money(Math.round(spent))}</p>
          </div>
          <div className="pl-2.5 sm:pl-3 min-w-0">
            <p className="text-[10.5px] sm:text-[11px] font-medium text-subtle leading-none">Income</p>
            <p className="num text-[14.5px] sm:text-[15.5px] font-bold text-accent-strong mt-1 truncate">{money(Math.round(income))}</p>
          </div>
        </div>
      </div>

      <div className="space-y-3.5">
        {groups.length === 0 ? (
          <Card as="div">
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
      </div>

      {totalCount > limit && (
        <Button variant="secondary" className="w-full" onClick={() => setLimit((l) => l + PAGE)}>Show more ({totalCount - limit} left)</Button>
      )}

      {filterOpen && (
        <FilterSheet open={filterOpen} onClose={closeFilter} filters={filters} setFilters={setFilters} categories={categories} tags={state.tags} accounts={accounts} dayDate={dayDate} onExport={exportCsv} />
      )}
    </div>
  );
}

function FilterSheet({ open, onClose, filters, setFilters, categories, tags, accounts, dayDate, onExport }) {
  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));
  const datePresets = useMemo(() => {
    const todayKey = localDayKey(dayDate);
    const weekStart = localDayKey(startOfWeekSunday(dayDate));
    const monthStart = localDayKey(new Date(dayDate.getFullYear(), dayDate.getMonth(), 1, 12));
    const last30 = localDayKey(addDays(dayDate, -29));
    const prevMonth = shiftMonth(dayDate, -1);
    const prevStart = localDayKey(new Date(prevMonth.getFullYear(), prevMonth.getMonth(), 1, 12));
    const prevEnd = localDayKey(new Date(prevMonth.getFullYear(), prevMonth.getMonth(), daysInMonth(prevMonth), 12));
    return [
      { label: 'This week', from: weekStart, to: todayKey },
      { label: 'This month', from: monthStart, to: todayKey },
      { label: 'Last 30d', from: last30, to: todayKey },
      { label: 'Last month', from: prevStart, to: prevEnd }
    ];
  }, [dayDate]);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Filters"
      footer={(
        <div className="grid grid-cols-2 gap-2.5">
          <Button variant="secondary" onClick={() => setFilters(emptyFilters)}>Reset</Button>
          <Button onClick={onClose}>Show results</Button>
        </div>
      )}
    >
      <div className="space-y-4">
        <Segmented ariaLabel="Type" value={filters.type} onChange={(type) => set({ type })}
          options={[{ value: 'all', label: 'All' }, { value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Move' }]} />
        <div>
          <div className="flex items-center justify-between mb-2">
            <p className="eyebrow">Budget</p>
            {filters.categoryId && <button type="button" className="press h-7 px-2.5 rounded-full glass-btn-soft text-xs font-semibold transition" onClick={() => set({ categoryId: '' })}>Any budget</button>}
          </div>
          <CategoryPicker categories={categories} value={filters.categoryId} onChange={(categoryId) => set({ categoryId: categoryId === filters.categoryId ? '' : categoryId })} showBalance={false} />
        </div>
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <p className="eyebrow">Date range</p>
            {(filters.from || filters.to) && <button type="button" className="press h-7 px-2.5 rounded-full glass-btn-soft text-xs font-semibold transition" onClick={() => set({ from: '', to: '' })}>Any time</button>}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {datePresets.map((p) => {
              const active = filters.from === p.from && filters.to === p.to;
              return (
                <Chip key={p.label} active={active} onClick={() => set(active ? { from: '', to: '' } : { from: p.from, to: p.to })} className="h-8 px-3 text-xs">
                  {p.label}
                </Chip>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <Field label="From"><TextInput type="date" value={filters.from} onChange={(e) => set({ from: e.target.value })} /></Field>
            <Field label="To"><TextInput type="date" value={filters.to} onChange={(e) => set({ to: e.target.value })} /></Field>
          </div>
        </div>
        {tags.length > 0 && (
          <div>
            <p className="eyebrow mb-2">Tags (all must match)</p>
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <Chip key={tag} active={filters.tags.includes(tag)} onClick={() => set({ tags: filters.tags.includes(tag) ? filters.tags.filter((t) => t !== tag) : [...filters.tags, tag] })}>#{tag}</Chip>
              ))}
            </div>
          </div>
        )}
        {accounts.length > 0 && (
          <div>
            <p className="eyebrow mb-2">Card / account</p>
            <div className="flex flex-wrap gap-1.5">
              {accounts.map((a) => <Chip key={a} active={filters.account === a} onClick={() => set({ account: filters.account === a ? '' : a })}>{a}</Chip>)}
            </div>
          </div>
        )}
        <Chip active={filters.showSystem} onClick={() => set({ showSystem: !filters.showSystem })}>Show cycle renewals</Chip>
        <Button variant="secondary" className="w-full sm:hidden" onClick={onExport}><Download size={16} /> Export these as CSV</Button>
      </div>
    </Sheet>
  );
}
