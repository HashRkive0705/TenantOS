/**
 * TenantOS — Optional Supabase Seed Script
 *
 * Seeds two sample fictional workspaces ("Apex Orbital" and "Beacon Telemetry")
 * with distinct roles using Supabase Auth Admin API + the atomic create_workspace
 * RPC so local/staging testing never relies on hardcoded credentials.
 *
 * Required environment variables (supplied via your ignored .env file or shell):
 *   SUPABASE_URL              - Project URL (https://<ref>.supabase.co)
 *   SUPABASE_SERVICE_ROLE_KEY - Service role key (NEVER commit or expose with VITE_)
 *   SEED_PASSWORD             - Initial password (min 12 chars) for generated seed users
 *
 * Optional:
 *   SEED_SUPER_ADMIN_EMAIL    - If set, creates/promotes a platform Super Admin account
 *                               with NO automatic access to confidential tenant records.
 *
 * Usage:
 *   npm run seed
 *   npm run unseed -- --confirm   (removes only the two seeded .example workspaces)
 */

import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
const SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const PUBLISHABLE_KEY = (process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
const SEED_PASSWORD = (process.env.SEED_PASSWORD || '').trim();
const SUPER_ADMIN_EMAIL = (process.env.SEED_SUPER_ADMIN_EMAIL || '').trim().toLowerCase();

if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !PUBLISHABLE_KEY) {
  console.error(
    'Missing required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and VITE_SUPABASE_PUBLISHABLE_KEY.\n' +
      'Configure them in your local .env file and re-run.'
  );
  process.exit(1);
}

if (SEED_PASSWORD.length < 12) {
  console.error('SEED_PASSWORD must be provided via environment variable and be at least 12 characters long.');
  process.exit(1);
}

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function createUserClient() {
  return createClient(SUPABASE_URL, PUBLISHABLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function ensureAuthUser(email: string, fullName: string, isSuperAdmin = false): Promise<string> {
  const { data: list, error: listErr } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
  if (listErr) throw listErr;
  const existing = list.users.find((u) => (u.email || '').toLowerCase() === email.toLowerCase());
  let userId = existing?.id;

  if (!userId) {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: SEED_PASSWORD,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });
    if (error || !data.user) throw error || new Error(`Failed to create user ${email}`);
    userId = data.user.id;
  }

  await admin.from('profiles').upsert(
    {
      id: userId,
      email: email.toLowerCase(),
      full_name: fullName,
      email_verified: true,
      ...(isSuperAdmin ? { is_super_admin: true } : {}),
    },
    { onConflict: 'id' }
  );

  return userId;
}

interface CompanySpec {
  name: string;
  slug: string;
  industry: string;
  size: string;
  plan: 'starter' | 'growth' | 'enterprise';
  primaryColor: string;
  adminEmail: string;
  adminName: string;
  members: { email: string; name: string; roleKey: 'manager' | 'employee' | 'viewer'; designation: string }[];
  projectName: string;
  projectKey: string;
}

const COMPANIES: CompanySpec[] = [
  {
    name: 'Apex Orbital',
    slug: 'apex-orbital',
    industry: 'Aerospace Systems',
    size: '51-200',
    plan: 'growth',
    primaryColor: '#6366F1',
    adminEmail: 'admin@apex-orbital.example',
    adminName: 'Maya Lin',
    members: [
      { email: 'manager@apex-orbital.example', name: 'Devon Brooks', roleKey: 'manager', designation: 'Flight Operations Manager' },
      { email: 'engineer@apex-orbital.example', name: 'Priya Nair', roleKey: 'employee', designation: 'Telemetry Engineer' },
      { email: 'viewer@apex-orbital.example', name: 'Samira Haddad', roleKey: 'viewer', designation: 'Compliance Observer' },
    ],
    projectName: 'Telemetry Core',
    projectKey: 'TLM',
  },
  {
    name: 'Beacon Telemetry',
    slug: 'beacon-telemetry',
    industry: 'Maritime IoT',
    size: '11-50',
    plan: 'starter',
    primaryColor: '#0EA5E9',
    adminEmail: 'admin@beacon-telemetry.example',
    adminName: 'Jonas Berg',
    members: [
      { email: 'manager@beacon-telemetry.example', name: 'Elena Costa', roleKey: 'manager', designation: 'Engineering Lead' },
      { email: 'analyst@beacon-telemetry.example', name: 'Taro Sato', roleKey: 'employee', designation: 'Data Analyst' },
    ],
    projectName: 'Harbor Mesh',
    projectKey: 'HBM',
  },
];

