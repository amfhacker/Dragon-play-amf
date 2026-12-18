import type { D1Database, D1PreparedStatement, D1Result } from './types.ts';

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const RECEIPT_TYPE = 'player.mutation.coordinator.v1';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface CoordinatedDomainWrite {
  /** Stable internal aggregate name; never supplied directly by an HTTP payload. */
  domain: string;
  /** A fixed, bound statement whose own predicate enforces that aggregate's expected version. */
  statement: D1PreparedStatement;
  /** Coordinated state writes must each change exactly one row or roll the whole batch back. */
  expectedChanges: number;
}

export type DomainVersionMap = Readonly<Record<string, number>>;

export interface PlayerMutationPlan<T extends JsonValue = JsonValue> {
  playerId: string;
  operationId: string;
  operationType: string;
  payloadHash: string;
  result: T;
  /** Optional legacy/global watermark CAS; domain-local intents need not serialize unrelated aggregates. */
  expectedPlayerStateVersion?: number;
  /** Versions read by the trusted intent for every relevant aggregate. */
  expectedVersions: DomainVersionMap;
  /** Expected snapshot after commit: written domains advance once; read-only domains stay stable. */
  domainVersionsAfter: DomainVersionMap;
  /** Prepared by trusted domain repositories; never accept SQL or statements from a client. */
  writes: CoordinatedDomainWrite[];
}

export type PlayerMutationOutcome<T extends JsonValue = JsonValue> =
  | { kind: 'committed'; result: T }
  | { kind: 'replayed'; result: T }
  | { kind: 'operation_id_reused' };

interface StoredReceipt {
  operation_type: string;
  result_json: string;
}

interface ReceiptEnvelope {
  coordinator: typeof RECEIPT_TYPE;
  payloadHash: string;
  operationType: string;
  domainVersionsBefore: Record<string, number>;
  domainVersionsAfter: Record<string, number>;
  result: JsonValue;
}

function isDomainVersionMap(value: unknown): value is Record<string, number> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value).every(([domain, version]) =>
    domain.length > 0 && domain.length <= 80 && Number.isSafeInteger(version) && version >= 0,
  );
}

function invariantFailureGuard(db: D1Database, expectedChanges: number): D1PreparedStatement {
  // A mismatch attempts a NOT NULL-violating insert. D1 batch therefore aborts
  // inside its transaction rather than allowing application-side checks after commit.
  return db.prepare(
    `INSERT INTO operation_receipts (player_id, operation_id, operation_type, result_json)
     SELECT NULL, NULL, NULL, NULL WHERE changes() != ?`,
  ).bind(expectedChanges);
}

