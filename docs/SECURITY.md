# Security & Multi-Tenant Isolation

## Defense-in-Depth Layers

1. **Row Level Security (RLS)**: Enabled on all 50 exposed tables in `public` (and enforced on `storage.objects`). Every table has explicit, separate `SELECT`, `INSERT`, `UPDATE`, and `DELETE` policies. Only the read-only global catalog tables (`plans`, `permissions`) allow `USING (true)` on `SELECT`; every tenant-owned table requires active membership and the appropriate permission.
2. **Composite Foreign Keys**: Every tenant-owned child record references `(workspace_id, parent_id)` on its parent, blocking cross-tenant joins or inserts even at the relational constraint layer.
3. **Never Trust Client Tenant IDs**: Even when the browser passes `workspaceId` to a query, RPC, or Edge Function, PostgreSQL RLS and RPCs re-verify `auth.uid()`'s active `memberships` row and live permissions from `membership_roles → role_permissions → permissions`.
4. **Hardened `SECURITY DEFINER` Functions**: All privileged RPCs set `SET search_path = public, extensions, pg_temp` to eliminate search-path hijacking, check permissions explicitly before writing, and emit structured entries to `audit_logs`.
5. **Private Storage & Path Isolation**: All 4 buckets are configured with `public = false`, strict per-bucket byte limits (2 MiB branding, 10 MiB employee/message attachments, 15 MiB project files), and MIME allowlists (excluding active script types like SVG and HTML). Every object path is validated in `storage.objects` RLS:
   - `tenant-branding`: `<workspace_id>/<uuid>-<name>` (requires `branding.edit` to write)
   - `project-files`: `<workspace_id>/shared/...` or `<workspace_id>/<project_id>/...` (checks `is_project_accessible`)
   - `employee-attachments`: `<workspace_id>/<profile_id>/...` (owner or `workforce.sensitive.view`)
   - `message-attachments`: `<workspace_id>/channel/<channel_id>/...` or `<workspace_id>/dm/<conversation_id>/...`
   - Downloads and previews use short-lived signed URLs (5 minutes for files, 10 minutes for anonymous login branding, 1 hour for authenticated branding).
6. **Invitation & Auth Hygiene**:
   - Invitation tokens are 192-bit random hex values; only their SHA-256 digest (`token_hash`) is persisted in PostgreSQL.
   - Single-use tokens expire after 7 days and revoke prior pending invites for the same email/workspace.
   - Supabase Auth runs with `flowType: 'pkce'`.
   - Zero hardcoded passwords, demo credentials, or privileged keys exist in the codebase.
7. **Super Admin Data Boundary**: `profiles.is_super_admin` grants access only to platform metadata RPCs (`get_super_admin_dashboard`, `super_admin_update_workspace`). Super Admins do **not** bypass workspace RLS to read private tenant messages, leave requests, projects, or files.
8. **Workforce Privacy & Integrity**:
   - Self-approval is blocked both in `decide_workforce_request` and via `CHECK (decided_by_membership_id <> membership_id)`.
   - Overlapping approved leave/WFH dates are rejected atomically.
   - Sensitive leave reasons are redacted unless the caller holds `workforce.sensitive.view`.
   - Task assignee availability checks (`check_assignee_availability`) return only scheduling state (`onLeave`, `isWfh`, `openTaskCount`) and never leak private leave reasons.
9. **Task Approval Guard**: A database trigger (`guard_task_approval_fields`) prevents users without `tasks.approve` from modifying `approval_status`, `approved_by_membership_id`, or `approved_at`.
10. **Edge Function & Export Hardening**:
    - `stripe-webhook` verifies the `Stripe-Signature` header via `constructEventAsync` and deduplicates events on `billing_records.stripe_event_id`.
    - `sync-stripe-usage` requires either a constant-time-checked `x-cron-secret` header or an authenticated caller with `billing.edit`, and acquires an expiring lock in `job_locks`.
    - `stripe-checkout` and `stripe-portal` sanitize redirect URLs via `sanitizeRedirectUrl`.
    - Client CSV exports neutralize spreadsheet formula injection by prefixing values matching `/^[=+\-@\t\r]/` with `'`.
    - No `dangerouslySetInnerHTML`, `window.alert`, or `window.open` calls are used.

## Secret Placement Rules
- **Browser (`.env`, `VITE_*`)**: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, optional `VITE_APP_BASE_DOMAIN`.
- **Server-only (Supabase Dashboard → Edge Functions Secrets)**: `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID`, `RESEND_API_KEY`.
