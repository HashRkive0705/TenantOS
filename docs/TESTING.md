# Testing Guide

TenantOS uses **Vitest** (`vitest.config.ts`, matching `tests/**/*.test.ts`) for two complementary verification suites.

## 1. Offline Static Schema, RLS & Security Audit (`tests/schema-and-rls.test.ts`)
Runs automatically on every `npm test` with **no external database required**:
- Verifies all 50 tables (49 domain tables + `job_locks`) exist in `0001_core_schema.sql`.
- Verifies every table declares a `uuid PRIMARY KEY`.
- Verifies tenant-aware composite foreign keys (`workspace_id, parent_id`).
- Verifies `ENABLE ROW LEVEL SECURITY` is declared for all 50 tables in `0002_rls_and_helpers.sql`.
- Verifies separate `SELECT`, `INSERT`, `UPDATE`, and `DELETE` policies exist on all 50 tables.
- Rejects `USING (true)` or `WITH CHECK (true)` on any tenant-owned table (only global `plans` and `permissions` catalogs allow `USING (true)` on `SELECT`).
- Verifies 3 billing plans (`starter`, `growth`, `enterprise`) and all 56 permission keys match `src/services/permissions.ts`.
- Verifies all 4 Supabase Storage buckets are private (`public = false`) with 16 CRUD policies.
- Verifies critical RPC signatures, `SET search_path = public`, and `pg_cron` schedules.
- Verifies complete removal of legacy backend packages, env vars, directories, and source references.
- Verifies no privileged secrets use the `VITE_` prefix or appear in `src/`.
- Verifies `0006_enterprise_completeness.sql` defines the 4 default channels (`General`, `Announcements`, `Random`, `Help and Support`), `is_module_enabled` + `AS RESTRICTIVE` module policies, immutable `audit_logs`/`security_events` rules, and the new operational RPCs.
- Verifies `supabase/functions/stripe-cancel/index.ts` and `scripts/unseed-supabase.ts` exist, zero `dangerouslySetInnerHTML` calls appear in `src/`, and `localStorage` is used solely for `tenantos_theme`.

## 2. Live 16-Scenario Multi-Tenant Integration Suite (`tests/supabase-integration.test.ts`)
Guarded by `describe.runIf(hasLiveEnv)` so it activates automatically when `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `VITE_SUPABASE_PUBLISHABLE_KEY` are supplied:
1. Duplicate and reserved workspace slug rejection.
2. Company Admin receives all 56 permissions by default (including workforce management).
3. Cross-tenant read isolation (employees, channels, projects, subscriptions).
4. Cross-tenant write isolation even when forging another `workspace_id`.
5. Intra-tenant private project and private channel boundaries.
6. Privilege escalation blocked on custom role creation and role assignment.
7. Final Company Admin protected from demotion and suspension.
8. Viewer blocked from posting messages.
9. Self-approval blocked on leave requests and sensitive reason redaction checked.
10. Overlapping approved leave/WFH dates blocked and task approval trigger bypass blocked.
11. Private Storage object isolation across tenants (signed URLs and uploads rejected).
12. Platform Super Admin sees tenant registry metadata without automatic access to private tenant messages or leave records.
13. Default 4-channel provisioning (`General`, `Announcements`, `Random`, `Help and Support`) plus channel mute and leave RPCs.
14. Adaptive Workspace module toggle enforcement in PostgreSQL RLS (disabling `announcements` hides announcement rows until re-enabled).
15. Notification preference persistence, `auth.login` audit event recording (`record_login_event`), and immutability of `audit_logs` and `security_events` on update/delete.
16. Employee profile summary RPC omits private leave reasons and message attachment linking works under RLS.

All temporary workspaces, organizations, auth users, and storage objects created during the live suite are cleaned up in `afterAll`.

## Running Checks
```bash
npm run lint    # TypeScript type-check (tsc --noEmit)
npm run build   # Production Vite build
npm test        # Vitest offline audit (+ live suite when Supabase env vars are set)
```

## Live Test Prerequisites
Before running the live integration suite:
1. Apply all migrations in `supabase/migrations/` (`supabase db push`).
2. Provide `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `VITE_SUPABASE_PUBLISHABLE_KEY` via `.env` or shell environment.