function operationMarkerGuard(
  db: D1Database,
  playerId: string,
  operationId: string,
  payloadHash: string,
): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO operation_receipts (player_id, operation_id, operation_type, result_json)
     SELECT NULL, NULL, NULL, NULL
      WHERE NOT EXISTS (
        SELECT 1 FROM player_state_meta
         WHERE player_id = ? AND last_operation_id = ? AND last_payload_hash = ?
      ) OR EXISTS (
        SELECT 1 FROM operation_receipts WHERE player_id = ? AND operation_id = ?
      )`,
  ).bind(playerId, operationId, payloadHash, playerId, operationId);
}

function parseReceipt(row: StoredReceipt, input: PlayerMutationPlan): PlayerMutationOutcome | null {
  if (row.operation_type !== input.operationType) return { kind: 'operation_id_reused' };
  try {
    const parsed = JSON.parse(row.result_json) as Partial<ReceiptEnvelope>;
    if (parsed.coordinator !== RECEIPT_TYPE || typeof parsed.payloadHash !== 'string' ||
        parsed.operationType !== input.operationType || !('result' in parsed) ||
        !isDomainVersionMap(parsed.domainVersionsBefore) || !isDomainVersionMap(parsed.domainVersionsAfter)) {
      return { kind: 'operation_id_reused' };
    }
    if (parsed.payloadHash !== input.payloadHash) return { kind: 'operation_id_reused' };
    return { kind: 'replayed', result: parsed.result as JsonValue };
  } catch {
    return null;
  }
}

async function findReceipt(
  db: D1Database,
  playerId: string,
  operationId: string,
): Promise<StoredReceipt | null> {
  return db.prepare(
    `SELECT operation_type, result_json FROM operation_receipts
      WHERE player_id = ? AND operation_id = ? LIMIT 1`,
  ).bind(playerId, operationId).first<StoredReceipt>();
}

function validatePlan(input: PlayerMutationPlan): void {
  if (!input.playerId || input.playerId.length > 80) throw new Error('PLAYER_MUTATION_INVALID_PLAYER');
  if (!input.operationId || input.operationId.length > 128) throw new Error('PLAYER_MUTATION_INVALID_OPERATION_ID');
  if (!input.operationType || input.operationType.length > 80) throw new Error('PLAYER_MUTATION_INVALID_OPERATION_TYPE');
  if (!HASH_PATTERN.test(input.payloadHash)) throw new Error('PLAYER_MUTATION_INVALID_PAYLOAD_HASH');
  if (input.expectedPlayerStateVersion !== undefined &&
      (!Number.isSafeInteger(input.expectedPlayerStateVersion) || input.expectedPlayerStateVersion < 0)) {
    throw new Error('PLAYER_MUTATION_INVALID_PLAYER_STATE_VERSION');
  }
  if (!Array.isArray(input.writes) || input.writes.length === 0) throw new Error('PLAYER_MUTATION_EMPTY_WRITE_SET');
  if (!isDomainVersionMap(input.expectedVersions) || !isDomainVersionMap(input.domainVersionsAfter)) {
    throw new Error('PLAYER_MUTATION_INVALID_EXPECTED_VERSIONS');
  }
  const expectedDomains = Object.keys(input.expectedVersions).sort();
  const afterDomains = Object.keys(input.domainVersionsAfter).sort();
  if (expectedDomains.join('\0') !== afterDomains.join('\0')) {
    throw new Error('PLAYER_MUTATION_INVALID_DOMAIN_VERSION_SET');
  }
  const writtenDomains = new Set<string>();
  for (const write of input.writes) {
    if (!write.domain || write.domain.length > 80) throw new Error('PLAYER_MUTATION_INVALID_DOMAIN');
    if (!Number.isInteger(write.expectedChanges) || write.expectedChanges < 1) {
      throw new Error('PLAYER_MUTATION_INVALID_EXPECTED_CHANGES');
    }
    writtenDomains.add(write.domain);
  }
  for (const domain of expectedDomains) {
    const before = input.expectedVersions[domain];
    const after = input.domainVersionsAfter[domain];
    if (writtenDomains.has(domain) ? after !== before + 1 : after !== before) {
      throw new Error('PLAYER_MUTATION_INVALID_DOMAIN_VERSION_TRANSITION');
    }
  }
  for (const domain of writtenDomains) {
    if (!Object.hasOwn(input.expectedVersions, domain) || !Object.hasOwn(input.domainVersionsAfter, domain)) {
      throw new Error('PLAYER_MUTATION_EXPECTED_VERSION_MISSING');
    }
  }
  // Fail before opening a D1 batch if the receipt cannot be represented as JSON.
  if (JSON.stringify(input.result) === undefined) throw new Error('PLAYER_MUTATION_INVALID_RESULT');
}

/**
 * Coordinates trusted, already-validated aggregate writes. Each domain statement
 * must contain a bound CAS predicate for its own expected version. This primitive
 * does not decide game rules, expose a route, or accept SQL from clients.
 */
export async function runPlayerMutationCoordinator<T extends JsonValue>(
  db: D1Database,
  input: PlayerMutationPlan<T>,
): Promise<PlayerMutationOutcome<T>> {
  validatePlan(input);
  const prior = await findReceipt(db, input.playerId, input.operationId);
  if (prior) return (parseReceipt(prior, input) as PlayerMutationOutcome<T> | null) ?? { kind: 'operation_id_reused' };

  const envelope: ReceiptEnvelope = {
    coordinator: RECEIPT_TYPE,
    payloadHash: input.payloadHash,
    operationType: input.operationType,
    domainVersionsBefore: { ...input.expectedVersions },
    domainVersionsAfter: { ...input.domainVersionsAfter },
    result: input.result,
  };
  const resultJson = JSON.stringify(envelope);
  const statements: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO player_state_meta (player_id, state_version, last_operation_id, last_payload_hash)
       SELECT ?, 1, ?, ?
        WHERE (? IS NULL OR ? = 0 OR EXISTS (
                SELECT 1 FROM player_state_meta WHERE player_id = ?
              ))
          AND NOT EXISTS (SELECT 1 FROM operation_receipts WHERE player_id = ? AND operation_id = ?)
       ON CONFLICT(player_id) DO UPDATE SET
         state_version = player_state_meta.state_version + 1,
         last_operation_id = excluded.last_operation_id,
         last_payload_hash = excluded.last_payload_hash,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE (? IS NULL OR player_state_meta.state_version = ?)
         AND NOT EXISTS (SELECT 1 FROM operation_receipts WHERE player_id = ? AND operation_id = ?)`,
    ).bind(input.playerId, input.operationId, input.payloadHash,
      input.expectedPlayerStateVersion ?? null, input.expectedPlayerStateVersion ?? null,
      input.playerId, input.playerId, input.operationId,
      input.expectedPlayerStateVersion ?? null, input.expectedPlayerStateVersion ?? null,
      input.playerId, input.operationId),
    invariantFailureGuard(db, 1),
  ];

  for (const write of input.writes) {
    statements.push(operationMarkerGuard(db, input.playerId, input.operationId, input.payloadHash));
    statements.push(write.statement);
    statements.push(invariantFailureGuard(db, write.expectedChanges));
  }

  statements.push(
    operationMarkerGuard(db, input.playerId, input.operationId, input.payloadHash),
    db.prepare(
      `INSERT INTO operation_receipts (player_id, operation_id, operation_type, result_json)
       SELECT ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM player_state_meta
           WHERE player_id = ? AND last_operation_id = ? AND last_payload_hash = ?
        ) AND NOT EXISTS (
          SELECT 1 FROM operation_receipts WHERE player_id = ? AND operation_id = ?
        )`,
    ).bind(input.playerId, input.operationId, input.operationType, resultJson,
      input.playerId, input.operationId, input.payloadHash, input.playerId, input.operationId),
    invariantFailureGuard(db, 1),
  );

  let results: D1Result[];
  try {
    results = await db.batch(statements);
  } catch (error) {
    const racedReceipt = await findReceipt(db, input.playerId, input.operationId);
    if (racedReceipt) {
      return (parseReceipt(racedReceipt, input) as PlayerMutationOutcome<T> | null) ?? { kind: 'operation_id_reused' };
    }
    throw error;
  }

  if (results.at(-1)?.meta.changes !== 0) throw new Error('PLAYER_MUTATION_ATOMIC_WRITE_INVARIANT_FAILED');
  return { kind: 'committed', result: input.result };
}
