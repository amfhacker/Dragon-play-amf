import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/telegram/bootstrap.ts';

test('rewritten player-session requests reach the player session handler', async () => {
  const originalEnv = {
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';

  let statusCode = 200;
  let responseBody: unknown;
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(value: unknown) {
      responseBody = value;
      return this;
    },
  };

  try {
    await handler(
      {
        method: 'POST',
        headers: {},
        query: { dispatch: 'player-session' },
        body: { initData: 'x=1&hash=invalid' },
      },
      res,
    );
    assert.equal(statusCode, 401);
    assert.deepEqual(responseBody, { ok: false, code: 'INVALID_HASH' });
  } finally {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('rewritten leaderboard requests reach the shared handler and fail closed without server config', async () => {
  const originalEnv = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  let statusCode = 200;
  let responseBody: unknown;
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(value: unknown) {
      responseBody = value;
      return this;
    },
  };

  try {
    await handler(
      { method: 'GET', headers: {}, query: { dispatch: 'leaderboard' } },
      res,
    );
    assert.equal(statusCode, 503);
    assert.deepEqual(responseBody, { ok: false, code: 'SUPABASE_NOT_CONFIGURED' });
  } finally {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
