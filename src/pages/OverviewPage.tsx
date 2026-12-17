import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, Info, ShieldAlert } from 'lucide-react';
import { EmptyState, ErrorState, formatBytes, formatShortDate, PageHeader, SkeletonRows, StatusText } from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useSocket } from '../context/SocketContext.tsx';
import { apiRequest } from '../services/api.ts';
import { BrandProgressFill } from '../themes/BrandTheme.tsx';

interface OverviewData {
  stats: {
    employees: number;
    departments?: number;
    onlineNow: number;
    teams: number;
    channels: number;
    messages: number;
    projects: number;
    completedProjects?: number;
    openTasks: number;
    completedTasks: number;
    overdueTasks?: number;
    pendingLeave?: number;
    announcements: number;
    unreadNotifications: number;
    securityDenied24h: number;
    storageBytes?: number;
    maxStorageMb?: number;
  };
  availabilitySummary?: { inOffice: number; wfh: number; onLeave: number; unknown: number } | null;
  upcomingDeadlines?: { id: string; key: string; title: string; priority: string; projectId: string; projectName?: string; dueDate: string }[];
  projects: { id: string; name: string; key: string; status: string; progress: number; taskCount: number; completedCount: number; overdueCount: number; color: string }[];
  announcements: { id: string; title: string; content: string; priority: string; authorName: string; createdAt: string }[];
  myTasks: { id: string; key: string; title: string; status: string; priority: string; projectId: string; dueDate?: string }[];
  recentActivity: { id: string; event: string; actorEmail: string; outcome: string; createdAt: string }[];
  usage: { totalUnits: number; monthlyLimit: number; percentUsed: number; alertLevel: string } | null;
  insights: { id: string; severity: 'info' | 'warning' | 'critical'; title: string; detail: string; link: string }[];
}

