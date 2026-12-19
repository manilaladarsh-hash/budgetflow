import { useMemo, useState } from 'react';
import {
  Upload, Trash2, Plus, Copy, Check, Smartphone, Wand2, ChevronDown, ChevronRight, Info, Ban
} from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { useFeedback } from '../ui/feedback.jsx';
import { quickAddTemplate } from '../lib/quickadd.js';
import {
  Card, SectionHeader, Button, Sheet, TextInput, Field, IconButton, Segmented, EmptyState, Badge
} from '../ui/primitives.jsx';
import { CategoryBadge, CategoryPicker, useSortedCategories } from './shared.jsx';

const pretty = (key) => key.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
const FORMATS = ['CSV', 'OFX', 'QFX', 'QBO'];

export function ImportSection() {
  const { state, actions } = useStore();
  const nav = useNav();
  const { notify, ask } = useFeedback();
  const categories = useSortedCategories();
  const [showAll, setShowAll] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ match: '', categoryId: '', action: 'categorize' });
  const rules = useMemo(
    () => [...state.importRules].sort((a, b) => (b.mode === 'contains') - (a.mode === 'contains') || String(a.match).localeCompare(String(b.match))),
    [state.importRules]
  );
  const shown = showAll ? rules : rules.slice(0, 8);

  const saveRule = () => {
    const match = draft.match.trim().toUpperCase();
    if (match.length < 2) { notify('Type at least 2 letters to match', { tone: 'bad' }); return; }
    if (draft.action === 'categorize' && !draft.categoryId) { notify('Pick a budget for this rule', { tone: 'bad' }); return; }
    actions.setRules([
      ...state.importRules.filter((r) => !(r.mode === 'contains' && r.match === match)),
      {
        id: `r${Date.now().toString(36)}`,
        match,
        mode: 'contains',
        categoryId: draft.action === 'skip' ? null : draft.categoryId,
        action: draft.action,
        hits: 0,
        updatedAt: new Date().toISOString()
      }
    ]);
    setAdding(false);
    setDraft({ match: '', categoryId: '', action: 'categorize' });
    notify('Rule added');
  };

  const clearAll = async () => {
    const ok = await ask({
      title: 'Forget all rules?',
      message: 'BudgetFlow will go back to guessing budgets for every merchant. Entries already added are not changed.',
      confirmLabel: 'Forget all',
      destructive: true
    });
    if (ok) actions.setRules([]);
  };

  return (
    <section className="min-w-0">
      <SectionHeader eyebrow="Statements" title="Bank & card import" />
      <Card className="p-5 space-y-4">
        <div className="flex items-start gap-3">
          <span
            className="w-10 h-10 rounded-[13px] bg-brand-soft text-brand-strong border border-brand/20 flex items-center justify-center shrink-0"
            aria-hidden="true"
          >
            <Upload size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[13.5px] text-muted leading-relaxed">
              Download CSV or QFX files from your banks and cards and import them together. Duplicates and card payments are skipped automatically.
            </p>
            <div className="flex flex-wrap gap-1.5 mt-2.5">
              {FORMATS.map((fmt) => <Badge key={fmt} mono>{fmt}</Badge>)}
            </div>
          </div>
        </div>
        <Button className="w-full" onClick={() => nav.go('import')}>
          <Upload size={16} /> Import statements
        </Button>
      </Card>

      <div className="flex items-center justify-between gap-2 px-0.5 mt-5 mb-2.5">
        <h3 className="eyebrow">Auto-sort rules ({rules.length})</h3>
        <Button size="sm" variant="soft" onClick={() => setAdding(true)}>
          <Plus size={15} /> Rule
        </Button>
      </div>

      <Card className="divide-y divide-[var(--border)] overflow-hidden">
        {rules.length === 0 ? (
          <EmptyState
            icon={<Wand2 size={21} />}
            title="No rules yet"
            body="Rules are learned as you import. Pick a budget for a merchant once and it's sorted automatically after that."
          />
        ) : shown.map((r) => {
          const cat = state.categories.find((c) => c.id === r.categoryId);
          return (
            <div key={r.id} className="flex items-center gap-3 pl-4 pr-2.5 py-2.5 min-h-[60px] hover:bg-surface-2/60 transition">
              {r.action === 'skip' ? (
                <span
                  className="w-9 h-9 rounded-[11px] bg-surface-2 border border-line text-muted flex items-center justify-center shrink-0"
                  aria-hidden="true"
                >
                  <Ban size={15} />
                </span>
              ) : cat ? (
                <CategoryBadge category={cat} size={36} iconSize={17} />
              ) : (
                <span
                  className="w-9 h-9 rounded-[11px] bg-warn-soft border border-warn/20 text-warn flex items-center justify-center shrink-0"
                  aria-hidden="true"
                >
                  <Wand2 size={15} />
                </span>
              )}
              <div className="flex-1 min-w-0">
                <p className="text-[14.5px] font-medium tracking-[-0.01em] text-ink truncate">
                  {r.mode === 'contains' ? `Contains “${r.match}”` : pretty(r.match)}
                </p>
                <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                  {r.action === 'skip' ? (
                    <span className="text-[12.5px] text-muted truncate">Always skip</span>
                  ) : cat ? (
                    <span className="text-[12.5px] text-muted truncate">{cat.name}</span>
                  ) : (
                    <span className="text-[12.5px] text-warn truncate">Budget was deleted</span>
                  )}
                  {r.mode === 'contains' && (
                    <span className="font-mono-num text-[10px] uppercase tracking-[0.04em] px-1.5 py-0.5 rounded-md bg-surface-2 border border-line text-subtle shrink-0">
                      Keyword
                    </span>
                  )}
                </div>
              </div>
              <IconButton
                label={`Delete rule ${r.match}`}
                size={36}
                className="hover:text-danger hover:bg-danger-soft"
                onClick={() => actions.setRules(state.importRules.filter((x) => x.id !== r.id))}
              >
                <Trash2 size={16} />
              </IconButton>
            </div>
          );
        })}
        {rules.length > 8 && (
          <button
            type="button"
            className="w-full h-11 text-[13.5px] font-semibold text-brand hover:bg-surface-2/70 transition"
            onClick={() => setShowAll((s) => !s)}
          >
            {showAll ? 'Show fewer' : `Show all ${rules.length}`}
          </button>
        )}
      </Card>
      {rules.length > 0 && (
        <button
          type="button"
          onClick={clearAll}
          className="text-xs text-subtle hover:text-danger underline decoration-line-strong underline-offset-2 px-1 mt-2.5 transition"
        >
          Forget all rules
        </button>
      )}

      <Sheet
        open={adding}
        onClose={() => setAdding(false)}
        title="New rule"
        subtitle="Automatically sort matching bank descriptions"
        footer={<Button className="w-full" onClick={saveRule}>Save rule</Button>}
      >
        <div className="space-y-4">
          <Field label="When the description contains" hint="Not case-sensitive. Example: “E-TRANSFER TO J SMITH” or “PRESTO”.">
            <TextInput
              value={draft.match}
              onChange={(e) => setDraft((d) => ({ ...d, match: e.target.value }))}
              placeholder="Text to look for"
              data-autofocus
            />
          </Field>
          <Segmented
            ariaLabel="Then"
            value={draft.action}
            onChange={(action) => setDraft((d) => ({ ...d, action }))}
            options={[{ value: 'categorize', label: 'Put in a budget' }, { value: 'skip', label: 'Always skip' }]}
          />
          {draft.action === 'categorize' && (
            <CategoryPicker
              categories={categories}
              value={draft.categoryId}
              onChange={(categoryId) => setDraft((d) => ({ ...d, categoryId }))}
              showBalance={false}
            />
          )}
        </div>
      </Sheet>
    </section>
  );
}

