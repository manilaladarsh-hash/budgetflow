import { useEffect, useId, useRef } from 'react';
import { X, LoaderCircle } from 'lucide-react';

export const cx = (...parts) => parts.filter(Boolean).join(' ');

export function Eyebrow({ children, className, as: As = 'p', ...rest }) {
  return (
    <As className={cx('eyebrow', className)} {...rest}>
      {children}
    </As>
  );
}

const BUTTON_VARIANTS = {
  primary: 'bg-brand-grad text-brand-fg shadow-brand hover:brightness-[1.06] active:brightness-[0.96]',
  secondary: 'bg-surface-2 text-ink border border-line hover:bg-surface-3 hover:border-line-strong',
  outline: 'bg-transparent text-ink border border-line-strong hover:bg-surface-2',
  ghost: 'text-muted hover:text-ink hover:bg-surface-2',
  danger: 'bg-danger text-danger-fg shadow-card hover:brightness-105 active:brightness-95',
  'danger-soft': 'bg-danger-soft text-danger border border-transparent hover:border-danger/25',
  soft: 'bg-brand-soft text-brand-strong border border-transparent hover:border-brand/25',
  good: 'bg-accent-soft text-accent-strong border border-transparent hover:border-accent/25'
};
const BUTTON_SIZES = {
  sm: 'h-9 px-3.5 text-[13.5px] rounded-[12px] gap-1.5',
  md: 'h-11 px-5 text-[15px] rounded-[14px] gap-2',
  lg: 'h-[52px] px-6 text-[15.5px] rounded-[16px] gap-2'
};

