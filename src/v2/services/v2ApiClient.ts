import type { ApiErrorPayload } from '../../types/api.ts';
import { createRequestId } from '../../services/requestId.ts';
import { getSupabaseBrowserClient } from '../../services/supabaseClient.ts';

export class V2ApiError extends Error {
  constructor(public readonly payload: ApiErrorPayload, public readonly status: number) {
    super(payload.message ?? payload.code);
    this.name = 'V2ApiError';
  }
}

export async function v2Request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json');
  headers.set('x-v2-client', '2.0.0-alpha.1');
  headers.set('x-request-id', createRequestId('v2'));

  const supabase = getSupabaseBrowserClient();
  const session = await supabase?.auth.getSession();
  const accessToken = session?.data.session?.access_token;
  if (accessToken) headers.set('authorization', `Bearer ${accessToken}`);

  const response = await fetch(path, { ...init, headers });
  const payload = await response.json().catch(() => ({ ok: false, code: 'INVALID_RESPONSE' }));
  if (!response.ok || payload.ok === false) {
    throw new V2ApiError(payload as ApiErrorPayload, response.status);
  }
  return (payload.data ?? payload) as T;
}
