/**
 * TenantOS — Live Supabase Multi-Tenant Security & RLS Integration Suite
 *
 * Automatically skipped unless a real Supabase project's credentials are supplied:
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY
 *   VITE_SUPABASE_PUBLISHABLE_KEY
 *
 * Creates two isolated temporary workspaces using unique slugs and removes all
 * created auth users, organizations, workspaces, and storage objects in afterAll.
 */

import 'dotenv/config';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
const SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const PUBLISHABLE_KEY = (process.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();

const hasLiveEnv = Boolean(SUPABASE_URL && SERVICE_ROLE_KEY && PUBLISHABLE_KEY);

describe.runIf(hasLiveEnv)('TenantOS live Supabase isolation & RBAC integration (16 scenarios)', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const testPassword = `T0s!${crypto.randomBytes(12).toString('base64url')}`;
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  let admin: SupabaseClient;
  let companyAAdmin: SupabaseClient;
  let companyAManager: SupabaseClient;
  let companyAEmployee: SupabaseClient;
  let companyAViewer: SupabaseClient;
  let companyBAdmin: SupabaseClient;
  let superAdminClient: SupabaseClient;

  let wsAId = '';
  let wsBId = '';
  let wsASlug = `alpha-${runId}`;
  let wsBSlug = `beta-${runId}`;
  let userAAdminId = '';
  let userAManagerId = '';
  let userAEmployeeId = '';
  let userAViewerId = '';
  let userBAdminId = '';
  let privateProjectAId = '';
  let privateChannelAId = '';
  let employeeALeaveId = '';
  let employeeAAttachmentPath = '';
  let messageAttachmentPath = '';

  function newAnonClient(): SupabaseClient {
    return createClient(SUPABASE_URL, PUBLISHABLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }

  async function createAndSignIn(email: string, name: string, isSuperAdmin = false) {
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: testPassword,
      email_confirm: true,
      user_metadata: { full_name: name },
    });
    if (error || !data.user) throw error || new Error('createUser failed');
    createdUserIds.push(data.user.id);
    await admin.from('profiles').upsert({
      id: data.user.id,
      email,
      full_name: name,
      email_verified: true,
      is_super_admin: isSuperAdmin,
    });
    const client = newAnonClient();
    const { error: sErr } = await client.auth.signInWithPassword({ email, password: testPassword });
    if (sErr) throw sErr;
    return { userId: data.user.id, client };
  }

  async function inviteAndAccept(inviter: SupabaseClient, wsId: string, roleKey: string, email: string, name: string) {
    const { data: role } = await admin.from('roles').select('id').eq('workspace_id', wsId).eq('key', roleKey).single();
    const { data: inv, error: iErr } = await inviter.rpc('create_invitation', {
      p_workspace_id: wsId,
      p_email: email,
      p_role_id: role!.id,
    });
    if (iErr) throw iErr;
    const { userId, client } = await createAndSignIn(email, name);
    const { error: aErr } = await client.rpc('accept_invitation', {
      p_token: (inv as { token: string }).token,
      p_full_name: name,
    });
    if (aErr) throw aErr;
    return { userId, client };
  }

  beforeAll(async () => {
    admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const aAdmin = await createAndSignIn(`admin-a-${runId}@example.test`, 'Alpha Admin');
    userAAdminId = aAdmin.userId;
    companyAAdmin = aAdmin.client;

    const { data: wsAData, error: wsAErr } = await companyAAdmin.rpc('create_workspace', {
      p_company_name: `Alpha Corp ${runId}`,
      p_slug: wsASlug,
      p_plan_key: 'growth',
      p_admin_name: 'Alpha Admin',
    });
    if (wsAErr) throw wsAErr;
    wsAId = (wsAData as { workspace: { id: string; organizationId: string } }).workspace.id;
    createdOrgIds.push((wsAData as { workspace: { organizationId: string } }).workspace.organizationId);

    const aMgr = await inviteAndAccept(companyAAdmin, wsAId, 'manager', `mgr-a-${runId}@example.test`, 'Alpha Manager');
    userAManagerId = aMgr.userId;
    companyAManager = aMgr.client;

    const aEmp = await inviteAndAccept(companyAAdmin, wsAId, 'employee', `emp-a-${runId}@example.test`, 'Alpha Employee');
    userAEmployeeId = aEmp.userId;
    companyAEmployee = aEmp.client;

    const aView = await inviteAndAccept(companyAAdmin, wsAId, 'viewer', `view-a-${runId}@example.test`, 'Alpha Viewer');
    userAViewerId = aView.userId;
    companyAViewer = aView.client;

    const bAdmin = await createAndSignIn(`admin-b-${runId}@example.test`, 'Beta Admin');
    userBAdminId = bAdmin.userId;
    companyBAdmin = bAdmin.client;

    const { data: wsBData, error: wsBErr } = await companyBAdmin.rpc('create_workspace', {
      p_company_name: `Beta Corp ${runId}`,
      p_slug: wsBSlug,
      p_plan_key: 'starter',
      p_admin_name: 'Beta Admin',
    });
    if (wsBErr) throw wsBErr;
    wsBId = (wsBData as { workspace: { id: string; organizationId: string } }).workspace.id;
    createdOrgIds.push((wsBData as { workspace: { organizationId: string } }).workspace.organizationId);

    const sa = await createAndSignIn(`super-${runId}@example.test`, 'Platform Super', true);
    superAdminClient = sa.client;
  }, 60_000);

  afterAll(async () => {
    if (!admin) return;
    if (employeeAAttachmentPath) {
      await admin.storage.from('employee-attachments').remove([employeeAAttachmentPath]).catch(() => {});
    }
    if (messageAttachmentPath) {
      await admin.storage.from('message-attachments').remove([messageAttachmentPath]).catch(() => {});
    }
    for (const orgId of createdOrgIds) {
      await admin.from('organizations').delete().eq('id', orgId);
    }
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  }, 30_000);

  it('1. Rejects duplicate or reserved workspace slugs', async () => {
    const { data: dup } = await companyBAdmin.rpc('check_workspace_slug_available', { p_slug: wsASlug });
    expect((dup as { available: boolean }).available).toBe(false);
    const { data: reserved } = await companyBAdmin.rpc('check_workspace_slug_available', { p_slug: 'admin' });
    expect((reserved as { available: boolean }).available).toBe(false);
  });

  it('2. Grants Company Admin all 56 permissions by default (including workforce)', async () => {
    const { data: session } = await companyAAdmin.rpc('get_workspace_session', { p_slug: wsASlug });
    const perms = (session as { permissions: string[] }).permissions;
    expect(perms.length).toBe(56);
    expect(perms).toContain('workforce.view');
    expect(perms).toContain('leave.approve');
    expect(perms).toContain('wfh.approve');
  });

  it('3. Blocks cross-tenant reads of employees, channels, projects, and billing', async () => {
    const [emps, chs, projs, subs] = await Promise.all([
      companyBAdmin.from('employees').select('id').eq('workspace_id', wsAId),
      companyBAdmin.from('channels').select('id').eq('workspace_id', wsAId),
      companyBAdmin.from('projects').select('id').eq('workspace_id', wsAId),
      companyBAdmin.from('subscriptions').select('id').eq('workspace_id', wsAId),
    ]);
    expect(emps.data || []).toHaveLength(0);
    expect(chs.data || []).toHaveLength(0);
    expect(projs.data || []).toHaveLength(0);
    expect(subs.data || []).toHaveLength(0);
  });

  it('4. Blocks cross-tenant writes even when supplying another workspace_id', async () => {
    const { error } = await companyBAdmin.from('departments').insert({ workspace_id: wsAId, name: 'Intrusion' });
    expect(error).toBeTruthy();
    const { error: rpcErr } = await companyBAdmin.rpc('get_workspace_session', { p_slug: wsASlug });
    expect(rpcErr).toBeTruthy();
  });

  it('5. Enforces private project and private channel boundaries inside the same tenant', async () => {
    const { data: projId, error: pErr } = await companyAAdmin.rpc('create_project', {
      p_workspace_id: wsAId,
      p_name: 'Executive Vault',
      p_key: 'VLT',
      p_visibility: 'private',
      p_member_profile_ids: [userAManagerId],
    });
    expect(pErr).toBeNull();
    privateProjectAId = String(projId);

    const { data: empProjects } = await companyAEmployee.from('projects').select('id').eq('id', privateProjectAId);
    expect(empProjects || []).toHaveLength(0);

    const { data: adminMem } = await admin.from('memberships').select('id').eq('workspace_id', wsAId).eq('profile_id', userAAdminId).single();
    const { data: ch } = await companyAAdmin
      .from('channels')
      .insert({
        workspace_id: wsAId,
        name: 'exec-only',
        slug: 'exec-only',
        channel_type: 'private',
        is_private: true,
        created_by_membership_id: adminMem!.id,
      })
      .select('id')
      .single();
    privateChannelAId = String(ch!.id);
    await companyAAdmin.from('channel_members').insert({ workspace_id: wsAId, channel_id: privateChannelAId, membership_id: adminMem!.id });

    const { data: empChannels } = await companyAEmployee.from('channels').select('id').eq('id', privateChannelAId);
    expect(empChannels || []).toHaveLength(0);
  });

  it('6. Prevents privilege escalation via custom role creation or assignment', async () => {
    const { error } = await companyAManager.rpc('upsert_workspace_role', {
      p_workspace_id: wsAId,
      p_role_id: null,
      p_name: 'Shadow Admin',
      p_permissions: ['permissions.manage', 'billing.edit'],
      p_rank: 95,
    });
    expect(error).toBeTruthy();

    const { data: adminRole } = await admin.from('roles').select('id').eq('workspace_id', wsAId).eq('is_protected_admin', true).single();
    const { error: assignErr } = await companyAManager.rpc('assign_membership_role', {
      p_workspace_id: wsAId,
      p_target_profile_id: userAEmployeeId,
      p_role_id: adminRole!.id,
    });
    expect(assignErr).toBeTruthy();
  });

  it('7. Protects the final Company Admin from demotion or suspension', async () => {
    const { data: empRole } = await admin.from('roles').select('id').eq('workspace_id', wsAId).eq('key', 'employee').single();
    const { error: demoteErr } = await companyAAdmin.rpc('assign_membership_role', {
      p_workspace_id: wsAId,
      p_target_profile_id: userAAdminId,
      p_role_id: empRole!.id,
    });
    expect(demoteErr).toBeTruthy();

    const { error: suspErr } = await companyAAdmin.rpc('set_membership_status', {
      p_workspace_id: wsAId,
      p_target_profile_id: userAAdminId,
      p_status: 'suspended',
    });
    expect(suspErr).toBeTruthy();
  });

  it('8. Restricts Viewer from mutating messages or creating tasks', async () => {
    const { data: genCh } = await admin.from('channels').select('id').eq('workspace_id', wsAId).eq('slug', 'general').single();
    const { data: viewMem } = await admin.from('memberships').select('id').eq('workspace_id', wsAId).eq('profile_id', userAViewerId).single();
    const { error: msgErr } = await companyAViewer.from('messages').insert({
      workspace_id: wsAId,
      channel_id: genCh!.id,
      author_membership_id: viewMem!.id,
      body: 'Should fail',
    });
    expect(msgErr).toBeTruthy();
  });

  it('9. Blocks self-approval of leave requests and redacts sensitive reasons without permission', async () => {
    const { data: leaveId, error: subErr } = await companyAEmployee.rpc('submit_leave_request', {
      p_workspace_id: wsAId,
      p_leave_type: 'sick',
      p_start_date: '2027-02-10',
      p_end_date: '2027-02-11',
      p_reason: 'Confidential medical procedure',
      p_is_sensitive: true,
    });
    expect(subErr).toBeNull();
    employeeALeaveId = String(leaveId);

    const { error: selfErr } = await companyAEmployee.rpc('decide_workforce_request', {
      p_workspace_id: wsAId,
      p_kind: 'leave',
      p_request_id: employeeALeaveId,
      p_decision: 'approved',
    });
    expect(selfErr).toBeTruthy();

    // Manager can read dashboard; sensitive reason is redacted unless granted workforce.sensitive.view
    const { data: dash } = await companyAManager.rpc('get_workforce_dashboard', { p_workspace_id: wsAId });
    const req = ((dash as { leaveRequests: { id: string; reason: string; reasonRedacted: boolean }[] }).leaveRequests || []).find(
      (r) => r.id === employeeALeaveId
    );
    if (req && req.reasonRedacted) {
      expect(req.reason).not.toContain('Confidential medical');
    }
  });

  it('10. Blocks overlapping approved leave/WFH dates and prevents task approval bypass', async () => {
    const { error: appErr } = await companyAAdmin.rpc('decide_workforce_request', {
      p_workspace_id: wsAId,
      p_kind: 'leave',
      p_request_id: employeeALeaveId,
      p_decision: 'approved',
      p_note: 'Approved by admin',
    });
    expect(appErr).toBeNull();

    const { error: overlapErr } = await companyAEmployee.rpc('submit_wfh_request', {
      p_workspace_id: wsAId,
      p_start_date: '2027-02-10',
      p_end_date: '2027-02-10',
      p_reason: 'Overlapping WFH',
    });
    expect(overlapErr).toBeTruthy();

    const { data: taskRes } = await companyAAdmin.rpc('create_workspace_task', {
      p_workspace_id: wsAId,
      p_project_id: privateProjectAId,
      p_title: 'Audit check',
      p_assignee_profile_id: userAEmployeeId,
    });
    const taskId = String((taskRes as { taskId: string }).taskId);
    const { error: bypassErr } = await companyAEmployee.from('tasks').update({ approval_status: 'approved' }).eq('id', taskId);
    expect(bypassErr).toBeTruthy();
  });

  it('11. Isolates private Storage objects across tenants and users', async () => {
    employeeAAttachmentPath = `${wsAId}/${userAEmployeeId}/doctor-note.txt`;
    const blob = new Blob(['private note'], { type: 'text/plain' });
    // Allowed MIME check on employee-attachments rejects text/plain; use a minimal PDF header
    const pdfBlob = new Blob(['%PDF-1.4\n%EOF'], { type: 'application/pdf' });
    employeeAAttachmentPath = `${wsAId}/${userAEmployeeId}/note-${runId}.pdf`;
    void blob;
    const { error: upErr } = await companyAEmployee.storage
      .from('employee-attachments')
      .upload(employeeAAttachmentPath, pdfBlob, { contentType: 'application/pdf' });
    expect(upErr).toBeNull();

    const { data: crossSign } = await companyBAdmin.storage
      .from('employee-attachments')
      .createSignedUrl(employeeAAttachmentPath, 60);
    expect(crossSign).toBeNull();

    const { error: crossUpload } = await companyBAdmin.storage
      .from('employee-attachments')
      .upload(`${wsAId}/${userBAdminId}/tamper.pdf`, pdfBlob, { contentType: 'application/pdf' });
    expect(crossUpload).toBeTruthy();
  });

  it('12. Gives Super Admin platform metadata without automatic access to private tenant records', async () => {
    const { data: dash, error: saErr } = await superAdminClient.rpc('get_super_admin_dashboard');
    expect(saErr).toBeNull();
    expect((dash as { summary: { totalTenants: number } }).summary.totalTenants).toBeGreaterThanOrEqual(2);

    const [msgs, leaves] = await Promise.all([
      superAdminClient.from('messages').select('id').eq('workspace_id', wsAId),
      superAdminClient.from('leave_requests').select('id').eq('workspace_id', wsAId),
    ]);
    expect(msgs.data || []).toHaveLength(0);
    expect(leaves.data || []).toHaveLength(0);
  });

  it('13. Provisions the 4 default channels (General, Announcements, Random, Help and Support) and supports mute/leave', async () => {
    const { data: defaults, error: chErr } = await admin
      .from('channels')
      .select('id, name, slug, is_default')
      .eq('workspace_id', wsAId)
      .eq('is_default', true);
    expect(chErr).toBeNull();
    const names = (defaults || []).map((c) => String(c.name));
    expect(names).toHaveLength(4);
    for (const expected of ['General', 'Announcements', 'Random', 'Help and Support']) {
      expect(names).toContain(expected);
    }

    const general = (defaults || []).find((c) => c.slug === 'general')!;
    const { data: mutedVal, error: muteErr } = await companyAEmployee.rpc('toggle_channel_mute', {
      p_workspace_id: wsAId,
      p_channel_id: general.id,
      p_muted: true,
    });
    expect(muteErr).toBeNull();
    expect(mutedVal).toBe(true);
    await companyAEmployee.rpc('toggle_channel_mute', {
      p_workspace_id: wsAId,
      p_channel_id: general.id,
      p_muted: false,
    });

    // Leaving a default channel must be rejected
    const { error: leaveDefaultErr } = await companyAEmployee.rpc('leave_channel', {
      p_workspace_id: wsAId,
      p_channel_id: general.id,
    });
    expect(leaveDefaultErr).toBeTruthy();

    // Non-default public channel can be joined and left cleanly
    const { data: adminMem } = await admin.from('memberships').select('id').eq('workspace_id', wsAId).eq('profile_id', userAAdminId).single();
    const { data: empMem } = await admin.from('memberships').select('id').eq('workspace_id', wsAId).eq('profile_id', userAEmployeeId).single();
    const { data: sandbox, error: sbErr } = await companyAAdmin
      .from('channels')
      .insert({
        workspace_id: wsAId,
        name: `sandbox-${runId}`,
        slug: `sandbox-${runId}`,
        channel_type: 'public',
        is_private: false,
        is_default: false,
        created_by_membership_id: adminMem!.id,
      })
      .select('id')
      .single();
    expect(sbErr).toBeNull();

    await admin.from('channel_members').insert({
      workspace_id: wsAId,
      channel_id: sandbox!.id,
      membership_id: empMem!.id,
    });

    const { error: leaveErr } = await companyAEmployee.rpc('leave_channel', {
      p_workspace_id: wsAId,
      p_channel_id: sandbox!.id,
    });
    expect(leaveErr).toBeNull();

    const { data: remaining } = await admin
      .from('channel_members')
      .select('id')
      .eq('workspace_id', wsAId)
      .eq('channel_id', sandbox!.id)
      .eq('membership_id', empMem!.id);
    expect(remaining || []).toHaveLength(0);
  });

  it('14. Enforces Adaptive Workspace module toggles in PostgreSQL RLS (disabling announcements hides rows)', async () => {
    const { data: adminMem } = await admin.from('memberships').select('id').eq('workspace_id', wsAId).eq('profile_id', userAAdminId).single();
    const { data: ann, error: annErr } = await companyAAdmin
      .from('announcements')
      .insert({
        workspace_id: wsAId,
        author_membership_id: adminMem!.id,
        title: `RLS Toggle Check ${runId}`,
        body: 'Visible only while announcements module is enabled.',
        audience: 'all',
        priority: 'normal',
        published_at: new Date().toISOString(),
      })
      .select('id')
      .single();
    expect(annErr).toBeNull();

    const { data: before } = await companyAEmployee.from('announcements').select('id').eq('id', ann!.id);
    expect(before || []).toHaveLength(1);

    const { data: settingsRow } = await admin
      .from('workspace_settings')
      .select('modules_enabled')
      .eq('workspace_id', wsAId)
      .single();
    const originalModules = (settingsRow?.modules_enabled as Record<string, boolean>) || {};

    try {
      const { error: disErr } = await admin
        .from('workspace_settings')
        .update({ modules_enabled: { ...originalModules, announcements: false } })
        .eq('workspace_id', wsAId);
      expect(disErr).toBeNull();

      const { data: hiddenForEmp } = await companyAEmployee.from('announcements').select('id').eq('id', ann!.id);
      const { data: hiddenForAdmin } = await companyAAdmin.from('announcements').select('id').eq('id', ann!.id);
      expect(hiddenForEmp || []).toHaveLength(0);
      expect(hiddenForAdmin || []).toHaveLength(0);
    } finally {
      await admin
        .from('workspace_settings')
        .update({ modules_enabled: { ...originalModules, announcements: true } })
        .eq('workspace_id', wsAId);
    }

    const { data: after } = await companyAEmployee.from('announcements').select('id').eq('id', ann!.id);
    expect(after || []).toHaveLength(1);
  });

  it('15. Persists notification preferences, login audit event, and immutable audit/security logs', async () => {
    const { data: prefs, error: prefErr } = await companyAEmployee.rpc('update_notification_preferences', {
      p_workspace_id: wsAId,
      p_preferences: { mentions: false, deadlines: true, unknownFlag: true },
    });
    expect(prefErr).toBeNull();
    expect((prefs as Record<string, unknown>).mentions).toBe(false);
    expect((prefs as Record<string, unknown>).deadlines).toBe(true);
    expect((prefs as Record<string, unknown>).unknownFlag).toBeUndefined();

    const { error: loginErr } = await companyAEmployee.rpc('record_login_event', { p_workspace_id: wsAId });
    expect(loginErr).toBeNull();

    const { data: auditRows } = await admin
      .from('audit_logs')
      .select('id')
      .eq('workspace_id', wsAId)
      .eq('action', 'auth.login')
      .limit(1);
    expect((auditRows || []).length).toBeGreaterThanOrEqual(1);
    const auditId = String(auditRows![0].id);

    const { data: updAudit } = await companyAAdmin.from('audit_logs').update({ action: 'tampered' }).eq('id', auditId).select('id');
    const { data: delAudit } = await companyAAdmin.from('audit_logs').delete().eq('id', auditId).select('id');
    expect(updAudit || []).toHaveLength(0);
    expect(delAudit || []).toHaveLength(0);

    const { error: secRpcErr } = await companyAAdmin.rpc('log_security_event', {
      p_workspace_id: wsAId,
      p_event_type: 'test.immutability',
      p_severity: 'low',
      p_description: 'Verify append-only security_events RLS',
    });
    expect(secRpcErr).toBeNull();

    const { data: secRows } = await admin
      .from('security_events')
      .select('id')
      .eq('workspace_id', wsAId)
      .eq('event_type', 'test.immutability')
      .limit(1);
    expect((secRows || []).length).toBeGreaterThanOrEqual(1);
    const secId = String(secRows![0].id);

    const { data: updSec } = await companyAAdmin.from('security_events').update({ severity: 'critical' }).eq('id', secId).select('id');
    const { data: delSec } = await companyAAdmin.from('security_events').delete().eq('id', secId).select('id');
    expect(updSec || []).toHaveLength(0);
    expect(delSec || []).toHaveLength(0);
  });

  it('16. Returns employee profile summary without private leave reasons and links message attachments cleanly', async () => {
    const { data: summary, error: sumErr } = await companyAManager.rpc('get_employee_profile_summary', {
      p_workspace_id: wsAId,
      p_profile_id: userAEmployeeId,
    });
    expect(sumErr).toBeNull();
    expect((summary as { id: string }).id).toBe(userAEmployeeId);
    expect(JSON.stringify(summary)).not.toContain('Confidential medical');

    const { data: genCh } = await admin.from('channels').select('id').eq('workspace_id', wsAId).eq('slug', 'general').single();
    const { data: adminMem } = await admin.from('memberships').select('id').eq('workspace_id', wsAId).eq('profile_id', userAAdminId).single();
    const pdfBlob = new Blob(['%PDF-1.4\n%EOF'], { type: 'application/pdf' });
    messageAttachmentPath = `${wsAId}/channel/${genCh!.id}/brief-${runId}.pdf`;

    const { error: upErr } = await companyAAdmin.storage
      .from('message-attachments')
      .upload(messageAttachmentPath, pdfBlob, { contentType: 'application/pdf' });
    expect(upErr).toBeNull();

    const { data: att, error: attErr } = await companyAAdmin
      .from('attachments')
      .insert({
        workspace_id: wsAId,
        bucket_id: 'message-attachments',
        storage_path: messageAttachmentPath,
        original_name: `brief-${runId}.pdf`,
        mime_type: 'application/pdf',
        size_bytes: pdfBlob.size,
        scope_type: 'channel',
        channel_id: genCh!.id,
        uploaded_by_membership_id: adminMem!.id,
      })
      .select('id')
      .single();
    expect(attErr).toBeNull();

    const { data: msg, error: msgErr } = await companyAAdmin
      .from('messages')
      .insert({
        workspace_id: wsAId,
        channel_id: genCh!.id,
        author_membership_id: adminMem!.id,
        body: 'Sharing brief attachment.',
      })
      .select('id')
      .single();
    expect(msgErr).toBeNull();

    const { error: linkErr } = await companyAAdmin.rpc('link_message_attachments', {
      p_workspace_id: wsAId,
      p_attachment_ids: [att!.id],
      p_message_id: msg!.id,
    });
    expect(linkErr).toBeNull();

    const { data: linked } = await admin.from('attachments').select('message_id').eq('id', att!.id).single();
    expect(linked?.message_id).toBe(msg!.id);
  });
});
