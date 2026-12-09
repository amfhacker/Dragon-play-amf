import { useCallback, useState } from 'react';
import { v2Request } from '../../services/v2ApiClient';

export interface V2PlayerState {
  profileId: string;
  stateVersion: number;
  wallet: { AMF: number; corn: number; stars: number };
  dragonCount: number;
}

export type V2SyncStatus = 'idle' | 'loading' | 'synced' | 'conflict' | 'offline' | 'error';

export function useV2PlayerState() {
  const [state, setState] = useState<V2PlayerState | null>(null);
  const [syncStatus, setSyncStatus] = useState<V2SyncStatus>('idle');

  const load = useCallback(async () => {
    setSyncStatus('loading');
    try {
      const next = await v2Request<V2PlayerState>('/api/v2/player/state');
      setState(next);
      setSyncStatus('synced');
    } catch (error) {
      const code = error instanceof Error ? error.message : 'error';
      setSyncStatus(code === 'CONFLICT' ? 'conflict' : 'error');
    }
  }, []);

  return { state, syncStatus, load };
}
