import { useState } from 'react';
import { Wallet, ArrowRight, X, Upload, RotateCcw } from 'lucide-react';
import { useStoreActions, useStoreState } from '../state/store.jsx';
import { useFeedback } from '../ui/feedback.jsx';
import { CURRENCIES, formatMoney, parseAmount, roundMoney } from '../lib/money.js';
import { parseBackup } from '../lib/backup.js';
import { Button, TextInput, Chip, MoneyInput, cx } from '../ui/primitives.jsx';
import { tintFor } from '../ui/icons.jsx';
import { CategoryBadge } from './shared.jsx';

export default function Onboarding() {
  const state = useStoreState();
  const actions = useStoreActions();
  const { notify, ask } = useFeedback();
  const [step, setStep] = useState(0);
  const [name, setName] = useState(state.prefs.name);
  const [currency, setCurrency] = useState(state.prefs.currency || '$');
  const [budgets, setBudgets] = useState(() => state.categories.map((c) => ({ ...c, draft: String(c.limit) })));
  const hasHistory = state.transactions.length > 0;
  const lastStep = hasHistory ? 1 : 2;
  const activeBudgets = budgets.filter((b) => !b.removed);
  const removedCount = budgets.length - activeBudgets.length;
  const weeklyTotal = activeBudgets.filter((b) => b.frequency !== 'monthly').reduce((s, b) => s + (parseAmount(b.draft) || 0), 0);
  const monthlyTotal = activeBudgets.filter((b) => b.frequency === 'monthly').reduce((s, b) => s + (parseAmount(b.draft) || 0), 0);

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
    <div className="min-h-dvh flex flex-col items-center justify-center px-4 py-8">
      <div className="w-full max-w-md">
        <div className="flex flex-col items-center mb-7">
          <div className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-full glass-pill">
            <div className="flex gap-1.5 items-center" aria-hidden="true">
              {Array.from({ length: lastStep + 1 }, (_, i) => (
                <span
                  key={i}
                  className={cx(
                    'h-1.5 rounded-full transition-all',
                    i === step ? 'w-7 bg-brand shadow-[0_0_8px_rgba(37,99,235,0.45)]' : i < step ? 'w-3 bg-brand/45' : 'w-3 bg-[var(--glass-handle)]'
                  )}
                />
              ))}
            </div>
            <span className="text-xs font-semibold text-muted tabular">Step {step + 1} of {lastStep + 1}</span>
          </div>
        </div>

        {step === 0 && (
          <div className="bg-hero hero-shine rounded-[30px] p-5 sm:p-7 text-center anim-pop">
            <div className="w-20 h-20 rounded-[26px] p-1.5 glass-ring-well inline-flex items-center justify-center">
              <div className="w-full h-full rounded-[20px] bg-brand-grad inline-flex items-center justify-center"><Wallet size={30} /></div>
            </div>
            <h1 className="font-display text-3xl font-extrabold tracking-[-0.03em] text-hero-fg mt-5">BudgetFlow</h1>
            <p className="text-hero-muted mt-2 text-[14.5px] leading-relaxed">Simple weekly budgets that refill every Sunday, with rollover, goals and bills in one place.</p>
            <div className="flex flex-wrap justify-center gap-1.5 mt-4" aria-hidden="true">
              {['Weekly rollover', 'Goals & bills', 'Private on-device'].map((item) => (
                <span key={item} className="h-6 px-2.5 rounded-full hero-chip text-[11px] font-semibold inline-flex items-center">{item}</span>
              ))}
            </div>
            <div className="mt-6 text-left">
              <label className="block text-[13px] font-medium text-hero-muted mb-1.5" htmlFor="ob-name">What should we call you?</label>
              <TextInput id="ob-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name (optional)" autoFocus onKeyDown={(e) => { if (e.key === 'Enter') setStep(1); }} />
            </div>
            <Button size="lg" className="w-full mt-4" onClick={() => setStep(1)}>Continue <ArrowRight size={18} /></Button>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-sm font-medium">
              <label className="press inline-flex items-center gap-1.5 cursor-pointer h-9 px-3.5 rounded-full glass-chip transition">
                <Upload size={15} /> Restore from a backup file
                <input type="file" accept="application/json,.json" hidden onChange={restore} />
              </label>
              <button type="button" onClick={finish} className="press h-9 px-3.5 rounded-full glass-btn-ghost transition">Skip setup</button>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="bg-hero hero-shine rounded-[30px] p-5 sm:p-7 anim-pop">
            <h1 className="font-display text-2xl font-extrabold tracking-[-0.03em] text-hero-fg text-center">Your currency</h1>
            <p className="text-hero-muted mt-1.5 text-center text-[14.5px]">Used for every amount in the app. You can change it later.</p>
            <div className="glass-stage rounded-[22px] p-3.5 mt-6 text-center" style={{ '--stage-tint': 'var(--brand)' }}>
              <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">Preview</p>
              <p className="num text-[30px] font-extrabold text-ink mt-1 leading-none">{formatMoney(125, currency)}</p>
              <div className="grid grid-cols-5 gap-2 mt-4" role="radiogroup" aria-label="Currency">
                {CURRENCIES.map((c) => (
                  <Chip key={c} role="radio" aria-checked={currency === c} active={currency === c} onClick={() => setCurrency(c)} className="h-12 justify-center text-base font-semibold rounded-2xl">{c}</Chip>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 mt-7">
              <Button variant="secondary" size="lg" onClick={() => setStep(0)}>Back</Button>
              <Button size="lg" onClick={() => (lastStep === 1 ? finish() : setStep(2))}>{lastStep === 1 ? 'Start' : 'Continue'}</Button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="bg-hero hero-shine rounded-[30px] p-4 sm:p-6 anim-pop">
            <h1 className="font-display text-2xl font-extrabold tracking-[-0.03em] text-hero-fg text-center">Starter budgets</h1>
            <p className="text-hero-muted mt-1.5 text-center text-[14px]">Adjust the amounts or remove what you don't need. You can add more any time.</p>
            <div className="mt-5 space-y-2.5">
              {activeBudgets.map((b) => (
                <div
                  key={b.id}
                  className="glass-envelope flex items-center gap-2 rounded-2xl p-2 pl-2.5"
                  style={{ '--env-tint': tintFor(b) }}
                >
                  <CategoryBadge category={b} size={32} iconSize={16} />
                  <div className="flex-1 min-w-0">
                    <p className="text-[14.5px] font-semibold text-ink leading-tight whitespace-nowrap">{b.name}</p>
                    <p className="text-[11.5px] text-muted">{b.frequency}</p>
                  </div>
                  <MoneyInput
                    symbol={currency}
                    value={b.draft}
                    onChange={(e) => setBudgets((list) => list.map((x) => (x.id === b.id ? { ...x, draft: e.target.value } : x)))}
                    className="w-24 shrink-0"
                    inputClassName="h-10 pr-2.5"
                    aria-label={`${b.name} budget`}
                  />
                  <button type="button" aria-label={`Remove ${b.name}`} onClick={() => setBudgets((list) => list.map((x) => (x.id === b.id ? { ...x, removed: true } : x)))} className="press w-8 h-8 rounded-full inline-flex items-center justify-center text-subtle hover:text-danger hover:bg-danger-soft transition shrink-0"><X size={17} /></button>
                </div>
              ))}
            </div>
            <div className="mt-3.5 flex items-center justify-between gap-2 px-1 text-xs text-hero-muted tabular">
              <span className="font-medium">
                {[
                  weeklyTotal > 0 ? `${formatMoney(roundMoney(weeklyTotal), currency)}/wk` : null,
                  monthlyTotal > 0 ? `${formatMoney(roundMoney(monthlyTotal), currency)}/mo` : null
                ].filter(Boolean).join(' · ') || 'You can add budgets anytime'}
              </span>
              {removedCount > 0 && (
                <button
                  type="button"
                  onClick={() => setBudgets((list) => list.map((x) => ({ ...x, removed: false })))}
                  className="press h-7 px-2.5 rounded-full glass-btn-soft inline-flex items-center gap-1 font-semibold transition"
                >
                  <RotateCcw size={12} /> Restore removed ({removedCount})
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 mt-6">
              <Button variant="secondary" size="lg" onClick={() => setStep(1)}>Back</Button>
              <Button size="lg" onClick={finish}>Start budgeting</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
