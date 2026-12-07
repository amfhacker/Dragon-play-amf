export interface BrowserSupabaseConfig {
  url: string;
  publishableKey: string;
}

type BrowserEnv = Record<string, string | undefined>;

export function readSupabaseBrowserConfig(env: BrowserEnv): BrowserSupabaseConfig | null {
  const url = (env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
  const publishableKey = (
    env.SUPABASE_PUBLISHABLE_KEY ?? env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  )?.trim();

  if (!url || !publishableKey) return null;

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return null;
    return { url: parsed.toString().replace(/\/$/, ''), publishableKey };
  } catch {
    return null;
  }
}
