export interface TelegramDisplayNameSource {
  id?: number | string;
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
}

function normalizeDisplayPart(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function formatTelegramDisplayName(user: TelegramDisplayNameSource): string {
  const fullName = normalizeDisplayPart([user.firstName, user.lastName]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(' '));
  if (fullName) return fullName;

  const username = normalizeDisplayPart(user.username).replace(/^@/u, '');
  if (username) return username;

  const idSuffix = String(user.id ?? '').replace(/\D/g, '').slice(-4);
  return `TAMER_${idSuffix || 'TG'}`;
}
