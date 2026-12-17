# Realtime Architecture (Supabase Realtime)

TenantOS uses **Supabase Realtime** for all live messaging, task updates, notifications, typing indicators, and online workspace presence. No standalone WebSocket server runs alongside the app.

## Published Tables (`supabase_realtime`)
Migration `0004_storage_and_realtime.sql` adds 11 tables to the `supabase_realtime` publication. Supabase Realtime evaluates each subscriber's PostgreSQL RLS policy before delivering any `postgres_changes` event, preventing cross-tenant or unauthorized private-room leakage:

- `messages`
- `message_reactions`
- `message_read_receipts`
- `direct_messages`
- `channels`
- `notifications`
- `tasks`
- `task_comments`
- `memberships`
- `membership_roles`
- `announcements`

## Channel Topology (`src/context/SocketContext.tsx`)

1. **Workspace Presence & Notifications Channel** (active whenever a workspace is loaded):
   - Tracks authenticated user presence (`Presence`) to populate `onlineUsers` in the Overview page, Directory, and Direct Messages sidebar.
   - Subscribes to `notifications`, `channels`, `announcements`, and `membership_roles` changes scoped to `workspace_id` so the UI updates unread counts and live role changes immediately.
2. **Channel Room (`channel:join` / `channel:leave`)**:
   - Subscribes to `messages`, `message_reactions`, and `message_read_receipts` filtered to the active channel.
   - Uses `Broadcast` for ephemeral typing indicators (`typing:update`), scoped to the active channel and never written to PostgreSQL.
   - Emits normalized `message:created`, `message:updated`, `message:deleted`, `message:reacted`, and `thread:reply` events to `CommunicationPages.tsx`.
3. **Direct Message Room (`dm:join` / `dm:leave`)**:
   - Subscribes to `direct_messages` for the active `conversation_id` and emits `dm:message`.
   - Cleaned up automatically when leaving the conversation or switching threads.
4. **Project Room (`project:join` / `project:leave`)**:
   - Kept active while `ProjectDetailPage` is mounted.
   - Subscribes to `tasks` (emitting `task:changed` to refresh Kanban/list/dependencies) and the project's private channel `messages` (emitting `project:message`).

## Lifecycle & Workspace Switching
- When `workspace.id` or `user.id` changes (or on logout), `SocketContext` unsubscribes and removes every active Supabase Realtime channel before opening subscriptions for the new workspace.
- Handlers inside `CommunicationPages.tsx` and `ProjectDetailPage.tsx` deduplicate incoming records by UUID `id` so optimistic inserts and Realtime echoes never render duplicates.
