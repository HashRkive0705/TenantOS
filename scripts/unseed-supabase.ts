/**
 * TenantOS — Safe Development Seed Cleanup Script
 *
 * Removes ONLY the two fictional seed workspaces ("apex-orbital" and
 * "beacon-telemetry"), their organizations, all storage objects stored under
 * their workspace prefixes, and Supabase Auth users whose email ends with
 * "@apex-orbital.example" or "@beacon-telemetry.example".
 *
 * Real customer workspaces, real user accounts, and any promoted Platform
 * Super Admin outside those two .example domains are never touched.
 *
 * Required environment variables (supplied via your ignored .env file or shell):
 *   SUPABASE_URL              - Project URL (https://<ref>.supabase.co)
 *   SUPABASE_SERVICE_ROLE_KEY - Service role key (NEVER commit or expose with VITE_)
 *
 * Usage:
 *   npm run unseed -- --confirm
 */

import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';

const TARGET_SLUGS = ['apex-orbital', 'beacon-telemetry'] as const;
const TARGET_EMAIL_SUFFIXES = ['@apex-orbital.example', '@beacon-telemetry.example'] as const;
const STORAGE_BUCKETS = [
  'tenant-branding',
  'project-files',
  'employee-attachments',
  'message-attachments',
] as const;

if (!process.argv.includes('--confirm')) {
  console.error(
    'Refusing to remove seeded data without explicit confirmation.\n' +
      'Run: npm run unseed -- --confirm'
  );
  process.exit(1);
}

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
const SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
  console.error(
    'Missing required env vars: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.\n' +
      'Configure them in your local .env file and re-run.'
  );
  process.exit(1);
}

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function collectBucketPaths(bucket: string, prefix: string): Promise<string[]> {
  const paths: string[] = [];
  const limit = 100;
  let offset = 0;

  while (true) {
    const { data, error } = await admin.storage.from(bucket).list(prefix, { limit, offset });
    if (error) {
      if (/not found/i.test(error.message)) return paths;
      throw error;
    }
    if (!data || data.length === 0) break;

    for (const entry of data) {
      if (!entry.name) continue;
      const fullPath = `${prefix}/${entry.name}`;
      if (entry.id === null || entry.metadata === null) {
        const nested = await collectBucketPaths(bucket, fullPath);
        paths.push(...nested);
      } else {
        paths.push(fullPath);
      }
    }

    if (data.length < limit) break;
    offset += limit;
  }

  return paths;
}

async function purgeWorkspaceStorage(workspaceId: string): Promise<number> {
  let removed = 0;
  for (const bucket of STORAGE_BUCKETS) {
    const paths = await collectBucketPaths(bucket, workspaceId);
    for (let i = 0; i < paths.length; i += 100) {
      const batch = paths.slice(i, i + 100);
      const { error } = await admin.storage.from(bucket).remove(batch);
      if (error) throw error;
      removed += batch.length;
    }
  }
  return removed;
}

function isSeedEmail(email: string | undefined): boolean {
  const normalized = (email || '').trim().toLowerCase();
  return TARGET_EMAIL_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

async function main() {
  const { data: workspaces, error: wsErr } = await admin
    .from('workspaces')
    .select('id, slug, organization_id')
    .in('slug', [...TARGET_SLUGS]);

  if (wsErr) throw wsErr;

  const matchedWorkspaces = (workspaces || []) as { id: string; slug: string; organization_id: string }[];
  let removedObjects = 0;
  const orgIds = new Set<string>();

  for (const ws of matchedWorkspaces) {
    removedObjects += await purgeWorkspaceStorage(ws.id);
    if (ws.organization_id) orgIds.add(ws.organization_id);
  }

  for (const ws of matchedWorkspaces) {
    const { error } = await admin.from('workspaces').delete().eq('id', ws.id);
    if (error) throw error;
    console.log(`Removed workspace /t/${ws.slug} (${ws.id})`);
  }

  for (const orgId of orgIds) {
    const { data: remaining, error: remErr } = await admin
      .from('workspaces')
      .select('id')
      .eq('organization_id', orgId)
      .limit(1);
    if (remErr) throw remErr;
    if (!remaining || remaining.length === 0) {
      const { error } = await admin.from('organizations').delete().eq('id', orgId);
      if (error) throw error;
    }
  }

  const userIdsToDelete: { id: string; email: string }[] = [];
  let page = 1;
  const perPage = 200;

  while (true) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) throw error;
    const users = data.users || [];
    for (const user of users) {
      if (isSeedEmail(user.email)) {
        userIdsToDelete.push({ id: user.id, email: user.email || user.id });
      }
    }
    if (users.length < perPage) break;
    page += 1;
  }

  for (const target of userIdsToDelete) {
    const { error } = await admin.auth.admin.deleteUser(target.id);
    if (error) throw error;
  }

  console.log(
    `Unseed completed cleanly: ${matchedWorkspaces.length} workspace(s), ` +
      `${removedObjects} storage object(s), and ${userIdsToDelete.length} test auth user(s) removed.`
  );
}

main().catch((err) => {
  console.error('Unseed failed:', err);
  process.exit(1);
});
