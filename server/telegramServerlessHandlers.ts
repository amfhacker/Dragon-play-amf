import { createClient } from '@supabase/supabase-js';

import { TelegramAuthError, validateTelegramInitData } from './telegramAuth.ts';
import { decideTelegramProfileBinding } from './telegramProfileBinding.ts';

export interface ServerlessRequest {
  method?: string;
  body?: unknown;
  headers: Record<string, string | string[] | undefined>;
  query?: { dispatch?: unknown };
}

export interface ServerlessResponse {
  status: (code: number) => ServerlessResponse;
  json: (value: unknown) => ServerlessResponse;
}

function headerValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

export function handleTelegramVerify(req: ServerlessRequest, res: ServerlessResponse): void {
  const botToken = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  if (!botToken) {
    res.status(503).json({ ok: false, code: 'TELEGRAM_NOT_CONFIGURED' });
    return;
  }

  try {
    const body = req.body as { initData?: unknown } | undefined;
    const initData = typeof body?.initData === 'string' ? body.initData : '';
    const user = validateTelegramInitData(initData, botToken);
    res.json({ ok: true, user });
  } catch (error) {
    if (error instanceof TelegramAuthError) {
      res.status(401).json({ ok: false, code: error.code });
      return;
    }
    res.status(400).json({ ok: false, code: 'INVALID_REQUEST' });
  }
}

export async function handleTelegramBootstrap(
  req: ServerlessRequest,
  res: ServerlessResponse,
): Promise<void> {
  const botToken = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const supabaseUrl = (process.env.SUPABASE_URL ?? '').trim();
  const supabaseSecretKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!botToken || !supabaseUrl || !supabaseSecretKey) {
    res.status(503).json({ ok: false, code: 'TELEGRAM_SUPABASE_NOT_CONFIGURED' });
    return;
  }

  const authorization = headerValue(req.headers.authorization);
  const accessToken = authorization.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length).trim()
    : '';
  const body = req.body as { initData?: unknown } | undefined;
  const initData = typeof body?.initData === 'string' ? body.initData : '';
  if (!accessToken || !initData) {
    res.status(400).json({ ok: false, code: 'MISSING_SESSION_DATA' });
    return;
  }

  try {
    const telegramUser = validateTelegramInitData(initData, botToken);
    const supabase = createClient(supabaseUrl, supabaseSecretKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: authData, error: authError } = await supabase.auth.getUser(accessToken);
    if (authError || !authData.user) {
      res.status(401).json({ ok: false, code: 'INVALID_SUPABASE_SESSION' });
      return;
    }

    const { data: existingProfile, error: lookupError } = await supabase
      .from('profiles')
      .select('id')
      .eq('telegram_user_id', telegramUser.id)
      .maybeSingle();
    if (lookupError) {
      res.status(500).json({ ok: false, code: 'PROFILE_LOOKUP_FAILED' });
      return;
    }

    const decision = decideTelegramProfileBinding(existingProfile?.id ?? null, authData.user.id);
    if (decision === 'conflict') {
      res.status(409).json({ ok: false, code: 'TELEGRAM_ALREADY_BOUND' });
      return;
    }

    const { error: profileError } = await supabase.from('profiles').upsert(
      {
        id: authData.user.id,
        telegram_user_id: telegramUser.id,
        username: telegramUser.username ?? null,
        first_name: telegramUser.firstName,
        last_name: telegramUser.lastName ?? null,
        language_code: telegramUser.languageCode ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'telegram_user_id' },
    );
    if (profileError) {
      res.status(500).json({ ok: false, code: 'PROFILE_UPSERT_FAILED' });
      return;
    }

    const { error: relationalWalletError } = await supabase
      .from('player_wallets')
      .upsert({ player_id: authData.user.id }, { onConflict: 'player_id', ignoreDuplicates: true });
    if (relationalWalletError) {
      res.status(500).json({ ok: false, code: 'PLAYER_DATA_INIT_FAILED' });
      return;
    }

    res.json({ ok: true, profileId: authData.user.id, binding: decision });
  } catch (error) {
    if (error instanceof TelegramAuthError) {
      res.status(401).json({ ok: false, code: error.code });
      return;
    }
    res.status(500).json({ ok: false, code: 'TELEGRAM_BOOTSTRAP_FAILED' });
  }
}
