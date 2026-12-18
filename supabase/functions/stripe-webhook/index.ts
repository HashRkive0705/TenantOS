import Stripe from 'https://esm.sh/stripe@17.5.0?target=deno';
import { createAdminClient } from '../_shared/supabase.ts';

Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
  }

  const stripeKey = Deno.env.get('STRIPE_SECRET_KEY');
  const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET');
  if (!stripeKey || !webhookSecret) {
    return new Response(JSON.stringify({ error: 'Stripe webhook secrets not configured' }), { status: 501 });
  }

  const signature = req.headers.get('stripe-signature');
  if (!signature) {
    return new Response(JSON.stringify({ error: 'Missing stripe-signature header' }), { status: 400 });
  }

  const rawBody = await req.text();
  const stripe = new Stripe(stripeKey, { apiVersion: '2025-01-27.acacia' });

  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(rawBody, signature, webhookSecret);
  } catch (err) {
    return new Response(JSON.stringify({ error: `Invalid signature: ${err instanceof Error ? err.message : 'unknown'}` }), { status: 400 });
  }

  const admin = createAdminClient();

  // Deduplicate Stripe webhook deliveries using unique stripe_event_id
  const { data: existing } = await admin
    .from('billing_records')
    .select('id')
    .eq('stripe_event_id', event.id)
    .maybeSingle();
  if (existing) {
    return new Response(JSON.stringify({ received: true, duplicate: true }), { status: 200 });
  }

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;
      const workspaceId = session.metadata?.workspace_id;
      const planKey = session.metadata?.plan_key || 'growth';
      if (workspaceId) {
        const { data: plan } = await admin.from('plans').select('monthly_api_limit').eq('key', planKey).maybeSingle();
        await admin.from('subscriptions').update({
          plan_key: planKey,
          status: 'active',
          stripe_customer_id: typeof session.customer === 'string' ? session.customer : undefined,
          stripe_subscription_id: typeof session.subscription === 'string' ? session.subscription : undefined,
        }).eq('workspace_id', workspaceId);
        if (plan) {
          await admin.from('workspaces').update({ plan_key: planKey, monthly_api_limit: plan.monthly_api_limit }).eq('id', workspaceId);
        }
        await admin.from('billing_records').insert({
          workspace_id: workspaceId,
          stripe_event_id: event.id,
          record_type: 'webhook',
          amount_cents: session.amount_total || 0,
          currency: (session.currency || 'usd').slice(0, 3),
          status: 'processed',
          description: `Checkout completed (${planKey})`,
        });
      }
    } else if (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed') {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId = typeof invoice.customer === 'string' ? invoice.customer : '';
      const { data: sub } = await admin.from('subscriptions').select('workspace_id').eq('stripe_customer_id', customerId).maybeSingle();
      if (sub?.workspace_id) {
        await admin.from('billing_records').insert({
          workspace_id: sub.workspace_id,
          stripe_invoice_id: invoice.id,
          stripe_event_id: event.id,
          record_type: 'invoice',
          amount_cents: invoice.amount_paid || invoice.amount_due || 0,
          currency: (invoice.currency || 'usd').slice(0, 3),
          status: event.type === 'invoice.paid' ? 'paid' : 'open',
          description: invoice.lines?.data?.[0]?.description || 'TenantOS metered invoice',
          invoice_url: invoice.hosted_invoice_url || '',
          period_start: invoice.period_start ? new Date(invoice.period_start * 1000).toISOString() : null,
          period_end: invoice.period_end ? new Date(invoice.period_end * 1000).toISOString() : null,
        });
        if (event.type === 'invoice.payment_failed') {
          await admin.from('subscriptions').update({ status: 'past_due' }).eq('workspace_id', sub.workspace_id);
        }
      }
    } else if (event.type === 'customer.subscription.deleted' || event.type === 'customer.subscription.updated') {
      const subscription = event.data.object as Stripe.Subscription;
      const customerId = typeof subscription.customer === 'string' ? subscription.customer : '';
      const statusMap: Record<string, string> = {
        active: 'active',
        trialing: 'trialing',
        past_due: 'past_due',
        canceled: 'canceled',
        incomplete: 'incomplete',
      };
      await admin.from('subscriptions').update({
        status: statusMap[subscription.status] || 'active',
        cancel_at_period_end: Boolean(subscription.cancel_at_period_end),
        current_period_start: new Date(subscription.current_period_start * 1000).toISOString(),
        current_period_end: new Date(subscription.current_period_end * 1000).toISOString(),
      }).eq('stripe_customer_id', customerId);
    }

    return new Response(JSON.stringify({ received: true }), { status: 200 });
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Webhook handling failed' }), { status: 500 });
  }
});
