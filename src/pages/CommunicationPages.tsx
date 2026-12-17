import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Archive,
  Bell,
  BellOff,
  CheckSquare,
  Compass,
  Download,
  Edit3,
  Hash,
  Lock,
  LogOut,
  MessageSquareReply,
  Paperclip,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Send,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  Avatar,
  cn,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  formatBytes,
  formatTime,
  inputClass,
  Modal,
  PageHeader,
  secondaryBtnClass,
  selectClass,
} from '../components/ui.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useSocket } from '../context/SocketContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { apiRequest, downloadAuthenticatedFile } from '../services/api.ts';
import { BrandPrimaryButton } from '../themes/BrandTheme.tsx';

interface AttachmentItem {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  isImage?: boolean;
  previewUrl?: string;
}

interface ChannelItem {
  id: string;
  name: string;
  slug: string;
  description: string;
  type: 'public' | 'private' | 'department' | 'team';
  isArchived: boolean;
  isDefault: boolean;
  isMember?: boolean;
  isMuted?: boolean;
  memberIds: string[];
  memberCount: number;
  unreadCount: number;
}

interface MessageItem {
  id: string;
  channelId?: string;
  dmId?: string;
  parentMessageId?: string | null;
  authorId: string;
  authorName: string;
  authorAvatar?: string;
  content: string;
  reactions: { emoji: string; userIds: string[] }[];
  attachments?: AttachmentItem[];
  isPinned?: boolean;
  isEdited?: boolean;
  isDeleted?: boolean;
  replyCount?: number;
  convertedTaskId?: string | null;
  readByCount?: number;
  createdAt: string;
}

const QUICK_EMOJIS = ['👍', '🚀', '✅', '👀', '❤️'];

function renderMessageText(text: string): React.ReactNode {
  const parts = text.split(/(@[A-Za-z0-9._-]+)/g);
  return parts.map((part, i) =>
    part.startsWith('@') && part.length > 1 ? (
      <span key={i} className="rounded bg-[var(--brand-primary)]/15 px-1 font-medium text-[var(--brand-link)]">
        {part}
      </span>
    ) : (
      <React.Fragment key={i}>{part}</React.Fragment>
    )
  );
}

function renderAttachments(attachments?: AttachmentItem[]): React.ReactNode {
  if (!attachments || attachments.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {attachments.map((att) => (
        <div key={att.id} className="max-w-xs overflow-hidden rounded-md border border-slate-200 bg-slate-50/70 dark:border-slate-700/80 dark:bg-ink">
          {att.isImage && att.previewUrl && (
            <img src={att.previewUrl} alt={att.originalName} className="max-h-48 w-full object-contain bg-slate-950/10" />
          )}
          <button
            type="button"
            onClick={() => void downloadAuthenticatedFile(`/api/files/${att.id}/download`, att.originalName)}
            className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-ivory dark:hover:bg-slate-800/70"
          >
            <Paperclip className="h-3 w-3 shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate font-medium">{att.originalName}</span>
            <span className="shrink-0 font-mono text-[10px] text-muted">{formatBytes(att.size)}</span>
            <Download className="h-3 w-3 shrink-0 text-muted" />
          </button>
        </div>
      ))}
    </div>
  );
}

