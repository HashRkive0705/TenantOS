# TenantOS Architecture

## Overview
TenantOS runs as a pure **React 19 + TypeScript + Vite 8** single-page application talking exclusively to **Supabase** (PostgreSQL, Auth, Realtime, Storage, Edge Functions, and `pg_cron`). No custom Node.js HTTP server, custom JWT issuer, or legacy document database exists in the application runtime.

```
Browser SPA (React 19 + Vite, port 3000)
  ├── Supabase Auth (PKCE, JWT, email verification, password reset)
  ├── PostgREST (RLS-protected table queries & mutations)
  ├── PostgreSQL RPCs (atomic provisioning, RBAC guards, workforce workflows, analytics)
  ├── Supabase Realtime (Postgres Changes under RLS, Broadcast typing, Presence)
  ├── Supabase Storage (4 private buckets, <workspace_id>/... RLS, signed URLs)
  └── Supabase Edge Functions (Deno)
        ├── get-public-branding     (anonymous login branding + 10m signed logo/icon)
        ├── send-invitation-email   (optional Resend delivery)
        ├── stripe-checkout         (Stripe test-mode checkout session)
        ├── stripe-portal           (Stripe customer billing portal)
        ├── stripe-webhook          (signature-verified, deduplicated event handler)
        └── sync-stripe-usage       (idempotent metered usage batch sync)
```

## Multi-Tenancy Model
- **Shared PostgreSQL, Strict Logical Isolation**: Every company owns an `organization` and one or more `workspaces` inside a single Supabase project.
- **Path & Subdomain Routing**:
  - Development & preview: `/t/:slug/...`
  - Production wildcard subdomains: `<slug>.<VITE_APP_BASE_DOMAIN>` detected via `detectSubdomainSlug()`.
- **Tenant Context Switching**: Switching workspaces calls `loadWorkspaceSession(slug)`, clears the in-memory membership cache, updates `setApiAuth`, increments `tenantEpoch` in `AuthContext` to remount workspace views, and tears down prior Realtime channels before subscribing to the new workspace.

## Frontend Data Layer
- `src/lib/supabase.ts` — initializes the singleton Supabase client strictly from `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (PKCE enabled). Exports `isSupabaseConfigured` so unconfigured environments render a clear `SupabaseConfigBanner` instead of throwing.
- `src/services/supabaseApi.ts` — maps all UI operations to Supabase PostgREST queries, RPC functions, Storage uploads/signed downloads, CSV exports (with formula-injection neutralization), and Edge Function invocations.
- `src/services/api.ts` — stable re-export facade consumed by page modules.
- `src/context/AuthContext.tsx` — wraps `supabase.auth.onAuthStateChange` and `get_workspace_session`.
- `src/context/SocketContext.tsx` — wraps Supabase Realtime (`postgres_changes`, `broadcast`, `presence`) behind the existing event listener hook interface used by communication and project pages.
- `src/themes/BrandTheme.tsx` — injects per-tenant CSS variables (`--brand-primary`, `--brand-secondary`, `--brand-accent`, `--brand-sidebar`) and Styled Components surfaces with automatic contrast foregrounds.

## Client Storage Policy
`localStorage` is used **only** for the UI theme preference key `tenantos_theme` (plus Supabase Auth's own internal PKCE session tokens). No application records, mock profiles, passwords, or cached tenant tables are stored in `localStorage`.
