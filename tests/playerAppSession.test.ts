import test from 'node:test';
import assert from 'node:assert/strict';
import { issuePlayerAppSession, PlayerAppSessionError, verifyPlayerAppSession } from '../server/playerAppSession.ts';

const profileId = '4f8e6d23-b627-4b8f-b34f-4f4b07f86f42';
const telegramUserId = '987654321';
const now = 1_800_000_000_000;

function configureSecret() {
  process.env.TELEGRAM_SESSION_SIGNING_SECRET = 'unit-test-signing-secret';
}

test('signed Legacy player session validates the durable profile and binding claims', () => {
  configureSecret();
  const issued = issuePlayerAppSession(profileId, telegramUserId, 'update', now);
  const claims = verifyPlayerAppSession(issued.token, now + 1000);
  assert.equal(claims.sub, profileId);
  assert.equal(claims.tgid, telegramUserId);
  assert.equal(claims.binding, 'update');
  assert.equal(issued.expiresAt, claims.exp * 1000);
});

test('signed Legacy player session rejects signature tampering', () => {
  configureSecret();
  const issued = issuePlayerAppSession(profileId, telegramUserId, 'create', now);
  const parts = issued.token.split('.');
  parts[1] = Buffer.from(JSON.stringify({ sub: 'd7478e12-cdf6-4c16-89b2-8a8836b43ccd' })).toString('base64url');
  assert.throws(() => verifyPlayerAppSession(parts.join('.'), now), PlayerAppSessionError);
});

test('signed Legacy player session expires and cannot be used past its lifetime', () => {
  configureSecret();
  const issued = issuePlayerAppSession(profileId, telegramUserId, 'update', now);
  assert.throws(() => verifyPlayerAppSession(issued.token, now + 12 * 60 * 60 * 1000), PlayerAppSessionError);
});
