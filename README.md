# TenantOS

**Your Company. Your Workspace. Your Rules.**

TenantOS is a multi-tenant enterprise B2B SaaS application combining real-time team communication, project and task management, workforce management (leave, WFH, and daily availability), granular role-based access control (RBAC), dynamic per-tenant branding, audit logging, and Stripe test-mode metered billing — built on a **Supabase-only backend architecture**.

## Architecture at a Glance

- **Frontend**: React 19, TypeScript, Vite 8, React Router 7, Tailwind CSS v4, Styled Components (dynamic tenant theming), Recharts, Lucide React, Framer Motion, and dnd-kit.
- **Database**: Single shared **Supabase PostgreSQL** project with **49 domain tables + `job_locks` (50 total)**, UUID primary keys, and tenant-aware composite foreign keys (`UNIQUE (workspace_id, id)`).
- **Security & Isolation**: Row Level Security (RLS) enabled on every exposed table with separate `SELECT`, `INSERT`, `UPDATE`, and `DELETE` policies validating active membership and live permissions — zero client-trusted tenant boundaries.
- **Authentication**: **Supabase Auth** (PKCE flow, email/password, verification, password reset, and SHA-256-hashed single-use workspace invitations).
- **Business Logic**: Version-controlled PostgreSQL RPC functions (`supabase/migrations/0003_rpc_functions.sql` and `0006_enterprise_completeness.sql`) for atomic workspace provisioning (including the 4 default channels: General, Announcements, Random, Help and Support), backend Adaptive Workspace module enforcement (`is_module_enabled` restrictive RLS policies), anti-escalation RBAC mutations, task sequencing, workforce approvals, notification preferences, login audit events, and aggregated dashboards.
- **Realtime**: **Supabase Realtime** (Postgres Changes filtered under RLS, Broadcast for typing indicators, and Presence for online workspace rosters).
- **Storage**: 4 strictly **private** (`public = false`) Supabase Storage buckets (`tenant-branding`, `project-files`, `employee-attachments`, `message-attachments`) using `<workspace_id>/...` RLS policies and short-lived signed URLs for branding assets, profile avatars, channel/DM attachments, task files, and leave/WFH supporting documents.
- **Edge Functions**: Deno Edge Functions in `supabase/functions/` for public branded login lookups, optional invitation emails, Stripe Checkout, Stripe Customer Portal, subscription cancellation (`stripe-cancel`), verified Stripe webhooks, and idempotent metered usage sync.
- **Scheduled Jobs**: `pg_cron` schedules in `supabase/migrations/0005_cron_jobs.sql` and `0006_enterprise_completeness.sql` (invitation expiration, stale lock cleanup, approaching deadline notifications, and hourly metered usage sync).

> **Important Status Note (Live Verification Pending)**: All SQL migrations, RLS policies, RPCs, Storage/Realtime configs, Edge Functions, frontend adapters, and offline static tests are implemented in this repository. However, the **live Supabase migration has not yet been executed or verified against a real Supabase project** because Supabase credentials and the Supabase CLI are not present in this container. Once you connect your Supabase project, push the migrations, deploy the Edge Functions, and run `npm test`, the live 16-scenario integration suite will verify isolation end to end.

## Default Roles (5) & 56 Permissions

1. **Platform Super Admin** (`profiles.is_super_admin`) — platform-level tenant registry, plan/status controls, and metadata only. Has **no automatic access** to confidential tenant messages, leave records, projects, or files.
2. **Company Admin** (protected workspace role) — receives **all 56 permissions** by default, including full workforce management. Final active Company Admin cannot be demoted or suspended.
3. **Manager** — manages assigned projects, teams, task approvals, and scoped workforce approvals within delegated authority.
4. **Employee** — collaborates in channels/DMs/assigned projects, updates own tasks, submits leave/WFH requests, and sets daily availability status.
5. **Viewer** — read-only access to permitted workspace channels, projects, and announcements.

Admins can also create unlimited **custom roles** using built-in presets (HR Manager, Finance Manager, Team Lead, Developer, Contractor) and preview them in the **Permission Simulator**.

## Quick Start

