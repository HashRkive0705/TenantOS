import { palette } from '../themes/palette.ts';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import styled from 'styled-components';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Check, Copy, Download, Lock, Plus, RotateCcw, Save, Search, Trash2, Upload, X } from 'lucide-react';
import {
  BrandMark,
  cn,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  ghostBtnClass,
  inputClass,
  Modal,
  PageHeader,
  secondaryBtnClass,
  selectClass,
  SkeletonRows,
} from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest, downloadAuthenticatedFile, uploadTenantFile } from '../services/api.ts';
import { CUSTOM_ROLE_PRESETS } from '../services/permissions.ts';
import {
  BrandPrimaryButton,
  BrandProgressFill,
  BrandSidebarSurface,
  BrandSwatch,
  computeContrastForeground,
} from '../themes/BrandTheme.tsx';
import type { PermissionCatalogItem, RoleSummary, TenantBranding } from '../types/index.ts';
import { DEFAULT_BRANDING } from '../types/index.ts';

const ChartTooltipBox: React.FC<{ active?: boolean; payload?: { name?: string; value?: number }[]; label?: string }> = ({
  active,
  payload,
  label,
}) => {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg dark:border-slate-700 dark:bg-ink">
      <p className="font-medium text-slate-900 dark:text-ivory">{label}</p>
      {payload.map((entry, idx) => (
        <p key={idx} className="mt-0.5 font-mono tabular-nums text-slate-600 dark:text-muted">
          {entry.name}: {entry.value}
        </p>
      ))}
    </div>
  );
};

