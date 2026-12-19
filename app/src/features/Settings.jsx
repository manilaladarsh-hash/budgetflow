import { useEffect, useRef, useState } from 'react';
import {
  Plus, ChevronUp, ChevronDown, Pencil, Download, Upload, FileSpreadsheet, Printer, Trash2,
  Eye, EyeOff, X, Sun, Moon, Monitor, ExternalLink, Check, Sparkles, ShieldAlert
} from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { useFeedback } from '../ui/feedback.jsx';
import { CURRENCIES, parseAmount, roundMoney } from '../lib/money.js';
import { GEMINI_MODELS, THEME_PALETTES, getPalette } from '../lib/storage.js';
import { createBackup, parseBackup, transactionsToCsv, downloadFile } from '../lib/backup.js';
import { localDayKey } from '../lib/dates.js';
import {
  Card, SectionHeader, Field, TextInput, MoneyInput, Segmented, Toggle, Button, Chip, IconButton, Badge, cx
} from '../ui/primitives.jsx';
import { CategoryBadge, useMoney, useSortedCategories } from './shared.jsx';
import CategoryEditor from './CategoryEditor.jsx';
import { ImportSection, ApplePaySection } from './SettingsExtras.jsx';

const SYNC_TEXT = {
  synced: 'Backed up to the cloud for this browser.',
  connecting: 'Connecting…',
  offline: 'Offline right now. Everything is saved on this device and syncs when you reconnect.',
  error: 'The last cloud save failed. Your data is still saved on this device.',
  off: 'Data stays only on this device.'
};

const SYNC_BADGE = {
  synced: { label: 'Synced', tone: 'good' },
  connecting: { label: 'Syncing', tone: 'info' },
  offline: { label: 'Offline', tone: 'warn' },
  error: { label: 'Sync error', tone: 'bad' },
  off: { label: 'Local only', tone: 'neutral' }
};

