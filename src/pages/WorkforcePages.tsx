import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, Calendar, CalendarPlus, Check, ChevronLeft, ChevronRight, Download, HelpCircle, Home, Info, Lock, Paperclip, X } from 'lucide-react';
import {
  Avatar,
  cn,
  dangerBtnClass,
  EmptyState,
  ErrorState,
  Field,
  formatShortDate,
  inputClass,
  Modal,
  PageHeader,
  secondaryBtnClass,
  selectClass,
  SkeletonRows,
  StatusText,
} from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest, downloadAuthenticatedFile } from '../services/api.ts';
import { BrandPrimaryButton, BrandProgressFill } from '../themes/BrandTheme.tsx';

interface BalanceBucket {
  total: number;
  used: number;
}

interface LeaveBalance {
  year: number;
  annual: BalanceBucket;
  sick: BalanceBucket;
  casual: BalanceBucket;
  emergency: BalanceBucket;
  other: BalanceBucket;
}

interface WorkforceRequestItem {
  id: string;
  kind: 'leave' | 'wfh';
  userId: string;
  userName: string;
  leaveType?: string;
  startDate: string;
  endDate: string;
  duration: string;
  days: number;
  reason?: string;
  isSensitiveReason?: boolean;
  reasonRedacted?: boolean;
  attachmentId?: string | null;
  status: string;
  decisionNote?: string;
  decidedByName?: string;
  createdAt: string;
}

interface ApprovalHistoryItem {
  id: string;
  requestType: 'leave' | 'wfh';
  requestId: string;
  actorName: string;
  action: string;
  note?: string;
  createdAt: string;
}

interface AvailabilityRow {
  userId: string;
  name: string;
  avatarUrl?: string;
  designation?: string;
  teams: string[];
  plannedState: 'on_leave' | 'wfh' | 'in_office' | 'unknown_no_leave';
  plannedLabel: string;
  attendanceVerification: string;
  until: string | null;
  openTasks?: number;
}

interface CalendarAvailabilityEntry {
  date: string;
  employeeId?: string;
  employeeName: string;
  status: 'in_office' | 'wfh' | 'on_leave' | 'out_of_office';
}

const LEAVE_BUCKETS: { key: keyof Omit<LeaveBalance, 'year'>; label: string }[] = [
  { key: 'annual', label: 'Annual' },
  { key: 'sick', label: 'Sick' },
  { key: 'casual', label: 'Casual' },
  { key: 'emergency', label: 'Emergency' },
  { key: 'other', label: 'Other' },
];

