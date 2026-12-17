# API, RPC & Edge Functions Reference

TenantOS does not run a custom REST server. The frontend adapter (`src/services/supabaseApi.ts`, re-exported via `src/services/api.ts`) calls **Supabase PostgREST** (under RLS), **PostgreSQL RPCs** (`0003_rpc_functions.sql` and `0006_enterprise_completeness.sql`), **Supabase Storage**, and **Supabase Edge Functions** (`supabase/functions/`).

## PostgreSQL RPC Functions (`public.*`)

### Public Onboarding (anon + authenticated)
- `check_workspace_slug_available(p_slug text)` → `{ available, slug?, reason? }`
- `get_public_workspace_branding(p_slug text)` → `{ workspace, branding } | null`
- `verify_invitation(p_token text)` → `{ valid, email, workspaceName, workspaceSlug, roleName, expiresAt }`

### Workspace Provisioning & Session
- `create_workspace(p_company_name, p_slug, p_industry?, p_size?, p_plan_key?, p_contact_email?, p_admin_name?, p_logo_url?, ...)` → atomic creation of `organizations`, `workspaces`, `workspace_domains`, `branding_settings`, `workspace_settings`, `leave_policies`, `subscriptions`, 4 workspace roles, 56 admin permission grants, founder `memberships` + `employees`, 4 default channels (`General`, `Announcements`, `Random`, `Help and Support`), and initial audit log. Returns `SessionPayload`.
- `get_my_workspaces()` → array of active workspace memberships for the signed-in user.
- `get_workspace_session(p_slug?)` → `SessionPayload` (`user`, `workspace`, `role`, `permissions`, `branding`, `workspaces`).
- `update_my_profile(p_workspace_id, p_name?, p_phone?, p_timezone?, p_designation?, p_bio?, p_avatar_url?, p_avatar_path?)` → updates `profiles` (including private `avatar_path`) and optional workspace `employees.designation`.
- `update_notification_preferences(p_workspace_id, p_preferences jsonb)` → validates and persists the caller's membership notification preference flags.
- `record_login_event(p_workspace_id?)` → writes an `auth.login` audit entry into `audit_logs` for the authenticated user.
- `get_employee_profile_summary(p_workspace_id, p_profile_id)` → returns workspace member profile, availability status, and open task counts without exposing sensitive leave reasons.

### Roles, Invitations & Memberships
- `upsert_workspace_role(p_workspace_id, p_role_id, p_name, p_description?, p_permissions?, p_rank?)` → enforces anti-escalation and protected admin permissions.
- `duplicate_workspace_role(p_workspace_id, p_role_id)` → clones role and granted permissions.
- `delete_workspace_role(p_workspace_id, p_role_id)` → blocks deletion of system or assigned roles.
- `assign_membership_role(p_workspace_id, p_target_profile_id, p_role_id)` → enforces `can_assign_role` and final-admin protection.
- `set_membership_status(p_workspace_id, p_target_profile_id, p_status)` → activates/suspends non-final-admin members.
- `create_invitation(p_workspace_id, p_email, p_role_id, p_department_id?, p_team_ids?, p_designation?)` → returns raw token once; stores SHA-256 `token_hash` with 7-day expiry.
- `accept_invitation(p_token, p_full_name?)` → validates hash/expiry/email, creates membership, role, employee record, and team links atomically.

### Projects, Tasks & Communication
- `create_project(p_workspace_id, p_name, p_key, ...)` → inserts project, owner membership, optional initial members, and private project channel.
- `check_assignee_availability(p_workspace_id, p_profile_id, p_due_date?, p_project_id?)` → returns scheduling state without leaking sensitive leave reasons.
- `create_workspace_task(p_workspace_id, p_project_id, p_title, ...)` → atomically increments `projects.task_seq`, creates `KEY-N`, assigns member, notifies assignee, and returns availability check.
- `toggle_message_reaction(p_workspace_id, p_message_id, p_emoji)` → toggles reaction and returns grouped `[{ emoji, userIds }]`.
- `mark_channel_read(p_workspace_id, p_channel_id)` → updates `channel_members.last_read_at` and upserts `message_read_receipts`.
- `convert_message_to_task(p_workspace_id, p_message_id, p_project_id, p_title?)` → converts an accessible message into a task.
- `start_conversation(p_workspace_id, p_participant_profile_ids, p_title?)` → deduplicates 1-to-1 DMs via `direct_key` or creates a group conversation.
- `leave_channel(p_workspace_id, p_channel_id)` / `toggle_channel_mute(p_workspace_id, p_channel_id, p_muted)` → lets members manage channel participation and mute state.
- `link_message_attachments(p_workspace_id, p_attachment_ids, p_message_id?, p_direct_message_id?)` → attaches uploaded private `attachments` rows to a channel message or direct message.

