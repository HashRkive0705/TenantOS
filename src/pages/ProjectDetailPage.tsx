import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { DndContext, PointerSensor, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core';
import type { DragEndEvent } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import { AlertTriangle, Archive, ArrowLeft, CheckCircle2, Download, Edit3, Link2, Paperclip, Plus, RotateCcw, Send, Trash2, Upload, X } from 'lucide-react';
import {
  Avatar,
  cn,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  formatBytes,
  formatShortDate,
  formatTime,
  ghostBtnClass,
  inputClass,
  Modal,
  PageHeader,
  secondaryBtnClass,
  selectClass,
  SkeletonRows,
  StatusText,
} from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useSocket } from '../context/SocketContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest, downloadAuthenticatedFile } from '../services/api.ts';
import { BrandPrimaryButton, BrandProgressFill } from '../themes/BrandTheme.tsx';

const STATUSES = ['Backlog', 'To Do', 'In Progress', 'In Review', 'Completed', 'Blocked'] as const;
const TABS = [
  'Overview',
  'Members',
  'Kanban',
  'Task List',
  'Milestones',
  'Calendar',
  'Private Chat',
  'Files',
  'Progress Updates',
  'Activity History',
] as const;

type TabName = (typeof TABS)[number];

interface TaskItem {
  id: string;
  key: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  assigneeId: string | null;
  startDate?: string;
  dueDate?: string;
  estimateHours?: number;
  approvalStatus: string;
  blockerReason?: string;
  subtasks: { id: string; title: string; done: boolean }[];
  dependencies?: { id: string; dependsOnTaskId: string; dependsOnKey: string; dependsOnTitle: string; type: string }[];
}

interface TaskAttachment {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  uploadedByName?: string;
  createdAt?: string;
  isImage?: boolean;
  previewUrl?: string;
}

interface MemberItem {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string;
  designation: string;
  projectRole: string;
  activeTasks: number;
  plannedAvailability: string;
  upcomingLeave: { startDate: string; endDate: string }[];
}

interface ProjectBundle {
  project: {
    id: string;
    name: string;
    key: string;
    description: string;
    status: string;
    visibility: string;
    isArchived?: boolean;
    startDate?: string;
    deadline?: string;
    color: string;
    taskCount: number;
    completedCount: number;
    overdueCount: number;
    progress: number;
  };
  tasks: TaskItem[];
  milestones: { id: string; title: string; description: string; dueDate: string; status: string }[];
  updates: { id: string; authorName: string; authorAvatar?: string; status: string; summary: string; blockers?: string; createdAt: string }[];
  members: MemberItem[];
  files: { id: string; originalName: string; mimeType: string; size: number; uploadedByName: string; taskId?: string | null; scopeType?: string; createdAt: string }[];
  activity: { id: string; event: string; actorEmail: string; outcome: string; createdAt: string }[];
}

function formatAvailability(val: string): { label: string; tone: string } {
  const v = (val || '').toLowerCase();
  if (v === 'on_leave' || (v.includes('leave') && !v.startsWith('no'))) {
    return { label: 'On leave', tone: 'text-amber-500' };
  }
  if (v === 'wfh' || v.includes('wfh')) {
    return { label: 'WFH', tone: 'text-emerald-500' };
  }
  if (v === 'in_office') {
    return { label: 'In office', tone: 'text-emerald-500' };
  }
  return { label: 'Available', tone: 'text-slate-500' };
}

const DraggableTaskCard: React.FC<{ task: TaskItem; assigneeName: string; onClick: () => void }> = ({ task, assigneeName, onClick }) => {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: task.id });
  const transformStr = transform ? CSS.Translate.toString(transform) : undefined;
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      style={transformStr ? { transform: transformStr } : undefined}
      onClick={onClick}
      className={cn(
        'cursor-grab rounded-md border border-slate-200 bg-white p-3 text-left transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-panel dark:hover:border-slate-700',
        isDragging && 'z-20 opacity-75 shadow-lg'
      )}
    >
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="font-mono text-slate-500">{task.key}</span>
        <StatusText status={task.priority} />
      </div>
      <p className="mt-1 text-xs font-medium leading-snug text-slate-900 dark:text-ivory">{task.title}</p>
      <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-slate-500">
        <span className="truncate">{assigneeName}</span>
        <span className="font-mono tabular-nums">{task.dueDate ? new Date(task.dueDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '—'}</span>
      </div>
    </div>
  );
};

const DroppableColumn: React.FC<{ status: string; count: number; children: React.ReactNode }> = ({ status, count, children }) => {
  const { isOver, setNodeRef } = useDroppable({ id: status });
  return (
    <div
      ref={setNodeRef}
      className={cn(
        'flex w-64 shrink-0 flex-col rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 dark:border-slate-800/80 dark:bg-panel',
        isOver && 'border-[var(--brand-primary)]'
      )}
    >
      <div className="mb-2.5 flex items-center justify-between px-1 text-xs font-medium text-slate-700 dark:text-muted">
        <span>{status}</span>
        <span className="font-mono tabular-nums text-slate-500">{count}</span>
      </div>
      <div className="min-h-[160px] flex-1 space-y-2">{children}</div>
    </div>
  );
};

