export interface VerifiedTelegramUser {
  telegramUserId: string;
  firstName: string;
  lastName: string | null;
  username: string | null;
  languageCode: string | null;
}

export type TelegramAuthErrorCode =
  | 'EMPTY_INIT_DATA'
  | 'INVALID_BOT_TOKEN'
  | 'INVALID_HASH'
  | 'EXPIRED_INIT_DATA'
  | 'MISSING_USER';

export class TelegramAuthError extends Error {
  constructor(public readonly code: TelegramAuthErrorCode) {
    super(code);
    this.name = 'TelegramAuthError';
  }
}

const DEFAULT_MAX_AGE_SECONDS = 24 * 60 * 60;

function constantTimeHexEqual(expected: string, actual: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(actual) || !/^[a-f0-9]{64}$/i.test(expected)) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected.charCodeAt(index) ^ actual.charCodeAt(index);
  }
  return difference === 0;
}

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw', keyBytes as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)));
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function readTelegramIdWithoutNumberRounding(userRaw: string): string | null {
  // Extract only the top-level id's original digits before JSON.parse can coerce
  // a future large identifier into an imprecise JavaScript Number.
  let index = 0;
  const whitespace = () => { while (/\s/.test(userRaw[index] ?? '')) index += 1; };
  const readString = (): string | null => {
    const start = index;
    if (userRaw[index] !== '"') return null;
    index += 1;
    while (index < userRaw.length) {
      if (userRaw[index] === '\\') index += 2;
      else if (userRaw[index++] === '"') {
        try { return JSON.parse(userRaw.slice(start, index)) as string; } catch { return null; }
      }
    }
    return null;
  };
  const skipValue = (): void => {
    whitespace();
    if (userRaw[index] === '"') { readString(); return; }
    if (userRaw[index] === '{' || userRaw[index] === '[') {
      const stack = [userRaw[index++] === '{' ? '}' : ']'];
      while (index < userRaw.length && stack.length) {
        if (userRaw[index] === '"') { readString(); continue; }
        const character = userRaw[index++];
        if (character === '{') stack.push('}');
        else if (character === '[') stack.push(']');
        else if (character === stack.at(-1)) stack.pop();
      }
      return;
    }
    while (index < userRaw.length && userRaw[index] !== ',' && userRaw[index] !== '}') index += 1;
  };

  whitespace();
  if (userRaw[index++] !== '{') return null;
  while (index < userRaw.length) {
    whitespace();
    if (userRaw[index] === '}') return null;
    const key = readString();
    if (key === null) return null;
    whitespace();
    if (userRaw[index++] !== ':') return null;
    whitespace();
    if (key === 'id') {
      const start = index;
      while (/[0-9]/.test(userRaw[index] ?? '')) index += 1;
      const rawId = userRaw.slice(start, index);
      if (start === index || !/^[1-9]\d{0,19}$/.test(rawId)) return null;
      whitespace();
      return userRaw[index] === ',' || userRaw[index] === '}' ? rawId : null;
    }
    skipValue();
    whitespace();
    if (userRaw[index] === ',') { index += 1; continue; }
    return null;
  }
  return null;
}

export async function validateTelegramInitData(
  rawInitData: string,
  botToken: string,
  nowMs = Date.now(),
  maxAgeSeconds = DEFAULT_MAX_AGE_SECONDS,
): Promise<VerifiedTelegramUser> {
  if (!rawInitData.trim()) throw new TelegramAuthError('EMPTY_INIT_DATA');
  if (!botToken.trim() || !Number.isFinite(maxAgeSeconds) || maxAgeSeconds <= 0) {
    throw new TelegramAuthError('INVALID_BOT_TOKEN');
  }

  const params = new URLSearchParams(rawInitData);
  const hashValues = params.getAll('hash');
  const authDateValues = params.getAll('auth_date');
  const userValues = params.getAll('user');
  if (hashValues.length !== 1 || authDateValues.length !== 1 || userValues.length !== 1) {
    throw new TelegramAuthError('MISSING_USER');
  }

  const receivedHash = hashValues[0];
  params.delete('hash');
  const dataCheckString = [...params.entries()]
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

  const secretKey = await hmacSha256(new TextEncoder().encode('WebAppData'), botToken);
  const expectedHash = bytesToHex(await hmacSha256(secretKey, dataCheckString));
  if (!constantTimeHexEqual(expectedHash, receivedHash)) throw new TelegramAuthError('INVALID_HASH');

  const authDate = Number(authDateValues[0]);
  const nowSeconds = Math.floor(nowMs / 1000);
  if (!Number.isSafeInteger(authDate) || authDate > nowSeconds || nowSeconds - authDate > maxAgeSeconds) {
    throw new TelegramAuthError('EXPIRED_INIT_DATA');
  }

  let user: Record<string, unknown>;
  try {
    user = JSON.parse(userValues[0]) as Record<string, unknown>;
  } catch {
    throw new TelegramAuthError('MISSING_USER');
  }
  if (!user || typeof user !== 'object' || Array.isArray(user)) throw new TelegramAuthError('MISSING_USER');

  const telegramUserId = readTelegramIdWithoutNumberRounding(userValues[0]);
  const firstName = user.first_name;
  if (!telegramUserId || typeof firstName !== 'string' || !firstName.trim() || firstName.length > 128) {
    throw new TelegramAuthError('MISSING_USER');
  }
  const optionalText = (value: unknown, maxLength: number): string | null =>
    typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : null;

  return {
    telegramUserId,
    firstName: firstName.trim(),
    lastName: optionalText(user.last_name, 128),
    username: optionalText(user.username, 64),
    languageCode: optionalText(user.language_code, 32),
  };
}
