import React, { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { AlertCircle, AlertTriangle, X } from 'lucide-react';
import { isSupabaseConfigured, SUPABASE_CONFIG_HINT } from '../lib/supabase.ts';
import { BrandSwatch, computeContrastForeground } from '../themes/BrandTheme.tsx';

export function cn(...inputs: (string | undefined | null | false)[]) {
  return twMerge(clsx(inputs));
}

export const inputClass =
  'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-muted transition-colors focus:border-[var(--brand-primary)] dark:border-slate-700/80 dark:bg-ink dark:text-ivory dark:placeholder:text-muted';

export const selectClass =
  'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 transition-colors focus:border-[var(--brand-primary)] dark:border-slate-700/80 dark:bg-ink dark:text-ivory';

export const secondaryBtnClass =
  'inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-panel dark:text-ivory dark:hover:bg-slate-800/80';

export const ghostBtnClass =
  'inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 dark:text-muted dark:hover:bg-slate-800/70 dark:hover:text-ivory';

export const dangerBtnClass =
  'inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-md border border-rose-300 bg-rose-50 px-3.5 py-2 text-sm font-medium text-rose-700 transition-colors hover:bg-rose-100 disabled:opacity-50 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/20';

export const BrandMark: React.FC<{ color?: string; size?: number; logoUrl?: string; name?: string }> = ({
  color = 'var(--brand-primary)',
  size = 24,
  logoUrl,
  name = 'TenantOS',
}) => {
  const [failed, setFailed] = useState(false);
  if (logoUrl && !failed) {
    return (
      <img
        src={logoUrl}
        alt={`${name} logo`}
        width={size}
        height={size}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="shrink-0 rounded object-cover"
      />
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true" className="shrink-0">
      <rect x="2" y="2" width="24" height="24" rx="6" fill={color} />
      <rect x="7" y="7" width="6" height="6" rx="1.5" fill={color.startsWith('#') ? computeContrastForeground(color) : 'var(--brand-primary-fg)'} />
      <rect x="15" y="7" width="6" height="6" rx="1.5" fill={color.startsWith('#') ? computeContrastForeground(color) : 'var(--brand-primary-fg)'} fillOpacity="0.55" />
      <rect x="7" y="15" width="6" height="6" rx="1.5" fill={color.startsWith('#') ? computeContrastForeground(color) : 'var(--brand-primary-fg)'} fillOpacity="0.55" />
      <rect x="15" y="15" width="6" height="6" rx="1.5" fill={color.startsWith('#') ? computeContrastForeground(color) : 'var(--brand-primary-fg)'} fillOpacity="0.9" />
    </svg>
  );
};

export function initialsOf(name: string): string {
  const parts = (name || '?').trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

export const Avatar: React.FC<{
  name: string;
  src?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  online?: boolean;
}> = ({ name, src, size = 'sm', online }) => {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setBroken(false);
  }, [src]);
  const dims =
    size === 'xs'
      ? 'h-6 w-6 text-[10px]'
      : size === 'sm'
        ? 'h-8 w-8 text-xs'
        : size === 'md'
          ? 'h-10 w-10 text-sm'
          : 'h-14 w-14 text-base';

  return (
    <span className={cn('relative inline-flex shrink-0 items-center justify-center rounded-full bg-slate-200 font-medium text-slate-700 dark:bg-slate-800 dark:text-ivory', dims)}>
      {src && !broken ? (
        <img
          src={src}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="h-full w-full rounded-full object-cover"
        />
      ) : (
        <span aria-hidden="true">{initialsOf(name)}</span>
      )}
      {online && (
        <BrandSwatch
          $color="#10B981"
          title="Online"
          className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full ring-2 ring-white dark:ring-panel"
        />
      )}
    </span>
  );
};

export const PageHeader: React.FC<{
  title: string;
  description?: string;
  actions?: React.ReactNode;
}> = ({ title, description, actions }) => (
  <div className="mb-6 flex flex-col gap-3 border-b border-slate-200 pb-5 sm:flex-row sm:items-end sm:justify-between dark:border-slate-800/80">
    <div className="min-w-0">
      <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">{title}</h1>
      {description && <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-muted">{description}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
  </div>
);

export const SkeletonRows: React.FC<{ count?: number }> = ({ count = 5 }) => (
  <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-800/80 dark:border-slate-800/80 dark:bg-panel">
    {Array.from({ length: count }).map((_, i) => (
      <div key={i} className="flex items-center justify-between gap-4 px-4 py-3.5">
        <div className="h-4 w-1/3 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
        <div className="h-4 w-1/5 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
        <div className="h-4 w-16 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
      </div>
    ))}
  </div>
);

export const EmptyState: React.FC<{
  title: string;
  description: string;
  action?: React.ReactNode;
}> = ({ title, description, action }) => (
  <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-slate-300 bg-white/60 px-6 py-12 text-center dark:border-slate-800 dark:bg-panel/50">
    <p className="font-display text-base font-medium text-slate-900 dark:text-ivory">{title}</p>
    <p className="mt-1 max-w-md text-sm text-slate-600 dark:text-muted">{description}</p>
    {action && <div className="mt-4">{action}</div>}
  </div>
);

export const ErrorState: React.FC<{ message: string; onRetry?: () => void }> = ({ message, onRetry }) => (
  <div className="flex flex-col items-start justify-between gap-3 rounded-lg border border-rose-300/70 bg-rose-50/70 p-4 text-sm text-rose-800 sm:flex-row sm:items-center dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
    <div className="flex items-center gap-2.5">
      <AlertCircle className="h-4 w-4 shrink-0 text-rose-500" />
      <span>{message}</span>
    </div>
    {onRetry && (
      <button type="button" onClick={onRetry} className={secondaryBtnClass}>
        Retry
      </button>
    )}
  </div>
);

export const SupabaseConfigBanner: React.FC<{ className?: string }> = ({ className }) => {
  if (isSupabaseConfigured) return null;
  return (
    <div
      role="status"
      className={cn(
        'flex items-start gap-2.5 rounded-lg border border-amber-300/80 bg-amber-50/90 px-3.5 py-3 text-xs text-amber-900 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-200',
        className
      )}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
      <div>
        <p className="font-semibold">Supabase connection required</p>
        <p className="mt-0.5 leading-relaxed opacity-90">{SUPABASE_CONFIG_HINT}</p>
      </div>
    </div>
  );
};

export const StatusText: React.FC<{ status: string; label?: string }> = ({ status, label }) => {
  const s = (status || '').toLowerCase();
  const color =
    s === 'active' || s === 'approved' || s === 'completed' || s === 'success' || s === 'paid' || s === 'on_track'
      ? 'text-emerald-600 dark:text-emerald-400'
      : s === 'pending' || s === 'in review' || s === 'at_risk' || s === 'clarification_requested' || s === 'warning' || s === 'in progress' || s === 'on_hold'
        ? 'text-amber-600 dark:text-amber-400'
        : s === 'suspended' || s === 'rejected' || s === 'blocked' || s === 'denied' || s === 'failure' || s === 'urgent' || s === 'exceeded' || s === 'revoked'
          ? 'text-rose-600 dark:text-rose-400'
          : 'text-slate-600 dark:text-muted';
  const text = label || status.replace(/_/g, ' ');
  return <span className={cn('text-xs font-medium capitalize whitespace-nowrap', color)}>{text}</span>;
};

export const Field: React.FC<{ label: string; hint?: string; htmlFor?: string; children: React.ReactNode }> = ({
  label,
  hint,
  htmlFor,
  children,
}) => (
  <div className="space-y-1.5">
    <label htmlFor={htmlFor} className="block text-xs font-medium text-slate-700 dark:text-muted">
      {label}
    </label>
    {children}
    {hint && <p className="text-xs text-slate-500 dark:text-muted">{hint}</p>}
  </div>
);

export const Modal: React.FC<{
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  maxWidth?: string;
  children: React.ReactNode;
}> = ({ open, title, description, onClose, maxWidth = 'max-w-lg', children }) => {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={cn('max-h-[90vh] w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-panel', maxWidth)}>
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-50">{title}</h2>
            {description && <p className="mt-0.5 text-xs text-slate-600 dark:text-muted">{description}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded p-1 text-muted hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-ivory"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
};

export const ConfirmDialog: React.FC<{
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = true,
  busy = false,
  onConfirm,
  onCancel,
}) => (
  <Modal open={open} title={title} onClose={() => { if (!busy) onCancel(); }} maxWidth="max-w-md">
    <p className="text-sm leading-relaxed text-slate-600 dark:text-muted">{description}</p>
    <div className="mt-5 flex items-center justify-end gap-2">
      <button type="button" disabled={busy} onClick={onCancel} className={secondaryBtnClass}>
        {cancelLabel}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={onConfirm}
        className={
          danger
            ? dangerBtnClass
            : 'inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-md bg-[var(--brand-primary)] px-3.5 py-2 text-sm font-medium text-[var(--brand-primary-fg)] transition-opacity hover:opacity-90 disabled:opacity-50'
        }
      >
        {busy ? 'Working…' : confirmLabel}
      </button>
    </div>
  </Modal>
);

export const PaginationBar: React.FC<{
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
}> = ({ page, pageSize, total, onPageChange }) => {
  if (total <= pageSize) return null;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(total, page * pageSize);
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 text-xs text-slate-600 dark:border-slate-800 dark:text-muted">
      <span className="tabular-nums">
        Showing {start}–{end} of {total.toLocaleString()}
      </span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45 dark:border-slate-700 dark:bg-panel dark:text-ivory dark:hover:bg-slate-800"
        >
          Previous
        </button>
        <span className="font-mono tabular-nums text-[11px]">
          Page {page} / {totalPages}
        </span>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45 dark:border-slate-700 dark:bg-panel dark:text-ivory dark:hover:bg-slate-800"
        >
          Next
        </button>
      </div>
    </div>
  );
};

export function formatShortDate(value?: string | Date | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatTime(value?: string | Date | null): string {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
