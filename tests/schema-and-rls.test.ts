import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');

const EXPECTED_TABLES = [
  // Identity & tenant (10)
  'organizations',
  'workspaces',
  'workspace_domains',
  'profiles',
  'memberships',
  'roles',
  'permissions',
  'role_permissions',
  'membership_roles',
  'invitations',
  // Employee (4)
  'employees',
  'departments',
  'teams',
  'team_members',
  // Project (8)
  'projects',
  'project_members',
  'project_milestones',
  'tasks',
  'task_assignments',
  'task_comments',
  'task_dependencies',
  'progress_updates',
  // Communication (9)
  'channels',
  'channel_members',
  'messages',
  'message_reactions',
  'message_read_receipts',
  'conversations',
  'conversation_members',
  'direct_messages',
  'attachments',
  // Workforce (6)
  'leave_requests',
  'wfh_requests',
  'leave_policies',
  'leave_balances',
  'approval_history',
  'employee_availability',
  // Enterprise (8)
  'branding_settings',
  'workspace_settings',
  'feature_flags',
  'notifications',
  'announcements',
  'audit_logs',
  'security_events',
  'integrations',
  // Billing (4)
  'plans',
  'subscriptions',
  'usage_events',
  'billing_records',
  // Operational lock table (1)
  'job_locks',
];

function readSql(filename: string): string {
  return fs.readFileSync(path.join(MIGRATIONS_DIR, filename), 'utf8');
}

function collectFiles(dir: string, exts: Set<string>, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git', 'backups', '.local-data'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, exts, out);
    else if (exts.has(path.extname(entry.name).toLowerCase())) out.push(full);
  }
  return out;
}

