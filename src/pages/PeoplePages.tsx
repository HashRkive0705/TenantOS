import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, Edit3, MailPlus, Plus, Search, Shield, Trash2, UserCheck, UserX, Users, X } from 'lucide-react';
import {
  Avatar,
  cn,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  formatShortDate,
  ghostBtnClass,
  inputClass,
  Modal,
  PageHeader,
  PaginationBar,
  secondaryBtnClass,
  selectClass,
  SkeletonRows,
  StatusText,
} from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useSocket } from '../context/SocketContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest } from '../services/api.ts';
import { BrandPrimaryButton } from '../themes/BrandTheme.tsx';
import type { RoleSummary } from '../types/index.ts';

interface EmployeeRow {
  id: string;
  email: string;
  name: string;
  avatarUrl?: string;
  designation?: string;
  managerId?: string | null;
  managerName?: string;
  departmentId?: string | null;
  departmentName?: string;
  teamIds?: string[];
  teamNames?: string[];
  managedTeamIds?: string[];
  roleId: string;
  roleName: string;
  isProtectedAdmin: boolean;
  status: 'active' | 'suspended';
  phone?: string;
  timezone?: string;
  online?: boolean;
}

interface EmployeeProfileSummary {
  id: string;
  name: string;
  email: string;
  phone?: string;
  timezone?: string;
  bio?: string;
  avatarUrl?: string;
  status: string;
  joinedAt?: string;
  lastActiveAt?: string;
  designation?: string;
  employmentType?: string;
  workLocation?: string;
  departmentName?: string;
  roleName?: string;
  managerId?: string | null;
  managerName?: string;
  todayAvailability?: 'on_leave' | 'wfh' | 'in_office' | 'unknown_no_leave';
  upcomingLeave?: { startDate: string; endDate: string; days?: number }[];
  openTasks?: number;
  teams?: { id: string; name: string; isManager?: boolean }[];
}

interface DepartmentItem {
  id: string;
  name: string;
  description?: string;
}

interface TeamItem {
  id: string;
  name: string;
  description?: string;
  departmentId?: string | null;
  leadId?: string | null;
  memberIds: string[];
}

interface InvitationItem {
  id: string;
  email: string;
  roleName: string;
  designation?: string;
  invitedByName?: string;
  status: 'pending' | 'accepted' | 'revoked';
  expiresAt: string;
  createdAt: string;
}