function useResolvedDark(themePref) {
  const [systemDark, setSystemDark] = useState(() => (
    typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches
  ));
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return undefined;
    const onChange = (e) => setSystemDark(e.matches);
    setSystemDark(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  return themePref === 'dark' || (themePref === 'system' && systemDark);
}

export default function Settings() {
  const { state, actions, syncStatus } = useStore();
  const nav = useNav();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const categories = useSortedCategories();
  const [editing, setEditing] = useState(undefined);
  const [showKey, setShowKey] = useState(false);
  const [keyDraft, setKeyDraft] = useState(state.prefs.geminiKey);
  const [tagDraft, setTagDraft] = useState('');
  const [limits, setLimits] = useState({
    daily: state.prefs.dailyLimit ? String(state.prefs.dailyLimit) : '',
    alert: state.prefs.alertThreshold ? String(state.prefs.alertThreshold) : ''
  });
  const fileRef = useRef(null);
  const isDark = useResolvedDark(state.prefs.theme);
  const activePalette = getPalette(state.prefs.palette);
  const syncBadge = SYNC_BADGE[syncStatus] || SYNC_BADGE.off;
  const monogram = (state.prefs.name.trim()[0] || 'B').toUpperCase();

  const saveLimits = () => {
    const daily = limits.daily.trim() ? parseAmount(limits.daily) : 0;
    const alert = limits.alert.trim() ? parseAmount(limits.alert) : 0;
    if (!Number.isFinite(daily) || daily < 0 || !Number.isFinite(alert) || alert < 0) {
      notify('Limits must be positive numbers', { tone: 'bad' });
      return;
    }
    actions.setPrefs({ dailyLimit: roundMoney(daily), alertThreshold: roundMoney(alert) });
    notify('Limits saved');
  };

  const addTag = () => {
    const tag = tagDraft.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, '-');
    if (!tag || state.tags.includes(tag)) { setTagDraft(''); return; }
    actions.setTags([...state.tags, tag]);
    setTagDraft('');
  };

  const backup = () => {
    downloadFile(`budgetflow-backup-${localDayKey()}.json`, JSON.stringify(createBackup(state), null, 2), 'application/json');
    notify('Backup downloaded');
  };

  const restore = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const restored = parseBackup(text, state);
      const ok = await ask({
        title: 'Restore this backup?',
        message: `This replaces what's in the app now with ${restored.transactions.length} entries and ${restored.categories.length} budgets from the file. Download a backup of the current data first if you might need it.`,
        confirmLabel: 'Restore',
        destructive: true
      });
      if (!ok) return;
      actions.restoreBackup(restored);
      notify('Backup restored');
      nav.go('home');
    } catch (err) {
      notify(err.message || 'That backup could not be read', { tone: 'bad' });
    }
  };

  const reset = async () => {
    const ok = await ask({
      title: 'Erase everything?',
      message: 'All budgets, entries, goals, bills and settings on this device are deleted, and the cloud copy is cleared. This cannot be undone.',
      confirmLabel: 'Erase all data',
      destructive: true,
      typeToConfirm: 'ERASE'
    });
    if (!ok) return;
    actions.resetAll();
    nav.go('home');
  };

  return (
    <div className="space-y-7 pt-2">
      {/* Band 1: Profile + Theme Studio */}
      <div className="grid grid-cols-1 lg:grid-cols-2 lg:items-start gap-6">
        <section className="min-w-0">
          <SectionHeader eyebrow="Identity" title="Profile" />
          <Card className="p-5 space-y-5">
            <div className="flex items-center gap-3.5 pb-4 border-b border-line">
              <span
                className="w-11 h-11 rounded-[14px] bg-brand-soft text-brand-strong border border-brand/20 font-serif-display text-[20px] font-semibold inline-flex items-center justify-center shrink-0"
                aria-hidden="true"
              >
                {monogram}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-display text-[15.5px] font-bold tracking-[-0.015em] text-ink truncate">
                  {state.prefs.name.trim() || 'Personal ledger'}
                </p>
                <p className="font-mono-num text-[11.5px] text-subtle mt-0.5 truncate">
                  {categories.length} {categories.length === 1 ? 'budget' : 'budgets'} · {state.transactions.length} {state.transactions.length === 1 ? 'entry' : 'entries'}
                </p>
              </div>
              <Badge mono>{state.prefs.currency}</Badge>
            </div>

            <Field label="Your name" hint="Used in greetings and to skip e-transfers to yourself.">
              <TextInput
                value={state.prefs.name}
                onChange={(e) => actions.setPrefs({ name: e.target.value.slice(0, 30) })}
                placeholder="Optional"
              />
            </Field>

            <div>
              <p className="text-[12.5px] font-medium tracking-[-0.005em] text-muted mb-2">Currency</p>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Currency">
                {CURRENCIES.map((c) => (
                  <Chip
                    key={c}
                    role="radio"
                    aria-checked={state.prefs.currency === c}
                    active={state.prefs.currency === c}
                    onClick={() => actions.setPrefs({ currency: c })}
                    className="min-w-12 justify-center font-mono-num"
                  >
                    {c}
                  </Chip>
                ))}
              </div>
            </div>
          </Card>
        </section>

        <section className="min-w-0">
          <SectionHeader
            eyebrow="Theme studio"
            title="Appearance"
            action={<Badge tone="brand" mono>{activePalette.name}</Badge>}
          />
          <Card elevated className="p-5 space-y-5">
            <div>
              <p className="text-[12.5px] font-medium tracking-[-0.005em] text-muted mb-2">Mode</p>
              <Segmented
                ariaLabel="Theme"
                value={state.prefs.theme}
                onChange={(theme) => actions.setPrefs({ theme })}
                options={[
                  { value: 'system', label: 'Auto', icon: <Monitor size={15} /> },
                  { value: 'light', label: 'Light', icon: <Sun size={15} /> },
                  { value: 'dark', label: 'Dark', icon: <Moon size={15} /> }
                ]}
              />
            </div>

            <div className="pt-4 border-t border-line">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <p className="text-[12.5px] font-medium tracking-[-0.005em] text-muted">Colour palette</p>
                <span className="font-mono-num text-[11px] text-subtle">
                  {isDark ? 'Dark finish' : 'Light finish'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5" role="radiogroup" aria-label="Colour palette">
                {THEME_PALETTES.map((p, idx) => {
                  const active = activePalette.id === p.id;
                  const sw = p.swatches[isDark ? 'dark' : 'light'];
                  const isSpan = idx === THEME_PALETTES.length - 1 && THEME_PALETTES.length % 2 === 1;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => actions.setPrefs({ palette: p.id })}
                      className={cx(
                        'press group text-left rounded-[16px] border p-3 transition min-w-0',
                        isSpan ? 'sm:col-span-2 flex items-center gap-3' : 'flex items-center gap-3 sm:flex-col sm:items-stretch sm:gap-2.5',
                        active
                          ? 'border-brand bg-brand-soft/65 shadow-card ring-1 ring-brand/20'
                          : 'border-line bg-surface-2/55 hover:bg-surface-2 hover:border-line-strong'
                      )}
                    >
                      <div className={cx('flex items-center justify-between gap-2 shrink-0', !isSpan && 'sm:w-full')}>
                        <span
                          className="inline-flex h-7 w-[78px] rounded-[9px] overflow-hidden border border-line-strong shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                          aria-hidden="true"
                        >
                          <span className="flex-1 h-full" style={{ background: sw.bg }} />
                          <span className="flex-[1.35] h-full border-x border-black/10" style={{ background: sw.hero }} />
                          <span className="flex-1 h-full" style={{ background: sw.brand }} />
                        </span>
                        {!isSpan && (
                          <span
                            className={cx(
                              'hidden sm:inline-flex w-5 h-5 rounded-full items-center justify-center shrink-0 transition',
                              active ? 'bg-brand text-brand-fg' : 'border border-line-strong bg-surface'
                            )}
                            aria-hidden="true"
                          >
                            {active && <Check size={12} strokeWidth={3} />}
                          </span>
                        )}
                      </div>

                      <div className="flex-1 min-w-0">
                        <span className="block text-[13.5px] font-semibold tracking-[-0.01em] text-ink leading-tight truncate">
                          {p.name}
                        </span>
                        <span className="block text-[11.5px] text-muted leading-snug mt-0.5 truncate">
                          {p.tagline}
                        </span>
                      </div>

                      <span
                        className={cx(
                          'w-5 h-5 rounded-full inline-flex items-center justify-center shrink-0 transition',
                          !isSpan && 'sm:hidden',
                          active ? 'bg-brand text-brand-fg' : 'border border-line-strong bg-surface'
                        )}
                        aria-hidden="true"
                      >
                        {active && <Check size={12} strokeWidth={3} />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </Card>
        </section>
      </div>

      {/* Band 2: Budgets + (Spending guards & Tags) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 lg:items-start gap-6">
        <section id="categories" className="min-w-0">
          <SectionHeader
            eyebrow="Envelopes"
            title="Budgets"
            action={(
              <Button size="sm" variant="soft" onClick={() => setEditing(null)}>
                <Plus size={15} /> New
              </Button>
            )}
          />
          <Card className="divide-y divide-[var(--border)] overflow-hidden">
            {categories.map((c, i) => (
              <div key={c.id} className="flex items-center gap-2.5 pl-4 pr-2.5 py-2.5 min-h-[64px] hover:bg-surface-2/60 transition">
                <CategoryBadge category={c} size={38} iconSize={18} />
                <button type="button" onClick={() => setEditing(c)} className="flex-1 min-w-0 text-left px-1">
                  <span className="flex items-center gap-1.5">
                    <span className="text-[15px] font-medium tracking-[-0.01em] text-ink truncate">{c.name}</span>
                    {c.pinned && (
                      <span className="font-mono-num text-[10px] font-semibold uppercase tracking-[0.06em] px-1.5 py-0.5 rounded-md bg-brand-soft text-brand-strong shrink-0">
                        Pinned
                      </span>
                    )}
                  </span>
                  <span className="flex items-center gap-1.5 mt-1">
                    <span className="font-mono-num text-[12.5px] font-medium text-muted">{money(c.limit)}</span>
                    <span className="font-mono-num text-[10.5px] uppercase tracking-[0.04em] px-1.5 py-0.5 rounded-md bg-surface-2 border border-line text-subtle">
                      {c.frequency}
                    </span>
                  </span>
                </button>
                <div className="flex items-center gap-0.5 shrink-0">
                  <IconButton
                    label={`Move ${c.name} up`}
                    size={34}
                    disabled={i === 0 || c.pinned}
                    onClick={() => actions.moveCategory(c.id, -1)}
                    className="disabled:opacity-25"
                  >
                    <ChevronUp size={17} />
                  </IconButton>
                  <IconButton
                    label={`Move ${c.name} down`}
                    size={34}
                    disabled={i === categories.length - 1 || c.pinned}
                    onClick={() => actions.moveCategory(c.id, 1)}
                    className="disabled:opacity-25"
                  >
                    <ChevronDown size={17} />
                  </IconButton>
                  <IconButton label={`Edit ${c.name}`} size={34} onClick={() => setEditing(c)}>
                    <Pencil size={15} />
                  </IconButton>
                </div>
              </div>
            ))}
            {categories.length === 0 && <p className="px-5 py-5 text-sm text-muted">No budgets yet.</p>}
          </Card>
          <p className="text-xs text-subtle px-1 mt-2.5 leading-relaxed">
            Weekly budgets refill every Sunday; monthly ones on the first cycle of each month.{' '}
            <button
              type="button"
              className="font-medium text-ink underline decoration-line-strong underline-offset-2 hover:text-brand transition"
              onClick={nav.openCycle}
            >
              How cycles work
            </button>
          </p>
        </section>

        <div className="space-y-6 min-w-0">
          <section className="min-w-0">
            <SectionHeader eyebrow="Guardrails" title="Spending guards" />
            <Card className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <Field label="Daily limit" hint="Warns before you go over">
                  <MoneyInput
                    symbol={money.symbol}
                    value={limits.daily}
                    onChange={(e) => setLimits((l) => ({ ...l, daily: e.target.value }))}
                    placeholder="Off"
                  />
                </Field>
                <Field label="Large expense alert" hint="Asks to confirm above this">
                  <MoneyInput
                    symbol={money.symbol}
                    value={limits.alert}
                    onChange={(e) => setLimits((l) => ({ ...l, alert: e.target.value }))}
                    placeholder="Off"
                  />
                </Field>
              </div>
              <div className="flex items-center justify-between gap-3 pt-1">
                <p className="text-xs text-subtle">Leave blank to turn a guard off.</p>
                <Button variant="secondary" size="sm" onClick={saveLimits}>Save limits</Button>
              </div>
            </Card>
          </section>

          <section className="min-w-0">
            <SectionHeader
              eyebrow="Labels"
              title="Tags"
              action={<Badge mono>{state.tags.length}</Badge>}
            />
            <Card className="p-5 space-y-4">
              {state.tags.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {state.tags.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center h-8 pl-3 pr-1 rounded-full bg-surface-2/85 border border-line text-[13px] font-medium text-ink"
                    >
                      <span className="text-subtle mr-0.5">#</span>{t}
                      <button
                        type="button"
                        aria-label={`Remove tag ${t}`}
                        onClick={() => actions.setTags(state.tags.filter((x) => x !== t))}
                        className="w-6 h-6 ml-1 rounded-full inline-flex items-center justify-center text-subtle hover:text-danger hover:bg-danger-soft transition"
                      >
                        <X size={13} />
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted">No tags yet. Add a few to group entries across budgets.</p>
              )}
              <div className="flex gap-2">
                <TextInput
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }}
                  placeholder="New tag"
                  aria-label="New tag"
                />
                <Button variant="secondary" onClick={addTag}>Add</Button>
              </div>
            </Card>
          </section>
        </div>
      </div>

      {/* Band 3: AI Assistant + Sync & Data */}
      <div className="grid grid-cols-1 lg:grid-cols-2 lg:items-start gap-6">
        <section className="min-w-0">
          <SectionHeader
            eyebrow="Intelligence"
            title="AI assistant (optional)"
            action={state.prefs.geminiKey ? <Badge tone="good" mono>Connected</Badge> : <Badge mono>Optional</Badge>}
          />
          <Card className="p-5 space-y-4">
            <div className="flex gap-3">
              <span className="w-10 h-10 rounded-[13px] bg-brand-soft text-brand-strong border border-brand/20 flex items-center justify-center shrink-0" aria-hidden="true">
                <Sparkles size={18} />
              </span>
              <p className="text-[13.5px] text-muted leading-relaxed">
                Gemini can read receipts, turn a sentence into an entry, and answer questions about your spending. Your key stays in this browser and is only sent to Google.
              </p>
            </div>

            <Field label="Gemini API key">
              <div className="flex gap-2">
                <div className="relative flex-1 min-w-0">
                  <TextInput
                    type={showKey ? 'text' : 'password'}
                    value={keyDraft}
                    onChange={(e) => setKeyDraft(e.target.value)}
                    placeholder="Paste your key"
                    autoComplete="off"
                    spellCheck={false}
                    className="pr-11 font-mono text-[14px]"
                  />
                  <button
                    type="button"
                    aria-label={showKey ? 'Hide key' : 'Show key'}
                    onClick={() => setShowKey((s) => !s)}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full inline-flex items-center justify-center text-subtle hover:text-ink transition"
                  >
                    {showKey ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
                <Button
                  variant="secondary"
                  onClick={() => {
                    actions.setPrefs({ geminiKey: keyDraft.trim() });
                    notify(keyDraft.trim() ? 'Key saved' : 'Key removed');
                  }}
                  disabled={keyDraft.trim() === state.prefs.geminiKey}
                >
                  Save
                </Button>
              </div>
            </Field>

            <a
              href="https://aistudio.google.com/app/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-brand hover:text-brand-strong transition"
            >
              Get a free key <ExternalLink size={14} />
            </a>

            <div className="pt-3 border-t border-line">
              <p className="text-[12.5px] font-medium tracking-[-0.005em] text-muted mb-2">Model</p>
              <div className="grid gap-2" role="radiogroup" aria-label="Model">
                {GEMINI_MODELS.map((m) => {
                  const active = state.prefs.aiModel === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => actions.setPrefs({ aiModel: m.id })}
                      className={cx(
                        'press flex items-center justify-between gap-2 min-h-12 px-3.5 py-2.5 rounded-[14px] border text-left transition',
                        active
                          ? 'border-brand bg-brand-soft/65 shadow-card'
                          : 'border-line bg-surface-2/50 hover:bg-surface-2 hover:border-line-strong'
                      )}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={cx(
                            'w-4 h-4 rounded-full inline-flex items-center justify-center shrink-0 border transition',
                            active ? 'bg-brand border-brand text-brand-fg' : 'border-line-strong bg-surface'
                          )}
                          aria-hidden="true"
                        >
                          {active && <Check size={10} strokeWidth={3} />}
                        </span>
                        <span className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink truncate">{m.label}</span>
                      </span>
                      <span className="font-mono-num text-[11.5px] text-muted shrink-0">{m.note}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </Card>
        </section>

        <section className="min-w-0">
          <SectionHeader
            eyebrow="Backup & export"
            title="Sync & data"
            action={<Badge tone={syncBadge.tone} mono>{syncBadge.label}</Badge>}
          />
          <Card className="p-5 space-y-4">
            <Toggle
              checked={state.prefs.cloudSync}
              onChange={(cloudSync) => actions.setPrefs({ cloudSync })}
              label="Cloud backup"
              description={SYNC_TEXT[syncStatus] || SYNC_TEXT.off}
            />
            <div className="rounded-[14px] bg-surface-2/80 border border-line px-3.5 py-2.5 text-[12.5px] text-muted leading-relaxed">
              Cloud backup uses an anonymous account tied to this browser. To move to another device, download a backup and restore it there.
            </div>
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <Button variant="secondary" onClick={backup}><Download size={16} /> Backup</Button>
              <Button variant="secondary" onClick={() => fileRef.current?.click()}><Upload size={16} /> Restore</Button>
              <Button
                variant="secondary"
                onClick={() => downloadFile(`budgetflow-${localDayKey()}.csv`, transactionsToCsv(state.transactions), 'text/csv;charset=utf-8')}
              >
                <FileSpreadsheet size={16} /> Export CSV
              </Button>
              <Button variant="secondary" onClick={() => window.print()}><Printer size={16} /> Print</Button>
            </div>
            <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={restore} />
          </Card>
        </section>
      </div>

      {/* Band 4: Bank Import + Apple Pay */}
      <div className="grid grid-cols-1 lg:grid-cols-2 lg:items-start gap-6">
        <ImportSection />
        <ApplePaySection />
      </div>

      {/* Band 5: Danger Zone */}
      <section>
        <SectionHeader eyebrow="Reset" title="Danger zone" />
        <Card className="p-5 border-danger/20">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <span className="w-10 h-10 rounded-[13px] bg-danger-soft text-danger border border-danger/20 flex items-center justify-center shrink-0" aria-hidden="true">
                <ShieldAlert size={18} />
              </span>
              <div className="min-w-0">
                <p className="text-[15px] font-semibold tracking-[-0.01em] text-ink">Start fresh on this device</p>
                <p className="text-[13px] text-muted mt-0.5 leading-snug">
                  Permanently clears all budgets, entries, goals, bills, rules, and synced cloud data.
                </p>
              </div>
            </div>
            <Button variant="danger-soft" className="w-full sm:w-auto shrink-0" onClick={reset}>
              <Trash2 size={16} /> Erase all data
            </Button>
          </div>
        </Card>
      </section>

      <p className="text-center font-mono-num text-[11.5px] text-subtle pt-1 pb-4">
        BudgetFlow 5.0 · stored locally on this device
      </p>

      <CategoryEditor
        open={editing !== undefined}
        category={editing || null}
        onClose={() => setEditing(undefined)}
        onDeleted={() => setEditing(undefined)}
      />
    </div>
  );
}