export const ProjectDetailPage: React.FC = () => {
  const { projectId } = useParams<{ projectId: string }>();
  const { workspace, can, canAny } = useAuth();
  const { socket } = useSocket();
  const { pushToast } = useToast();
  const base = `/t/${workspace?.slug || ''}`;

  const [tab, setTab] = useState<TabName>('Kanban');
  const [data, setData] = useState<ProjectBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [taskSearch, setTaskSearch] = useState('');
  const [listStatusFilter, setListStatusFilter] = useState('');

  // Task creation & availability check
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newTask, setNewTask] = useState({ title: '', description: '', status: 'To Do', priority: 'medium', assigneeId: '', startDate: '', dueDate: '', estimateHours: 0 });
  const [availWarning, setAvailWarning] = useState<{ warning: string | null; plannedStatus: string; suggestions: { userId: string; name: string; activeTasks: number }[] } | null>(null);

  // Task detail right drawer
  const [selectedTask, setSelectedTask] = useState<TaskItem | null>(null);
  const [comments, setComments] = useState<{ id: string; authorName: string; content: string; createdAt: string }[]>([]);
  const [taskAttachments, setTaskAttachments] = useState<TaskAttachment[]>([]);
  const [taskUploading, setTaskUploading] = useState(false);
  const [commentDraft, setCommentDraft] = useState('');
  const [newSubtask, setNewSubtask] = useState('');
  const [newDepTaskId, setNewDepTaskId] = useState('');

  // Private project chat
  const [chatMessages, setChatMessages] = useState<{ id: string; authorName: string; authorAvatar?: string; content: string; createdAt: string }[]>([]);
  const [chatDraft, setChatDraft] = useState('');

  // Milestone & Progress update & Members & Edit Project forms
  const [msForm, setMsForm] = useState({ title: '', dueDate: '', description: '' });
  const [updForm, setUpdForm] = useState({ status: 'on_track', summary: '', blockers: '' });
  const [allEmployees, setAllEmployees] = useState<{ id: string; name: string }[]>([]);
  const [membersModal, setMembersModal] = useState(false);
  const [editMemberIds, setEditMemberIds] = useState<string[]>([]);
  const [editProjOpen, setEditProjOpen] = useState(false);
  const [editProjForm, setEditProjForm] = useState({
    name: '',
    description: '',
    status: 'active',
    visibility: 'workspace',
    startDate: '',
    deadline: '',
    color: '#6366F1',
  });
  const [editProjBusy, setEditProjBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    null | { kind: 'archive_project' } | { kind: 'delete_task'; id: string; key: string } | { kind: 'delete_file'; id: string; name: string }
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<ProjectBundle>(`/api/projects/${projectId}`);
      setData(res);
      setEditMemberIds(res.members.map((m) => m.id));
      setSelectedTask((cur) => (cur ? res.tasks.find((t) => t.id === cur.id) || cur : null));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load project.');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
    if (can('users.view')) {
      apiRequest<{ employees: { id: string; name: string }[] }>('/api/users/employees')
        .then((r) => setAllEmployees(r.employees || []))
        .catch(() => {});
    }
  }, [load, can]);

  // Keep project Realtime room open while mounted for task sync and private chat
  useEffect(() => {
    if (!socket || !projectId) return;
    socket.emit('project:join', { projectId });
    const onTaskChanged = () => {
      void load();
    };
    socket.on('task:changed', onTaskChanged);
    return () => {
      socket.emit('project:leave', { projectId });
      socket.off('task:changed', onTaskChanged);
    };
  }, [socket, projectId, load]);

  // Availability overlap check when assigning task deadline
  useEffect(() => {
    if (!projectId || !newTask.assigneeId || !can('tasks.assign')) {
      setAvailWarning(null);
      return;
    }
    apiRequest<typeof availWarning>(
      `/api/projects/${projectId}/availability-check?assigneeId=${encodeURIComponent(newTask.assigneeId)}&dueDate=${encodeURIComponent(newTask.dueDate)}`
    )
      .then((res) => setAvailWarning(res))
      .catch(() => setAvailWarning(null));
  }, [projectId, newTask.assigneeId, newTask.dueDate, can]);

  // Load project chat when tab opens
  useEffect(() => {
    if (tab !== 'Private Chat' || !projectId || !can('projects.chat.access')) return;
    apiRequest<{ messages: typeof chatMessages }>(`/api/projects/${projectId}/chat`)
      .then((r) => setChatMessages(r.messages || []))
      .catch(() => {});
    if (!socket) return;
    const onMsg = (msg: (typeof chatMessages)[number]) => {
      setChatMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
    };
    socket.on('project:message', onMsg);
    return () => {
      socket.off('project:message', onMsg);
    };
  }, [tab, projectId, can, socket]);

  const loadTaskAttachments = useCallback(async (tid: string) => {
    if (!projectId) return;
    try {
      const r = await apiRequest<{ attachments: TaskAttachment[] }>(`/api/projects/${projectId}/tasks/${tid}/attachments`);
      setTaskAttachments(r.attachments || []);
    } catch {
      setTaskAttachments([]);
    }
  }, [projectId]);

  const openTaskDetail = async (task: TaskItem) => {
    setSelectedTask(task);
    setTaskAttachments([]);
    if (!projectId) return;
    apiRequest<{ comments: typeof comments }>(`/api/projects/${projectId}/tasks/${task.id}/comments`)
      .then((r) => setComments(r.comments || []))
      .catch(() => setComments([]));
    void loadTaskAttachments(task.id);
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    if (!projectId || !event.over || !data) return;
    const taskId = String(event.active.id);
    const nextStatus = String(event.over.id);
    const task = data.tasks.find((t) => t.id === taskId);
    if (!task || task.status === nextStatus) return;

    try {
      await apiRequest(`/api/projects/${projectId}/tasks/${taskId}`, { method: 'PATCH', body: { status: nextStatus } });
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Transition blocked', description: err instanceof Error ? err.message : undefined });
    }
  };

  const createTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectId) return;
    try {
      const res = await apiRequest<{ task: TaskItem; availabilityCheck?: { warning?: string } }>(`/api/projects/${projectId}/tasks`, {
        method: 'POST',
        body: {
          ...newTask,
          assigneeId: newTask.assigneeId || null,
          startDate: newTask.startDate || null,
          dueDate: newTask.dueDate || null,
          estimateHours: Number(newTask.estimateHours || 0),
        },
      });
      setNewTaskOpen(false);
      setNewTask({ title: '', description: '', status: 'To Do', priority: 'medium', assigneeId: '', startDate: '', dueDate: '', estimateHours: 0 });
      pushToast({
        kind: res.availabilityCheck?.warning ? 'info' : 'success',
        title: `Created ${res.task.key}`,
        description: res.availabilityCheck?.warning || undefined,
      });
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Task creation failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const patchSelectedTask = async (patch: Record<string, unknown>) => {
    if (!projectId || !selectedTask) return;
    try {
      const res = await apiRequest<{ task: TaskItem }>(`/api/projects/${projectId}/tasks/${selectedTask.id}`, { method: 'PATCH', body: patch });
      setSelectedTask(res.task);
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Update rejected', description: err instanceof Error ? err.message : undefined });
    }
  };

  const approveSelected = async (decision: 'approved' | 'changes_requested') => {
    if (!projectId || !selectedTask) return;
    try {
      const res = await apiRequest<{ task: TaskItem }>(`/api/projects/${projectId}/tasks/${selectedTask.id}/approve`, {
        method: 'POST',
        body: { decision },
      });
      setSelectedTask(res.task);
      pushToast({ kind: 'success', title: `${selectedTask.key} ${decision === 'approved' ? 'approved' : 'returned'}` });
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Approval failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const postComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectId || !selectedTask || !commentDraft.trim()) return;
    try {
      const res = await apiRequest<{ comment: (typeof comments)[number] }>(`/api/projects/${projectId}/tasks/${selectedTask.id}/comments`, {
        method: 'POST',
        body: { content: commentDraft.trim() },
      });
      setComments((prev) => [...prev, res.comment]);
      setCommentDraft('');
    } catch (err) {
      pushToast({ kind: 'error', title: 'Comment failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const uploadTaskAttachment = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !projectId || !selectedTask) return;
    setTaskUploading(true);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('scopeType', 'task');
    fd.append('projectId', projectId);
    fd.append('taskId', selectedTask.id);
    try {
      await apiRequest('/api/files/upload', { method: 'POST', body: fd });
      pushToast({ kind: 'success', title: `Attached ${file.name}` });
      await Promise.all([loadTaskAttachments(selectedTask.id), load()]);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Upload failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setTaskUploading(false);
      e.target.value = '';
    }
  };

  const saveProjectEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectId) return;
    setEditProjBusy(true);
    try {
      await apiRequest(`/api/projects/${projectId}`, {
        method: 'PATCH',
        body: {
          name: editProjForm.name.trim(),
          description: editProjForm.description.trim(),
          status: editProjForm.status,
          visibility: editProjForm.visibility,
          startDate: editProjForm.startDate || null,
          deadline: editProjForm.deadline || null,
          color: editProjForm.color,
        },
      });
      pushToast({ kind: 'success', title: 'Project updated' });
      setEditProjOpen(false);
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Update failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setEditProjBusy(false);
    }
  };

  const updateMemberRole = async (memberId: string, nextRole: string) => {
    if (!projectId || !data) return;
    try {
      await apiRequest(`/api/projects/${projectId}/members`, {
        method: 'PATCH',
        body: {
          memberIds: data.members.map((m) => m.id),
          roles: { [memberId]: nextRole },
        },
      });
      pushToast({ kind: 'success', title: 'Project role updated' });
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Role update failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const runConfirm = async () => {
    if (!confirmAction || !projectId || !data) return;
    setConfirmBusy(true);
    try {
      if (confirmAction.kind === 'archive_project') {
        const nextArchived = !data.project.isArchived;
        await apiRequest(`/api/projects/${projectId}`, { method: 'PATCH', body: { isArchived: nextArchived } });
        pushToast({ kind: 'info', title: nextArchived ? 'Project archived' : 'Project restored' });
        await load();
      } else if (confirmAction.kind === 'delete_task') {
        await apiRequest(`/api/projects/${projectId}/tasks/${confirmAction.id}`, { method: 'DELETE' });
        pushToast({ kind: 'info', title: `Deleted ${confirmAction.key}` });
        setSelectedTask(null);
        await load();
      } else if (confirmAction.kind === 'delete_file') {
        await apiRequest(`/api/files/${confirmAction.id}`, { method: 'DELETE' });
        pushToast({ kind: 'info', title: `Removed ${confirmAction.name}` });
        if (selectedTask) await loadTaskAttachments(selectedTask.id);
        await load();
      }
      setConfirmAction(null);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Action failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setConfirmBusy(false);
    }
  };

  const sendProjectChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectId || !chatDraft.trim()) return;
    const content = chatDraft.trim();
    setChatDraft('');
    try {
      const res = await apiRequest<{ message: (typeof chatMessages)[number] }>(`/api/projects/${projectId}/chat`, { method: 'POST', body: { content } });
      setChatMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
    } catch (err) {
      setChatDraft(content);
      pushToast({ kind: 'error', title: 'Send failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const uploadProjectFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !projectId) return;
    const fd = new FormData();
    fd.append('file', file);
    fd.append('scopeType', 'project');
    fd.append('scopeId', projectId);
    try {
      await apiRequest('/api/files/upload', { method: 'POST', body: fd });
      pushToast({ kind: 'success', title: `Uploaded ${file.name}` });
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Upload failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  if (loading) return <div className="mx-auto max-w-7xl"><SkeletonRows count={6} /></div>;
  if (error || !data) return <div className="mx-auto max-w-7xl"><ErrorState message={error || 'Project not found.'} onRetry={() => void load()} /></div>;

  const { project, tasks, milestones, updates, members, files, activity } = data;
  const memberMap = new Map(members.map((m) => [m.id, m]));
  const filteredTasks = tasks.filter((t) => !taskSearch || `${t.key} ${t.title}`.toLowerCase().includes(taskSearch.toLowerCase()));
  const listTasks = filteredTasks.filter((t) => !listStatusFilter || t.status === listStatusFilter);

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <Link to={`${base}/projects`} className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-ivory">
        <ArrowLeft className="h-3.5 w-3.5" /> All projects
      </Link>

      <PageHeader
        title={`${project.key} · ${project.name}${project.isArchived ? ' (Archived)' : ''}`}
        description={`${project.description || 'No description'} · ${project.completedCount}/${project.taskCount} tasks completed (${project.progress}%)`}
        actions={
          <>
            {can('projects.edit') && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setEditProjForm({
                      name: project.name,
                      description: project.description || '',
                      status: project.status || 'active',
                      visibility: project.visibility || 'workspace',
                      startDate: (project.startDate || '').slice(0, 10),
                      deadline: (project.deadline || '').slice(0, 10),
                      color: project.color || '#6366F1',
                    });
                    setEditProjOpen(true);
                  }}
                  className={secondaryBtnClass}
                >
                  <Edit3 className="h-4 w-4" /> Edit
                </button>
                <button type="button" onClick={() => setConfirmAction({ kind: 'archive_project' })} className={secondaryBtnClass}>
                  {project.isArchived ? <RotateCcw className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
                  {project.isArchived ? 'Restore' : 'Archive'}
                </button>
              </>
            )}
            {can('reports.export') && (
              <button
                type="button"
                onClick={() => void downloadAuthenticatedFile(`/api/projects/${project.id}/export`, `${project.key}-tasks.csv`)}
                className={secondaryBtnClass}
              >
                <Download className="h-4 w-4" /> Export CSV
              </button>
            )}
            {can('tasks.create') && !project.isArchived && (
              <BrandPrimaryButton type="button" onClick={() => setNewTaskOpen(true)} className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-sm font-medium">
                <Plus className="h-4 w-4" /> New task
              </BrandPrimaryButton>
            )}
          </>
        }
      />

      {/* 10 Project Tabs */}
      <div className="flex gap-1 overflow-x-auto border-b border-slate-200 pb-2 dark:border-slate-800/80" role="tablist">
        {TABS.map((t) => {
          if (t === 'Private Chat' && !can('projects.chat.access')) return null;
          return (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={cn(
                'whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                tab === t
                  ? 'bg-ink text-ivory dark:bg-white/15 dark:text-ivory'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-muted dark:hover:bg-white/5 dark:hover:text-ivory'
              )}
            >
              {t}
            </button>
          );
        })}
      </div>

      {/* Tab 1: Overview */}
      {tab === 'Overview' && (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 lg:col-span-2 dark:border-slate-800/80 dark:bg-panel">
            <h2 className="font-display text-sm font-semibold">Completion progress</h2>
            <div className="flex items-baseline justify-between">
              <span className="font-mono text-3xl font-semibold tabular-nums">{project.progress}%</span>
              <span className="text-xs text-slate-500">{project.completedCount} of {project.taskCount} tasks completed</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <BrandProgressFill $percent={project.progress} $color={project.color} className="h-full" />
            </div>
            <div className="grid grid-cols-3 gap-4 border-t border-slate-200 pt-4 text-xs dark:border-slate-800">
              <div><span className="text-slate-500">Visibility</span><p className="mt-0.5 font-medium capitalize">{project.visibility}</p></div>
              <div><span className="text-slate-500">Deadline</span><p className="mt-0.5 font-mono">{formatShortDate(project.deadline)}</p></div>
              <div><span className="text-slate-500">Overdue</span><p className="mt-0.5 font-mono text-rose-500">{project.overdueCount}</p></div>
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800/80 dark:bg-panel">
            <h2 className="font-display text-sm font-semibold">Status breakdown</h2>
            <div className="mt-3 space-y-2 text-xs">
              {STATUSES.map((s) => (
                <div key={s} className="flex items-center justify-between">
                  <span className="text-slate-600 dark:text-muted">{s}</span>
                  <span className="font-mono tabular-nums font-medium">{tasks.filter((t) => t.status === s).length}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Members (with planned availability, NEVER private leave reasons) */}
      {tab === 'Members' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-xs text-slate-500">Shows planned availability and upcoming approved leave dates only — private leave reasons are never exposed on project dashboards. WFH is not absence.</p>
            {can('projects.members.manage') && (
              <button type="button" onClick={() => setMembersModal(true)} className={secondaryBtnClass}>Manage members</button>
            )}
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3 font-medium">Member</th>
                  <th className="px-4 py-3 font-medium">Project role</th>
                  <th className="px-4 py-3 font-medium">Active tasks</th>
                  <th className="px-4 py-3 font-medium">Planned availability</th>
                  <th className="px-4 py-3 font-medium">Upcoming approved leave</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800/80">
                {members.map((m) => (
                  <tr key={m.id}>
                    <td className="px-4 py-3 flex items-center gap-2.5">
                      <Avatar name={m.name} src={m.avatarUrl} size="sm" />
                      <div>
                        <p className="text-sm font-medium">{m.name}</p>
                        <p className="text-xs text-slate-500">{m.designation}</p>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {can('projects.members.manage') && m.projectRole !== 'owner' ? (
                        <select
                          aria-label={`Project role for ${m.name}`}
                          value={m.projectRole}
                          onChange={(e) => void updateMemberRole(m.id, e.target.value)}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs capitalize dark:border-slate-700 dark:bg-ink"
                        >
                          <option value="manager">Manager</option>
                          <option value="lead">Lead</option>
                          <option value="member">Member</option>
                          <option value="viewer">Viewer</option>
                        </select>
                      ) : (
                        <span className="capitalize">{m.projectRole}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums">{m.activeTasks}</td>
                    <td className="px-4 py-3 text-xs">
                      {(() => {
                        const av = formatAvailability(m.plannedAvailability);
                        return <span className={av.tone}>{av.label}</span>;
                      })()}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-500">
                      {m.upcomingLeave.length === 0 ? 'None' : m.upcomingLeave.map((l, i) => (
                        <div key={i}>{formatShortDate(l.startDate)} – {formatShortDate(l.endDate)}</div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: Kanban (drag-and-drop) */}
      {tab === 'Kanban' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <input type="search" value={taskSearch} onChange={(e) => setTaskSearch(e.target.value)} placeholder="Filter board tasks…" className="w-64 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-ink" />
            <span className="text-xs text-slate-500">Drag cards between columns to transition status (server-validated)</span>
          </div>
          <DndContext sensors={sensors} onDragEnd={(e) => void handleDragEnd(e)}>
            <div className="flex gap-3 overflow-x-auto pb-4">
              {STATUSES.map((status) => {
                const colTasks = filteredTasks.filter((t) => t.status === status);
                return (
                  <DroppableColumn key={status} status={status} count={colTasks.length}>
                    {colTasks.map((t) => (
                      <DraggableTaskCard
                        key={t.id}
                        task={t}
                        assigneeName={t.assigneeId ? memberMap.get(t.assigneeId)?.name || 'Assigned' : 'Unassigned'}
                        onClick={() => void openTaskDetail(t)}
                      />
                    ))}
                  </DroppableColumn>
                );
              })}
            </div>
          </DndContext>
        </div>
      )}

      {/* Tab 4: Task List */}
      {tab === 'Task List' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="search"
              value={taskSearch}
              onChange={(e) => setTaskSearch(e.target.value)}
              placeholder="Search task key or title…"
              className="w-64 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-ink"
            />
            <select
              aria-label="Filter tasks by status"
              value={listStatusFilter}
              onChange={(e) => setListStatusFilter(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-ink"
            >
              <option value="">All statuses</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3 font-medium">Key</th>
                  <th className="px-4 py-3 font-medium">Title</th>
                  <th className="px-4 py-3 font-medium">Assignee</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Priority</th>
                  <th className="px-4 py-3 font-medium">Due</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800/80">
                {listTasks.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500">
                      No tasks match your active search or status filter.
                    </td>
                  </tr>
                ) : (
                  listTasks.map((t) => (
                    <tr key={t.id} onClick={() => void openTaskDetail(t)} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-3 font-mono text-xs text-slate-500">{t.key}</td>
                      <td className="px-4 py-3 font-medium">{t.title}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">{t.assigneeId ? memberMap.get(t.assigneeId)?.name || 'Assigned' : 'Unassigned'}</td>
                      <td className="px-4 py-3"><StatusText status={t.status} /></td>
                      <td className="px-4 py-3"><StatusText status={t.priority} /></td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500">{formatShortDate(t.dueDate)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 5: Milestones */}
      {tab === 'Milestones' && (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-3 lg:col-span-2">
            {milestones.length === 0 ? (
              <EmptyState title="No milestones" description="Add target milestones to track major delivery dates." />
            ) : (
              milestones.map((m) => (
                <div key={m.id} className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800/80 dark:bg-panel">
                  <div>
                    <p className="font-medium">{m.title}</p>
                    <p className="text-xs text-slate-500">Due {formatShortDate(m.dueDate)} · <StatusText status={m.status} /></p>
                  </div>
                  {can('projects.edit') && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await apiRequest(`/api/projects/${project.id}/milestones/${m.id}`, {
                            method: 'PATCH',
                            body: { status: m.status === 'completed' ? 'open' : 'completed' },
                          });
                          void load();
                        } catch (err) {
                          pushToast({ kind: 'error', title: 'Milestone update failed', description: err instanceof Error ? err.message : undefined });
                        }
                      }}
                      className={secondaryBtnClass}
                    >
                      {m.status === 'completed' ? 'Reopen' : 'Mark complete'}
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
          {can('projects.edit') && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await apiRequest(`/api/projects/${project.id}/milestones`, { method: 'POST', body: msForm });
                  setMsForm({ title: '', dueDate: '', description: '' });
                  void load();
                } catch (err) {
                  pushToast({ kind: 'error', title: 'Could not create milestone', description: err instanceof Error ? err.message : undefined });
                }
              }}
              className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800/80 dark:bg-panel"
            >
              <h3 className="font-display text-sm font-semibold">Add milestone</h3>
              <Field label="Title"><input required value={msForm.title} onChange={(e) => setMsForm((f) => ({ ...f, title: e.target.value }))} className={inputClass} /></Field>
              <Field label="Due date"><input required type="date" value={msForm.dueDate} onChange={(e) => setMsForm((f) => ({ ...f, dueDate: e.target.value }))} className={inputClass} /></Field>
              <BrandPrimaryButton type="submit" className="w-full rounded-md px-3 py-2 text-xs font-medium">Create milestone</BrandPrimaryButton>
            </form>
          )}
        </div>
      )}

      {/* Tab 6: Calendar */}
      {tab === 'Calendar' && (
        <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-800/80 dark:border-slate-800/80 dark:bg-panel">
          {[...milestones.map((m) => ({ id: m.id, date: m.dueDate, kind: 'Milestone', title: m.title, status: m.status })),
            ...tasks.filter((t) => t.dueDate).map((t) => ({ id: t.id, date: t.dueDate!, kind: t.key, title: t.title, status: t.status }))]
            .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
            .map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
                <div className="flex items-center gap-4">
                  <span className="w-28 font-mono text-xs text-slate-500">{formatShortDate(item.date)}</span>
                  <span className="font-mono text-xs text-muted">{item.kind}</span>
                  <span className="font-medium">{item.title}</span>
                </div>
                <StatusText status={item.status} />
              </div>
            ))}
        </div>
      )}

      {/* Tab 7: Private Project Chat */}
      {tab === 'Private Chat' && (
        <div className="flex h-[500px] flex-col overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
          <div className="border-b border-slate-200 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
            Authorized project members only · Supabase Realtime · project:{project.key} · RLS-enforced
          </div>
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {chatMessages.map((m) => (
              <div key={m.id} className="flex items-start gap-2.5">
                <Avatar name={m.authorName} src={m.authorAvatar} size="xs" />
                <div>
                  <p className="text-xs"><span className="font-semibold">{m.authorName}</span> <span className="font-mono text-slate-500">{formatTime(m.createdAt)}</span></p>
                  <p className="mt-0.5 text-sm text-slate-700 dark:text-ivory">{m.content}</p>
                </div>
              </div>
            ))}
            {chatMessages.length === 0 && <p className="py-12 text-center text-xs text-slate-500">No project chat messages yet.</p>}
          </div>
          {can('messages.send') && (
            <form onSubmit={(e) => void sendProjectChat(e)} className="flex gap-2 border-t border-slate-200 p-3 dark:border-slate-800">
              <input value={chatDraft} onChange={(e) => setChatDraft(e.target.value)} placeholder="Message project members…" className={inputClass} />
              <BrandPrimaryButton type="submit" disabled={!chatDraft.trim()} className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium">
                <Send className="h-3.5 w-3.5" /> Send
              </BrandPrimaryButton>
            </form>
          )}
        </div>
      )}

      {/* Tab 8: Files */}
      {tab === 'Files' && (
        <div className="space-y-4">
          {can('files.upload') && (
            <label className={cn(secondaryBtnClass, 'cursor-pointer')}>
              <Upload className="h-4 w-4" /> Upload project file
              <input type="file" onChange={(e) => void uploadProjectFile(e)} className="hidden" />
            </label>
          )}
          {files.length === 0 ? (
            <EmptyState title="No project files" description="Upload specifications, images, PDFs, or spreadsheets scoped to this project." />
          ) : (
            <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-800/80 dark:border-slate-800/80 dark:bg-panel">
              {files.map((f) => (
                <div key={f.id} className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                  <div>
                    <p className="font-medium">{f.originalName}</p>
                    <p className="text-xs text-slate-500">{formatBytes(f.size)} · {f.uploadedByName} · {formatShortDate(f.createdAt)}</p>
                  </div>
                  <button type="button" onClick={() => void downloadAuthenticatedFile(`/api/files/${f.id}/download`, f.originalName)} className={secondaryBtnClass}>
                    <Download className="h-3.5 w-3.5" /> Download
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 9: Progress Updates */}
      {tab === 'Progress Updates' && (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-3 lg:col-span-2">
            {updates.map((u) => (
              <div key={u.id} className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800/80 dark:bg-panel">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold">{u.authorName} · {formatShortDate(u.createdAt)}</span>
                  <StatusText status={u.status} />
                </div>
                <p className="mt-2 text-sm text-slate-700 dark:text-ivory">{u.summary}</p>
                {u.blockers && <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">Blocker: {u.blockers}</p>}
              </div>
            ))}
            {updates.length === 0 && <EmptyState title="No progress updates" description="Post a status check-in and flag any blockers." />}
          </div>
          {canAny('tasks.update.own', 'projects.edit') && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await apiRequest(`/api/projects/${project.id}/updates`, { method: 'POST', body: updForm });
                  setUpdForm({ status: 'on_track', summary: '', blockers: '' });
                  void load();
                } catch (err) {
                  pushToast({ kind: 'error', title: 'Could not publish update', description: err instanceof Error ? err.message : undefined });
                }
              }}
              className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800/80 dark:bg-panel"
            >
              <h3 className="font-display text-sm font-semibold">Post update</h3>
              <Field label="Health">
                <select value={updForm.status} onChange={(e) => setUpdForm((f) => ({ ...f, status: e.target.value }))} className={selectClass}>
                  <option value="on_track">On track</option>
                  <option value="at_risk">At risk</option>
                  <option value="blocked">Blocked</option>
                </select>
              </Field>
              <Field label="Summary"><textarea required rows={3} value={updForm.summary} onChange={(e) => setUpdForm((f) => ({ ...f, summary: e.target.value }))} className={inputClass} /></Field>
              <Field label="Blockers (optional)"><input value={updForm.blockers} onChange={(e) => setUpdForm((f) => ({ ...f, blockers: e.target.value }))} className={inputClass} /></Field>
              <BrandPrimaryButton type="submit" className="w-full rounded-md px-3 py-2 text-xs font-medium">Publish update</BrandPrimaryButton>
            </form>
          )}
        </div>
      )}

      {/* Tab 10: Activity History */}
      {tab === 'Activity History' && (
        <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-800/80 dark:border-slate-800/80 dark:bg-panel">
          {activity.length === 0 ? (
            <p className="p-6 text-center text-xs text-slate-500">No recorded project audit entries yet.</p>
          ) : (
            activity.map((a) => (
              <div key={a.id} className="flex items-center justify-between px-4 py-3 text-xs">
                <span className="font-mono">{a.event}</span>
                <span className="text-slate-500">{a.actorEmail} · {formatShortDate(a.createdAt)}</span>
              </div>
            ))
          )}
        </div>
      )}

      {/* Create Task Modal */}
      <Modal open={newTaskOpen} title="Create task" onClose={() => setNewTaskOpen(false)}>
        <form onSubmit={(e) => void createTask(e)} className="space-y-4">
          <Field label="Title"><input required value={newTask.title} onChange={(e) => setNewTask((f) => ({ ...f, title: e.target.value }))} className={inputClass} /></Field>
          <Field label="Description"><textarea rows={3} value={newTask.description} onChange={(e) => setNewTask((f) => ({ ...f, description: e.target.value }))} className={inputClass} /></Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Priority">
              <select value={newTask.priority} onChange={(e) => setNewTask((f) => ({ ...f, priority: e.target.value }))} className={selectClass}>
                <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="urgent">Urgent</option>
              </select>
            </Field>
            <Field label="Start date"><input type="date" value={newTask.startDate} onChange={(e) => setNewTask((f) => ({ ...f, startDate: e.target.value }))} className={inputClass} /></Field>
            <Field label="Due date"><input type="date" value={newTask.dueDate} onChange={(e) => setNewTask((f) => ({ ...f, dueDate: e.target.value }))} className={inputClass} /></Field>
          </div>
          {can('tasks.assign') && (
            <Field label="Assignee">
              <select value={newTask.assigneeId} onChange={(e) => setNewTask((f) => ({ ...f, assigneeId: e.target.value }))} className={selectClass}>
                <option value="">Unassigned</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>{m.name} ({m.activeTasks} active · {formatAvailability(m.plannedAvailability).label})</option>
                ))}
              </select>
            </Field>
          )}
          {availWarning?.warning && (
            <div className="rounded-md border border-amber-400/50 bg-amber-50/70 p-3 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
              <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="h-3.5 w-3.5" /> {availWarning.warning}</p>
              {availWarning.suggestions.length > 0 && (
                <div className="mt-2">
                  <p className="text-[11px] opacity-80">Suggested alternatives (by availability and workload):</p>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {availWarning.suggestions.map((s) => (
                      <button
                        key={s.userId}
                        type="button"
                        onClick={() => setNewTask((f) => ({ ...f, assigneeId: s.userId }))}
                        className="rounded border border-amber-500/40 px-2 py-0.5 text-[11px] hover:bg-amber-500/20"
                      >
                        {s.name} ({s.activeTasks} active)
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setNewTaskOpen(false)} className={secondaryBtnClass}>Cancel</button>
            <BrandPrimaryButton type="submit" className="rounded-md px-4 py-2 text-sm font-medium">Create task</BrandPrimaryButton>
          </div>
        </form>
      </Modal>

      {/* Task Detail Right Drawer */}
      {selectedTask && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/60" onMouseDown={(e) => { if (e.target === e.currentTarget) setSelectedTask(null); }}>
          <aside className="flex h-full w-full max-w-md flex-col overflow-y-auto border-l border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-panel">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono text-xs text-slate-500">{selectedTask.key}</p>
                <h2 className="mt-0.5 font-display text-lg font-semibold">{selectedTask.title}</h2>
              </div>
              <div className="flex items-center gap-1">
                {canAny('tasks.delete', 'projects.edit') && (
                  <button
                    type="button"
                    title="Delete task"
                    aria-label="Delete task"
                    onClick={() => setConfirmAction({ kind: 'delete_task', id: selectedTask.id, key: selectedTask.key })}
                    className="rounded p-1 text-muted hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
                <button type="button" onClick={() => setSelectedTask(null)} aria-label="Close task drawer" className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <p className="mt-3 whitespace-pre-wrap text-sm text-slate-600 dark:text-muted">{selectedTask.description || 'No description provided.'}</p>

            <div className="mt-5 grid grid-cols-2 gap-3 text-xs">
              <Field label="Status">
                <select value={selectedTask.status} onChange={(e) => void patchSelectedTask({ status: e.target.value })} className={selectClass}>
                  {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </Field>
              <Field label="Assignee">
                <select disabled={!can('tasks.assign')} value={selectedTask.assigneeId || ''} onChange={(e) => void patchSelectedTask({ assigneeId: e.target.value || null })} className={selectClass}>
                  <option value="">Unassigned</option>
                  {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              </Field>
              <Field label="Start date">
                <input
                  type="date"
                  value={(selectedTask.startDate || '').slice(0, 10)}
                  onChange={(e) => void patchSelectedTask({ startDate: e.target.value || null })}
                  className={inputClass}
                />
              </Field>
              <Field label="Due date">
                <input
                  type="date"
                  value={(selectedTask.dueDate || '').slice(0, 10)}
                  onChange={(e) => void patchSelectedTask({ dueDate: e.target.value || null })}
                  className={inputClass}
                />
              </Field>
            </div>

            {can('tasks.approve') && selectedTask.status === 'In Review' && (
              <div className="mt-4 flex gap-2 border-y border-slate-200 py-3 dark:border-slate-800">
                <button type="button" onClick={() => void approveSelected('approved')} className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-3 py-2 text-xs font-medium text-ivory hover:bg-emerald-500">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Approve work
                </button>
                <button type="button" onClick={() => void approveSelected('changes_requested')} className={secondaryBtnClass}>
                  Request changes
                </button>
              </div>
            )}

            {/* Subtasks */}
            <div className="mt-5">
              <p className="text-xs font-semibold">Subtasks</p>
              <div className="mt-2 space-y-1.5">
                {(selectedTask.subtasks || []).map((st) => (
                  <label key={st.id} className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={st.done}
                      onChange={(e) => {
                        const next = selectedTask.subtasks.map((x) => (x.id === st.id ? { ...x, done: e.target.checked } : x));
                        void patchSelectedTask({ subtasks: next });
                      }}
                    />
                    <span className={st.done ? 'line-through text-muted' : ''}>{st.title}</span>
                  </label>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newSubtask.trim()) return;
                  void patchSelectedTask({ subtasks: [...(selectedTask.subtasks || []), { title: newSubtask.trim(), done: false }] });
                  setNewSubtask('');
                }}
                className="mt-2 flex gap-2"
              >
                <input value={newSubtask} onChange={(e) => setNewSubtask(e.target.value)} placeholder="Add subtask…" className={inputClass} />
                <button type="submit" className={secondaryBtnClass}>Add</button>
              </form>
            </div>

            {/* Dependencies */}
            <div className="mt-5 border-t border-slate-200 pt-4 dark:border-slate-800">
              <p className="inline-flex items-center gap-1.5 text-xs font-semibold">
                <Link2 className="h-3.5 w-3.5 text-muted" />
                Dependencies ({selectedTask.dependencies?.length || 0})
              </p>
              <div className="mt-2 space-y-1.5">
                {(selectedTask.dependencies || []).length === 0 ? (
                  <p className="text-[11px] text-slate-500">No blocking tasks linked.</p>
                ) : (
                  (selectedTask.dependencies || []).map((dep) => (
                    <div
                      key={dep.id}
                      className="flex items-center justify-between gap-2 rounded border border-slate-200 px-2.5 py-1.5 text-xs dark:border-slate-800"
                    >
                      <span className="min-w-0 truncate">
                        <span className="font-mono text-[11px] text-slate-500">{dep.dependsOnKey}</span>{' '}
                        <span className="text-slate-700 dark:text-ivory">{dep.dependsOnTitle}</span>
                      </span>
                      {canAny('tasks.edit', 'tasks.update.own') && (
                        <button
                          type="button"
                          aria-label={`Remove dependency ${dep.dependsOnKey}`}
                          onClick={async () => {
                            try {
                              await apiRequest(`/api/projects/${project.id}/tasks/${selectedTask.id}/dependencies/${dep.id}`, {
                                method: 'DELETE',
                              });
                              await load();
                            } catch (err) {
                              pushToast({
                                kind: 'error',
                                title: 'Unable to remove dependency',
                                description: err instanceof Error ? err.message : undefined,
                              });
                            }
                          }}
                          className="shrink-0 text-muted hover:text-rose-500"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
              {canAny('tasks.edit', 'tasks.update.own') && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!newDepTaskId) return;
                    try {
                      await apiRequest(`/api/projects/${project.id}/tasks/${selectedTask.id}/dependencies`, {
                        method: 'POST',
                        body: { dependsOnTaskId: newDepTaskId, type: 'blocks' },
                      });
                      setNewDepTaskId('');
                      await load();
                    } catch (err) {
                      pushToast({
                        kind: 'error',
                        title: 'Unable to add dependency',
                        description: err instanceof Error ? err.message : undefined,
                      });
                    }
                  }}
                  className="mt-2 flex gap-2"
                >
                  <select value={newDepTaskId} onChange={(e) => setNewDepTaskId(e.target.value)} className={selectClass}>
                    <option value="">Depends on task…</option>
                    {tasks
                      .filter(
                        (t) =>
                          t.id !== selectedTask.id &&
                          !(selectedTask.dependencies || []).some((d) => d.dependsOnTaskId === t.id)
                      )
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.key} — {t.title}
                        </option>
                      ))}
                  </select>
                  <button type="submit" disabled={!newDepTaskId} className={secondaryBtnClass}>
                    Add
                  </button>
                </form>
              )}
            </div>

            {/* Attachments / Completed Work */}
            <div className="mt-5 border-t border-slate-200 pt-4 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2">
                <p className="inline-flex items-center gap-1.5 text-xs font-semibold">
                  <Paperclip className="h-3.5 w-3.5 text-muted" />
                  Attachments ({taskAttachments.length})
                </p>
                {can('files.upload') && (
                  <label className={cn(secondaryBtnClass, 'cursor-pointer px-2 py-1 text-[11px]')}>
                    <Upload className="h-3 w-3" /> {taskUploading ? 'Uploading…' : 'Upload'}
                    <input type="file" disabled={taskUploading} onChange={(e) => void uploadTaskAttachment(e)} className="hidden" />
                  </label>
                )}
              </div>
              <div className="mt-2 space-y-1.5">
                {taskAttachments.length === 0 ? (
                  <p className="text-[11px] text-slate-500">No files or completed work attached yet.</p>
                ) : (
                  taskAttachments.map((att) => (
                    <div key={att.id} className="rounded border border-slate-200 p-2 text-xs dark:border-slate-800">
                      {att.isImage && att.previewUrl && (
                        <img src={att.previewUrl} alt={att.originalName} className="mb-1.5 max-h-32 w-full rounded object-contain bg-slate-950/10" />
                      )}
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate font-medium text-slate-800 dark:text-ivory">{att.originalName}</p>
                          <p className="font-mono text-[10px] text-muted">{formatBytes(att.size)}{att.uploadedByName ? ` · ${att.uploadedByName}` : ''}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void downloadAuthenticatedFile(`/api/files/${att.id}/download`, att.originalName)}
                            title="Download"
                            aria-label={`Download ${att.originalName}`}
                            className={ghostBtnClass}
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmAction({ kind: 'delete_file', id: att.id, name: att.originalName })}
                            title="Delete attachment"
                            aria-label={`Delete ${att.originalName}`}
                            className={ghostBtnClass}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Comments */}
            <div className="mt-6 flex-1 border-t border-slate-200 pt-4 dark:border-slate-800">
              <p className="text-xs font-semibold">Comments ({comments.length})</p>
              <div className="mt-3 space-y-3">
                {comments.map((c) => (
                  <div key={c.id} className="text-xs">
                    <p className="font-semibold">{c.authorName} <span className="font-mono font-normal text-slate-500">{formatShortDate(c.createdAt)}</span></p>
                    <p className="mt-0.5 text-slate-600 dark:text-muted">{c.content}</p>
                  </div>
                ))}
              </div>
              {canAny('tasks.update.own', 'tasks.edit', 'tasks.approve') && (
                <form onSubmit={(e) => void postComment(e)} className="mt-3 flex gap-2">
                  <input value={commentDraft} onChange={(e) => setCommentDraft(e.target.value)} placeholder="Write a comment…" className={inputClass} />
                  <button type="submit" className={secondaryBtnClass}>Post</button>
                </form>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Manage Members Modal */}
      <Modal open={membersModal} title="Manage project members" onClose={() => setMembersModal(false)}>
        <div className="max-h-60 space-y-1.5 overflow-y-auto">
          {allEmployees.map((emp) => (
            <label key={emp.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={editMemberIds.includes(emp.id)}
                onChange={(e) => setEditMemberIds((ids) => (e.target.checked ? [...ids, emp.id] : ids.filter((id) => id !== emp.id)))}
              />
              {emp.name}
            </label>
          ))}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={() => setMembersModal(false)} className={secondaryBtnClass}>Cancel</button>
          <BrandPrimaryButton
            type="button"
            onClick={async () => {
              try {
                await apiRequest(`/api/projects/${project.id}/members`, { method: 'PATCH', body: { memberIds: editMemberIds } });
                setMembersModal(false);
                pushToast({ kind: 'success', title: 'Project members updated' });
                void load();
              } catch (err) {
                pushToast({ kind: 'error', title: 'Could not save members', description: err instanceof Error ? err.message : undefined });
              }
            }}
            className="rounded-md px-4 py-2 text-sm font-medium"
          >
            Save members
          </BrandPrimaryButton>
        </div>
      </Modal>

      {/* Edit Project Modal */}
      <Modal open={editProjOpen} title={`Edit ${project.key}`} onClose={() => setEditProjOpen(false)}>
        <form onSubmit={(e) => void saveProjectEdit(e)} className="space-y-4">
          <Field label="Project name">
            <input required value={editProjForm.name} onChange={(e) => setEditProjForm((f) => ({ ...f, name: e.target.value }))} className={inputClass} />
          </Field>
          <Field label="Description">
            <textarea rows={3} value={editProjForm.description} onChange={(e) => setEditProjForm((f) => ({ ...f, description: e.target.value }))} className={inputClass} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Status">
              <select value={editProjForm.status} onChange={(e) => setEditProjForm((f) => ({ ...f, status: e.target.value }))} className={selectClass}>
                <option value="active">Active</option>
                <option value="on_hold">On hold</option>
                <option value="completed">Completed</option>
              </select>
            </Field>
            <Field label="Visibility">
              <select value={editProjForm.visibility} onChange={(e) => setEditProjForm((f) => ({ ...f, visibility: e.target.value }))} className={selectClass}>
                <option value="workspace">Workspace</option>
                <option value="private">Private</option>
              </select>
            </Field>
            <Field label="Start date">
              <input type="date" value={editProjForm.startDate} onChange={(e) => setEditProjForm((f) => ({ ...f, startDate: e.target.value }))} className={inputClass} />
            </Field>
            <Field label="Deadline">
              <input type="date" value={editProjForm.deadline} onChange={(e) => setEditProjForm((f) => ({ ...f, deadline: e.target.value }))} className={inputClass} />
            </Field>
          </div>
          <Field label="Accent color">
            <input type="color" value={editProjForm.color} onChange={(e) => setEditProjForm((f) => ({ ...f, color: e.target.value }))} className="h-9 w-16 cursor-pointer rounded border border-slate-300 bg-transparent p-0.5 dark:border-slate-700" />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditProjOpen(false)} className={secondaryBtnClass}>Cancel</button>
            <BrandPrimaryButton type="submit" disabled={editProjBusy} className="rounded-md px-4 py-2 text-sm font-medium">
              {editProjBusy ? 'Saving…' : 'Save changes'}
            </BrandPrimaryButton>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={
          confirmAction?.kind === 'archive_project'
            ? project.isArchived
              ? `Restore ${project.key}?`
              : `Archive ${project.key}?`
            : confirmAction?.kind === 'delete_task'
              ? `Delete task ${confirmAction.key}?`
              : `Delete attachment “${confirmAction?.name || ''}”?`
        }
        description={
          confirmAction?.kind === 'archive_project'
            ? project.isArchived
              ? 'This project will return to the active projects list.'
              : 'Archived projects stay accessible from the Archived filter but cannot accept new tasks.'
            : confirmAction?.kind === 'delete_task'
              ? 'This permanently deletes the task, its subtasks, and its comments.'
              : 'The file will be removed from private workspace storage.'
        }
        confirmLabel={
          confirmAction?.kind === 'archive_project'
            ? project.isArchived
              ? 'Restore project'
              : 'Archive project'
            : confirmAction?.kind === 'delete_task'
              ? 'Delete task'
              : 'Delete file'
        }
        danger={confirmAction?.kind !== 'archive_project' || !project.isArchived}
        busy={confirmBusy}
        onConfirm={() => void runConfirm()}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
};
