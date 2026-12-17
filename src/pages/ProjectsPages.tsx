import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import {
  EmptyState,
  ErrorState,
  Field,
  formatShortDate,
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
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest } from '../services/api.ts';
import { BrandPrimaryButton, BrandProgressFill } from '../themes/BrandTheme.tsx';

interface ProjectItem {
  id: string;
  name: string;
  key: string;
  description: string;
  status: string;
  visibility: string;
  deadline?: string;
  color: string;
  taskCount: number;
  completedCount: number;
  overdueCount: number;
  progress: number;
}

export const ProjectsPage: React.FC = () => {
  const { workspace, can } = useAuth();
  const { pushToast } = useToast();
  const base = `/t/${workspace?.slug || ''}`;

  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [employees, setEmployees] = useState<{ id: string; name: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'archived'>('active');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', key: '', description: '', visibility: 'private', startDate: '', deadline: '', leadId: '', memberIds: [] as string[], color: '#6366F1' });

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const archivedParam = filter === 'all' ? 'all' : filter === 'archived' ? 'true' : 'false';
      const res = await apiRequest<{ projects: ProjectItem[] }>(`/api/projects?archived=${archivedParam}`);
      setProjects(res.projects || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load projects.');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
    if (can('users.view')) {
      apiRequest<{ employees: { id: string; name: string }[] }>('/api/users/employees')
        .then((r) => setEmployees(r.employees || []))
        .catch(() => {});
    }
  }, [load, can]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/projects', { method: 'POST', body: form });
      const createdName = form.name;
      setOpen(false);
      setForm({ name: '', key: '', description: '', visibility: 'private', startDate: '', deadline: '', leadId: '', memberIds: [], color: '#6366F1' });
      pushToast({ kind: 'success', title: `Project ${createdName} created` });
      void load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Could not create project', description: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Projects"
        description="Progress is calculated automatically from real task records inside each project."
        actions={
          <>
            <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 dark:bg-slate-800/80">
              {(['all', 'active', 'archived'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilter(tab)}
                  className={`rounded-md px-3 py-1 text-xs font-medium capitalize ${
                    filter === tab ? 'bg-white text-slate-900 dark:bg-panel dark:text-ivory' : 'text-slate-600 dark:text-muted'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
            {can('projects.create') && (
              <BrandPrimaryButton type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-sm font-medium">
                <Plus className="h-4 w-4" /> New project
              </BrandPrimaryButton>
            )}
          </>
        }
      />

      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {loading ? (
        <SkeletonRows count={5} />
      ) : projects.length === 0 ? (
        <EmptyState title="No projects visible" description="Create a project or ask a manager to add you to an existing team project." />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {projects.map((p) => (
            <Link
              key={p.id}
              to={`${base}/projects/${p.id}`}
              className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-5 transition-colors hover:border-slate-300 dark:border-slate-800/80 dark:bg-panel dark:hover:border-slate-700"
            >
              <div>
                <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                  <span className="font-mono">{p.key} · {p.visibility}</span>
                  <StatusText status={p.status} />
                </div>
                <h2 className="mt-2 font-display text-base font-semibold text-slate-900 dark:text-ivory">{p.name}</h2>
                {p.description && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-slate-600 dark:text-muted">{p.description}</p>}
              </div>

              <div className="mt-5">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>{p.completedCount}/{p.taskCount} tasks</span>
                  <span className="font-mono tabular-nums text-slate-700 dark:text-ivory">{p.progress}%</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <BrandProgressFill $percent={p.progress} $color={p.color} className="h-full" />
                </div>
                <p className="mt-2.5 text-[11px] text-slate-500">
                  Deadline {formatShortDate(p.deadline)}
                  {p.overdueCount > 0 && <span className="text-rose-500"> · {p.overdueCount} overdue</span>}
                </p>
              </div>
            </Link>
          ))}
        </div>
      )}

      <Modal open={open} title="Create project" onClose={() => setOpen(false)}>
        <form onSubmit={(e) => void create(e)} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <Field label="Project name">
                <input
                  required
                  value={form.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    setForm((f) => ({ ...f, name, key: f.key || name.replace(/[^a-zA-Z]/g, '').slice(0, 4).toUpperCase() }));
                  }}
                  className={inputClass}
                />
              </Field>
            </div>
            <Field label="Key">
              <input required maxLength={10} value={form.key} onChange={(e) => setForm((f) => ({ ...f, key: e.target.value.toUpperCase() }))} className={inputClass} />
            </Field>
          </div>
          <Field label="Description">
            <textarea rows={3} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} className={inputClass} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Start date">
              <input type="date" value={form.startDate} onChange={(e) => setForm((f) => ({ ...f, startDate: e.target.value }))} className={inputClass} />
            </Field>
            <Field label="Deadline">
              <input type="date" value={form.deadline} onChange={(e) => setForm((f) => ({ ...f, deadline: e.target.value }))} className={inputClass} />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Visibility">
              <select value={form.visibility} onChange={(e) => setForm((f) => ({ ...f, visibility: e.target.value }))} className={selectClass}>
                <option value="private">Private (members only)</option>
                <option value="workspace">Workspace-wide</option>
              </select>
            </Field>
            <Field label="Project lead">
              <select value={form.leadId} onChange={(e) => setForm((f) => ({ ...f, leadId: e.target.value }))} className={selectClass}>
                <option value="">Creator (default)</option>
                {employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>{emp.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Accent color">
              <input type="color" value={form.color} onChange={(e) => setForm((f) => ({ ...f, color: e.target.value }))} className="h-9 w-full rounded border border-slate-300 dark:border-slate-700" />
            </Field>
          </div>
          {employees.length > 0 && (
            <Field label="Initial members">
              <div className="max-h-36 space-y-1 overflow-y-auto rounded border border-slate-200 p-2 dark:border-slate-700">
                {employees.map((emp) => (
                  <label key={emp.id} className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={form.memberIds.includes(emp.id)}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          memberIds: e.target.checked ? [...f.memberIds, emp.id] : f.memberIds.filter((id) => id !== emp.id),
                        }))
                      }
                    />
                    {emp.name}
                  </label>
                ))}
              </div>
            </Field>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className={secondaryBtnClass}>Cancel</button>
            <BrandPrimaryButton type="submit" className="rounded-md px-4 py-2 text-sm font-medium">Create project</BrandPrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
};

interface TaskRow {
  id: string;
  key: string;
  title: string;
  status: string;
  priority: string;
  projectId: string;
  projectName?: string;
  assigneeName?: string;
  dueDate?: string;
  approvalStatus?: string;
}

export const MyTasksPage: React.FC = () => {
  const { workspace, can } = useAuth();
  const { pushToast } = useToast();
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ tasks: TaskRow[] }>('/api/projects/tasks/my');
      setTasks(res.tasks || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateStatus = async (task: TaskRow, nextStatus: string) => {
    try {
      await apiRequest(`/api/projects/${task.projectId}/tasks/${task.id}`, { method: 'PATCH', body: { status: nextStatus } });
      setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, status: nextStatus } : t)));
      pushToast({ kind: 'success', title: `${task.key} moved to ${nextStatus}` });
    } catch (err) {
      pushToast({ kind: 'error', title: 'Status change rejected', description: err instanceof Error ? err.message : undefined });
    }
  };

  const filtered = statusFilter === 'all' ? tasks : tasks.filter((t) => t.status === statusFilter);

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="My tasks"
        description="Tasks assigned directly to you across accessible projects."
        actions={
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={selectClass}>
            <option value="all">All statuses</option>
            {['Backlog', 'To Do', 'In Progress', 'In Review', 'Completed', 'Blocked'].map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        }
      />
      {loading ? (
        <SkeletonRows />
      ) : filtered.length === 0 ? (
        <EmptyState title="No matching tasks" description="Tasks assigned to you will show up here." />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3 font-medium">Task</th>
                <th className="px-4 py-3 font-medium">Project</th>
                <th className="px-4 py-3 font-medium">Priority</th>
                <th className="px-4 py-3 font-medium">Due date</th>
                <th className="px-4 py-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800/80">
              {filtered.map((t) => (
                <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/30">
                  <td className="px-4 py-3">
                    <Link to={`/t/${workspace?.slug}/projects/${t.projectId}`} className="font-medium hover:underline">
                      <span className="mr-2 font-mono text-xs text-slate-500">{t.key}</span>
                      {t.title}
                    </Link>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500">{t.projectName}</td>
                  <td className="px-4 py-3"><StatusText status={t.priority} /></td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500">{formatShortDate(t.dueDate)}</td>
                  <td className="px-4 py-3">
                    {can('tasks.update.own') ? (
                      <select
                        value={t.status}
                        onChange={(e) => void updateStatus(t, e.target.value)}
                        className="rounded border border-slate-300 bg-transparent px-2 py-1 text-xs dark:border-slate-700"
                      >
                        {['Backlog', 'To Do', 'In Progress', 'In Review', 'Completed', 'Blocked'].map((s) => (
                          <option key={s} value={s} className="dark:bg-panel">{s}</option>
                        ))}
                      </select>
                    ) : (
                      <StatusText status={t.status} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export const TeamTasksPage: React.FC = () => {
  const { workspace, can } = useAuth();
  const { pushToast } = useToast();
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const pageSize = 25;
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (query.trim()) qs.set('q', query.trim());
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (priorityFilter !== 'all') qs.set('priority', priorityFilter);
      const res = await apiRequest<{ tasks: TaskRow[]; total?: number }>(`/api/projects/tasks/team?${qs.toString()}`);
      setTasks(res.tasks || []);
      setTotal(res.total ?? (res.tasks || []).length);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Unable to load team tasks', description: err instanceof Error ? err.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [page, query, statusFilter, priorityFilter, pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const approve = async (t: TaskRow, decision: 'approved' | 'changes_requested') => {
    try {
      await apiRequest(`/api/projects/${t.projectId}/tasks/${t.id}/approve`, { method: 'POST', body: { decision } });
      pushToast({ kind: 'success', title: `${t.key} ${decision === 'approved' ? 'approved' : 'returned for changes'}` });
      void load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Action failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="Team tasks"
        description="Monitor workload, deadlines, and pending work approvals across managed projects."
        actions={
          <>
            <input
              type="search"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setPage(1); }}
              placeholder="Search key or title"
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-ink"
            />
            <select
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-ink"
            >
              <option value="all">All statuses</option>
              {['Backlog', 'To Do', 'In Progress', 'In Review', 'Completed', 'Blocked'].map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <select
              value={priorityFilter}
              onChange={(e) => { setPriorityFilter(e.target.value); setPage(1); }}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-ink"
            >
              <option value="all">All priorities</option>
              {['low', 'medium', 'high', 'urgent'].map((p) => (
                <option key={p} value={p} className="capitalize">{p}</option>
              ))}
            </select>
          </>
        }
      />
      {loading ? (
        <SkeletonRows />
      ) : tasks.length === 0 ? (
        <EmptyState title="No team tasks match" description="Adjust your search filter or create a task inside a project." />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3 font-medium">Task</th>
                <th className="px-4 py-3 font-medium">Assignee</th>
                <th className="px-4 py-3 font-medium">Project</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Due</th>
                <th className="px-4 py-3 text-right font-medium">Review</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800/80">
              {tasks.map((t) => {
                const overdue = t.dueDate && t.status !== 'Completed' && new Date(t.dueDate) < new Date();
                return (
                  <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/30">
                    <td className="px-4 py-3">
                      <Link to={`/t/${workspace?.slug}/projects/${t.projectId}`} className="font-medium hover:underline">
                        <span className="mr-2 font-mono text-xs text-slate-500">{t.key}</span>
                        {t.title}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-muted">{t.assigneeName || 'Unassigned'}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">{t.projectName}</td>
                    <td className="px-4 py-3"><StatusText status={t.status} /></td>
                    <td className={`px-4 py-3 font-mono text-xs tabular-nums ${overdue ? 'text-rose-500' : 'text-slate-500'}`}>
                      {formatShortDate(t.dueDate)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {can('tasks.approve') && t.status === 'In Review' ? (
                        <div className="inline-flex gap-1.5">
                          <button type="button" onClick={() => void approve(t, 'approved')} className="rounded border border-emerald-500/40 px-2 py-1 text-xs text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400">
                            Approve
                          </button>
                          <button type="button" onClick={() => void approve(t, 'changes_requested')} className="rounded border border-amber-500/40 px-2 py-1 text-xs text-amber-600 hover:bg-amber-500/10 dark:text-amber-400">
                            Return
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs text-muted">{t.approvalStatus || '—'}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="px-4 pb-3">
            <PaginationBar page={page} pageSize={pageSize} total={total} onPageChange={setPage} />
          </div>
        </div>
      )}
    </div>
  );
};
