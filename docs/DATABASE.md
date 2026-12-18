# Database Schema

TenantOS stores all application data in **Supabase PostgreSQL** across **50 tables** (49 domain tables plus `job_locks`), managed via version-controlled SQL migrations in `supabase/migrations/`.

## Migration Files
1. `0001_core_schema.sql` — extensions (`pgcrypto`, `pg_trgm`), `set_updated_at()` trigger, 50 tables, UUID PKs, composite tenant-aware foreign keys, indexes, check constraints, and idempotent seeds for 3 billing plans and 56 permissions.
2. `0002_rls_and_helpers.sql` — `SECURITY DEFINER` authorization helpers (`is_workspace_member`, `has_permission`, `is_protected_admin`, `can_assign_role`, `is_channel_accessible`, `is_project_accessible`, `is_conversation_member`, `is_super_admin`), `ENABLE ROW LEVEL SECURITY` on all 50 tables, and separate `SELECT`, `INSERT`, `UPDATE`, and `DELETE` policies.
3. `0003_rpc_functions.sql` — atomic transactional RPCs for workspace provisioning, session hydration, RBAC management, invitations, projects/tasks, messaging helpers, workforce workflows, analytics, usage metering, and Super Admin controls.
4. `0004_storage_and_realtime.sql` — 4 private (`public = false`) Storage buckets with size/MIME allowlists, 16 `storage.objects` CRUD policies, and `supabase_realtime` publication membership for 11 live tables.
5. `0005_cron_jobs.sql` — `job_locks` helpers and `pg_cron` schedules (invitation expiry, stale lock cleanup, hourly Stripe usage sync).

## Design Guarantees
- **UUID Primary Keys**: Every table uses `uuid PRIMARY KEY DEFAULT gen_random_uuid()`.
- **No Identity Duplication**: Email, full name, avatar, phone, timezone, bio, and `is_super_admin` live exclusively on `public.profiles` (1:1 with `auth.users`). `memberships` and `employees` reference `profiles` without copying identity strings.
- **Cross-Tenant FK Impossibility**: Tenant-owned parent tables expose `UNIQUE (workspace_id, id)`. Child tables link via `FOREIGN KEY (workspace_id, parent_id) REFERENCES public.parent(workspace_id, id)`, making cross-tenant relational links impossible even for privileged SQL callers.
- **Database-Level Invariants**:
  - `leave_requests` and `wfh_requests` enforce `end_date >= start_date` and `decided_by_membership_id <> membership_id` (blocking self-approval at the constraint layer as well as in RPCs).
  - `task_dependencies` enforces `task_id <> depends_on_task_id` and uniqueness on `(workspace_id, task_id, depends_on_task_id)`.
  - `projects.visibility` restricts values to `('private', 'workspace')`.
  - `attachments.size_bytes` enforces `> 0 AND <= 15728640` (15 MiB max).

## Table Inventory (50)

| Domain | Tables | Count |
| --- | --- | ---: |
| Identity & Tenant | `organizations`, `workspaces`, `workspace_domains`, `profiles`, `memberships`, `roles`, `permissions`, `role_permissions`, `membership_roles`, `invitations` | 10 |
| Employee Management | `employees`, `departments`, `teams`, `team_members` | 4 |
| Project Management | `projects`, `project_members`, `project_milestones`, `tasks`, `task_assignments`, `task_comments`, `task_dependencies`, `progress_updates` | 8 |
| Communication | `channels`, `channel_members`, `messages`, `message_reactions`, `message_read_receipts`, `conversations`, `conversation_members`, `direct_messages`, `attachments` | 9 |
| Workforce Management | `leave_requests`, `wfh_requests`, `leave_policies`, `leave_balances`, `approval_history`, `employee_availability` | 6 |
| Enterprise Management | `branding_settings`, `workspace_settings`, `feature_flags`, `notifications`, `announcements`, `audit_logs`, `security_events`, `integrations` | 8 |
| Billing | `plans`, `subscriptions`, `usage_events`, `billing_records` | 4 |
| Operations | `job_locks` | 1 |

## Seeded Plans
- `starter` — $49/month (`4900` cents), 25,000 monthly API units
- `growth` — $199/month (`19900` cents), 250,000 monthly API units
- `enterprise` — $599/month (`59900` cents), 2,000,000 monthly API units
