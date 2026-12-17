import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronLeft, ChevronRight, Download, Edit3, Eye, Paperclip, Plus, Search, Trash2, Upload } from 'lucide-react';
import {
  cn,
  ConfirmDialog,
  dangerBtnClass,
  EmptyState,
  Field,
  formatBytes,
  formatShortDate,
  inputClass,
  Modal,
  PageHeader,
  PaginationBar,
  secondaryBtnClass,
  selectClass,
  SkeletonRows,
} from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest, downloadAuthenticatedFile } from '../services/api.ts';
import { BrandPrimaryButton } from '../themes/BrandTheme.tsx';

export const CalendarPage: React.FC = () => {
  const [events, setEvents] = useState<{ id: string; kind: string; title: string; date: string; meta: string; link: string }[]>([]);
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<{ events: typeof events }>('/api/calendar')
      .then((r) => setEvents(r.events || []))
      .finally(() => setLoading(false));
  }, []);

  const year = month.getFullYear();
  const m = month.getMonth();
  const firstDay = new Date(year, m, 1).getDay();
  const daysInMonth = new Date(year, m + 1, 0).getDate();
  const cells = Array.from({ length: firstDay + daysInMonth }, (_, idx) => (idx < firstDay ? null : idx - firstDay + 1));

  const eventsOnDay = (day: number) => {
    const key = `${year}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return events.filter((ev) => ev.date && new Date(ev.date).toISOString().slice(0, 10) === key);
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader
        title="Calendar"
        description="Task deadlines, milestones, and authorized leave or WFH schedules."
        actions={
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setMonth(new Date(year, m - 1, 1))} className={secondaryBtnClass}><ChevronLeft className="h-4 w-4" /></button>
            <span className="min-w-[140px] text-center font-display text-sm font-semibold">
              {month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
            </span>
            <button type="button" onClick={() => setMonth(new Date(year, m + 1, 1))} className={secondaryBtnClass}><ChevronRight className="h-4 w-4" /></button>
          </div>
        }
      />

      {loading ? (
        <SkeletonRows />
      ) : (
        <div className="grid grid-cols-7 overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
            <div key={d} className="border-b border-r border-slate-200 px-3 py-2 text-xs font-medium text-slate-500 last:border-r-0 dark:border-slate-800">
              {d}
            </div>
          ))}
          {cells.map((day, i) => (
            <div key={i} className="min-h-[104px] border-b border-r border-slate-200 p-2 last:border-r-0 dark:border-slate-800/80">
              {day && (
                <>
                  <p className="font-mono text-xs tabular-nums text-slate-500">{day}</p>
                  <div className="mt-1 space-y-1">
                    {eventsOnDay(day).slice(0, 3).map((ev) => (
                      <Link
                        key={ev.id}
                        to={ev.link}
                        className={cn(
                          'block truncate rounded px-1.5 py-0.5 text-[11px] font-medium hover:underline',
                          ev.kind === 'milestone'
                            ? 'text-bronze dark:text-champagne'
                            : ev.kind === 'leave'
                              ? 'text-amber-600 dark:text-amber-300'
                              : ev.kind === 'wfh'
                                ? 'text-emerald-600 dark:text-emerald-300'
                                : 'text-slate-700 dark:text-ivory'
                        )}
                      >
                        {ev.title}
                      </Link>
                    ))}
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const FilesPage: React.FC = () => {
  const { user, can, role } = useAuth();
  const { pushToast } = useToast();
  const PAGE_SIZE = 25;
  const [files, setFiles] = useState<{ id: string; originalName: string; mimeType: string; size: number; scopeType: string; uploadedBy: string; uploadedByName: string; createdAt: string }[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [scope, setScope] = useState('all');
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<{ url: string; name: string; mimeType: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<(typeof files)[number] | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q.trim()), 200);
    return () => window.clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (debouncedQ) params.set('q', debouncedQ);
      if (scope !== 'all') params.set('scope', scope);
      const res = await apiRequest<{ files: typeof files; total?: number }>(`/api/files?${params.toString()}`);
      const list = res.files || [];
      setFiles(list);
      setTotal(typeof res.total === 'number' ? res.total : list.length);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Could not load files', description: err instanceof Error ? err.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [page, debouncedQ, scope, pushToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('scopeType', 'workspace');
    try {
      await apiRequest('/api/files/upload', { method: 'POST', body: fd });
      pushToast({ kind: 'success', title: `Uploaded ${file.name}` });
      setPage(1);
      void load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Upload failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const openPreview = async (f: (typeof files)[number]) => {
    try {
      const res = await apiRequest<Response>(`/api/files/${f.id}/download?preview=true`, { rawResponse: true });
      const blob = await res.blob();
      setPreview({ url: URL.createObjectURL(blob), name: f.originalName, mimeType: f.mimeType });
    } catch (err) {
      pushToast({ kind: 'error', title: 'Preview unavailable', description: err instanceof Error ? err.message : undefined });
    }
  };

  const confirmRemove = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await apiRequest(`/api/files/${deleteTarget.id}`, { method: 'DELETE' });
      pushToast({ kind: 'info', title: `Deleted ${deleteTarget.originalName}` });
      setDeleteTarget(null);
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Delete failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Shared files"
        description="Stored in private Supabase Storage buckets scoped by workspace prefix. Every preview and download uses short-lived signed URLs validated by RLS."
        actions={
          can('files.upload') && (
            <label className={cn(secondaryBtnClass, 'cursor-pointer')}>
              <Upload className="h-4 w-4" /> {uploading ? 'Uploading…' : 'Upload file'}
              <input type="file" disabled={uploading} onChange={(e) => void handleUpload(e)} className="hidden" />
            </label>
          )
        }
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-12">
        <div className="relative sm:col-span-8">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
          <input
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Search files by name…"
            className={cn(inputClass, 'pl-9')}
          />
        </div>
        <div className="sm:col-span-4">
          <select
            aria-label="Filter by scope"
            value={scope}
            onChange={(e) => {
              setScope(e.target.value);
              setPage(1);
            }}
            className={selectClass}
          >
            <option value="all">All scopes</option>
            <option value="workspace">Workspace</option>
            <option value="project">Project</option>
            <option value="task">Task</option>
            <option value="channel">Channel</option>
            <option value="conversation">Direct message</option>
            <option value="announcement">Announcement</option>
            <option value="leave">Leave</option>
            <option value="wfh">WFH</option>
            <option value="employee">Employee</option>
          </select>
        </div>
      </div>

      {loading ? (
        <SkeletonRows />
      ) : files.length === 0 ? (
        <EmptyState title="No shared files found" description="Upload images, PDFs, Word/Excel documents, CSV, or plain text (up to 15 MB), or adjust your filters." />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3 font-medium">File</th>
                <th className="px-4 py-3 font-medium">Scope</th>
                <th className="px-4 py-3 font-medium">Size</th>
                <th className="px-4 py-3 font-medium">Uploaded by</th>
                <th className="px-4 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800/80">
              {files.map((f) => (
                <tr key={f.id}>
                  <td className="px-4 py-3 font-medium">{f.originalName}</td>
                  <td className="px-4 py-3 text-xs capitalize text-slate-500">{f.scopeType}</td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500">{formatBytes(f.size)}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">{f.uploadedByName} · {formatShortDate(f.createdAt)}</td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {(f.mimeType.startsWith('image/') || f.mimeType === 'application/pdf') && (
                        <button type="button" onClick={() => void openPreview(f)} className={cn(secondaryBtnClass, 'px-2 py-1')} title="Preview">
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button type="button" onClick={() => void downloadAuthenticatedFile(`/api/files/${f.id}/download`, f.originalName)} className={cn(secondaryBtnClass, 'px-2 py-1')} title="Download">
                        <Download className="h-3.5 w-3.5" />
                      </button>
                      {(f.uploadedBy === user?.id || role?.isProtectedAdmin) && (
                        <button type="button" onClick={() => setDeleteTarget(f)} className={cn(dangerBtnClass, 'px-2 py-1')} title="Delete">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <PaginationBar page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />

      <Modal
        open={Boolean(preview)}
        title={preview?.name || 'Preview'}
        maxWidth="max-w-3xl"
        onClose={() => {
          if (preview) URL.revokeObjectURL(preview.url);
          setPreview(null);
        }}
      >
        {preview?.mimeType.startsWith('image/') && (
          <img src={preview.url} alt={preview.name} className="max-h-[70vh] w-full rounded object-contain" />
        )}
        {preview?.mimeType === 'application/pdf' && (
          <iframe src={preview.url} title={preview.name} className="h-[70vh] w-full rounded border border-slate-200 dark:border-slate-800" />
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete “${deleteTarget?.originalName || ''}”?`}
        description="This permanently removes the file from private workspace storage."
        confirmLabel="Delete file"
        danger
        busy={deleteBusy}
        onConfirm={() => void confirmRemove()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
};

