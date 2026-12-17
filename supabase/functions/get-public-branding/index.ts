import { handleCorsPreflight } from '../_shared/cors.ts';
import { createAdminClient, jsonResponse } from '../_shared/supabase.ts';

// Returns non-sensitive workspace branding for anonymous tenant login screens,
// issuing short-lived (10 min) signed URLs for private logo/icon assets.
Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  try {
    const url = new URL(req.url);
    let slug = (url.searchParams.get('slug') || '').trim().toLowerCase();
    if (!slug && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      slug = String(body?.slug || '').trim().toLowerCase();
    }
    if (!/^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/.test(slug)) {
      return jsonResponse(req, { error: 'Invalid workspace slug' }, 400);
    }

    const admin = createAdminClient();
    const { data: ws } = await admin
      .from('workspaces')
      .select('id, slug, name, status')
      .eq('slug', slug)
      .maybeSingle();

    if (!ws) {
      return jsonResponse(req, { error: 'Workspace not found' }, 404);
    }

    const { data: b } = await admin
      .from('branding_settings')
      .select('company_name, tagline, logo_url, logo_path, icon_url, icon_path, primary_color, secondary_color, accent_color, sidebar_color, login_headline, login_message, welcome_message, default_theme')
      .eq('workspace_id', ws.id)
      .maybeSingle();

    let logoUrl = b?.logo_url || '';
    let iconUrl = b?.icon_url || '';

    if (b?.logo_path && b.logo_path.startsWith(`${ws.id}/`)) {
      const signed = await admin.storage.from('tenant-branding').createSignedUrl(b.logo_path, 600);
      if (signed.data?.signedUrl) logoUrl = signed.data.signedUrl;
    }
    if (b?.icon_path && b.icon_path.startsWith(`${ws.id}/`)) {
      const signed = await admin.storage.from('tenant-branding').createSignedUrl(b.icon_path, 600);
      if (signed.data?.signedUrl) iconUrl = signed.data.signedUrl;
    }

    return jsonResponse(req, {
      workspace: { slug: ws.slug, name: ws.name, status: ws.status },
      branding: {
        companyName: b?.company_name || ws.name,
        tagline: b?.tagline || 'Your Company. Your Workspace. Your Rules.',
        logoUrl,
        iconUrl,
        primaryColor: b?.primary_color || '#6366F1',
        secondaryColor: b?.secondary_color || '#A78BFA',
        accentColor: b?.accent_color || '#10B981',
        sidebarColor: b?.sidebar_color || '#0F1422',
        loginHeadline: b?.login_headline || `Sign in to ${ws.name}`,
        loginMessage: b?.login_message || 'Access your isolated company workspace.',
        welcomeMessage: b?.welcome_message || `Welcome back to ${ws.name}.`,
        defaultTheme: b?.default_theme || 'dark',
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to load branding';
    return jsonResponse(req, { error: message }, 500);
  }
});
