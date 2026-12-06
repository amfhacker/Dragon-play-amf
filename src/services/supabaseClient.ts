import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { readSupabaseBrowserConfig } from './supabaseConfig.ts';

let browserClient: SupabaseClient | null | undefined;

export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (browserClient !== undefined) return browserClient;

  const config = readSupabaseBrowserConfig(import.meta.env as Record<string, string | undefined>);
  browserClient = config
    ? createClient(config.url, config.publishableKey, {
        auth: {
          persistSession: true‎,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
      })
    : null;

  return browserClient;
}
