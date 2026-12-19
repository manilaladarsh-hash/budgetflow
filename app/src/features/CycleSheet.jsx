import { useMemo } from 'react';
import { RefreshCw } from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { cycleEndFor, rolloverPreview, ROLLOVER_CAP } from '../lib/cycle.js';
import { formatCountdown, formatDay } from '../lib/dates.js';
import { Sheet, Badge, Eyebrow, cx } from '../ui/primitives.jsx';
import { CategoryBadge, useMoney } from './shared.jsx';

export default function CycleSheet({ open, onClose }) {
  const { state, now } = useStore();
  const money = useMoney();
  const end = cycleEndFor(state.cycleStartDate);
  const start = new Date(state.cycleStartDate);
  const elapsed = Math.min(1, Math.max(0, (now - start) / Math.max(1, end - start)));
  const elapsedPct = Math.round(elapsed * 100);
  const preview = useMemo(() => rolloverPreview(state.categories, state.cycleStartDate), [state.categories, state.cycleStartDate]);
  const projectedTotal = useMemo(() => preview.reduce((s, c) => s + (Number(c.nextBalance) || 0), 0), [preview]);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Cycle ${state.weeksTracked}`}
      subtitle={`${formatDay(start)} — ${formatDay(end)}`}
    >
      {/* Architectural Hero Cycle Card */}
      <div className="hero-card rounded-[22px] p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Eyebrow className="text-hero-muted">Renews in</Eyebrow>
            <p className="font-serif-display text-[32px] font-bold leading-tight text-hero-fg mt-1">
              {formatCountdown(end - now)}
            </p>
          </div>
          <span className="hero-chip rounded-full px-2.5 py-1 font-mono-num text-[11px] font-semibold text-hero-accent shrink-0">
            {elapsedPct}% elapsed
          </span>
        </div>

        <div
          className="relative w-full h-[7px] rounded-full overflow-hidden mt-4"
          style={{ background: 'var(--hero-line)' }}
          role="progressbar"
          aria-valuenow={elapsedPct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Cycle progress"
        >
          <div
            className="h-full rounded-full transition-[width] duration-500 ease-out"
            style={{ width: `${elapsedPct}%`, background: 'var(--hero-accent)' }}
          />
        </div>

        <div className="flex items-center justify-between gap-2 font-mono-num text-[11px] text-hero-muted mt-2.5">
          <span>{formatDay(start)}</span>
          <span>{formatDay(end)} · 12:00 am</span>
        </div>
      </div>

      {/* Rollover Mechanics Note */}
      <div className="rounded-[16px] bg-surface-2/75 border border-line px-4 py-3 mt-4 flex items-start gap-2.5">
        <RefreshCw size={15} className="text-brand shrink-0 mt-0.5" strokeWidth={2.1} aria-hidden="true" />
        <p className="text-[13px] text-muted leading-relaxed">
          Every Sunday at midnight, weekly budgets refill. Up to {Math.round(ROLLOVER_CAP * 100)}% of a budget's unspent money carries over; overspending carries over in full.
          Monthly budgets refill on the first cycle of a new month. Repeating entries are added automatically.
        </p>
      </div>

      {/* Renewal Projection Ledger */}
      <div className="flex items-center justify-between gap-2 mt-6 mb-2.5 px-0.5">
        <Eyebrow>At the next renewal</Eyebrow>
        {preview.length > 0 && (
          <span className="font-mono-num text-[11.5px] font-medium text-muted">
            Total {money(projectedTotal)}
          </span>
        )}
      </div>

      <div className="rounded-[20px] bg-surface border border-line shadow-card divide-y divide-[var(--border)] overflow-hidden">
        {preview.map((c) => {
          const rolloverTone = c.rollover > 0 ? 'good' : c.rollover < 0 ? 'bad' : 'neutral';
          return (
            <div key={c.id} className="flex items-center gap-3 px-4 py-3">
              <CategoryBadge category={c} size={36} iconSize={17} />
              <div className="flex-1 min-w-0">
                <p className="text-[14.5px] font-medium tracking-[-0.01em] text-ink truncate">{c.name}</p>
                <div className="mt-1 flex items-center gap-1.5">
                  {c.resets ? (
                    <Badge tone={rolloverTone} mono className="h-[22px] px-2 text-[10.5px]">
                      Rollover {money(c.rollover, { signed: true })}
                    </Badge>
                  ) : (
                    <Badge tone="neutral" mono className="h-[22px] px-2 text-[10.5px]">
                      Not renewing this time
                    </Badge>
                  )}
                </div>
              </div>
              <div className="text-right shrink-0">
                <p className={cx('num text-[15px] font-bold', c.nextBalance < 0 ? 'text-danger' : 'text-ink')}>
                  {money(c.nextBalance)}
                </p>
                <p className="font-mono-num text-[11px] text-subtle mt-0.5">now {money(c.balance)}</p>
              </div>
            </div>
          );
        })}
      </div>
    </Sheet>
  );
}