export const MyRequestsPage: React.FC = () => {
  const { can } = useAuth();
  const { pushToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [balance, setBalance] = useState<LeaveBalance | null>(null);
  const [leaveRequests, setLeaveRequests] = useState<WorkforceRequestItem[]>([]);
  const [wfhRequests, setWfhRequests] = useState<WorkforceRequestItem[]>([]);
  const [approvers, setApprovers] = useState<{ id: string; name: string; roleName: string }[]>([]);
  const [history, setHistory] = useState<ApprovalHistoryItem[]>([]);
  const [todayStatus, setTodayStatus] = useState<'in_office' | 'wfh' | null>(null);
  const [checkingIn, setCheckingIn] = useState(false);

  const [modalKind, setModalKind] = useState<'leave' | 'wfh' | null>(null);
  const [leaveType, setLeaveType] = useState<'annual' | 'sick' | 'casual' | 'emergency' | 'other'>('annual');
  const [startDate, setStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [duration, setDuration] = useState<'full_day' | 'half_day_am' | 'half_day_pm'>('full_day');
  const [reason, setReason] = useState('');
  const [isSensitiveReason, setIsSensitiveReason] = useState(false);
  const [approverId, setApproverId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{
        balance: LeaveBalance;
        leaveRequests: WorkforceRequestItem[];
        wfhRequests: WorkforceRequestItem[];
        approvers: { id: string; name: string; roleName: string }[];
        history: ApprovalHistoryItem[];
        todayStatus?: 'in_office' | 'wfh' | null;
      }>('/api/workforce/my');
      setBalance(res.balance);
      setLeaveRequests(res.leaveRequests || []);
      setWfhRequests(res.wfhRequests || []);
      setApprovers(res.approvers || []);
      setHistory(res.history || []);
      setTodayStatus(res.todayStatus ?? null);
      if (res.approvers?.length && !approverId) setApproverId(res.approvers[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load your requests.');
    } finally {
      setLoading(false);
    }
  }, [approverId]);

  useEffect(() => {
    void load();
  }, [load]);

  const combined = useMemo(
    () => [...leaveRequests, ...wfhRequests].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [leaveRequests, wfhRequests]
  );

  const openModal = (kind: 'leave' | 'wfh') => {
    setModalKind(kind);
    setReason('');
    setIsSensitiveReason(false);
    setFile(null);
    setDuration('full_day');
    const today = new Date().toISOString().slice(0, 10);
    setStartDate(today);
    setEndDate(today);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalKind) return;
    setSubmitting(true);
    try {
      let attachmentId: string | null = null;
      if (file && can('files.upload')) {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('scopeType', modalKind);
        const up = await apiRequest<{ file: { id: string } }>('/api/files/upload', { method: 'POST', body: fd });
        attachmentId = up.file.id;
      }

      if (modalKind === 'leave') {
        await apiRequest('/api/workforce/leave', {
          method: 'POST',
          body: {
            leaveType,
            startDate,
            endDate,
            duration,
            reason: reason.trim(),
            isSensitiveReason,
            attachmentId,
            approverId: approverId || null,
          },
        });
      } else {
        await apiRequest('/api/workforce/wfh', {
          method: 'POST',
          body: {
            startDate,
            endDate,
            duration,
            reason: reason.trim(),
            attachmentId,
            approverId: approverId || null,
          },
        });
      }
      pushToast({ kind: 'success', title: `${modalKind === 'leave' ? 'Leave' : 'WFH'} request submitted` });
      setModalKind(null);
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Submission rejected', description: err instanceof Error ? err.message : undefined });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (item: WorkforceRequestItem) => {
    try {
      await apiRequest(`/api/workforce/${item.kind}/${item.id}/cancel`, { method: 'POST' });
      pushToast({ kind: 'info', title: 'Request cancelled' });
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Unable to cancel', description: err instanceof Error ? err.message : undefined });
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="My requests"
        description="Submit personal leave or work-from-home requests, monitor annual balances, and track approval history. Only your own records appear here."
        actions={
          <>
            {can('wfh.request') && (
              <button type="button" onClick={() => openModal('wfh')} className={secondaryBtnClass}>
                <Home className="h-4 w-4" />
                Request WFH
              </button>
            )}
            {can('leave.request') && (
              <BrandPrimaryButton type="button" onClick={() => openModal('leave')} className="inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-sm font-medium">
                <CalendarPlus className="h-4 w-4" />
                Request leave
              </BrandPrimaryButton>
            )}
          </>
        }
      />

      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {/* Today's Self Check-in */}
      <div className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3.5 sm:flex-row sm:items-center dark:border-slate-800/80 dark:bg-panel">
        <div>
          <p className="text-xs font-semibold text-slate-900 dark:text-ivory">Today’s status check-in</p>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-muted">
            {todayStatus === 'in_office'
              ? 'Recorded as in office today (self check-in).'
              : todayStatus === 'wfh'
                ? 'Recorded as working from home today (self-reported).'
                : 'Share whether you are working from the office or remotely today.'}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={checkingIn}
            onClick={async () => {
              setCheckingIn(true);
              try {
                await apiRequest('/api/workforce/availability', { method: 'POST', body: { status: 'in_office' } });
                setTodayStatus('in_office');
                pushToast({ kind: 'success', title: 'Checked in: In office' });
              } catch (err) {
                pushToast({ kind: 'error', title: 'Check-in failed', description: err instanceof Error ? err.message : undefined });
              } finally {
                setCheckingIn(false);
              }
            }}
            className={cn(secondaryBtnClass, todayStatus === 'in_office' && 'border-[var(--brand-primary)] text-[var(--brand-link)]')}
          >
            <Building2 className="h-3.5 w-3.5" />
            In office
          </button>
          <button
            type="button"
            disabled={checkingIn}
            onClick={async () => {
              setCheckingIn(true);
              try {
                await apiRequest('/api/workforce/availability', { method: 'POST', body: { status: 'wfh' } });
                setTodayStatus('wfh');
                pushToast({ kind: 'success', title: 'Updated: Working from home' });
              } catch (err) {
                pushToast({ kind: 'error', title: 'Check-in failed', description: err instanceof Error ? err.message : undefined });
              } finally {
                setCheckingIn(false);
              }
            }}
            className={cn(secondaryBtnClass, todayStatus === 'wfh' && 'border-[var(--brand-primary)] text-[var(--brand-link)]')}
          >
            <Home className="h-3.5 w-3.5" />
            Working from home
          </button>
        </div>
      </div>

      {/* Leave Balances */}
      {balance && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {LEAVE_BUCKETS.map((b) => {
            const bucket = balance[b.key] || { total: 0, used: 0 };
            const remaining = Math.max(0, bucket.total - bucket.used);
            const pct = bucket.total > 0 ? Math.min(100, (bucket.used / bucket.total) * 100) : 0;
            return (
              <div key={b.key} className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800/80 dark:bg-panel">
                <p className="text-xs font-medium text-slate-500 dark:text-muted">{b.label} ({balance.year})</p>
                <p className="mt-1.5 font-display text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                  {remaining} <span className="text-xs font-normal text-muted">/ {bucket.total}d left</span>
                </p>
                <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <BrandProgressFill $percent={pct} className="h-full rounded-full" />
                </div>
                <p className="mt-1.5 font-mono text-[11px] tabular-nums text-muted">{bucket.used}d used</p>
              </div>
            );
          })}
        </div>
      )}

      {/* Request List */}
      <section>
        <h2 className="mb-3 font-display text-base font-semibold">Submitted requests ({combined.length})</h2>
        {loading ? (
          <SkeletonRows count={4} />
        ) : combined.length === 0 ? (
          <EmptyState title="No requests submitted yet" description="Use Request leave or Request WFH above to schedule upcoming time off or remote work." />
        ) : (
          <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-800/80 dark:border-slate-800/80 dark:bg-panel">
            {combined.map((item) => (
              <div key={item.id} className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium capitalize text-slate-900 dark:text-ivory">
                      {item.kind === 'leave' ? `${item.leaveType} leave` : 'Work from home'}
                    </span>
                    <span className="text-muted dark:text-slate-700">·</span>
                    <span className="font-mono text-xs tabular-nums text-slate-600 dark:text-muted">
                      {formatShortDate(item.startDate)} – {formatShortDate(item.endDate)} ({item.days}d)
                    </span>
                    <span className="text-muted dark:text-slate-700">·</span>
                    <StatusText status={item.status} />
                    {item.isSensitiveReason && (
                      <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-muted">
                        <Lock className="h-3 w-3" /> Sensitive
                      </span>
                    )}
                  </div>
                  {item.reason && <p className="mt-1 text-xs text-slate-600 dark:text-muted">{item.reason}</p>}
                  {item.decisionNote && (
                    <p className="mt-1 text-xs text-slate-500 dark:text-muted">
                      Reviewer note ({item.decidedByName || 'Manager'}): {item.decisionNote}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {item.attachmentId && (
                    <button
                      type="button"
                      onClick={() => void downloadAuthenticatedFile(`/api/files/${item.attachmentId}/download`, `attachment-${item.id}`)}
                      className={secondaryBtnClass}
                    >
                      <Paperclip className="h-3.5 w-3.5" />
                      Attachment
                    </button>
                  )}
                  {(item.status === 'pending' || item.status === 'clarification_requested') && (
                    <button type="button" onClick={() => void handleCancel(item)} className={secondaryBtnClass}>
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Approval History */}
      {history.length > 0 && (
        <section>
          <h2 className="mb-3 font-display text-base font-semibold">Approval timeline</h2>
          <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white text-xs dark:divide-slate-800/80 dark:border-slate-800/80 dark:bg-panel">
            {history.slice(0, 15).map((h) => (
              <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <p className="text-slate-700 dark:text-muted">
                  <span className="font-medium text-slate-900 dark:text-ivory">{h.actorName}</span> ·{' '}
                  <span className="uppercase">{h.requestType}</span> ·{' '}
                  <StatusText status={h.action} />
                  {h.note ? ` — ${h.note}` : ''}
                </p>
                <span className="font-mono text-[11px] text-muted">{formatShortDate(h.createdAt)}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Submit Modal */}
      <Modal
        open={Boolean(modalKind)}
        onClose={() => setModalKind(null)}
        title={modalKind === 'leave' ? 'Submit leave request' : 'Submit work-from-home request'}
        description={
          modalKind === 'leave'
            ? 'Overlapping approved leave dates and self-approval are blocked server-side.'
            : 'Approved WFH is tracked as planned remote work, not as an absence.'
        }
      >
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {modalKind === 'leave' && (
            <Field label="Leave type" htmlFor="lr-type">
              <select id="lr-type" value={leaveType} onChange={(e) => setLeaveType(e.target.value as typeof leaveType)} className={selectClass}>
                <option value="annual">Annual leave</option>
                <option value="sick">Sick leave</option>
                <option value="casual">Casual leave</option>
                <option value="emergency">Emergency leave</option>
                <option value="other">Other</option>
              </select>
            </Field>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Start date" htmlFor="lr-start">
              <input id="lr-start" type="date" required value={startDate} onChange={(e) => setStartDate(e.target.value)} className={inputClass} />
            </Field>
            <Field label="End date" htmlFor="lr-end">
              <input id="lr-end" type="date" required value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} className={inputClass} />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Duration" htmlFor="lr-dur">
              <select id="lr-dur" value={duration} onChange={(e) => setDuration(e.target.value as typeof duration)} className={selectClass}>
                <option value="full_day">Full day(s)</option>
                <option value="half_day_am">Half day (morning)</option>
                <option value="half_day_pm">Half day (afternoon)</option>
              </select>
            </Field>
            <Field label="Preferred approver" htmlFor="lr-approver">
              <select id="lr-approver" value={approverId} onChange={(e) => setApproverId(e.target.value)} className={selectClass}>
                <option value="">Any authorized manager</option>
                {approvers.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.roleName})
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Reason" htmlFor="lr-reason">
            <textarea id="lr-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className={inputClass} placeholder="Brief context for your approver..." />
          </Field>
          {modalKind === 'leave' && (
            <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-muted">
              <input type="checkbox" checked={isSensitiveReason} onChange={(e) => setIsSensitiveReason(e.target.checked)} className="mt-0.5" />
              <span>
                <span className="font-medium">Mark reason as sensitive</span> — hidden from managers and project screens unless the viewer holds <span className="font-mono">workforce.sensitive.view</span>.
              </span>
            </label>
          )}
          {can('files.upload') && (
            <Field label="Supporting document (optional)" hint="Stored privately in Supabase Storage (employee-attachments); accessible only to you and authorized reviewers.">
              <input type="file" onChange={(e) => setFile(e.target.files?.[0] || null)} className="block w-full text-xs text-slate-600 dark:text-muted" />
            </Field>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setModalKind(null)} className={secondaryBtnClass}>Cancel</button>
            <BrandPrimaryButton type="submit" disabled={submitting} className="rounded-md px-4 py-2 text-sm font-medium">
              {submitting ? 'Submitting…' : 'Submit request'}
            </BrandPrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
};

export const WorkforcePage: React.FC = () => {
  const { user, workspace, can } = useAuth();
  const { pushToast } = useToast();

  const [tab, setTab] = useState<'today' | 'pending' | 'upcoming' | 'calendar' | 'history'>('today');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState({
    totalScoped: 0,
    inOfficeToday: 0,
    onLeaveToday: 0,
    wfhToday: 0,
    noLeaveScheduled: 0,
    pendingLeave: 0,
    pendingWfh: 0,
  });
  const [availability, setAvailability] = useState<AvailabilityRow[]>([]);
  const [upcomingLeave, setUpcomingLeave] = useState<WorkforceRequestItem[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<WorkforceRequestItem[]>([]);
  const [wfhRequests, setWfhRequests] = useState<WorkforceRequestItem[]>([]);
  const [calendarEntries, setCalendarEntries] = useState<CalendarAvailabilityEntry[]>([]);
  const [calMonth, setCalMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [canSeeSensitive, setCanSeeSensitive] = useState(false);
  const [leavePolicy, setLeavePolicy] = useState<{ annual: number; sick: number; casual: number; emergency: number } | null>(null);

  const [decisionTarget, setDecisionTarget] = useState<{ item: WorkforceRequestItem; action: 'approved' | 'rejected' | 'clarification_requested' } | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [decisionBusy, setDecisionBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{
        summary: typeof summary;
        availability: AvailabilityRow[];
        upcomingLeave: WorkforceRequestItem[];
        leaveRequests: WorkforceRequestItem[];
        wfhRequests: WorkforceRequestItem[];
        calendarEntries?: CalendarAvailabilityEntry[];
        leavePolicy?: Record<string, number | undefined> | null;
        canSeeSensitive: boolean;
      }>('/api/workforce/dashboard');
      setSummary({
        totalScoped: res.summary?.totalScoped ?? 0,
        inOfficeToday: res.summary?.inOfficeToday ?? 0,
        onLeaveToday: res.summary?.onLeaveToday ?? 0,
        wfhToday: res.summary?.wfhToday ?? 0,
        noLeaveScheduled: res.summary?.noLeaveScheduled ?? 0,
        pendingLeave: res.summary?.pendingLeave ?? 0,
        pendingWfh: res.summary?.pendingWfh ?? 0,
      });
      setAvailability(res.availability || []);
      setUpcomingLeave(res.upcomingLeave || []);
      setLeaveRequests(res.leaveRequests || []);
      setWfhRequests(res.wfhRequests || []);
      setCalendarEntries(res.calendarEntries || []);
      setCanSeeSensitive(Boolean(res.canSeeSensitive));
      if (res.leavePolicy) {
        const p = res.leavePolicy;
        setLeavePolicy({
          annual: Number(p.annualDays ?? p.annual_days ?? p.annual ?? 0),
          sick: Number(p.sickDays ?? p.sick_days ?? p.sick ?? 0),
          casual: Number(p.casualDays ?? p.casual_days ?? p.casual ?? 0),
          emergency: Number(p.emergencyDays ?? p.emergency_days ?? p.emergency ?? 0),
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workforce dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const allRequests = useMemo(
    () => [...leaveRequests, ...wfhRequests].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [leaveRequests, wfhRequests]
  );
  const pendingRequests = useMemo(
    () => allRequests.filter((r) => r.status === 'pending' || r.status === 'clarification_requested'),
    [allRequests]
  );

  const handleDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!decisionTarget) return;
    setDecisionBusy(true);
    try {
      await apiRequest(`/api/workforce/${decisionTarget.item.kind}/${decisionTarget.item.id}/decision`, {
        method: 'POST',
        body: { action: decisionTarget.action, note: decisionNote.trim() },
      });
      pushToast({ kind: 'success', title: `Request ${decisionTarget.action.replace('_', ' ')}` });
      setDecisionTarget(null);
      setDecisionNote('');
      await load();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Decision blocked', description: err instanceof Error ? err.message : undefined });
    } finally {
      setDecisionBusy(false);
    }
  };

  const renderRequestList = (items: WorkforceRequestItem[], emptyTitle: string) => {
    if (items.length === 0) return <EmptyState title={emptyTitle} description="No records match this view inside your authorized team scope." />;
    return (
      <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-800/80 dark:border-slate-800/80 dark:bg-panel">
        {items.map((item) => {
          const isOwn = item.userId === user?.id;
          const canApprove = item.kind === 'leave' ? can('leave.approve') : can('wfh.approve');
          const canReject = item.kind === 'leave' ? can('leave.reject') : can('wfh.reject');
          const actionable = !isOwn && (item.status === 'pending' || item.status === 'clarification_requested');
          return (
            <div key={item.id} className="flex flex-col justify-between gap-4 p-4 lg:flex-row lg:items-center">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium text-slate-900 dark:text-ivory">{item.userName}</span>
                  <span className="text-muted dark:text-slate-700">·</span>
                  <span className="capitalize text-slate-700 dark:text-muted">{item.kind === 'leave' ? `${item.leaveType} leave` : 'WFH'}</span>
                  <span className="text-muted dark:text-slate-700">·</span>
                  <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-muted">
                    {formatShortDate(item.startDate)} – {formatShortDate(item.endDate)} ({item.days}d)
                  </span>
                  <span className="text-muted dark:text-slate-700">·</span>
                  <StatusText status={item.status} />
                </div>
                {item.reason && (
                  <p className={cn('text-xs', item.reasonRedacted ? 'italic text-muted' : 'text-slate-600 dark:text-muted')}>
                    {item.reasonRedacted && <Lock className="mr-1 inline h-3 w-3" />}
                    {item.reason}
                  </p>
                )}
                {item.decidedByName && (
                  <p className="text-[11px] text-muted">
                    Decided by {item.decidedByName}{item.decisionNote ? ` · ${item.decisionNote}` : ''}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {item.attachmentId && (
                  <button
                    type="button"
                    onClick={() => void downloadAuthenticatedFile(`/api/files/${item.attachmentId}/download`, `${item.kind}-${item.id}`)}
                    className={secondaryBtnClass}
                  >
                    <Paperclip className="h-3.5 w-3.5" />
                    Document
                  </button>
                )}
                {isOwn && (item.status === 'pending' || item.status === 'clarification_requested') && (
                  <span className="text-xs text-muted">Self-approval blocked</span>
                )}
                {actionable && canApprove && (
                  <button
                    type="button"
                    onClick={() => setDecisionTarget({ item, action: 'approved' })}
                    className={cn(secondaryBtnClass, 'text-emerald-700 dark:text-emerald-400')}
                  >
                    <Check className="h-3.5 w-3.5" />
                    Approve
                  </button>
                )}
                {actionable && canReject && (
                  <>
                    <button
                      type="button"
                      onClick={() => setDecisionTarget({ item, action: 'clarification_requested' })}
                      className={secondaryBtnClass}
                    >
                      <HelpCircle className="h-3.5 w-3.5" />
                      Clarify
                    </button>
                    <button
                      type="button"
                      onClick={() => setDecisionTarget({ item, action: 'rejected' })}
                      className={dangerBtnClass}
                    >
                      <X className="h-3.5 w-3.5" />
                      Reject
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Workforce management"
        description="Restricted to authorized roles such as Company Admins and Managers. Displays live planned availability, daily check-ins, and leave or WFH approvals inside your workspace scope."
        actions={
          can('workforce.reports.export') && (
            <button
              type="button"
              onClick={() => void downloadAuthenticatedFile('/api/workforce/export', 'workforce-report.csv')}
              className={secondaryBtnClass}
            >
              <Download className="h-4 w-4" />
              Export CSV
            </button>
          )
        }
      />

      {/* Explicit honesty notice: planned availability !== verified office attendance */}
      <div className="flex items-start gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-panel dark:text-muted">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--brand-link)]" />
        <p>
          <span className="font-medium text-slate-900 dark:text-ivory">Planned availability is separate from verified attendance.</span>{' '}
          Absence of an approved leave request indicates “No leave scheduled,” not verified in-office presence. Approved WFH is treated as available remote work, not absence.
          {!canSeeSensitive && ' Sensitive leave reasons and supporting documents remain redacted for your role.'}
        </p>
      </div>

      {error && <ErrorState message={error} onRetry={() => void load()} />}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
        {[
          { label: 'In scope', value: summary.totalScoped },
          { label: 'In office today', value: summary.inOfficeToday },
          { label: 'Planned WFH', value: summary.wfhToday },
          { label: 'On leave today', value: summary.onLeaveToday },
          { label: 'No leave scheduled', value: summary.noLeaveScheduled },
          { label: 'Pending leave', value: summary.pendingLeave },
          { label: 'Pending WFH', value: summary.pendingWfh },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-800/80 dark:bg-panel">
            <p className="text-xs text-slate-500 dark:text-muted">{s.label}</p>
            <p className="mt-1 font-display text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-50">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Leave Policy Summary */}
      {leavePolicy && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs dark:border-slate-800/80 dark:bg-panel">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-slate-600 dark:text-muted">
            <span className="font-semibold text-slate-900 dark:text-ivory">Annual leave policy</span>
            <span>Annual: <strong className="font-mono tabular-nums">{leavePolicy.annual}d</strong></span>
            <span>Sick: <strong className="font-mono tabular-nums">{leavePolicy.sick}d</strong></span>
            <span>Casual: <strong className="font-mono tabular-nums">{leavePolicy.casual}d</strong></span>
            <span>Emergency: <strong className="font-mono tabular-nums">{leavePolicy.emergency}d</strong></span>
          </div>
          {can('settings.manage') && workspace?.slug && (
            <Link to={`/t/${workspace.slug}/settings`} className="font-medium text-[var(--brand-link)] hover:underline">
              Configure in settings
            </Link>
          )}
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-6 border-b border-slate-200 text-sm dark:border-slate-800">
        {[
          { id: 'today', label: `Availability today (${availability.length})` },
          { id: 'pending', label: `Pending approvals (${pendingRequests.length})` },
          { id: 'upcoming', label: `Upcoming leave (${upcomingLeave.length})` },
          { id: 'calendar', label: 'Team calendar' },
          { id: 'history', label: `All history (${allRequests.length})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as typeof tab)}
            className={cn(
              '-mb-px border-b-2 pb-2.5 font-medium transition-colors',
              tab === t.id
                ? 'border-[var(--brand-primary)] text-slate-900 dark:text-slate-50'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-muted dark:hover:text-ivory'
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <SkeletonRows count={5} />
      ) : tab === 'today' ? (
        availability.length === 0 ? (
          <EmptyState title="No team members in scope" description="Ask a Company Admin to assign managed teams to your profile." />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead className="border-b border-slate-200 text-xs font-medium text-slate-500 dark:border-slate-800 dark:text-muted">
                <tr>
                  <th className="px-4 py-3">Employee</th>
                  <th className="px-4 py-3">Teams</th>
                  <th className="px-4 py-3">Planned status</th>
                  <th className="px-4 py-3">Open tasks</th>
                  <th className="px-4 py-3">Through</th>
                  <th className="px-4 py-3">Verification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {availability.map((row) => (
                  <tr key={row.userId}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={row.name} src={row.avatarUrl} size="sm" />
                        <div>
                          <p className="font-medium text-slate-900 dark:text-ivory">{row.name}</p>
                          <p className="text-xs text-slate-500">{row.designation || '—'}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-muted">{row.teams.length ? row.teams.join(' · ') : '—'}</td>
                    <td className="px-4 py-3">
                      <StatusText
                        status={row.plannedState === 'on_leave' ? 'pending' : row.plannedState === 'wfh' || row.plannedState === 'in_office' ? 'active' : 'neutral'}
                        label={row.plannedLabel}
                      />
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-600 dark:text-muted">{row.openTasks ?? 0}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-500">{row.until ? formatShortDate(row.until) : '—'}</td>
                    <td className="px-4 py-3 text-xs text-muted">{row.attendanceVerification}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : tab === 'pending' ? (
        renderRequestList(pendingRequests, 'No pending requests')
      ) : tab === 'upcoming' ? (
        renderRequestList(upcomingLeave, 'No upcoming approved leave')
      ) : tab === 'calendar' ? (
        (() => {
          const y = calMonth.getFullYear();
          const m = calMonth.getMonth();
          const firstDay = new Date(y, m, 1).getDay();
          const daysInMonth = new Date(y, m + 1, 0).getDate();
          const cells = Array.from({ length: firstDay + daysInMonth }, (_, idx) => (idx < firstDay ? null : idx - firstDay + 1));
          return (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-slate-500" />
                  <h2 className="font-display text-sm font-semibold">
                    {calMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
                  </h2>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-emerald-600 dark:text-emerald-400">■ In office</span>
                  <span className="text-bronze dark:text-champagne">■ WFH</span>
                  <span className="text-amber-600 dark:text-amber-400">■ On leave</span>
                  <button type="button" onClick={() => setCalMonth(new Date(y, m - 1, 1))} className={secondaryBtnClass} aria-label="Previous month">
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" onClick={() => setCalMonth(new Date(y, m + 1, 1))} className={secondaryBtnClass} aria-label="Next month">
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-7 overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                  <div key={d} className="border-b border-r border-slate-200 px-2.5 py-2 text-xs font-medium text-slate-500 last:border-r-0 dark:border-slate-800">
                    {d}
                  </div>
                ))}
                {cells.map((day, idx) => {
                  const key = day ? `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}` : '';
                  const entries = day ? calendarEntries.filter((e) => (e.date || '').slice(0, 10) === key) : [];
                  return (
                    <div key={idx} className="min-h-[96px] border-b border-r border-slate-200 p-2 last:border-r-0 dark:border-slate-800/80">
                      {day && (
                        <>
                          <p className="font-mono text-xs tabular-nums text-slate-500">{day}</p>
                          <div className="mt-1 space-y-1">
                            {entries.slice(0, 4).map((e, i) => (
                              <p
                                key={`${key}-${i}`}
                                title={`${e.employeeName} — ${e.status.replace(/_/g, ' ')}`}
                                className={cn(
                                  'truncate rounded px-1.5 py-0.5 text-[10px] font-medium',
                                  e.status === 'on_leave' || e.status === 'out_of_office'
                                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                    : e.status === 'wfh'
                                      ? 'bg-champagne/15 text-bronze dark:text-champagne'
                                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                )}
                              >
                                {e.employeeName}
                              </p>
                            ))}
                            {entries.length > 4 && <p className="text-[10px] text-muted">+{entries.length - 4} more</p>}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()
      ) : (
        renderRequestList(allRequests, 'No request history yet')
      )}

      <Modal
        open={Boolean(decisionTarget)}
        onClose={() => setDecisionTarget(null)}
        title={
          decisionTarget?.action === 'approved'
            ? 'Approve request'
            : decisionTarget?.action === 'rejected'
              ? 'Reject request'
              : 'Request clarification'
        }
        description={
          decisionTarget
            ? `${decisionTarget.item.userName} · ${decisionTarget.item.kind.toUpperCase()} (${formatShortDate(decisionTarget.item.startDate)} – ${formatShortDate(decisionTarget.item.endDate)})`
            : undefined
        }
      >
        <form onSubmit={(e) => void handleDecision(e)} className="space-y-4">
          <Field label="Reviewer note (optional)" htmlFor="dec-note">
            <textarea id="dec-note" rows={3} value={decisionNote} onChange={(e) => setDecisionNote(e.target.value)} className={inputClass} placeholder="Add context or follow-up question..." />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setDecisionTarget(null)} className={secondaryBtnClass}>Cancel</button>
            <button
              type="submit"
              disabled={decisionBusy}
              className={decisionTarget?.action === 'rejected' ? dangerBtnClass : secondaryBtnClass}
            >
              {decisionBusy ? 'Saving…' : 'Confirm decision'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
