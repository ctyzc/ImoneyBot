import { AlertTriangle, ChevronDown, CircleCheck, Info, Loader2, X, type LucideIcon } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { initials } from '../lib/format';
import { t } from '../lib/i18n';
import { useBackHandler } from '../lib/router';
import { haptic } from '../lib/telegram';
import { ApiError } from '../services/api';
import { errorText } from '../lib/i18n';

export function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const buttonStyles: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-on-accent',
  secondary: 'bg-surface-2 text-ink',
  ghost: 'bg-transparent text-accent-ink',
  danger: 'bg-danger-soft text-danger',
};

export function Button({
  variant = 'primary',
  size = 'md',
  loading,
  icon: Icon,
  className,
  children,
  disabled,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  loading?: boolean;
  icon?: LucideIcon;
}) {
  return (
    <button
      type="button"
      disabled={disabled || loading}
      className={cx(
        'press inline-flex items-center justify-center gap-2 rounded-xl font-bold select-none disabled:opacity-55',
        size === 'md' ? 'min-h-12 px-4 text-[15px]' : 'min-h-10 px-3 text-sm',
        buttonStyles[variant],
        className,
      )}
      {...props}
    >
      {loading ? <Loader2 size={18} className="animate-spin" aria-hidden /> : Icon ? <Icon size={18} aria-hidden /> : null}
      {children}
    </button>
  );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <section className={cx('rounded-2xl border border-line bg-surface p-4 shadow-card', className)}>{children}</section>;
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-2 flex min-h-8 items-center justify-between gap-3 px-1">
      <h2 className="text-[13px] font-bold tracking-wide text-ink-2 uppercase">{children}</h2>
      {action}
    </div>
  );
}

export function Avatar({ name, url, size = 40 }: { name: string; url?: string | null; size?: number }) {
  const [failed, setFailed] = useState(false);
  const style = { width: size, height: size, fontSize: Math.round(size * 0.38) };
  if (url && !failed) {
    return (
      <img
        src={url}
        alt=""
        style={style}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="shrink-0 rounded-full bg-surface-2 object-cover"
      />
    );
  }
  return (
    <span
      style={style}
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-accent-soft font-bold text-accent-ink"
    >
      {initials(name)}
    </span>
  );
}

export function AvatarStack({ users, max = 4 }: { users: { id: string; displayName: string; avatarUrl: string | null }[]; max?: number }) {
  const shown = users.slice(0, max);
  const rest = users.length - shown.length;
  return (
    <div className="flex items-center" aria-label={users.map((user) => user.displayName).join(', ')}>
      {shown.map((user, index) => (
        <span key={user.id} className={cx('rounded-full ring-2 ring-surface', index > 0 && '-ml-2')}>
          <Avatar name={user.displayName} url={user.avatarUrl} size={28} />
        </span>
      ))}
      {rest > 0 && (
        <span className="-ml-2 inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-surface-2 px-1 text-xs font-bold text-ink-2 ring-2 ring-surface">
          +{rest}
        </span>
      )}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div role="status" className="flex flex-col items-center justify-center gap-3 py-12 text-ink-2">
      <Loader2 size={26} className="animate-spin text-accent-ink" aria-hidden />
      <span className="text-sm">{label ?? t('common.loading')}</span>
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  text,
  action,
}: {
  icon: LucideIcon;
  title: string;
  text?: string;
  action?: ReactNode;
}) {
  return (
    <div className="anim-rise flex flex-col items-center px-4 py-10 text-center">
      <span className="mb-4 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-soft text-accent-ink">
        <Icon size={26} aria-hidden />
      </span>
      <h3 className="text-[17px] font-bold">{title}</h3>
      {text && <p className="mt-1.5 max-w-xs text-sm text-ink-2">{text}</p>}
      {action && <div className="mt-5 w-full max-w-xs">{action}</div>}
    </div>
  );
}

export function describeError(error: unknown): string {
  return error instanceof ApiError ? error.message : errorText('UNKNOWN');
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-4 px-4 py-10 text-center">
      <AlertTriangle size={28} className="text-danger" aria-hidden />
      <p className="max-w-xs text-sm text-ink-2">{describeError(error)}</p>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          {t('common.retry')}
        </Button>
      )}
    </div>
  );
}

