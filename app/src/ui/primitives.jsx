import { memo, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, LoaderCircle } from 'lucide-react';

export const cx = (...parts) => parts.filter(Boolean).join(' ');

const BUTTON_VARIANTS = {
  primary: 'glass-btn-primary',
  secondary: 'glass-btn-secondary',
  ghost: 'glass-btn-ghost',
  danger: 'glass-btn-danger',
  'danger-soft': 'glass-btn-danger-soft',
  soft: 'glass-btn-soft',
  good: 'glass-btn-good'
};
const BUTTON_SIZES = {
  sm: 'h-9 px-3.5 text-sm rounded-full gap-1.5',
  md: 'h-11 px-5 text-[15px] rounded-full gap-2',
  lg: 'h-14 px-6 text-base rounded-full gap-2'
};

export function Button({ variant = 'primary', size = 'md', className, loading, children, type = 'button', ...rest }) {
  return (
    <button
      type={type}
      className={cx(
        'press inline-flex items-center justify-center font-semibold transition select-none disabled:opacity-45 whitespace-nowrap',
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

export function Card({ className, children, as: As = 'section', ...rest }) {
  return (
    <As className={cx('glass-card rounded-[24px]', className)} {...rest}>
      {children}
    </As>
  );
}

export function SectionHeader({ title, subtitle, action, className }) {
  return (
    <div className={cx('flex items-center justify-between gap-2 px-1 mb-3 min-h-8', className)}>
      <div className="min-w-0">
        <h2 className="font-display text-[17px] sm:text-[18px] font-bold tracking-[-0.02em] text-ink truncate">{title}</h2>
        {subtitle && <p className="text-xs text-muted mt-0.5 truncate">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

export function Field({ label, hint, error, children, className }) {
  return (
    <label className={cx('block', className)}>
      {label && <span className="block text-[13px] font-medium text-muted mb-1.5">{label}</span>}
      {children}
      {error ? <span className="block text-xs text-danger mt-1.5">{error}</span>
        : hint ? <span className="block text-xs text-subtle mt-1.5">{hint}</span> : null}
    </label>
  );
}

const inputClass = 'w-full h-12 px-4 rounded-2xl glass-input text-ink placeholder:text-subtle transition';

export function TextInput({ className, ...rest }) {
  return <input className={cx(inputClass, className)} {...rest} />;
}

export function MoneyInput({ symbol, className, inputClassName, ...rest }) {
  return (
    <div className={cx('relative', className)}>
      <span className="absolute left-4 top-1/2 -translate-y-1/2 text-muted font-medium pointer-events-none z-[1]">{symbol}</span>
      <input
        inputMode="decimal"
        autoComplete="off"
        className={cx(inputClass, 'tabular', symbol.length > 1 ? 'pl-14' : 'pl-8', inputClassName)}
        {...rest}
      />
    </div>
  );
}

export function TextArea({ className, ...rest }) {
  return <textarea className={cx(inputClass, 'h-auto py-3 min-h-24 resize-none', className)} {...rest} />;
}

export function Segmented({ options, value, onChange, className, size = 'md', ariaLabel }) {
  const activeIdx = options.findIndex((o) => o.value === value);
  const count = Math.max(1, options.length);
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cx('relative grid grid-flow-col auto-cols-fr p-1 rounded-full glass-well isolate', className)}
    >
      {options.length > 0 && (
        <span
          aria-hidden="true"
          className="glass-lens pointer-events-none absolute top-1 bottom-1 left-1 rounded-full z-0"
          style={{
            width: `calc((100% - 8px) / ${count})`,
            transform: `translate3d(${Math.max(0, activeIdx) * 100}%, 0, 0)`,
            opacity: activeIdx >= 0 ? 1 : 0
          }}
        />
      )}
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
              'relative z-[1] min-w-0 inline-flex items-center justify-center gap-1.5 rounded-full font-semibold transition-colors duration-200 whitespace-nowrap select-none',
              size === 'sm' ? 'h-8 text-[13px] px-2' : 'h-10 text-sm px-2.5',
              active ? 'text-ink' : 'text-muted hover:text-ink'
            )}
          >
            {o.icon}
            <span className="truncate">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function Chip({ active, onClick, children, className, tone = 'accent', ...rest }) {
  const activeTone = tone === 'danger' ? 'glass-chip-danger' : 'glass-chip-active';
  return (
    <button
      type="button"
      aria-pressed={!!active}
      onClick={onClick}
      className={cx(
        'press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-sm font-medium transition whitespace-nowrap',
        active ? activeTone : 'glass-chip',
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
        {description && <span className="block text-[13px] text-muted mt-0.5">{description}</span>}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cx('relative w-12 h-7 rounded-full transition shrink-0', checked ? 'glass-toggle-on' : 'glass-well')}
      >
        <span className={cx('absolute top-[3px] left-[3px] w-5 h-5 rounded-full bg-white shadow-[inset_0_1px_0_rgba(255,255,255,1),0_2px_6px_rgba(15,23,42,0.22)] transition-transform', checked && 'translate-x-5')} />
      </button>
    </div>
  );
}

export const ProgressBar = memo(function ProgressBar({ value, max = 1, tone = 'accent', marker, className, height = 6 }) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const color = { accent: 'var(--accent)', brand: 'var(--brand)', warn: 'var(--warn)', danger: 'var(--danger)', info: 'var(--info)' }[tone] || tone;
  return (
    <div className={cx('relative w-full rounded-full bg-[var(--glass-track)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.08)] overflow-hidden', className)} style={{ height }}>
      <div
        className="h-full w-full rounded-full origin-left transition-transform duration-500 ease-out shadow-[inset_0_1px_0_rgba(255,255,255,0.42)]"
        style={{ transform: `scaleX(${ratio})`, background: color }}
      />
      {marker !== undefined && (
        <div className="absolute top-0 bottom-0 w-0.5 bg-ink/50" style={{ left: `${Math.max(0, Math.min(100, marker * 100))}%` }} aria-hidden="true" />
      )}
    </div>
  );
});

export function EmptyState({ icon, title, body, action }) {
  return (
    <div className="flex flex-col items-center text-center px-6 py-10">
      {icon && <div className="w-14 h-14 rounded-[20px] glass-btn-soft text-brand flex items-center justify-center mb-3">{icon}</div>}
      <p className="font-semibold text-ink">{title}</p>
      {body && <p className="text-sm text-muted mt-1 max-w-72">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export const Badge = memo(function Badge({ tone = 'neutral', children, className }) {
  const tones = {
    neutral: 'glass-badge-neutral',
    good: 'glass-badge-good',
    brand: 'glass-badge-brand',
    hero: 'hero-chip',
    warn: 'glass-badge-warn',
    bad: 'glass-badge-bad',
    info: 'glass-badge-info'
  };
  return <span className={cx('inline-flex items-center gap-1 h-6 px-2.5 rounded-full text-xs font-semibold whitespace-nowrap', tones[tone], className)}>{children}</span>;
});

// Bottom sheet on phones, centred dialog on larger screens.
export function Sheet({ open, onClose, title, children, footer, size = 'md', labelledBy }) {
  const panelRef = useRef(null);
  const lastFocus = useRef(null);
  const dragRef = useRef({ active: false, startY: 0, startTime: 0, dy: 0 });
  // Keep the latest onClose without re-running the open/close effect (which
  // would steal focus back to the autofocus field on every render).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return undefined;
    lastFocus.current = document.activeElement;
    const isTopmost = () => {
      const dialogs = document.querySelectorAll('[role="dialog"]');
      return dialogs.length > 0 && dialogs[dialogs.length - 1] === panelRef.current;
    };
    const onKey = (e) => {
      if (!isTopmost()) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current?.();
        return;
      }
      if (e.key === 'Tab' && panelRef.current) {
        const focusable = [...panelRef.current.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )].filter((el) => el.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const t = setTimeout(() => {
      const panel = panelRef.current;
      if (!panel) return;
      if (document.activeElement && panel.contains(document.activeElement) && document.activeElement !== panel) return;
      const el = panel.querySelector('[data-autofocus]');
      if (el) el.focus({ preventScroll: true });
      else panel.focus({ preventScroll: true });
    }, 60);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      if (lastFocus.current && lastFocus.current.focus) lastFocus.current.focus({ preventScroll: true });
    };
  }, [open]);
  if (!open) return null;

  const onDragStart = (e) => {
    if (window.innerWidth >= 768 || e.touches.length !== 1) return;
    if (e.target.closest('button, a, input, select, textarea')) return;
    dragRef.current = { active: true, startY: e.touches[0].clientY, startTime: performance.now(), dy: 0 };
    if (panelRef.current) panelRef.current.style.transition = 'none';
  };
  const onDragMove = (e) => {
    const d = dragRef.current;
    if (!d.active || e.touches.length !== 1) return;
    const dy = Math.max(0, e.touches[0].clientY - d.startY);
    d.dy = dy;
    if (panelRef.current) panelRef.current.style.transform = dy > 0 ? `translate3d(0, ${dy}px, 0)` : '';
  };
  const onDragEnd = () => {
    const d = dragRef.current;
    if (!d.active) return;
    d.active = false;
    const panel = panelRef.current;
    const dt = Math.max(1, performance.now() - d.startTime);
    const velocity = d.dy / dt;
    if (d.dy > 80 || (d.dy > 24 && velocity > 0.45)) {
      if (panel) {
        panel.style.transition = 'transform 0.18s ease-in';
        panel.style.transform = 'translate3d(0, 100%, 0)';
      }
      setTimeout(() => closeRef.current?.(), 150);
    } else if (panel) {
      panel.style.transition = 'transform 0.22s cubic-bezier(0.2, 0.9, 0.25, 1)';
      panel.style.transform = '';
    }
  };

  const width = size === 'lg' ? 'md:max-w-2xl' : size === 'sm' ? 'md:max-w-sm' : 'md:max-w-lg';
  const node = (
    <div className="fixed inset-0 z-[70] flex items-end md:items-center justify-center" role="presentation">
      <div className="absolute inset-0 anim-fade" style={{ background: 'var(--scrim)' }} onClick={onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={labelledBy ? undefined : title}
        tabIndex={-1}
        className={cx('relative w-full glass-sheet anim-sheet outline-none flex flex-col max-h-[92dvh] rounded-t-[28px] md:rounded-[28px] border-b-0 md:border-b', width)}
      >
        <div onTouchStart={onDragStart} onTouchMove={onDragMove} onTouchEnd={onDragEnd} className="touch-none">
          <div className="md:hidden mx-auto mt-2.5 mb-1 h-1.5 w-10 rounded-full bg-[var(--glass-handle)]" aria-hidden="true" />
          {title !== undefined && (
            <div className="flex items-center justify-between gap-3 px-5 pt-2 md:pt-5 pb-2">
              <h2 className="text-lg font-semibold text-ink truncate">{title}</h2>
              <IconButton label="Close" onClick={onClose} size={40} variant="secondary" className="-mr-1"><X size={19} /></IconButton>
            </div>
          )}
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 pb-5">{children}</div>
        {footer && <div className="px-5 pt-3 pb-5 border-t border-[var(--glass-divider)] safe-bottom">{footer}</div>}
      </div>
    </div>
  );
  return typeof document !== 'undefined' ? createPortal(node, document.body) : node;
}

export const Spinner = memo(function Spinner({ size = 18 }) {
  return <LoaderCircle size={size} className="anim-spin text-muted" aria-label="Loading" />;
});

export function ListRow({ icon, iconTint, title, subtitle, trailing, onClick, className, children }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={cx('w-full flex items-center gap-3 px-4 py-3 min-h-[60px] text-left', onClick && 'hover:bg-[var(--glass-hover)] transition', className)}
    >
      {icon && (
        <span
          className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
          style={{
            background: iconTint ? `color-mix(in srgb, ${iconTint} 15%, transparent)` : 'var(--glass-well-bg)',
            color: iconTint || 'var(--muted)',
            boxShadow: 'var(--glass-icon-rim)'
          }}
        >
          {icon}
        </span>
      )}
      <span className="flex-1 min-w-0">
        <span className="block text-[15px] font-medium text-ink truncate">{title}</span>
        {subtitle && <span className="block text-[13px] text-muted truncate mt-0.5">{subtitle}</span>}
        {children}
      </span>
      {trailing}
    </Tag>
  );
}

// Circular progress. value/max fills clockwise from 12 o'clock.
// Supports optional concentric inner ring (innerValue/innerMax/innerColor/innerTrack) and optical glow.
export const Ring = memo(function Ring({
  value,
  max = 1,
  size = 56,
  stroke = 6,
  color = 'var(--accent)',
  track = 'var(--glass-track)',
  marker = null,
  markerColor = 'var(--hero-marker)',
  innerValue,
  innerMax = 1,
  innerColor = 'var(--brand)',
  innerTrack,
  glow = false,
  children,
  className,
  label
}) {
  const half = size / 2;
  const r = Math.max(1, (size - stroke) / 2);
  const c = 2 * Math.PI * r;
  const pct = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const offset = c * (1 - pct);
  const clampedMarker = marker != null && marker > 0 && marker < 1 ? marker : null;
  const markerAngle = clampedMarker != null ? (clampedMarker * 2 * Math.PI) - (Math.PI / 2) : 0;
  const mx = half + r * Math.cos(markerAngle);
  const my = half + r * Math.sin(markerAngle);

  const hasInner = innerValue !== undefined && innerValue !== null;
  const innerStroke = Math.max(2.5, Math.round(stroke * 0.54 * 10) / 10);
  const innerGap = Math.max(2.5, stroke * 0.48);
  const innerR = r - stroke / 2 - innerGap - innerStroke / 2;
  const showInner = hasInner && innerR > innerStroke;
  const innerC = showInner ? 2 * Math.PI * innerR : 0;
  const innerPct = showInner && innerMax > 0 ? Math.max(0, Math.min(1, innerValue / innerMax)) : 0;
  const innerOffset = innerC * (1 - innerPct);

  const outerStyle = glow
    ? { '--ring-from': c, filter: `drop-shadow(0 0 5px color-mix(in srgb, ${color} 48%, transparent))` }
    : { '--ring-from': c };
  const innerStyle = glow
    ? { '--ring-from': innerC, filter: `drop-shadow(0 0 4px color-mix(in srgb, ${innerColor} 42%, transparent))` }
    : { '--ring-from': innerC };

  return (
    <div className={cx('relative shrink-0', className)} style={{ width: size, height: size }} role={label ? 'img' : undefined} aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className={glow ? 'overflow-visible' : undefined} aria-hidden="true">
        <circle cx={half} cy={half} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        {pct > 0 && (
          <circle
            cx={half}
            cy={half}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={offset}
            transform={`rotate(-90 ${half} ${half})`}
            className="anim-ring"
            style={outerStyle}
          />
        )}
        {clampedMarker != null && (
          <circle cx={mx} cy={my} r={stroke * 0.36} fill={markerColor} />
        )}
        {showInner && (
          <>
            <circle
              cx={half}
              cy={half}
              r={innerR}
              fill="none"
              stroke={innerTrack ?? track}
              strokeWidth={innerStroke}
              opacity={innerTrack ? 1 : 0.72}
            />
            {innerPct > 0 && (
              <circle
                cx={half}
                cy={half}
                r={innerR}
                fill="none"
                stroke={innerColor}
                strokeWidth={innerStroke}
                strokeLinecap="round"
                strokeDasharray={innerC}
                strokeDashoffset={innerOffset}
                transform={`rotate(-90 ${half} ${half})`}
                className="anim-ring"
                style={innerStyle}
              />
            )}
          </>
        )}
      </svg>
      {children && <div className="absolute inset-0 flex items-center justify-center">{children}</div>}
    </div>
  );
});

// Multi-segment Liquid Glass donut chart. Segments fill clockwise from 12 o'clock with crisp optical gaps.
export const DonutRing = memo(function DonutRing({
  segments = [],
  size = 148,
  stroke = 14,
  track = 'var(--glass-track)',
  activeId = null,
  onSelect,
  children,
  className,
  label
}) {
  const [hoveredId, setHoveredId] = useState(null);
  const interactive = typeof onSelect === 'function';
  const currentActive = activeId != null ? activeId : (interactive ? hoveredId : null);

  const half = size / 2;
  const r = Math.max(1, (size - stroke) / 2);
  const c = 2 * Math.PI * r;
  const valid = segments.filter((s) => s && Number(s.value) > 0);
  const total = valid.reduce((sum, s) => sum + Number(s.value), 0);

  const gapPx = valid.length > 1 ? Math.min(Math.max(2.5, stroke * 0.24), c / (valid.length * 4)) : 0;
  const roundInset = stroke + gapPx;
  const canRound = valid.length <= 1 || valid.every((s) => (Number(s.value) / total) * c >= roundInset + 2);
  const linecap = canRound ? 'round' : 'butt';

  let acc = 0;
  const arcs = total > 0 ? valid.map((seg) => {
    const rawArc = (Number(seg.value) / total) * c;
    let dashLen;
    let startDeg;
    if (valid.length === 1) {
      dashLen = c;
      startDeg = -90;
    } else if (canRound) {
      const insetStart = roundInset / 2;
      dashLen = Math.max(0.5, rawArc - roundInset);
      startDeg = -90 + ((acc + insetStart) / c) * 360;
    } else {
      const insetStart = gapPx / 2;
      dashLen = Math.max(1, rawArc - gapPx);
      startDeg = -90 + ((acc + insetStart) / c) * 360;
    }
    acc += rawArc;
    return { seg, dashLen, startDeg };
  }) : [];

  return (
    <div
      className={cx('relative shrink-0', className)}
      style={{ width: size, height: size }}
      role={label ? (interactive ? 'group' : 'img') : undefined}
      aria-label={label}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="overflow-visible"
        aria-hidden={interactive ? undefined : 'true'}
        onMouseLeave={interactive ? () => setHoveredId(null) : undefined}
      >
        <circle cx={half} cy={half} r={r} fill="none" stroke={track} strokeWidth={stroke} aria-hidden="true" />
        {arcs.map(({ seg, dashLen, startDeg }, idx) => {
          const isActive = currentActive != null && currentActive === seg.id;
          const isDimmed = currentActive != null && !isActive;
          const segColor = seg.color || 'var(--brand)';
          return (
            <circle
              key={seg.id ?? idx}
              cx={half}
              cy={half}
              r={r}
              fill="none"
              stroke={segColor}
              strokeWidth={isActive ? stroke + 2 : stroke}
              strokeLinecap={linecap}
              strokeDasharray={`${dashLen} ${c}`}
              strokeDashoffset={0}
              transform={`rotate(${startDeg} ${half} ${half})`}
              opacity={isDimmed ? 0.3 : 1}
              pointerEvents={interactive ? 'stroke' : 'none'}
              role={interactive ? 'button' : undefined}
              tabIndex={interactive ? 0 : undefined}
              aria-label={interactive ? (seg.label || String(seg.id)) : undefined}
              onClick={interactive ? () => onSelect(seg) : undefined}
              onKeyDown={interactive ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(seg);
                }
              } : undefined}
              onMouseEnter={interactive ? () => setHoveredId(seg.id) : undefined}
              onFocus={interactive ? () => setHoveredId(seg.id) : undefined}
              onBlur={interactive ? () => setHoveredId((prev) => (prev === seg.id ? null : prev)) : undefined}
              className={cx('anim-ring', interactive && 'cursor-pointer outline-none')}
              style={{
                '--ring-from': dashLen,
                transition: 'opacity 0.22s ease, stroke-width 0.22s cubic-bezier(0.22, 1, 0.36, 1), filter 0.22s ease',
                filter: isActive ? `drop-shadow(0 0 6px color-mix(in srgb, ${segColor} 55%, transparent))` : undefined
              }}
            />
          );
        })}
      </svg>
      {children && <div className="absolute inset-0 flex items-center justify-center pointer-events-none">{children}</div>}
    </div>
  );
});
