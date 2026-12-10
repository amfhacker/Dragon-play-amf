import { getSupabaseServerClient } from './adChainSupabaseStore.ts';
import { AdminAccessError, requireAdminProfile } from './adminAccess.ts';
import { getAdminOverview } from './adminOverview.ts';

export interface AdminServerlessRequest {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
}

export interface AdminServerlessResponse {
  status(code: number): AdminServerlessResponse;
  json(body: unknown): AdminServerlessResponse;
}

export async function handleAdminOverview(
  req: AdminServerlessRequest,
  res: AdminServerlessResponse,
): Promise<AdminServerlessResponse> {
  if (req.method && req.method.toUpperCase() !== 'GET') {
    return res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED' });
  }

  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return res.status(503).json({ ok: false, code: 'SUPABASE_NOT_CONFIGURED' });
  }

  try {
    await requireAdminProfile(req, supabase);
    const overview = await getAdminOverview(supabase);
    return res.status(200).json({ ok: true, overview });
  } catch (error) {
    if (error instanceof AdminAccessError) {
      const status = error.code === 'ADMIN_REQUIRED'
        ? 403
        : error.code === 'ADMIN_ROLE_LOOKUP_FAILED' ? 503 : 401;
      return res.status(status).json({ ok: false, code: error.code });
    }
    return res.status(500).json({ ok: false, code: 'ADMIN_OVERVIEW_FAILED' });
  }
}