async function seedCompany(spec: CompanySpec) {
  await ensureAuthUser(spec.adminEmail, spec.adminName);

  const client = createUserClient();
  const { error: signErr } = await client.auth.signInWithPassword({
    email: spec.adminEmail,
    password: SEED_PASSWORD,
  });
  if (signErr) throw signErr;

  const { data: existingWs } = await admin.from('workspaces').select('id').eq('slug', spec.slug).maybeSingle();
  let workspaceId = existingWs?.id as string | undefined;

  if (!workspaceId) {
    const { data: created, error: rpcErr } = await client.rpc('create_workspace', {
      p_company_name: spec.name,
      p_slug: spec.slug,
      p_industry: spec.industry,
      p_size: spec.size,
      p_plan_key: spec.plan,
      p_contact_email: spec.adminEmail,
      p_admin_name: spec.adminName,
      p_logo_url: '',
    });
    if (rpcErr || !created) throw rpcErr || new Error(`create_workspace failed for ${spec.slug}`);
    workspaceId = (created as { workspace?: { id?: string } }).workspace?.id;
    console.log(`Created workspace ${spec.name} (/t/${spec.slug})`);
  } else {
    console.log(`Workspace ${spec.name} (/t/${spec.slug}) already exists; skipping provisioning.`);
  }

  if (!workspaceId) throw new Error(`Missing workspaceId for ${spec.slug}`);

  await admin.from('branding_settings').update({ primary_color: spec.primaryColor }).eq('workspace_id', workspaceId);

  const { data: roles } = await admin.from('roles').select('id, key').eq('workspace_id', workspaceId);
  const roleByKey = new Map((roles || []).map((r) => [String(r.key), String(r.id)]));

  const memberProfileIds: string[] = [];
  for (const m of spec.members) {
    const uid = await ensureAuthUser(m.email, m.name);
    memberProfileIds.push(uid);

    const { data: existingMem } = await admin
      .from('memberships')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('profile_id', uid)
      .maybeSingle();

    if (!existingMem) {
      const roleId = roleByKey.get(m.roleKey);
      if (!roleId) continue;
      const { data: inv, error: invErr } = await client.rpc('create_invitation', {
        p_workspace_id: workspaceId,
        p_email: m.email,
        p_role_id: roleId,
        p_designation: m.designation,
      });
      if (invErr) throw invErr;

      const memberClient = createUserClient();
      await memberClient.auth.signInWithPassword({ email: m.email, password: SEED_PASSWORD });
      const { error: accErr } = await memberClient.rpc('accept_invitation', {
        p_token: (inv as { token: string }).token,
        p_full_name: m.name,
      });
      if (accErr) throw accErr;
      await memberClient.auth.signOut();
      console.log(`  Added ${m.email} (${m.roleKey})`);
    }
  }

  const { data: existingProj } = await admin
    .from('projects')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('key', spec.projectKey)
    .maybeSingle();

  if (!existingProj) {
    const { data: projId, error: pErr } = await client.rpc('create_project', {
      p_workspace_id: workspaceId,
      p_name: spec.projectName,
      p_key: spec.projectKey,
      p_description: `Sample private project for ${spec.name}.`,
      p_visibility: 'private',
      p_member_profile_ids: memberProfileIds,
    });
    if (pErr) throw pErr;
    await client.rpc('create_workspace_task', {
      p_workspace_id: workspaceId,
      p_project_id: projId,
      p_title: 'Verify row-level security baseline',
      p_description: 'Confirm cross-tenant queries and private storage URLs are scoped cleanly.',
      p_status: 'in_progress',
      p_priority: 'high',
      p_assignee_profile_id: memberProfileIds[0] || null,
    });
    console.log(`  Seeded project ${spec.projectKey} with starter task`);
  }

  // Look up active memberships keyed by profile_id
  const { data: memberships } = await admin
    .from('memberships')
    .select('id, profile_id')
    .eq('workspace_id', workspaceId);
  const memByProfile = new Map((memberships || []).map((m) => [String(m.profile_id), String(m.id)]));
  const adminProfileId = (await client.auth.getUser()).data.user?.id || '';
  const adminMemId = memByProfile.get(adminProfileId);
  const managerSpec = spec.members.find((m) => m.roleKey === 'manager');
  const employeeSpec = spec.members.find((m) => m.roleKey === 'employee');
  const managerIdx = managerSpec ? spec.members.indexOf(managerSpec) : -1;
  const employeeIdx = employeeSpec ? spec.members.indexOf(employeeSpec) : -1;
  const managerMemId = managerIdx >= 0 ? memByProfile.get(memberProfileIds[managerIdx]) : undefined;
  const employeeMemId = employeeIdx >= 0 ? memByProfile.get(memberProfileIds[employeeIdx]) : undefined;

  // Idempotent [TEST] department
  const deptName = '[TEST] Operations';
  let { data: dept } = await admin
    .from('departments')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('name', deptName)
    .maybeSingle();
  if (!dept) {
    const { data: insertedDept, error: dErr } = await admin
      .from('departments')
      .insert({
        workspace_id: workspaceId,
        name: deptName,
        description: 'Sample development seed department for testing.',
        lead_membership_id: managerMemId || adminMemId || null,
      })
      .select('id')
      .single();
    if (dErr) throw dErr;
    dept = insertedDept;
  }

  // Idempotent [TEST] team & memberships
  const teamName = '[TEST] Core Team';
  let { data: team } = await admin
    .from('teams')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('name', teamName)
    .maybeSingle();
  if (!team) {
    const { data: insertedTeam, error: tErr } = await admin
      .from('teams')
      .insert({
        workspace_id: workspaceId,
        department_id: dept.id,
        name: teamName,
        description: 'Sample development seed team.',
        lead_membership_id: managerMemId || adminMemId || null,
      })
      .select('id')
      .single();
    if (tErr) throw tErr;
    team = insertedTeam;
  }

  const teamRoster: { membershipId: string; isManager: boolean }[] = [];
  if (adminMemId) teamRoster.push({ membershipId: adminMemId, isManager: true });
  if (managerMemId) teamRoster.push({ membershipId: managerMemId, isManager: true });
  if (employeeMemId) teamRoster.push({ membershipId: employeeMemId, isManager: false });
  if (teamRoster.length > 0) {
    const { error: tmErr } = await admin.from('team_members').upsert(
      teamRoster.map((r) => ({
        workspace_id: workspaceId,
        team_id: team!.id,
        membership_id: r.membershipId,
        is_manager: r.isManager,
      })),
      { onConflict: 'workspace_id,team_id,membership_id', ignoreDuplicates: true }
    );
    if (tmErr) throw tmErr;
  }

  // Assign seed members to the [TEST] department if unassigned
  const assignMemIds = [managerMemId, employeeMemId].filter((id): id is string => Boolean(id));
  if (assignMemIds.length > 0) {
    await admin
      .from('employees')
      .update({ department_id: dept.id })
      .eq('workspace_id', workspaceId)
      .in('membership_id', assignMemIds)
      .is('department_id', null);
  }

  // Idempotent sample messages in #general
  const { data: generalCh } = await admin
    .from('channels')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('slug', 'general')
    .maybeSingle();
  if (generalCh && adminMemId) {
    const { count: msgCount } = await admin
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .eq('channel_id', generalCh.id);
    if (!msgCount || msgCount === 0) {
      const sampleMessages = [
        {
          workspace_id: workspaceId,
          channel_id: generalCh.id,
          author_membership_id: adminMemId,
          body: `[TEST] Welcome to the ${spec.name} workspace. Review pinned channels and project boards to get started.`,
        },
        ...(managerMemId
          ? [
              {
                workspace_id: workspaceId,
                channel_id: generalCh.id,
                author_membership_id: managerMemId,
                body: `[TEST] ${spec.projectName} (${spec.projectKey}) is active for development testing.`,
              },
            ]
          : []),
      ];
      const { error: mErr } = await admin.from('messages').insert(sampleMessages);
      if (mErr) throw mErr;
    }
  }

  // Idempotent [TEST] announcement
  const annTitle = `[TEST] Welcome to ${spec.name}`;
  if (adminMemId) {
    const { data: existingAnn } = await admin
      .from('announcements')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('title', annTitle)
      .maybeSingle();
    if (!existingAnn) {
      const { error: aErr } = await admin.from('announcements').insert({
        workspace_id: workspaceId,
        author_membership_id: adminMemId,
        title: annTitle,
        body: 'This is an optional development seed announcement. Remove seeded data anytime with `npm run unseed -- --confirm`.',
        audience: 'all',
        priority: 'normal',
        published_at: new Date().toISOString(),
      });
      if (aErr) throw aErr;
    }
  }

  // Idempotent sample pending leave request for the first employee member
  if (employeeSpec && employeeMemId) {
    const { data: existingLeave } = await admin
      .from('leave_requests')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('membership_id', employeeMemId)
      .eq('start_date', '2027-04-14')
      .maybeSingle();
    if (!existingLeave) {
      const empClient = createUserClient();
      const { error: eSignErr } = await empClient.auth.signInWithPassword({
        email: employeeSpec.email,
        password: SEED_PASSWORD,
      });
      if (eSignErr) throw eSignErr;
      const { error: lErr } = await empClient.rpc('submit_leave_request', {
        p_workspace_id: workspaceId,
        p_leave_type: 'annual',
        p_start_date: '2027-04-14',
        p_end_date: '2027-04-15',
        p_reason: '[TEST] Sample pending leave request for approval testing.',
        p_is_sensitive: false,
      });
      await empClient.auth.signOut();
      if (lErr) throw lErr;
    }
  }

  await client.auth.signOut();
}

async function main() {
  if (SUPER_ADMIN_EMAIL) {
    await ensureAuthUser(SUPER_ADMIN_EMAIL, 'Platform Super Admin', true);
    console.log(`Ensured platform Super Admin: ${SUPER_ADMIN_EMAIL}`);
  }
  for (const company of COMPANIES) {
    await seedCompany(company);
  }
  console.log('Seed completed cleanly.');
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
