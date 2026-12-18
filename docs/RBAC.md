# RBAC & Permission Matrix

TenantOS enforces **56 granular permissions** grouped across 8 functional areas, stored in the global `public.permissions` table and mirrored in `src/services/permissions.ts`.

## Role Hierarchy

### Platform Scope
- **Super Admin** (`profiles.is_super_admin = true`): Manages the platform workspace registry (suspend/activate, change plan tier) and views aggregated platform counts. Has **no automatic access** to tenant confidential data.

### Workspace Scope (Created Automatically by `create_workspace`)
1. **Company Admin** (`company_admin`, rank `100`, `is_protected_admin = true`) — all **56 permissions** enabled by default, including full workforce management (`workforce.view`, `workforce.sensitive.view`, `leave.approve`, `wfh.approve`, etc.).
2. **Manager** (`manager`, rank `70`) — project/task creation, assignment, and approval, team management, announcements, and scoped leave/WFH review (without `permissions.manage` or `billing.edit`).
3. **Employee** (`employee`, rank `40`, `is_default = true`) — workspace overview, directory, channels, direct messages, file upload/download, assigned projects/tasks, own task updates, leave/WFH requests, and daily availability check-in.
4. **Viewer** (`viewer`, rank `10`) — read-only access to workspace overview, permitted channels, projects, and announcements.

## Custom Role Presets
Admins with `roles.create` can start from 5 built-in presets in `RolesPage` (`CUSTOM_ROLE_PRESETS`):
- **HR Manager** (rank `75`) — directory management, announcements, full workforce approval suite, and `workforce.sensitive.view`.
- **Finance Manager** (rank `70`) — billing, metered usage, analytics, report exports, and audit logs.
- **Team Lead** (rank `60`) — project editing, member management, task creation/assignment/approval, and analytics.
- **Developer** (rank `45`) — employee baseline plus `tasks.create`.
- **Contractor** (rank `30`) — scoped external contributor for assigned projects and files without leave/WFH permissions.

## Safety Guardrails (Enforced in PostgreSQL RPCs)
- **Anti-Escalation (`can_assign_role`)**: A user cannot create, edit, assign, or invite a role containing any permission they do not hold themselves, nor assign a role equal to or higher than their own rank unless they are a protected Company Admin.
- **Protected Admin Permissions**: `upsert_workspace_role` refuses to strip core recovery permissions (`workspace.view`, `workspace.manage`, `permissions.manage`, `roles.create`, `roles.edit`, `roles.assign`, `billing.view`, `billing.edit`, `settings.manage`) from the protected Company Admin role.
- **Final-Admin Protection**: `assign_membership_role` and `set_membership_status` reject demoting or suspending the last active member holding the protected Company Admin role in a workspace.
- **System Role Protection**: `delete_workspace_role` prevents deleting `is_system = true` roles or roles still assigned to active members.

## Permission Groups (56 Total)
- **Workspace (5)**: `workspace.view`, `workspace.manage`, `settings.manage`, `branding.edit`, `announcements.publish`
- **Directory & Teams (6)**: `users.view`, `users.invite`, `users.edit`, `users.remove`, `teams.create`, `teams.manage`
- **Access Control (5)**: `roles.create`, `roles.edit`, `roles.assign`, `permissions.manage`, `audit.view`
- **Communication (9)**: `channels.view`, `channels.create`, `channels.manage`, `channels.delete`, `messages.send`, `messages.edit.own`, `messages.delete.own`, `messages.moderate`, `direct_messages.send`
- **Files (2)**: `files.upload`, `files.download`
- **Projects & Tasks (12)**: `projects.view`, `projects.create`, `projects.edit`, `projects.archive`, `projects.members.manage`, `projects.chat.access`, `tasks.view`, `tasks.create`, `tasks.assign`, `tasks.edit`, `tasks.update.own`, `tasks.approve`
- **Workforce (13)**: `workforce.view`, `workforce.reports.export`, `workforce.sensitive.view`, `leave.request`, `leave.view.own`, `leave.view.team`, `leave.approve`, `leave.reject`, `wfh.request`, `wfh.view.own`, `wfh.view.team`, `wfh.approve`, `wfh.reject`
- **Analytics & Billing (4)**: `analytics.view`, `reports.export`, `billing.view`, `billing.edit`

## Permission Simulator
Available at `/t/:slug/roles/simulator` (or via the Governance navigation), the Permission Simulator evaluates either an existing role or an arbitrary custom checkbox selection against the workspace's active `modules_enabled` flags to preview visible navigation routes and sensitive capabilities in read-only mode.
