import Stripe from 'https://esm.sh/stripe@17.5.0?target=deno';
import { handleCorsPreflight } from '../_shared/cors.ts';
import { createAdminClient, jsonResponse, requireAuthedUser, sanitizeRedirectUrl } from '../_shared/supabase.ts';

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return jsonResponse(req, { error: 'Method not allowed' }, 405);

  try {
    const stripeKey = Deno.env.get('STRIPE_SECRET_KEY');
    const defaultPriceId = Deno.env.get('STRIPE_PRICE_ID');
    if (!stripeKey || !defaultPriceId) {
      return jsonResponse(req, { error: 'Stripe test mode is not configured. Set STRIPE_SECRET_KEY and STRIPE_PRICE_ID in Supabase Edge Function secrets.' }, 501);
    }

    const { user, client } = await requireAuthedUser(req);
    const body = await req.json().catch(() => ({}));
    const workspaceId = String(body?.workspaceId || '');
    const planKey = String(body?.planKey || 'growth');
    if (!/^[0-9a-f-]{36}$/i.test(workspaceId)) {
      return jsonResponse(req, { error: 'Valid workspaceId is required' }, 400);
    }

    const { data: allowed, error: permErr } = await client.rpc('has_permission', {
      p_workspace_id: workspaceId,
      p_perm: 'billing.edit',
    });
    if (permErr || !allowed) {
      return jsonResponse(req, { error: 'Missing permission: billing.edit' }, 403);
    }

    const admin = createAdminClient();
    const { data: ws } = await admin.from('workspaces').select('id, slug, name, contact_email').eq('id', workspaceId).single();
    const { data: sub } = await admin.from('subscriptions').select('*').eq('workspace_id', workspaceId).maybeSingle();
    const { data: plan } = await admin.from('plans').select('stripe_price_id').eq('key', planKey).maybeSingle();

    const stripe = new Stripe(stripeKey, { apiVersion: '2025-01-27.acacia' });
    let customerId = sub?.stripe_customer_id || '';
    if (!customerId) {
      const customer = await stripe.customers.create({
        name: ws?.name || 'TenantOS Workspace',
        email: ws?.contact_email || user.email || undefined,
        metadata: { workspace_id: workspaceId, workspace_slug: ws?.slug || '' },
      });
      customerId = customer.id;
      await admin.from('subscriptions').update({ stripe_customer_id: customerId }).eq('workspace_id', workspaceId);
    }

    const origin = req.headers.get('origin') || 'http://localhost:3000';
    const fallbackUrl = `${origin}/t/${ws?.slug || ''}/billing`;
    const successUrl = sanitizeRedirectUrl(body?.returnUrl, `${fallbackUrl}?checkout=success`);
    const cancelUrl = sanitizeRedirectUrl(body?.cancelUrl, `${fallbackUrl}?checkout=cancelled`);

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: plan?.stripe_price_id || defaultPriceId }],
      success_url: successUrl,
      cancel_url: cancelUrl,
      metadata: { workspace_id: workspaceId, plan_key: planKey },
      subscription_data: { metadata: { workspace_id: workspaceId, plan_key: planKey } },
    });

    return jsonResponse(req, { url: session.url, sessionId: session.id });
  } catch (err) {
    const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
    return jsonResponse(req, { error: err instanceof Error ? err.message : 'Checkout error' }, status);
  }
});
