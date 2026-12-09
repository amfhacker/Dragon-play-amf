export interface V2Principal {
  profileId: string;
  authUserId: string;
  telegramUserId: number;
  isAdmin: boolean;
}

export interface V2OperationRequest {
  operationId: string;
  type: string;
  payload: unknown;
  expectedStateVersion: number;
}

export interface V2OperationResult {
  ok: true;
  operationId: string;
  stateVersion: number;
  delta?: unknown;
}

export interface V2ErrorResult {
  ok: false;
  code: string;
  requestId?: string;
}
