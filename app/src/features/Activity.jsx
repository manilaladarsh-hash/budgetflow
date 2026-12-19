import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, X, SlidersHorizontal, Download, Receipt, Upload, CheckSquare, Check, Trash2, Tag, FolderInput, Radar, Repeat, Copy, Plus
} from 'lucide-react';
import { useStoreActions, useStoreDay, useStoreState } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { useFeedback } from '../ui/feedback.jsx';
import { localDayKey, relativeDayLabel, dateFromDayKey, addDays, startOfWeekSunday, shiftMonth, daysInMonth, formatShortDate } from '../lib/dates.js';
import { downloadFile } from '../lib/backup.js';
import { wasmQueryActivity, wasmExportFilteredCsv, wasmDetectPatterns } from '../lib/wasm.js';
import { Card, Chip, EmptyState, Sheet, Button, Field, TextInput, Segmented, IconButton, Badge, cx } from '../ui/primitives.jsx';
import { TxRow, useMoney, useSortedCategories, useCategoryMap, CategoryPicker } from './shared.jsx';

const PAGE = 60;
const emptyFilters = { type: 'all', categoryId: '', account: '', tags: [], from: '', to: '', showSystem: false };

const DayGroup = memo(function DayGroup({ group, index, catMap, money, onSelect, selectMode, selected, onToggle }) {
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
        {group.items.map((t, i) => {
          if (!selectMode) {
            return (
              <TxRow key={t.id} tx={t} category={catMap.get(t.categoryId) || null} money={money} onSelect={onSelect} className={i >= 12 ? 'cv-row' : undefined} />
            );
          }
          const isSystem = t.type === 'system' || (t.categoryId === 'system' && t.type !== 'transfer');
          const checked = !isSystem && selected.has(t.id);
          return (
            <div key={t.id} className={cx('flex items-center', checked && 'bg-[var(--glass-hover)]', i >= 12 && 'cv-row')}>
              <button
                type="button"
                disabled={isSystem}
                onClick={() => onToggle(t.id)}
                aria-label={`${checked ? 'Deselect' : 'Select'} ${t.description || 'entry'}`}
                aria-pressed={checked}
                className="pl-3.5 pr-0.5 py-2.5 self-stretch inline-flex items-center justify-center shrink-0 disabled:opacity-30"
              >
                <span className={cx(
                  'w-5 h-5 rounded-full inline-flex items-center justify-center transition',
                  checked ? 'glass-btn-primary' : 'glass-well border border-[var(--glass-card-border)]'
                )}>
                  {checked && <Check size={12} strokeWidth={2.75} />}
                </span>
              </button>
              <div className="flex-1 min-w-0">
                <TxRow
                  tx={t}
                  category={catMap.get(t.categoryId) || null}
                  money={money}
                  onSelect={isSystem ? undefined : () => onToggle(t.id)}
                  className="pl-2"
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
});

export default function Activity() {
  const state = useStoreState();
  const actions = useStoreActions();
  const dayKey = useStoreDay();
  const dayDate = useMemo(() => dateFromDayKey(dayKey), [dayKey]);
  const nav = useNav();
  const { notify } = useFeedback();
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
  const [scannerOpen, setScannerOpen] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [bulkSheet, setBulkSheet] = useState(null); // 'budget' | 'tag' | null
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

  // Sub-millisecond Rust/WASM duplicate & recurring pattern scan.
  const patterns = useMemo(
    () => wasmDetectPatterns(state, dayDate),
    [state.categories, state.transactions, state.bills, state.subscriptions, state.cycleStartDate, dayDate]
  );
  const patternCount = (patterns.duplicates?.length || 0) + (patterns.recurring?.length || 0);

  const visibleSelectableIds = useMemo(() => {
    const ids = [];
    for (let i = 0; i < groups.length; i += 1) {
      const items = groups[i].items;
      for (let j = 0; j < items.length; j += 1) {
        const t = items[j];
        if (t.type !== 'system' && !(t.categoryId === 'system' && t.type !== 'transfer')) ids.push(t.id);
      }
    }
    return ids;
  }, [groups]);

  const toggleSelectMode = useCallback(() => {
    setSelectMode((v) => {
      if (v) setSelected(new Set());
      return !v;
    });
  }, []);

  const toggleItem = useCallback((id) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const toggleAllVisible = useCallback(() => {
    setSelected((prev) => {
      if (prev.size >= visibleSelectableIds.length && visibleSelectableIds.length > 0) return new Set();
      return new Set(visibleSelectableIds);
    });
  }, [visibleSelectableIds]);

  const bulkDelete = useCallback(() => {
    const ids = [...selected];
    if (!ids.length) return;
    const removed = actions.removeTransactions(ids);
    setSelected(new Set());
    setSelectMode(false);
    notify(`Deleted ${removed.length} ${removed.length === 1 ? 'entry' : 'entries'}`, {
      actionLabel: 'Undo',
      onAction: () => actions.restoreTransactions(removed)
    });
  }, [selected, actions, notify]);

  const bulkSetBudget = useCallback((categoryId) => {
    const ids = [...selected];
    const cat = catMap.get(categoryId);
    if (!ids.length || !cat) return;
    const prev = actions.bulkUpdateTransactions(ids, { categoryId });
    setBulkSheet(null);
    setSelected(new Set());
    setSelectMode(false);
    notify(`Moved ${prev.length} ${prev.length === 1 ? 'entry' : 'entries'} to ${cat.name}`, {
      actionLabel: 'Undo',
      onAction: () => actions.restoreEditedTransactions(prev)
    });
  }, [selected, catMap, actions, notify]);

  const bulkAddTag = useCallback((tag) => {
    const ids = [...selected];
    if (!ids.length || !tag) return;
    const prev = actions.bulkUpdateTransactions(ids, { addTag: tag });
    setBulkSheet(null);
    setSelected(new Set());
    setSelectMode(false);
    notify(`Tagged ${prev.length} ${prev.length === 1 ? 'entry' : 'entries'} with #${tag}`, {
      actionLabel: 'Undo',
      onAction: () => actions.restoreEditedTransactions(prev)
    });
  }, [selected, actions, notify]);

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
    <div className={cx('space-y-3 pt-0.5', selectMode && selected.size > 0 && 'pb-20')}>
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
          <IconButton label={selectMode ? 'Done selecting' : 'Select entries'} size={34} variant={selectMode ? 'soft' : 'secondary'} onClick={toggleSelectMode}>
            <CheckSquare size={15} />
          </IconButton>
          <IconButton label="Scan recurring and duplicates" size={34} variant={patternCount > 0 ? 'soft' : 'secondary'} onClick={() => setScannerOpen(true)} className="relative">
            <Radar size={15} />
            {patternCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-brand-grad text-[9.5px] font-bold tabular leading-none inline-flex items-center justify-center">
                {patternCount}
              </span>
            )}
          </IconButton>
          <IconButton label="Filters" size={34} variant={activeCount > 0 ? 'soft' : 'secondary'} onClick={() => setFilterOpen(true)} className="relative">
            <SlidersHorizontal size={15} />
            {activeCount > 0 && <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-brand-grad text-[10px] font-bold tabular leading-none inline-flex items-center justify-center">{activeCount}</span>}
          </IconButton>
          <IconButton label="Import statements" size={34} variant="secondary" onClick={() => nav.go('import')} onPointerEnter={() => nav.prefetch?.('import')}><Upload size={15} /></IconButton>
          <span className="hidden sm:inline-flex"><IconButton label="Export as CSV" size={34} variant="secondary" onClick={exportCsv}><Download size={15} /></IconButton></span>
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

      {selectMode && (
        <div className="glass-tile rounded-[16px] px-3 py-2 flex items-center justify-between gap-2 anim-fade">
          <span className="text-[12.5px] font-semibold text-ink tabular">
            {selected.size > 0 ? `${selected.size} selected` : 'Tap entries to select'}
          </span>
          <div className="flex items-center gap-1.5">
            {visibleSelectableIds.length > 0 && (
              <button type="button" onClick={toggleAllVisible} className="press h-7 px-2.5 rounded-full glass-btn-secondary text-[12px] font-semibold transition">
                {selected.size >= visibleSelectableIds.length ? 'Clear' : 'Select all'}
              </button>
            )}
            <button type="button" onClick={toggleSelectMode} className="press h-7 px-2.5 rounded-full glass-btn-ghost text-[12px] font-semibold transition">
              Done
            </button>
          </div>
        </div>
      )}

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
          <DayGroup
            key={g.key}
            group={g}
            index={i}
            catMap={catMap}
            money={money}
            onSelect={nav.openTransaction}
            selectMode={selectMode}
            selected={selected}
            onToggle={toggleItem}
          />
        ))}
      </div>

      {totalCount > limit && (
        <Button variant="secondary" className="w-full" onClick={() => setLimit((l) => l + PAGE)}>Show more ({totalCount - limit} left)</Button>
      )}

      {selectMode && selected.size > 0 && (
        <div
          className="fixed bottom-[82px] lg:bottom-5 left-3.5 right-3.5 lg:left-[288px] z-40 pointer-events-none no-print anim-fade"
          role="region"
          aria-label="Bulk actions"
        >
          <div className="mx-auto max-w-[480px] pointer-events-auto glass border border-[var(--glass-card-border)] rounded-full p-1.5 flex items-center justify-between gap-1.5 shadow-lg">
            <span className="pl-3 pr-1 text-[12.5px] font-bold text-ink tabular shrink-0">{selected.size}</span>
            <div className="flex items-center gap-1 min-w-0">
              <button
                type="button"
                onClick={() => setBulkSheet('budget')}
                className="press h-8 px-3 rounded-full glass-btn-secondary text-[12px] font-semibold inline-flex items-center gap-1.5 transition"
              >
                <FolderInput size={13.5} /> Budget
              </button>
              <button
                type="button"
                onClick={() => setBulkSheet('tag')}
                className="press h-8 px-3 rounded-full glass-btn-secondary text-[12px] font-semibold inline-flex items-center gap-1.5 transition"
              >
                <Tag size={13.5} /> Tag
              </button>
              <button
                type="button"
                onClick={bulkDelete}
                className="press h-8 px-3 rounded-full glass-btn-danger-soft text-[12px] font-semibold inline-flex items-center gap-1.5 transition"
              >
                <Trash2 size={13.5} /> Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {bulkSheet === 'budget' && (
        <Sheet open onClose={() => setBulkSheet(null)} title={`Move ${selected.size} to budget`} size="sm">
          <p className="text-xs text-muted mb-3">Expenses in your selection will move to the chosen budget and update balances automatically.</p>
          <CategoryPicker categories={categories} value="" onChange={bulkSetBudget} showBalance={false} />
        </Sheet>
      )}

      {bulkSheet === 'tag' && (
        <Sheet open onClose={() => setBulkSheet(null)} title={`Add tag to ${selected.size} entries`} size="sm">
          <div className="flex flex-wrap gap-2">
            {state.tags.map((tag) => (
              <Chip key={tag} onClick={() => bulkAddTag(tag)}>#{tag}</Chip>
            ))}
          </div>
        </Sheet>
      )}

      {scannerOpen && (
        <PatternScannerSheet
          open={scannerOpen}
          onClose={() => setScannerOpen(false)}
          patterns={patterns}
          money={money}
          onDeleteDup={(dup) => {
            const removed = actions.deleteTransaction(dup.idA);
            if (!removed) return;
            notify(`Removed duplicate ${dup.description}`, {
              actionLabel: 'Undo',
              onAction: () => actions.restoreTransaction(removed)
            });
          }}
          onTrackRecurring={(rec) => {
            if (rec.cadence === 'biweekly') {
              actions.schedules.add({
                name: rec.name,
                type: 'expense',
                amount: rec.amount,
                categoryId: rec.categoryId || state.categories[0]?.id || '',
                frequency: 'biweekly',
                nextRun: rec.nextEstimatedDay,
                autoPost: false,
                active: true,
                tags: ['bills']
              });
              notify(`Added ${rec.name} to Schedules`);
            } else {
              actions.subscriptions.add({
                name: rec.name,
                amount: rec.amount,
                frequency: rec.cadence === 'weekly' ? 'weekly' : 'monthly',
                nextDue: rec.nextEstimatedDay,
                categoryId: rec.categoryId || '',
                icon: 'repeat',
                active: true
              });
              notify(`Now tracking ${rec.name} in Subscriptions`);
            }
          }}
        />
      )}

      {filterOpen && (
        <FilterSheet open={filterOpen} onClose={closeFilter} filters={filters} setFilters={setFilters} categories={categories} tags={state.tags} accounts={accounts} dayDate={dayDate} onExport={exportCsv} onImport={() => { closeFilter(); nav.go('import'); }} />
      )}
    </div>
  );
}

function PatternScannerSheet({ open, onClose, patterns, money, onDeleteDup, onTrackRecurring }) {
  const dups = patterns.duplicates || [];
  const recs = patterns.recurring || [];
  return (
    <Sheet open={open} onClose={onClose} title="Smart pattern scan">
      <div className="space-y-5">
        <div>
          <div className="flex items-center justify-between mb-2">
            <p className="eyebrow inline-flex items-center gap-1.5"><Copy size={12} /> Possible duplicates</p>
            <Badge tone={dups.length ? 'warn' : 'good'}>{dups.length}</Badge>
          </div>
          {dups.length === 0 ? (
            <p className="text-xs text-muted rounded-2xl glass-tile px-3.5 py-3">No duplicate charges spotted within 48 hours.</p>
          ) : (
            <div className="glass-tile rounded-[18px] divide-y divide-[var(--glass-divider)] overflow-hidden">
              {dups.map((d) => (
                <div key={`${d.idA}-${d.idB}`} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-semibold text-ink truncate">{d.description}</p>
                    <p className="text-[11.5px] text-muted tabular">
                      {money(d.amount)} · {formatShortDate(`${d.dayA}T12:00:00`)} &amp; {formatShortDate(`${d.dayB}T12:00:00`)} ({d.hoursApart < 1 ? '<1h' : `${Math.round(d.hoursApart)}h`} apart)
                    </p>
                  </div>
                  <Button size="sm" variant="danger-soft" onClick={() => onDeleteDup(d)}>Remove</Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <p className="eyebrow inline-flex items-center gap-1.5"><Repeat size={12} /> Detected recurring charges</p>
            <Badge tone="neutral">{recs.length}</Badge>
          </div>
          {recs.length === 0 ? (
            <p className="text-xs text-muted rounded-2xl glass-tile px-3.5 py-3">No untracked weekly, biweekly, or monthly recurring charges found.</p>
          ) : (
            <div className="glass-tile rounded-[18px] divide-y divide-[var(--glass-divider)] overflow-hidden">
              {recs.map((r) => (
                <div key={r.key} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-semibold text-ink truncate">{r.name}</p>
                    <p className="text-[11.5px] text-muted tabular">
                      {money(r.amount)} / {r.cadence} · {r.occurrences}× seen (~{money(Math.round(r.estimatedMonthly))}/mo)
                    </p>
                  </div>
                  <Button size="sm" variant="soft" onClick={() => onTrackRecurring(r)}><Plus size={13.5} /> Track</Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Sheet>
  );
}

function FilterSheet({ open, onClose, filters, setFilters, categories, tags, accounts, dayDate, onExport, onImport }) {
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
        <div className="grid grid-cols-2 gap-2 sm:hidden">
          <Button variant="secondary" onClick={onImport}><Upload size={15} /> Import</Button>
          <Button variant="secondary" onClick={onExport}><Download size={15} /> Export CSV</Button>
        </div>
      </div>
    </Sheet>
  );
}
