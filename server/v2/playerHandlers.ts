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
    const [{ data: profile, error: profileError }, { data: version, error: versionError }] = await Promise.all([
      supabase
        .from('profiles')
        .select('id,telegram_user_id,username,first_name,last_name,language_code')
        .eq('id', profileId)
        .maybeSingle(),
      supabase
        .schema('v2')
        .from('player_state_versions')
        .select('state_version,updated_at')
        .eq('profile_id', profileId)
        .maybeSingle(),
    ]);
    if (profileError) throw profileError;
    if (versionError) throw versionError;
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
      },
      requestId: requestId(req),
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : 'PLAYER_STATE_FAILED';
    const status = code === 'MISSING_AUTHORIZATION' ? 401 : code === 'INVALID_SUPABASE_SESSION' ? 401 : 500;
    res.status(status).json({ ok: false, code, requestId: requestId(req) });
  }
}

export async function handleV2PlayerOperation(req: V2Request, res: V2Response): Promise<void> {
  if (!methodAllowed(req, 'POST')) {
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
    const body = (req.body ?? {}) as Partial<V2OperationRequest>;
    if (
      typeof body.operationId !== 'string' || !/^[a-zA-Z0-9:_-]{8,128}$/.test(body.operationId) ||
      typeof body.type !== 'string' || body.type.length < 1 || body.type.length > 80 ||
      typeof body.expectedStateVersion !== 'number' || !Number.isInteger(body.expectedStateVersion)
    ) {
      res.status(400).json({ ok: false, code: 'INVALID_OPERATION_REQUEST', requestId: requestId(req) });
      return;
    }

    const { data: existing, error: existingError } = await supabase
      .schema('v2')
      .from('player_operations')
      .select('operation_id,result')
      .eq('operation_id', body.operationId)
      .eq('profile_id', profileId)
      .maybeSingle();
    if (existingError) throw existingError;
    if (existing?.result) {
      res.status(200).json({ ok: true, data: existing.result, requestId: requestId(req), replayed: true });
      return;
    }

    const { data: current, error: currentError } = await supabase
      .schema('v2')
      .from('player_state_versions')
      .select('state_version')
      .eq('profile_id', profileId)
      .maybeSingle();
    if (currentError) throw currentError;
    const currentVersion = Number(current?.state_version ?? 0);
    if (currentVersion !== body.expectedStateVersion) {
      res.status(409).json({ ok: false, code: 'STATE_VERSION_CONFLICT', stateVersion: currentVersion, requestId: requestId(req) });
      return;
    }

    if (body.type !== 'player.heartbeat') {
      res.status(422).json({ ok: false, code: 'OPERATION_NOT_IMPLEMENTED', requestId: requestId(req) });
      return;
    }

    const nextVersion = currentVersion + 1;
    const result = { operationId: body.operationId, stateVersion: nextVersion, delta: { acknowledged: true } };
    const { error: insertError } = await supabase
      .schema('v2')
      .from('player_operations')
      .insert({
        operation_id: body.operationId,
        profile_id: profileId,
        operation_type: body.type,
        payload: body.payload ?? {},
        expected_state_version: body.expectedStateVersion,
        result,
        completed_at: new Date().toISOString(),
      });
    if (insertError) {
      if (insertError.code === '23505') {
        res.status(409).json({ ok: false, code: 'OPERATION_ALREADY_EXISTS', requestId: requestId(req) });
        return;
      }
      throw insertError;
    }

    const { error: versionError } = await supabase
      .schema('v2')
      .from('player_state_versions')
      .upsert({ profile_id: profileId, state_version: nextVersion, updated_at: new Date().toISOString() }, { onConflict: 'profile_id' });
    if (versionError) throw versionError;

    res.status(200).json({ ok: true, data: result, requestId: requestId(req) });
  } catch (error) {
    const code = error instanceof Error ? error.message : 'PLAYER_OPERATION_FAILED';
    const status = code === 'MISSING_AUTHORIZATION' || code === 'INVALID_SUPABASE_SESSION' ? 401 : 500;
    res.status(status).json({ ok: false, code, requestId: requestId(req) });
  }
}