export const ChannelsPage: React.FC = () => {
  const { channelId } = useParams<{ channelId?: string }>();
  const navigate = useNavigate();
  const { user, workspace, can } = useAuth();
  const { socket } = useSocket();
  const { pushToast } = useToast();
  const base = `/t/${workspace?.slug || ''}`;

  const [channels, setChannels] = useState<ChannelItem[]>([]);
  const [channelQuery, setChannelQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);

  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [employees, setEmployees] = useState<{ id: string; name: string }[]>([]);
  const [projects, setProjects] = useState<{ id: string; name: string; key: string }[]>([]);
  const [draft, setDraft] = useState('');
  const [pickedMentionIds, setPickedMentionIds] = useState<string[]>([]);
  const [pendingAttachments, setPendingAttachments] = useState<AttachmentItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [search, setSearch] = useState('');
  const [showPinned, setShowPinned] = useState(false);
  const [typingUsers, setTypingUsers] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Thread right panel
  const [threadParent, setThreadParent] = useState<MessageItem | null>(null);
  const [threadReplies, setThreadReplies] = useState<MessageItem[]>([]);
  const [threadDraft, setThreadDraft] = useState('');
  const [threadAttachments, setThreadAttachments] = useState<AttachmentItem[]>([]);
  const [threadUploading, setThreadUploading] = useState(false);

  // Edit / Create / Convert / Members modals & ConfirmDialog
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [newChannel, setNewChannel] = useState({ name: '', description: '', type: 'public' as ChannelItem['type'], memberIds: [] as string[] });
  const [editChannelOpen, setEditChannelOpen] = useState(false);
  const [editChannelForm, setEditChannelForm] = useState({ name: '', description: '' });
  const [editChannelBusy, setEditChannelBusy] = useState(false);
  const [convertMsg, setConvertMsg] = useState<MessageItem | null>(null);
  const [convertProjectId, setConvertProjectId] = useState('');
  const [convertTitle, setConvertTitle] = useState('');
  const [membersOpen, setMembersOpen] = useState(false);
  const [manageMemberIds, setManageMemberIds] = useState<string[]>([]);
  const [savingMembers, setSavingMembers] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    null | { kind: 'delete_msg'; id: string } | { kind: 'leave' } | { kind: 'archive' } | { kind: 'delete_channel' }
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const endRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const threadFileInputRef = useRef<HTMLInputElement | null>(null);

  const visibleChannels = channels.filter((c) => {
    const matchesArchive = showArchived ? c.isArchived : !c.isArchived;
    const matchesJoin = showArchived || c.isMember !== false || c.id === channelId;
    const q = channelQuery.trim().toLowerCase();
    const matchesQ = !q || c.name.toLowerCase().includes(q) || (c.description || '').toLowerCase().includes(q);
    return matchesArchive && matchesJoin && matchesQ;
  });
  const joinablePublicChannels = channels.filter((c) => !c.isArchived && c.type === 'public' && c.isMember === false);
  const activeChannel = channels.find((c) => c.id === channelId) || visibleChannels[0] || channels[0] || null;

  const loadChannels = useCallback(async () => {
    try {
      const res = await apiRequest<{ channels: ChannelItem[] }>(`/api/chat/channels${showArchived ? '?archived=true' : ''}`);
      const list = res.channels || [];
      setChannels(list);
      if (!channelId && !showArchived && list.length > 0) {
        const joined = list.filter((c) => !c.isArchived && c.isMember !== false);
        const pool = joined.length > 0 ? joined : list;
        const preferred = pool.find((c) => c.name.toLowerCase() === 'general') || pool[0];
        navigate(`${base}/channels/${preferred.id}`, { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load channels.');
    } finally {
      setLoading(false);
    }
  }, [channelId, showArchived, navigate, base]);

  useEffect(() => {
    void loadChannels();
    if (can('users.view')) {
      apiRequest<{ employees: { id: string; name: string }[] }>('/api/users/employees')
        .then((r) => setEmployees(r.employees || []))
        .catch(() => {});
    }
    if (can('projects.view')) {
      apiRequest<{ projects: { id: string; name: string; key: string }[] }>('/api/projects')
        .then((r) => {
          setProjects(r.projects || []);
          if (r.projects?.[0]) setConvertProjectId((prev) => prev || r.projects[0].id);
        })
        .catch(() => {});
    }
  }, [loadChannels, can]);

  const loadMessages = useCallback(async (cid: string, q = '') => {
    try {
      const res = await apiRequest<{ messages: MessageItem[]; hasMore?: boolean }>(
        `/api/chat/channels/${cid}/messages${q ? `?q=${encodeURIComponent(q)}` : ''}`
      );
      setMessages(res.messages || []);
      setHasMore(Boolean(res.hasMore));
      await apiRequest(`/api/chat/channels/${cid}/read`, { method: 'POST' }).catch(() => {});
      setChannels((prev) => prev.map((c) => (c.id === cid ? { ...c, unreadCount: 0 } : c)));
      setTimeout(() => endRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load messages.');
    }
  }, []);

  const loadEarlierMessages = async () => {
    if (!activeChannel || messages.length === 0 || loadingMore) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({ before: messages[0].createdAt });
      if (search) params.set('q', search);
      const res = await apiRequest<{ messages: MessageItem[]; hasMore?: boolean }>(
        `/api/chat/channels/${activeChannel.id}/messages?${params.toString()}`
      );
      const older = res.messages || [];
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        return [...older.filter((m) => !seen.has(m.id)), ...prev];
      });
      setHasMore(Boolean(res.hasMore));
    } catch (err) {
      pushToast({ kind: 'error', title: 'Could not load earlier messages', description: err instanceof Error ? err.message : undefined });
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (!activeChannel) return;
    setThreadParent(null);
    setThreadAttachments([]);
    setPendingAttachments([]);
    setPickedMentionIds([]);
    setTypingUsers({});
    void loadMessages(activeChannel.id, search);
  }, [activeChannel?.id, search, loadMessages]);

  // Supabase Realtime room subscription (idempotent handlers)
  useEffect(() => {
    if (!socket || !activeChannel) return;
    const cid = activeChannel.id;
    socket.emit('channel:join', { channelId: cid });

    const onCreated = (msg: MessageItem) => {
      if (msg.channelId !== cid) return;
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
      setTimeout(() => endRef.current?.scrollIntoView({ behavior: 'smooth' }), 40);
    };
    const onUpdated = (msg: MessageItem) => {
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, ...msg } : m)));
      setThreadReplies((prev) => prev.map((m) => (m.id === msg.id ? { ...m, ...msg } : m)));
    };
    const onDeleted = (p: { id: string }) => {
      setMessages((prev) => prev.map((m) => (m.id === p.id ? { ...m, isDeleted: true, content: 'This message was deleted.' } : m)));
    };
    const onReacted = (p: { id?: string; messageId?: string; reactions?: MessageItem['reactions']; reload?: boolean }) => {
      if (p.reactions && (p.id || p.messageId)) {
        const targetId = p.id || p.messageId;
        setMessages((prev) => prev.map((m) => (m.id === targetId ? { ...m, reactions: p.reactions! } : m)));
      } else {
        void apiRequest<{ messages: MessageItem[] }>(`/api/chat/channels/${cid}/messages`)
          .then((r) => setMessages(r.messages || []))
          .catch(() => {});
      }
    };
    const onThreadReply = (reply: MessageItem) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === reply.parentMessageId ? { ...m, replyCount: (m.replyCount || 0) + 1 } : m))
      );
      setThreadParent((cur) => {
        if (cur && cur.id === reply.parentMessageId) {
          setThreadReplies((prev) => (prev.some((r) => r.id === reply.id) ? prev : [...prev, reply]));
        }
        return cur;
      });
    };
    const onTyping = (p: { id: string; userId: string; userName: string; typing: boolean }) => {
      if (p.id !== cid || p.userId === user?.id) return;
      setTypingUsers((prev) => {
        const next = { ...prev };
        if (p.typing) next[p.userId] = p.userName;
        else delete next[p.userId];
        return next;
      });
    };

    socket.on('message:created', onCreated);
    socket.on('message:updated', onUpdated);
    socket.on('message:deleted', onDeleted);
    socket.on('message:reacted', onReacted);
    socket.on('thread:reply', onThreadReply);
    socket.on('typing:update', onTyping);
    return () => {
      socket.emit('channel:leave', { channelId: cid });
      socket.off('message:created', onCreated);
      socket.off('message:updated', onUpdated);
      socket.off('message:deleted', onDeleted);
      socket.off('message:reacted', onReacted);
      socket.off('thread:reply', onThreadReply);
      socket.off('typing:update', onTyping);
    };
  }, [socket, activeChannel?.id, user?.id]);

  const uploadChannelFile = async (e: React.ChangeEvent<HTMLInputElement>, target: 'channel' | 'thread') => {
    const file = e.target.files?.[0];
    if (!file || !activeChannel) return;
    if (target === 'channel') setUploading(true);
    else setThreadUploading(true);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('scopeType', 'channel');
    fd.append('channelId', activeChannel.id);
    try {
      const res = await apiRequest<{ file: AttachmentItem }>('/api/files/upload', { method: 'POST', body: fd });
      if (target === 'channel') setPendingAttachments((prev) => [...prev, res.file]);
      else setThreadAttachments((prev) => [...prev, res.file]);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Attachment upload failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      if (target === 'channel') setUploading(false);
      else setThreadUploading(false);
      e.target.value = '';
    }
  };

  const mentionMatch = draft.match(/(^|\s)@([a-zA-Z0-9._-]*)$/);
  const mentionTerm = mentionMatch ? mentionMatch[2].toLowerCase() : null;
  const mentionSuggestions =
    mentionTerm !== null
      ? [
          ...('channel'.startsWith(mentionTerm) ? [{ id: '__channel__', label: '@channel', hint: 'Notify everyone here', insert: '@channel ' }] : []),
          ...employees
            .filter((emp) => emp.id !== user?.id && emp.name.toLowerCase().includes(mentionTerm))
            .slice(0, 6)
            .map((emp) => ({
              id: emp.id,
              label: emp.name,
              hint: `@${emp.name.split(' ')[0]}`,
              insert: `@${emp.name.split(' ')[0]} `,
            })),
        ]
      : [];

  const pickMention = (opt: { id: string; insert: string }) => {
    setDraft((prev) => prev.replace(/(^|\s)@[a-zA-Z0-9._-]*$/, `$1${opt.insert}`));
    if (opt.id !== '__channel__') {
      setPickedMentionIds((prev) => (prev.includes(opt.id) ? prev : [...prev, opt.id]));
    }
  };

  const sendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChannel || (!draft.trim() && pendingAttachments.length === 0)) return;
    const content = draft.trim();
    const attachments = pendingAttachments;
    const picked = pickedMentionIds;
    setDraft('');
    setPendingAttachments([]);
    setPickedMentionIds([]);
    socket?.emit('typing:stop', { scope: 'channel', id: activeChannel.id });
    try {
      const notifyChannel = /(^|\s)@channel(\s|$)/i.test(content);
      const matchedIds = employees
        .filter((emp) => emp.id !== user?.id && content.toLowerCase().includes(`@${emp.name.split(' ')[0].toLowerCase()}`))
        .map((emp) => emp.id);
      const mentionedProfileIds = Array.from(new Set([...picked, ...matchedIds]));
      const res = await apiRequest<{ message: MessageItem }>(`/api/chat/channels/${activeChannel.id}/messages`, {
        method: 'POST',
        body: {
          content,
          mentionedProfileIds,
          notifyChannel,
          attachmentIds: attachments.map((a) => a.id),
        },
      });
      setMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
      setTimeout(() => endRef.current?.scrollIntoView({ behavior: 'smooth' }), 40);
    } catch (err) {
      setDraft(content);
      setPendingAttachments(attachments);
      setPickedMentionIds(picked);
      pushToast({ kind: 'error', title: 'Could not send message', description: err instanceof Error ? err.message : undefined });
    }
  };

  const openThread = async (msg: MessageItem) => {
    setThreadParent(msg);
    setThreadAttachments([]);
    try {
      const res = await apiRequest<{ replies: MessageItem[] }>(`/api/chat/messages/${msg.id}/thread`);
      setThreadReplies(res.replies || []);
    } catch {
      setThreadReplies([]);
    }
  };

  const sendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChannel || !threadParent || (!threadDraft.trim() && threadAttachments.length === 0)) return;
    const content = threadDraft.trim();
    const attachments = threadAttachments;
    setThreadDraft('');
    setThreadAttachments([]);
    try {
      const res = await apiRequest<{ message: MessageItem }>(`/api/chat/channels/${activeChannel.id}/messages`, {
        method: 'POST',
        body: {
          content,
          parentMessageId: threadParent.id,
          attachmentIds: attachments.map((a) => a.id),
        },
      });
      setThreadReplies((prev) => (prev.some((r) => r.id === res.message.id) ? prev : [...prev, res.message]));
      setMessages((prev) =>
        prev.map((m) => (m.id === threadParent.id ? { ...m, replyCount: (m.replyCount || 0) + 1 } : m))
      );
    } catch (err) {
      setThreadDraft(content);
      setThreadAttachments(attachments);
      pushToast({ kind: 'error', title: 'Reply failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const toggleReaction = async (msgId: string, emoji: string) => {
    try {
      const res = await apiRequest<{ reactions: MessageItem['reactions'] }>(`/api/chat/messages/${msgId}/react`, {
        method: 'POST',
        body: { emoji },
      });
      setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, reactions: res.reactions } : m)));
    } catch (err) {
      pushToast({ kind: 'error', title: 'Reaction unavailable', description: err instanceof Error ? err.message : undefined });
    }
  };

  const saveEdit = async (msgId: string) => {
    if (!editingText.trim()) return;
    try {
      const res = await apiRequest<{ message: Partial<MessageItem> }>(`/api/chat/messages/${msgId}`, {
        method: 'PATCH',
        body: { content: editingText.trim() },
      });
      setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, ...res.message } : m)));
      setEditingId(null);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Edit failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const togglePin = async (msgId: string) => {
    try {
      const res = await apiRequest<{ isPinned: boolean }>(`/api/chat/messages/${msgId}/pin`, { method: 'POST' });
      setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, isPinned: res.isPinned } : m)));
    } catch (err) {
      pushToast({ kind: 'error', title: 'Pin failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const createChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ channel: ChannelItem }>('/api/chat/channels', { method: 'POST', body: newChannel });
      setChannels((prev) => [...prev, res.channel]);
      setCreateOpen(false);
      setNewChannel({ name: '', description: '', type: 'public', memberIds: [] });
      navigate(`${base}/channels/${res.channel.id}`);
      pushToast({ kind: 'success', title: `Channel #${res.channel.name} created` });
    } catch (err) {
      pushToast({ kind: 'error', title: 'Could not create channel', description: err instanceof Error ? err.message : undefined });
    }
  };

  const handleConvert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!convertMsg || !convertProjectId) return;
    try {
      const res = await apiRequest<{ task: { id: string; key: string } }>(`/api/chat/messages/${convertMsg.id}/convert-to-task`, {
        method: 'POST',
        body: { projectId: convertProjectId, title: convertTitle || convertMsg.content.slice(0, 120) },
      });
      setMessages((prev) => prev.map((m) => (m.id === convertMsg.id ? { ...m, convertedTaskId: res.task.id } : m)));
      setConvertMsg(null);
      pushToast({ kind: 'success', title: `Created task ${res.task.key}` });
    } catch (err) {
      pushToast({ kind: 'error', title: 'Conversion failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const toggleMute = async () => {
    if (!activeChannel) return;
    const nextMuted = !activeChannel.isMuted;
    try {
      await apiRequest(`/api/chat/channels/${activeChannel.id}/mute`, { method: 'POST', body: { muted: nextMuted } });
      setChannels((prev) => prev.map((c) => (c.id === activeChannel.id ? { ...c, isMuted: nextMuted } : c)));
      pushToast({ kind: 'info', title: nextMuted ? `Muted #${activeChannel.name}` : `Unmuted #${activeChannel.name}` });
    } catch (err) {
      pushToast({ kind: 'error', title: 'Mute toggle failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const joinChannel = async (cid: string, name?: string) => {
    try {
      await apiRequest(`/api/chat/channels/${cid}/join`, { method: 'POST' });
      pushToast({ kind: 'success', title: `Joined #${name || 'channel'}` });
      setBrowseOpen(false);
      await loadChannels();
      navigate(`${base}/channels/${cid}`);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Could not join channel', description: err instanceof Error ? err.message : undefined });
    }
  };

  const saveChannelEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChannel) return;
    setEditChannelBusy(true);
    try {
      await apiRequest(`/api/chat/channels/${activeChannel.id}`, {
        method: 'PATCH',
        body: { name: editChannelForm.name.trim(), description: editChannelForm.description.trim() },
      });
      pushToast({ kind: 'success', title: 'Channel updated' });
      setEditChannelOpen(false);
      await loadChannels();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Update failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setEditChannelBusy(false);
    }
  };

  const saveChannelMembers = async () => {
    if (!activeChannel) return;
    setSavingMembers(true);
    try {
      await apiRequest(`/api/chat/channels/${activeChannel.id}`, {
        method: 'PATCH',
        body: { memberIds: manageMemberIds },
      });
      pushToast({ kind: 'success', title: 'Channel members updated' });
      setMembersOpen(false);
      await loadChannels();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Could not update members', description: err instanceof Error ? err.message : undefined });
    } finally {
      setSavingMembers(false);
    }
  };

  const restoreChannel = async () => {
    if (!activeChannel) return;
    try {
      await apiRequest(`/api/chat/channels/${activeChannel.id}`, { method: 'PATCH', body: { isArchived: false } });
      pushToast({ kind: 'success', title: `Restored #${activeChannel.name}` });
      await loadChannels();
    } catch (err) {
      pushToast({ kind: 'error', title: 'Restore failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const runConfirmAction = async () => {
    if (!confirmAction) return;
    setConfirmBusy(true);
    try {
      if (confirmAction.kind === 'delete_msg') {
        await apiRequest(`/api/chat/messages/${confirmAction.id}`, { method: 'DELETE' });
        setMessages((prev) => prev.map((m) => (m.id === confirmAction.id ? { ...m, isDeleted: true, content: 'This message was deleted.', attachments: [] } : m)));
      } else if (confirmAction.kind === 'leave' && activeChannel) {
        await apiRequest(`/api/chat/channels/${activeChannel.id}/leave`, { method: 'POST' });
        pushToast({ kind: 'info', title: `Left #${activeChannel.name}` });
        navigate(`${base}/channels`, { replace: true });
        await loadChannels();
      } else if (confirmAction.kind === 'archive' && activeChannel) {
        await apiRequest(`/api/chat/channels/${activeChannel.id}`, { method: 'PATCH', body: { isArchived: true } });
        pushToast({ kind: 'info', title: `Archived #${activeChannel.name}` });
        navigate(`${base}/channels`, { replace: true });
        await loadChannels();
      } else if (confirmAction.kind === 'delete_channel' && activeChannel) {
        await apiRequest(`/api/chat/channels/${activeChannel.id}`, { method: 'DELETE' });
        pushToast({ kind: 'info', title: `Deleted #${activeChannel.name}` });
        navigate(`${base}/channels`, { replace: true });
        await loadChannels();
      }
      setConfirmAction(null);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Action failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setConfirmBusy(false);
    }
  };

  const displayedMessages = showPinned ? messages.filter((m) => m.isPinned) : messages;
  const typingNames = Object.values(typingUsers);

  return (
    <div className="flex h-[calc(100vh-6.2rem)] overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
      {/* Channel List */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 md:flex dark:border-slate-800/80">
        <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-3 dark:border-slate-800/80">
          <h1 className="font-display text-sm font-semibold">Channels</h1>
          <div className="flex items-center gap-0.5">
            {!showArchived && (
              <button
                type="button"
                onClick={() => setBrowseOpen(true)}
                aria-label="Browse public channels"
                title="Browse public channels"
                className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-ivory"
              >
                <Compass className="h-4 w-4" />
              </button>
            )}
            {can('channels.manage') && (
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                aria-label={showArchived ? 'Show active channels' : 'Show archived channels'}
                title={showArchived ? 'Showing archived' : 'View archived'}
                className={cn(
                  'rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800',
                  showArchived ? 'text-[var(--brand-link)]' : 'text-slate-500 hover:text-slate-900 dark:hover:text-ivory'
                )}
              >
                <Archive className="h-4 w-4" />
              </button>
            )}
            {can('channels.create') && (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                aria-label="Create channel"
                title="Create channel"
                className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-ivory"
              >
                <Plus className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
        <div className="border-b border-slate-100 px-2.5 py-2 dark:border-slate-800/60">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-muted" />
            <input
              type="search"
              value={channelQuery}
              onChange={(e) => setChannelQuery(e.target.value)}
              placeholder={showArchived ? 'Filter archived…' : 'Filter channels…'}
              className="w-full rounded-md border border-slate-200 bg-slate-50 py-1 pl-7 pr-2 text-xs dark:border-slate-800 dark:bg-ink"
            />
          </div>
          {showArchived && <p className="mt-1 text-[10px] font-medium text-amber-600 dark:text-amber-400">Viewing archived channels</p>}
        </div>
        <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
          {visibleChannels.map((ch) => (
            <button
              key={ch.id}
              type="button"
              onClick={() => navigate(`${base}/channels/${ch.id}`)}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors',
                activeChannel?.id === ch.id
                  ? 'bg-slate-100 text-slate-900 dark:bg-white/10 dark:text-ivory'
                  : 'text-slate-600 hover:bg-slate-50 dark:text-muted dark:hover:bg-white/5 dark:hover:text-ivory'
              )}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {ch.type === 'private' ? <Lock className="h-3.5 w-3.5 shrink-0" /> : <Hash className="h-3.5 w-3.5 shrink-0" />}
                <span className="truncate">{ch.name}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {ch.isMuted && <BellOff className="h-3 w-3 text-muted" aria-label="Muted" />}
                {!ch.isMuted && ch.unreadCount > 0 && <span className="font-mono text-[11px] font-semibold text-[var(--brand-link)]">{ch.unreadCount}</span>}
              </span>
            </button>
          ))}
          {visibleChannels.length === 0 && !loading && (
            <p className="px-2 py-4 text-center text-xs text-slate-500">
              {showArchived ? 'No archived channels.' : 'No matching channels.'}
            </p>
          )}
        </div>
      </aside>

      {/* Main Message Stream */}
      <div className="flex min-w-0 flex-1 flex-col">
        {error && <div className="p-3"><ErrorState message={error} /></div>}
        {activeChannel ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3 dark:border-slate-800/80">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  {activeChannel.type === 'private' ? <Lock className="h-4 w-4 text-muted" /> : <Hash className="h-4 w-4 text-muted" />}
                  <h2 className="truncate font-display text-sm font-semibold">{activeChannel.name}</h2>
                  <span className="text-xs text-slate-500">· {activeChannel.type}{activeChannel.isArchived ? ' · archived' : ''}</span>
                </div>
                {activeChannel.description && <p className="truncate text-xs text-slate-500 dark:text-muted">{activeChannel.description}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter messages"
                    className="w-36 rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs dark:border-slate-800 dark:bg-ink"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setShowPinned((v) => !v)}
                  className={cn(secondaryBtnClass, 'px-2.5 py-1.5 text-xs', showPinned && 'border-[var(--brand-primary)] text-[var(--brand-link)]')}
                >
                  <Pin className="h-3.5 w-3.5" /> Pinned
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setManageMemberIds(activeChannel.memberIds || []);
                    setMembersOpen(true);
                  }}
                  className={cn(secondaryBtnClass, 'px-2.5 py-1.5 text-xs')}
                >
                  <Users className="h-3.5 w-3.5" /> {activeChannel.memberCount}
                </button>
                {activeChannel.isMember !== false && (
                  <button
                    type="button"
                    onClick={() => void toggleMute()}
                    title={activeChannel.isMuted ? 'Unmute channel' : 'Mute channel'}
                    aria-label={activeChannel.isMuted ? 'Unmute channel' : 'Mute channel'}
                    className={cn(secondaryBtnClass, 'px-2 py-1.5', activeChannel.isMuted && 'text-amber-500')}
                  >
                    {activeChannel.isMuted ? <BellOff className="h-3.5 w-3.5" /> : <Bell className="h-3.5 w-3.5" />}
                  </button>
                )}
                {can('channels.manage') && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditChannelForm({ name: activeChannel.name, description: activeChannel.description || '' });
                      setEditChannelOpen(true);
                    }}
                    title="Edit channel"
                    aria-label="Edit channel"
                    className={cn(secondaryBtnClass, 'px-2 py-1.5')}
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                )}
                {!activeChannel.isDefault && activeChannel.isMember !== false && !activeChannel.isArchived && (
                  <button
                    type="button"
                    onClick={() => setConfirmAction({ kind: 'leave' })}
                    title="Leave channel"
                    aria-label="Leave channel"
                    className={cn(secondaryBtnClass, 'px-2 py-1.5')}
                  >
                    <LogOut className="h-3.5 w-3.5" />
                  </button>
                )}
                {can('channels.manage') && !activeChannel.isDefault && (
                  activeChannel.isArchived ? (
                    <button type="button" onClick={() => void restoreChannel()} title="Restore channel" className={cn(secondaryBtnClass, 'px-2 py-1.5 text-xs')}>
                      <RotateCcw className="h-3.5 w-3.5" /> Restore
                    </button>
                  ) : (
                    <button type="button" onClick={() => setConfirmAction({ kind: 'archive' })} title="Archive channel" aria-label="Archive channel" className={cn(secondaryBtnClass, 'px-2 py-1.5')}>
                      <Archive className="h-3.5 w-3.5" />
                    </button>
                  )
                )}
                {can('channels.manage') && !activeChannel.isDefault && (
                  <button
                    type="button"
                    onClick={() => setConfirmAction({ kind: 'delete_channel' })}
                    title="Delete channel"
                    aria-label="Delete channel"
                    className={cn(secondaryBtnClass, 'px-2 py-1.5 text-rose-500')}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {hasMore && !showPinned && (
                <div className="text-center">
                  <button type="button" disabled={loadingMore} onClick={() => void loadEarlierMessages()} className={cn(secondaryBtnClass, 'text-xs')}>
                    {loadingMore ? 'Loading…' : 'Load earlier messages'}
                  </button>
                </div>
              )}
              {displayedMessages.length === 0 ? (
                <EmptyState
                  title={showPinned ? 'No pinned messages' : `No messages in #${activeChannel.name}`}
                  description={can('messages.send') ? 'Start the conversation below. Messages persist to this workspace database before broadcast.' : 'You have read-only access to this channel.'}
                />
              ) : (
                displayedMessages.map((m) => (
                  <div key={m.id} className="group flex items-start gap-3">
                    <Avatar name={m.authorName} src={m.authorAvatar} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-2 text-xs">
                        <span className="font-semibold text-slate-900 dark:text-ivory">{m.authorName}</span>
                        <span className="font-mono text-[11px] text-slate-500">{formatTime(m.createdAt)}</span>
                        {m.isEdited && <span className="text-[11px] text-muted">(edited)</span>}
                        {m.isPinned && <span className="text-[11px] text-amber-500">· Pinned</span>}
                        {m.convertedTaskId && <span className="text-[11px] text-emerald-500">· Converted to task</span>}
                        {m.authorId === user?.id && (m.readByCount || 0) > 0 && (
                          <span className="text-[11px] text-muted">· Seen by {m.readByCount}</span>
                        )}
                      </div>

                      {editingId === m.id ? (
                        <div className="mt-1.5 flex gap-2">
                          <input value={editingText} onChange={(e) => setEditingText(e.target.value)} className={inputClass} />
                          <button type="button" onClick={() => void saveEdit(m.id)} className={secondaryBtnClass}>Save</button>
                          <button type="button" onClick={() => setEditingId(null)} className={secondaryBtnClass}>Cancel</button>
                        </div>
                      ) : (
                        <>
                          <p className={cn('mt-0.5 whitespace-pre-wrap text-sm leading-relaxed', m.isDeleted ? 'italic text-muted' : 'text-slate-700 dark:text-ivory')}>
                            {m.isDeleted ? m.content : renderMessageText(m.content)}
                          </p>
                          {!m.isDeleted && renderAttachments(m.attachments)}
                        </>
                      )}

                      {!m.isDeleted && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs">
                          {(m.reactions || []).map((r) => (
                            <button
                              key={r.emoji}
                              type="button"
                              onClick={() => void toggleReaction(m.id, r.emoji)}
                              className={cn(
                                'inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs',
                                r.userIds.includes(user?.id || '')
                                  ? 'border-[var(--brand-primary)] text-[var(--brand-link)]'
                                  : 'border-slate-200 text-slate-600 dark:border-slate-700 dark:text-muted'
                              )}
                            >
                              <span>{r.emoji}</span>
                              <span className="font-mono text-[11px] tabular-nums">{r.userIds.length}</span>
                            </button>
                          ))}
                          {(m.replyCount || 0) > 0 && (
                            <button type="button" onClick={() => void openThread(m)} className="text-xs font-medium text-[var(--brand-link)] hover:underline">
                              {m.replyCount} {m.replyCount === 1 ? 'reply' : 'replies'}
                            </button>
                          )}

                          <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                            {QUICK_EMOJIS.slice(0, 3).map((em) => (
                              <button key={em} type="button" onClick={() => void toggleReaction(m.id, em)} className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800" title={`React ${em}`}>
                                {em}
                              </button>
                            ))}
                            <button type="button" onClick={() => void openThread(m)} className="rounded p-1 text-muted hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800" title="Reply in thread">
                              <MessageSquareReply className="h-3.5 w-3.5" />
                            </button>
                            {can('messages.moderate') && (
                              <button type="button" onClick={() => void togglePin(m.id)} className="rounded p-1 text-muted hover:bg-slate-100 dark:hover:bg-slate-800" title="Toggle pin">
                                <Pin className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {can('tasks.create') && projects.length > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setConvertMsg(m);
                                  setConvertTitle(m.content.slice(0, 120));
                                }}
                                className="rounded p-1 text-muted hover:bg-slate-100 dark:hover:bg-slate-800"
                                title="Convert to task"
                              >
                                <CheckSquare className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {m.authorId === user?.id && can('messages.edit.own') && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(m.id);
                                  setEditingText(m.content);
                                }}
                                className="rounded p-1 text-muted hover:bg-slate-100 dark:hover:bg-slate-800"
                                title="Edit"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {((m.authorId === user?.id && can('messages.delete.own')) || can('messages.moderate')) && (
                              <button type="button" onClick={() => setConfirmAction({ kind: 'delete_msg', id: m.id })} className="rounded p-1 text-muted hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10" title="Delete">
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
              <div ref={endRef} />
            </div>

            {typingNames.length > 0 && (
              <p className="px-5 pb-1 text-xs text-slate-500">{typingNames.join(', ')} {typingNames.length === 1 ? 'is' : 'are'} typing…</p>
            )}

            <div className="relative border-t border-slate-200 p-3 dark:border-slate-800/80">
              {activeChannel.isArchived ? (
                <p className="py-1 text-center text-xs text-slate-500">This channel is archived and read-only.</p>
              ) : activeChannel.isMember === false && activeChannel.type === 'public' ? (
                <div className="flex items-center justify-between gap-3 px-2">
                  <p className="text-xs text-slate-500">Join #{activeChannel.name} to post messages and receive updates.</p>
                  <BrandPrimaryButton type="button" onClick={() => void joinChannel(activeChannel.id, activeChannel.name)} className="rounded-md px-3.5 py-1.5 text-xs font-medium">
                    Join channel
                  </BrandPrimaryButton>
                </div>
              ) : can('messages.send') ? (
                <>
                  {mentionSuggestions.length > 0 && (
                    <div className="absolute bottom-full left-3 right-3 mb-1 max-h-48 overflow-y-auto rounded-md border border-slate-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-ink">
                      {mentionSuggestions.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => pickMention(opt)}
                          className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <span className="font-medium text-slate-900 dark:text-ivory">{opt.label}</span>
                          <span className="text-muted">{opt.hint}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {pendingAttachments.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {pendingAttachments.map((att) => (
                        <span key={att.id} className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs dark:border-slate-700 dark:bg-ink">
                          <Paperclip className="h-3 w-3 text-muted" />
                          <span className="max-w-[160px] truncate">{att.originalName}</span>
                          <button type="button" onClick={() => setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))} aria-label={`Remove ${att.originalName}`}>
                            <X className="h-3 w-3 text-muted hover:text-rose-500" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <form onSubmit={(e) => void sendMessage(e)} className="flex items-center gap-2">
                    {can('files.upload') && (
                      <>
                        <input ref={fileInputRef} type="file" onChange={(e) => void uploadChannelFile(e, 'channel')} className="hidden" />
                        <button
                          type="button"
                          disabled={uploading}
                          onClick={() => fileInputRef.current?.click()}
                          title="Attach file"
                          aria-label="Attach file"
                          className={cn(secondaryBtnClass, 'px-2.5 py-2')}
                        >
                          <Paperclip className="h-4 w-4" />
                        </button>
                      </>
                    )}
                    <input
                      type="text"
                      value={draft}
                      onChange={(e) => {
                        setDraft(e.target.value);
                        socket?.emit(e.target.value ? 'typing:start' : 'typing:stop', { scope: 'channel', id: activeChannel.id });
                      }}
                      placeholder={`Message #${activeChannel.name} (type @ to mention)`}
                      className={inputClass}
                    />
                    <BrandPrimaryButton
                      type="submit"
                      disabled={uploading || (!draft.trim() && pendingAttachments.length === 0)}
                      className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-sm font-medium"
                    >
                      <Send className="h-4 w-4" /> Send
                    </BrandPrimaryButton>
                  </form>
                </>
              ) : (
                <p className="py-1 text-center text-xs text-slate-500">Messaging is disabled for your role (read-only channel view).</p>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
            {loading ? 'Loading channels…' : 'Select a channel to begin.'}
          </div>
        )}
      </div>

      {/* Optional Right Panel: Thread */}
      {threadParent && (
        <aside className="flex w-80 shrink-0 flex-col border-l border-slate-200 dark:border-slate-800/80">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800/80">
            <h3 className="font-display text-sm font-semibold">Thread</h3>
            <button type="button" onClick={() => setThreadParent(null)} aria-label="Close thread" className="rounded p-1 text-muted hover:text-slate-700 dark:hover:text-ivory">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div className="border-b border-slate-200 pb-3 dark:border-slate-800">
              <p className="text-xs font-semibold">{threadParent.authorName}</p>
              <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700 dark:text-ivory">{renderMessageText(threadParent.content)}</p>
              {renderAttachments(threadParent.attachments)}
            </div>
            {threadReplies.map((r) => (
              <div key={r.id}>
                <div className="flex items-baseline gap-2 text-xs">
                  <span className="font-semibold">{r.authorName}</span>
                  <span className="font-mono text-[11px] text-slate-500">{formatTime(r.createdAt)}</span>
                </div>
                <p className="mt-0.5 whitespace-pre-wrap text-sm text-slate-700 dark:text-muted">{renderMessageText(r.content)}</p>
                {renderAttachments(r.attachments)}
              </div>
            ))}
          </div>
          {can('messages.send') && !activeChannel?.isArchived && (
            <div className="border-t border-slate-200 p-3 dark:border-slate-800/80">
              {threadAttachments.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1">
                  {threadAttachments.map((att) => (
                    <span key={att.id} className="inline-flex items-center gap-1 rounded border border-slate-200 px-1.5 py-0.5 text-[11px] dark:border-slate-700">
                      <span className="max-w-[120px] truncate">{att.originalName}</span>
                      <button type="button" onClick={() => setThreadAttachments((prev) => prev.filter((x) => x.id !== att.id))} aria-label={`Remove ${att.originalName}`}>
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <form onSubmit={(e) => void sendReply(e)} className="flex gap-1.5">
                {can('files.upload') && (
                  <>
                    <input ref={threadFileInputRef} type="file" onChange={(e) => void uploadChannelFile(e, 'thread')} className="hidden" />
                    <button
                      type="button"
                      disabled={threadUploading}
                      onClick={() => threadFileInputRef.current?.click()}
                      title="Attach file to reply"
                      aria-label="Attach file to reply"
                      className={cn(secondaryBtnClass, 'px-2')}
                    >
                      <Paperclip className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
                <input value={threadDraft} onChange={(e) => setThreadDraft(e.target.value)} placeholder="Reply to thread…" className={inputClass} />
                <button type="submit" disabled={threadUploading || (!threadDraft.trim() && threadAttachments.length === 0)} className={secondaryBtnClass}>Reply</button>
              </form>
            </div>
          )}
        </aside>
      )}

      {/* Create Channel Modal */}
      <Modal open={createOpen} title="Create channel" onClose={() => setCreateOpen(false)}>
        <form onSubmit={(e) => void createChannel(e)} className="space-y-4">
          <Field label="Channel name">
            <input required value={newChannel.name} onChange={(e) => setNewChannel((c) => ({ ...c, name: e.target.value }))} placeholder="release-coordination" className={inputClass} />
          </Field>
          <Field label="Visibility">
            <select value={newChannel.type} onChange={(e) => setNewChannel((c) => ({ ...c, type: e.target.value as ChannelItem['type'] }))} className={selectClass}>
              <option value="public">Public (all workspace members)</option>
              <option value="private">Private (selected members only)</option>
              <option value="team">Team channel</option>
              <option value="department">Department channel</option>
            </select>
          </Field>
          <Field label="Description">
            <input value={newChannel.description} onChange={(e) => setNewChannel((c) => ({ ...c, description: e.target.value }))} className={inputClass} />
          </Field>
          {newChannel.type === 'private' && employees.length > 0 && (
            <Field label="Private members">
              <div className="max-h-40 space-y-1 overflow-y-auto rounded border border-slate-200 p-2 dark:border-slate-700">
                {employees.map((emp) => (
                  <label key={emp.id} className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={newChannel.memberIds.includes(emp.id)}
                      onChange={(e) =>
                        setNewChannel((c) => ({
                          ...c,
                          memberIds: e.target.checked ? [...c.memberIds, emp.id] : c.memberIds.filter((id) => id !== emp.id),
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
            <button type="button" onClick={() => setCreateOpen(false)} className={secondaryBtnClass}>Cancel</button>
            <BrandPrimaryButton type="submit" className="rounded-md px-4 py-2 text-sm font-medium">Create channel</BrandPrimaryButton>
          </div>
        </form>
      </Modal>

      {/* Convert Message to Task Modal */}
      <Modal open={Boolean(convertMsg)} title="Convert message to task" onClose={() => setConvertMsg(null)}>
        <form onSubmit={(e) => void handleConvert(e)} className="space-y-4">
          <Field label="Target project">
            <select value={convertProjectId} onChange={(e) => setConvertProjectId(e.target.value)} className={selectClass}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.key} · {p.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Task title">
            <input required value={convertTitle} onChange={(e) => setConvertTitle(e.target.value)} className={inputClass} />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setConvertMsg(null)} className={secondaryBtnClass}>Cancel</button>
            <BrandPrimaryButton type="submit" className="rounded-md px-4 py-2 text-sm font-medium">Create task</BrandPrimaryButton>
          </div>
        </form>
      </Modal>

      {/* Members Modal */}
      <Modal open={membersOpen} title={`#${activeChannel?.name || ''} members`} onClose={() => setMembersOpen(false)}>
        {can('channels.manage') ? (
          <div className="space-y-4">
            <div className="max-h-64 space-y-1.5 overflow-y-auto rounded border border-slate-200 p-2.5 dark:border-slate-800">
              {employees.map((emp) => (
                <label key={emp.id} className="flex items-center gap-2.5 text-sm">
                  <input
                    type="checkbox"
                    checked={manageMemberIds.includes(emp.id)}
                    onChange={(e) =>
                      setManageMemberIds((prev) => (e.target.checked ? [...prev, emp.id] : prev.filter((id) => id !== emp.id)))
                    }
                  />
                  <Avatar name={emp.name} size="xs" />
                  <span>{emp.name}</span>
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setMembersOpen(false)} className={secondaryBtnClass}>Cancel</button>
              <BrandPrimaryButton type="button" disabled={savingMembers} onClick={() => void saveChannelMembers()} className="rounded-md px-4 py-2 text-sm font-medium">
                {savingMembers ? 'Saving…' : 'Save members'}
              </BrandPrimaryButton>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {employees
              .filter((e) => activeChannel?.memberIds?.includes(e.id))
              .map((e) => (
                <div key={e.id} className="flex items-center gap-3 py-2.5 text-sm">
                  <Avatar name={e.name} size="xs" />
                  <span>{e.name}</span>
                </div>
              ))}
            {employees.filter((e) => activeChannel?.memberIds?.includes(e.id)).length === 0 && (
              <p className="py-4 text-xs text-slate-500">All active members have access to this public channel.</p>
            )}
          </div>
        )}
      </Modal>

      {/* Edit Channel Modal */}
      <Modal open={editChannelOpen} title={`Edit #${activeChannel?.name || ''}`} onClose={() => setEditChannelOpen(false)}>
        <form onSubmit={(e) => void saveChannelEdit(e)} className="space-y-4">
          <Field label="Channel name">
            <input required value={editChannelForm.name} onChange={(e) => setEditChannelForm((f) => ({ ...f, name: e.target.value }))} className={inputClass} />
          </Field>
          <Field label="Description">
            <input value={editChannelForm.description} onChange={(e) => setEditChannelForm((f) => ({ ...f, description: e.target.value }))} className={inputClass} />
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditChannelOpen(false)} className={secondaryBtnClass}>Cancel</button>
            <BrandPrimaryButton type="submit" disabled={editChannelBusy} className="rounded-md px-4 py-2 text-sm font-medium">
              {editChannelBusy ? 'Saving…' : 'Save channel'}
            </BrandPrimaryButton>
          </div>
        </form>
      </Modal>

      {/* Browse Public Channels Modal */}
      <Modal open={browseOpen} title="Browse public channels" onClose={() => setBrowseOpen(false)}>
        {joinablePublicChannels.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">You have already joined every public channel in this workspace.</p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {joinablePublicChannels.map((ch) => (
              <div key={ch.id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">#{ch.name}</p>
                  {ch.description && <p className="truncate text-xs text-slate-500">{ch.description}</p>}
                  <p className="text-[11px] text-muted">{ch.memberCount} members</p>
                </div>
                <button type="button" onClick={() => void joinChannel(ch.id, ch.name)} className={secondaryBtnClass}>
                  Join
                </button>
              </div>
            ))}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={
          confirmAction?.kind === 'delete_msg'
            ? 'Delete message?'
            : confirmAction?.kind === 'leave'
              ? `Leave #${activeChannel?.name || ''}?`
              : confirmAction?.kind === 'archive'
                ? `Archive #${activeChannel?.name || ''}?`
                : `Delete #${activeChannel?.name || ''}?`
        }
        description={
          confirmAction?.kind === 'delete_msg'
            ? 'This message will be soft-deleted and hidden from the conversation.'
            : confirmAction?.kind === 'leave'
              ? 'You will stop receiving notifications from this channel.'
              : confirmAction?.kind === 'archive'
                ? 'Members can no longer post new messages until an admin restores the channel.'
                : 'This permanently removes the channel and its message history from the workspace.'
        }
        confirmLabel={
          confirmAction?.kind === 'delete_msg'
            ? 'Delete message'
            : confirmAction?.kind === 'leave'
              ? 'Leave channel'
              : confirmAction?.kind === 'archive'
                ? 'Archive channel'
                : 'Delete channel'
        }
        danger={confirmAction?.kind !== 'leave'}
        busy={confirmBusy}
        onConfirm={() => void runConfirmAction()}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
};

export const DirectMessagesPage: React.FC = () => {
  const { conversationId } = useParams<{ conversationId?: string }>();
  const navigate = useNavigate();
  const { user, workspace, can } = useAuth();
  const { socket, onlineUsers } = useSocket();
  const { pushToast } = useToast();
  const base = `/t/${workspace?.slug || ''}`;

  const [convs, setConvs] = useState<{ id: string; type: string; name?: string; lastMessagePreview?: string; unreadCount: number; participants: { id: string; name: string; avatarUrl?: string }[] }[]>([]);
  const [activeId, setActiveId] = useState<string>(conversationId || '');
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [draft, setDraft] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<AttachmentItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [employees, setEmployees] = useState<{ id: string; name: string }[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [groupName, setGroupName] = useState('');
  const dmFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (conversationId) setActiveId(conversationId);
  }, [conversationId]);

  const loadConvs = useCallback(async () => {
    try {
      const res = await apiRequest<{ conversations: typeof convs }>('/api/chat/dms');
      const list = res.conversations || [];
      setConvs(list);
      if (!conversationId && !activeId && list[0]) {
        setActiveId(list[0].id);
        if (workspace?.slug) navigate(`${base}/direct-messages/${list[0].id}`, { replace: true });
      }
    } catch (err) {
      pushToast({ kind: 'error', title: 'Could not load conversations', description: err instanceof Error ? err.message : undefined });
    }
  }, [conversationId, activeId, workspace?.slug, base, navigate, pushToast]);

  useEffect(() => {
    void loadConvs();
    apiRequest<{ employees: { id: string; name: string }[] }>('/api/users/employees')
      .then((r) => setEmployees((r.employees || []).filter((e) => e.id !== user?.id)))
      .catch(() => {});
  }, [loadConvs, user?.id]);

  useEffect(() => {
    if (!activeId) return;
    setPendingAttachments([]);
    apiRequest<{ messages: MessageItem[]; hasMore?: boolean }>(`/api/chat/dms/${activeId}/messages`)
      .then((r) => {
        setMessages(r.messages || []);
        setHasMore(Boolean(r.hasMore));
        setConvs((prev) => prev.map((c) => (c.id === activeId ? { ...c, unreadCount: 0 } : c)));
      })
      .catch(() => {});
  }, [activeId]);

  const loadEarlier = async () => {
    if (!activeId || messages.length === 0 || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await apiRequest<{ messages: MessageItem[]; hasMore?: boolean }>(
        `/api/chat/dms/${activeId}/messages?before=${encodeURIComponent(messages[0].createdAt)}`
      );
      const older = res.messages || [];
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        return [...older.filter((m) => !seen.has(m.id)), ...prev];
      });
      setHasMore(Boolean(res.hasMore));
    } catch (err) {
      pushToast({ kind: 'error', title: 'Could not load earlier messages', description: err instanceof Error ? err.message : undefined });
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (!socket || !activeId) return;
    socket.emit('dm:join', { dmId: activeId });
    const onMsg = (msg: MessageItem) => {
      if (msg.dmId !== activeId) return;
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
    };
    socket.on('dm:message', onMsg);
    return () => {
      socket.emit('dm:leave', { dmId: activeId });
      socket.off('dm:message', onMsg);
    };
  }, [socket, activeId]);

  const uploadDmFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeId) return;
    setUploading(true);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('scopeType', 'conversation');
    fd.append('conversationId', activeId);
    try {
      const res = await apiRequest<{ file: AttachmentItem }>('/api/files/upload', { method: 'POST', body: fd });
      setPendingAttachments((prev) => [...prev, res.file]);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Upload failed', description: err instanceof Error ? err.message : undefined });
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeId || (!draft.trim() && pendingAttachments.length === 0)) return;
    const content = draft.trim();
    const attachments = pendingAttachments;
    setDraft('');
    setPendingAttachments([]);
    try {
      const res = await apiRequest<{ message: MessageItem }>(`/api/chat/dms/${activeId}/messages`, {
        method: 'POST',
        body: { content, attachmentIds: attachments.map((a) => a.id) },
      });
      setMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
      void loadConvs();
    } catch (err) {
      setDraft(content);
      setPendingAttachments(attachments);
      pushToast({ kind: 'error', title: 'Send failed', description: err instanceof Error ? err.message : undefined });
    }
  };

  const startDm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0) return;
    try {
      const res = await apiRequest<{ conversation: { id: string } }>('/api/chat/dms', {
        method: 'POST',
        body: { participantIds: selectedIds, name: selectedIds.length > 1 ? groupName : undefined },
      });
      setNewOpen(false);
      setSelectedIds([]);
      setGroupName('');
      await loadConvs();
      setActiveId(res.conversation.id);
      navigate(`${base}/direct-messages/${res.conversation.id}`);
    } catch (err) {
      pushToast({ kind: 'error', title: 'Could not start conversation', description: err instanceof Error ? err.message : undefined });
    }
  };

  const labelOf = (c: (typeof convs)[number]) => {
    if (c.name) return c.name;
    const others = (c.participants || []).filter((p) => p.id !== user?.id);
    return others.map((o) => o.name).join(', ') || 'Direct message';
  };

  const active = convs.find((c) => c.id === activeId);

  return (
    <div className="flex h-[calc(100vh-6.2rem)] overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800/80 dark:bg-panel">
      <aside className="w-64 shrink-0 border-r border-slate-200 dark:border-slate-800/80">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800/80">
          <h1 className="font-display text-sm font-semibold">Direct messages</h1>
          {can('direct_messages.send') && (
            <button type="button" onClick={() => setNewOpen(true)} aria-label="New conversation" className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800">
              <Plus className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800/60">
          {convs.map((c) => {
            const other = c.participants.find((p) => p.id !== user?.id);
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  setActiveId(c.id);
                  navigate(`${base}/direct-messages/${c.id}`);
                }}
                className={cn(
                  'flex w-full items-center gap-2.5 px-3.5 py-3 text-left transition-colors',
                  activeId === c.id ? 'bg-slate-100 dark:bg-white/10' : 'hover:bg-slate-50 dark:hover:bg-white/5'
                )}
              >
                <Avatar name={labelOf(c)} src={other?.avatarUrl} size="sm" online={other ? onlineUsers.includes(other.id) : false} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-xs font-medium">{labelOf(c)}</p>
                    {c.unreadCount > 0 && <span className="font-mono text-[11px] font-semibold text-[var(--brand-link)]">{c.unreadCount}</span>}
                  </div>
                  <p className="truncate text-[11px] text-slate-500">{c.lastMessagePreview || 'No messages yet'}</p>
                </div>
              </button>
            );
          })}
          {convs.length === 0 && <p className="p-4 text-xs text-slate-500">No conversations yet.</p>}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {active ? (
          <>
            <div className="border-b border-slate-200 px-5 py-3 dark:border-slate-800/80">
              <h2 className="font-display text-sm font-semibold">{labelOf(active)}</h2>
              <p className="text-xs text-slate-500">{active.type === 'group' ? `${active.participants.length} participants` : 'Private 1-to-1 conversation'}</p>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {hasMore && (
                <div className="text-center">
                  <button type="button" disabled={loadingMore} onClick={() => void loadEarlier()} className={cn(secondaryBtnClass, 'text-xs')}>
                    {loadingMore ? 'Loading…' : 'Load earlier messages'}
                  </button>
                </div>
              )}
              {messages.map((m) => (
                <div key={m.id} className="flex items-start gap-3">
                  <Avatar name={m.authorName} src={m.authorAvatar} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2 text-xs">
                      <span className="font-semibold">{m.authorName}</span>
                      <span className="font-mono text-[11px] text-slate-500">{formatTime(m.createdAt)}</span>
                    </div>
                    <p className="mt-0.5 whitespace-pre-wrap text-sm text-slate-700 dark:text-ivory">{renderMessageText(m.content)}</p>
                    {renderAttachments(m.attachments)}
                  </div>
                </div>
              ))}
            </div>
            <div className="border-t border-slate-200 p-3 dark:border-slate-800/80">
              {pendingAttachments.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {pendingAttachments.map((att) => (
                    <span key={att.id} className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs dark:border-slate-700 dark:bg-ink">
                      <Paperclip className="h-3 w-3 text-muted" />
                      <span className="max-w-[160px] truncate">{att.originalName}</span>
                      <button type="button" onClick={() => setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))} aria-label={`Remove ${att.originalName}`}>
                        <X className="h-3 w-3 text-muted hover:text-rose-500" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <form onSubmit={(e) => void send(e)} className="flex gap-2">
                {can('files.upload') && (
                  <>
                    <input ref={dmFileRef} type="file" onChange={(e) => void uploadDmFile(e)} className="hidden" />
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => dmFileRef.current?.click()}
                      title="Attach file"
                      aria-label="Attach file"
                      className={cn(secondaryBtnClass, 'px-2.5 py-2')}
                    >
                      <Paperclip className="h-4 w-4" />
                    </button>
                  </>
                )}
                <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Write a direct message…" className={inputClass} />
                <BrandPrimaryButton type="submit" disabled={uploading || (!draft.trim() && pendingAttachments.length === 0)} className="rounded-md px-4 py-2 text-sm font-medium">
                  Send
                </BrandPrimaryButton>
              </form>
            </div>
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">Select or start a direct conversation.</div>
        )}
      </div>

      <Modal open={newOpen} title="Start direct message" onClose={() => setNewOpen(false)}>
        <form onSubmit={(e) => void startDm(e)} className="space-y-4">
          <Field label="Select teammates">
            <div className="max-h-52 space-y-1.5 overflow-y-auto rounded border border-slate-200 p-2.5 dark:border-slate-700">
              {employees.map((emp) => (
                <label key={emp.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(emp.id)}
                    onChange={(e) => setSelectedIds((ids) => (e.target.checked ? [...ids, emp.id] : ids.filter((id) => id !== emp.id)))}
                  />
                  {emp.name}
                </label>
              ))}
            </div>
          </Field>
          {selectedIds.length > 1 && (
            <Field label="Group name (optional)">
              <input value={groupName} onChange={(e) => setGroupName(e.target.value)} className={inputClass} />
            </Field>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setNewOpen(false)} className={secondaryBtnClass}>Cancel</button>
            <BrandPrimaryButton type="submit" disabled={selectedIds.length === 0} className="rounded-md px-4 py-2 text-sm font-medium">Start</BrandPrimaryButton>
          </div>
        </form>
      </Modal>
    </div>
  );
};

export const ThreadsPage: React.FC = () => {
  const { workspace } = useAuth();
  const navigate = useNavigate();
  const [threads, setThreads] = useState<(MessageItem & { channelName: string })[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<{ threads: typeof threads }>('/api/chat/threads')
      .then((r) => setThreads(r.threads || []))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Threads" description="Active threaded discussions across channels you can access." />
      {!loading && threads.length === 0 && (
        <EmptyState title="No active threads" description="Reply to any channel message to start a thread." />
      )}
      <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-800/80 dark:border-slate-800/80 dark:bg-panel">
        {threads.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => navigate(`/t/${workspace?.slug}/channels/${t.channelId}`)}
            className="block w-full px-5 py-4 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40"
          >
            <p className="text-xs text-slate-500">
              #{t.channelName} · {t.authorName} · {t.replyCount} replies
            </p>
            <p className="mt-1 text-sm text-slate-900 dark:text-ivory">{t.content}</p>
          </button>
        ))}
      </div>
    </div>
  );
};
