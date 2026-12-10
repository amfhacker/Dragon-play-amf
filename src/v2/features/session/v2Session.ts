import { useCallback, useEffect, useState } from 'react';
import { bootstrapTelegramSession } from '../../../services/telegramSession.ts';

export type V2SessionStatus = 'checking' | 'verified' | 'error';

export interface V2Session {
  status: V2SessionStatus;
  profileId?: string;
}

export function useV2Session() {
  const [session, setSession] = useState<V2Session>({ status: 'checking' });

  const retry = useCallback(async () => {
    setSession({ status: 'checking' });
    try {
      const result = await bootstrapTelegramSession();
      setSession(result ? { status: 'verified', profileId: result.profileId } : { status: 'error' });
    } catch {
      setSession({ status: 'error' });
    }
  }, []);

  useEffect(() => {
    void retry();
  }, [retry]);

  return { session, retry };
}
