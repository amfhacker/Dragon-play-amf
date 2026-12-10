import { useCallback, useState } from 'react';
import { v2Request, V2ApiError } from '../../services/v2ApiClient.ts';

export interface V2PlayerProfile {
  id: string;
  telegram_user_id?: number | null;
  username?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  language_code?: string | null;
}

export interface V2PlayerState {
  profile: V2PlayerProfile;
  stateVersion: number;
  updatedAt: string | null;
  wallet: { corn: number; stars: number };
  dailyLoginClaimed: boolean;
}

export type V2SyncStatus = 'idle' | 'loading' | 'synced' | 'conflict' | 'offline' | 'error';

export function useV2PlayerState() {
  const [state, setState] = useState<V2PlayerState | null>(null);
  const [syncStatus, setSyncStatus] = useState<V2SyncStatus>('idle');
  const [lastError, setLastError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setSyncStatus('loading');
    setLastError(null);
    try {
      const next = await v2Request<V2PlayerState>('/api/v2/player/state');
      setState(next);
      setSyncStatus('synced');
      return next;
    } catch (error) {
      const apiError = error instanceof V2ApiError ? error : null;
      const code = apiError?.payload.code ?? (error instanceof Error ? error.message : 'PLAYER_STATE_FAILED');
      setLastError(code);
      setSyncStatus(code === 'STATE_VERSION_CONFLICT' ? 'conflict' : 'error');
      return null;
    }
  }, []);

  const applyConfirmedVersion = useCallback((stateVersion: number) => {
    setState((current) => current ? { ...current, stateVersion, updatedAt: new Date().toISOString() } : current);
    setSyncStatus('synced');
    setLastError(null);
  }, []);

  return { state, syncStatus, lastError, load, applyConfirmedVersion };
}