export function ApplePaySection() {
  const nav = useNav();
  const { notify } = useFeedback();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const base = `${window.location.origin}${window.location.pathname}`;
  const template = quickAddTemplate(base);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(template);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      notify('Copy failed. Select the link and copy it manually.', { tone: 'bad' });
    }
  };

  return (
    <section className="min-w-0">
      <SectionHeader eyebrow="iOS Shortcuts" title="Apple Pay auto-log (iPhone)" />
      <Card className="p-5 space-y-4">
        <div className="flex items-start gap-3">
          <span
            className="w-10 h-10 rounded-[13px] bg-info-soft text-info border border-info/20 flex items-center justify-center shrink-0"
            aria-hidden="true"
          >
            <Smartphone size={18} />
          </span>
          <p className="text-[13.5px] text-muted leading-relaxed">
            Every time you pay with Apple Pay, your iPhone can send the amount and merchant straight to BudgetFlow, sorted into the right budget. Set it up once with the Shortcuts app (iOS 17 or later).
          </p>
        </div>

        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="press w-full flex items-center justify-between h-11 px-3.5 rounded-[14px] bg-surface-2/80 border border-line hover:bg-surface-2 hover:border-line-strong text-[14.5px] font-semibold text-ink transition"
          aria-expanded={open}
        >
          <span>Set-up steps</span>
          {open ? <ChevronDown size={17} className="text-muted" /> : <ChevronRight size={17} className="text-muted" />}
        </button>

        {open && (
          <div className="space-y-4 text-[13.5px] text-muted leading-relaxed pt-1">
            <ol className="list-decimal pl-5 space-y-2">
              <li>Open <b className="text-ink">Shortcuts</b> → <b className="text-ink">Automation</b> tab → <b className="text-ink">+</b> → choose <b className="text-ink">Transaction</b>.</li>
              <li>Select the cards you pay with (leave merchants and categories as <i>Any</i>), choose <b className="text-ink">Run Immediately</b>, then <b className="text-ink">Next</b> → <b className="text-ink">New Blank Automation</b>.</li>
              <li>Add the action <b className="text-ink">URL Encode</b>. Tap its input, choose <b className="text-ink">Shortcut Input</b>, then tap that and pick <b className="text-ink">Merchant</b>.</li>
              <li>
                Add the action <b className="text-ink">Text</b> and paste the link below. Then swap the placeholders:
                <ul className="list-disc pl-5 mt-1.5 space-y-1">
                  <li>
                    <code className="px-1.5 py-0.5 rounded-md bg-surface-2 border border-line font-mono text-[11.5px] text-ink">AMOUNT</code> → Shortcut Input › <b className="text-ink">Amount</b>
                  </li>
                  <li>
                    <code className="px-1.5 py-0.5 rounded-md bg-surface-2 border border-line font-mono text-[11.5px] text-ink">MERCHANT</code> → <b className="text-ink">URL Encoded Text</b>
                  </li>
                  <li>
                    <code className="px-1.5 py-0.5 rounded-md bg-surface-2 border border-line font-mono text-[11.5px] text-ink">CARD</code> → Shortcut Input › <b className="text-ink">Card</b> run through a second <b className="text-ink">URL Encode</b> (or simply delete <code className="font-mono text-[11.5px]">&amp;card=CARD</code>)
                  </li>
                </ul>
              </li>
              <li>Add the action <b className="text-ink">Open URLs</b> (it uses the Text automatically). Tap <b className="text-ink">Done</b>.</li>
            </ol>

            <div className="rounded-[16px] bg-surface-2 border border-line p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="eyebrow">Shortcut URL template</span>
                <Button size="sm" variant="secondary" onClick={copy}>
                  {copied ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy link</>}
                </Button>
              </div>
              <code className="block font-mono text-[12px] leading-relaxed text-ink break-all select-all" data-testid="quickadd-template">
                {template}
              </code>
            </div>

            <div className="flex gap-2.5 rounded-[16px] bg-warn-soft border border-warn/20 p-3.5 text-[13px] leading-relaxed">
              <Info size={16} className="text-warn shrink-0 mt-0.5" />
              <p className="text-ink">
                Links from Shortcuts open in <b>Safari</b>, and an iPhone keeps a Home Screen web app's data separate from Safari. Use BudgetFlow in Safari (bookmark it) so Apple Pay entries land in the same place as everything else.
              </p>
            </div>

            <p>
              Purchases from merchants BudgetFlow knows are logged instantly; for new ones it opens a ready-filled entry so you just pick the budget. It learns from that. If you also import that card's statement later, Apple Pay entries are recognised and not added twice.
            </p>
            <p className="text-xs text-subtle">Menu names can differ slightly between iOS versions.</p>
          </div>
        )}

        <Button variant="secondary" className="w-full" onClick={() => nav.go('add?amount=4.50&merchant=Test%20Coffee%20Shop')}>
          Try a test entry
        </Button>
      </Card>
    </section>
  );
}
