import test from 'node:test';

import assert from 'node:assert/strict';

import crypto from 'node:crypto';

import verifyHandler from '../api/telegram/verify.ts';

import bootstrapHandler from '../api/telegram/bootstrap.ts';



const BOT_TOKEN = '123456:TEST_BOT_TOKEN';

type FakeRequest = {
  
  method: string;
  
  body?: unknown;
  
  headers: Record<string, string | undefined>;
  
};

type FakeResponse = {
  
  statusCode: number;
  
  body: unknown;
  
  status: (code: number) => FakeResponse;
  
  json: (value: unknown) => FakeResponse;
  
};

function makeResponse(): FakeResponse {
  
  const response = {
    
    statusCode: 200,
    
    body: undefined as unknown,
    
    status(code: number) { response.statusCode = code; return response; },
    
    json(value: unknown) { response.body = value; return response; },
    
  };
  
  return response;
  
}

function makeInitData(): string {
  
  const fields = {
    
    auth_date: String(Math.floor(Date.now() / 1000) - 60),
    
    user: JSON.stringify({ id: 987654321, first_name: 'Abdalkreem' }),
    
  };
  
  const dataCheckString = Object.entries(fields)
  
    .sort(([left], [right]) => left.localeCompare(right))
  
    .map(([key, value]) => `${key}=${value}`)
  
    .join('\n');
  
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  
  return new URLSearchParams({ ...fields, hash }).toString();
  
}

test('Vercel verify function returns the Telegram user for valid initData', async () => {
  
  process.env.TELEGRAM_BOT_TOKEN = BOT_TOKEN;
  
  const req: FakeRequest = { method: 'POST', body: { initData: makeInitData() }, headers: {} };
  
  const res = makeResponse();
  
  await verifyHandler(req as never, res as never);
  
  assert.equal(res.statusCode, 200);
  
  assert.deepEqual(res.body, {
    
    ok: true,
    
    user: {
      
      id: 987654321,
      
      firstName: 'Abdalkreem',
      
      lastName: undefined,
      
      username: undefined,
      
      languageCode: undefined,
      
    },
    
  });
  
});

test('Vercel bootstrap function rejects missing session data before database access', async () => {
  
  process.env.TELEGRAM_BOT_TOKEN = BOT_TOKEN;
  
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-secret';
  
  const req: FakeRequest = { method: 'POST', body: {}, headers: {} };
  
  const res = makeResponse();
  
  await bootstrapHandler(req as never, res as never);
  
  assert.equal(res.statusCode, 400);
  
  assert.deepEqual(res.body, { ok: false, code: 'MISSING_SESSION_DATA' });
  
});























