describe('TenantOS Supabase schema & RLS static audit', () => {
  const schemaSql = readSql('0001_core_schema.sql');
  const rlsSql = readSql('0002_rls_and_helpers.sql');
  const rpcSql = readSql('0003_rpc_functions.sql');
  const storageSql = readSql('0004_storage_and_realtime.sql');
  const cronSql = readSql('0005_cron_jobs.sql');
  const extSql = readSql('0006_enterprise_completeness.sql');

  it('defines all 49 domain tables plus job_locks (50 total)', () => {
    const found = Array.from(schemaSql.matchAll(/CREATE TABLE IF NOT EXISTS public\.([a-z_]+)/g)).map((m) => m[1]);
    expect(EXPECTED_TABLES.length).toBe(50);
    for (const tbl of EXPECTED_TABLES) {
      expect(found, `Missing table public.${tbl}`).toContain(tbl);
    }
  });

  it('uses UUID primary keys across all 50 tables', () => {
    const blocks = schemaSql.split(/CREATE TABLE IF NOT EXISTS public\./g).slice(1);
    expect(blocks.length).toBeGreaterThanOrEqual(50);
    for (const block of blocks) {
      const name = block.match(/^([a-z_]+)/)?.[1] || 'unknown';
      const body = block.slice(0, block.indexOf(');'));
      expect(body, `Table public.${name} must declare a uuid PRIMARY KEY`).toMatch(/\buuid\s+PRIMARY KEY\b/);
    }
  });

  it('enforces tenant-aware composite foreign keys (workspace_id, ...)', () => {
    const compositeFks = schemaSql.match(/FOREIGN KEY \(workspace_id,\s*[a-z_]+\)\s+REFERENCES public\.[a-z_]+\(workspace_id,\s*[a-z_]+\)/g) || [];
    expect(compositeFks.length).toBeGreaterThanOrEqual(35);
  });

  it('enables Row Level Security on every exposed table', () => {
    for (const tbl of EXPECTED_TABLES) {
      const re = new RegExp(`ALTER TABLE public\\.${tbl}\\s+ENABLE ROW LEVEL SECURITY;`);
      expect(rlsSql, `RLS not enabled on public.${tbl}`).toMatch(re);
    }
  });

  it('defines separate SELECT, INSERT, UPDATE, and DELETE policies for every table', () => {
    const policyMap = new Map<string, Set<string>>();
    const re = /CREATE POLICY\s+[a-z0-9_]+\s+ON\s+public\.([a-z_]+)\s+FOR\s+(SELECT|INSERT|UPDATE|DELETE)\b/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(rlsSql)) !== null) {
      const tbl = m[1].toLowerCase();
      const op = m[2].toUpperCase();
      const set = policyMap.get(tbl) || new Set<string>();
      set.add(op);
      policyMap.set(tbl, set);
    }
    for (const tbl of EXPECTED_TABLES) {
      const ops = policyMap.get(tbl) || new Set<string>();
      for (const required of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        expect(ops.has(required), `Missing ${required} RLS policy on public.${tbl}`).toBe(true);
      }
    }
  });

  it('never uses USING (true) or WITH CHECK (true) on tenant-owned tables', () => {
    const allowGlobalRead = new Set(['plans', 'permissions']);
    const statements = rlsSql.split(';');
    for (const stmt of statements) {
      const match = stmt.match(/CREATE POLICY\s+([a-z0-9_]+)\s+ON\s+public\.([a-z_]+)\s+FOR\s+(SELECT|INSERT|UPDATE|DELETE)\b/i);
      if (!match) continue;
      const [, policyName, table, op] = match;
      const hasOpenUsing = /USING\s*\(\s*true\s*\)/i.test(stmt);
      const hasOpenCheck = /WITH CHECK\s*\(\s*true\s*\)/i.test(stmt);
      if (hasOpenUsing) {
        expect(
          allowGlobalRead.has(table.toLowerCase()) && op.toUpperCase() === 'SELECT',
          `Overly permissive USING (true) on ${policyName} (${table} ${op})`
        ).toBe(true);
      }
      expect(hasOpenCheck, `Overly permissive WITH CHECK (true) on ${policyName} (${table} ${op})`).toBe(false);
    }
  });

  it('seeds exactly 3 billing plans and 56 granular permissions', () => {
    for (const plan of ["'starter'", "'growth'", "'enterprise'"]) {
      expect(schemaSql).toContain(plan);
    }
    expect(schemaSql).toContain('4900');
    expect(schemaSql).toContain('19900');
    expect(schemaSql).toContain('59900');

    const permTs = fs.readFileSync(path.join(ROOT, 'src', 'services', 'permissions.ts'), 'utf8');
    const permBlock = permTs.slice(permTs.indexOf('export const PERMISSIONS = {'), permTs.indexOf('} as const;'));
    const keys = Array.from(permBlock.matchAll(/:\s*'([a-z0-9._]+)'/g)).map((m) => m[1]);
    expect(keys.length).toBe(56);
    for (const key of keys) {
      expect(schemaSql, `Permission ${key} missing from SQL seed`).toContain(`'${key}'`);
    }
  });

  it('provisions 4 private (public = false) Storage buckets with separate CRUD policies', () => {
    for (const bucket of ['tenant-branding', 'project-files', 'employee-attachments', 'message-attachments']) {
      expect(storageSql).toContain(`'${bucket}'`);
    }
    expect(storageSql).not.toMatch(/public\s*=\s*true/i);
    const publicFalseCount = (storageSql.match(/\n\s+false,\s*\n/g) || []).length;
    expect(publicFalseCount).toBe(4);
    const storagePolicies = storageSql.match(/CREATE POLICY\s+storage_[a-z_]+\s+ON\s+storage\.objects\s+FOR\s+(SELECT|INSERT|UPDATE|DELETE)/g) || [];
    expect(storagePolicies.length).toBe(16);
  });

  it('contains critical atomic RPCs and pg_cron schedules with safe search_path', () => {
    for (const fn of [
      'create_workspace',
      'get_workspace_session',
      'upsert_workspace_role',
      'assign_membership_role',
      'set_membership_status',
      'create_invitation',
      'accept_invitation',
      'create_project',
      'create_workspace_task',
      'submit_leave_request',
      'submit_wfh_request',
      'decide_workforce_request',
      'set_daily_availability',
      'get_workforce_dashboard',
      'get_super_admin_dashboard',
      'super_admin_update_workspace',
    ]) {
      expect(rpcSql, `Missing RPC public.${fn}`).toContain(`FUNCTION public.${fn}(`);
    }
    expect(rpcSql).toMatch(/SET search_path = public/);
    expect(cronSql).toContain('cron.schedule');
  });

  it('completely removes legacy backend packages, env vars, and server files', () => {
    expect(fs.existsSync(path.join(ROOT, 'backend'))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, 'server.ts'))).toBe(false);

    const legacyPattern = new RegExp(
      [
        'mongo' + 'db',
        'mong' + 'oose',
        'grid' + 'fs',
        'socket\\.io',
        '\\bexp' + 'ress\\b',
        '\\bbc' + 'rypt\\b',
        'jsonweb' + 'token',
      ].join('|'),
      'i'
    );

    const checkPaths = [
      path.join(ROOT, 'package.json'),
      path.join(ROOT, '.env.example'),
      path.join(ROOT, 'index.html'),
      path.join(ROOT, 'metadata.json'),
      path.join(ROOT, 'vite.config.ts'),
      ...collectFiles(path.join(ROOT, 'src'), new Set(['.ts', '.tsx', '.css', '.json'])),
      ...collectFiles(path.join(ROOT, 'supabase'), new Set(['.sql', '.ts', '.toml'])),
      ...collectFiles(path.join(ROOT, 'scripts'), new Set(['.ts', '.sh', '.ps1'])),
    ];

    for (const file of checkPaths) {
      if (!fs.existsSync(file)) continue;
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `Legacy reference found in ${path.relative(ROOT, file)}`).not.toMatch(legacyPattern);
    }
  });

  it('never exposes privileged secrets under VITE_ prefix in client code or .env.example', () => {
    const forbiddenClient = /VITE_(SUPABASE_SERVICE_ROLE|SERVICE_ROLE|STRIPE_SECRET|STRIPE_WEBHOOK|CRON_SECRET|RESEND_API)/i;
    const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
    expect(envExample).not.toMatch(forbiddenClient);
    expect(envExample).toContain('VITE_SUPABASE_URL');
    expect(envExample).toContain('VITE_SUPABASE_PUBLISHABLE_KEY');

    for (const file of collectFiles(path.join(ROOT, 'src'), new Set(['.ts', '.tsx']))) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `Forbidden VITE_ secret in ${path.relative(ROOT, file)}`).not.toMatch(forbiddenClient);
      expect(content, `Direct service_role key usage in ${path.relative(ROOT, file)}`).not.toMatch(/sk_live_|sk_test_|whsec_/);
    }
  });

  it('provisions exact 4 default channels and migration 0006 backend enforcement RPCs', () => {
    for (const ch of ["'General'", "'Announcements'", "'Random'", "'Help and Support'"]) {
      expect(extSql, `Missing default channel ${ch} in 0006_enterprise_completeness.sql`).toContain(ch);
    }
    expect(extSql).toContain('AS RESTRICTIVE');
    for (const fn of [
      'is_module_enabled',
      'notify_approaching_deadlines',
      'link_message_attachments',
      'get_employee_profile_summary',
      'record_login_event',
      'update_notification_preferences',
      'leave_channel',
      'toggle_channel_mute',
    ]) {
      expect(extSql, `Missing RPC/function public.${fn} in 0006`).toContain(`FUNCTION public.${fn}(`);
    }
  });

  it('keeps audit_logs and security_events immutable on UPDATE and DELETE', () => {
    const combined = `${rlsSql}\n${extSql}`;
    for (const tbl of ['audit_logs', 'security_events']) {
      for (const op of ['UPDATE', 'DELETE']) {
        const re = new RegExp(`CREATE POLICY\\s+[a-z0-9_]+\\s+ON\\s+public\\.${tbl}\\s+FOR\\s+${op}[^;]*USING\\s*\\(\\s*false\\s*\\)`, 'i');
        expect(combined, `Expected immutable ${op} USING (false) policy on public.${tbl}`).toMatch(re);
      }
    }
    // Ensure migration 0006 does not weaken those policies
    expect(extSql).not.toMatch(/DROP POLICY[^;]+ON\s+public\.(audit_logs|security_events)\b/i);
  });

  it('includes stripe-cancel Edge Function and safe unseed script', () => {
    expect(fs.existsSync(path.join(ROOT, 'supabase', 'functions', 'stripe-cancel', 'index.ts'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'scripts', 'unseed-supabase.ts'))).toBe(true);
    const unseedSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'unseed-supabase.ts'), 'utf8');
    expect(unseedSrc).toContain('--confirm');
  });

  it('forbids dangerouslySetInnerHTML and restricts localStorage to tenantos_theme', () => {
    for (const file of collectFiles(path.join(ROOT, 'src'), new Set(['.ts', '.tsx']))) {
      const rel = path.relative(ROOT, file);
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `Forbidden dangerouslySetInnerHTML in ${rel}`).not.toContain('dangerouslySetInnerHTML');
      if (content.includes('localStorage')) {
        const lines = content.split('\n').filter((line) => line.includes('localStorage'));
        expect(rel.endsWith(path.join('context', 'AuthContext.tsx')), `Unexpected localStorage in ${rel}`).toBe(true);
        for (const line of lines) {
          expect(line, `localStorage must only reference tenantos_theme in ${rel}: ${line}`).toContain('tenantos_theme');
        }
      }
    }
  });
});
