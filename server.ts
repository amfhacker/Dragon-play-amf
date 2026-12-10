import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { getSharedAdChainStore } from './server/adChainDb.ts';
import { handleTelegramBootstrap, handleTelegramVerify } from './server/telegramServerlessHandlers.ts';
import { bearerToken, PlayerAppSessionError, verifyPlayerAppSession } from './server/playerAppSession.ts';
import { handleTelegramPlayerSession } from './server/telegramPlayerSessionHandlers.ts';
import { handleLegacyPlayerStateGet, handleLegacyPlayerStateSave } from './server/legacyPlayerStateHandlers.ts';
import { handleLegacySocialState } from './server/legacySocialStateHandlers.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const parsedPort = Number.parseInt(process.env.PORT ?? '', 10);
const PORT = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000;
const HOST = '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  const adChainStore = getSharedAdChainStore();
  const authorizedPlayerId = (req: express.Request, res: express.Response): string | null => {
    const token = bearerToken({ authorization: req.headers.authorization });
    if (!token) {
      res.status(401).json({ ok: false, code: 'MISSING_AUTHORIZATION' });
      return null;
    }
    try {
      return verifyPlayerAppSession(token).sub;
    } catch (error) {
      const code = error instanceof PlayerAppSessionError ? error.code : 'INVALID_PLAYER_SESSION';
      res.status(code === 'SESSION_SIGNING_NOT_CONFIGURED' ? 503 : 401).json({ ok: false, code });
      return null;
    }
  };

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      persistence: 'supabase-relational',
      adChain: IS_PROD ? 'serverless-supabase-route-required' : 'development-adapter',
      timestamp: Date.now(),
    });
  });

  app.post('/api/telegram/verify', (req, res) => {
    handleTelegramVerify(req, res);
  });

  app.post('/api/telegram/bootstrap', async (req, res) => {
    await handleTelegramBootstrap(req, res);
  });

  app.post('/api/telegram/player-session', async (req, res) => {
    await handleTelegramPlayerSession(req, res);
  });

  app.get('/api/legacy/player-state', async (req, res) => {
    await handleLegacyPlayerStateGet(req, res);
  });

  app.post('/api/legacy/player-state', async (req, res) => {
    await handleLegacyPlayerStateSave(req, res);
  });

  app.all('/api/legacy/social-state', async (req, res) => {
    await handleLegacySocialState(req, res);
  });

  app.get('/api/ad-chain', (req, res) => {
    const playerActorKey = authorizedPlayerId(req, res);
    if (!playerActorKey) return;
    try {
      const chain = adChainStore.getPlayerAdChain(playerActorKey);
      res.json({ ok: true, chain });
    } catch {
      res.status(400).json({ ok: false, message: 'معرف اللاعب غير صالح' });
    }
  });

  app.post('/api/ad-chain/start', (req, res) => {
    const playerActorKey = authorizedPlayerId(req, res);
    if (!playerActorKey) return;
    try {
      const { adIndex } = req.body ?? {};
      const result = adChainStore.attemptOpenAd(String(playerActorKey ?? ''), Number(adIndex));
      res.status(result.allowed ? 200 : 403).json(result);
    } catch {
      res.status(400).json({ ok: false, allowed: false, code: 'INVALID_INPUT', message: 'بيانات الطلب غير صالحة' });
    }
  });

  app.post('/api/ad-chain/watch-complete', (req, res) => {
    const playerActorKey = authorizedPlayerId(req, res);
    if (!playerActorKey) return;
    try {
      const { adIndex, rewarded, adsgramProof } = req.body ?? {};
      const result = adChainStore.recordAdWatchResult(
        String(playerActorKey ?? ''),
        Number(adIndex),
        {
          rewarded: Boolean(rewarded),
          adsgramProof: typeof adsgramProof === 'string' ? adsgramProof : undefined,
        }
      );
      res.status(result.ok ? 200 : 403).json(result);
    } catch {
      res.status(400).json({ ok: false, rewarded: false, code: 'INVALID_INPUT', message: 'بيانات الطلب غير صالحة' });
    }
  });

  app.post('/api/ad-chain/claim', (req, res) => {
    const playerActorKey = authorizedPlayerId(req, res);
    if (!playerActorKey) return;
    try {
      const { adIndex } = req.body ?? {};
      const result = adChainStore.claimAdReward(String(playerActorKey ?? ''), Number(adIndex));
      res.status(result.ok ? 200 : 409).json(result);
    } catch {
      res.status(400).json({ ok: false, code: 'INVALID_INPUT', message: 'بيانات الطلب غير صالحة' });
    }
  });

  // رابط استقبال إشعار Adsgram S2S Reward Callback عند إتمام اللاعب مشاهدة الإعلان
  // الصيغة القياسية في Adsgram: https://<domain>/api/adsgram/reward?userid=[userId]
  const handleAdsgramRewardCallback = (req: express.Request, res: express.Response) => {
    try {
      const configuredSecret = (process.env.ADSGRAM_WEBHOOK_SECRET ?? '').trim();
      if (configuredSecret) {
        const providedSecret = String(
          req.query.secret ?? req.query.token ?? req.headers['x-adsgram-secret'] ?? ''
        );
        const a = Buffer.from(configuredSecret);
        const b = Buffer.from(providedSecret);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          res.status(401).json({ ok: false, message: 'Unauthorized callback' });
          return;
        }
      }

      const rawUserId = String(
        req.query.userid ??
          req.query.userId ??
          req.query.playerActorKey ??
          req.body?.userid ??
          req.body?.userId ??
          req.body?.playerActorKey ??
          ''
      );
      const rawAdIndex = req.query.adIndex ?? req.body?.adIndex;
      const parsedAdIndex =
        rawAdIndex !== undefined && rawAdIndex !== '' ? Number(rawAdIndex) : undefined;
      const rawProof = req.query.record ?? req.query.proof ?? req.body?.proof;

      const result = adChainStore.recordAdWatchFromAdsgramWebhook(rawUserId, {
        adIndex: parsedAdIndex,
        proof: typeof rawProof === 'string' && rawProof.trim() ? rawProof : undefined,
      });

      res.status(result.ok ? 200 : 403).json(result);
    } catch {
      res.status(400).json({ ok: false, message: 'Invalid Adsgram callback parameters' });
    }
  };

  app.get('/api/adsgram/reward', handleAdsgramRewardCallback);
  app.post('/api/adsgram/reward', handleAdsgramRewardCallback);

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build not found');
      }
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`DRAGON x AMF server listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
