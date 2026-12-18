-- TenantOS idempotent seed verification
-- Note: Global `plans` (3 tiers) and `permissions` (56 granular keys) are seeded
-- idempotently inside 0001_core_schema.sql.
-- No default user accounts or hardcoded passwords are created here.
-- To create sample development companies, run:
--   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... SEED_PASSWORD=... npm run seed

SELECT count(*) AS seeded_plans FROM public.plans;
SELECT count(*) AS seeded_permissions FROM public.permissions;
