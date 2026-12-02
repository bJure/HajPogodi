import { describe, expect, it } from 'vitest';
import {
  GOAL_HAJDUK_ID,
  mapGoalFixture,
  type GoalFixture,
} from '@/infrastructure/football/goalApiClient';
import { GOAL_BAND, goalFixtureId, goalHashId } from '@/infrastructure/football/providerIds';

/**
 * Goal-API is the only schedule source, so its mapper decides what every player
 * can predict on. These tests pin the parts that fail silently: the kickoff
 * (a wrong one locks or opens predictions at the wrong moment), which side
 * Hajduk is on, when a match counts as finished (that triggers scoring), and
 * that ids stay stable and inside INT4, or the sync duplicates every match.
 */
const INT4_MAX = 2_147_483_647;
const OPPONENT_ID = 'cmri0gkb4br6jlb07mvax47zh';

/** Shape copied from a live response, trimmed to the fields we read. */
function fixture(overrides: Partial<GoalFixture> = {}): GoalFixture {
  return {
    apiId: '817741',
    countryName: 'Croatia',
    leagueName: 'HNL',
    kickoffUtc: '2026-12-05T17:00:00.000Z',
    matchStatus: 'SCHEDULED',
    matchLive: '0',
    matchRound: '16',
    matchStadium: 'Gradski stadion Ivan Kusek Apas',
    homeTeamId: OPPONENT_ID,
    awayTeamId: GOAL_HAJDUK_ID,
    homeTeamScore: null,
    awayTeamScore: null,
    league: { id: 'cmr77dwa300hcrx06k4a5z7z4', name: 'HNL', logo: null },
    homeTeam: { id: OPPONENT_ID, name: 'Slaven Koprivnica', badge: null },
    awayTeam: { id: GOAL_HAJDUK_ID, name: 'Hajduk Split', badge: null },
    ...overrides,
  };
}

function mapped(overrides: Partial<GoalFixture> = {}) {
  const result = mapGoalFixture(fixture(overrides));
  if (!result) throw new Error('mapper nije vratio utakmicu');
  return result;
}

describe('Goal-API mapper', () => {
  it('uzima pravo UTC vrijeme pocetka, bez placeholdera', () => {
    // 17:00 UTC is 18:00 in Zagreb - the slot semafor had stuck at 12:00.
    expect(mapped().kickoffAt.toISOString()).toBe('2026-12-05T17:00:00.000Z');
  });

  it('prepoznaje gostovanje i protivnika', () => {
    const result = mapped();
    expect(result.isHome).toBe(false);
    expect(result.opponent.name).toBe('Slaven Koprivnica');
    expect(result.opponent.apiTeamId).toBe(goalHashId(OPPONENT_ID));
  });

  it('postojece natjecanje dobiva nas id i nase ime', () => {
    // Otherwise the sync would create an "HNL" competition next to "SuperSport HNL".
    expect(mapped().competition).toMatchObject({ apiLeagueId: 210, name: 'SuperSport HNL' });
    const cup = mapped({
      leagueName: 'Cup - 1/8-finals',
      matchRound: null,
      league: { id: 'cmr77dwa300hdrx06d150hhhk', name: 'Cup', logo: null },
    });
    expect(cup.competition).toMatchObject({ apiLeagueId: 211, type: 'CUP' });
    expect(cup.round).toBe('1/8-finals');
  });

  it('rezultat nakon produzetaka racuna se kao zavrsena utakmica', () => {
    const result = mapped({ matchStatus: 'AFTER_ET', homeTeamScore: 3, awayTeamScore: 2 });
    expect(result.status).toBe('FINISHED');
    expect(result.score).toEqual({ homeGoals: 3, awayGoals: 2 });
  });

  it('nepoznat status nikad ne postaje FINISHED', () => {
    // FINISHED starts scoring; a guess there would hand out points mid-match.
    expect(mapped({ matchStatus: 'HALF_TIME', matchLive: '1', homeTeamScore: 1, awayTeamScore: 0 }))
      .toMatchObject({ status: 'LIVE', score: null });
  });

  it('preskace prijateljske i tude utakmice', () => {
    expect(
      mapGoalFixture(fixture({ league: { id: 'x', name: 'Club Friendlies', logo: null } })),
    ).toBeNull();
    expect(mapGoalFixture(fixture({ awayTeamId: 'someone-else' }))).toBeNull();
  });
});

describe('Goal-API id-evi', () => {
  it('stanu u INT4 i ne sudaraju se sa starim izvorima', () => {
    // Semafor ids sit below 1e9, ESPN ids at 1e9 + ~4e8.
    const id = goalFixtureId('817741');
    expect(id).toBeGreaterThan(1_410_000_000);
    expect(id).toBeLessThanOrEqual(INT4_MAX);
    expect(goalHashId(OPPONENT_ID)).toBeGreaterThanOrEqual(GOAL_BAND);
    expect(goalHashId(OPPONENT_ID)).toBeLessThanOrEqual(INT4_MAX);
  });

  it('isti klub uvijek dobiva isti id', () => {
    // A different id on the next sync would create the club - and its matches - twice.
    expect(goalHashId(OPPONENT_ID)).toBe(goalHashId(OPPONENT_ID));
    expect(goalHashId(OPPONENT_ID)).not.toBe(goalHashId(GOAL_HAJDUK_ID));
  });
});
