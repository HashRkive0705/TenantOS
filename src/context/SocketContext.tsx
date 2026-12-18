import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase.ts';
import { useAuth } from './AuthContext.tsx';
import { useToast } from './ToastContext.tsx';

type Listener = (payload: any) => void;

export interface RealtimeBus {
  on: (event: string, fn: Listener) => void;
  off: (event: string, fn: Listener) => void;
  emit: (event: string, payload?: any) => void;
}

interface RealtimeContextValue {
  socket: RealtimeBus | null;
  connected: boolean;
  onlineUsers: string[];
}

const RealtimeContext = createContext<RealtimeContextValue>({
  socket: null,
  connected: false,
  onlineUsers: [],
});

export const RealtimeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, workspace, reloadMe, logout } = useAuth();
  const { pushToast } = useToast();
  const [bus, setBus] = useState<RealtimeBus | null>(null);
  const [connected, setConnected] = useState(false);
  const [onlineUsers, setOnlineUsers] = useState<string[]>([]);
  const activeWsIdRef = useRef<string | undefined>(workspace?.id);
  activeWsIdRef.current = workspace?.id;

  useEffect(() => {
    const client = supabase;
    if (!client || !user?.id || !workspace?.id) {
      setBus(null);
      setConnected(false);
      setOnlineUsers([]);
      return;
    }

    const wsId = workspace.id;
    const userId = user.id;
    const userName = user.name;
    let disposed = false;

    const listeners = new Map<string, Set<Listener>>();
    const roomChannels = new Map<string, RealtimeChannel>();
    const profileCache = new Map<string, { id: string; name: string; avatarUrl: string }>();
    profileCache.set(userId, { id: userId, name: userName, avatarUrl: user.avatarUrl || '' });

    const dispatch = (event: string, payload: unknown) => {
      if (disposed) return;
      const set = listeners.get(event);
      if (!set) return;
      for (const fn of set) {
        try {
          fn(payload);
        } catch {
          // isolate subscriber failures
        }
      }
    };

    const resolveMembershipProfile = async (membershipId: string) => {
      if (!membershipId) return { id: '', name: 'Teammate', avatarUrl: '' };
      if (profileCache.has(membershipId)) return profileCache.get(membershipId)!;
      const { data } = await client
        .from('memberships')
        .select('profile_id, profiles!memberships_profile_id_fkey(id, full_name, avatar_url, avatar_path)')
        .eq('workspace_id', wsId)
        .eq('id', membershipId)
        .maybeSingle();
      const prof = (Array.isArray(data?.profiles) ? data?.profiles[0] : data?.profiles) as Record<string, any> | undefined;
      let avatarUrl = prof?.avatar_url || '';
      if (prof?.avatar_path) {
        const { data: signed } = await client.storage.from('employee-attachments').createSignedUrl(String(prof.avatar_path), 3600);
        if (signed?.signedUrl) avatarUrl = signed.signedUrl;
      }
      const resolved = {
        id: prof?.id || '',
        name: prof?.full_name || 'Teammate',
        avatarUrl,
      };
      profileCache.set(membershipId, resolved);
      return resolved;
    };

    const formatMessageRow = async (row: Record<string, any>) => {
      const author = await resolveMembershipProfile(row.author_membership_id);
      return {
        id: row.id,
        channelId: row.channel_id,
        parentMessageId: row.parent_message_id || null,
        authorId: author.id,
        authorName: author.name,
        authorAvatar: author.avatarUrl,
        content: row.body,
        body: row.body,
        isPinned: Boolean(row.is_pinned),
        edited: Boolean(row.is_edited),
        isEdited: Boolean(row.is_edited),
        deleted: Boolean(row.deleted_at),
        isDeleted: Boolean(row.deleted_at),
        convertedTaskId: row.converted_task_id || null,
        attachments: [],
        reactions: [],
        replyCount: 0,
        readByCount: 0,
        createdAt: row.created_at,
      };
    };

    const leaveRoom = (key: string) => {
      const ch = roomChannels.get(key);
      if (ch) {
        void client.removeChannel(ch);
        roomChannels.delete(key);
      }
    };

    const joinChannelRoom = (channelId: string) => {
      const key = `channel:${channelId}`;
      if (roomChannels.has(key)) return;
      const ch = client
        .channel(`tenantos:${wsId}:ch:${channelId}`, { config: { broadcast: { self: false } } })
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'messages', filter: `channel_id=eq.${channelId}` },
          async (payload) => {
            const msg = await formatMessageRow(payload.new as Record<string, any>);
            if (msg.parentMessageId) dispatch('thread:reply', { ...msg, parentMessageId: msg.parentMessageId, message: msg });
            else dispatch('message:created', { message: msg, ...msg });
          }
        )
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'messages', filter: `channel_id=eq.${channelId}` },
          async (payload) => {
            const msg = await formatMessageRow(payload.new as Record<string, any>);
            if (msg.deleted) dispatch('message:deleted', { id: msg.id, messageId: msg.id, channelId });
            else dispatch('message:updated', { message: msg, ...msg });
          }
        )
        .on(
          'postgres_changes',
          { event: 'DELETE', schema: 'public', table: 'messages', filter: `channel_id=eq.${channelId}` },
          (payload) => {
            const oldRow = payload.old as Record<string, any>;
            if (oldRow?.id) dispatch('message:deleted', { id: oldRow.id, messageId: oldRow.id, channelId });
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'message_reactions', filter: `workspace_id=eq.${wsId}` },
          (payload) => {
            const row = (payload.new || payload.old) as Record<string, any>;
            if (row?.message_id) dispatch('message:reacted', { messageId: row.message_id, channelId, reload: true });
          }
        )
        .on('broadcast', { event: 'typing' }, ({ payload }) => {
          dispatch('typing:update', payload);
        })
        .subscribe();
      roomChannels.set(key, ch);
    };

    const joinDmRoom = (conversationId: string) => {
      const key = `dm:${conversationId}`;
      if (roomChannels.has(key)) return;
      const ch = client
        .channel(`tenantos:${wsId}:dm:${conversationId}`, { config: { broadcast: { self: false } } })
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'direct_messages', filter: `conversation_id=eq.${conversationId}` },
          async (payload) => {
            const row = payload.new as Record<string, any>;
            const sender = await resolveMembershipProfile(row.sender_membership_id);
            const msg = {
              id: row.id,
              conversationId,
              dmId: conversationId,
              senderId: sender.id,
              senderName: sender.name,
              senderAvatar: sender.avatarUrl,
              authorId: sender.id,
              authorName: sender.name,
              content: row.body,
              body: row.body,
              createdAt: row.created_at,
            };
            dispatch('dm:message', { ...msg, dmId: conversationId, conversationId, message: msg });
          }
        )
        .on('broadcast', { event: 'typing' }, ({ payload }) => {
          dispatch('typing:update', payload);
        })
        .subscribe();
      roomChannels.set(key, ch);
    };

    const joinProjectRoom = async (projectId: string) => {
      const key = `project:${projectId}`;
      if (roomChannels.has(key)) return;
      const { data: projCh } = await client
        .from('channels')
        .select('id')
        .eq('workspace_id', wsId)
        .eq('project_id', projectId)
        .eq('channel_type', 'project')
        .maybeSingle();

      let ch = client
        .channel(`tenantos:${wsId}:proj:${projectId}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'tasks', filter: `project_id=eq.${projectId}` },
          (payload) => {
            dispatch('task:changed', { projectId, eventType: payload.eventType, task: payload.new });
          }
        );

      if (projCh?.id) {
        ch = ch.on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'messages', filter: `channel_id=eq.${projCh.id}` },
          async (payload) => {
            const msg = await formatMessageRow(payload.new as Record<string, any>);
            dispatch('project:message', { projectId, message: msg, ...msg });
          }
        );
      }

      ch.subscribe();
      roomChannels.set(key, ch);
    };

    let rbacTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRbacReload = () => {
      if (disposed || activeWsIdRef.current !== wsId) return;
      if (rbacTimer) clearTimeout(rbacTimer);
      rbacTimer = setTimeout(() => {
        if (!disposed && activeWsIdRef.current === wsId) {
          void reloadMe();
        }
      }, 400);
    };

    // Primary workspace channel: presence + notifications + new channels + revocation + live RBAC
    const wsChannel = client
      .channel(`tenantos:${wsId}:workspace`, { config: { presence: { key: userId } } })
      .on('presence', { event: 'sync' }, () => {
        if (disposed) return;
        const state = wsChannel.presenceState();
        const ids = Array.from(new Set(Object.keys(state)));
        setOnlineUsers(ids);
        dispatch('presence:update', { onlineUsers: ids });
      })
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications', filter: `workspace_id=eq.${wsId}` },
        (payload) => {
          const row = payload.new as Record<string, any>;
          dispatch('notification:new', {
            id: row.id,
            type: row.type,
            title: row.title,
            body: row.body,
            link: row.link,
            isRead: Boolean(row.is_read),
            createdAt: row.created_at,
          });
          if (row.type === 'permissions_updated') {
            scheduleRbacReload();
            pushToast({ kind: 'info', title: 'Permissions updated', description: 'Your workspace access was refreshed.' });
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'channels', filter: `workspace_id=eq.${wsId}` },
        (payload) => {
          const row = payload.new as Record<string, any>;
          if (row.channel_type !== 'project') {
            dispatch('channel:created', {
              id: row.id,
              name: row.name,
              type: row.channel_type,
              isPrivate: Boolean(row.is_private),
            });
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'memberships', filter: `workspace_id=eq.${wsId}` },
        (payload) => {
          const row = payload.new as Record<string, any>;
          if (row.profile_id === userId && row.status !== 'active' && activeWsIdRef.current === wsId) {
            pushToast({ kind: 'error', title: 'Session ended', description: 'Your workspace membership was suspended or revoked.' });
            void logout();
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'membership_roles', filter: `workspace_id=eq.${wsId}` },
        scheduleRbacReload
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'role_permissions', filter: `workspace_id=eq.${wsId}` },
        scheduleRbacReload
      )
      .subscribe(async (status) => {
        if (disposed) return;
        if (status === 'SUBSCRIBED') {
          setConnected(true);
          await wsChannel.track({ userId, name: userName, onlineAt: new Date().toISOString() });
        } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setConnected(false);
        }
      });

    const api: RealtimeBus = {
      on: (event, fn) => {
        const set = listeners.get(event) || new Set<Listener>();
        set.add(fn);
        listeners.set(event, set);
      },
      off: (event, fn) => {
        const set = listeners.get(event);
        if (set) set.delete(fn);
      },
      emit: (event, payload) => {
        if (disposed) return;
        if (event === 'channel:join' && payload?.channelId) {
          joinChannelRoom(String(payload.channelId));
        } else if (event === 'channel:leave' && payload?.channelId) {
          leaveRoom(`channel:${payload.channelId}`);
        } else if (event === 'dm:join' && (payload?.conversationId || payload?.dmId)) {
          joinDmRoom(String(payload.conversationId || payload.dmId));
        } else if (event === 'dm:leave' && (payload?.conversationId || payload?.dmId)) {
          leaveRoom(`dm:${payload.conversationId || payload.dmId}`);
        } else if (event === 'project:join' && payload?.projectId) {
          void joinProjectRoom(String(payload.projectId));
        } else if (event === 'project:leave' && payload?.projectId) {
          leaveRoom(`project:${payload.projectId}`);
        } else if ((event === 'typing:start' || event === 'typing:stop') && payload?.id) {
          const scope = payload.scope === 'dm' ? 'dm' : 'channel';
          const ch = roomChannels.get(`${scope}:${payload.id}`);
          if (ch) {
            void ch.send({
              type: 'broadcast',
              event: 'typing',
              payload: {
                scope,
                id: payload.id,
                channelId: scope === 'channel' ? payload.id : undefined,
                conversationId: scope === 'dm' ? payload.id : undefined,
                userId,
                userName,
                name: userName,
                isTyping: event === 'typing:start',
                typing: event === 'typing:start',
              },
            });
          }
        }
      },
    };

    setBus(api);

    return () => {
      disposed = true;
      if (rbacTimer) clearTimeout(rbacTimer);
      void client.removeChannel(wsChannel);
      for (const ch of roomChannels.values()) {
        void client.removeChannel(ch);
      }
      roomChannels.clear();
      listeners.clear();
      setBus(null);
      setConnected(false);
      setOnlineUsers([]);
    };
  }, [user?.id, user?.name, user?.avatarUrl, workspace?.id, reloadMe, logout, pushToast]);

  return (
    <RealtimeContext.Provider value={{ socket: bus, connected, onlineUsers }}>
      {children}
    </RealtimeContext.Provider>
  );
};

export const SocketProvider = RealtimeProvider;

export function useRealtime() {
  return useContext(RealtimeContext);
}

export function useSocket() {
  return useContext(RealtimeContext);
}
