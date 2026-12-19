import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CircleCheck, CircleAlert, Info, X } from 'lucide-react';
import { Button, Sheet, TextInput, cx } from './primitives.jsx';

const FeedbackContext = createContext(null);
export const useFeedback = () => useContext(FeedbackContext);

const CONFETTI_COLORS = ['#10b981', '#0ea5e9', '#3b82f6', '#f43f5e', '#f59e0b'];

export function FeedbackProvider({ children }) {
  const [toast, setToast] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [confetti, setConfetti] = useState(0);
  const timer = useRef(null);

  const scheduleHide = useCallback((id, duration) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast((t) => (t?.id === id ? null : t)), duration);
  }, []);

  const notify = useCallback((message, opts = {}) => {
    const id = Date.now();
    const duration = opts.duration || (opts.actionLabel ? 6000 : 3400);
    setToast({ id, message, tone: opts.tone || 'good', actionLabel: opts.actionLabel, onAction: opts.onAction, duration });
    scheduleHide(id, duration);
  }, [scheduleHide]);

  const ask = useCallback((opts) => new Promise((resolve) => {
    setTyped('');
    setConfirm({ ...opts, resolve });
  }), []);

  const celebrate = useCallback(() => {
    setConfetti(Date.now());
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!confetti) return undefined;
    const t = setTimeout(() => setConfetti(0), 2800);
    return () => clearTimeout(t);
  }, [confetti]);

  const closeConfirm = (result) => {
    confirm?.resolve(result);
    setConfirm(null);
    setBusy(false);
  };

  const value = useMemo(() => ({ notify, ask, celebrate }), [notify, ask, celebrate]);
  const ToneIcon = toast?.tone === 'bad' ? CircleAlert : toast?.tone === 'info' ? Info : CircleCheck;
  const toneCls = toast?.tone === 'bad' ? 'text-danger' : toast?.tone === 'info' ? 'text-info' : 'text-accent';
  const needsTyping = confirm?.typeToConfirm;
  const ConfirmIcon = confirm?.destructive ? CircleAlert : Info;
  return (
    <FeedbackContext.Provider value={value}>
      {children}

      {toast && (
        <div
          key={toast.id}
          role="status"
          aria-live="polite"
          onMouseEnter={() => clearTimeout(timer.current)}
          onMouseLeave={() => scheduleHide(toast.id, 2200)}
          onFocus={() => clearTimeout(timer.current)}
          onBlur={() => scheduleHide(toast.id, 2200)}
          className="fixed left-1/2 lg:left-[calc(50%+138px)] z-[80] anim-toast no-print w-[min(92vw,416px)]"
          style={{ bottom: 'calc(env(safe-area-inset-bottom) + 92px)', transform: 'translate3d(-50%, 0, 0)' }}
        >
          <div className="flex items-center gap-2.5 pl-3.5 pr-2 py-2 min-h-[48px] rounded-[22px] glass-toast">
            <span className={cx('w-5 h-5 flex items-center justify-center shrink-0', toneCls)} aria-hidden="true">
              <ToneIcon size={16} strokeWidth={2.2} />
            </span>
            <span className="flex-1 text-[13.5px] font-medium leading-snug text-ink">{toast.message}</span>
            {toast.actionLabel && (
              <button
                type="button"
                className="press h-8 px-3 rounded-full text-xs font-semibold glass-btn-soft transition shrink-0"
                onClick={() => { clearTimeout(timer.current); const fn = toast.onAction; setToast(null); fn?.(); }}
              >
                {toast.actionLabel}
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => { clearTimeout(timer.current); setToast(null); }}
              className="press w-8 h-8 rounded-full inline-flex items-center justify-center glass-btn-ghost transition shrink-0"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      <Sheet open={!!confirm} onClose={() => closeConfirm(false)} title={confirm?.title} size="sm">
        {confirm?.message && (
          <div className="glass-stage rounded-[18px] p-3.5 flex items-start gap-3">
            <span
              className={cx(
                'w-8 h-8 rounded-full flex items-center justify-center shrink-0 mt-0.5',
                confirm?.destructive ? 'bg-danger-soft text-danger' : 'glass-tile text-ink'
              )}
              aria-hidden="true"
            >
              <ConfirmIcon size={16} />
            </span>
            <p className="text-[14px] text-muted leading-relaxed flex-1">{confirm.message}</p>
          </div>
        )}
        {needsTyping && (
          <div className="mt-4">
            <p className="text-sm text-muted mb-2">
              Type <b className="font-mono text-[13px] font-semibold text-ink px-1.5 py-0.5 rounded-lg glass-well">{confirm.typeToConfirm}</b> to confirm.
            </p>
            <TextInput value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" data-autofocus aria-label="Confirmation text" />
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 mt-6">
          <Button variant="secondary" onClick={() => closeConfirm(false)}>{confirm?.cancelLabel || 'Cancel'}</Button>
          <Button
            variant={confirm?.destructive ? 'danger' : 'primary'}
            loading={busy}
            disabled={needsTyping && typed.trim().toUpperCase() !== confirm.typeToConfirm}
            onClick={() => { setBusy(true); closeConfirm(true); }}
            data-autofocus={needsTyping ? undefined : true}
          >
            {confirm?.confirmLabel || 'Confirm'}
          </Button>
        </div>
      </Sheet>

      {confetti > 0 && (
        <div aria-hidden="true" key={confetti}>
          {Array.from({ length: 36 }, (_, i) => (
            <span
              key={i}
              className="confetti-piece"
              style={{
                left: `${(i * 37) % 100}%`,
                background: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
                animationDelay: `${(i % 9) * 0.06}s`,
                borderRadius: i % 3 === 0 ? '50%' : '2px'
              }}
            />
          ))}
        </div>
      )}
    </FeedbackContext.Provider>
  );
}
