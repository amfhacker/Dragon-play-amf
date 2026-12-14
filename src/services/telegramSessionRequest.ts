export function buildTelegramBootstrapRequest(
  initData: string,
): { body: string; headers: Record<string, string> } | null {
  if (!initData.trim()) return null;
  return {
    body: JSON.stringify({ initData }),
    headers: {
      'content-type': 'application/json',
    },
  };
}
