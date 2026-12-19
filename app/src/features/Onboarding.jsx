import { useState } from 'react';
import { ArrowRight, X, Upload } from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { useFeedback } from '../ui/feedback.jsx';
import { CURRENCIES, parseAmount, roundMoney } from '../lib/money.js';
import { parseBackup } from '../lib/backup.js';
import { Button, Card, TextInput, Chip, MoneyInput, cx } from '../ui/primitives.jsx';
import { CategoryBadge } from './shared.jsx';

function LedgerMark() {
  return (
    <span
      className="w-14 h-14 rounded-[16px] bg-brand text-brand-fg shadow-brand border border-white/10 inline-flex items-center justify-center shrink-0"
      aria-hidden="true"
    >
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none">
        <rect x="3" y="4.5" width="18" height="15" rx="3.2" stroke="currentColor" strokeWidth="1.75" />
        <path d="M6.5 16h11" stroke="currentColor" strokeOpacity="0.38" strokeWidth="1.35" strokeLinecap="round" />
        <path d="M6.5 13.4c2.3 0 3.2-3.9 5.6-3.9 1.8 0 2.5-1.5 4.8-1.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="17.2" cy="8" r="1.4" fill="currentColor" />
      </svg>
    </span>
  );
}

export default function Onboarding() {
  const { state, actions } = useStore();
  const { notify, ask } = useFeedback();
  const [step, setStep] = useState(0);
  const [name, setName] = useState(state.prefs.name);
  const [currency, setCurrency] = useState(state.prefs.currency || '$');
  const [budgets, setBudgets] = useState(() => state.categories.map((c) => ({ ...c, draft: String(c.limit) })));
  const hasHistory = state.transactions.length > 0;
  const lastStep = hasHistory ? 1 : 2;
  const totalSteps = lastStep + 1;
  const activeBudgets = budgets.filter((b) => !b.removed);

  const finish = () => {
    if (!hasHistory) {
      const keep = budgets.filter((b) => !b.removed);
      state.categories.forEach((c) => { if (!keep.some((k) => k.id === c.id)) actions.deleteCategory(c.id); });
      keep.forEach((b) => {
        const limit = parseAmount(b.draft);
        if (Number.isFinite(limit) && limit >= 0 && limit !== b.limit) actions.updateCategory(b.id, { limit: roundMoney(limit), balance: roundMoney(limit) });
      });
    }
    actions.setPrefs({ onboarded: true, name: name.trim(), currency });
  };

  const restore = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const restored = parseBackup(await file.text(), state);
      const ok = await ask({ title: 'Restore this backup?', message: `${restored.transactions.length} entries and ${restored.categories.length} budgets will be loaded.`, confirmLabel: 'Restore' });
      if (ok) { actions.restoreBackup(restored); notify('Backup restored'); }
    } catch (err) {
      notify(err.message || 'That file could not be read', { tone: 'bad' });
    }
  };

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center px-4 sm:px-6 py-8 sm:py-12">
      <div className="w-full max-w-[460px]">
        <div className="flex items-center justify-between px-1 mb-4" aria-hidden="true">
          <span className="eyebrow">Step {step + 1} of {totalSteps}</span>
          <div className="flex items-center gap-1.5">
            {Array.from({ length: totalSteps }, (_, i) => (
              <span
                key={i}
                className={cx(
                  'h-[4px] rounded-full transition-all duration-300',
                  i === step ? 'w-8 bg-brand' : i < step ? 'w-3.5 bg-brand/45' : 'w-3.5 bg-surface-3'
                )}
              />
            ))}
          </div>
        </div>

        <Card elevated className="p-5 sm:p-8 rounded-[26px] tactile-grain">
          {step === 0 && (
            <div className="anim-pop">
              <div className="flex flex-col items-center text-center">
                <LedgerMark />
                <p className="eyebrow mt-5">BudgetFlow</p>
                <h1 className="font-serif-display text-[32px] sm:text-[36px] font-semibold text-ink leading-[1.08] mt-2">
                  Know where it goes.
                </h1>
                <p className="text-muted mt-3 text-[14.5px] leading-relaxed max-w-[340px]">
                  Simple weekly budgets that refill every Sunday, with rollover, goals and bills in one calm ledger.
                </p>
              </div>

              <div className="mt-7 text-left">
                <label className="block text-[12.5px] font-medium text-muted mb-1.5" htmlFor="ob-name">
                  What should we call you?
                </label>
                <TextInput
                  id="ob-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name (optional)"
                  autoFocus
                  onKeyDown={(e) => { if (e.key === 'Enter') setStep(1); }}
                />
              </div>

              <Button size="lg" className="w-full mt-4" onClick={() => setStep(1)}>
                Continue <ArrowRight size={17} />
              </Button>

              <div className="mt-6 pt-5 border-t border-line flex justify-center">
                <label className="inline-flex items-center gap-2 text-[13.5px] font-medium text-muted hover:text-ink cursor-pointer h-9 px-3 rounded-[10px] hover:bg-surface-2 transition">
                  <Upload size={14} className="text-brand" /> Restore from a backup file
                  <input type="file" accept="application/json,.json" hidden onChange={restore} />
                </label>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="anim-pop">
              <p className="eyebrow">Currency</p>
              <h1 className="font-serif-display text-[28px] sm:text-[30px] font-semibold text-ink leading-tight mt-1.5">
                Your currency
              </h1>
              <p className="text-muted mt-2 text-[14.5px] leading-relaxed">
                Used for every amount in the app. You can change it later.
              </p>

              <div className="grid grid-cols-5 gap-2 mt-6" role="radiogroup" aria-label="Currency">
                {CURRENCIES.map((c) => (
                  <Chip
                    key={c}
                    role="radio"
                    aria-checked={currency === c}
                    active={currency === c}
                    onClick={() => setCurrency(c)}
                    className="h-12 justify-center px-0 font-mono-num text-[15px] font-semibold rounded-[14px]"
                  >
                    {c}
                  </Chip>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3 mt-7 pt-5 border-t border-line">
                <Button variant="secondary" size="lg" onClick={() => setStep(0)}>Back</Button>
                <Button size="lg" onClick={() => (lastStep === 1 ? finish() : setStep(2))}>
                  {lastStep === 1 ? 'Start' : 'Continue'}
                </Button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="anim-pop">
              <p className="eyebrow">Envelopes</p>
              <h1 className="font-serif-display text-[28px] sm:text-[30px] font-semibold text-ink leading-tight mt-1.5">
                Starter budgets
              </h1>
              <p className="text-muted mt-2 text-[14.5px] leading-relaxed">
                Adjust the amounts or remove what you don't need. You can add more any time.
              </p>

              <div className="mt-6 rounded-[18px] border border-line bg-surface-2/40 divide-y divide-[var(--border)] overflow-hidden">
                {activeBudgets.length === 0 ? (
                  <p className="px-4 py-6 text-center text-sm text-muted">
                    No starter budgets selected — you can create custom envelopes after starting.
                  </p>
                ) : activeBudgets.map((b) => (
                  <div key={b.id} className="flex items-center gap-2.5 sm:gap-3 bg-surface px-3 py-2.5">
                    <CategoryBadge category={b} size={36} iconSize={17} />
                    <div className="flex-1 min-w-0">
                      <p className="text-[14.5px] font-medium text-ink truncate">{b.name}</p>
                      <p className="font-mono-num text-[10.5px] uppercase tracking-[0.06em] text-subtle">{b.frequency}</p>
                    </div>
                    <MoneyInput
                      symbol={currency}
                      value={b.draft}
                      onChange={(e) => setBudgets((list) => list.map((x) => (x.id === b.id ? { ...x, draft: e.target.value } : x)))}
                      className={cx('shrink-0', currency.length > 1 ? 'w-32' : 'w-[104px] sm:w-28')}
                      inputClassName="h-10 text-[14.5px] rounded-[11px] pr-2.5"
                      aria-label={`${b.name} budget`}
                    />
                    <button
                      type="button"
                      aria-label={`Remove ${b.name}`}
                      onClick={() => setBudgets((list) => list.map((x) => (x.id === b.id ? { ...x, removed: true } : x)))}
                      className="press w-9 h-9 rounded-[10px] inline-flex items-center justify-center text-subtle hover:text-danger hover:bg-danger-soft shrink-0 transition"
                    >
                      <X size={16} />
                    </button>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3 mt-7 pt-5 border-t border-line">
                <Button variant="secondary" size="lg" onClick={() => setStep(1)}>Back</Button>
                <Button size="lg" onClick={finish}>Start budgeting</Button>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

