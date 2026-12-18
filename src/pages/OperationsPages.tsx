import { palette } from '../themes/palette.ts';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, Bell, CreditCard, Download, ExternalLink, RefreshCw, Save, Search, ShieldAlert, Upload, XCircle } from 'lucide-react';
import {
  Avatar,
  cn,
  ConfirmDialog,
  dangerBtnClass,
  EmptyState,
  ErrorState,
  Field,
  formatShortDate,
  inputClass,
  PageHeader,
  PaginationBar,
  secondaryBtnClass,
  selectClass,
  SkeletonRows,
  StatusText,
} from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest, downloadAuthenticatedFile, uploadTenantFile } from '../services/api.ts';
import { BrandPrimaryButton, BrandProgressFill } from '../themes/BrandTheme.tsx';
import type { NotificationPreferences, SessionPayload } from '../types/index.ts';
import { DEFAULT_NOTIFICATION_PREFERENCES } from '../types/index.ts';

interface AuditRow {
  id: string;
  event: string;
  category: string;
  outcome: 'success' | 'denied' | 'failure';
  actorEmail?: string;
  actorName?: string;
  resourceType?: string;
  resourceId?: string;
  ip?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

interface SecurityEventRow {
  id: string;
  eventType: string;
  severity: string;
  description: string;
  actorEmail?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

function formatAuditDetails(meta?: Record<string, unknown>): string {
  if (!meta) return '—';
  const entries = Object.entries(meta).filter(([, v]) => v !== null && v !== undefined && v !== '');
  if (entries.length === 0) return '—';
  return entries
    .slice(0, 3)
    .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(', ');
}

export const SecurityCenterPage: React.FC = () => {
  const PAGE_SIZE = 30;
  const [tab, setTab] = useState<'audit' | 'security'>('audit');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [logs, setLogs] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [summary, setSummary] = useState({ success7d: 0, denied7d: 0, failure7d: 0, crossTenantBlocked: 0 });
  const [q, setQ] = useState('');
  const [outcome, setOutcome] = useState('');
  const [category, setCategory] = useState('');

  const [secEvents, setSecEvents] = useState<SecurityEventRow[]>([]);
  const [secTotal, setSecTotal] = useState(0);
  const [secPage, setSecPage] = useState(1);
  const [severity, setSeverity] = useState('all');
  const [secLoading, setSecLoading] = useState(false);
  const [secError, setSecError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (q.trim()) params.set('q', q.trim());
      if (outcome) params.set('outcome', outcome);
      if (category) params.set('category', category);
      const res = await apiRequest<{ logs: AuditRow[]; total?: number; summary: typeof summary }>(`/api/audit?${params.toString()}`);
      const list = res.logs || [];
      setLogs(list);
      setTotal(typeof res.total === 'number' ? res.total : list.length);
      setSummary(res.summary || { success7d: 0, denied7d: 0, failure7d: 0, crossTenantBlocked: 0 });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [page, q, outcome, category]);

  const loadSecurityEvents = useCallback(async () => {
    setSecLoading(true);
    setSecError('');
    try {
      const params = new URLSearchParams({ page: String(secPage), pageSize: String(PAGE_SIZE) });
      if (severity !== 'all') params.set('severity', severity);
      const res = await apiRequest<{ events: SecurityEventRow[]; total?: number }>(`/api/audit/security-events?${params.toString()}`);
      const list = res.events || [];
      setSecEvents(list);
      setSecTotal(typeof res.total === 'number' ? res.total : list.length);
    } catch (err) {
      setSecError(err instanceof Error ? err.message : 'Unable to load security events.');
    } finally {
      setSecLoading(false);
    }
  }, [secPage, severity]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 150);
    return () => clearTimeout(t);
  }, [load]);

