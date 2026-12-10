import test from 'node:test';
import assert from 'node:assert/strict';
import { AdminAccessError, requireAdminProfile } from '../server/adminAccess.ts';

function mockSupabase(
  user: { id: string } | null,
  adminRole: { player_id: string; role: string } | null,
  roleError: Error | null = null,
) {
  return {
    auth: {
      async getUser() {
        return { data: { user }, error: user ? null : new Error('invalid') };
      },
    },
    from(table: string) {
      assert.equal(table, 'admin_roles');
      return {
        select() {
          return {
            eq() {
              return {
                async maybeSingle() {
                  return { data: adminRole, error: roleError };
                },
              };
            },
          };
        },
      };
    },
  } as any;
}

test('rejects an admin request without a bearer token', async () => {
  await assert.rejects(
    () => requireAdminProfile({ headers: {} }, mockSupabase({ id: 'u1' }, { player_id: 'u1', role: 'ADMIN' })),
    (error: unknown) => error instanceof AdminAccessError && error.code === 'MISSING_AUTHORIZATION',
  );
});

test('rejects authenticated users with a non-ADMIN admin_roles assignment', async () => {
  await assert.rejects(
    () => requireAdminProfile({ headers: { authorization: 'Bearer token' } }, mockSupabase({ id: 'u1' }, { player_id: 'u1', role: 'SUPPORT' })),
    (error: unknown) => error instanceof AdminAccessError && error.code === 'ADMIN_REQUIRED',
  );
});

test('does not grant access from profiles.role when there is no admin_roles assignment', async () => {
  await assert.rejects(
    () => requireAdminProfile({ headers: { authorization: 'Bearer token' } }, mockSupabase({ id: 'u1' }, null)),
    (error: unknown) => error instanceof AdminAccessError && error.code === 'ADMIN_REQUIRED',
  );
});

test('returns the authorized admin role for an authenticated admin', async () => {
  const profile = { id: 'u1', role: 'ADMIN' };
  const result = await requireAdminProfile(
    { headers: { authorization: 'Bearer token' } },
    mockSupabase({ id: 'u1' }, { player_id: 'u1', role: 'ADMIN' }),
  );
  assert.deepEqual(result, profile);
});

test('fails closed when the admin role lookup fails', async () => {
  await assert.rejects(
    () => requireAdminProfile(
      { headers: { authorization: 'Bearer token' } },
      mockSupabase({ id: 'u1' }, null, new Error('database unavailable')),
    ),
    (error: unknown) => error instanceof AdminAccessError && error.code === 'ADMIN_ROLE_LOOKUP_FAILED',
  );
});
