export interface V2JobEnvelope<TPayload = unknown> {
  jobId: string;
  kind: string;
  payload: TPayload;
  attempt: number;
}

export interface V2CacheAdapter {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T, ttlSeconds: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface V2RealtimeEvent<TPayload = unknown> {
  topic: string;
  type: string;
  payload: TPayload;
  occurredAt: string;
}

export function createV2JobId(kind: string, id: string): string {
  return `v2:${kind}:${id}`;
}
