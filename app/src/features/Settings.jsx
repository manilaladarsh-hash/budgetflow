import { Suspense, lazy, useRef, useState } from 'react';
import {
  Plus, ChevronUp, ChevronDown, Pencil, Download, Upload, FileSpreadsheet, Printer, Trash2, Eye, EyeOff, X,
  Sun, Moon, Monitor, ExternalLink, Pin, PinOff, Wallet, ShieldAlert, Tag, Sparkles, Cloud, AlertTriangle
} from 'lucide-react';
import { useStoreActions, useStoreState, useStoreSync } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { useFeedback } from '../ui/feedback.jsx';
import { CURRENCIES, parseAmount, roundMoney } from '../lib/money.js';
import { GEMINI_MODELS } from '../lib/storage.js';
import { createBackup, parseBackup, transactionsToCsv, downloadFile } from '../lib/backup.js';
import { localDayKey } from '../lib/dates.js';
import { Card, Field, TextInput, MoneyInput, Segmented, Toggle, Button, Chip, IconButton, cx } from '../ui/primitives.jsx';
import { CategoryBadge, useMoney, useSortedCategories } from './shared.jsx';
import { ImportSection, ApplePaySection } from './SettingsExtras.jsx';

const loadCategoryEditor = () => import('./CategoryEditor.jsx');
const CategoryEditor = lazy(loadCategoryEditor);

const SYNC_TEXT = {
  synced: 'Backed up to the cloud for this browser.',
  connecting: 'Connecting…',
  offline: 'Offline right now. Everything is saved on this device and syncs when you reconnect.',
  error: 'The last cloud save failed. Your data is still saved on this device.',
  off: 'Data stays only on this device.'
};

const QUICK_JUMPS = [
  ['sec-profile', 'Profile'],
  ['sec-appearance', 'Theme'],
  ['categories', 'Budgets'],
  ['sec-guards', 'Guards'],
  ['sec-tags', 'Tags'],
  ['sec-ai', 'AI'],
  ['sec-import', 'Import'],
  ['sec-data', 'Data']
];

const BADGE_TONES = {
  brand: 'glass-badge-brand',
  good: 'glass-badge-good',
  warn: 'glass-badge-warn',
  bad: 'glass-badge-bad',
  info: 'glass-badge-info',
  neutral: 'glass-badge-neutral'
};

function PanelHeader({ icon, tone = 'brand', title, action }) {
  return (
    <div className="flex items-center justify-between gap-2 px-1 mb-3 min-h-8">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className={cx('w-7 h-7 rounded-[10px] inline-flex items-center justify-center shrink-0', BADGE_TONES[tone] || BADGE_TONES.brand)} aria-hidden="true">
          {icon}
        </span>
        <h2 className="font-display text-[17px] sm:text-[18px] font-bold tracking-[-0.02em] text-ink truncate">{title}</h2>
      </div>
      {action}
    </div>
  );
}

