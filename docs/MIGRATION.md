# Backend Migration Record (Legacy Stack → Supabase-Only)

## Decision Summary
Following mentor approval, TenantOS was migrated off its original custom Node.js/document-database backend onto a **Supabase-only backend architecture** (PostgreSQL, Auth, Realtime, Storage, Edge Functions, RPCs, RLS, and `pg_cron`).

## 1. Pre-Migration Backup
Before removing the legacy backend, all existing local data was exported to a gitignored JSON snapshot:
- `backups/mongodb-pre-supabase-backup-2026-12-16T19-05-56-987Z.json`

This backup file is preserved locally and excluded from Git commits.

## 2. Removed Legacy Components
- Deleted `/backend/` (models, controllers, routes, middleware, services, seeders, and database connection managers).
- Deleted `/server.ts` (custom HTTP server entry point).
- Deleted legacy local database backup/restore and setup scripts (`/scripts/backup-mongo.*`, `/scripts/restore-mongo.*`, `/scripts/setup-local.ps1`).
- Deleted `/docs/SOCKET_DOCUMENTATION.md` (replaced by `docs/REALTIME_DOCUMENTATION.md`).
- Removed the `/dev-inbox` UI route and view; invitations now generate single-use SHA-256-hashed tokens sent via `send-invitation-email` when configured and copied directly by the inviting admin.
- Removed all legacy backend dependencies from `package.json` and cleaned legacy local database files under `.local-data/`.
- No secondary, development, or fallback legacy database remains anywhere in the codebase.

## 3. Component Mapping

| Concern | Previous Implementation | Supabase-Only Implementation |
| --- | --- | --- |
| Primary database | Document collections (per-tenant DBs) | Shared Supabase PostgreSQL (50 tables, RLS + composite FKs) |
| Authentication | Custom JWT + password hashing + refresh cookies | Supabase Auth (PKCE, managed session refresh) |
| Authorization | HTTP middleware | PostgreSQL RLS policies + `SECURITY DEFINER` RPC guards |
| Realtime messaging & presence | Custom WebSocket server | Supabase Realtime (Postgres Changes, Broadcast, Presence) |
| File uploads & branding assets | Embedded binary storage | 4 private Supabase Storage buckets + short-lived signed URLs |
| Stripe billing & webhooks | Custom HTTP routes + in-process cron | Supabase Edge Functions + `pg_cron` + `job_locks` |
| Tenant provisioning | Multi-step imperative service | Atomic `create_workspace(...)` RPC |

## 4. Notable Functional Enhancements During Migration
- Added `task_dependencies` UI and persistence in `ProjectDetailPage`, plus live `task:changed` Realtime reloads.
- Added `message_read_receipts` tracking via `mark_channel_read` and `"Seen by N"` display for message authors.
- Added **Today's status check-in** (`in_office` / `wfh`) on `MyRequestsPage` backed by `set_daily_availability`.
- Added **In office today** KPI card and interactive **Team availability calendar** tab on `WorkforcePage`.
- Added **custom role presets** (HR Manager, Finance Manager, Team Lead, Developer, Contractor) in `RolesPage`.
- Added direct logo and icon uploads to the private `tenant-branding` bucket in `RegisterCompanyPage` and `BrandingStudioPage`.
- Added migration `0006_enterprise_completeness.sql`: exact 4 default channels (`General`, `Announcements`, `Random`, `Help and Support`), backend Adaptive Workspace `AS RESTRICTIVE` RLS enforcement (`is_module_enabled`), channel mute/leave/join/archive and message attachments, `@mention` notifications, task attachments, profile avatar upload (`avatar_path`), notification preferences, `auth.login` audit logging (`record_login_event`), WFH supporting attachments, employee profile summary drawer, and `notify_approaching_deadlines`.
- Added `stripe-cancel` Edge Function for period-end subscription cancellation, billing seat/storage quota progress meters, a Security Events tab in Security Center, and `scripts/unseed-supabase.ts` (`npm run unseed -- --confirm`) for safe removal of development seed data.

## 5. Verification Status
- **Completed locally**: TypeScript check (`npm run lint`), production Vite build (`npm run build`), Vitest static schema/RLS/legacy-removal audit (`tests/schema-and-rls.test.ts`), and headless browser smoke test of public routes.
- **Pending live Supabase project**: Pushing SQL migrations, deploying Edge Functions, and executing `tests/supabase-integration.test.ts` (16 live scenarios) require a real Supabase project URL, publishable key, and service-role key, which are not installed in this container.