  useEffect(() => {
    if (tab === 'security') void loadSecurityEvents();
  }, [tab, loadSecurityEvents]);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Security center"
        description="Tenant-scoped immutable audit trail and security event feed recording authentication, RBAC edits, escalations blocked, workforce decisions, and isolation checks."
        actions={
          <button type="button" onClick={() => void downloadAuthenticatedFile('/api/audit/export', 'audit-logs.csv')} className={secondaryBtnClass}>
            <Download className="h-4 w-4" />
            Export CSV
          </button>
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: 'Successful (7d)', value: summary.success7d },
          { label: 'Denied (7d)', value: summary.denied7d },
          { label: 'Failed (7d)', value: summary.failure7d },
          { label: 'Cross-tenant blocked', value: summary.crossTenantBlocked },
        ].map((item) => (
          <div key={item.label} className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800/80 dark:bg-panel">
            <p className="text-xs text-slate-500 dark:text-muted">{item.label}</p>
            <p className="mt-1 font-display text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">{item.value}</p>
          </div>
        ))}
      </div>

      <div className="flex items-center gap-6 border-b border-slate-200 text-sm dark:border-slate-800">
        <button
          type="button"
          onClick={() => setTab('audit')}
          className={cn(
            '-mb-px border-b-2 pb-2.5 font-medium transition-colors',
            tab === 'audit'
              ? 'border-[var(--brand-primary)] text-slate-900 dark:text-slate-50'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-muted dark:hover:text-ivory'
          )}
        >
          Audit logs ({total})
        </button>
        <button
          type="button"
          onClick={() => setTab('security')}
          className={cn(
            '-mb-px inline-flex items-center gap-1.5 border-b-2 pb-2.5 font-medium transition-colors',
            tab === 'security'
              ? 'border-[var(--brand-primary)] text-slate-900 dark:text-slate-50'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-muted dark:hover:text-ivory'
          )}
        >
          <ShieldAlert className="h-3.5 w-3.5" />
          Security events
        </button>
      </div>

      {tab === 'audit' ? (
        <>
          <div className="grid gap-3 sm:grid-cols-12">
            <div className="relative sm:col-span-6">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
              <input
                type="search"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setPage(1);
                }}
                placeholder="Search event, actor email, or resource..."
                className={cn(inputClass, 'pl-9')}
              />
            </div>
            <div className="sm:col-span-3">
              <select
                value={outcome}
                onChange={(e) => {
                  setOutcome(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter outcome"
                className={selectClass}
              >
                <option value="">All outcomes</option>
                <option value="success">Success</option>
                <option value="denied">Denied</option>
                <option value="failure">Failure</option>
              </select>
            </div>
            <div className="sm:col-span-3">
              <select
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter category"
                className={selectClass}
              >
                <option value="">All categories</option>
                <option value="auth">Auth</option>
                <option value="security">Security</option>
                <option value="rbac">RBAC</option>
                <option value="users">Users</option>
                <option value="workspace">Workspace</option>
                <option value="workforce">Workforce</option>
                <option value="projects">Projects</option>
                <option value="billing">Billing</option>
              </select>
            </div>
          </div>

          {error && <ErrorState message={error} onRetry={() => void load()} />}
          {loading ? (
            <SkeletonRows count={6} />
          ) : logs.length === 0 ? (
            <EmptyState title="No audit events found" description="No entries match your active filters." />
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
              <table className="w-full min-w-[780px] text-left text-xs">
                <thead className="border-b border-slate-200 font-medium text-slate-500 dark:border-slate-800 dark:text-muted">
                  <tr>
                    <th className="px-4 py-3">Timestamp</th>
                    <th className="px-4 py-3">Event</th>
                    <th className="px-4 py-3">Category</th>
                    <th className="px-4 py-3">Outcome</th>
                    <th className="px-4 py-3">Actor</th>
                    <th className="px-4 py-3">Resource</th>
                    <th className="px-4 py-3">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {logs.map((l) => (
                    <tr key={l.id}>
                      <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-slate-500 whitespace-nowrap">
                        {new Date(l.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-900 dark:text-ivory">{l.event}</td>
                      <td className="px-4 py-2.5 capitalize text-slate-600 dark:text-muted">{l.category}</td>
                      <td className="px-4 py-2.5">
                        <StatusText status={l.outcome} />
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-600 dark:text-muted">{l.actorEmail || 'system'}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-500">{l.resourceType ? `${l.resourceType}${l.resourceId ? `:${l.resourceId.slice(-6)}` : ''}` : '—'}</td>
                      <td className="max-w-xs truncate px-4 py-2.5 font-mono text-[11px] text-slate-500" title={formatAuditDetails(l.metadata)}>
                        {formatAuditDetails(l.metadata)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <PaginationBar page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
          <p className="text-[11px] text-muted">Note: Client IP addresses are recorded only on server-side Supabase Edge Function events.</p>
        </>
      ) : (
        <>
          <div className="flex items-center justify-end">
            <select
              aria-label="Filter security event severity"
              value={severity}
              onChange={(e) => {
                setSeverity(e.target.value);
                setSecPage(1);
              }}
              className="w-48 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-ink"
            >
              <option value="all">All severities</option>
              <option value="info">Info</option>
              <option value="warning">Warning</option>
              <option value="high">High</option>
              <option value="critical">Critical</option>
            </select>
          </div>
          {secError && <ErrorState message={secError} onRetry={() => void loadSecurityEvents()} />}
          {secLoading ? (
            <SkeletonRows count={5} />
          ) : secEvents.length === 0 ? (
            <EmptyState title="No security events recorded" description="Authentication anomalies, login records, and blocked access attempts appear here." />
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
              <table className="w-full min-w-[720px] text-left text-xs">
                <thead className="border-b border-slate-200 font-medium text-slate-500 dark:border-slate-800 dark:text-muted">
                  <tr>
                    <th className="px-4 py-3">Timestamp</th>
                    <th className="px-4 py-3">Event type</th>
                    <th className="px-4 py-3">Severity</th>
                    <th className="px-4 py-3">Actor</th>
                    <th className="px-4 py-3">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {secEvents.map((ev) => (
                    <tr key={ev.id}>
                      <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-slate-500 whitespace-nowrap">
                        {new Date(ev.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-900 dark:text-ivory">{ev.eventType}</td>
                      <td className="px-4 py-2.5">
                        <span
                          className={cn(
                            'font-medium capitalize',
                            ev.severity === 'critical' || ev.severity === 'high'
                              ? 'text-rose-500'
                              : ev.severity === 'warning'
                                ? 'text-amber-500'
                                : 'text-slate-500'
                          )}
                        >
                          {ev.severity}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-600 dark:text-muted">{ev.actorEmail || 'system'}</td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-muted">{ev.description || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <PaginationBar page={secPage} pageSize={PAGE_SIZE} total={secTotal} onPageChange={setSecPage} />
        </>
      )}
    </div>
  );
};

interface BillingSummary {
  stripeConfigured: boolean;
  webhookConfigured: boolean;
  meterEventName: string;
  plan: { id: string; name: string; monthlyUsd: number; apiLimit: number; maxMembers?: number; maxStorageMb?: number; audience: string };
  plans: { id: string; name: string; monthlyUsd: number; apiLimit: number; maxMembers?: number; maxStorageMb?: number; audience: string }[];
  subscription: { status: string; hasCustomer: boolean; subscriptionId: string; cancelAtPeriodEnd?: boolean; currentPeriodEnd?: string | null };
  quotas?: { activeMembers: number; maxMembers: number; storageBytes: number; storageMb: number; maxStorageMb: number };
  usage: {
    monthKey: string;
    totalUnits: number;
    syncedUnits: number;
    pendingUnits: number;
    monthlyLimit: number;
    percentUsed: number;
    alertLevel: 'normal' | 'warning' | 'exceeded';
    daily: { date: string; units: number }[];
  };
  history: { id: string; stripeInvoiceId?: string; status: string; amountCents?: number; currency?: string; createdAt: string }[];
  recentEvents: { id: string; endpoint: string; method: string; statusCode: number; units: number; syncedToStripe: boolean; createdAt: string }[];
}

export const BillingPage: React.FC = () => {
  const { can, effectiveBranding } = useAuth();
  const { pushToast } = useToast();
  const primary = effectiveBranding?.primaryColor || palette.champagne;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState<BillingSummary | null>(null);
  const [busyAction, setBusyAction] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<BillingSummary>('/api/billing/summary');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load billing summary.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (kind: 'checkout' | 'portal' | 'sync' | 'cancel', extraBody?: Record<string, unknown>, actionKey?: string) => {
    setBusyAction(actionKey || kind);
    try {
      const res = await apiRequest<{ url?: string; synced?: number }>(`/api/billing/${kind}`, { method: 'POST', body: extraBody });
      if ((kind === 'checkout' || kind === 'portal') && res.url) {
        window.location.assign(res.url);
        return;
      }
      if (kind === 'cancel') {
        setCancelOpen(false);
        pushToast({ kind: 'info', title: 'Cancellation scheduled', description: 'Your subscription will remain active until the end of the current billing period.' });
      } else {
        pushToast({ kind: 'success', title: 'Usage sync complete', description: `Synced ${res.synced ?? 0} pending events.` });
      }
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Billing action unavailable', description: err instanceof Error ? err.message : undefined });
    } finally {
      setBusyAction('');
    }
  };

  const canEdit = can('billing.edit');

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Billing & metered usage"
        description="Durable, idempotent API usage metering with Stripe test-mode Billing Meters, Checkout, Customer Portal, and verified webhook reconciliation."
        actions={
          data && (
            <>
              <button
                type="button"
                disabled={!canEdit || busyAction === 'sync'}
                onClick={() => void runAction('sync')}
                className={secondaryBtnClass}
              >
                <RefreshCw className="h-4 w-4" />
                Sync usage
              </button>
              <button
                type="button"
                disabled={!canEdit || !data.subscription.hasCustomer || busyAction === 'portal'}
                onClick={() => void runAction('portal')}
                className={secondaryBtnClass}
              >
                <ExternalLink className="h-4 w-4" />
                Customer portal
              </button>
              <BrandPrimaryButton
                type="button"
                disabled={!canEdit || busyAction === 'checkout'}
                onClick={() => void runAction('checkout')}
                className="inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-sm font-medium"
              >
                <CreditCard className="h-4 w-4" />
                Stripe Checkout
              </BrandPrimaryButton>
            </>
          )
        }
      />

      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {loading ? (
        <SkeletonRows count={5} />
      ) : !data ? null : (
        <>
          {!data.stripeConfigured && (
            <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50/70 px-4 py-3 text-xs text-amber-900 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                <span className="font-semibold">Stripe customer not yet linked.</span> Configure <span className="font-mono">STRIPE_SECRET_KEY</span>, <span className="font-mono">STRIPE_WEBHOOK_SECRET</span>, and <span className="font-mono">STRIPE_PRICE_ID</span> in Supabase Dashboard → Edge Functions Secrets to enable live test-mode Checkout, Customer Portal, and meter syncing. No simulated payments are processed; metered usage events are stored durably in PostgreSQL <span className="font-mono">usage_events</span>.
              </p>
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-3">
            <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-2 dark:border-slate-800/80 dark:bg-panel">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-slate-500">Monthly API usage ({data.usage.monthKey})</p>
                  <p className="mt-1 font-display text-2xl font-semibold tabular-nums">
                    {data.usage.totalUnits.toLocaleString()}{' '}
                    <span className="text-sm font-normal text-muted">/ {data.usage.monthlyLimit.toLocaleString()} units</span>
                  </p>
                </div>
                <StatusText status={data.usage.alertLevel === 'normal' ? 'active' : data.usage.alertLevel} label={`${data.usage.percentUsed}% used`} />
              </div>
              <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                <BrandProgressFill
                  $percent={Math.min(100, data.usage.percentUsed)}
                  $color={data.usage.alertLevel === 'exceeded' ? '#EF4444' : data.usage.alertLevel === 'warning' ? '#F59E0B' : primary}
                  className="h-full rounded-full"
                />
              </div>
              <p className="mt-3 font-mono text-xs tabular-nums text-slate-500">
                Synced: {data.usage.syncedUnits.toLocaleString()} · Pending sync: {data.usage.pendingUnits.toLocaleString()} · Meter: {data.meterEventName}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
              <p className="text-xs text-slate-500">Active plan tier</p>
              <p className="mt-1 font-display text-2xl font-semibold">{data.plan.name}</p>
              <p className="mt-0.5 font-mono text-xs text-muted">${data.plan.monthlyUsd}/month · {data.plan.apiLimit.toLocaleString()} units</p>
              <div className="mt-4 space-y-1 text-xs text-slate-600 dark:text-muted">
                <p>Subscription: <StatusText status={data.subscription.status} /></p>
                {data.subscription.cancelAtPeriodEnd && (
                  <p className="text-amber-600 dark:text-amber-400">
                    Cancels at period end{data.subscription.currentPeriodEnd ? ` (${formatShortDate(data.subscription.currentPeriodEnd)})` : ''}.
                  </p>
                )}
                <p>Webhook secret: <span className="font-mono">{data.webhookConfigured ? 'configured' : 'unset'}</span></p>
                {!canEdit && <p className="pt-1 text-muted">Read-only billing view for your role.</p>}
              </div>
              {canEdit && data.subscription.subscriptionId && !data.subscription.cancelAtPeriodEnd && (
                <button
                  type="button"
                  onClick={() => setCancelOpen(true)}
                  className={cn(dangerBtnClass, 'mt-4 w-full justify-center text-xs')}
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Cancel subscription
                </button>
              )}
            </div>
          </div>

          {data.quotas && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800/80 dark:bg-panel">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-slate-600 dark:text-muted">Active seats</span>
                  <span className="font-mono tabular-nums text-slate-900 dark:text-ivory">
                    {data.quotas.activeMembers} / {data.quotas.maxMembers}
                  </span>
                </div>
                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <BrandProgressFill
                    $percent={data.quotas.maxMembers > 0 ? Math.min(100, (data.quotas.activeMembers / data.quotas.maxMembers) * 100) : 0}
                    $color={primary}
                    className="h-full rounded-full"
                  />
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800/80 dark:bg-panel">
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium text-slate-600 dark:text-muted">Storage usage</span>
                  <span className="font-mono tabular-nums text-slate-900 dark:text-ivory">
                    {data.quotas.storageMb.toFixed(1)} / {data.quotas.maxStorageMb} MB
                  </span>
                </div>
                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <BrandProgressFill
                    $percent={data.quotas.maxStorageMb > 0 ? Math.min(100, (data.quotas.storageMb / data.quotas.maxStorageMb) * 100) : 0}
                    $color={primary}
                    className="h-full rounded-full"
                  />
                </div>
              </div>
            </div>
          )}

          <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
            <h2 className="mb-4 font-display text-sm font-semibold">Daily metered volume</h2>
            <div className="h-52 w-full">
              {data.usage.daily.length === 0 ? (
                <p className="flex h-full items-center justify-center text-xs text-slate-500">No usage recorded yet this month.</p>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={data.usage.daily}>
                    <CartesianGrid strokeDasharray="3 3" stroke={palette.muted} strokeOpacity={0.25} />
                    <XAxis dataKey="date" tick={{ fontSize: 10, fill: palette.muted }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: palette.muted }} />
                    <Tooltip />
                    <Area type="monotone" dataKey="units" stroke={primary} fill={primary} fillOpacity={0.18} />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            {data.plans.map((p) => {
              const isCurrent = p.id === data.plan.id;
              return (
                <div
                  key={p.id}
                  className={cn(
                    'flex flex-col justify-between rounded-lg border bg-white p-4 dark:bg-panel',
                    isCurrent ? 'border-[var(--brand-primary)]' : 'border-slate-200 dark:border-slate-800/80'
                  )}
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <p className="font-display text-sm font-semibold">{p.name}</p>
                      {isCurrent && <span className="text-xs font-medium text-[var(--brand-link)]">Current</span>}
                    </div>
                    <p className="mt-1 font-mono text-xl font-semibold tabular-nums">${p.monthlyUsd}<span className="text-xs font-normal text-muted">/mo</span></p>
                    <p className="mt-1 text-xs text-slate-500">{p.audience}</p>
                    <p className="mt-3 font-mono text-xs text-muted">
                      {p.apiLimit.toLocaleString()} API units/mo
                      {p.maxMembers ? ` · ${p.maxMembers} seats` : ''}
                      {p.maxStorageMb ? ` · ${p.maxStorageMb >= 1024 ? `${Math.round(p.maxStorageMb / 1024)} GB` : `${p.maxStorageMb} MB`}` : ''}
                    </p>
                  </div>
                  {canEdit && !isCurrent && (
                    <button
                      type="button"
                      disabled={busyAction === `checkout:${p.id}`}
                      onClick={() => void runAction('checkout', { planKey: p.id }, `checkout:${p.id}`)}
                      className={cn(secondaryBtnClass, 'mt-4 w-full justify-center text-xs')}
                    >
                      {busyAction === `checkout:${p.id}` ? 'Opening checkout…' : p.monthlyUsd > data.plan.monthlyUsd ? 'Upgrade' : 'Select plan'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
              <h2 className="mb-3 font-display text-sm font-semibold">Invoice & webhook history</h2>
              {data.history.length === 0 ? (
                <p className="text-xs text-slate-500">No Stripe webhook billing records received yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800/70">
                  {data.history.map((h) => (
                    <div key={h.id} className="flex items-center justify-between py-2.5">
                      <div>
                        <p className="font-mono text-slate-800 dark:text-ivory">{h.stripeInvoiceId || h.id.slice(-8)}</p>
                        <p className="text-[11px] text-muted">{formatShortDate(h.createdAt)}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono tabular-nums">${((h.amountCents || 0) / 100).toFixed(2)} {(h.currency || 'usd').toUpperCase()}</p>
                        <StatusText status={h.status} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
              <h2 className="mb-3 font-display text-sm font-semibold">Recent metered events</h2>
              {data.recentEvents.length === 0 ? (
                <p className="text-xs text-slate-500">No recent API usage events.</p>
              ) : (
                <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto text-xs dark:divide-slate-800/70">
                  {data.recentEvents.map((e) => (
                    <div key={e.id} className="flex items-center justify-between gap-2 py-2">
                      <span className="truncate font-mono text-[11px] text-slate-700 dark:text-muted">
                        {e.method} {e.endpoint}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">
                        {e.statusCode} · {e.units}u · {e.syncedToStripe ? 'synced' : 'pending'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      <ConfirmDialog
        open={cancelOpen}
        title="Cancel subscription at period end?"
        description="Your workspace keeps access until the end of the current Stripe billing cycle, and no further renewals will be charged."
        confirmLabel="Cancel subscription"
        danger
        busy={busyAction === 'cancel'}
        onConfirm={() => void runAction('cancel')}
        onCancel={() => setCancelOpen(false)}
      />
    </div>
  );
};

const ALL_MODULES: { key: string; label: string; desc: string }[] = [
  { key: 'channels', label: 'Channels & threads', desc: 'Public, private, and department messaging rooms.' },
  { key: 'direct_messages', label: 'Direct messages', desc: '1-to-1 and group private conversations.' },
  { key: 'projects', label: 'Projects & tasks', desc: 'Kanban boards, milestones, approvals, and task lists.' },
  { key: 'calendar', label: 'Calendar', desc: 'Deadlines, milestones, and scheduled availability.' },
  { key: 'files', label: 'Shared files', desc: 'Private Supabase Storage uploads and signed downloads.' },
  { key: 'announcements', label: 'Announcements', desc: 'Pinned company-wide and team broadcasts.' },
  { key: 'workforce', label: 'Workforce (Leave & WFH)', desc: 'Self-service requests and scoped manager approvals.' },
  { key: 'analytics', label: 'Analytics', desc: 'Operational charts and CSV exports.' },
  { key: 'branding', label: 'Branding studio', desc: 'White-label palette, logos, and login messaging.' },
  { key: 'billing', label: 'Billing & usage', desc: 'Metered usage tracking and Stripe test-mode billing.' },
  { key: 'security', label: 'Security center', desc: 'Audit log browser and CSV export.' },
];

const WORK_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const SettingsPage: React.FC = () => {
  const { reloadMe } = useAuth();
  const { pushToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [companyName, setCompanyName] = useState('');
  const [industry, setIndustry] = useState('');
  const [size, setSize] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [workDays, setWorkDays] = useState<string[]>(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  const [allowViewerReactions, setAllowViewerReactions] = useState(false);
  const [leavePolicy, setLeavePolicy] = useState({ annual: 18, sick: 10, casual: 8, emergency: 4, other: 3 });
  const [modulesEnabled, setModulesEnabled] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{
        settings: {
          timezone?: string;
          workDays?: string[];
          allowViewerReactions?: boolean;
          leavePolicy?: typeof leavePolicy;
          modulesEnabled?: Record<string, boolean>;
        };
        tenant: { name: string; industry?: string; size?: string; modulesEnabled?: Record<string, boolean> };
      }>('/api/tenants/settings');
      setCompanyName(res.tenant.name || '');
      setIndustry(res.tenant.industry || '');
      setSize(res.tenant.size || '');
      setTimezone(res.settings.timezone || 'UTC');
      setWorkDays(res.settings.workDays || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
      setAllowViewerReactions(Boolean(res.settings.allowViewerReactions));
      if (res.settings.leavePolicy) setLeavePolicy(res.settings.leavePolicy);
      const merged: Record<string, boolean> = {};
      for (const m of ALL_MODULES) {
        merged[m.key] = (res.tenant.modulesEnabled?.[m.key] ?? res.settings.modulesEnabled?.[m.key]) !== false;
      }
      setModulesEnabled(merged);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await apiRequest('/api/tenants/settings', {
        method: 'PATCH',
        body: {
          companyName: companyName.trim(),
          industry: industry.trim(),
          size: size.trim(),
          timezone: timezone.trim(),
          workDays,
          allowViewerReactions,
          leavePolicy,
          modulesEnabled,
        },
      });
      await reloadMe();
      pushToast({ kind: 'success', title: 'Settings saved', description: 'Workspace modules and policies updated.' });
    } catch (err) {
      pushToast({ kind: 'error', title: 'Save failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title="Company settings"
        description="Configure organization metadata, work schedule, leave policy defaults, and Adaptive Workspace modules enforced on both client and server."
        actions={
          <BrandPrimaryButton type="button" disabled={saving || loading} onClick={() => void handleSave()} className="inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium">
            <Save className="h-4 w-4" />
            {saving ? 'Saving…' : 'Save settings'}
          </BrandPrimaryButton>
        }
      />

      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {loading ? (
        <SkeletonRows count={5} />
      ) : (
        <>
          <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-4 dark:border-slate-800/80 dark:bg-panel">
            <h2 className="font-display text-sm font-semibold">Organization profile</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Company name" htmlFor="st-name">
                <input id="st-name" type="text" value={companyName} onChange={(e) => setCompanyName(e.target.value)} className={inputClass} />
              </Field>
              <Field label="Industry" htmlFor="st-ind">
                <input id="st-ind" type="text" value={industry} onChange={(e) => setIndustry(e.target.value)} className={inputClass} />
              </Field>
              <Field label="Company size" htmlFor="st-size">
                <select id="st-size" value={size} onChange={(e) => setSize(e.target.value)} className={selectClass}>
                  <option value="1-10">1–10</option>
                  <option value="11-50">11–50</option>
                  <option value="51-200">51–200</option>
                  <option value="201-500">201–500</option>
                  <option value="500+">500+</option>
                </select>
              </Field>
              <Field label="Default timezone" htmlFor="st-tz">
                <input id="st-tz" type="text" value={timezone} onChange={(e) => setTimezone(e.target.value)} className={inputClass} placeholder="UTC" />
              </Field>
            </div>
            <Field label="Standard work days">
              <div className="flex flex-wrap gap-3 text-xs">
                {WORK_DAYS.map((day) => (
                  <label key={day} className="flex items-center gap-1.5 text-slate-700 dark:text-muted">
                    <input
                      type="checkbox"
                      checked={workDays.includes(day)}
                      onChange={() => setWorkDays((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]))}
                    />
                    {day}
                  </label>
                ))}
              </div>
            </Field>
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-muted">
              <input type="checkbox" checked={allowViewerReactions} onChange={(e) => setAllowViewerReactions(e.target.checked)} />
              Allow read-only Viewer role to add emoji reactions to messages
            </label>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-4 dark:border-slate-800/80 dark:bg-panel">
            <h2 className="font-display text-sm font-semibold">Default annual leave allowances (days)</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {(['annual', 'sick', 'casual', 'emergency', 'other'] as const).map((k) => (
                <Field key={k} label={k.charAt(0).toUpperCase() + k.slice(1)} htmlFor={`lp-${k}`}>
                  <input
                    id={`lp-${k}`}
                    type="number"
                    min={0}
                    max={90}
                    value={leavePolicy[k]}
                    onChange={(e) => setLeavePolicy((prev) => ({ ...prev, [k]: Math.max(0, Math.min(90, Number(e.target.value) || 0)) }))}
                    className={cn(inputClass, 'font-mono tabular-nums')}
                  />
                </Field>
              ))}
            </div>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-4 dark:border-slate-800/80 dark:bg-panel">
            <div>
              <h2 className="font-display text-sm font-semibold">Adaptive workspace modules</h2>
              <p className="mt-0.5 text-xs text-slate-500">Disabled modules disappear from navigation and are blocked by RLS policies and RPCs.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {ALL_MODULES.map((m) => (
                <label key={m.key} className="flex cursor-pointer items-start justify-between gap-3 rounded-md border border-slate-200 p-3 dark:border-slate-800">
                  <div>
                    <p className="text-xs font-medium text-slate-900 dark:text-ivory">{m.label}</p>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-muted">{m.desc}</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={modulesEnabled[m.key] !== false}
                    onChange={(e) => setModulesEnabled((prev) => ({ ...prev, [m.key]: e.target.checked }))}
                    className="mt-0.5 h-4 w-4 shrink-0"
                  />
                </label>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
};

const NOTIFICATION_PREF_ITEMS: { key: keyof NotificationPreferences; label: string; desc: string }[] = [
  { key: 'messages', label: 'Direct & channel messages', desc: 'Alerts for new direct messages and thread replies.' },
  { key: 'mentions', label: '@mentions', desc: 'Alerts when someone mentions you or @channel.' },
  { key: 'invitations', label: 'Workspace invitations', desc: 'Updates when invitations are sent or accepted.' },
  { key: 'projects', label: 'Projects', desc: 'Membership changes, status updates, and milestones.' },
  { key: 'tasks', label: 'Tasks', desc: 'Assignments, status transitions, comments, and approvals.' },
  { key: 'deadlines', label: 'Approaching deadlines', desc: 'Reminders for tasks and milestones due soon.' },
  { key: 'workforce', label: 'Workforce (Leave & WFH)', desc: 'New requests in your approval scope and decisions.' },
  { key: 'announcements', label: 'Announcements', desc: 'Company-wide, department, and team broadcasts.' },
  { key: 'security', label: 'Security alerts', desc: 'Login events, role changes, and denied access notices.' },
];

export const ProfilePage: React.FC = () => {
  const { user, workspace, role, permissions, workspaces, applySession, accessToken } = useAuth();
  const { pushToast } = useToast();

  const [name, setName] = useState(user?.name || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [timezone, setTimezone] = useState(user?.timezone || 'UTC');
  const [designation, setDesignation] = useState(user?.designation || '');
  const [bio, setBio] = useState(user?.bio || '');
  const [avatarUrl, setAvatarUrl] = useState(user?.avatarUrl || '');
  const [avatarPath, setAvatarPath] = useState(user?.avatarPath || '');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [saving, setSaving] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

  const [prefs, setPrefs] = useState<NotificationPreferences>({ ...DEFAULT_NOTIFICATION_PREFERENCES });
  const [prefsLoading, setPrefsLoading] = useState(true);
  const [savingPrefKey, setSavingPrefKey] = useState<string | null>(null);

  const [permQuery, setPermQuery] = useState('');
  const filteredPerms = useMemo(() => {
    const q = permQuery.trim().toLowerCase();
    return q ? permissions.filter((p) => p.toLowerCase().includes(q)) : permissions;
  }, [permissions, permQuery]);

  useEffect(() => {
    apiRequest<{ preferences: NotificationPreferences }>('/api/tenants/notifications/preferences')
      .then((res) => setPrefs({ ...DEFAULT_NOTIFICATION_PREFERENCES, ...(res.preferences || {}) }))
      .catch(() => {})
      .finally(() => setPrefsLoading(false));
  }, []);

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingAvatar(true);
    try {
      const up = await uploadTenantFile(file, 'employee-attachments', { scopeType: 'employee', filenamePrefix: 'avatar-' });
      const session = await apiRequest<SessionPayload>('/api/auth/profile', {
        method: 'PATCH',
        body: {
          name: name.trim(),
          phone: phone.trim(),
          timezone: timezone.trim(),
          designation: designation.trim(),
          bio: bio.trim(),
          avatarPath: up.storagePath,
          avatarUrl: '',
        },
      });
      setAvatarPath(up.storagePath);
      setAvatarUrl(session.user?.avatarUrl || up.signedUrl);
      applySession({ ...session, accessToken: accessToken || undefined });
      pushToast({ kind: 'success', title: 'Profile photo updated' });
    } catch (err) {
      pushToast({ kind: 'error', title: 'Photo upload failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setUploadingAvatar(false);
      e.target.value = '';
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const session = await apiRequest<SessionPayload>('/api/auth/profile', {
        method: 'PATCH',
        body: {
          name: name.trim(),
          phone: phone.trim(),
          timezone: timezone.trim(),
          designation: designation.trim(),
          bio: bio.trim(),
          avatarUrl: avatarPath ? '' : avatarUrl.trim(),
          avatarPath,
        },
      });
      applySession({ ...session, accessToken: accessToken || undefined });
      pushToast({ kind: 'success', title: 'Profile updated' });
    } catch (err) {
      pushToast({ kind: 'error', title: 'Update failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setSaving(false);
    }
  };

  const togglePref = async (key: keyof NotificationPreferences, checked: boolean) => {
    const prev = prefs;
    const next = { ...prefs, [key]: checked };
    setPrefs(next);
    setSavingPrefKey(key);
    try {
      const res = await apiRequest<{ preferences: NotificationPreferences }>('/api/tenants/notifications/preferences', {
        method: 'PATCH',
        body: { preferences: next },
      });
      setPrefs({ ...DEFAULT_NOTIFICATION_PREFERENCES, ...(res.preferences || next) });
    } catch (err) {
      setPrefs(prev);
      pushToast({ kind: 'error', title: 'Preference update failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setSavingPrefKey(null);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwBusy(true);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      pushToast({ kind: 'success', title: 'Password updated' });
    } catch (err) {
      pushToast({ kind: 'error', title: 'Password change failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setPwBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Personal profile" description="Manage your global identity details, workspace title, password, notification preferences, and active permission set." />

      <div className="grid gap-6 lg:grid-cols-12">
        <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7 dark:border-slate-800/80 dark:bg-panel">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-2">
            <div className="flex items-center gap-3">
              <Avatar name={name || user?.name || 'User'} src={avatarUrl} size="lg" />
              <div>
                <p className="font-display text-base font-semibold">{user?.name}</p>
                <p className="font-mono text-xs text-slate-500">{user?.email}</p>
                <p className="text-xs text-muted">{role?.name} · {workspace?.name}</p>
              </div>
            </div>
            <label className={cn(secondaryBtnClass, 'cursor-pointer text-xs')}>
              <Upload className="h-3.5 w-3.5" />
              {uploadingAvatar ? 'Uploading…' : 'Upload photo'}
              <input type="file" accept="image/*" disabled={uploadingAvatar} onChange={(e) => void handleAvatarUpload(e)} className="hidden" />
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Full name" htmlFor="pr-name">
              <input id="pr-name" type="text" required value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
            </Field>
            <Field label="Designation" htmlFor="pr-desig">
              <input id="pr-desig" type="text" value={designation} onChange={(e) => setDesignation(e.target.value)} className={inputClass} />
            </Field>
            <Field label="Phone" htmlFor="pr-phone">
              <input id="pr-phone" type="text" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputClass} />
            </Field>
            <Field label="Timezone" htmlFor="pr-tz">
              <input id="pr-tz" type="text" value={timezone} onChange={(e) => setTimezone(e.target.value)} className={inputClass} />
            </Field>
          </div>
          <Field label="External avatar URL (optional)" htmlFor="pr-avatar" hint={avatarPath ? 'Using uploaded private photo. Paste an external URL here to override it.' : undefined}>
            <input
              id="pr-avatar"
              type="text"
              value={avatarPath ? '' : avatarUrl}
              onChange={(e) => {
                setAvatarUrl(e.target.value);
                setAvatarPath('');
              }}
              placeholder={avatarPath ? 'Uploaded photo active' : 'https://…'}
              className={inputClass}
            />
          </Field>
          <Field label="Bio" htmlFor="pr-bio">
            <textarea id="pr-bio" rows={3} value={bio} onChange={(e) => setBio(e.target.value)} className={inputClass} />
          </Field>
          <div className="flex justify-end">
            <BrandPrimaryButton type="submit" disabled={saving} className="rounded-md px-4 py-2 text-sm font-medium">
              {saving ? 'Saving…' : 'Save profile'}
            </BrandPrimaryButton>
          </div>
        </form>

        <div className="space-y-6 lg:col-span-5">
          <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
            <h2 className="font-display text-sm font-semibold">Change password</h2>
            <Field label="Current password" htmlFor="pw-cur">
              <input id="pw-cur" type="password" required value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className={inputClass} />
            </Field>
            <Field label="New password (min 8 chars)" htmlFor="pw-new">
              <input id="pw-new" type="password" required minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={inputClass} />
            </Field>
            <button type="submit" disabled={pwBusy} className={secondaryBtnClass}>
              {pwBusy ? 'Updating…' : 'Update password'}
            </button>
          </form>

          <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
            <h2 className="mb-3 font-display text-sm font-semibold">Workspace memberships ({workspaces.length})</h2>
            <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800/70">
              {workspaces.map((ws) => (
                <div key={ws.tenantId} className="flex items-center justify-between py-2">
                  <div>
                    <p className="font-medium text-slate-900 dark:text-ivory">{ws.name}</p>
                    <p className="font-mono text-[11px] text-muted">{ws.slug}.tenantos</p>
                  </div>
                  <span className="text-slate-600 dark:text-muted">{ws.roleName}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <section id="notifications" className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
        <div className="mb-3 flex items-center gap-2">
          <Bell className="h-4 w-4 text-muted" />
          <div>
            <h2 className="font-display text-sm font-semibold">Notification preferences</h2>
            <p className="text-xs text-slate-500">Choose which events generate notifications in {workspace?.name}. Saved per workspace membership.</p>
          </div>
        </div>
        {prefsLoading ? (
          <SkeletonRows count={3} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {NOTIFICATION_PREF_ITEMS.map((item) => (
              <label key={item.key} className="flex cursor-pointer items-start justify-between gap-3 rounded-md border border-slate-200 p-3 dark:border-slate-800">
                <div>
                  <p className="text-xs font-medium text-slate-900 dark:text-ivory">{item.label}</p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-muted">{item.desc}</p>
                </div>
                <input
                  type="checkbox"
                  disabled={savingPrefKey === item.key}
                  checked={prefs[item.key] !== false}
                  onChange={(e) => void togglePref(item.key, e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
              </label>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-sm font-semibold">Granted permissions in {workspace?.name} ({permissions.length})</h2>
          <input
            type="search"
            value={permQuery}
            onChange={(e) => setPermQuery(e.target.value)}
            placeholder="Filter keys..."
            className="w-56 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-ink"
          />
        </div>
        <div className="grid grid-cols-1 gap-1.5 font-mono text-xs text-slate-600 sm:grid-cols-2 lg:grid-cols-3 dark:text-muted">
          {filteredPerms.map((p) => (
            <div key={p} className="rounded border border-slate-100 px-2.5 py-1.5 dark:border-slate-800/70">
              {p}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
