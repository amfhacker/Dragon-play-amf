import { getTelegramRawInitData } from '../utils/telegram.ts';
import { getSupabaseBrowserClient } from './supabaseClient.ts';

export interface LegacyTelegramSession {
  profileId: string;
  binding: 'create' | 'update';
  displayName: string;
  sessionToken: string;
  expiresAt: number;
}

interface SessionPayload {
  ok?: boolean;
  code?: string;
  profileId?: string;
  binding?: 'create' | 'update';
  displayName?: string;
  sessionToken?: string;
  expiresAt?: number;
}

export class LegacyTelegramSessionError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'LegacyTelegramSessionError';
  }
}

let currentSession: LegacyTelegramSession | null = null;
let sessionInFlight: Promise<LegacyTelegramSession> | null = null;

async function requestSession(initData: string, accessToken?: string): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  return fetch('/api/telegram/player-session', {
    method: 'POST',
    headers,
    body: JSON.stringify({ initData }),
    signal: AbortSignal.timeout(15000),
  });
}

async function readPayload(response: Response): Promise<SessionPayload> {
  try {
    return await response.json() as SessionPayload;
  } catch {
    throw new LegacyTelegramSessionError(`SESSION_HTTP_${response.status}`);
  }
}

async function performBootstrap(): Promise<LegacyTelegramSession> {
  const initData = getTelegramRawInitData();
  if (!initData) throw new LegacyTelegramSessionError('MISSING_TELEGRAM_INIT_DATA');

  let response: Response;
  try {
    response = await requestSession(initData);
  } catch {
    throw new LegacyTelegramSessionError('SESSION_NETWORK_ERROR');
  }
  let payload = await readPayload(response);

  if (!response.ok && payload.code === 'SUPABASE_AUTH_REQUIRED') {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) throw new LegacyTelegramSessionError('SUPABASE_CLIENT_UNAVAILABLE');
    const current = await supabase.auth.getSession();
    if (current.error) throw new LegacyTelegramSessionError('AUTH_SESSION_UNAVAILABLE');
    let accessToken = current.data.session?.access_token;
    if (!accessToken) {
      const anonymous = await supabase.auth.signInAnonymously();
      if (anonymous.error || !anonymous.data.session) {
        throw new LegacyTelegramSessionError('AUTH_SIGNIN_FAILED');
      }
      accessToken = anonymous.data.session.access_token;
    }
    try {
      response = await requestSession(initData, accessToken);
    } catch {
      throw new LegacyTelegramSessionError('SESSION_NETWORK_ERROR');
    }
    payload = await readPayload(response);
  }

  if (!response.ok || !payload.ok || !payload.profileId || !payload.sessionToken
      || !payload.expiresAt || !payload.binding || !payload.displayName?.trim()) {
    throw new LegacyTelegramSessionError(payload.code || `SESSION_HTTP_${response.status}`);
  }

  const session: LegacyTelegramSession = {
    profileId: payload.profileId,
    binding: payload.binding,
    displayName: payload.displayName,
    sessionToken: payload.sessionToken,
    expiresAt: payload.expiresAt,
  };
  currentSession = session;
  return session;
}

export function bootstrapLegacyTelegramSession(): Promise<LegacyTelegramSession> {
  if (currentSession && currentSession.expiresAt > Date.now() + 60_000) {
    return Promise.resolve(currentSession);
  }
  if (!sessionInFlight) {
    sessionInFlight = performBootstrap().finally(() => {
      sessionInFlight = null;
    });
  }
  return sessionInFlight;
}

export function getLegacyTelegramSession(): LegacyTelegramSession | null {
  return currentSession && currentSession.expiresAt > Date.now() ? currentSession : null;
}

export function getOrBootstrapLegacyTelegramSession(): Promise<LegacyTelegramSession> {
  return bootstrapLegacyTelegramSession();
}

export function getLegacyTelegramSessionToken(): string | null {
  return getLegacyTelegramSession()?.sessionToken ?? null;
}

export function clearLegacyTelegramSessionForTests(): void {
  currentSession = null;
  sessionInFlight = null;
}
