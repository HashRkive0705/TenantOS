import Stripe from 'https://esm.sh/stripe@17.5.0?target=deno';
import { handleCorsPreflight } from '../_shared/cors.ts';
import { createAdminClient, jsonResponse, requireAuthedUser } from '../_shared/supabase.ts';

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return jsonResponse(req, { error: 'Method not allowed' }, 405);

  try {
    const stripeKey = Deno.env.get('STRIPE_SECRET_KEY');
    if (!stripeKey) {
      return jsonResponse(req, { error: 'Stripe test mode is not configured. Add STRIPE_SECRET_KEY in Supabase Edge Function secrets.' }, 501);
    }

    const { user, client } = await requireAuthedUser(req);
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
    const { data: sub } = await admin
      .from('subscriptions')
      .select('id, stripe_subscription_id, plan_key, status')
      .eq('workspace_id', workspaceId)
      .maybeSingle();

    if (!sub?.stripe_subscription_id) {
      return jsonResponse(req, { error: 'No active Stripe subscription is linked to this workspace yet.' }, 400);
    }

    const stripe = new Stripe(stripeKey, { apiVersion: '2025-01-27.acacia' });
    const updated = await stripe.subscriptions.update(sub.stripe_subscription_id, {
      cancel_at_period_end: true,
    });

    await admin
      .from('subscriptions')
      .update({
        cancel_at_period_end: Boolean(updated.cancel_at_period_end),
        status: updated.status,
      })
      .eq('workspace_id', workspaceId);

    await admin.from('audit_logs').insert({
      workspace_id: workspaceId,
      actor_profile_id: user.id,
      actor_email: user.email || '',
      action: 'billing.subscription_cancel_scheduled',
      resource_type: 'subscription',
      resource_id: sub.id,
      outcome: 'success',
      metadata: { planKey: sub.plan_key, stripeSubscriptionId: sub.stripe_subscription_id },
    });

    return jsonResponse(req, {
      cancelAtPeriodEnd: Boolean(updated.cancel_at_period_end),
      status: updated.status,
      currentPeriodEnd: updated.current_period_end ? new Date(updated.current_period_end * 1000).toISOString() : null,
    });
  } catch (err) {
    const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
    return jsonResponse(req, { error: err instanceof Error ? err.message : 'Unable to cancel subscription' }, status);
  }
});
