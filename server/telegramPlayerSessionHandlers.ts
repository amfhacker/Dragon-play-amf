import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { TelegramAuthError, validateTelegramInitData } from './telegramAuth.ts';
import { bearerToken, issuePlayerAppSession, PlayerAppSessionError } from './playerAppSession.ts';
import { formatTelegramDisplayName } from '../src/utils/telegramDisplayName.ts';

export interface TelegramPlayerSessionRequest {
  method?: string;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
}

export interface TelegramPlayerSessionResponse {
  status: (code: number) => TelegramPlayerSessionResponse;
  json: (value: unknown) => TelegramPlayerSessionResponse;
}

interface ResolvedTelegramProfile {
  ok?: boolean;
  needs_auth?: boolean;
  profile_id?: string;
  binding?: 'create' | 'update';
  code?: string;
}

export interface TelegramPlayerSessionDependencies {
  supabase: SupabaseClient;
  botToken: string;
}

export function createTelegramPlayerSessionHandler(deps: TelegramPlayerSessionDependencies) {
  return async function handle(req: TelegramPlayerSessionRequest, res: TelegramPlayerSessionResponse): Promise<void> {
    if (req.method && req.method.toUpperCase() !== 'POST') {
      res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED' });
      return;
    }
    const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
    const initData = typeof body.initData === 'string' ? body.initData : '';
    if (!initData) {
      res.status(400).json({ ok: false, code: 'MISSING_TELEGRAM_INIT_DATA' });
      return;
    }

    try {
      const telegramUser = validateTelegramInitData(initData, deps.botToken);
      const rpcArgs = {
        p_telegram_user_id: telegramUser.id,
        p_auth_user_id: null as string | null,
        p_username: telegramUser.username ?? null,
        p_first_name: telegramUser.firstName,
        p_last_name: telegramUser.lastName ?? null,
        p_language_code: telegramUser.languageCode ?? null,
      };
      let { data, error } = await deps.supabase.rpc('resolve_telegram_player_profile', rpcArgs);
      if (error) {
        res.status(503).json({ ok: false, code: 'SESSION_SCHEMA_NOT_READY' });
        return;
      }

      let resolved = data as ResolvedTelegramProfile | null;
      if (resolved?.needs_auth) {
        const accessToken = bearerToken(req.headers);
        if (!accessToken) {
          res.status(428).json({ ok: false, code: 'SUPABASE_AUTH_REQUIRED' });
          return;
        }
        const { data: authData, error: authError } = await deps.supabase.auth.getUser(accessToken);
        if (authError || !authData.user) {
          res.status(401).json({ ok: false, code: 'INVALID_SUPABASE_SESSION' });
          return;
        }
        ({ data, error } = await deps.supabase.rpc('resolve_telegram_player_profile', {
          ...rpcArgs,
          p_auth_user_id: authData.user.id,
        }));
        if (error) {
          res.status(503).json({ ok: false, code: 'PROFILE_CREATE_FAILED' });
          return;
        }
        resolved = data as ResolvedTelegramProfile | null;
      }

      if (!resolved?.ok || !resolved.profile_id || !resolved.binding) {
        const code = resolved?.code ?? 'TELEGRAM_PROFILE_RESOLUTION_FAILED';
        res.status(code === 'AUTH_USER_ALREADY_BOUND' ? 409 : 500).json({ ok: false, code });
        return;
      }

      const session = issuePlayerAppSession(resolved.profile_id, telegramUser.id, resolved.binding);
      res.json({
        ok: true,
        profileId: resolved.profile_id,
        binding: resolved.binding,
        sessionToken: session.token,
        expiresAt: session.expiresAt,
        displayName: formatTelegramDisplayName(telegramUser),
      });
    } catch (error) {
      if (error instanceof TelegramAuthError) {
        res.status(401).json({ ok: false, code: error.code });
        return;
      }
      if (error instanceof PlayerAppSessionError) {
        res.status(503).json({ ok: false, code: error.code });
        return;
      }
      res.status(500).json({ ok: false, code: 'TELEGRAM_PLAYER_SESSION_FAILED' });
    }
  };
}

export function handleTelegramPlayerSession(
  req: TelegramPlayerSessionRequest,
  res: TelegramPlayerSessionResponse,
): Promise<void> {
  const botToken = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const url = (process.env.SUPABASE_URL ?? '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!botToken || !url || !serviceKey) {
    res.status(503).json({ ok: false, code: 'TELEGRAM_SUPABASE_NOT_CONFIGURED' });
    return Promise.resolve();
  }
  const supabase = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return createTelegramPlayerSessionHandler({ supabase, botToken })(req, res);
}
