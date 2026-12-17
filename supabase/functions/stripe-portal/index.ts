import Stripe from 'https://esm.sh/stripe@17.5.0?target=deno';
import { handleCorsPreflight } from '../_shared/cors.ts';
import { createAdminClient, jsonResponse, requireAuthedUser, sanitizeRedirectUrl } from '../_shared/supabase.ts';

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return jsonResponse(req, { error: 'Method not allowed' }, 405);

  try {
    const stripeKey = Deno.env.get('STRIPE_SECRET_KEY');
    if (!stripeKey) {
      return jsonResponse(req, { error: 'Stripe test mode is not configured.' }, 501);
    }

    const { client } = await requireAuthedUser(req);
    const body = await req.json().catch(() => ({}));
    const workspaceId = String(body?.workspaceId || '');
    if (!/^[0-9a-f-]{36}$/i.test(workspaceId)) {
      return jsonResponse(req, { error: 'Valid workspaceId is required' }, 400);
    }

    const { data: allowed } = await client.rpc('has_permission', {
      p_workspace_id: workspaceId,
      p_perm: 'billing.edit',
    });
    if (!allowed) {
      return jsonResponse(req, { error: 'Missing permission: billing.edit' }, 403);
    }

    const admin = createAdminClient();
    const { data: sub } = await admin.from('subscriptions').select('stripe_customer_id').eq('workspace_id', workspaceId).maybeSingle();
    const { data: ws } = await admin.from('workspaces').select('slug').eq('id', workspaceId).maybeSingle();
    if (!sub?.stripe_customer_id) {
      return jsonResponse(req, { error: 'No Stripe customer is linked yet. Complete Checkout first.' }, 400);
    }

    const stripe = new Stripe(stripeKey, { apiVersion: '2025-01-27.acacia' });
    const origin = req.headers.get('origin') || 'http://localhost:3000';
    const returnUrl = sanitizeRedirectUrl(body?.returnUrl, `${origin}/t/${ws?.slug || ''}/billing`);
    const portal = await stripe.billingPortal.sessions.create({
      customer: sub.stripe_customer_id,
      return_url: returnUrl,
    });

    return jsonResponse(req, { url: portal.url });
  } catch (err) {
    const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
    return jsonResponse(req, { error: err instanceof Error ? err.message : 'Portal error' }, status);
  }
});
