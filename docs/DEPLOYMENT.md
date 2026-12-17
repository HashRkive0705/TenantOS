# Deployment Guide

## 1. Provision Supabase Backend
1. Create a production Supabase project and note its **Project Ref**, **Project URL**, **Publishable (anon) key**, and **Service Role key**.
2. Push migrations and deploy all 6 Edge Functions:
   ```bash
   ./scripts/setup-supabase.sh <PROJECT_REF>
   ```
   (Or on Windows PowerShell: `.\scripts\setup-supabase.ps1 -ProjectRef <PROJECT_REF>`.)
3. Enable `pg_cron` and `pg_net` in **Supabase Dashboard → Database → Extensions** if not already enabled, so `0005_cron_jobs.sql` scheduled jobs run cleanly.

## 2. Configure Supabase Edge Function Secrets
Set in **Supabase Dashboard → Project Settings → Edge Functions → Secrets** (never commit to Git or prefix with `VITE_`):
- `SUPABASE_SERVICE_ROLE_KEY`
- `CRON_SECRET` (random 32+ byte secret)
- `STRIPE_SECRET_KEY` (Stripe test-mode `sk_test_...` for evaluation)
- `STRIPE_WEBHOOK_SECRET` (`whsec_...` from Stripe webhook endpoint)
- `STRIPE_PRICE_ID` (`price_...` default metered/subscription price)
- `STRIPE_METER_EVENT_NAME` (`tenantos_api_requests`)
- `RESEND_API_KEY` (optional, invitation emails)
- `EMAIL_FROM` (optional, verified sender)

## 3. Configure Stripe Webhook (Test Mode)
In Stripe Dashboard → Developers → Webhooks, point a webhook endpoint to:
`https://<PROJECT_REF>.supabase.co/functions/v1/stripe-webhook`

Subscribe to:
- `checkout.session.completed`
- `invoice.paid`
- `invoice.payment_failed`
- `customer.subscription.updated`
- `customer.subscription.deleted`

## 4. Configure Supabase Auth URLs
In **Supabase Dashboard → Authentication → URL Configuration**:
- **Site URL**: `https://app.yourdomain.com` (or your deployed SPA URL)
- **Redirect URLs**:
  - `https://app.yourdomain.com/auth/callback`
  - `https://app.yourdomain.com/verify-email`
  - `https://app.yourdomain.com/reset-password`
  - Optional wildcard for tenant subdomains: `https://*.yourdomain.com/**`

## 5. Deploy the Static Frontend SPA
TenantOS builds to a static bundle in `dist/` via `npm run build` (served on port `3000` when using `npm start` / `vite preview`). Set only public environment variables in your hosting provider (Cloudflare Pages, Vercel, Netlify, or static container):
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`
- `VITE_APP_BASE_DOMAIN` (optional; enables `<slug>.yourdomain.com` tenant detection alongside `/t/:slug/...`)

Ensure SPA history fallback rewrites all non-file routes to `index.html`.

## 6. Post-Deploy Smoke Checks
1. Run `npm test` against the staging/target Supabase project to confirm all 12 live isolation scenarios pass.
2. Register two test companies via `/register`, verify logo upload to `tenant-branding`, verify private project and channel isolation, and test Stripe Checkout in test mode.
