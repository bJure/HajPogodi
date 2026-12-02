import 'server-only';

/**
 * Id mapping for Goal-API, the single schedule source since December 2026.
 *
 * Our columns (`apiFootballFixtureId`, `apiFootballTeamId`,
 * `apiFootballLeagueId`) are Prisma `Int`, i.e. Postgres INT4. Goal-API ids do
 * not fit that as they are:
 *  - fixtures carry a numeric `apiId` (~8.5e5), which is used directly;
 *  - teams and leagues only expose cuid strings, which are hashed.
 *
 * Every value is shifted into a band of its own. Rows synced from the earlier
 * providers (HNS semafor below 1e9, ESPN at 1e9 + id, ESPN reaching ~1.41e9)
 * keep their old ids, and the band guarantees a Goal-API id can never land on
 * one of them and silently merge two different matches or clubs.
 */
export const GOAL_BAND = 1_500_000_000;

/** Largest value an INT4 column accepts. */
const INT4_MAX = 2_147_483_647;

/** Room above the band; keeps every hashed id inside INT4. */
const HASH_SPACE = INT4_MAX - GOAL_BAND;

export function goalFixtureId(apiId: string | number): number {
  const raw = typeof apiId === 'number' ? apiId : Number.parseInt(apiId, 10);
  if (!Number.isInteger(raw) || raw < 0) {
    throw new Error(`goal-api: id utakmice nije prirodan broj (${apiId})`);
  }
  const banded = GOAL_BAND + raw;
  // Loud on the way in beats a Postgres conversion error mid-sync.
  if (banded > INT4_MAX) {
    throw new Error(`goal-api: id ${banded} ne stane u INT4 stupac`);
  }
  return banded;
}

/**
 * Stable int for a Goal-API cuid (teams, leagues). FNV-1a: deterministic across
 * runs and runtimes, which is the whole requirement - the same club must map to
 * the same row on every sync.
 */
export function goalHashId(cuid: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < cuid.length; i += 1) {
    hash ^= cuid.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return GOAL_BAND + (hash % HASH_SPACE);
}
