import { createClient } from '@supabase/supabase-js';
import type { SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const supabasePublishableKey = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabasePublishableKey &&
    /^https?:\/\//i.test(supabaseUrl)
);

export const SUPABASE_CONFIG_HINT =
  'Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in your local .env file (see .env.example), apply the SQL migrations in supabase/migrations/, and restart the app.';

// Only the public publishable (anon) key is ever used in the browser.
// SUPABASE_SERVICE_ROLE_KEY must NEVER be imported or referenced client-side.
export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabasePublishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
      },
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    })
  : null;

export function getSupabase(): SupabaseClient {
  if (!supabase) {
    throw new Error(`Supabase is not configured. ${SUPABASE_CONFIG_HINT}`);
  }
  return supabase;
}

export function getSupabaseUrl(): string {
  return supabaseUrl;
}