export default function Settings() {
  const state = useStoreState();
  const actions = useStoreActions();
  const { syncStatus } = useStoreSync();
  const nav = useNav();
  const { notify, ask } = useFeedback();
  const money = useMoney();
  const categories = useSortedCategories();
  const [editing, setEditing] = useState(undefined);
  const [showKey, setShowKey] = useState(false);
  const [keyDraft, setKeyDraft] = useState(state.prefs.geminiKey);
  const [tagDraft, setTagDraft] = useState('');
  const [limits, setLimits] = useState({ daily: state.prefs.dailyLimit ? String(state.prefs.dailyLimit) : '', alert: state.prefs.alertThreshold ? String(state.prefs.alertThreshold) : '' });
  const [lastBackup, setLastBackup] = useState(() => {
    try { return localStorage.getItem('bf_last_backup') || ''; } catch { return ''; }
  });
  const fileRef = useRef(null);

  const trimmedName = (state.prefs.name || '').trim();
  const initial = trimmedName ? trimmedName[0].toUpperCase() : '';

  const limitsDirty = limits.daily.trim() !== (state.prefs.dailyLimit ? String(state.prefs.dailyLimit) : '')
    || limits.alert.trim() !== (state.prefs.alertThreshold ? String(state.prefs.alertThreshold) : '');

  const jumpTo = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const saveLimits = () => {
    const daily = limits.daily.trim() ? parseAmount(limits.daily) : 0;
    const alert = limits.alert.trim() ? parseAmount(limits.alert) : 0;
    if (!Number.isFinite(daily) || daily < 0 || !Number.isFinite(alert) || alert < 0) { notify('Limits must be positive numbers', { tone: 'bad' }); return; }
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
    const day = localDayKey();
    downloadFile(`budgetflow-backup-${day}.json`, JSON.stringify(createBackup(state), null, 2), 'application/json');
    setLastBackup(day);
    try { localStorage.setItem('bf_last_backup', day); } catch { /* ignore */ }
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
    <div className="space-y-6 pt-1">
      <nav aria-label="Settings sections" className="overflow-x-auto no-scrollbar -mx-4 px-4 sm:mx-0 sm:px-0 py-1">
        <div className="inline-flex gap-1 p-1 rounded-full glass-well">
          {QUICK_JUMPS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => jumpTo(id)}
              className="press h-8 px-3.5 rounded-full text-xs font-semibold text-muted hover:text-ink hover:bg-[var(--glass-hover)] transition whitespace-nowrap shrink-0"
            >
              {label}
            </button>
          ))}
        </div>
      </nav>

      {/* Unified iOS 26 / macOS Tahoe Control Center Hero */}
      <section id="sec-profile" className="scroll-mt-20 bg-hero hero-shine rounded-[26px] p-5 sm:p-6 contain-card">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 lg:gap-7 items-start">
          <div className="space-y-4">
            <div className="flex items-center gap-3.5">
              <div className="w-14 h-14 rounded-full p-1 glass-ring-well shrink-0 flex items-center justify-center" aria-hidden="true">
                <span className="w-full h-full rounded-full bg-brand-grad inline-flex items-center justify-center font-display text-xl font-extrabold">
                  {initial || <Wallet size={22} />}
                </span>
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-hero-muted">Control center</p>
                <h2 className="font-display text-[20px] sm:text-[22px] font-extrabold tracking-[-0.025em] text-hero-fg truncate leading-tight mt-0.5">
                  {trimmedName || 'Your BudgetFlow'}
                </h2>
                <p className="text-xs text-hero-muted mt-0.5 truncate">
                  {categories.length} {categories.length === 1 ? 'budget' : 'budgets'} · {state.prefs.currency || '$'} · {state.prefs.cloudSync ? 'Cloud sync on' : 'On-device only'}
                </p>
              </div>
            </div>
            <Field label="Your name">
              <TextInput value={state.prefs.name} onChange={(e) => actions.setPrefs({ name: e.target.value.slice(0, 30) })} placeholder="Optional" />
            </Field>
          </div>

          <div id="sec-appearance" className="scroll-mt-20 space-y-4 pt-4 border-t border-[var(--hero-line)] lg:pt-0 lg:border-t-0 lg:pl-7 lg:border-l">
            <div>
              <p className="text-[13px] font-medium text-hero-muted mb-2">Appearance</p>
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
            <div>
              <p className="text-[13px] font-medium text-hero-muted mb-2">Currency</p>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Currency">
                {CURRENCIES.map((c) => (
                  <Chip key={c} role="radio" aria-checked={state.prefs.currency === c} active={state.prefs.currency === c} onClick={() => actions.setPrefs({ currency: c })} className="min-w-12 justify-center font-semibold">{c}</Chip>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="categories" className="scroll-mt-20 contain-card">
        <PanelHeader
          icon={<Wallet size={15} />}
          tone="good"
          title="Budgets"
          action={<Button size="sm" variant="soft" onClick={() => setEditing(null)} onPointerEnter={loadCategoryEditor}><Plus size={16} /> New</Button>}
        />
        <Card className="divide-y divide-[var(--glass-divider)] overflow-hidden">
          {categories.map((c, i) => (
            <div key={c.id} className={cx('flex items-center gap-1.5 pl-4 pr-2 py-2.5 min-h-[60px] hover:bg-[var(--glass-hover)] transition', i >= 12 && 'cv-row')}>
              <CategoryBadge category={c} size={36} iconSize={18} />
              <button type="button" onClick={() => setEditing(c)} onPointerEnter={loadCategoryEditor} className="flex-1 min-w-0 text-left px-1.5">
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[15px] font-medium truncate">{c.name}</span>
                  {c.pinned && <Pin size={12} className="text-brand shrink-0" aria-hidden="true" />}
                </span>
                <span className="block text-[13px] text-muted tabular truncate">{money(c.limit)} {c.frequency}</span>
              </button>
              <IconButton label={c.pinned ? `Unpin ${c.name}` : `Pin ${c.name}`} size={34} onClick={() => actions.togglePin(c.id)} className={c.pinned ? 'text-brand' : 'text-subtle'}>
                {c.pinned ? <PinOff size={15} /> : <Pin size={15} />}
              </IconButton>
              <IconButton label={`Move ${c.name} up`} size={34} disabled={i === 0 || c.pinned} onClick={() => actions.moveCategory(c.id, -1)} className="disabled:opacity-25"><ChevronUp size={17} /></IconButton>
              <IconButton label={`Move ${c.name} down`} size={34} disabled={i === categories.length - 1 || c.pinned} onClick={() => actions.moveCategory(c.id, 1)} className="disabled:opacity-25"><ChevronDown size={17} /></IconButton>
              <IconButton label={`Edit ${c.name}`} size={34} onClick={() => setEditing(c)} onPointerEnter={loadCategoryEditor}><Pencil size={15} /></IconButton>
            </div>
          ))}
          {categories.length === 0 && <p className="px-4 py-4 text-sm text-muted">No budgets yet.</p>}
        </Card>
        <p className="text-xs text-subtle px-1 mt-2">Pinned budgets stay at the top. Weekly budgets refill every Sunday; monthly ones on the first cycle of each month. <button type="button" className="underline" onClick={nav.openCycle}>How cycles work</button></p>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <section id="sec-guards" className="scroll-mt-20 contain-card">
          <PanelHeader icon={<ShieldAlert size={15} />} tone="warn" title="Spending guards" />
          <Card className="p-4 sm:p-5 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Daily limit" hint="Warns before you go over">
                <MoneyInput symbol={money.symbol} value={limits.daily} onChange={(e) => setLimits((l) => ({ ...l, daily: e.target.value }))} placeholder="Off" />
              </Field>
              <Field label="Large expense alert" hint="Asks to confirm above this">
                <MoneyInput symbol={money.symbol} value={limits.alert} onChange={(e) => setLimits((l) => ({ ...l, alert: e.target.value }))} placeholder="Off" />
              </Field>
            </div>
            <div className="flex items-center gap-3">
              <Button variant={limitsDirty ? 'primary' : 'secondary'} size="sm" onClick={saveLimits} disabled={!limitsDirty}>Save limits</Button>
              {!limitsDirty && <span className="text-xs text-subtle">Up to date</span>}
            </div>
          </Card>
        </section>

        <section id="sec-tags" className="scroll-mt-20 contain-card">
          <PanelHeader icon={<Tag size={15} />} tone="info" title="Tags" />
          <Card className="p-4 sm:p-5">
            <div className="flex flex-wrap gap-2">
              {state.tags.map((t) => (
                <span key={t} className="inline-flex items-center h-9 pl-3.5 pr-1 rounded-full glass-chip text-sm font-medium text-ink">
                  #{t}
                  <button type="button" aria-label={`Remove tag ${t}`} onClick={() => actions.setTags(state.tags.filter((x) => x !== t))} className="press w-7 h-7 ml-0.5 rounded-full inline-flex items-center justify-center text-muted hover:text-danger hover:bg-danger-soft transition"><X size={14} /></button>
                </span>
              ))}
            </div>
            <div className="flex gap-2 mt-3.5">
              <TextInput value={tagDraft} onChange={(e) => setTagDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }} placeholder="New tag" aria-label="New tag" />
              <Button variant="secondary" onClick={addTag}>Add</Button>
            </div>
          </Card>
        </section>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <section id="sec-ai" className="scroll-mt-20 contain-card">
          <PanelHeader icon={<Sparkles size={15} />} tone="brand" title="AI assistant (optional)" />
          <Card className="p-4 sm:p-5 space-y-4">
            <p className="text-sm text-muted leading-relaxed">Gemini can read receipts, turn a sentence into an entry, and answer questions about your spending. Your key stays in this browser and is only sent to Google.</p>
            <Field label="Gemini API key">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <TextInput type={showKey ? 'text' : 'password'} value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} placeholder="Paste your key" autoComplete="off" spellCheck={false} className="pr-11" />
                  <button type="button" aria-label={showKey ? 'Hide key' : 'Show key'} onClick={() => setShowKey((s) => !s)} className="press absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full inline-flex items-center justify-center glass-btn-ghost">{showKey ? <EyeOff size={17} /> : <Eye size={17} />}</button>
                </div>
                <Button variant="secondary" onClick={() => { actions.setPrefs({ geminiKey: keyDraft.trim() }); notify(keyDraft.trim() ? 'Key saved' : 'Key removed'); }} disabled={keyDraft.trim() === state.prefs.geminiKey}>Save</Button>
              </div>
            </Field>
            <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-brand">Get a free key <ExternalLink size={14} /></a>
            <div>
              <p className="text-[13px] font-medium text-muted mb-2">Model</p>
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
                      className={cx('press flex items-center justify-between h-11 px-4 rounded-2xl text-left transition', active ? 'glass-tile-active' : 'glass-tile')}
                    >
                      <span className={cx('text-[14.5px] font-medium', active ? 'text-brand-strong' : 'text-ink')}>{m.label}</span>
                      <span className="text-xs text-muted">{m.note}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </Card>
        </section>

        <ImportSection id="sec-import" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <ApplePaySection />

        <div className="space-y-6">
          <section id="sec-data" className="scroll-mt-20 contain-card">
            <PanelHeader icon={<Cloud size={15} />} tone="good" title="Sync & data" />
            <Card className="p-4 sm:p-5 space-y-4">
              <Toggle
                checked={state.prefs.cloudSync}
                onChange={(cloudSync) => actions.setPrefs({ cloudSync })}
                label="Cloud backup"
                description={SYNC_TEXT[syncStatus] || SYNC_TEXT.off}
              />
              <p className="text-xs text-subtle">Cloud backup uses an anonymous account tied to this browser. To move to another device, download a backup and restore it there.</p>
              <div className="grid grid-cols-2 gap-2.5">
                <Button variant="secondary" size="sm" onClick={backup}><Download size={15} /> Backup</Button>
                <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}><Upload size={15} /> Restore</Button>
                <Button variant="secondary" size="sm" onClick={() => downloadFile(`budgetflow-${localDayKey()}.csv`, transactionsToCsv(state.transactions), 'text/csv;charset=utf-8')}><FileSpreadsheet size={15} /> Export CSV</Button>
                <Button variant="secondary" size="sm" onClick={() => window.print()}><Printer size={15} /> Print</Button>
              </div>
              {lastBackup && <p className="text-xs text-subtle">Last local backup: {lastBackup === localDayKey() ? 'Today' : lastBackup}</p>}
              <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={restore} />
            </Card>
          </section>

          <section className="contain-card">
            <PanelHeader icon={<AlertTriangle size={15} />} tone="bad" title="Danger zone" />
            <div className="glass-envelope rounded-[24px] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5" style={{ '--env-tint': 'var(--danger)' }}>
              <p className="text-xs text-muted leading-relaxed">Permanently delete all local budgets, entries, goals, bills, and cloud backup data.</p>
              <Button variant="danger-soft" size="sm" className="w-full sm:w-auto shrink-0" onClick={reset}><Trash2 size={15} /> Erase all data</Button>
            </div>
          </section>
        </div>
      </div>

      <p className="text-center text-xs text-subtle pb-4">BudgetFlow 5.0 · data saved on this device</p>

      {editing !== undefined && (
        <Suspense fallback={null}>
          <CategoryEditor open category={editing || null} onClose={() => setEditing(undefined)} onDeleted={() => setEditing(undefined)} />
        </Suspense>
      )}
    </div>
  );
}
