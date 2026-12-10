import { v2Request } from '../../services/v2ApiClient.ts';
import { createRequestId } from '../../../services/requestId.ts';

export interface V2OperationResponse {
  operationId: string;
  stateVersion: number;
  delta?: unknown;
}

export async function submitV2Operation<TPayload>(
  type: string,
  payload: TPayload,
  expectedStateVersion: number,
): Promise<V2OperationResponse> {
  return v2Request<V2OperationResponse>('/api/v2/player/operation', {
    method: 'POST',
    body: JSON.stringify({
      operationId: createRequestId('op'),
      type,
      payload,
      expectedStateVersion,
    }),
  });
}
