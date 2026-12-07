import { getSupabaseBrowserClient } from './supabaseClient';
import { getTelegramRawInitData } from '../utils/telegram';
import { buildTelegramBootstrapRequest } from './telegramSessionRequest';

export interface TelegramBootstrapResult {
  ok: true;
  profileId: string;
  binding: 'create' | 'update';
}

interface TelegramBootstrapErrorResponse {
  ok?: false;
  code?: string;
}

export async function bootstrapTelegramSession(): Promise<TelegramBootstrapResult | null> {
  const initData = getTelegramRawInitData();
  const supabase = getSupabaseBrowserClient();
  if (!initData || !supabase) return null;

  const current = await supabase.auth.getSession();
  let session = current.data.session;
  if (!session) {
    const anonymous = await supabase.auth.signInAnonymously();
    if (anonymous.error || !anonymous.data.session) return null;
    session = anonymous.data.session;
  }

  const request = buildTelegramBootstrapRequest(initData, session.access_token);
  if (!request) return null;

  const response = await fetch('/api/telegram/bootstrap', {
    method: 'POST',
    headers: request.headers,
    body: request.body,
  });

  let payload: TelegramBootstrapResult | TelegramBootstrapErrorResponse | null = null;
  try {
    payload = (await response.json()) as TelegramBootstrapResult | TelegramBootstrapErrorResponse;
  } catch {
    // Keep the generic status below when the server does not return JSON.
  }

  if (!response.ok || !payload?.ok) {
    const code = payload && 'code' in payload ? payload.code : undefined;
    console.warn('[telegram bootstrap] request failed', {
      status: response.status,
      code,
    });
    return null;
  }

  return payload;
}
