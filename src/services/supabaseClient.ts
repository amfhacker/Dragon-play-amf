import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { readSupabaseBrowserConfig } from './supabaseConfig.ts';

let browserClient: SupabaseClient | null | undefined;

export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (browserClient !== undefined) return browserClient;

  const config = readSupabaseBrowserConfig(import.meta.env as Record<string, string | undefined>);
  browserClient = config
    ? createClient(config.url, config.publishableKey, {
        auth: {
          // Keep the anonymous Auth identity stable across reloads. The Telegram
          // bootstrap binds profiles.id to this auth.users id; creating a new
          // anonymous user on every reload causes TELEGRAM_ALREADY_BOUND.
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
      })
    : null;

  return browserClient;
}
