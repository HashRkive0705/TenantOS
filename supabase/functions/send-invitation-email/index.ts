import { handleCorsPreflight } from '../_shared/cors.ts';
import { jsonResponse, requireAuthedUser } from '../_shared/supabase.ts';

// Optional invitation email relay via Resend API when RESEND_API_KEY is configured.
// If unset, returns { sent: false } so the caller can share the copyable invitation URL directly.
Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return jsonResponse(req, { error: 'Method not allowed' }, 405);

  try {
    const { client } = await requireAuthedUser(req);
    const body = await req.json().catch(() => ({}));
    const workspaceId = String(body?.workspaceId || '');
    const email = String(body?.email || '').trim().toLowerCase();
    const workspaceName = String(body?.workspaceName || 'TenantOS').slice(0, 120);
    const roleName = String(body?.roleName || 'Member').slice(0, 80);
    const inviteUrl = String(body?.inviteUrl || '');

    if (!/^[0-9a-f-]{36}$/i.test(workspaceId) || !email || !inviteUrl.startsWith('http')) {
      return jsonResponse(req, { error: 'Invalid invitation email payload' }, 400);
    }

    const { data: allowed } = await client.rpc('has_permission', {
      p_workspace_id: workspaceId,
      p_perm: 'users.invite',
    });
    if (!allowed) {
      return jsonResponse(req, { error: 'Missing permission: users.invite' }, 403);
    }

    const resendKey = Deno.env.get('RESEND_API_KEY');
    const fromEmail = Deno.env.get('EMAIL_FROM') || 'TenantOS <no-reply@tenantos.app>';
    if (!resendKey) {
      return jsonResponse(req, {
        sent: false,
        reason: 'Email provider not configured; share the generated invitation link directly.',
      });
    }

    const safeName = workspaceName.replace(/[<>&"]/g, '');
    const safeRole = roleName.replace(/[<>&"]/g, '');
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [email],
        subject: `You're invited to join ${safeName} on TenantOS`,
        text: `You have been invited to join ${safeName} as ${safeRole}.\n\nAccept your invitation:\n${inviteUrl}\n\nThis link expires in 7 days.`,
      }),
    });

    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      return jsonResponse(req, { sent: false, reason: `Provider rejected request (${resp.status})`, detail: detail.slice(0, 200) }, 200);
    }

    return jsonResponse(req, { sent: true });
  } catch (err) {
    const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
    return jsonResponse(req, { error: err instanceof Error ? err.message : 'Unable to send email' }, status);
  }
});
