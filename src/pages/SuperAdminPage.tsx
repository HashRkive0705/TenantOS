import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Database, LogOut, Moon, RefreshCw, ShieldAlert, ShieldCheck, Sun } from 'lucide-react';
import {
  ErrorState,
  formatShortDate,
  PageHeader,
  secondaryBtnClass,
  selectClass,
  SkeletonRows,
  StatusText,
} from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest } from '../services/api.ts';

interface AdminTenantRow {
  id: string;
  organizationId?: string;
  name: string;
  slug: string;
  email: string;
  industry?: string;
  size?: string;
  status: 'active' | 'suspended' | 'provisioning';
  plan: 'starter' | 'growth' | 'enterprise';
  monthlyApiLimit: number;
  memberCount: number;
  monthlyApiUnits: number;
  stripeConnected: boolean;
  createdAt: string;
}

interface AdminDashboardData {
  summary: {
    totalTenants: number;
    activeTenants: number;
    suspendedTenants: number;
    totalIdentities: number;
    activeMemberships: number;
    totalMonthlyApiUnits: number;
    estimatedMrrUsd: number;
    crossTenantBlocked: number;
    failedLogins24h: number;
  };
  health: {
    databaseEngine: string;
    postgresVersion: string;
    isolationMode: string;
    storageBuckets: number;
    authProvider: string;
    realtimeProvider: string;
  };
  tenants: AdminTenantRow[];
  auditLogs: {
    id: string;
    event: string;
    actorEmail?: string;
    targetTenantSlug?: string;
    outcome: string;
    createdAt: string;
  }[];
}

