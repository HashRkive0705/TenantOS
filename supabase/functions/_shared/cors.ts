// Strict origin allowlist helper for Supabase Edge Functions.
// Configure ALLOWED_ORIGINS="https://app.example.com,https://*.example.com" in Edge Function secrets.

const DEV_PATTERNS = [
  /^http:\/\/localhost(:\d+)?$/,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/,
  /^http:\/\/[a-z0-9-]+\.localhost(:\d+)?$/,
  /^https:\/\/[a-z0-9-]+\.run\.app$/,
];

export function isOriginAllowed(origin: string | null): boolean {
  if (!origin) return false;
  if (DEV_PATTERNS.some((re) => re.test(origin))) return true;
  const configured = (Deno.env.get('ALLOWED_ORIGINS') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const pattern of configured) {
    if (pattern === origin) return true;
    if (pattern.includes('*')) {
      const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9-]+');
      if (new RegExp(`^${escaped}$`, 'i').test(origin)) return true;
    }
  }
  return false;
}

export function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin');
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    Vary: 'Origin',
  };
  if (origin && isOriginAllowed(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
  }
  return headers;
}

export function handleCorsPreflight(req: Request): Response | null {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }
  return null;
}
