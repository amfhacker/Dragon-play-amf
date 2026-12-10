import { getSupabaseBrowserClient } from './supabaseClient.ts';
import { getTelegramRawInitData } from '../utils/telegram.ts';
import { buildTelegramBootstrapRequest } from './telegramSessionRequest.ts';

export interface TelegramBootstrapResult {
  ok: true;
  profileId: string;
  binding: 'create' | 'update';
}

interface TelegramBootstrapErrorResponse {
  ok?: false;
  code?: string;
}

export class TelegramBootstrapError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'TelegramBootstrapError';
  }
}

let bootstrapInFlight: Promise<TelegramBootstrapResult> | null = null;

async function performTelegramBootstrap(): Promise<TelegramBootstrapResult> {
  const initData = getTelegramRawInitData();
  const supabase = getSupabaseBrowserClient();
  if (!initData) throw new TelegramBootstrapError('MISSING_TELEGRAM_INIT_DATA');
  if (!supabase) throw new TelegramBootstrapError('SUPABASE_CLIENT_UNAVAILABLE');

  const current = await supabase.auth.getSession();
  if (current.error) throw new TelegramBootstrapError('AUTH_SESSION_UNAVAILABLE');
  let session = current.data.session;
  if (!session) {
    const anonymous = await supabase.auth.signInAnonymously();
    if (anonymous.error || !anonymous.data.session) {
      throw new TelegramBootstrapError('AUTH_SIGNIN_FAILED');
    }
    session = anonymous.data.session;
  }

  const request = buildTelegramBootstrapRequest(initData, session.access_token);
  if (!request) throw new TelegramBootstrapError('BOOTSTRAP_REQUEST_INVALID');

  let response: Response;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    response = await fetch('/api/telegram/bootstrap', {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      signal: controller.signal,
    });
  } catch {
    throw new TelegramBootstrapError('BOOTSTRAP_NETWORK_ERROR');
  } finally {
    clearTimeout(timeout);
  }

  let payload: TelegramBootstrapResult | TelegramBootstrapErrorResponse | null = null;
  try {
    payload = (await response.json()) as TelegramBootstrapResult | TelegramBootstrapErrorResponse;
  } catch {
    // The status is still reported below when the server returns a non-JSON error.
  }

  if (!response.ok || !payload?.ok) {
    const code = payload && 'code' in payload && payload.code
      ? payload.code
      : `BOOTSTRAP_HTTP_${response.status}`;
    console.warn('[telegram bootstrap] request failed', { status: response.status, code });
    throw new TelegramBootstrapError(code);
  }

  return payload;
}

export function bootstrapTelegramSession(): Promise<TelegramBootstrapResult> {
  if (!bootstrapInFlight) {
    bootstrapInFlight = performTelegramBootstrap().finally(() => {
      bootstrapInFlight = null;
    });
  }
  return bootstrapInFlight;
}