export const SuperAdminPage: React.FC = () => {
  const { user, themeMode, toggleTheme, logout } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [updatingId, setUpdatingId] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<AdminDashboardData>('/api/admin/dashboard', { tenantSlug: null });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load platform console.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateTenant = async (id: string, patch: { status?: 'active' | 'suspended'; plan?: 'starter' | 'growth' | 'enterprise' }) => {
    setUpdatingId(id);
    try {
      await apiRequest(`/api/admin/tenants/${id}`, { method: 'PATCH', tenantSlug: null, body: patch });
      pushToast({ kind: 'success', title: 'Tenant updated' });
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Update failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setUpdatingId('');
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/admin/login', { replace: true });
  };

  return (
    <div className="min-h-screen bg-ivory text-ink dark:bg-ink dark:text-ivory">
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-slate-200 bg-white px-6 dark:border-slate-800 dark:bg-panel">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-ink text-ivory dark:bg-slate-800">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <div>
            <p className="font-display text-sm font-semibold">TenantOS Platform Console</p>
            <p className="font-mono text-[11px] text-slate-500">Super Admin · {user?.email}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link to="/" className={secondaryBtnClass}>Public site</Link>
          <button type="button" onClick={toggleTheme} aria-label="Toggle theme" className={secondaryBtnClass}>
            {themeMode === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button type="button" onClick={() => void handleLogout()} className={secondaryBtnClass}>
            <LogOut className="h-4 w-4" />
            Sign out
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-6 py-8">
        <PageHeader
          title="Platform registry & governance"
          description="Manage workspace lifecycle, organization mappings, subscription tiers, and platform audit logs."
          actions={
            <button type="button" onClick={() => void load()} className={secondaryBtnClass}>
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>
          }
        />

        <div className="flex items-start gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-panel dark:text-muted">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
          <p>
            <span className="font-medium text-slate-900 dark:text-ivory">Strict tenant privacy boundary.</span>{' '}
            Super Admin sessions carry platform-level scope only and have no automatic access to tenant messages, private channels, files, projects, or confidential workforce records.
          </p>
        </div>

        {error && <ErrorState message={error} onRetry={() => void load()} />}
        {loading ? (
          <SkeletonRows count={6} />
        ) : !data ? null : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-4">
              {[
                { label: 'Active tenants', value: `${data.summary.activeTenants} / ${data.summary.totalTenants}` },
                { label: 'Suspended tenants', value: data.summary.suspendedTenants },
                { label: 'Global identities', value: data.summary.totalIdentities },
                { label: 'Active memberships', value: data.summary.activeMemberships },
                { label: 'Monthly API units', value: data.summary.totalMonthlyApiUnits.toLocaleString() },
                { label: 'Estimated plan MRR', value: `$${data.summary.estimatedMrrUsd.toLocaleString()}` },
                { label: 'Cross-tenant blocked', value: data.summary.crossTenantBlocked },
                { label: 'Failed logins (24h)', value: data.summary.failedLogins24h },
              ].map((kpi) => (
                <div key={kpi.label} className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800/80 dark:bg-panel">
                  <p className="text-xs text-slate-500 dark:text-muted">{kpi.label}</p>
                  <p className="mt-1 font-display text-2xl font-semibold tabular-nums">{kpi.value}</p>
                </div>
              ))}
            </div>

            <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
              <div className="mb-3 flex items-center gap-2">
                <Database className="h-4 w-4 text-slate-500" />
                <h2 className="font-display text-sm font-semibold">Platform backend status</h2>
              </div>
              <div className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-3">
                <div>
                  <p className="text-slate-500">Database engine</p>
                  <p className="mt-0.5 font-mono text-slate-900 dark:text-ivory">{data.health.databaseEngine}</p>
                </div>
                <div>
                  <p className="text-slate-500">PostgreSQL version</p>
                  <p className="mt-0.5 font-mono text-slate-900 dark:text-ivory">{data.health.postgresVersion || '—'}</p>
                </div>
                <div>
                  <p className="text-slate-500">Isolation model</p>
                  <p className="mt-0.5 font-mono text-slate-900 dark:text-ivory">{data.health.isolationMode}</p>
                </div>
                <div>
                  <p className="text-slate-500">Auth provider</p>
                  <p className="mt-0.5 font-mono text-slate-900 dark:text-ivory">{data.health.authProvider}</p>
                </div>
                <div>
                  <p className="text-slate-500">Realtime engine</p>
                  <p className="mt-0.5 font-mono text-slate-900 dark:text-ivory">{data.health.realtimeProvider}</p>
                </div>
                <div>
                  <p className="text-slate-500">Private storage buckets</p>
                  <p className="mt-0.5 font-mono tabular-nums text-slate-900 dark:text-ivory">{data.health.storageBuckets}</p>
                </div>
              </div>
            </section>

            <section>
              <h2 className="mb-3 font-display text-base font-semibold">Tenant registry ({data.tenants.length})</h2>
              <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
                <table className="w-full min-w-[880px] text-left text-xs">
                  <thead className="border-b border-slate-200 font-medium text-slate-500 dark:border-slate-800 dark:text-muted">
                    <tr>
                      <th className="px-4 py-3">Company</th>
                      <th className="px-4 py-3">Subdomain</th>
                      <th className="px-4 py-3">Organization</th>
                      <th className="px-4 py-3">Members</th>
                      <th className="px-4 py-3">Monthly usage</th>
                      <th className="px-4 py-3">Plan</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Lifecycle</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {data.tenants.map((t) => (
                      <tr key={t.id}>
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900 dark:text-ivory">{t.name}</p>
                          <p className="text-[11px] text-muted">{t.industry || '—'} · Created {formatShortDate(t.createdAt)}</p>
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-700 dark:text-muted">{t.slug}</td>
                        <td className="px-4 py-3 font-mono text-slate-500">{t.organizationId ? `${t.organizationId.slice(0, 8)}…` : t.id.slice(0, 8)}</td>
                        <td className="px-4 py-3 font-mono tabular-nums">{t.memberCount}</td>
                        <td className="px-4 py-3 font-mono tabular-nums text-slate-600 dark:text-muted">
                          {t.monthlyApiUnits.toLocaleString()} / {t.monthlyApiLimit.toLocaleString()}
                        </td>
                        <td className="px-4 py-3">
                          <select
                            aria-label={`Plan for ${t.name}`}
                            disabled={updatingId === t.id}
                            value={t.plan}
                            onChange={(e) => void updateTenant(t.id, { plan: e.target.value as AdminTenantRow['plan'] })}
                            className={`${selectClass} w-32 py-1 text-xs`}
                          >
                            <option value="starter">Starter</option>
                            <option value="growth">Growth</option>
                            <option value="enterprise">Enterprise</option>
                          </select>
                        </td>
                        <td className="px-4 py-3">
                          <StatusText status={t.status} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          {t.status === 'active' ? (
                            <button
                              type="button"
                              disabled={updatingId === t.id}
                              onClick={() => void updateTenant(t.id, { status: 'suspended' })}
                              className="text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                            >
                              Suspend
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={updatingId === t.id}
                              onClick={() => void updateTenant(t.id, { status: 'active' })}
                              className="text-xs font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                            >
                              Activate
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section>
              <h2 className="mb-3 font-display text-base font-semibold">Recent platform audit logs</h2>
              <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
                <table className="w-full min-w-[680px] text-left text-xs">
                  <thead className="border-b border-slate-200 font-medium text-slate-500 dark:border-slate-800 dark:text-muted">
                    <tr>
                      <th className="px-4 py-3">Timestamp</th>
                      <th className="px-4 py-3">Event</th>
                      <th className="px-4 py-3">Actor</th>
                      <th className="px-4 py-3">Tenant</th>
                      <th className="px-4 py-3">Outcome</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {data.auditLogs.map((a) => (
                      <tr key={a.id}>
                        <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-slate-500">{new Date(a.createdAt).toLocaleString()}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-900 dark:text-ivory">{a.event}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-600 dark:text-muted">{a.actorEmail || 'system'}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-500">{a.targetTenantSlug || '—'}</td>
                        <td className="px-4 py-2.5">
                          <StatusText status={a.outcome} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
};