export const DirectoryPage: React.FC = () => {
  const { user, role: myRole, can } = useAuth();
  const { onlineUsers } = useSocket();
  const { pushToast } = useToast();

  const PAGE_SIZE = 25;
  const [tab, setTab] = useState<'employees' | 'invitations'>('employees');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [allManagers, setAllManagers] = useState<{ id: string; name: string }[]>([]);
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);
  const [teams, setTeams] = useState<TeamItem[]>([]);
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [invitations, setInvitations] = useState<InvitationItem[]>([]);

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');

  // Invite modal
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRoleId, setInviteRoleId] = useState('');
  const [inviteDeptId, setInviteDeptId] = useState('');
  const [inviteDesignation, setInviteDesignation] = useState('');
  const [inviteTeamIds, setInviteTeamIds] = useState<string[]>([]);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [lastInviteLink, setLastInviteLink] = useState('');

  // Edit modal
  const [editTarget, setEditTarget] = useState<EmployeeRow | null>(null);
  const [editDesignation, setEditDesignation] = useState('');
  const [editDeptId, setEditDeptId] = useState('');
  const [editManagerId, setEditManagerId] = useState('');
  const [editTeamIds, setEditTeamIds] = useState<string[]>([]);
  const [editManagedTeamIds, setEditManagedTeamIds] = useState<string[]>([]);
  const [editBusy, setEditBusy] = useState(false);

  // Role assignment modal
  const [roleTarget, setRoleTarget] = useState<EmployeeRow | null>(null);
  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [roleError, setRoleError] = useState('');
  const [roleBusy, setRoleBusy] = useState(false);

  // Confirmations
  const [statusTarget, setStatusTarget] = useState<EmployeeRow | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<InvitationItem | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);

  // Employee profile drawer
  const [profileTarget, setProfileTarget] = useState<EmployeeRow | null>(null);
  const [profileData, setProfileData] = useState<EmployeeProfileSummary | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState('');

  const onlineSet = useMemo(() => new Set(onlineUsers), [onlineUsers]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadMeta = useCallback(async () => {
    try {
      const [deptRes, teamRes, roleRes, mgrRes] = await Promise.all([
        apiRequest<{ departments: DepartmentItem[] }>('/api/users/departments'),
        apiRequest<{ teams: TeamItem[] }>('/api/users/teams'),
        apiRequest<{ roles: RoleSummary[] }>('/api/roles'),
        apiRequest<{ employees: { id: string; name: string }[] }>('/api/users/employees'),
      ]);
      setDepartments(deptRes.departments || []);
      setTeams(teamRes.teams || []);
      setAllManagers((mgrRes.employees || []).map((e) => ({ id: e.id, name: e.name })));
      const loadedRoles = roleRes.roles || [];
      setRoles(loadedRoles);
      const defaultRole = loadedRoles.find((r) => r.isDefault) || loadedRoles[loadedRoles.length - 1];
      if (defaultRole) setInviteRoleId((prev) => prev || defaultRole.id);

      if (can('users.invite')) {
        const invRes = await apiRequest<{ invitations: InvitationItem[] }>('/api/users/invitations').catch(() => ({ invitations: [] }));
        setInvitations(invRes.invitations || []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load directory metadata.');
    }
  }, [can]);

  const loadEmployees = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (debouncedQuery) params.set('q', debouncedQuery);
      if (deptFilter) params.set('departmentId', deptFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const empRes = await apiRequest<{ employees: EmployeeRow[]; total?: number }>(`/api/users/employees?${params.toString()}`);
      const list = empRes.employees || [];
      setEmployees(list);
      setTotal(typeof empRes.total === 'number' ? empRes.total : list.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load directory.');
    } finally {
      setLoading(false);
    }
  }, [page, debouncedQuery, deptFilter, statusFilter]);

  const load = useCallback(async () => {
    await Promise.all([loadMeta(), loadEmployees()]);
  }, [loadMeta, loadEmployees]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    void loadEmployees();
  }, [loadEmployees]);

  const toggleId = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteBusy(true);
    setLastInviteLink('');
    try {
      const res = await apiRequest<{ invitation: InvitationItem; invitePath?: string }>('/api/users/invitations', {
        method: 'POST',
        body: {
          email: inviteEmail.trim(),
          roleId: inviteRoleId,
          departmentId: inviteDeptId || null,
          teamIds: inviteTeamIds,
          designation: inviteDesignation.trim() || undefined,
        },
      });
      pushToast({ kind: 'success', title: 'Invitation created', description: `Sent to ${res.invitation.email} as ${res.invitation.roleName}.` });
      if (res.invitePath) {
        setLastInviteLink(`${window.location.origin}${res.invitePath}`);
      } else {
        setInviteOpen(false);
      }
      setInviteEmail('');
      setInviteDesignation('');
      setInviteTeamIds([]);
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Invitation failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setInviteBusy(false);
    }
  };

  const openProfile = async (emp: EmployeeRow) => {
    setProfileTarget(emp);
    setProfileData(null);
    setProfileError('');
    setProfileLoading(true);
    try {
      const res = await apiRequest<{ profile?: EmployeeProfileSummary } & Partial<EmployeeProfileSummary>>(
        `/api/users/employees/${emp.id}/profile`
      );
      setProfileData(res.profile ?? (res as EmployeeProfileSummary));
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Unable to load employee profile.');
    } finally {
      setProfileLoading(false);
    }
  };

  const openEdit = (emp: EmployeeRow) => {
    setEditTarget(emp);
    setEditDesignation(emp.designation || '');
    setEditDeptId(emp.departmentId || '');
    setEditManagerId(emp.managerId || '');
    setEditTeamIds(emp.teamIds || []);
    setEditManagedTeamIds(emp.managedTeamIds || []);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setEditBusy(true);
    try {
      await apiRequest(`/api/users/employees/${editTarget.id}`, {
        method: 'PATCH',
        body: {
          designation: editDesignation.trim(),
          departmentId: editDeptId || null,
          managerId: editManagerId || null,
          teamIds: editTeamIds,
          ...(myRole?.isProtectedAdmin ? { managedTeamIds: editManagedTeamIds } : {}),
        },
      });
      pushToast({ kind: 'success', title: 'Employee updated', description: editTarget.name });
      setEditTarget(null);
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Update failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setEditBusy(false);
    }
  };

  const handleAssignRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roleTarget || !selectedRoleId) return;
    setRoleBusy(true);
    setRoleError('');
    try {
      const res = await apiRequest<{ roleName: string }>(`/api/users/employees/${roleTarget.id}/role`, {
        method: 'POST',
        body: { roleId: selectedRoleId },
      });
      pushToast({ kind: 'success', title: 'Role assigned', description: `${roleTarget.name} is now ${res.roleName}.` });
      setRoleTarget(null);
      await load();
    } catch (err) {
      setRoleError(err instanceof Error ? err.message : 'Unable to assign role.');
    } finally {
      setRoleBusy(false);
    }
  };

  const handleToggleStatus = async () => {
    if (!statusTarget) return;
    const nextStatus = statusTarget.status === 'active' ? 'suspended' : 'active';
    setStatusBusy(true);
    try {
      await apiRequest(`/api/users/employees/${statusTarget.id}/status`, {
        method: 'POST',
        body: { status: nextStatus },
      });
      pushToast({
        kind: 'success',
        title: nextStatus === 'suspended' ? 'Member suspended' : 'Member reactivated',
        description: statusTarget.name,
      });
      setStatusTarget(null);
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Action blocked', description: err instanceof Error ? err.message : undefined });
    } finally {
      setStatusBusy(false);
    }
  };

  const handleRevokeInvite = async () => {
    if (!revokeTarget) return;
    setRevokeBusy(true);
    try {
      await apiRequest(`/api/users/invitations/${revokeTarget.id}`, { method: 'DELETE' });
      pushToast({ kind: 'info', title: 'Invitation revoked' });
      setRevokeTarget(null);
      await loadMeta();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Unable to revoke', description: err instanceof Error ? err.message : undefined });
    } finally {
      setRevokeBusy(false);
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      pushToast({ kind: 'success', title: 'Copied to clipboard' });
    } catch {
      pushToast({ kind: 'error', title: 'Clipboard unavailable', description: 'Copy the link manually from the input box.' });
    }
  };

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Employee directory"
        description="Tenant-scoped members, department placement, assigned teams, and role boundaries."
        actions={
          can('users.invite') && (
            <BrandPrimaryButton
              type="button"
              onClick={() => {
                setLastInviteLink('');
                setInviteOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-sm font-medium"
            >
              <MailPlus className="h-4 w-4" />
              Invite employee
            </BrandPrimaryButton>
          )
        }
      />

      {can('users.invite') && (
        <div className="mb-5 flex items-center gap-6 border-b border-slate-200 text-sm dark:border-slate-800">
          <button
            type="button"
            onClick={() => setTab('employees')}
            className={cn(
              '-mb-px border-b-2 pb-2.5 font-medium transition-colors',
              tab === 'employees'
                ? 'border-[var(--brand-primary)] text-slate-900 dark:text-slate-50'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-muted dark:hover:text-ivory'
            )}
          >
            Members ({total})
          </button>
          <button
            type="button"
            onClick={() => setTab('invitations')}
            className={cn(
              '-mb-px border-b-2 pb-2.5 font-medium transition-colors',
              tab === 'invitations'
                ? 'border-[var(--brand-primary)] text-slate-900 dark:text-slate-50'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-muted dark:hover:text-ivory'
            )}
          >
            Invitations ({invitations.filter((i) => i.status === 'pending').length} pending)
          </button>
        </div>
      )}

      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {tab === 'employees' && (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-12">
            <div className="relative sm:col-span-6">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="Search by name, email, role, or designation..."
                className={cn(inputClass, 'pl-9')}
              />
            </div>
            <div className="sm:col-span-3">
              <select
                value={deptFilter}
                onChange={(e) => {
                  setDeptFilter(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by department"
                className={selectClass}
              >
                <option value="">All departments</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-3">
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value as 'all' | 'active' | 'suspended');
                  setPage(1);
                }}
                aria-label="Filter by status"
                className={selectClass}
              >
                <option value="all">All statuses</option>
                <option value="active">Active only</option>
                <option value="suspended">Suspended only</option>
              </select>
            </div>
          </div>

          {loading ? (
            <SkeletonRows count={6} />
          ) : employees.length === 0 ? (
            <EmptyState title="No matching employees" description="Adjust your search term or department filter to view members." />
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead className="border-b border-slate-200 text-xs font-medium text-slate-500 dark:border-slate-800 dark:text-muted">
                  <tr>
                    <th className="px-4 py-3">Member</th>
                    <th className="px-4 py-3">Department & teams</th>
                    <th className="px-4 py-3">Designation</th>
                    <th className="px-4 py-3">Role</th>
                    <th className="px-4 py-3">Status</th>
                    {(can('users.edit') || can('roles.assign') || can('users.remove')) && <th className="px-4 py-3 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {employees.map((emp) => {
                    const isOnline = onlineSet.has(emp.id) || Boolean(emp.online);
                    const isSelf = emp.id === user?.id;
                    return (
                      <tr key={emp.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <Avatar name={emp.name} src={emp.avatarUrl} size="sm" online={isOnline} />
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => void openProfile(emp)}
                                className="block max-w-full truncate text-left font-medium text-slate-900 hover:text-[var(--brand-link)] hover:underline dark:text-ivory"
                              >
                                {emp.name} {isSelf && <span className="text-xs font-normal text-muted">· You</span>}
                              </button>
                              <p className="truncate font-mono text-xs text-slate-500 dark:text-muted">{emp.email}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600 dark:text-muted">
                          <p className="font-medium text-slate-800 dark:text-ivory">{emp.departmentName || 'Unassigned'}</p>
                          {emp.teamNames && emp.teamNames.length > 0 && (
                            <p className="mt-0.5 text-slate-500 dark:text-muted">{emp.teamNames.join(' · ')}</p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600 dark:text-muted">
                          <p>{emp.designation || '—'}</p>
                          {emp.managerName && <p className="mt-0.5 text-[11px] text-muted">Reports to {emp.managerName}</p>}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <span className="font-medium text-slate-900 dark:text-ivory">{emp.roleName}</span>
                          {emp.isProtectedAdmin && <span className="block text-[11px] text-muted">Protected admin</span>}
                        </td>
                        <td className="px-4 py-3">
                          <StatusText status={emp.status} />
                          <span className="block text-[11px] text-muted">{isOnline ? 'Online' : 'Offline'}</span>
                        </td>
                        {(can('users.edit') || can('roles.assign') || can('users.remove')) && (
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-1">
                              {can('users.edit') && (
                                <button type="button" onClick={() => openEdit(emp)} title="Edit member" className={ghostBtnClass}>
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {can('roles.assign') && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRoleTarget(emp);
                                    setSelectedRoleId(emp.roleId);
                                    setRoleError('');
                                  }}
                                  title="Assign role"
                                  className={ghostBtnClass}
                                >
                                  <Shield className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {can('users.remove') && (
                                <button
                                  type="button"
                                  onClick={() => setStatusTarget(emp)}
                                  title={emp.status === 'active' ? 'Suspend member' : 'Reactivate member'}
                                  className={ghostBtnClass}
                                >
                                  {emp.status === 'active' ? (
                                    <UserX className="h-3.5 w-3.5 text-rose-500" />
                                  ) : (
                                    <UserCheck className="h-3.5 w-3.5 text-emerald-500" />
                                  )}
                                </button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <PaginationBar page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
        </>
      )}

      {tab === 'invitations' && (
        <div>
          {invitations.length === 0 ? (
            <EmptyState title="No invitations sent" description="Invite new teammates with an exact role, department, and team placement." />
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead className="border-b border-slate-200 text-xs font-medium text-slate-500 dark:border-slate-800 dark:text-muted">
                  <tr>
                    <th className="px-4 py-3">Email</th>
                    <th className="px-4 py-3">Role & title</th>
                    <th className="px-4 py-3">Invited by</th>
                    <th className="px-4 py-3">Expires</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {invitations.map((inv) => (
                    <tr key={inv.id}>
                      <td className="px-4 py-3 font-mono text-xs text-slate-900 dark:text-ivory">{inv.email}</td>
                      <td className="px-4 py-3 text-xs text-slate-600 dark:text-muted">
                        {inv.roleName} · {inv.designation || 'Team Member'}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500 dark:text-muted">{inv.invitedByName || '—'}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-muted">{formatShortDate(inv.expiresAt)}</td>
                      <td className="px-4 py-3">
                        <StatusText status={inv.status} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        {inv.status === 'pending' && (
                          <button type="button" onClick={() => setRevokeTarget(inv)} className={ghostBtnClass}>
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Invite Modal */}
      <Modal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        title="Invite employee"
        description="Generates a single-use, 7-day SHA-256-hashed invitation token. Emails send via the send-invitation-email Edge Function when configured, and a copyable link is shown below."
      >
        {lastInviteLink && (
          <div className="mb-4 rounded-md border border-emerald-300 bg-emerald-50 p-3 text-xs dark:border-emerald-500/40 dark:bg-emerald-500/10">
            <p className="font-medium text-emerald-900 dark:text-emerald-200">Invitation link (share securely)</p>
            <div className="mt-2 flex items-center gap-2">
              <input type="text" readOnly value={lastInviteLink} className={cn(inputClass, 'font-mono text-xs')} />
              <button type="button" onClick={() => void copyText(lastInviteLink)} className={secondaryBtnClass}>
                <Copy className="h-3.5 w-3.5" />
                Copy
              </button>
            </div>
          </div>
        )}
        <form onSubmit={(e) => void handleInvite(e)} className="space-y-4">
          <Field label="Work email" htmlFor="inv-email">
            <input id="inv-email" type="email" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} className={inputClass} placeholder="teammate@company.com" />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Assigned role" htmlFor="inv-role">
              <select id="inv-role" value={inviteRoleId} onChange={(e) => setInviteRoleId(e.target.value)} className={selectClass} required>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Department" htmlFor="inv-dept">
              <select id="inv-dept" value={inviteDeptId} onChange={(e) => setInviteDeptId(e.target.value)} className={selectClass}>
                <option value="">None</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Designation" htmlFor="inv-title">
            <input id="inv-title" type="text" value={inviteDesignation} onChange={(e) => setInviteDesignation(e.target.value)} className={inputClass} placeholder="Product Engineer" />
          </Field>
          {teams.length > 0 && (
            <Field label="Teams">
              <div className="grid max-h-36 grid-cols-2 gap-2 overflow-y-auto rounded-md border border-slate-200 p-2.5 text-xs dark:border-slate-800">
                {teams.map((t) => (
                  <label key={t.id} className="flex items-center gap-2 text-slate-700 dark:text-muted">
                    <input type="checkbox" checked={inviteTeamIds.includes(t.id)} onChange={() => setInviteTeamIds((prev) => toggleId(prev, t.id))} />
                    <span className="truncate">{t.name}</span>
                  </label>
                ))}
              </div>
            </Field>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setInviteOpen(false)} className={secondaryBtnClass}>
              Close
            </button>
            <BrandPrimaryButton type="submit" disabled={inviteBusy} className="rounded-md px-4 py-2 text-sm font-medium">
              {inviteBusy ? 'Sending…' : 'Send invitation'}
            </BrandPrimaryButton>
          </div>
        </form>
      </Modal>

      {/* Edit Modal */}
      <Modal open={Boolean(editTarget)} onClose={() => setEditTarget(null)} title={`Edit ${editTarget?.name || ''}`}>
        <form onSubmit={(e) => void handleSaveEdit(e)} className="space-y-4">
          <Field label="Designation" htmlFor="ed-title">
            <input id="ed-title" type="text" value={editDesignation} onChange={(e) => setEditDesignation(e.target.value)} className={inputClass} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Department" htmlFor="ed-dept">
              <select id="ed-dept" value={editDeptId} onChange={(e) => setEditDeptId(e.target.value)} className={selectClass}>
                <option value="">Unassigned</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Reporting manager" htmlFor="ed-mgr">
              <select id="ed-mgr" value={editManagerId} onChange={(e) => setEditManagerId(e.target.value)} className={selectClass}>
                <option value="">None</option>
                {allManagers
                  .filter((m) => m.id !== editTarget?.id)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
              </select>
            </Field>
          </div>
          <Field label="Member of teams">
            <div className="grid max-h-36 grid-cols-2 gap-2 overflow-y-auto rounded-md border border-slate-200 p-2.5 text-xs dark:border-slate-800">
              {teams.map((t) => (
                <label key={t.id} className="flex items-center gap-2 text-slate-700 dark:text-muted">
                  <input type="checkbox" checked={editTeamIds.includes(t.id)} onChange={() => setEditTeamIds((prev) => toggleId(prev, t.id))} />
                  <span className="truncate">{t.name}</span>
                </label>
              ))}
            </div>
          </Field>
          {myRole?.isProtectedAdmin && (
            <Field label="Managed teams (workforce approval scope)" hint="Controls which teams this manager can inspect and approve leave/WFH requests for.">
              <div className="grid max-h-36 grid-cols-2 gap-2 overflow-y-auto rounded-md border border-slate-200 p-2.5 text-xs dark:border-slate-800">
                {teams.map((t) => (
                  <label key={t.id} className="flex items-center gap-2 text-slate-700 dark:text-muted">
                    <input type="checkbox" checked={editManagedTeamIds.includes(t.id)} onChange={() => setEditManagedTeamIds((prev) => toggleId(prev, t.id))} />
                    <span className="truncate">{t.name}</span>
                  </label>
                ))}
              </div>
            </Field>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setEditTarget(null)} className={secondaryBtnClass}>
              Cancel
            </button>
            <BrandPrimaryButton type="submit" disabled={editBusy} className="rounded-md px-4 py-2 text-sm font-medium">
              {editBusy ? 'Saving…' : 'Save changes'}
            </BrandPrimaryButton>
          </div>
        </form>
      </Modal>

      {/* Assign Role Modal */}
      <Modal
        open={Boolean(roleTarget)}
        onClose={() => setRoleTarget(null)}
        title={`Assign role to ${roleTarget?.name || ''}`}
        description="Server-side anti-escalation prevents assigning protected administrator roles or roles containing permissions you do not hold."
      >
        {roleError && (
          <div className="mb-4">
            <ErrorState message={roleError} />
          </div>
        )}
        <form onSubmit={(e) => void handleAssignRole(e)} className="space-y-4">
          <Field label="Role" htmlFor="assign-role">
            <select id="assign-role" value={selectedRoleId} onChange={(e) => setSelectedRoleId(e.target.value)} className={selectClass}>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} {r.isProtectedAdmin ? '(Protected)' : ''}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setRoleTarget(null)} className={secondaryBtnClass}>
              Cancel
            </button>
            <BrandPrimaryButton type="submit" disabled={roleBusy} className="rounded-md px-4 py-2 text-sm font-medium">
              {roleBusy ? 'Updating…' : 'Update role'}
            </BrandPrimaryButton>
          </div>
        </form>
      </Modal>

      {/* Employee Profile & Availability Drawer */}
      {profileTarget && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/60" onMouseDown={(e) => { if (e.target === e.currentTarget) setProfileTarget(null); }}>
          <aside className="flex h-full w-full max-w-md flex-col overflow-y-auto border-l border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-panel">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-4 dark:border-slate-800">
              <div className="flex items-center gap-3 min-w-0">
                <Avatar name={profileData?.name || profileTarget.name} src={profileData?.avatarUrl || profileTarget.avatarUrl} size="md" online={onlineSet.has(profileTarget.id)} />
                <div className="min-w-0">
                  <h2 className="truncate font-display text-base font-semibold text-slate-900 dark:text-slate-50">{profileData?.name || profileTarget.name}</h2>
                  <p className="truncate text-xs text-slate-500">{profileData?.designation || profileTarget.designation || 'Team member'}</p>
                  <p className="truncate font-mono text-[11px] text-muted">{profileData?.email || profileTarget.email}</p>
                </div>
              </div>
              <button type="button" onClick={() => setProfileTarget(null)} aria-label="Close profile" className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800">
                <X className="h-4 w-4" />
              </button>
            </div>

            {profileLoading ? (
              <div className="mt-4"><SkeletonRows count={5} /></div>
            ) : profileError ? (
              <div className="mt-4"><ErrorState message={profileError} /></div>
            ) : profileData ? (
              <div className="mt-4 space-y-5 text-xs">
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-md border border-slate-200 p-3 dark:border-slate-800">
                    <p className="text-slate-500">Today’s availability</p>
                    <p className="mt-1 font-medium text-slate-900 dark:text-ivory">
                      {profileData.todayAvailability === 'on_leave'
                        ? 'On approved leave'
                        : profileData.todayAvailability === 'wfh'
                          ? 'Working from home'
                          : profileData.todayAvailability === 'in_office'
                            ? 'In office (check-in)'
                            : 'No leave scheduled'}
                    </p>
                  </div>
                  <div className="rounded-md border border-slate-200 p-3 dark:border-slate-800">
                    <p className="text-slate-500">Open tasks</p>
                    <p className="mt-1 font-mono text-base font-semibold tabular-nums text-slate-900 dark:text-ivory">{profileData.openTasks ?? 0}</p>
                  </div>
                </div>

                {profileData.bio && (
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-ivory">Bio</p>
                    <p className="mt-1 leading-relaxed text-slate-600 dark:text-muted">{profileData.bio}</p>
                  </div>
                )}

                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
                  <div><dt className="text-slate-500">Role</dt><dd className="mt-0.5 font-medium text-slate-900 dark:text-ivory">{profileData.roleName || '—'}</dd></div>
                  <div><dt className="text-slate-500">Status</dt><dd className="mt-0.5"><StatusText status={profileData.status} /></dd></div>
                  <div><dt className="text-slate-500">Department</dt><dd className="mt-0.5 font-medium text-slate-900 dark:text-ivory">{profileData.departmentName || 'Unassigned'}</dd></div>
                  <div><dt className="text-slate-500">Manager</dt><dd className="mt-0.5 font-medium text-slate-900 dark:text-ivory">{profileData.managerName || '—'}</dd></div>
                  <div><dt className="text-slate-500">Employment</dt><dd className="mt-0.5 capitalize text-slate-700 dark:text-muted">{(profileData.employmentType || '—').replace(/_/g, ' ')}</dd></div>
                  <div><dt className="text-slate-500">Location</dt><dd className="mt-0.5 text-slate-700 dark:text-muted">{profileData.workLocation || '—'}</dd></div>
                  <div><dt className="text-slate-500">Phone</dt><dd className="mt-0.5 font-mono text-slate-700 dark:text-muted">{profileData.phone || '—'}</dd></div>
                  <div><dt className="text-slate-500">Timezone</dt><dd className="mt-0.5 font-mono text-slate-700 dark:text-muted">{profileData.timezone || '—'}</dd></div>
                </dl>

                <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
                  <p className="font-semibold text-slate-900 dark:text-ivory">Teams</p>
                  {profileData.teams && profileData.teams.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {profileData.teams.map((t) => (
                        <span key={t.id} className="rounded border border-slate-200 px-2 py-0.5 text-slate-700 dark:border-slate-700 dark:text-muted">
                          {t.name}{t.isManager ? ' · Manager' : ''}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-1 text-slate-500">Not assigned to any team.</p>
                  )}
                </div>

                <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
                  <p className="font-semibold text-slate-900 dark:text-ivory">Upcoming approved leave</p>
                  {profileData.upcomingLeave && profileData.upcomingLeave.length > 0 ? (
                    <ul className="mt-2 space-y-1 font-mono text-slate-600 dark:text-muted">
                      {profileData.upcomingLeave.map((l, i) => (
                        <li key={i}>{formatShortDate(l.startDate)} – {formatShortDate(l.endDate)}{l.days ? ` (${l.days}d)` : ''}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-slate-500">None scheduled.</p>
                  )}
                  <p className="mt-2 text-[11px] text-muted">Dates only — private leave types, reasons, and documents are never shown on directory profiles.</p>
                </div>
              </div>
            ) : null}
          </aside>
        </div>
      )}

      {/* Confirmations */}
      <ConfirmDialog
        open={Boolean(statusTarget)}
        title={statusTarget?.status === 'active' ? 'Suspend workspace member?' : 'Reactivate workspace member?'}
        description={
          statusTarget?.status === 'active'
            ? `${statusTarget.name} will be disconnected immediately and blocked from this workspace. The final active Company Admin cannot be suspended.`
            : `${statusTarget?.name || ''} will regain access with their assigned role.`
        }
        confirmLabel={statusTarget?.status === 'active' ? 'Suspend member' : 'Reactivate'}
        danger={statusTarget?.status === 'active'}
        busy={statusBusy}
        onConfirm={() => void handleToggleStatus()}
        onCancel={() => setStatusTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Revoke invitation?"
        description={`The invitation link sent to ${revokeTarget?.email || ''} will stop working immediately.`}
        confirmLabel="Revoke invitation"
        danger
        busy={revokeBusy}
        onConfirm={() => void handleRevokeInvite()}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
};

export const TeamsPage: React.FC = () => {
  const { can } = useAuth();
  const { pushToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);
  const [teams, setTeams] = useState<TeamItem[]>([]);
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);

  const [deptOpen, setDeptOpen] = useState(false);
  const [editingDept, setEditingDept] = useState<DepartmentItem | null>(null);
  const [deptName, setDeptName] = useState('');
  const [deptDesc, setDeptDesc] = useState('');
  const [deptBusy, setDeptBusy] = useState(false);
  const [deleteDeptTarget, setDeleteDeptTarget] = useState<DepartmentItem | null>(null);

  const [teamOpen, setTeamOpen] = useState(false);
  const [editingTeam, setEditingTeam] = useState<TeamItem | null>(null);
  const [teamName, setTeamName] = useState('');
  const [teamDesc, setTeamDesc] = useState('');
  const [teamDeptId, setTeamDeptId] = useState('');
  const [teamLeadId, setTeamLeadId] = useState('');
  const [teamMemberIds, setTeamMemberIds] = useState<string[]>([]);
  const [teamBusy, setTeamBusy] = useState(false);

  const [deleteTeamTarget, setDeleteTeamTarget] = useState<TeamItem | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [dRes, tRes, eRes] = await Promise.all([
        apiRequest<{ departments: DepartmentItem[] }>('/api/users/departments'),
        apiRequest<{ teams: TeamItem[] }>('/api/users/teams'),
        apiRequest<{ employees: EmployeeRow[] }>('/api/users/employees'),
      ]);
      setDepartments(dRes.departments || []);
      setTeams(tRes.teams || []);
      setEmployees(eRes.employees || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load teams.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const deptMap = useMemo(() => new Map(departments.map((d) => [d.id, d.name])), [departments]);

  const openCreateTeam = () => {
    setEditingTeam(null);
    setTeamName('');
    setTeamDesc('');
    setTeamDeptId('');
    setTeamLeadId('');
    setTeamMemberIds([]);
    setTeamOpen(true);
  };

  const openEditTeam = (team: TeamItem) => {
    setEditingTeam(team);
    setTeamName(team.name);
    setTeamDesc(team.description || '');
    setTeamDeptId(team.departmentId || '');
    setTeamLeadId(team.leadId || '');
    setTeamMemberIds(team.memberIds || []);
    setTeamOpen(true);
  };

  const openCreateDept = () => {
    setEditingDept(null);
    setDeptName('');
    setDeptDesc('');
    setDeptOpen(true);
  };

  const openEditDept = (dept: DepartmentItem) => {
    setEditingDept(dept);
    setDeptName(dept.name);
    setDeptDesc(dept.description || '');
    setDeptOpen(true);
  };

  const handleSaveDept = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeptBusy(true);
    try {
      const payload = { name: deptName.trim(), description: deptDesc.trim() };
      if (editingDept) {
        await apiRequest(`/api/users/departments/${editingDept.id}`, { method: 'PATCH', body: payload });
        pushToast({ kind: 'success', title: 'Department updated' });
      } else {
        await apiRequest('/api/users/departments', { method: 'POST', body: payload });
        pushToast({ kind: 'success', title: 'Department created' });
      }
      setDeptOpen(false);
      setEditingDept(null);
      setDeptName('');
      setDeptDesc('');
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Unable to save department', description: err instanceof Error ? err.message : undefined });
    } finally {
      setDeptBusy(false);
    }
  };

  const handleDeleteDept = async () => {
    if (!deleteDeptTarget) return;
    try {
      await apiRequest(`/api/users/departments/${deleteDeptTarget.id}`, { method: 'DELETE' });
      pushToast({ kind: 'info', title: 'Department removed' });
      setDeleteDeptTarget(null);
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Delete failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const handleSaveTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    setTeamBusy(true);
    try {
      const payload = {
        name: teamName.trim(),
        description: teamDesc.trim(),
        departmentId: teamDeptId || null,
        leadId: teamLeadId || null,
        memberIds: teamMemberIds,
      };
      if (editingTeam) {
        await apiRequest(`/api/users/teams/${editingTeam.id}`, { method: 'PATCH', body: payload });
        pushToast({ kind: 'success', title: 'Team updated' });
      } else {
        await apiRequest('/api/users/teams', { method: 'POST', body: payload });
        pushToast({ kind: 'success', title: 'Team created' });
      }
      setTeamOpen(false);
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Unable to save team', description: err instanceof Error ? err.message : undefined });
    } finally {
      setTeamBusy(false);
    }
  };

  const handleDeleteTeam = async () => {
    if (!deleteTeamTarget) return;
    try {
      await apiRequest(`/api/users/teams/${deleteTeamTarget.id}`, { method: 'DELETE' });
      pushToast({ kind: 'info', title: 'Team removed' });
      setDeleteTeamTarget(null);
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Delete failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-8">
      <PageHeader
        title="Teams & departments"
        description="Organize reporting lines and team scopes used across projects, directory filters, and manager workforce approvals."
        actions={
          can('teams.create') && (
            <>
              <button type="button" onClick={openCreateDept} className={secondaryBtnClass}>
                <Plus className="h-4 w-4" />
                New department
              </button>
              <BrandPrimaryButton type="button" onClick={openCreateTeam} className="inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-sm font-medium">
                <Users className="h-4 w-4" />
                New team
              </BrandPrimaryButton>
            </>
          )
        }
      />

      {error && <ErrorState message={error} onRetry={() => void load()} />}

      <section>
        <h2 className="mb-3 font-display text-base font-semibold text-slate-900 dark:text-ivory">Departments ({departments.length})</h2>
        {loading ? (
          <SkeletonRows count={3} />
        ) : departments.length === 0 ? (
          <EmptyState title="No departments yet" description="Create departments to group teams and track headcount in Analytics." />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {departments.map((d) => {
              const memberCount = employees.filter((e) => e.departmentId === d.id).length;
              const teamCount = teams.filter((t) => t.departmentId === d.id).length;
              return (
                <div key={d.id} className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800/80 dark:bg-panel">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-display text-sm font-semibold text-slate-900 dark:text-ivory">{d.name}</p>
                    {can('teams.manage') && (
                      <div className="flex items-center gap-0.5">
                        <button type="button" onClick={() => openEditDept(d)} aria-label={`Edit ${d.name}`} className={ghostBtnClass}>
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button type="button" onClick={() => setDeleteDeptTarget(d)} aria-label={`Delete ${d.name}`} className={ghostBtnClass}>
                          <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                        </button>
                      </div>
                    )}
                  </div>
                  {d.description && <p className="mt-1 text-xs text-slate-600 dark:text-muted">{d.description}</p>}
                  <p className="mt-3 font-mono text-xs tabular-nums text-slate-500 dark:text-muted">
                    {memberCount} {memberCount === 1 ? 'member' : 'members'} · {teamCount} {teamCount === 1 ? 'team' : 'teams'}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-3 font-display text-base font-semibold text-slate-900 dark:text-ivory">Teams ({teams.length})</h2>
        {loading ? (
          <SkeletonRows count={4} />
        ) : teams.length === 0 ? (
          <EmptyState title="No teams created" description="Create operational teams to scope project collaboration and manager leave reviews." />
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {teams.map((t) => {
              const lead = t.leadId ? empMap.get(t.leadId) : undefined;
              const members = (t.memberIds || []).map((id) => empMap.get(id)).filter((x): x is EmployeeRow => Boolean(x));
              return (
                <div key={t.id} className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-display text-base font-semibold text-slate-900 dark:text-ivory">{t.name}</p>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-muted">
                          {t.departmentId ? deptMap.get(t.departmentId) || 'Department' : 'Cross-functional'}
                          {lead ? ` · Lead: ${lead.name}` : ''}
                        </p>
                      </div>
                      {can('teams.manage') && (
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => openEditTeam(t)} aria-label={`Edit ${t.name}`} className={ghostBtnClass}>
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button type="button" onClick={() => setDeleteTeamTarget(t)} aria-label={`Delete ${t.name}`} className={ghostBtnClass}>
                            <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                          </button>
                        </div>
                      )}
                    </div>
                    {t.description && <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-muted">{t.description}</p>}
                  </div>
                  <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800/80">
                    {members.length === 0 ? (
                      <p className="text-xs text-slate-500">No members assigned yet.</p>
                    ) : (
                      <div className="flex flex-wrap items-center gap-3">
                        {members.slice(0, 6).map((m) => (
                          <div key={m.id} className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-muted">
                            <Avatar name={m.name} src={m.avatarUrl} size="xs" />
                            <span>{m.name.split(' ')[0]}</span>
                          </div>
                        ))}
                        {members.length > 6 && <span className="font-mono text-xs text-muted">+{members.length - 6} more</span>}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <Modal open={deptOpen} onClose={() => setDeptOpen(false)} title={editingDept ? `Edit ${editingDept.name}` : 'Create department'}>
        <form onSubmit={(e) => void handleSaveDept(e)} className="space-y-4">
          <Field label="Department name" htmlFor="dept-name">
            <input id="dept-name" type="text" required value={deptName} onChange={(e) => setDeptName(e.target.value)} className={inputClass} placeholder="Engineering" />
          </Field>
          <Field label="Description" htmlFor="dept-desc">
            <textarea id="dept-desc" rows={3} value={deptDesc} onChange={(e) => setDeptDesc(e.target.value)} className={inputClass} />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setDeptOpen(false)} className={secondaryBtnClass}>Cancel</button>
            <BrandPrimaryButton type="submit" disabled={deptBusy} className="rounded-md px-4 py-2 text-sm font-medium">
              {deptBusy ? 'Saving…' : editingDept ? 'Save changes' : 'Create department'}
            </BrandPrimaryButton>
          </div>
        </form>
      </Modal>

      <Modal open={teamOpen} onClose={() => setTeamOpen(false)} title={editingTeam ? `Edit ${editingTeam.name}` : 'Create team'}>
        <form onSubmit={(e) => void handleSaveTeam(e)} className="space-y-4">
          <Field label="Team name" htmlFor="team-name">
            <input id="team-name" type="text" required value={teamName} onChange={(e) => setTeamName(e.target.value)} className={inputClass} placeholder="Core Platform" />
          </Field>
          <Field label="Description" htmlFor="team-desc">
            <textarea id="team-desc" rows={2} value={teamDesc} onChange={(e) => setTeamDesc(e.target.value)} className={inputClass} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Department" htmlFor="team-dept">
              <select id="team-dept" value={teamDeptId} onChange={(e) => setTeamDeptId(e.target.value)} className={selectClass}>
                <option value="">None</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Team lead" htmlFor="team-lead">
              <select id="team-lead" value={teamLeadId} onChange={(e) => setTeamLeadId(e.target.value)} className={selectClass}>
                <option value="">None</option>
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>{e.name}</option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Members">
            <div className="grid max-h-44 grid-cols-1 gap-1.5 overflow-y-auto rounded-md border border-slate-200 p-2.5 text-xs sm:grid-cols-2 dark:border-slate-800">
              {employees.map((e) => (
                <label key={e.id} className="flex items-center gap-2 text-slate-700 dark:text-muted">
                  <input
                    type="checkbox"
                    checked={teamMemberIds.includes(e.id)}
                    onChange={() =>
                      setTeamMemberIds((prev) => (prev.includes(e.id) ? prev.filter((x) => x !== e.id) : [...prev, e.id]))
                    }
                  />
                  <span className="truncate">{e.name}</span>
                </label>
              ))}
            </div>
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setTeamOpen(false)} className={secondaryBtnClass}>Cancel</button>
            <BrandPrimaryButton type="submit" disabled={teamBusy} className="rounded-md px-4 py-2 text-sm font-medium">
              {teamBusy ? 'Saving…' : editingTeam ? 'Save changes' : 'Create team'}
            </BrandPrimaryButton>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteDeptTarget)}
        title={`Delete department “${deleteDeptTarget?.name || ''}”?`}
        description="Members and teams remain in the workspace and will simply have no department assigned."
        confirmLabel="Delete department"
        danger
        onConfirm={() => void handleDeleteDept()}
        onCancel={() => setDeleteDeptTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTeamTarget)}
        title={`Delete team “${deleteTeamTarget?.name || ''}”?`}
        description="Members stay in the workspace directory and are simply unassigned from this team."
        confirmLabel="Delete team"
        danger
        onConfirm={() => void handleDeleteTeam()}
        onCancel={() => setDeleteTeamTarget(null)}
      />
    </div>
  );
};
