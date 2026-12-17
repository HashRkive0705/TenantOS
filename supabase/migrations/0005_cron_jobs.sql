-- =============================================================================
-- TenantOS — Migration 0005: Supabase Cron (pg_cron + pg_net) Scheduled Jobs
-- =============================================================================
-- Schedules hourly metered usage sync via the `sync-stripe-usage` Edge Function.
-- Guarded cleanly so local/free-tier environments without pg_cron/pg_net do not
-- fail migration. Store `tenantos_functions_url` and `tenantos_cron_secret` in
-- Supabase Vault (Dashboard -> Integrations -> Vault) before enabling.
-- =============================================================================

-- Atomic job lock helper used by sync-stripe-usage Edge Function (service role)
CREATE OR REPLACE FUNCTION public.acquire_job_lock(
  p_job_name text,
  p_ttl_seconds integer DEFAULT 300,
  p_owner text DEFAULT 'edge-function'
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count integer := 0;
BEGIN
  INSERT INTO public.job_locks (job_name, locked_until, locked_by, updated_at)
  VALUES (p_job_name, now() + make_interval(secs => p_ttl_seconds), p_owner, now())
  ON CONFLICT (job_name) DO UPDATE
    SET locked_until = EXCLUDED.locked_until,
        locked_by = EXCLUDED.locked_by,
        updated_at = now()
    WHERE public.job_locks.locked_until < now();

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_job_lock(p_job_name text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  DELETE FROM public.job_locks WHERE job_name = p_job_name;
$$;

REVOKE ALL ON FUNCTION public.acquire_job_lock(text, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_job_lock(text) FROM PUBLIC, anon, authenticated;

-- Optional: register pg_cron job if pg_cron, pg_net, and vault are installed
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     AND EXISTS (SELECT 1 FROM information_schema.views WHERE table_schema = 'vault' AND table_name = 'decrypted_secrets') THEN
    PERFORM cron.unschedule('tenantos-sync-stripe-usage')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'tenantos-sync-stripe-usage');

    PERFORM cron.schedule(
      'tenantos-sync-stripe-usage',
      '0 * * * *',
      $cron$
      SELECT net.http_post(
        url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'tenantos_functions_url' LIMIT 1) || '/sync-stripe-usage',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'tenantos_cron_secret' LIMIT 1)
        ),
        body := '{"source":"pg_cron"}'::jsonb
      )
      WHERE EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'tenantos_functions_url')
        AND EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'tenantos_cron_secret');
      $cron$
    );
  END IF;
END;
$$;