export function Notice({
  tone = 'info',
  children,
  action,
}: {
  tone?: 'info' | 'warn' | 'danger' | 'ok';
  children: ReactNode;
  action?: ReactNode;
}) {
  const styles = {
    info: ['bg-surface-2 text-ink-2', Info],
    warn: ['bg-warn-soft text-warn', AlertTriangle],
    danger: ['bg-danger-soft text-danger', AlertTriangle],
    ok: ['bg-ok-soft text-ok', CircleCheck],
  } as const;
  const [style, Icon] = styles[tone];
  return (
    <div role={tone === 'danger' ? 'alert' : undefined} className={cx('flex items-start gap-2.5 rounded-xl px-3 py-2.5 text-sm', style)}>
      <Icon size={18} className="mt-0.5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        {children}
        {action && <div className="mt-2">{action}</div>}
      </div>
    </div>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-bold text-ink-2">
        {label}
      </label>
      {children(id)}
      {error ? (
        <p role="alert" className="mt-1.5 text-[13px] text-danger">
          {error}
        </p>
      ) : hint ? (
        <p className="mt-1.5 text-[13px] text-ink-3">{hint}</p>
      ) : null}
    </div>
  );
}

export const inputClass =
  'w-full min-h-12 rounded-xl border border-line bg-surface-2 px-3.5 outline-none transition-colors placeholder:text-ink-3 focus:border-accent-ink focus:bg-surface';

