import crypto from 'node:crypto';

const SESSION_ISSUER = 'dragon-amf-player-api';
const SESSION_AUDIENCE = 'dragon-amf-legacy-player';
const SESSION_TTL_SECONDS = 12 * 60 * 60;

export interface PlayerAppSessionClaims {
  iss: typeof SESSION_ISSUER;
  aud: typeof SESSION_AUDIENCE;
  sub: string;
  tgid: string;
  binding: 'create' | 'update';
  iat: number;
  exp: number;
  v: 1;
}

export class PlayerAppSessionError extends Error {
  constructor(readonly code = 'INVALID_PLAYER_SESSION') {
    super(code);
    this.name = 'PlayerAppSessionError';
  }
}

function signingKey(): Buffer | null {
  const configured = (process.env.TELEGRAM_SESSION_SIGNING_SECRET ?? '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  const root = configured || serviceRoleKey;
  if (!root) return null;
  return crypto.createHmac('sha256', root).update('dragon-amf:telegram-app-session:v1').digest();
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function issuePlayerAppSession(
  profileId: string,
  telegramUserId: number | string,
  binding: 'create' | 'update',
  nowMs = Date.now(),
): { token: string; expiresAt: number } {
  const key = signingKey();
  if (!key) throw new PlayerAppSessionError('SESSION_SIGNING_NOT_CONFIGURED');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(profileId)) {
    throw new PlayerAppSessionError('INVALID_PROFILE_ID');
  }
  const issuedAt = Math.floor(nowMs / 1000);
  const claims: PlayerAppSessionClaims = {
    iss: SESSION_ISSUER,
    aud: SESSION_AUDIENCE,
    sub: profileId,
    tgid: String(telegramUserId),
    binding,
    iat: issuedAt,
    exp: issuedAt + SESSION_TTL_SECONDS,
    v: 1,
  };
  const encodedHeader = encode({ alg: 'HS256', typ: 'JWT' });
  const encodedPayload = encode(claims);
  const unsigned = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto.createHmac('sha256', key).update(unsigned).digest('base64url');
  return { token: `${unsigned}.${signature}`, expiresAt: claims.exp * 1000 };
}

export function verifyPlayerAppSession(token: string, nowMs = Date.now()): PlayerAppSessionClaims {
  const key = signingKey();
  if (!key) throw new PlayerAppSessionError('SESSION_SIGNING_NOT_CONFIGURED');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) throw new PlayerAppSessionError();

  const unsigned = `${parts[0]}.${parts[1]}`;
  const expected = crypto.createHmac('sha256', key).update(unsigned).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(parts[2], 'base64url');
  } catch {
    throw new PlayerAppSessionError();
  }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw new PlayerAppSessionError();
  }

  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as Record<string, unknown>;
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Partial<PlayerAppSessionClaims>;
    const now = Math.floor(nowMs / 1000);
    if (header.alg !== 'HS256' || header.typ !== 'JWT'
      || claims.iss !== SESSION_ISSUER || claims.aud !== SESSION_AUDIENCE || claims.v !== 1
      || typeof claims.sub !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(claims.sub)
      || typeof claims.tgid !== 'string' || !/^\d{1,20}$/.test(claims.tgid)
      || (claims.binding !== 'create' && claims.binding !== 'update')
      || !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp)
      || (claims.iat as number) > now + 30 || (claims.exp as number) <= now
      || (claims.exp as number) <= (claims.iat as number)
      || (claims.exp as number) - (claims.iat as number) > SESSION_TTL_SECONDS) {
      throw new PlayerAppSessionError();
    }
    return claims as PlayerAppSessionClaims;
  } catch (error) {
    if (error instanceof PlayerAppSessionError) throw error;
    throw new PlayerAppSessionError();
  }
}

export function bearerToken(headers: Record<string, string | string[] | undefined> | undefined): string | null {
  const raw = headers?.authorization;
  const value = Array.isArray(raw) ? raw[0] ?? '' : raw ?? '';
  if (!value.startsWith('Bearer ')) return null;
  const token = value.slice('Bearer '.length).trim();
  return token || null;
}
