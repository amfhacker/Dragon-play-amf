import { getTelegramRawInitData } from '../utils/telegram';
import { buildTelegramBootstrapRequest } from './telegramSessionRequest';

export interface TelegramBootstrapResult {
  ok: true;
  playerId: string;
  source: 'existing-session' | 'telegram-bootstrap';
  expiresAt?: string;
}

interface SessionPayload {
  ok?: boolean;
  player?: { id?: unknown };
  expiresAt?: unknown;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

async function readAuthenticatedSession(response: Response): Promise<TelegramBootstrapResult | null> {
  if (!response.ok) return null;
  let payload: SessionPayload;
  try {
    payload = (await response.json()) as SessionPayload;
  } catch {
    return null;
  }
  if (payload.ok !== true || typeof payload.player?.id !== 'string' || !payload.player.id) return null;
  return {
    ok: true,
    playerId: payload.player.id,
    source: 'existing-session',
    ...(typeof payload.expiresAt === 'string' ? { expiresAt: payload.expiresAt } : {}),
  };
}

export async function bootstrapTelegramSession(
  fetcher: FetchLike = fetch,
  getInitData: () => string | null = getTelegramRawInitData,
): Promise<TelegramBootstrapResult | null> {
  try {
    const current = await fetcher('/api/session', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
    const authenticated = await readAuthenticatedSession(current);
    if (authenticated) return authenticated;
    if (current.status !== 401) return null;

    const initData = getInitData();
    if (!initData) return null;
    const request = buildTelegramBootstrapRequest(initData);
    if (!request) return null;

    const response = await fetcher('/api/telegram/bootstrap', {
      method: 'POST',
      credentials: 'same-origin',
      headers: request.headers,
      body: request.body,
    });
    const bootstrap = await readAuthenticatedSession(response);
    return bootstrap ? { ...bootstrap, source: 'telegram-bootstrap' } : null;
  } catch {
    return null;
  }
}