export function Button({ variant = 'primary', size = 'md', className, loading, children, type = 'button', ...rest }) {
  return (
    <button
      type={type}
      className={cx(
        'press inline-flex items-center justify-center font-semibold tracking-[-0.01em] transition select-none disabled:opacity-45 whitespace-nowrap',
        BUTTON_VARIANTS[variant], BUTTON_SIZES[size], className
      )}
      disabled={loading || rest.disabled}
      {...rest}
    >
      {loading && <LoaderCircle size={16} className="anim-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

export function IconButton({ label, className, children, size = 44, variant = 'ghost', ...rest }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      style={{ width: size, height: size }}
      className={cx('press inline-flex items-center justify-center rounded-full transition shrink-0', BUTTON_VARIANTS[variant], className)}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Card({ className, children, as: As = 'section', elevated = false, ...rest }) {
  return (
    <As
      className={cx(
        'bg-surface border border-line rounded-[22px]',
        elevated ? 'shadow-elevated' : 'shadow-card',
        className
      )}
      {...rest}
    >
      {children}
    </As>
  );
}

export function SectionHeader({ title, eyebrow, action, className }) {
  return (
    <div className={cx('flex justify-between gap-3 px-0.5 mb-3 min-h-8', eyebrow ? 'items-end' : 'items-center', className)}>
      <div className="min-w-0">
        {eyebrow && <Eyebrow className="mb-0.5">{eyebrow}</Eyebrow>}
        <h2 className="font-display text-[17px] font-bold tracking-[-0.015em] text-ink leading-snug">{title}</h2>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function Field({ label, hint, error, children, className }) {
  return (
    <label className={cx('block', className)}>
      {label && <span className="block text-[12.5px] font-medium tracking-[-0.005em] text-muted mb-1.5">{label}</span>}
      {children}
      {error ? <span className="block text-xs text-danger mt-1.5">{error}</span>
        : hint ? <span className="block text-xs text-subtle mt-1.5">{hint}</span> : null}
    </label>
  );
}

const inputClass = 'w-full h-12 px-4 rounded-[14px] bg-surface-2 border border-line text-ink placeholder:text-subtle outline-none focus:border-brand focus:bg-surface transition';

export function TextInput({ className, ...rest }) {
  return <input className={cx(inputClass, className)} {...rest} />;
}

export function MoneyInput({ symbol, className, inputClassName, ...rest }) {
  return (
    <div className={cx('relative', className)}>
      <span className="absolute left-4 top-1/2 -translate-y-1/2 text-muted font-mono-num text-[14px] font-medium pointer-events-none">{symbol}</span>
      <input
        inputMode="decimal"
        autoComplete="off"
        className={cx(inputClass, 'tabular font-medium', symbol.length > 1 ? 'pl-14' : 'pl-8', inputClassName)}
        {...rest}
      />
    </div>
  );
}

export function TextArea({ className, ...rest }) {
  return <textarea className={cx(inputClass, 'h-auto py-3 min-h-24 resize-none leading-relaxed', className)} {...rest} />;
}

export function Segmented({ options, value, onChange, className, size = 'md', ariaLabel }) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className={cx('flex p-1 rounded-[14px] bg-surface-2 border border-line', className)}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.value)}
            className={cx(
              'flex-1 inline-flex items-center justify-center gap-1.5 rounded-[10px] font-semibold tracking-[-0.01em] transition whitespace-nowrap border',
              size === 'sm' ? 'h-8 text-[13px] px-2' : 'h-10 text-sm px-2.5',
              active ? 'bg-surface text-ink shadow-card border-line/80' : 'border-transparent text-muted hover:text-ink'
            )}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function Chip({ active, onClick, children, className, tone = 'accent', ...rest }) {
  const activeTone = tone === 'danger'
    ? 'bg-danger-soft text-danger border-danger/25'
    : 'bg-brand-soft text-brand-strong border-brand/25';
  const isRadio = rest.role === 'radio';
  return (
    <button
      type="button"
      aria-pressed={isRadio ? undefined : !!active}
      onClick={onClick}
      className={cx(
        'press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-[13.5px] font-medium border transition whitespace-nowrap',
        active ? activeTone : 'bg-surface border-line text-muted hover:text-ink hover:border-line-strong',
        className
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Toggle({ checked, onChange, label, description }) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4 min-h-11">
      <label htmlFor={id} className="flex-1 cursor-pointer">
        <span className="block text-[15px] font-medium text-ink">{label}</span>
        {description && <span className="block text-[13px] text-muted mt-0.5 leading-snug">{description}</span>}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative w-12 h-7 rounded-full border transition shrink-0',
          checked ? 'bg-brand border-transparent' : 'bg-surface-3 border-line'
        )}
      >
        <span
          className={cx(
            'absolute top-[3px] left-[3px] w-5 h-5 rounded-full shadow-sm transition-transform',
            checked ? 'translate-x-5 bg-brand-fg' : 'bg-surface'
          )}
        />
      </button>
    </div>
  );
}

export function ProgressBar({ value, max = 1, tone = 'accent', marker, className, height = 6 }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  const color = { accent: 'var(--accent)', brand: 'var(--brand)', warn: 'var(--warn)', danger: 'var(--danger)', info: 'var(--info)' }[tone] || tone;
  return (
    <div
      className={cx('relative w-full rounded-full bg-surface-3 overflow-hidden shadow-[inset_0_1px_1px_rgba(0,0,0,0.06)]', className)}
      style={{ height }}
    >
      <div className="h-full rounded-full transition-[width] duration-500 ease-out" style={{ width: `${pct}%`, background: color }} />
      {marker !== undefined && (
        <div
          className="absolute top-0 bottom-0 w-[2px] -ml-[1px] bg-ink/70 rounded-full"
          style={{ left: `${Math.max(0, Math.min(100, marker * 100))}%` }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

export function EmptyState({ icon, title, body, action }) {
  return (
    <div className="flex flex-col items-center text-center px-6 py-10">
      {icon && (
        <div className="w-13 h-13 rounded-[16px] bg-surface-2 border border-line text-brand flex items-center justify-center mb-3.5 shadow-card">
          {icon}
        </div>
      )}
      <p className="font-display text-[16px] font-bold tracking-[-0.015em] text-ink">{title}</p>
      {body && <p className="text-[13.5px] text-muted mt-1.5 max-w-72 leading-relaxed">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Badge({ tone = 'neutral', mono = false, children, className }) {
  const tones = {
    neutral: 'bg-surface-2 text-muted border border-line',
    good: 'bg-accent-soft text-accent-strong',
    brand: 'bg-brand-soft text-brand-strong',
    hero: 'hero-chip',
    warn: 'bg-warn-soft text-warn',
    bad: 'bg-danger-soft text-danger',
    info: 'bg-info-soft text-info'
  };
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 h-6 px-2.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap',
        mono && 'font-mono-num text-[11px] tracking-[0.01em]',
        tones[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

// Bottom sheet on phones, centred dialog on larger screens.
export function Sheet({ open, onClose, title, subtitle, children, footer, size = 'md', labelledBy }) {
  const panelRef = useRef(null);
  const lastFocus = useRef(null);
  // Keep the latest onClose without re-running the open/close effect (which
  // would steal focus back to the autofocus field on every render).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    lastFocus.current = document.activeElement;
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeRef.current?.(); } };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const t = setTimeout(() => {
      const el = panelRef.current?.querySelector('[data-autofocus]');
      if (el) el.focus({ preventScroll: true });
      else panelRef.current?.focus({ preventScroll: true });
    }, 60);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      if (lastFocus.current && lastFocus.current.focus) lastFocus.current.focus({ preventScroll: true });
    };
  }, [open]);
  if (!open) return null;
  const width = size === 'lg' ? 'md:max-w-2xl' : size === 'sm' ? 'md:max-w-sm' : 'md:max-w-lg';
  return (
    <div className="fixed inset-0 z-[70] flex items-end md:items-center justify-center" role="presentation">
      <div
        className="absolute inset-0 anim-fade"
        style={{ background: 'var(--scrim)', backdropFilter: 'blur(4px)', WebkitBackdropFilter: 'blur(4px)' }}
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={labelledBy ? undefined : title}
        tabIndex={-1}
        className={cx(
          'relative w-full bg-surface border-t border-line-strong/80 md:border md:border-line shadow-pop anim-sheet outline-none flex flex-col max-h-[92dvh] rounded-t-[26px] md:rounded-[24px]',
          width
        )}
      >
        <div className="md:hidden mx-auto mt-2.5 mb-1 h-1 w-9 rounded-full bg-line-strong" aria-hidden="true" />
        {title !== undefined && (
          <div className="flex items-start justify-between gap-3 px-5 pt-2.5 md:pt-5 pb-3">
            <div className="min-w-0">
              <h2 className="font-display text-[19px] font-bold tracking-[-0.02em] text-ink truncate">{title}</h2>
              {subtitle && <p className="text-[13px] text-muted mt-0.5 truncate">{subtitle}</p>}
            </div>
            <IconButton label="Close" onClick={onClose} size={38} className="-mr-2 -mt-1"><X size={19} /></IconButton>
          </div>
        )}
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 pb-5">{children}</div>
        {footer && <div className="px-5 pt-3.5 pb-5 border-t border-line bg-surface safe-bottom rounded-b-[24px]">{footer}</div>}
      </div>
    </div>
  );
}

export function Spinner({ size = 18, className }) {
  return <LoaderCircle size={size} className={cx('anim-spin text-muted', className)} aria-label="Loading" />;
}

export function ListRow({ icon, iconTint, title, subtitle, trailing, onClick, className, children }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={cx('w-full flex items-center gap-3.5 px-4 py-3 min-h-[60px] text-left', onClick && 'hover:bg-surface-2/80 transition', className)}
    >
      {icon && (
        <span
          className="w-10 h-10 rounded-[13px] flex items-center justify-center shrink-0"
          style={iconTint ? {
            background: `color-mix(in srgb, ${iconTint} 13%, var(--surface))`,
            border: `1px solid color-mix(in srgb, ${iconTint} 22%, transparent)`,
            color: iconTint
          } : {
            background: 'var(--surface-2)',
            border: '1px solid var(--border)',
            color: 'var(--muted)'
          }}
        >
          {icon}
        </span>
      )}
      <span className="flex-1 min-w-0">
        <span className="block text-[15px] font-medium tracking-[-0.01em] text-ink truncate">{title}</span>
        {subtitle && <span className="block text-[13px] text-muted truncate mt-0.5">{subtitle}</span>}
        {children}
      </span>
      {trailing}
    </Tag>
  );
}

// Circular progress. value/max fills clockwise from 12 o'clock.
// Pass ticks (boolean or count, e.g. ticks or ticks={24}) for precision dial ticks.
export function Ring({ value, max = 1, size = 56, stroke = 6, color = 'var(--accent)', track = 'var(--surface-3)', ticks = false, tickColor, children, className, label }) {
  const tickCount = typeof ticks === 'number' ? ticks : ticks ? 24 : 0;
  const center = size / 2;
  const r = tickCount > 0 ? Math.max(4, (size - stroke) / 2 - 6) : (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const offset = c * (1 - pct);
  const outerR = center - 1;
  const majorStep = tickCount >= 12 ? Math.max(1, Math.round(tickCount / 4)) : 1;

  return (
    <div className={cx('relative shrink-0', className)} style={{ width: size, height: size }} role={label ? 'img' : undefined} aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        {tickCount > 0 && Array.from({ length: tickCount }, (_, i) => {
          const angle = (i / tickCount) * Math.PI * 2 - Math.PI / 2;
          const major = i % majorStep === 0;
          const len = major ? 4 : 2.2;
          const x1 = center + Math.cos(angle) * (outerR - len);
          const y1 = center + Math.sin(angle) * (outerR - len);
          const x2 = center + Math.cos(angle) * outerR;
          const y2 = center + Math.sin(angle) * outerR;
          return (
            <line
              key={i}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={tickColor || track}
              strokeWidth={major ? 1.35 : 0.9}
              strokeOpacity={major ? 0.85 : 0.45}
              strokeLinecap="round"
            />
          );
        })}
        <circle cx={center} cy={center} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        {pct > 0 && (
          <circle
            cx={center}
            cy={center}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={offset}
            transform={`rotate(-90 ${center} ${center})`}
            className="anim-ring"
            style={{ '--ring-from': c }}
          />
        )}
      </svg>
      {children && <div className="absolute inset-0 flex items-center justify-center">{children}</div>}
    </div>
  );
}
