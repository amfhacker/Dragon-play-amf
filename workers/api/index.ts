import type { D1Database } from './db/types.ts';

export interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
  DB?: D1Database;
  APP_ENV?: string;
}

function json(body: unknown, status = 200, extraHeaders: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

async function handleApi(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);

  if (pathname === '/api/health') {
    if (request.method !== 'GET') {
      return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET' });
    }

    return json({
      ok: true,
      service: 'dragon-amf-worker',
      environment: env.APP_ENV ?? 'local',
      stage: 'schema-foundation',
      persistence: env.DB ? 'd1-binding-configured' : 'not-configured',
      timestamp: new Date().toISOString(),
    });
  }

  return json({ ok: false, error: 'not_found' }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return handleApi(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};
