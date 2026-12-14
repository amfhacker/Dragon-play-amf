import type { PlayerCoreStateSection } from './playerCoreState.ts';

/**
 * This is deliberately a server-owned capability declaration, not a client hint.
 * A core-state response must never be treated as a complete React GameState until
 * every missing domain below has a validated D1 representation and round-trip test.
 */
export const CORE_STATE_SUPPORTED_DOMAINS = [
  'player-profile',
  'wallet',
  'owned-dragons',
  'inventory',
  'display-preferences',
  'versioned-json-sections',
] as const;

export const GAME_STATE_RESTORE_GAPS = [
  'section-schema-versioning-and-read-path-validation',
  'complete-egg-board-and-breeding-storage',
  'dragon-customization-vault-storage',
  'server-authoritative-claims-and-progression',
  'market-and-escrow-domain-storage',
  'alliance-and-competition-domain-storage',
  'react-game-state-round-trip-adapter',
] as const;

export interface GameStateReadiness {
  status: 'partial';
  supportedDomains: readonly string[];
  missingDomains: readonly string[];
}

/** Current D1 DTO is explicitly partial; the status cannot be promoted by client data. */
export function describeGameStateReadiness(
  _sections: Partial<Record<string, PlayerCoreStateSection>>,
): GameStateReadiness {
  return {
    status: 'partial',
    supportedDomains: CORE_STATE_SUPPORTED_DOMAINS,
    missingDomains: GAME_STATE_RESTORE_GAPS,
  };
}
