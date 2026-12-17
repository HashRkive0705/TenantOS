#!/usr/bin/env bash
set -euo pipefail

# TenantOS — Supabase CLI bootstrap script (macOS / Linux)
# Prerequisites:
#   1. Install Supabase CLI (https://supabase.com/docs/guides/cli)
#   2. Authenticate with `supabase login`
#   3. Create a Supabase project and note its Project Ref

if ! command -v supabase >/dev/null 2>&1; then
  echo "Error: Supabase CLI is not installed. See https://supabase.com/docs/guides/cli" >&2
  exit 1
fi

PROJECT_REF="${1:-${SUPABASE_PROJECT_REF:-}}"
if [[ -z "${PROJECT_REF}" ]]; then
  echo "Usage: ./scripts/setup-supabase.sh <SUPABASE_PROJECT_REF>" >&2
  echo "   or: SUPABASE_PROJECT_REF=<ref> ./scripts/setup-supabase.sh" >&2
  exit 1
fi

echo "==> Linking Supabase project ${PROJECT_REF}..."
supabase link --project-ref "${PROJECT_REF}"

echo "==> Pushing PostgreSQL migrations (schema, RLS, RPCs, Storage, Realtime, Cron)..."
supabase db push

echo "==> Deploying Edge Functions..."
FUNCTIONS=(
  "get-public-branding"
  "send-invitation-email"
  "stripe-checkout"
  "stripe-portal"
  "stripe-cancel"
  "stripe-webhook"
  "sync-stripe-usage"
)

for fn in "${FUNCTIONS[@]}"; do
  if [[ "${fn}" == "stripe-webhook" || "${fn}" == "get-public-branding" ]]; then
    supabase functions deploy "${fn}" --no-verify-jwt
  else
    supabase functions deploy "${fn}"
  fi
done

echo ""
echo "Supabase schema and Edge Functions deployed."
echo "Next steps:"
echo "  1. Configure Edge Function secrets in Supabase Dashboard (Project Settings -> Edge Functions -> Secrets):"
echo "       SUPABASE_SERVICE_ROLE_KEY"
echo "       CRON_SECRET"
echo "       STRIPE_SECRET_KEY        (optional, test mode sk_test_...)"
echo "       STRIPE_WEBHOOK_SECRET    (optional, whsec_...)"
echo "       STRIPE_PRICE_ID          (optional, price_...)"
echo "       STRIPE_METER_EVENT_NAME  (default: tenantos_api_requests)"
echo "       RESEND_API_KEY           (optional, invitation emails)"
echo "       EMAIL_FROM               (optional, e.g. TenantOS <no-reply@example.com>)"
echo "  2. Copy .env.example to .env and set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY."
echo "  3. Add your app origin and /auth/callback to Supabase Auth -> URL Configuration."