### Workforce Management
- `submit_leave_request(p_workspace_id, p_leave_type, p_start_date, p_end_date, p_reason?, p_is_sensitive?, p_attachment_id?, p_approver_profile_id?)`
- `submit_wfh_request(p_workspace_id, p_start_date, p_end_date, p_reason?, p_approver_profile_id?, p_attachment_id?)`
- `decide_workforce_request(p_workspace_id, p_kind, p_request_id, p_decision, p_note?)` → blocks self-approval and overlapping approved dates; updates `leave_balances`, `employee_availability`, and `approval_history`.
- `cancel_workforce_request(p_workspace_id, p_kind, p_request_id)`
- `set_daily_availability(p_workspace_id, p_status)` → upserts today's `employee_availability` row (`in_office` / `wfh`).
- `get_workforce_dashboard(p_workspace_id)` → returns `summary`, `availability`, `upcomingLeave`, `leaveRequests`, `wfhRequests`, `calendarEntries`, and `canSeeSensitive` (redacting sensitive reasons when unauthorized).

### Enterprise, Metering & Super Admin
- `acknowledge_announcement(p_workspace_id, p_announcement_id)`
- `search_workspace(p_workspace_id, p_query)`
- `get_workspace_overview(p_workspace_id)`
- `get_workspace_analytics(p_workspace_id)`
- `record_usage_event(p_workspace_id, p_event_type?, p_quantity?, p_idempotency_key?)`
- `log_security_event(p_workspace_id, p_event_type, p_severity?, p_description?, p_metadata?)`
- `get_super_admin_dashboard()` → requires `profiles.is_super_admin = true`; returns metadata only.
- `super_admin_update_workspace(p_workspace_id, p_status?, p_plan_key?)`
- `is_module_enabled(p_workspace_id, p_module)` → helper referenced by `AS RESTRICTIVE` RLS policies enforcing Adaptive Workspace toggles in PostgreSQL.
- `notify_approaching_deadlines()` → scheduled function generating notifications for upcoming task deadlines.

## Supabase Edge Functions (`supabase/functions/`)

| Function | JWT Check | Purpose |
| --- | --- | --- |
| `get-public-branding` | Public (`--no-verify-jwt`) | Accepts `{ slug }` or `?slug=`, returns non-sensitive workspace branding and 10-minute signed URLs for `logo_path`/`icon_path`. |
| `send-invitation-email` | Authenticated (`users.invite`) | Sends invitation email via Resend when `RESEND_API_KEY` is configured; returns `{ sent: false }` cleanly otherwise. |
| `stripe-checkout` | Authenticated (`billing.edit`) | Creates or reuses a Stripe test-mode customer and opens a Checkout session for `planKey`. |
| `stripe-portal` | Authenticated (`billing.edit`) | Creates a Stripe Billing Portal session for the linked customer. |
| `stripe-cancel` | Authenticated (`billing.edit`) | Schedules Stripe subscription cancellation at period end and updates `subscriptions.cancel_at_period_end`. |
| `stripe-webhook` | Signature (`--no-verify-jwt`) | Verifies `Stripe-Signature`, deduplicates on `billing_records.stripe_event_id`, updates `subscriptions` and `workspaces`. |
| `sync-stripe-usage` | `x-cron-secret` or `billing.edit` | Acquires `job_locks`, aggregates unsynced `usage_events` per workspace, posts idempotent Stripe meter events, and marks rows synced. |

## Frontend Adapter Exports (`src/services/api.ts`)
`ApiError`, `apiRequest`, `checkWorkspaceSlug`, `detectSubdomainSlug`, `downloadAuthenticatedFile`, `getApiToken`, `getPublicWorkspaceBranding`, `getSignedAttachmentUrl`, `loadWorkspaceSession`, `setApiAuth`, `setApiRefreshHandler`, `uploadTenantFile`.