interface AnnouncementItem {
  id: string;
  title: string;
  content: string;
  priority: string;
  isPinned: boolean;
  audience?: string;
  targetTeamId?: string | null;
  targetTeamName?: string;
  targetDepartmentId?: string | null;
  targetDepartmentName?: string;
  publishedAt?: string;
  isScheduled?: boolean;
  attachmentId?: string | null;
  attachmentName?: string;
  authorName: string;
  acknowledgedBy: string[];
  createdAt: string;
}

const EMPTY_ANN_FORM = {
  title: '',
  content: '',
  priority: 'normal',
  isPinned: false,
  audience: 'all',
  targetTeamId: '',
  targetDepartmentId: '',
  publishedAt: '',
};

function toLocalDateTimeInput(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const AnnouncementsPage: React.FC = () => {
  const { user, can } = useAuth();
  const { pushToast } = useToast();
  const [items, setItems] = useState<AnnouncementItem[]>([]);
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);
  const [open, setOpen] = useState(false);
  const [editingAnn, setEditingAnn] = useState<AnnouncementItem | null>(null);
  const [form, setForm] = useState(EMPTY_ANN_FORM);
  const [attFile, setAttFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AnnouncementItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ announcements: AnnouncementItem[] }>('/api/announcements');
      setItems(res.announcements || []);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Could not load announcements', description: err instanceof Error ? err.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void load();
    if (can('announcements.publish')) {
      apiRequest<{ teams: { id: string; name: string }[] }>('/api/users/teams')
        .then((r) => setTeams(r.teams || []))
        .catch(() => {});
      apiRequest<{ departments: { id: string; name: string }[] }>('/api/users/departments')
        .then((r) => setDepartments(r.departments || []))
        .catch(() => {});
    }
  }, [load, can]);

  const openCreate = () => {
    setEditingAnn(null);
    setForm(EMPTY_ANN_FORM);
    setAttFile(null);
    setOpen(true);
  };

  const openEdit = (a: AnnouncementItem) => {
    setEditingAnn(a);
    setForm({
      title: a.title,
      content: a.content,
      priority: a.priority || 'normal',
      isPinned: Boolean(a.isPinned),
      audience: a.audience || 'all',
      targetTeamId: a.targetTeamId || '',
      targetDepartmentId: a.targetDepartmentId || '',
      publishedAt: a.isScheduled ? toLocalDateTimeInput(a.publishedAt) : '',
    });
    setAttFile(null);
    setOpen(true);
  };

  const publish = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      let attachmentId: string | null = null;
      if (!editingAnn && attFile && can('files.upload')) {
        const fd = new FormData();
        fd.append('file', attFile);
        fd.append('scopeType', 'announcement');
        const up = await apiRequest<{ file: { id: string } }>('/api/files/upload', { method: 'POST', body: fd });
        attachmentId = up.file.id;
      }
      const payload = {
        ...form,
        targetTeamId: form.audience === 'team' ? form.targetTeamId || null : null,
        targetDepartmentId: form.audience === 'department' ? form.targetDepartmentId || null : null,
        publishedAt: form.publishedAt ? new Date(form.publishedAt).toISOString() : undefined,
        ...(attachmentId ? { attachmentId } : {}),
      };
      if (editingAnn) {
        await apiRequest(`/api/announcements/${editingAnn.id}`, { method: 'PATCH', body: payload });
        pushToast({ kind: 'success', title: 'Announcement updated' });
      } else {
        await apiRequest('/api/announcements', { method: 'POST', body: payload });
        pushToast({ kind: 'success', title: form.publishedAt ? 'Announcement scheduled' : 'Announcement published' });
      }
      setOpen(false);
      setEditingAnn(null);
      setForm(EMPTY_ANN_FORM);
      setAttFile(null);
      void load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Save failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await apiRequest(`/api/announcements/${deleteTarget.id}`, { method: 'DELETE' });
      pushToast({ kind: 'info', title: 'Announcement deleted' });
      setDeleteTarget(null);
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Delete failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setDeleteBusy(false);
    }
  };

  const ack = async (id: string) => {
    const uid = user?.id || '';
    try {
      await apiRequest(`/api/announcements/${id}/acknowledge`, { method: 'POST' });
      setItems((prev) =>
        prev.map((a) =>
          a.id === id && uid && !a.acknowledgedBy.includes(uid)
            ? { ...a, acknowledgedBy: [...a.acknowledgedBy, uid] }
            : a
        )
      );
    } catch (err) {
      pushToast({ kind: 'error', title: 'Acknowledgement failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title="Announcements"
        description="Official workspace-wide, department, and team updates with scheduling and acknowledgement tracking."
        actions={
          can('announcements.publish') && (
            <BrandPrimaryButton type="button" onClick={openCreate} className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-sm font-medium">
              <Plus className="h-4 w-4" /> Publish announcement
            </BrandPrimaryButton>
          )
        }
      />

      {loading ? (
        <SkeletonRows />
      ) : items.length === 0 ? (
        <EmptyState title="No announcements yet" description="Company-wide and targeted notices published by admins or managers appear here." />
      ) : (
        <div className="space-y-4">
          {items.map((a) => {
            const acked = a.acknowledgedBy.includes(user?.id || '');
            const audienceLabel =
              a.audience === 'team'
                ? `Team: ${a.targetTeamName || 'Selected team'}`
                : a.audience === 'department'
                  ? `Department: ${a.targetDepartmentName || 'Selected department'}`
                  : 'Everyone';
            return (
              <article key={a.id} className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800/80 dark:bg-panel">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <span>
                    {a.authorName} · {formatShortDate(a.publishedAt || a.createdAt)} · {audienceLabel}
                  </span>
                  <div className="flex items-center gap-2">
                    {a.isScheduled && (
                      <span className="rounded bg-champagne/15 px-1.5 py-0.5 text-[11px] font-medium text-bronze dark:text-champagne">
                        Scheduled
                      </span>
                    )}
                    {a.isPinned && <span className="font-medium text-slate-600 dark:text-muted">Pinned ·</span>}
                    <span
                      className={cn(
                        'capitalize',
                        a.priority === 'urgent' ? 'font-medium text-rose-500' : a.priority === 'important' ? 'font-medium text-amber-500' : ''
                      )}
                    >
                      {a.priority}
                    </span>
                    {can('announcements.publish') && (
                      <div className="ml-1 inline-flex items-center gap-1">
                        <button type="button" onClick={() => openEdit(a)} title="Edit" aria-label={`Edit ${a.title}`} className="rounded p-1 text-muted hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800">
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button type="button" onClick={() => setDeleteTarget(a)} title="Delete" aria-label={`Delete ${a.title}`} className="rounded p-1 text-muted hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
                <h2 className="mt-2 font-display text-lg font-semibold text-slate-900 dark:text-ivory">{a.title}</h2>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-600 dark:text-muted">{a.content}</p>
                {a.attachmentId && (
                  <div className="mt-3">
                    <button
                      type="button"
                      onClick={() => void downloadAuthenticatedFile(`/api/files/${a.attachmentId}/download`, a.attachmentName || 'attachment')}
                      className={cn(secondaryBtnClass, 'text-xs')}
                    >
                      <Paperclip className="h-3.5 w-3.5" /> {a.attachmentName || 'Download attachment'}
                    </button>
                  </div>
                )}
                <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-3 text-xs dark:border-slate-800">
                  <span className="text-slate-500">{a.acknowledgedBy.length} acknowledged</span>
                  {acked ? (
                    <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                      <Check className="h-3.5 w-3.5" /> Acknowledged
                    </span>
                  ) : (
                    <button type="button" onClick={() => void ack(a.id)} className={secondaryBtnClass}>Acknowledge</button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Modal open={open} title={editingAnn ? 'Edit announcement' : 'Publish announcement'} onClose={() => setOpen(false)}>
        <form onSubmit={(e) => void publish(e)} className="space-y-4">
          <Field label="Title"><input required value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} className={inputClass} /></Field>
          <Field label="Message"><textarea required rows={4} value={form.content} onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))} className={inputClass} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Priority">
              <select value={form.priority} onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value }))} className={selectClass}>
                <option value="normal">Normal</option>
                <option value="important">Important</option>
                <option value="urgent">Urgent</option>
              </select>
            </Field>
            <Field label="Audience">
              <select value={form.audience} onChange={(e) => setForm((f) => ({ ...f, audience: e.target.value }))} className={selectClass}>
                <option value="all">Everyone</option>
                <option value="department">Specific department</option>
                <option value="team">Specific team</option>
              </select>
            </Field>
          </div>
          {form.audience === 'department' && (
            <Field label="Target department">
              <select required value={form.targetDepartmentId} onChange={(e) => setForm((f) => ({ ...f, targetDepartmentId: e.target.value }))} className={selectClass}>
                <option value="">Select department…</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </Field>
          )}
          {form.audience === 'team' && (
            <Field label="Target team">
              <select required value={form.targetTeamId} onChange={(e) => setForm((f) => ({ ...f, targetTeamId: e.target.value }))} className={selectClass}>
                <option value="">Select team…</option>
                {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Schedule publish (optional)" hint="Leave blank to publish immediately.">
              <input type="datetime-local" value={form.publishedAt} onChange={(e) => setForm((f) => ({ ...f, publishedAt: e.target.value }))} className={inputClass} />
            </Field>
            <Field label="Pin to top">
              <label className="mt-2 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={form.isPinned} onChange={(e) => setForm((f) => ({ ...f, isPinned: e.target.checked }))} />
                Pinned
              </label>
            </Field>
          </div>
          {!editingAnn && can('files.upload') && (
            <Field label="Attachment (optional)">
              <input type="file" onChange={(e) => setAttFile(e.target.files?.[0] || null)} className="block w-full text-xs text-slate-600 dark:text-muted" />
            </Field>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className={secondaryBtnClass}>Cancel</button>
            <BrandPrimaryButton type="submit" disabled={saving} className="rounded-md px-4 py-2 text-sm font-medium">
              {saving ? 'Saving…' : editingAnn ? 'Save changes' : form.publishedAt ? 'Schedule' : 'Publish'}
            </BrandPrimaryButton>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete “${deleteTarget?.title || ''}”?`}
        description="This permanently removes the announcement and its acknowledgement count."
        confirmLabel="Delete announcement"
        danger
        busy={deleteBusy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
};
