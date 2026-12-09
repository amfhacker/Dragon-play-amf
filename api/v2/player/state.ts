import { handleV2PlayerState } from '../../../server/v2/playerHandlers.ts';
import type { V2Request, V2Response } from '../../../server/v2/playerHandlers.ts';

export default async function handler(req: V2Request, res: V2Response): Promise<void> {
  await handleV2PlayerState(req, res);
}
