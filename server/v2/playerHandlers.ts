import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseServerClient } from '../adChainSupabaseStore.ts';
import type { V2OperationRequest } from './contracts.ts';

export interface V2Request {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

export interface V2Response {
  status(code: number): V2Response;
  json(body: unknown): V2Response;
}

function headerValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

function requestId(req: V2Request): string | undefined {
  const value = headerValue(req.headers['x-request-id']);
  return value.trim() || undefined;
}

async function resolveProfileId(req: V2Request, supabase: SupabaseClient): Promise<string> {
  const authorization = headerValue(req.headers.authorization);
  if (!authorization.startsWith('Bearer ')) throw new Error('MISSING_AUTHORIZATION');
  const token = authorization.slice('Bearer '.length).trim();
  if (!token) throw new Error('MISSING_AUTHORIZATION');

  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData.user) throw new Error('INVALID_SUPABASE_SESSION');
  return authData.user.id;
}

function methodAllowed(req: V2Request, method: string): boolean {
  return (req.method ?? 'GET').toUpperCase() === method;
}

export async function handleV2PlayerState(req: V2Request, res: V2Response): Promise<void> {
  if (!methodAllowed(req, 'GET')) {
    res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED', requestId: requestId(req) });
    return;
  }
  const supabase = getSupabaseServerClient();
  if (!supabase) {
    res.status(503).json({ ok: false, code: 'SUPABASE_NOT_CONFIGURED', requestId: requestId(req) });
    return;
  }

  try {
    const profileId = await resolveProfileId(req, supabase);
    const [{ data: profile, error: profileError }, { data: version, error: versionError }, { data: wallet, error: walletError }, { data: claim, error: claimError }] = await Promise.all([
      supabase.from('profiles').select('id,telegram_user_id,username,first_name,last_name,language_code').eq('id', profileId).maybeSingle(),
      supabase.schema('v2').from('player_state_versions').select('state_version,updated_at').eq('profile_id', profileId).maybeSingle(),
      supabase.schema('v2').from('wallets').select('corn_balance,stars_balance').eq('profile_id', profileId).maybeSingle(),
      supabase.schema('v2').from('daily_mission_claims').select('claim_date').eq('profile_id', profileId).eq('mission_id', 'dt_login').eq('claim_date', new Date().toISOString().slice(0, 10)).maybeSingle(),
    ]);
    if (profileError) throw profileError;
    if (versionError) throw versionError;
    if (walletError) throw walletError;
    if (claimError) throw claimError;
    if (!profile) {
      res.status(404).json({ ok: false, code: 'PROFILE_NOT_FOUND', requestId: requestId(req) });
      return;
    }

    res.status(200).json({
      ok: true,
      data: {
        profile,
        stateVersion: Number(version?.state_version ?? 0),
        updatedAt: version?.updated_at ?? null,
        wallet: { corn: Number(wallet?.corn_balance ?? 0), stars: Number(wallet?.stars_balance ?? 0) },
        dailyLoginClaimed: Boolean(claim),
      },
      requestId: requestId(req),
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : 'PLAYER_STATE_FAILED';
    const status = code === 'MISSING_AUTHORIZATION' || code === 'INVALID_SUPABASE_SESSION' ? 401 : 500;
    res.status(status).json({ ok: false, code, requestId: requestId(req) });
  }
}

export async function handleV2PlayerOperationWithClient(req: V2Request, res: V2Response, supabase: SupabaseClient): Promise<void> {
  if (!methodAllowed(req, 'POST')) {
    res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED', requestId: requestId(req) });
    return;
  }
  try {
    const profileId = await resolveProfileId(req, supabase);
    const body = (req.body ?? {}) as Partial<V2OperationRequest>;
    if (
      typeof body.operationId !== 'string' || !/^[a-zA-Z0-9:_-]{8,128}$/.test(body.operationId) ||
      typeof body.type !== 'string' || body.type.length < 1 || body.type.length > 80 ||
      typeof body.expectedStateVersion !== 'number' || !Number.isInteger(body.expectedStateVersion) || body.expectedStateVersion < 0
    ) {
      res.status(400).json({ ok: false, code: 'INVALID_OPERATION_REQUEST', requestId: requestId(req) });
      return;
    }
    if (!['player.heartbeat', 'mission.daily_login.claim'].includes(body.type)) {
      res.status(422).json({ ok: false, code: 'OPERATION_NOT_IMPLEMENTED', requestId: requestId(req) });
      return;
    }
    if (body.payload !== undefined && (body.payload === null || typeof body.payload !== 'object' || Array.isArray(body.payload))) {
      res.status(400).json({ ok: false, code: 'INVALID_OPERATION_PAYLOAD', requestId: requestId(req) });
      return;
    }

    const { data, error } = await supabase.rpc('v2_player_operation', {
      p_profile_id: profileId,
      p_operation_id: body.operationId,
      p_operation_type: body.type,
      p_payload: body.payload ?? {},
      p_expected_state_version: body.expectedStateVersion,
    });
    if (error) {
      const code = error.message.match(/(DAILY_REWARD_ALREADY_CLAIMED|OPERATION_ID_REUSED|MISSION_UNAVAILABLE|OPERATION_NOT_IMPLEMENTED|INVALID_OPERATION_REQUEST)/)?.[1];
      if (code) {
        const status = code === 'DAILY_REWARD_ALREADY_CLAIMED' || code === 'OPERATION_ID_REUSED' ? 409 : 422;
        res.status(status).json({ ok: false, code, requestId: requestId(req) });
        return;
      }
      throw error;
    }
    const result = data as { ok?: boolean; code?: string; stateVersion?: number } | null;
    if (result?.ok === false && result.code === 'STATE_VERSION_CONFLICT') {
      res.status(409).json({ ok: false, code: result.code, stateVersion: result.stateVersion, requestId: requestId(req) });
      return;
    }
    if (!result || typeof result.stateVersion !== 'number') throw new Error('INVALID_OPERATION_RESULT');
    res.status(200).json({ ok: true, data: result, requestId: requestId(req) });
  } catch (error) {
    const code = error instanceof Error ? error.message : 'PLAYER_OPERATION_FAILED';
    const status = code === 'MISSING_AUTHORIZATION' || code === 'INVALID_SUPABASE_SESSION' ? 401 : 500;
    res.status(status).json({ ok: false, code, requestId: requestId(req) });
  }
}

export async function handleV2PlayerOperation(req: V2Request, res: V2Response): Promise<void> {
  const supabase = getSupabaseServerClient();
  if (!supabase) {
    res.status(503).json({ ok: false, code: 'SUPABASE_NOT_CONFIGURED', requestId: requestId(req) });
    return;
  }
  await handleV2PlayerOperationWithClient(req, res, supabase);
}
