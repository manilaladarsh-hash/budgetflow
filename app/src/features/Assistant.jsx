import { useEffect, useRef, useState } from 'react';
import { Send, Sparkles, FileText, SlidersHorizontal, ArrowLeft } from 'lucide-react';
import { useStore } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { useFeedback } from '../ui/feedback.jsx';
import { callGemini, extractJson, prompts, quickQuestions } from '../lib/gemini.js';
import { sameMonth } from '../lib/dates.js';
import { Card, Button, Sheet, EmptyState, Chip, Spinner, Eyebrow, Badge, cx } from '../ui/primitives.jsx';
import { MarkdownText, CategoryBadge, useMoney } from './shared.jsx';

// Chat history lives for the session only (nothing AI-generated is stored).
let sessionHistory = [];

export default function Assistant() {
  const { state, actions, now } = useStore();
  const nav = useNav();
  const { notify } = useFeedback();
  const money = useMoney();
  const [history, setHistory] = useState(sessionHistory);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [tuneUp, setTuneUp] = useState(null);
  const endRef = useRef(null);
  const { geminiKey: apiKey, aiModel: model, currency } = state.prefs;

  useEffect(() => {
    sessionHistory = history;
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [history, busy]);

  if (!apiKey) {
    return (
      <div className="pt-1 space-y-4 stagger">
        <button
          type="button"
          onClick={() => nav.go('insights')}
          className="press self-start inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-surface border border-line shadow-card text-[13.5px] font-medium text-muted hover:text-ink transition"
        >
          <ArrowLeft size={15} aria-hidden="true" /> Insights
        </button>
        <Card elevated>
          <EmptyState
            icon={<Sparkles size={22} />}
            title="Add a Gemini key to use the assistant"
            body="It's optional. Budgeting works fully without it."
            action={<Button size="sm" onClick={() => nav.go('settings')}>Open settings</Button>}
          />
        </Card>
      </div>
    );
  }

  const ask = async (question, label) => {
    const q = question.trim();
    if (!q || busy) return;
    setInput('');
    setHistory((h) => [...h, { role: 'user', text: label || q }]);
    setBusy(true);
    try {
      const reply = await callGemini({ apiKey, model, prompt: prompts.chat(q, state.categories, state.transactions, currency) });
      setHistory((h) => [...h, { role: 'model', text: reply }]);
    } catch (err) {
      setHistory((h) => [...h, { role: 'model', text: err.message, error: true }]);
    } finally {
      setBusy(false);
    }
  };

  const reportCard = async () => {
    if (busy) return;
    setHistory((h) => [...h, { role: 'user', text: 'Monthly report card' }]);
    setBusy(true);
    try {
      const monthTx = state.transactions.filter((t) => sameMonth(t.date, now));
      const reply = await callGemini({ apiKey, model, prompt: prompts.reportCard(state.categories, monthTx, currency) });
      setHistory((h) => [...h, { role: 'model', text: reply, card: true }]);
    } catch (err) {
      setHistory((h) => [...h, { role: 'model', text: err.message, error: true }]);
    } finally {
      setBusy(false);
    }
  };

  const runTuneUp = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const reply = await callGemini({ apiKey, model, prompt: prompts.tuneUp(state.categories, state.transactions) });
      const proposals = (extractJson(reply) || []).filter(
        (p) => state.categories.some((c) => c.id === String(p.id)) && Number.isFinite(Number(p.newLimit))
      );
      if (!proposals.length) notify('Your budgets look well sized — no changes suggested', { tone: 'info' });
      else setTuneUp(proposals);
    } catch (err) {
      notify(err.message?.includes('JSON') ? 'Could not read the suggestions — try again' : err.message, { tone: 'bad' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pt-1 flex flex-col gap-4 stagger">
      {/* Header strip */}
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => nav.go('insights')}
          className="press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-surface border border-line shadow-card text-[13.5px] font-medium text-muted hover:text-ink transition"
        >
          <ArrowLeft size={15} aria-hidden="true" /> Insights
        </button>
        {model && (
          <Badge mono className="max-w-[190px] truncate">{model}</Badge>
        )}
      </div>

      {/* Editorial Quick-Action Cards */}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={reportCard}
          disabled={busy}
          className="press text-left bg-surface border border-line hover:border-line-strong shadow-card rounded-[20px] p-3 sm:p-4 flex items-start gap-2.5 sm:gap-3 transition disabled:opacity-50 min-w-0"
        >
          <span className="w-9 h-9 sm:w-10 sm:h-10 rounded-[12px] sm:rounded-[13px] bg-brand-soft text-brand-strong flex items-center justify-center shrink-0" aria-hidden="true">
            <FileText size={17} strokeWidth={2.05} />
          </span>
          <span className="min-w-0">
            <span className="block font-display text-[14px] sm:text-[14.5px] font-bold tracking-[-0.015em] text-ink truncate">Report card</span>
            <span className="block text-[11.5px] sm:text-[12px] text-muted mt-0.5 leading-snug line-clamp-2">Grade, wins and spending leaks</span>
          </span>
        </button>

        <button
          type="button"
          onClick={runTuneUp}
          disabled={busy}
          className="press text-left bg-surface border border-line hover:border-line-strong shadow-card rounded-[20px] p-3 sm:p-4 flex items-start gap-2.5 sm:gap-3 transition disabled:opacity-50 min-w-0"
        >
          <span className="w-9 h-9 sm:w-10 sm:h-10 rounded-[12px] sm:rounded-[13px] bg-accent-soft text-accent-strong flex items-center justify-center shrink-0" aria-hidden="true">
            <SlidersHorizontal size={17} strokeWidth={2.05} />
          </span>
          <span className="min-w-0">
            <span className="block font-display text-[14px] sm:text-[14.5px] font-bold tracking-[-0.015em] text-ink truncate">Tune budgets</span>
            <span className="block text-[11.5px] sm:text-[12px] text-muted mt-0.5 leading-snug line-clamp-2">Calibrate limits from history</span>
          </span>
        </button>
      </div>

      {/* Conversation Canvas */}
      <Card elevated className="p-4 sm:p-6 min-h-[48dvh] flex flex-col">
        {history.length === 0 && !busy ? (
          <div className="my-auto py-3">
            <div className="flex items-center gap-3 mb-3">
              <span className="w-10 h-10 rounded-[14px] bg-brand-grad text-brand-fg shadow-brand flex items-center justify-center shrink-0" aria-hidden="true">
                <Sparkles size={19} strokeWidth={2.1} />
              </span>
              <div className="min-w-0">
                <Eyebrow>Private advisor</Eyebrow>
                <h2 className="font-serif-display text-[22px] sm:text-[25px] font-semibold text-ink leading-tight">
                  Ask anything about your ledger.
                </h2>
              </div>
            </div>
            <p className="text-[14px] text-muted leading-relaxed">
              Questions are answered directly from your current budgets and recent entries. Nothing is stored after this session.
            </p>
            <div className="mt-5 pt-4 border-t border-line">
              <Eyebrow className="mb-2.5">Try asking</Eyebrow>
              <div className="flex flex-wrap gap-2">
                {quickQuestions(currency).map((q) => (
                  <Chip key={q} onClick={() => ask(q)} className="h-auto py-2 whitespace-normal text-left">
                    {q}
                  </Chip>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {history.map((m, i) => (
              <div key={i} className={cx('flex items-start gap-2.5', m.role === 'user' ? 'justify-end' : 'justify-start')}>
                {m.role === 'model' && (
                  <span
                    className={cx(
                      'w-7 h-7 rounded-[10px] border hidden sm:flex items-center justify-center shrink-0 mt-1',
                      m.error ? 'bg-danger-soft border-danger/25 text-danger' : 'bg-surface-2 border-line text-brand'
                    )}
                    aria-hidden="true"
                  >
                    <Sparkles size={13} strokeWidth={2.1} />
                  </span>
                )}
                <div
                  className={cx(
                    'max-w-[88%] sm:max-w-[80%] rounded-[20px] px-4 py-3 text-[15px] leading-relaxed',
                    m.role === 'user'
                      ? 'bg-brand text-brand-fg rounded-br-[6px] shadow-card'
                      : m.error
                        ? 'bg-danger-soft border border-danger/25 text-danger rounded-bl-[6px]'
                        : 'bg-surface-2 border border-line text-ink rounded-bl-[6px]'
                  )}
                >
                  {m.card && !m.error && <Eyebrow className="text-brand-strong mb-1.5">Monthly report card</Eyebrow>}
                  {m.role === 'model' && !m.error ? <MarkdownText text={m.text} /> : m.text}
                </div>
              </div>
            ))}
            {busy && (
              <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-surface-2 border border-line font-mono-num text-xs text-muted">
                <Spinner size={14} /> Thinking…
              </div>
            )}
          </div>
        )}
        <div ref={endRef} />
      </Card>

      {/* Floating Composer Pill */}
      <form
        onSubmit={(e) => { e.preventDefault(); ask(input); }}
        className="sticky bottom-24 lg:bottom-5 flex items-center gap-2 p-1.5 pl-4 rounded-full glass border border-line-strong/75 shadow-elevated"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about your money…"
          aria-label="Message"
          className="flex-1 min-w-0 h-11 bg-transparent outline-none text-[15px] text-ink placeholder:text-subtle"
        />
        <Button
          type="submit"
          disabled={!input.trim() || busy}
          aria-label="Send"
          className="w-11 h-11 rounded-full px-0 shrink-0"
        >
          <Send size={17} aria-hidden="true" />
        </Button>
      </form>

      {/* Budget Tune-Up Sheet */}
      <Sheet
        open={!!tuneUp}
        onClose={() => setTuneUp(null)}
        title="Suggested budgets"
        subtitle="Calibrated against your recent spending"
        footer={(
          <div className="grid grid-cols-2 gap-3">
            <Button variant="secondary" onClick={() => setTuneUp(null)}>Not now</Button>
            <Button onClick={() => { actions.applyTuneUp(tuneUp); setTuneUp(null); notify('Budgets updated'); }}>Apply all</Button>
          </div>
        )}
      >
        <div className="-mx-5 divide-y divide-[var(--border)]">
          {(tuneUp || []).map((p) => {
            const c = state.categories.find((x) => x.id === String(p.id));
            const next = Number(p.newLimit);
            const delta = c ? next - Number(c.limit || 0) : 0;
            return (
              <div key={p.id} className="px-5 py-3.5">
                <div className="flex items-center gap-3">
                  {c && <CategoryBadge category={c} size={36} iconSize={16} />}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-baseline justify-between gap-2 text-[15px]">
                      <span className="font-medium text-ink truncate">{c?.name}</span>
                      <span className="font-mono-num shrink-0">
                        <span className="text-subtle line-through mr-2 text-[13px]">{money(c?.limit)}</span>
                        <b className="num font-bold text-ink">{money(next)}</b>
                      </span>
                    </div>
                    {delta !== 0 && (
                      <span className={cx('inline-block font-mono-num text-[11px] font-semibold mt-0.5', delta > 0 ? 'text-warn' : 'text-accent-strong')}>
                        {delta > 0 ? `+${money(delta)}` : money(delta)} per {c?.frequency === 'monthly' ? 'month' : 'week'}
                      </span>
                    )}
                  </div>
                </div>
                {p.reason && <p className="text-[13.5px] text-muted mt-2 leading-snug">{p.reason}</p>}
              </div>
            );
          })}
        </div>
      </Sheet>
    </div>
  );
}
