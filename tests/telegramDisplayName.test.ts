import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTelegramDisplayName } from '../src/utils/telegramDisplayName.ts';

test('uses Telegram first and last name before the username handle', () => {
  assert.equal(formatTelegramDisplayName({
    id: 123456,
    firstName: 'ليلى',
    lastName: 'الحربي',
    username: 'layla_game',
  }), 'ليلى الحربي');
});

test('preserves Telegram Unicode names while normalizing control whitespace', () => {
  assert.equal(formatTelegramDisplayName({
    firstName: '  ❀.ارحمك\n',
    lastName: '👾 AMF\t⚛',
    username: 'AMF1899',
  }), '❀.ارحمك 👾 AMF ⚛');
});

test('uses username only when Telegram has no real name', () => {
  assert.equal(formatTelegramDisplayName({ username: '@dragon_tamer' }), 'dragon_tamer');
});

test('uses a stable Telegram-derived label only when name and username are absent', () => {
  assert.equal(formatTelegramDisplayName({ id: 987654321 }), 'TAMER_4321');
});
