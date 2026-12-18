# TenantOS — Supabase CLI bootstrap script (Windows PowerShell)
# Prerequisites:
#   1. Install Supabase CLI (https://supabase.com/docs/guides/cli)
#   2. Authenticate with `supabase login`
#   3. Create a Supabase project and note its Project Ref

param(
  [string]$ProjectRef = $env:SUPABASE_PROJECT_REF
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command supabase -ErrorAction SilentlyContinue)) {
  Write-Error "Supabase CLI is not installed. See https://supabase.com/docs/guides/cli"
  exit 1
}

if ([string]::IsNullOrWhiteSpace($ProjectRef)) {
  Write-Error "Usage: .\scripts\setup-supabase.ps1 -ProjectRef <SUPABASE_PROJECT_REF>"
  exit 1
}

Write-Host "==> Linking Supabase project $ProjectRef..." -ForegroundColor Cyan
supabase link --project-ref $ProjectRef

Write-Host "==> Pushing PostgreSQL migrations (schema, RLS, RPCs, Storage, Realtime, Cron)..." -ForegroundColor Cyan
supabase db push

Write-Host "==> Deploying Edge Functions..." -ForegroundColor Cyan
$functions = @(
  "get-public-branding",
  "send-invitation-email",
  "stripe-checkout",
  "stripe-portal",
  "stripe-cancel",
  "stripe-webhook",
  "sync-stripe-usage"
)

foreach ($fn in $functions) {
  if ($fn -eq "stripe-webhook" -or $fn -eq "get-public-branding") {
    supabase functions deploy $fn --no-verify-jwt
  } else {
    supabase functions deploy $fn
  }
}

Write-Host ""
Write-Host "Supabase schema and Edge Functions deployed." -ForegroundColor Green
Write-Host "Next steps:"
Write-Host "  1. Configure Edge Function secrets in Supabase Dashboard -> Edge Functions -> Secrets:"
Write-Host "       SUPABASE_SERVICE_ROLE_KEY, CRON_SECRET, STRIPE_SECRET_KEY (test mode),"
Write-Host "       STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_ID, RESEND_API_KEY (optional)."
Write-Host "  2. Copy .env.example to .env and set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY."
Write-Host "  3. Add http://localhost:3000/auth/callback and your production origin to Supabase Auth -> URL Configuration."