export function TextInput({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cx(inputClass, className)} {...props} />;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  stretch = true,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label?: string;
  stretch?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cx('no-scrollbar flex gap-1 overflow-x-auto rounded-xl bg-surface-2 p-1')}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => {
              if (!selected) haptic('tap');
              onChange(option.value);
            }}
            className={cx(
              'press min-h-10 rounded-lg font-bold whitespace-nowrap',
              // Растянутые варианты делят ширину поровну и обязаны помещаться даже на узком экране.
              stretch ? 'min-w-0 flex-1 px-1 text-[13px]' : 'shrink-0 px-3 text-sm',
              selected ? 'bg-surface text-accent-ink shadow-card' : 'text-ink-2',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Редкое скрыто: содержимое появляется и загружает данные только после открытия. */
export function Disclosure({
  title,
  value,
  defaultOpen = false,
  forceOpen = false,
  children,
}: {
  title: string;
  value?: string;
  defaultOpen?: boolean;
  forceOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const visible = open || forceOpen;
  return (
    <div>
      <button
        type="button"
        aria-expanded={visible}
        onClick={() => setOpen(!visible)}
        className="press flex min-h-11 w-full items-center gap-3 text-left text-sm font-bold text-ink-2"
      >
        <span className="shrink-0">{title}</span>
        <span className="min-w-0 flex-1 truncate text-right font-normal text-ink-3">{value}</span>
        <ChevronDown size={18} className={cx('shrink-0 transition-transform duration-200', visible && 'rotate-180')} aria-hidden />
      </button>
      {visible && <div className="anim-rise mt-2 flex flex-col gap-3">{children}</div>}
    </div>
  );
}

export function Chip({
  selected,
  onClick,
  children,
  className,
  disabled,
}: {
  selected?: boolean;
  onClick?: () => void;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={() => {
        haptic('tap');
        onClick?.();
      }}
      className={cx(
        'press inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl border px-3 text-sm font-bold',
        selected ? 'border-accent-ink bg-accent-soft text-accent-ink' : 'border-line bg-surface text-ink-2',
        className,
      )}
    >
      {children}
    </button>
  );
}

export function ProgressBar({ bp, over }: { bp: number; over?: boolean }) {
  const width = Math.min(100, bp / 100);
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(width)}
      className="h-2 overflow-hidden rounded-full bg-surface-2"
    >
      <div
        className={cx('h-full rounded-full transition-[width] duration-200', over ? 'bg-danger' : 'bg-accent')}
        style={{ width: `${width}%` }}
      />
    </div>
  );
}

/** Видимая часть экрана: над клавиатурой и с учётом прокрутки страницы системой. */
const VISIBLE_AREA = { top: 'var(--visual-top)', height: 'var(--visual-height)' };

export function Sheet({
  title,
  onClose,
  children,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useBackHandler(true, onClose);
  const dialogRef = useRef<HTMLDivElement>(null);

  // Лист сжимается при появлении клавиатуры, и поле ввода не должно оказаться за его краем.
  useEffect(() => {
    const viewport = window.visualViewport;
    const keepFocusVisible = () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && dialogRef.current?.contains(active)) active.scrollIntoView({ block: 'nearest' });
    };
    viewport?.addEventListener('resize', keepFocusVisible);
    return () => viewport?.removeEventListener('resize', keepFocusVisible);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-40">
      <div className="anim-fade absolute inset-0 bg-black/40" onClick={onClose} aria-hidden />
      <div className="pointer-events-none fixed inset-x-0 flex flex-col justify-end" style={VISIBLE_AREA}>
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          style={{ maxHeight: 'calc(100% - var(--safe-top) - 12px)' }}
          className="anim-sheet pointer-events-auto mx-auto flex min-h-0 w-full max-w-[560px] flex-col rounded-t-3xl bg-surface shadow-float"
        >
          <header className="flex shrink-0 items-center justify-between gap-3 px-4 pt-4 pb-2">
            <h2 className="text-lg font-bold">{title}</h2>
            <button
              type="button"
              aria-label={t('common.close')}
              onClick={onClose}
              className="press -mr-1 inline-flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-ink-2"
            >
              <X size={18} aria-hidden />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-2 pb-4">{children}</div>
          {footer && (
            <footer className="shrink-0 border-t border-line px-4 pt-3" style={{ paddingBottom: 'calc(12px + var(--sheet-safe-bottom))' }}>
              {footer}
            </footer>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({
  title,
  text,
  confirmLabel,
  danger,
  loading,
  onConfirm,
  onCancel,
  children,
  disabled,
}: {
  title: string;
  text?: string;
  confirmLabel: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
  disabled?: boolean;
}) {
  useBackHandler(true, onCancel);
  return createPortal(
    <div className="fixed inset-x-0 z-50 flex items-center justify-center p-4" style={VISIBLE_AREA}>
      <div className="anim-fade fixed inset-0 bg-black/45" onClick={onCancel} aria-hidden />
      <div role="alertdialog" aria-modal="true" aria-label={title} className="anim-dialog relative w-full max-w-sm rounded-2xl bg-surface p-5 shadow-float">
        <h2 className="text-[17px] font-bold">{title}</h2>
        {text && <p className="mt-2 text-sm text-ink-2">{text}</p>}
        {children && <div className="mt-3">{children}</div>}
        <div className="mt-5 flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} className="flex-1" loading={loading} disabled={disabled} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* Всплывающие сообщения */
interface ToastItem {
  id: number;
  text: string;
  tone: 'ok' | 'error';
  action?: { label: string; run: () => void };
}

let toasts: ToastItem[] = [];
let toastCounter = 0;
const toastListeners = new Set<() => void>();

function publishToasts(next: ToastItem[]): void {
  toasts = next;
  toastListeners.forEach((listener) => listener());
}

export function toast(text: string, options?: { tone?: 'ok' | 'error'; action?: ToastItem['action'] }): void {
  toastCounter += 1;
  const id = toastCounter;
  const tone = options?.tone ?? 'ok';
  haptic(tone === 'ok' ? 'success' : 'error');
  publishToasts([...toasts.slice(-1), { id, text, tone, ...(options?.action ? { action: options.action } : {}) }]);
  window.setTimeout(() => publishToasts(toasts.filter((item) => item.id !== id)), options?.action ? 6000 : 3000);
}

export function toastError(error: unknown): void {
  toast(describeError(error), { tone: 'error' });
}

export function ToastHost() {
  const items = useSyncExternalStore(
    (listener) => {
      toastListeners.add(listener);
      return () => toastListeners.delete(listener);
    },
    () => toasts,
  );
  return createPortal(
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 z-[60] mx-auto flex w-full max-w-[560px] flex-col gap-2 px-4"
      style={{ top: 'calc(var(--safe-top) + 12px)' }}
    >
      {items.map((item) => (
        <div key={item.id} className="anim-rise pointer-events-auto flex items-center gap-2.5 rounded-xl border border-line bg-surface px-3.5 py-3 text-sm font-bold shadow-float">
          {item.tone === 'ok' ? (
            <CircleCheck size={18} className="shrink-0 text-ok" aria-hidden />
          ) : (
            <AlertTriangle size={18} className="shrink-0 text-danger" aria-hidden />
          )}
          <span className="min-w-0 flex-1">{item.text}</span>
          {item.action && (
            <button
              type="button"
              className="press min-h-8 shrink-0 rounded-lg px-2 text-accent-ink"
              onClick={() => {
                publishToasts(toasts.filter((other) => other.id !== item.id));
                item.action!.run();
              }}
            >
              {item.action.label}
            </button>
          )}
        </div>
      ))}
    </div>,
    document.body,
  );
}