export const OverviewPage: React.FC = () => {
  const { user, workspace, role, branding, can } = useAuth();
  const { onlineUsers } = useSocket();
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const base = `/t/${workspace?.slug || ''}`;

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<OverviewData>('/api/tenants/overview');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="mx-auto max-w-7xl space-y-6">
        <PageHeader title="Overview" description="Loading live workspace metrics…" />
        <SkeletonRows count={6} />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-7xl">
        <PageHeader title="Overview" />
        <ErrorState message={error || 'No overview data available.'} onRetry={() => void load()} />
      </div>
    );
  }

  const liveOnline = Math.max(data.stats.onlineNow || 0, onlineUsers.length);
  const deptCount = data.stats.departments || 0;
  const completedProjects = data.stats.completedProjects || 0;
  const overdueTasks = data.stats.overdueTasks || 0;
  const pendingLeave = data.stats.pendingLeave || 0;
  const storageBytes = data.stats.storageBytes || 0;
  const maxStorageMb = Math.max(1, data.stats.maxStorageMb || 2048);
  const storagePercent = Math.min(100, Math.round((storageBytes / (maxStorageMb * 1024 * 1024)) * 100));

  const statItems = [
    {
      label: 'Active employees',
      value: data.stats.employees.toLocaleString(),
      sub: `${liveOnline} online · ${data.stats.teams} teams · ${deptCount} ${deptCount === 1 ? 'dept' : 'depts'}`,
      to: `${base}/directory`,
      show: can('users.view'),
    },
    {
      label: 'Active projects',
      value: data.stats.projects.toLocaleString(),
      sub: `${completedProjects} completed · ${data.stats.openTasks} open tasks`,
      to: `${base}/projects`,
      show: can('projects.view'),
    },
    {
      label: 'Overdue tasks',
      value: overdueTasks.toLocaleString(),
      sub: `${data.stats.openTasks} open · ${data.stats.completedTasks} done`,
      to: `${base}/my-tasks`,
      show: can('tasks.view'),
    },
    {
      label: 'Pending leave',
      value: pendingLeave.toLocaleString(),
      sub: 'Awaiting manager review',
      to: `${base}/workforce`,
      show: can('workforce.view'),
    },
    {
      label: 'Channels',
      value: data.stats.channels.toLocaleString(),
      sub: `${data.stats.messages.toLocaleString()} ${data.stats.messages === 1 ? 'message' : 'messages'}`,
      to: `${base}/channels`,
      show: can('channels.view'),
    },
    {
      label: 'Denied events (24h)',
      value: data.stats.securityDenied24h.toLocaleString(),
      sub: 'Security audit log',
      to: `${base}/security`,
      show: can('audit.view'),
    },
  ].filter((s) => s.show);

  const gridCols = statItems.length >= 5 ? 'sm:grid-cols-2 lg:grid-cols-3' : 'sm:grid-cols-2 lg:grid-cols-4';
  const avail = data.availabilitySummary;
  const resolveLink = (link: string) =>
    link.startsWith('/t/') || link.startsWith('/admin') ? link : `${base}${link.startsWith('/') ? link : `/${link}`}`;

  return (
    <div className="mx-auto max-w-7xl space-y-8">
      <PageHeader
        title={branding?.welcomeMessage || `Welcome back, ${user?.name?.split(' ')[0]}`}
        description={`${workspace?.name} · Signed in as ${role?.name} · Workspace ${workspace?.slug || ''} · Row-level isolated`}
      />

      {/* KPI Strip */}
      <div className={`grid gap-4 ${gridCols}`}>
        {statItems.map((s) => (
          <Link
            key={s.label}
            to={s.to}
            className="rounded-lg border border-slate-200 bg-white p-5 transition-colors hover:border-slate-300 dark:border-slate-800/80 dark:bg-panel dark:hover:border-slate-700"
          >
            <p className="text-xs text-slate-500 dark:text-muted">{s.label}</p>
            <p className="mt-2 font-display text-3xl font-semibold tabular-nums text-slate-900 dark:text-ivory">
              {s.value}
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-muted">{s.sub}</p>
          </Link>
        ))}
      </div>

      {/* Team availability today */}
      {avail && (
        <section className="rounded-lg border border-slate-200 bg-white px-5 py-3.5 dark:border-slate-800/80 dark:bg-panel">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
              <span className="font-display font-semibold text-slate-900 dark:text-ivory">Team availability today</span>
              <span className="text-emerald-600 dark:text-emerald-400 tabular-nums">
                <strong className="font-mono font-semibold">{avail.inOffice}</strong> in office
              </span>
              <span className="text-bronze dark:text-champagne tabular-nums">
                <strong className="font-mono font-semibold">{avail.wfh}</strong> WFH
              </span>
              <span className="text-amber-600 dark:text-amber-400 tabular-nums">
                <strong className="font-mono font-semibold">{avail.onLeave}</strong> on leave
              </span>
              <span className="text-slate-500 dark:text-muted tabular-nums">
                <strong className="font-mono font-semibold">{avail.unknown}</strong> no check-in
              </span>
            </div>
            <Link to={`${base}/workforce`} className="text-xs font-medium text-[var(--brand-link)] hover:underline">
              Workforce dashboard
            </Link>
          </div>
        </section>
      )}

      {/* Rule-Based Insights (no AI) */}
      {data.insights.length > 0 && (
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-ivory">Rule-based operational insights</h2>
            <span className="text-xs text-slate-500">Computed from live workspace records</span>
          </div>
          <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-800/80 dark:border-slate-800/80 dark:bg-panel">
            {data.insights.map((ins) => (
              <Link key={ins.id} to={resolveLink(ins.link)} className="flex items-start justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40">
                <div className="flex items-start gap-3">
                  {ins.severity === 'critical' && <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />}
                  {ins.severity === 'warning' && <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />}
                  {ins.severity === 'info' && <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--brand-link)]" />}
                  <div>
                    <p className="text-sm font-medium text-slate-900 dark:text-ivory">{ins.title}</p>
                    <p className="mt-0.5 text-xs text-slate-600 dark:text-muted">{ins.detail}</p>
                  </div>
                </div>
                <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-muted" />
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Main 2-Column Split */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Active Projects & My Tasks */}
        <div className="space-y-6 lg:col-span-7">
          {can('projects.view') && (
            <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800/80">
                <h2 className="font-display text-sm font-semibold">Active projects</h2>
                <Link to={`${base}/projects`} className="text-xs font-medium text-[var(--brand-link)] hover:underline">
                  View all
                </Link>
              </div>
              {data.projects.length === 0 ? (
                <div className="p-5">
                  <EmptyState title="No assigned projects" description="Projects you create or join will appear here with computed progress." />
                </div>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800/80">
                  {data.projects.map((p) => (
                    <Link key={p.id} to={`${base}/projects/${p.id}`} className="block px-5 py-4 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <span className="font-mono text-xs text-slate-500">{p.key}</span>
                          <span className="mx-2 text-muted dark:text-slate-700">·</span>
                          <span className="font-medium text-slate-900 dark:text-ivory">{p.name}</span>
                        </div>
                        <span className="font-mono text-xs font-medium tabular-nums text-slate-600 dark:text-muted">{p.progress}%</span>
                      </div>
                      <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <BrandProgressFill $percent={p.progress} $color={p.color || undefined} className="h-full" />
                      </div>
                      <p className="mt-2 text-xs text-slate-500 dark:text-muted">
                        {p.completedCount} of {p.taskCount} tasks completed
                        {p.overdueCount > 0 && <span className="text-rose-600 dark:text-rose-400"> · {p.overdueCount} overdue</span>}
                      </p>
                    </Link>
                  ))}
                </div>
              )}
            </section>
          )}

          {can('tasks.view') && (
            <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800/80">
                <h2 className="font-display text-sm font-semibold">My open tasks</h2>
                <Link to={`${base}/my-tasks`} className="text-xs font-medium text-[var(--brand-link)] hover:underline">
                  All my tasks
                </Link>
              </div>
              {data.myTasks.length === 0 ? (
                <p className="px-5 py-8 text-center text-xs text-slate-500">No open tasks assigned to you.</p>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800/80">
                  {data.myTasks.map((t) => (
                    <Link key={t.id} to={`${base}/projects/${t.projectId}`} className="flex items-center justify-between gap-3 px-5 py-3 text-sm hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-900 dark:text-ivory">
                          <span className="mr-2 font-mono text-xs text-slate-500">{t.key}</span>
                          {t.title}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          Due {formatShortDate(t.dueDate)} · Priority {t.priority}
                        </p>
                      </div>
                      <StatusText status={t.status} />
                    </Link>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Right: Announcements, Usage, Recent Security Activity */}
        <div className="space-y-6 lg:col-span-5">
          <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800/80">
              <h2 className="font-display text-sm font-semibold">Announcements</h2>
              <Link to={`${base}/announcements`} className="text-xs font-medium text-[var(--brand-link)] hover:underline">
                View all
              </Link>
            </div>
            {data.announcements.length === 0 ? (
              <p className="px-5 py-8 text-center text-xs text-slate-500">No announcements published yet.</p>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800/80">
                {data.announcements.map((a) => (
                  <div key={a.id} className="px-5 py-3.5">
                    <p className="text-sm font-medium text-slate-900 dark:text-ivory">{a.title}</p>
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-slate-600 dark:text-muted">{a.content}</p>
                    <p className="mt-1.5 text-[11px] text-slate-500">
                      {a.authorName} · {formatShortDate(a.createdAt)}
                      {a.priority === 'important' && <span className="text-amber-600 dark:text-amber-400"> · Important</span>}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>

          {can('tasks.view') && (
            <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800/80">
                <h2 className="font-display text-sm font-semibold">Upcoming deadlines (14d)</h2>
                <Link to={`${base}/calendar`} className="text-xs font-medium text-[var(--brand-link)] hover:underline">
                  Calendar
                </Link>
              </div>
              {!data.upcomingDeadlines || data.upcomingDeadlines.length === 0 ? (
                <p className="px-5 py-6 text-center text-xs text-slate-500">No tasks due in the next 14 days.</p>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800/80">
                  {data.upcomingDeadlines.map((d) => (
                    <Link
                      key={d.id}
                      to={`${base}/projects/${d.projectId}`}
                      className="flex items-center justify-between gap-3 px-5 py-2.5 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-900 dark:text-ivory">
                          <span className="mr-1.5 font-mono text-slate-500">{d.key}</span>
                          {d.title}
                        </p>
                        {d.projectName && <p className="truncate text-[11px] text-slate-500">{d.projectName}</p>}
                      </div>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-600 dark:text-muted">
                        {formatShortDate(d.dueDate)}
                      </span>
                    </Link>
                  ))}
                </div>
              )}
            </section>
          )}

          {(data.usage || data.stats.storageBytes !== undefined) && (
            <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
              {data.usage && (
                <div>
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-sm font-semibold">Monthly metered API usage</h2>
                    <Link to={`${base}/billing`} className="text-xs font-medium text-[var(--brand-link)] hover:underline">
                      Billing
                    </Link>
                  </div>
                  <p className="mt-2 font-mono text-2xl font-semibold tabular-nums">
                    {data.usage.totalUnits.toLocaleString()}{' '}
                    <span className="text-xs font-normal text-slate-500">/ {data.usage.monthlyLimit.toLocaleString()}</span>
                  </p>
                  <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <BrandProgressFill
                      $percent={data.usage.percentUsed}
                      $color={data.usage.alertLevel === 'exceeded' ? '#EF4444' : data.usage.alertLevel === 'warning' ? '#F59E0B' : undefined}
                      className="h-full"
                    />
                  </div>
                  <p className="mt-1.5 text-xs text-slate-500">{data.usage.percentUsed}% of current {workspace?.plan} allocation</p>
                </div>
              )}
              {data.stats.storageBytes !== undefined && (
                <div className={data.usage ? 'border-t border-slate-200 pt-4 dark:border-slate-800' : ''}>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700 dark:text-muted">Storage usage</span>
                    <span className="font-mono tabular-nums text-slate-500">
                      {formatBytes(storageBytes)} / {maxStorageMb} MB
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <BrandProgressFill
                      $percent={storagePercent}
                      $color={storagePercent >= 95 ? '#EF4444' : storagePercent >= 80 ? '#F59E0B' : undefined}
                      className="h-full"
                    />
                  </div>
                </div>
              )}
            </section>
          )}

          {data.recentActivity.length > 0 && (
            <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800/80">
                <h2 className="font-display text-sm font-semibold">Recent audit events</h2>
                <Link to={`${base}/security`} className="text-xs font-medium text-[var(--brand-link)] hover:underline">
                  Security center
                </Link>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-slate-800/80">
                {data.recentActivity.slice(0, 6).map((ev) => (
                  <div key={ev.id} className="flex items-center justify-between gap-2 px-5 py-2.5 text-xs">
                    <div className="min-w-0">
                      <p className="truncate font-mono text-slate-800 dark:text-ivory">{ev.event}</p>
                      <p className="truncate text-slate-500">{ev.actorEmail || 'system'}</p>
                    </div>
                    <StatusText status={ev.outcome} />
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