### 1. Create a Supabase Project
Create a project at [supabase.com](https://supabase.com), then obtain:
- **Project URL** (`VITE_SUPABASE_URL`)
- **Publishable (anon) key** (`VITE_SUPABASE_PUBLISHABLE_KEY`)
- **Project Ref** (for the CLI)

### 2. Push Migrations & Deploy Edge Functions
Install the [Supabase CLI](https://supabase.com/docs/guides/cli), run `supabase login`, and execute:

- **macOS / Linux**:
  ```bash
  ./scripts/setup-supabase.sh <SUPABASE_PROJECT_REF>
  ```
- **Windows (PowerShell)**:
  ```powershell
  .\scripts\setup-supabase.ps1 -ProjectRef <SUPABASE_PROJECT_REF>
  ```

### 3. Configure Backend Secrets (Supabase Dashboard Only)
In **Supabase Dashboard → Project Settings → Edge Functions → Secrets**, set:
- `SUPABASE_SERVICE_ROLE_KEY` — required by Edge Functions (never put in `VITE_*` or frontend code)
- `CRON_SECRET` — shared secret protecting scheduled `sync-stripe-usage` runs
- `STRIPE_SECRET_KEY` — Stripe test-mode secret key (`sk_test_...`, optional)
- `STRIPE_WEBHOOK_SECRET` — Stripe webhook signing secret (`whsec_...`, optional)
- `STRIPE_PRICE_ID` — default Stripe test price ID (`price_...`, optional)
- `STRIPE_METER_EVENT_NAME` — defaults to `tenantos_api_requests`
- `RESEND_API_KEY` & `EMAIL_FROM` — optional outbound invitation email delivery

In **Supabase Dashboard → Authentication → URL Configuration**, add:
- Site URL: `http://localhost:3000` (or your production domain)
- Redirect URLs: `http://localhost:3000/auth/callback`, `http://localhost:3000/verify-email`, `http://localhost:3000/reset-password`

### 4. Configure Local Frontend Environment
Copy `.env.example` to `.env` (gitignored) and populate:
```env
VITE_SUPABASE_URL="https://<your-project-ref>.supabase.co"
VITE_SUPABASE_PUBLISHABLE_KEY="<your-publishable-key>"
# Optional for production wildcard subdomains:
# VITE_APP_BASE_DOMAIN="tenantos.yourdomain.com"
```

### 5. Install & Run
```bash
npm install
npm run dev
```
Open `http://localhost:3000`. Use `/register` to create your first company workspace, or run the optional seed script (no hardcoded passwords exist in the codebase):
```bash
SUPABASE_URL="..." SUPABASE_SERVICE_ROLE_KEY="..." SEED_PASSWORD="YourStrongPassword123!" npm run seed
```

## Available Scripts

- `npm run dev` — start the Vite development server on port `3000`
- `npm run build` — build the production SPA bundle into `dist/`
- `npm run preview` — preview the production build locally on port `3000`
- `npm run lint` — run TypeScript strict type-checking (`tsc --noEmit`)
- `npm test` — run Vitest static schema/RLS audit (and the 16-scenario live suite when `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `VITE_SUPABASE_PUBLISHABLE_KEY` are set)
- `npm run seed` — run the environment-driven sample data seeder (`scripts/seed-supabase.ts`)
- `npm run unseed -- --confirm` — safely delete only the two seeded `.example` workspaces, their storage objects, and their test auth users (`scripts/unseed-supabase.ts`)

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Database Schema](docs/DATABASE.md)
- [Backend Migration Record](docs/MIGRATION.md)
- [API, RPC & Edge Functions](docs/API_DOCUMENTATION.md)
- [Realtime Architecture](docs/REALTIME_DOCUMENTATION.md)
- [RBAC & Permission Matrix](docs/RBAC.md)
- [Security & Multi-Tenant Isolation](docs/SECURITY.md)
- [Testing Guide](docs/TESTING.md)
- [Deployment Guide](docs/DEPLOYMENT.md)
- [Weekly Progress](docs/WEEKLY_PROGRESS.md)
- [Final Report & Presentation Outline](docs/FINAL_REPORT_AND_PPT_OUTLINE.md)
