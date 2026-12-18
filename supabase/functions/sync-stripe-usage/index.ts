import Stripe from 'https://esm.sh/stripe@17.5.0?target=deno';
import { handleCorsPreflight } from '../_shared/cors.ts';
import { createAdminClient, jsonResponse, requireAuthedUser, timingSafeEqual } from '../_shared/supabase.ts';

// Idempotent metered usage sync.
// Triggered hourly by Supabase Cron (x-cron-secret) OR manually by a user with billing.edit.
Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return jsonResponse(req, { error: 'Method not allowed' }, 405);

  const admin = createAdminClient();
  const lockName = 'sync-stripe-usage';
  let lockHeld = false;

  try {
    const cronSecret = Deno.env.get('CRON_SECRET') || '';
    const headerSecret = req.headers.get('x-cron-secret') || '';
    const isCron = Boolean(cronSecret && timingSafeEqual(headerSecret, cronSecret));

    let scopedWorkspaceId: string | null = null;
    if (!isCron) {
      const { client } = await requireAuthedUser(req);
      const body = await req.json().catch(() => ({}));
      const wsId = String(body?.workspaceId || '');
      if (!/^[0-9a-f-]{36}$/i.test(wsId)) {
        return jsonResponse(req, { error: 'Valid workspaceId is required' }, 400);
      }
      const { data: allowed } = await client.rpc('has_permission', {
        p_workspace_id: wsId,
        p_perm: 'billing.edit',
      });
      if (!allowed) {
        return jsonResponse(req, { error: 'Missing permission: billing.edit' }, 403);
      }
      scopedWorkspaceId = wsId;
    }

    const stripeKey = Deno.env.get('STRIPE_SECRET_KEY');
    const meterEventName = Deno.env.get('STRIPE_METER_EVENT_NAME') || 'tenantos_api_requests';

    const { data: acquired } = await admin.rpc('acquire_job_lock', {
      p_job_name: lockName,
      p_ttl_seconds: 240,
      p_owner: isCron ? 'pg_cron' : 'manual',
    });
    if (!acquired) {
      return jsonResponse(req, { synced: 0, skipped: 'Sync already in progress' }, 200);
    }
    lockHeld = true;

    let query = admin
      .from('usage_events')
      .select('id, workspace_id, quantity')
      .eq('synced_to_stripe', false)
      .limit(2000);
    if (scopedWorkspaceId) query = query.eq('workspace_id', scopedWorkspaceId);

    const { data: events, error: qErr } = await query;
    if (qErr) throw qErr;
    if (!events || events.length === 0) {
      return jsonResponse(req, { synced: 0, stripeConfigured: Boolean(stripeKey) });
    }

    // Aggregate per workspace
    const byWs = new Map<string, { total: number; ids: string[] }>();
    for (const ev of events) {
      const bucket = byWs.get(ev.workspace_id) || { total: 0, ids: [] };
      bucket.total += Number(ev.quantity || 1);
      bucket.ids.push(ev.id);
      byWs.set(ev.workspace_id, bucket);
    }

    if (!stripeKey) {
      return jsonResponse(req, {
        synced: 0,
        pending: events.length,
        stripeConfigured: false,
        message: 'Stripe is not configured; usage events remain safely recorded in PostgreSQL.',
      });
    }

    const stripe = new Stripe(stripeKey, { apiVersion: '2025-01-27.acacia' });
    let totalSynced = 0;

    for (const [wsId, group] of byWs.entries()) {
      const { data: sub } = await admin
        .from('subscriptions')
        .select('stripe_customer_id')
        .eq('workspace_id', wsId)
        .maybeSingle();
      if (!sub?.stripe_customer_id) continue;

      const batchKey = `tenantos_${wsId}_${group.ids[0]}_${group.ids.length}`;
      const meter = await stripe.billing.meterEvents.create({
        event_name: meterEventName,
        identifier: batchKey,
        payload: {
          value: String(group.total),
          stripe_customer_id: sub.stripe_customer_id,
        },
      });

      await admin
        .from('usage_events')
        .update({
          synced_to_stripe: true,
          synced_at: new Date().toISOString(),
          stripe_meter_event_id: meter.identifier,
        })
        .in('id', group.ids);

      totalSynced += group.ids.length;
    }

    return jsonResponse(req, { synced: totalSynced, stripeConfigured: true });
  } catch (err) {
    const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
    return jsonResponse(req, { error: err instanceof Error ? err.message : 'Usage sync failed' }, status);
  } finally {
    if (lockHeld) {
      await admin.rpc('release_job_lock', { p_job_name: lockName });
    }
  }
});