export const AnalyticsPage: React.FC = () => {
  const { can, effectiveBranding } = useAuth();
  const primary = effectiveBranding?.primaryColor || palette.champagne;
  const accent = effectiveBranding?.accentColor || palette.champagne;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState<{
    tasksByStatus: { status: string; count: number }[];
    tasksByPriority: { priority: string; count: number }[];
    workload: { userId: string; name: string; active: number }[];
    messagesDaily: { date: string; count: number }[];
    departments: { name: string; count: number }[];
    projectProgress: { id: string; name: string; key: string; total: number; completed: number; progress: number }[];
    usageDaily: { date: string; units: number }[];
    summary?: Record<string, number>;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<NonNullable<typeof data>>('/api/analytics');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load analytics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Workspace analytics"
        description="Permission-safe operational aggregates computed from real tenant tasks, channels, projects, and metered usage records."
        actions={
          can('reports.export') && (
            <button
              type="button"
              onClick={() => void downloadAuthenticatedFile('/api/analytics/export', 'workspace-analytics.csv')}
              className={secondaryBtnClass}
            >
              <Download className="h-4 w-4" />
              Export CSV
            </button>
          )
        }
      />

      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {loading ? (
        <SkeletonRows count={6} />
      ) : !data ? null : (
        <>
          {data.summary && Object.keys(data.summary).length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
              {[
                {
                  label: 'Active employees',
                  value: String(data.summary.activeMembers ?? 0),
                  sub: `${data.summary.departments ?? 0} departments`,
                },
                {
                  label: 'Active projects',
                  value: String(data.summary.activeProjects ?? 0),
                  sub: `${data.summary.completedProjects ?? 0} completed`,
                },
                {
                  label: 'Open tasks',
                  value: String(data.summary.pendingTasks ?? 0),
                  sub: `${data.summary.completedTasks ?? 0} completed`,
                },
                {
                  label: 'Overdue tasks',
                  value: String(data.summary.overdueTasks ?? 0),
                  sub: `of ${data.summary.totalTasks ?? 0} total`,
                },
                {
                  label: 'Pending leave',
                  value: String(data.summary.pendingLeave ?? 0),
                  sub: 'in your scope',
                },
                {
                  label: 'Storage used',
                  value: `${((data.summary.storageBytes ?? 0) / (1024 * 1024)).toFixed(1)} MB`,
                  sub: `of ${data.summary.maxStorageMb ?? 0} MB`,
                },
              ].map((kpi) => (
                <div
                  key={kpi.label}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-3.5 dark:border-slate-800/80 dark:bg-panel"
                >
                  <p className="text-[11px] font-medium text-slate-500 dark:text-muted">{kpi.label}</p>
                  <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900 dark:text-ivory">{kpi.value}</p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-muted">{kpi.sub}</p>
                </div>
              ))}
            </div>
          )}

          <div className="grid gap-5 lg:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
              <h2 className="font-display text-sm font-semibold">Tasks by status</h2>
              <p className="mb-4 text-xs text-slate-500">Across projects accessible to your role</p>
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.tasksByStatus}>
                    <CartesianGrid strokeDasharray="3 3" stroke={palette.muted} strokeOpacity={0.25} />
                    <XAxis dataKey="status" tick={{ fontSize: 11, fill: palette.muted }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: palette.muted }} />
                    <Tooltip content={<ChartTooltipBox />} />
                    <Bar dataKey="count" name="Tasks" fill={primary} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
              <h2 className="font-display text-sm font-semibold">Active workload per member</h2>
              <p className="mb-4 text-xs text-slate-500">Open (non-completed) assigned tasks</p>
              <div className="h-60 w-full">
                {data.workload.length === 0 ? (
                  <p className="flex h-full items-center justify-center text-xs text-slate-500">No open assigned tasks.</p>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.workload} layout="vertical" margin={{ left: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke={palette.muted} strokeOpacity={0.25} />
                      <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: palette.muted }} />
                      <YAxis type="category" dataKey="name" width={100} tick={{ fontSize: 11, fill: palette.muted }} />
                      <Tooltip content={<ChartTooltipBox />} />
                      <Bar dataKey="active" name="Open tasks" fill={accent} radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
              <h2 className="font-display text-sm font-semibold">Daily messages (14 days)</h2>
              <p className="mb-4 text-xs text-slate-500">Non-deleted channel and thread activity</p>
              <div className="h-56 w-full">
                {data.messagesDaily.length === 0 ? (
                  <p className="flex h-full items-center justify-center text-xs text-slate-500">No messages recorded in the last 14 days.</p>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={data.messagesDaily}>
                      <CartesianGrid strokeDasharray="3 3" stroke={palette.muted} strokeOpacity={0.25} />
                      <XAxis dataKey="date" tick={{ fontSize: 10, fill: palette.muted }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: palette.muted }} />
                      <Tooltip content={<ChartTooltipBox />} />
                      <Area type="monotone" dataKey="count" name="Messages" stroke={primary} fill={primary} fillOpacity={0.18} />
                    </AreaChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
              <h2 className="font-display text-sm font-semibold">Daily metered API units</h2>
              <p className="mb-4 text-xs text-slate-500">Current billing month</p>
              <div className="h-56 w-full">
                {data.usageDaily.length === 0 ? (
                  <p className="flex h-full items-center justify-center text-xs text-slate-500">No metered events recorded yet this month.</p>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={data.usageDaily}>
                      <CartesianGrid strokeDasharray="3 3" stroke={palette.muted} strokeOpacity={0.25} />
                      <XAxis dataKey="date" tick={{ fontSize: 10, fill: palette.muted }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: palette.muted }} />
                      <Tooltip content={<ChartTooltipBox />} />
                      <Area type="monotone" dataKey="units" name="API units" stroke={accent} fill={accent} fillOpacity={0.18} />
                    </AreaChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </div>

          <div className="grid gap-5 lg:grid-cols-12">
            <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7 dark:border-slate-800/80 dark:bg-panel">
              <h2 className="mb-4 font-display text-sm font-semibold">Project completion</h2>
              {data.projectProgress.length === 0 ? (
                <p className="text-xs text-slate-500">No accessible projects.</p>
              ) : (
                <div className="space-y-3.5">
                  {data.projectProgress.map((p) => (
                    <div key={p.id}>
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-900 dark:text-ivory">
                          <span className="font-mono text-muted">{p.key}</span> · {p.name}
                        </span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {p.completed}/{p.total} ({p.progress}%)
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <BrandProgressFill $percent={p.progress} className="h-full rounded-full" />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5 dark:border-slate-800/80 dark:bg-panel">
              <h2 className="mb-4 font-display text-sm font-semibold">Active headcount by department</h2>
              {data.departments.length === 0 ? (
                <p className="text-xs text-slate-500">No active members.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800/70">
                  {data.departments.map((d) => (
                    <div key={d.name} className="flex items-center justify-between py-2.5">
                      <span className="text-slate-700 dark:text-muted">{d.name}</span>
                      <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-ivory">{d.count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export const RolesPage: React.FC = () => {
  const { can, reloadMe } = useAuth();
  const { pushToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [catalog, setCatalog] = useState<PermissionCatalogItem[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [draftName, setDraftName] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [draftPerms, setDraftPerms] = useState<string[]>([]);
  const [permQuery, setPermQuery] = useState('');
  const [saving, setSaving] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [presetKey, setPresetKey] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPerms, setNewPerms] = useState<string[]>(['workspace.view']);
  const [newRank, setNewRank] = useState(40);
  const [creating, setCreating] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async (keepId?: string) => {
    setLoading(true);
    setError('');
    try {
      const [rRes, cRes] = await Promise.all([
        apiRequest<{ roles: RoleSummary[] }>('/api/roles'),
        apiRequest<{ catalog: PermissionCatalogItem[] }>('/api/roles/catalog'),
      ]);
      const list = rRes.roles || [];
      setRoles(list);
      setCatalog(cRes.catalog || []);
      const target = list.find((r) => r.id === (keepId || selectedId)) || list[0];
      if (target) {
        setSelectedId(target.id);
        setDraftName(target.name);
        setDraftDesc(target.description || '');
        setDraftPerms(target.permissions || []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load roles.');
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedRole = useMemo(() => roles.find((r) => r.id === selectedId) || null, [roles, selectedId]);

  const selectRole = (r: RoleSummary) => {
    setSelectedId(r.id);
    setDraftName(r.name);
    setDraftDesc(r.description || '');
    setDraftPerms(r.permissions || []);
  };

  const groupedCatalog = useMemo(() => {
    const q = permQuery.trim().toLowerCase();
    const map = new Map<string, PermissionCatalogItem[]>();
    for (const item of catalog) {
      if (q && !item.key.toLowerCase().includes(q) && !item.label.toLowerCase().includes(q) && !item.group.toLowerCase().includes(q)) {
        continue;
      }
      const arr = map.get(item.group) || [];
      arr.push(item);
      map.set(item.group, arr);
    }
    return Array.from(map.entries());
  }, [catalog, permQuery]);

  const togglePerm = (key: string) => {
    setDraftPerms((prev) => (prev.includes(key) ? prev.filter((p) => p !== key) : [...prev, key]));
  };

  const handleSave = async () => {
    if (!selectedRole) return;
    setSaving(true);
    try {
      const res = await apiRequest<{ role: RoleSummary }>(`/api/roles/${selectedRole.id}`, {
        method: 'PATCH',
        body: {
          name: selectedRole.isSystem ? undefined : draftName.trim(),
          description: draftDesc.trim(),
          permissions: draftPerms,
        },
      });
      pushToast({ kind: 'success', title: 'Role saved', description: `${res.role.name} (${res.role.permissions?.length || 0} permissions).` });
      await load(selectedRole.id);
      await reloadMe();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Save rejected', description: err instanceof Error ? err.message : undefined });
    } finally {
      setSaving(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await apiRequest<{ role: RoleSummary }>('/api/roles', {
        method: 'POST',
        body: { name: newName.trim(), description: newDesc.trim(), permissions: newPerms, rank: newRank },
      });
      pushToast({ kind: 'success', title: 'Role created', description: res.role.name });
      setCreateOpen(false);
      setPresetKey('');
      setNewName('');
      setNewDesc('');
      setNewPerms(['workspace.view']);
      setNewRank(40);
      await load(res.role.id);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Unable to create role', description: err instanceof Error ? err.message : undefined });
    } finally {
      setCreating(false);
    }
  };

  const handleDuplicate = async () => {
    if (!selectedRole) return;
    try {
      const res = await apiRequest<{ role: RoleSummary }>(`/api/roles/${selectedRole.id}/duplicate`, { method: 'POST' });
      pushToast({ kind: 'success', title: 'Role duplicated', description: res.role.name });
      await load(res.role.id);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Duplicate blocked', description: err instanceof Error ? err.message : undefined });
    }
  };

  const handleDelete = async () => {
    if (!selectedRole) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/roles/${selectedRole.id}`, { method: 'DELETE' });
      pushToast({ kind: 'info', title: 'Role deleted' });
      setDeleteConfirmOpen(false);
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Cannot delete role', description: err instanceof Error ? err.message : undefined });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Roles & permissions"
        description="PostgreSQL-backed, default-deny permissions. Company Admin includes full company administration and workforce management by default, and can customize any role matrix here."
        actions={
          can('roles.create') && (
            <BrandPrimaryButton type="button" onClick={() => setCreateOpen(true)} className="inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-sm font-medium">
              <Plus className="h-4 w-4" />
              New role
            </BrandPrimaryButton>
          )
        }
      />

      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {loading ? (
        <SkeletonRows count={6} />
      ) : (
        <div className="grid gap-5 lg:grid-cols-12">
          {/* Role List */}
          <div className="divide-y divide-slate-200 self-start rounded-lg border border-slate-200 bg-white lg:col-span-4 dark:divide-slate-800/80 dark:border-slate-800/80 dark:bg-panel">
            {roles.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => selectRole(r)}
                className={cn(
                  'flex w-full items-start justify-between gap-2 px-4 py-3 text-left transition-colors',
                  r.id === selectedId ? 'bg-slate-100 dark:bg-slate-800/80' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                )}
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-900 dark:text-ivory">{r.name}</p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-muted">
                    {r.memberCount ?? 0} {(r.memberCount ?? 0) === 1 ? 'member' : 'members'} · {r.permissions?.length || 0} perms
                    {r.isProtectedAdmin ? ' · Protected' : r.isSystem ? ' · System' : ''}
                  </p>
                </div>
                <span className="font-mono text-[11px] text-muted">R{r.rank}</span>
              </button>
            ))}
          </div>

          {/* Permission Matrix */}
          <div className="space-y-5 lg:col-span-8">
            {selectedRole ? (
              <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4 dark:border-slate-800">
                  <div className="min-w-0 flex-1 space-y-3">
                    <Field label="Role name" htmlFor="role-name">
                      <input
                        id="role-name"
                        type="text"
                        disabled={Boolean(selectedRole.isSystem)}
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        className={cn(inputClass, selectedRole.isSystem && 'opacity-65')}
                      />
                    </Field>
                    <Field label="Description" htmlFor="role-desc">
                      <input id="role-desc" type="text" value={draftDesc} onChange={(e) => setDraftDesc(e.target.value)} className={inputClass} />
                    </Field>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {can('roles.create') && (
                      <button type="button" onClick={() => void handleDuplicate()} className={secondaryBtnClass}>
                        <Copy className="h-3.5 w-3.5" />
                        Duplicate
                      </button>
                    )}
                    {can('permissions.manage') && !selectedRole.isSystem && !selectedRole.isProtectedAdmin && (
                      <button type="button" onClick={() => setDeleteConfirmOpen(true)} className={ghostBtnClass} aria-label="Delete role">
                        <Trash2 className="h-4 w-4 text-rose-500" />
                      </button>
                    )}
                    <BrandPrimaryButton type="button" disabled={saving} onClick={() => void handleSave()} className="inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-sm font-medium">
                      <Save className="h-3.5 w-3.5" />
                      {saving ? 'Saving…' : 'Save changes'}
                    </BrandPrimaryButton>
                  </div>
                </div>

                {selectedRole.isProtectedAdmin && (
                  <p className="mt-3 text-xs text-slate-500 dark:text-muted">
                    <Lock className="mr-1 inline h-3.5 w-3.5" />
                    Core governance permissions (<span className="font-mono">workspace.view</span>, <span className="font-mono">workspace.manage</span>, <span className="font-mono">roles.edit</span>, <span className="font-mono">roles.assign</span>, <span className="font-mono">permissions.manage</span>) are automatically preserved on the protected administrator role to prevent lockout.
                  </p>
                )}

                <div className="relative mt-4">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
                  <input
                    type="search"
                    value={permQuery}
                    onChange={(e) => setPermQuery(e.target.value)}
                    placeholder={`Filter ${catalog.length} permissions...`}
                    className={cn(inputClass, 'pl-9')}
                  />
                </div>

                <div className="mt-4 max-h-[540px] space-y-5 overflow-y-auto pr-1">
                  {groupedCatalog.map(([group, items]) => (
                    <div key={group}>
                      <div className="mb-2 flex items-center justify-between text-xs font-medium text-slate-500 dark:text-muted">
                        <span>{group}</span>
                        <span className="font-mono tabular-nums">
                          {items.filter((i) => draftPerms.includes(i.key)).length}/{items.length}
                        </span>
                      </div>
                      <div className="divide-y divide-slate-100 rounded-md border border-slate-200 dark:divide-slate-800/70 dark:border-slate-800">
                        {items.map((item) => {
                          const checked = draftPerms.includes(item.key);
                          return (
                            <label key={item.key} className="flex cursor-pointer items-start justify-between gap-4 px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-slate-900 dark:text-ivory">
                                  {item.label}{' '}
                                  <span className="font-mono font-normal text-muted">{item.key}</span>
                                  {item.sensitive && <span className="ml-1.5 text-[11px] font-normal text-amber-600 dark:text-amber-400">· Sensitive</span>}
                                </p>
                                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-muted">{item.description}</p>
                              </div>
                              <input type="checkbox" checked={checked} onChange={() => togglePerm(item.key)} className="mt-1 h-4 w-4 shrink-0" />
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <EmptyState title="Select a role" description="Choose any role on the left to inspect and edit its permissions." />
            )}
          </div>
        </div>
      )}

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create custom role">
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
          <Field label="Start from preset (optional)" htmlFor="new-role-preset">
            <select
              id="new-role-preset"
              value={presetKey}
              onChange={(e) => {
                const key = e.target.value;
                setPresetKey(key);
                const preset = CUSTOM_ROLE_PRESETS.find((p) => p.key === key);
                if (preset) {
                  setNewName(preset.name);
                  setNewDesc(preset.description);
                  setNewPerms([...preset.permissions]);
                  setNewRank(preset.rank);
                } else {
                  setNewPerms(['workspace.view']);
                  setNewRank(40);
                }
              }}
              className={selectClass}
            >
              <option value="">Blank role (workspace.view only)</option>
              {CUSTOM_ROLE_PRESETS.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name} ({p.permissions.length} permissions)
                </option>
              ))}
            </select>
          </Field>
          <Field label="Role name" htmlFor="new-role-name">
            <input id="new-role-name" type="text" required value={newName} onChange={(e) => setNewName(e.target.value)} className={inputClass} placeholder="QA Reviewer" />
          </Field>
          <Field label="Description" htmlFor="new-role-desc">
            <textarea id="new-role-desc" rows={2} value={newDesc} onChange={(e) => setNewDesc(e.target.value)} className={inputClass} />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setCreateOpen(false)} className={secondaryBtnClass}>Cancel</button>
            <BrandPrimaryButton type="submit" disabled={creating} className="rounded-md px-4 py-2 text-sm font-medium">
              {creating ? 'Creating…' : 'Create role'}
            </BrandPrimaryButton>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={deleteConfirmOpen && Boolean(selectedRole)}
        title="Delete custom role"
        description={`Delete the "${selectedRole?.name || ''}" role? Any workspace members assigned to it must be reassigned first.`}
        confirmLabel={deleting ? 'Deleting…' : 'Delete role'}
        danger
        busy={deleting}
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteConfirmOpen(false)}
      />
    </div>
  );
};

export const PermissionSimulatorPage: React.FC = () => {
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [catalog, setCatalog] = useState<PermissionCatalogItem[]>([]);
  const [mode, setMode] = useState<'role' | 'custom'>('role');
  const [roleId, setRoleId] = useState('');
  const [customPerms, setCustomPerms] = useState<string[]>(['workspace.view']);
  const [label, setLabel] = useState('');
  const [sim, setSim] = useState<{
    totalGranted: number;
    totalAvailable: number;
    visibleNavigation: { key: string; label: string; allowed: boolean }[];
    groupedSummary: Record<string, { granted: number; total: number }>;
    capabilities: Record<string, boolean>;
  } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      apiRequest<{ roles: RoleSummary[] }>('/api/roles'),
      apiRequest<{ catalog: PermissionCatalogItem[] }>('/api/roles/catalog'),
    ])
      .then(([r, c]) => {
        setRoles(r.roles || []);
        setCatalog(c.catalog || []);
        if (r.roles?.[0]) setRoleId(r.roles[0].id);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load roles.'));
  }, []);

  useEffect(() => {
    if (mode === 'role' && !roleId) return;
    apiRequest<{ label: string; simulation: NonNullable<typeof sim> }>('/api/roles/simulate', {
      method: 'POST',
      body: mode === 'role' ? { roleId } : { permissions: customPerms },
    })
      .then((res) => {
        setLabel(res.label);
        setSim(res.simulation);
        setError('');
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Simulation failed.'));
  }, [mode, roleId, customPerms]);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Permission simulator"
        description="Read-only preview of what navigation items and sensitive capabilities a role or custom permission set can access under your active Adaptive Workspace modules."
      />

      {error && <ErrorState message={error} />}

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5 dark:border-slate-800/80 dark:bg-panel">
          <div className="flex gap-2">
            <button type="button" onClick={() => setMode('role')} className={cn(secondaryBtnClass, 'flex-1', mode === 'role' && 'border-[var(--brand-primary)]')}>
              Existing role
            </button>
            <button type="button" onClick={() => setMode('custom')} className={cn(secondaryBtnClass, 'flex-1', mode === 'custom' && 'border-[var(--brand-primary)]')}>
              Custom set
            </button>
          </div>

          {mode === 'role' ? (
            <Field label="Select role to inspect" htmlFor="sim-role">
              <select id="sim-role" value={roleId} onChange={(e) => setRoleId(e.target.value)} className={selectClass}>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.permissions?.length || 0} permissions)
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <div className="max-h-[460px] divide-y divide-slate-100 overflow-y-auto rounded-md border border-slate-200 dark:divide-slate-800/70 dark:border-slate-800">
              {catalog.map((item) => (
                <label key={item.key} className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs">
                  <span className="truncate text-slate-700 dark:text-muted">{item.label}</span>
                  <input
                    type="checkbox"
                    checked={customPerms.includes(item.key)}
                    onChange={() =>
                      setCustomPerms((prev) => (prev.includes(item.key) ? prev.filter((x) => x !== item.key) : [...prev, item.key]))
                    }
                  />
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-5 lg:col-span-7">
          {sim && (
            <>
              <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-base font-semibold">{label}</h2>
                  <span className="font-mono text-xs tabular-nums text-slate-500">
                    {sim.totalGranted} / {sim.totalAvailable} permissions granted
                  </span>
                </div>
                <div className="mt-4 grid gap-2 sm:grid-cols-2">
                  {sim.visibleNavigation.map((nav) => (
                    <div
                      key={nav.key}
                      className={cn(
                        'flex items-center justify-between rounded-md border px-3 py-2 text-xs',
                        nav.allowed
                          ? 'border-emerald-200 bg-emerald-50/50 text-slate-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-ivory'
                          : 'border-slate-200 text-muted dark:border-slate-800 dark:text-muted'
                      )}
                    >
                      <span>{nav.label}</span>
                      {nav.allowed ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <X className="h-3.5 w-3.5 text-muted" />}
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid gap-5 sm:grid-cols-2">
                <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
                  <h3 className="mb-3 font-display text-sm font-semibold">Key capability guards</h3>
                  <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800/70">
                    {Object.entries(sim.capabilities).map(([k, allowed]) => (
                      <div key={k} className="flex items-center justify-between py-2">
                        <span className="text-slate-700 dark:text-muted">{k.replace(/([A-Z])/g, ' $1').trim()}</span>
                        <span className={cn('font-medium', allowed ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')}>
                          {allowed ? 'Allowed' : 'Denied'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
                  <h3 className="mb-3 font-display text-sm font-semibold">Coverage by group</h3>
                  <div className="space-y-3 text-xs">
                    {Object.entries(sim.groupedSummary).map(([group, stats]) => (
                      <div key={group}>
                        <div className="flex justify-between">
                          <span className="text-slate-700 dark:text-muted">{group}</span>
                          <span className="font-mono tabular-nums text-slate-500">
                            {stats.granted}/{stats.total}
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                          <BrandProgressFill $percent={stats.total > 0 ? (stats.granted / stats.total) * 100 : 0} className="h-full rounded-full" />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

const PreviewAccentText = styled.span<{ $color: string }>`
  color: ${(p) => p.$color};
`;

const PreviewActiveNav = styled.div<{ $bg: string; $fg: string }>`
  background-color: ${(p) => p.$bg};
  color: ${(p) => p.$fg};
`;

const PreviewDot = styled.span<{ $color: string }>`
  background-color: ${(p) => p.$color};
`;

export const BrandingStudioPage: React.FC = () => {
  const { workspace, branding, setBranding, reloadMe } = useAuth();
  const { pushToast } = useToast();

  const [draft, setDraft] = useState<TenantBranding>(() => ({
    ...DEFAULT_BRANDING,
    ...(branding || {}),
    companyName: branding?.companyName || workspace?.name || 'Workspace',
  }));
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [uploadingAsset, setUploadingAsset] = useState<'logo' | 'icon' | null>(null);
  const [previewTab, setPreviewTab] = useState<'dashboard' | 'login'>('dashboard');

  useEffect(() => {
    if (branding) {
      setDraft({ ...DEFAULT_BRANDING, ...branding });
    }
  }, [branding]);

  const update = <K extends keyof TenantBranding>(key: K, val: TenantBranding[K]) => {
    setDraft((prev) => ({ ...prev, [key]: val }));
  };

  const handlePublish = async () => {
    setSaving(true);
    try {
      const res = await apiRequest<{ branding: TenantBranding }>('/api/tenants/branding', {
        method: 'PATCH',
        body: draft,
      });
      setBranding(res.branding);
      await reloadMe();
      pushToast({ kind: 'success', title: 'Branding published', description: 'Updated workspace theme and public login screen.' });
    } catch (err) {
      pushToast({ kind: 'error', title: 'Publish failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setResetting(true);
    try {
      const res = await apiRequest<{ branding: TenantBranding }>('/api/tenants/branding/reset', { method: 'POST' });
      setBranding(res.branding);
      setDraft({ ...DEFAULT_BRANDING, ...res.branding });
      await reloadMe();
      pushToast({ kind: 'info', title: 'Branding reset to defaults' });
    } catch (err) {
      pushToast({ kind: 'error', title: 'Reset failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setResetting(false);
    }
  };

  const primaryFg = computeContrastForeground(draft.primaryColor);

  const colorFields: { key: 'primaryColor' | 'secondaryColor' | 'accentColor' | 'sidebarColor'; label: string }[] = [
    { key: 'primaryColor', label: 'Primary color' },
    { key: 'secondaryColor', label: 'Secondary color' },
    { key: 'accentColor', label: 'Accent color' },
    { key: 'sidebarColor', label: 'Sidebar surface' },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Branding studio"
        description="White-label this workspace’s login screen, sidebar, buttons, and welcome copy. Changes are stored in this workspace’s branding_settings row and private tenant-branding bucket."
        actions={
          <>
            <button type="button" disabled={resetting} onClick={() => void handleReset()} className={secondaryBtnClass}>
              <RotateCcw className="h-4 w-4" />
              Reset default
            </button>
            <BrandPrimaryButton type="button" disabled={saving} onClick={() => void handlePublish()} className="inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-medium">
              <Save className="h-4 w-4" />
              {saving ? 'Publishing…' : 'Publish branding'}
            </BrandPrimaryButton>
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Controls */}
        <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5 dark:border-slate-800/80 dark:bg-panel">
          <Field label="Company display name" htmlFor="br-name">
            <input id="br-name" type="text" value={draft.companyName} onChange={(e) => update('companyName', e.target.value)} className={inputClass} />
          </Field>
          <Field label="Tagline" htmlFor="br-tag">
            <input id="br-tag" type="text" value={draft.tagline || ''} onChange={(e) => update('tagline', e.target.value)} className={inputClass} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Logo URL (https or /)" htmlFor="br-logo">
              <div className="space-y-2">
                <input
                  id="br-logo"
                  type="text"
                  value={draft.logoUrl || ''}
                  onChange={(e) => setDraft((prev) => ({ ...prev, logoUrl: e.target.value, logoPath: '' }))}
                  className={inputClass}
                  placeholder="https://example.com/logo.png"
                />
                <label className={cn(secondaryBtnClass, 'w-full cursor-pointer py-1.5 text-xs')}>
                  <Upload className="h-3.5 w-3.5" />
                  {uploadingAsset === 'logo' ? 'Uploading logo…' : 'Upload to tenant-branding'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    disabled={uploadingAsset !== null}
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      setUploadingAsset('logo');
                      try {
                        const up = await uploadTenantFile(f, 'tenant-branding');
                        setDraft((prev) => ({ ...prev, logoPath: up.storagePath, logoUrl: up.signedUrl || prev.logoUrl }));
                        pushToast({ kind: 'success', title: 'Logo uploaded', description: 'Publish branding to apply across the workspace.' });
                      } catch (err) {
                        pushToast({ kind: 'error', title: 'Logo upload failed', description: err instanceof Error ? err.message : undefined });
                      } finally {
                        setUploadingAsset(null);
                        e.target.value = '';
                      }
                    }}
                  />
                </label>
              </div>
            </Field>
            <Field label="Icon URL" htmlFor="br-icon">
              <div className="space-y-2">
                <input
                  id="br-icon"
                  type="text"
                  value={draft.iconUrl || ''}
                  onChange={(e) => setDraft((prev) => ({ ...prev, iconUrl: e.target.value, iconPath: '' }))}
                  className={inputClass}
                  placeholder="https://example.com/icon.png"
                />
                <label className={cn(secondaryBtnClass, 'w-full cursor-pointer py-1.5 text-xs')}>
                  <Upload className="h-3.5 w-3.5" />
                  {uploadingAsset === 'icon' ? 'Uploading icon…' : 'Upload to tenant-branding'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    disabled={uploadingAsset !== null}
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      setUploadingAsset('icon');
                      try {
                        const up = await uploadTenantFile(f, 'tenant-branding');
                        setDraft((prev) => ({ ...prev, iconPath: up.storagePath, iconUrl: up.signedUrl || prev.iconUrl }));
                        pushToast({ kind: 'success', title: 'Icon uploaded', description: 'Publish branding to apply across the workspace.' });
                      } catch (err) {
                        pushToast({ kind: 'error', title: 'Icon upload failed', description: err instanceof Error ? err.message : undefined });
                      } finally {
                        setUploadingAsset(null);
                        e.target.value = '';
                      }
                    }}
                  />
                </label>
              </div>
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1">
            {colorFields.map((cf) => (
              <Field key={cf.key} label={cf.label} htmlFor={`br-${cf.key}`}>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label={cf.label}
                    value={/^#[0-9a-fA-F]{6}$/.test(draft[cf.key]) ? draft[cf.key] : palette.champagne}
                    onChange={(e) => update(cf.key, e.target.value.toUpperCase())}
                    className="h-9 w-10 shrink-0 cursor-pointer rounded border border-slate-300 bg-transparent p-0.5 dark:border-slate-700"
                  />
                  <input
                    id={`br-${cf.key}`}
                    type="text"
                    value={draft[cf.key]}
                    onChange={(e) => update(cf.key, e.target.value)}
                    className={cn(inputClass, 'font-mono text-xs')}
                  />
                </div>
              </Field>
            ))}
          </div>

          <Field label="Login headline" htmlFor="br-lh">
            <input id="br-lh" type="text" value={draft.loginHeadline || ''} onChange={(e) => update('loginHeadline', e.target.value)} className={inputClass} />
          </Field>
          <Field label="Login message" htmlFor="br-lm">
            <textarea id="br-lm" rows={2} value={draft.loginMessage || ''} onChange={(e) => update('loginMessage', e.target.value)} className={inputClass} />
          </Field>
          <Field label="Dashboard welcome message" htmlFor="br-wm">
            <input id="br-wm" type="text" value={draft.welcomeMessage || ''} onChange={(e) => update('welcomeMessage', e.target.value)} className={inputClass} />
          </Field>
          <Field label="Default theme" htmlFor="br-theme">
            <select id="br-theme" value={draft.defaultTheme || 'dark'} onChange={(e) => update('defaultTheme', e.target.value as 'dark' | 'light')} className={selectClass}>
              <option value="dark">Dark</option>
              <option value="light">Light</option>
            </select>
          </Field>
        </div>

        {/* Live Side-by-Side Preview */}
        <div className="space-y-4 lg:col-span-7">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setPreviewTab('dashboard')} className={cn(secondaryBtnClass, previewTab === 'dashboard' && 'border-[var(--brand-primary)]')}>
                Dashboard & chat
              </button>
              <button type="button" onClick={() => setPreviewTab('login')} className={cn(secondaryBtnClass, previewTab === 'login' && 'border-[var(--brand-primary)]')}>
                Login screen
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              {[draft.primaryColor, draft.secondaryColor, draft.accentColor, draft.sidebarColor].map((c, i) => (
                <BrandSwatch key={i} $color={c} className="h-4 w-4 rounded border border-slate-300 dark:border-white/20" />
              ))}
            </div>
          </div>

          {previewTab === 'dashboard' ? (
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-ink text-ivory shadow-lg dark:border-slate-800">
              <div className="grid min-h-[420px] sm:grid-cols-12">
                <BrandSidebarSurface $bg={draft.sidebarColor} className="border-r border-white/10 p-4 sm:col-span-4">
                  <div className="flex items-center gap-2">
                    <BrandMark size={22} color={draft.primaryColor} logoUrl={draft.logoUrl} name={draft.companyName} />
                    <div className="min-w-0">
                      <p className="truncate font-display text-xs font-semibold text-ivory">{draft.companyName}</p>
                      <p className="truncate font-mono text-[10px] text-muted">{workspace?.slug}.tenantos</p>
                    </div>
                  </div>
                  <div className="mt-5 space-y-1 text-xs">
                    <PreviewActiveNav $bg={draft.primaryColor} $fg={primaryFg} className="rounded px-2.5 py-1.5 font-medium">
                      Overview
                    </PreviewActiveNav>
                    <div className="px-2.5 py-1.5 text-muted"># general</div>
                    <div className="px-2.5 py-1.5 text-muted">Projects</div>
                    <div className="px-2.5 py-1.5 text-muted">Directory</div>
                  </div>
                </BrandSidebarSurface>
                <div className="space-y-4 p-5 sm:col-span-8">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                    <div>
                      <p className="font-display text-sm font-semibold">{draft.companyName} Overview</p>
                      <p className="text-[11px] text-muted">{draft.welcomeMessage || draft.tagline}</p>
                    </div>
                    <BrandPrimaryButton type="button" $bg={draft.primaryColor} $fg={primaryFg} className="rounded px-3 py-1.5 text-xs font-medium">
                      New project
                    </BrandPrimaryButton>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-md border border-slate-800 bg-panel p-3">
                      <p className="text-[11px] text-muted">Sprint progress</p>
                      <p className="mt-1 font-mono text-lg font-semibold">74%</p>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                        <BrandProgressFill $percent={74} $color={draft.primaryColor} className="h-full rounded-full" />
                      </div>
                    </div>
                    <div className="rounded-md border border-slate-800 bg-panel p-3">
                      <p className="text-[11px] text-muted">Healthy milestones</p>
                      <p className="mt-1 font-mono text-lg font-semibold">
                        <PreviewAccentText $color={draft.accentColor}>On track</PreviewAccentText>
                      </p>
                      <p className="mt-2 flex items-center gap-1.5 text-[11px] text-muted">
                        <PreviewDot $color={draft.secondaryColor} className="h-2 w-2 rounded-full" />
                        Secondary accent
                      </p>
                    </div>
                  </div>
                  <div className="rounded-md border border-slate-800 bg-panel p-3.5 text-xs">
                    <p className="font-medium text-ivory">
                      Maya Nair <span className="font-mono text-[10px] text-slate-500">· #announcements · 09:42</span>
                    </p>
                    <p className="mt-1 text-muted">
                      Updated our workspace theme to reflect <PreviewAccentText $color={draft.secondaryColor}>{draft.companyName}</PreviewAccentText> brand guidelines.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex min-h-[420px] items-center justify-center rounded-xl border border-slate-200 bg-ink p-8 dark:border-slate-800">
              <div className="w-full max-w-sm rounded-xl border border-slate-800 bg-panel p-6 text-ivory">
                <div className="flex items-center gap-2.5">
                  <BrandMark size={26} color={draft.primaryColor} logoUrl={draft.logoUrl} name={draft.companyName} />
                  <div>
                    <p className="font-display text-sm font-semibold">{draft.companyName}</p>
                    <p className="font-mono text-[10px] text-muted">{workspace?.slug}.tenantos</p>
                  </div>
                </div>
                <p className="mt-4 font-display text-lg font-semibold">{draft.loginHeadline || `Sign in to ${draft.companyName}`}</p>
                <p className="mt-1 text-xs text-muted">{draft.loginMessage}</p>
                <div className="mt-4 space-y-2.5">
                  <div className="h-9 rounded-md border border-slate-700 bg-ink" />
                  <div className="h-9 rounded-md border border-slate-700 bg-ink" />
                  <BrandPrimaryButton type="button" $bg={draft.primaryColor} $fg={primaryFg} className="mt-1 w-full rounded-md py-2 text-xs font-medium">
                    Sign in
                  </BrandPrimaryButton>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-5 py-4 dark:border-slate-800/80 dark:bg-panel">
        <div>
          <p className="text-sm font-medium text-slate-900 dark:text-ivory">Adaptive Workspace modules</p>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-muted">
            Enable or disable workspace modules such as channels, projects, workforce, and announcements. Module toggles are configured in Company Settings and enforced directly in PostgreSQL Row Level Security.
          </p>
        </div>
        {workspace?.slug && (
          <Link to={`/t/${workspace.slug}/settings`} className={secondaryBtnClass}>
            Open Company Settings
          </Link>
        )}
      </div>
    </div>
  );
};
