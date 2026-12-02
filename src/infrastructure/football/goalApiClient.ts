import 'server-only';
import type { FixtureDto, FootballApiPort } from '@/application/ports/services';
import { getEnv } from '@/lib/env';
import { logger } from '@/infrastructure/logging/logger';
import { goalFixtureId, goalHashId } from './providerIds';

/**
 * Goal-API adapter - the single schedule and result source.
 *
 * It replaced HNS semafor and ESPN in December 2026: semafor started answering
 * every server request with a Cloudflare 403, which froze HNL kickoffs at the
 * 12:00 placeholder. Goal-API covers HNL, the Croatian Cup and the UEFA
 * competitions in one feed, so there is no longer a second source to merge.
 */
const BASE_URL = 'https://api.goal-api.com/v1';

/** Goal-API's own id for Hajduk Split. */
export const GOAL_HAJDUK_ID = 'cmri0gk7obr5blb07ywp0zetj';

const PAGE_SIZE = 100;

/** The subset of a Goal-API fixture this adapter reads. */
export interface GoalFixture {
  readonly apiId: string;
  readonly countryName: string | null;
  readonly leagueName: string;
  readonly kickoffUtc: string;
  readonly matchStatus: string;
  readonly matchLive: string | null;
  readonly matchRound: string | null;
  readonly matchStadium: string | null;
  readonly homeTeamId: string;
  readonly awayTeamId: string;
  readonly homeTeamScore: number | null;
  readonly awayTeamScore: number | null;
  readonly league: { readonly id: string; readonly name: string; readonly logo: string | null };
  readonly homeTeam: { readonly id: string; readonly name: string; readonly badge: string | null };
  readonly awayTeam: { readonly id: string; readonly name: string; readonly badge: string | null };
}

interface KnownCompetition {
  readonly apiLeagueId: number;
  readonly name: string;
  readonly type: FixtureDto['competition']['type'];
}

/**
 * Goal-API leagues mapped onto the competitions already seeded, so the switch
 * reuses those rows - with our names - instead of creating "HNL" next to
 * "SuperSport HNL". Keyed by Goal-API's league name; the Croatian Cup is just
 * "Cup" there, so it is also checked against the country.
 */
const KNOWN_COMPETITIONS: Readonly<Record<string, KnownCompetition>> = {
  HNL: { apiLeagueId: 210, name: 'SuperSport HNL', type: 'LEAGUE' },
  'Croatia/Cup': { apiLeagueId: 211, name: 'Hrvatski nogometni kup', type: 'CUP' },
  'UEFA Champions League': { apiLeagueId: 2, name: 'UEFA Liga prvaka', type: 'EUROPE' },
  'UEFA Europa League': { apiLeagueId: 3, name: 'UEFA Europska liga', type: 'EUROPE' },
  'UEFA Conference League': { apiLeagueId: 848, name: 'UEFA Konferencijska liga', type: 'EUROPE' },
};

/** Friendlies were never part of the game; the old sources did not list them. */
const IGNORED_LEAGUES = new Set(['Club Friendlies']);

function competitionFor(fixture: GoalFixture): FixtureDto['competition'] {
  const key =
    fixture.league.name === 'Cup' && fixture.countryName === 'Croatia' ? 'Croatia/Cup' : fixture.league.name;
  const known = KNOWN_COMPETITIONS[key];
  if (known) return { ...known, logoUrl: fixture.league.logo };

  // Something new (a Super Cup, a different UEFA tier): keep it, under a
  // hashed id, and let the admin confirm it like any other synced match.
  const name = fixture.league.name;
  return {
    apiLeagueId: goalHashId(fixture.league.id),
    name,
    type: /uefa/i.test(name) ? 'EUROPE' : /cup|kup/i.test(name) ? 'CUP' : 'LEAGUE',
    logoUrl: fixture.league.logo,
  };
}

/**
 * Goal-API statuses seen so far: SCHEDULED, FINISHED, AFTER_ET. The rest are
 * the obvious variants; anything unrecognised falls back on the live flag
 * rather than being guessed into FINISHED, which would trigger scoring.
 */
function mapStatus(fixture: GoalFixture): FixtureDto['status'] {
  const status = fixture.matchStatus.toUpperCase();
  if (['FINISHED', 'AFTER_ET', 'AFTER_PEN', 'AFTER_PENALTIES', 'FT', 'AET'].includes(status)) {
    return 'FINISHED';
  }
  if (status === 'POSTPONED') return 'POSTPONED';
  if (['CANCELLED', 'CANCELED', 'ABANDONED'].includes(status)) return 'CANCELLED';
  if (status === 'SCHEDULED' || status === 'NOT_STARTED') return 'SCHEDULED';
  return fixture.matchLive === '1' ? 'LIVE' : 'SCHEDULED';
}

/**
 * Pure mapper, exported so it can be tested against saved responses.
 * Returns null for fixtures that are not ours or are deliberately ignored.
 */
export function mapGoalFixture(fixture: GoalFixture, ourTeamId = GOAL_HAJDUK_ID): FixtureDto | null {
  const isHome = fixture.homeTeamId === ourTeamId;
  if (!isHome && fixture.awayTeamId !== ourTeamId) return null;
  if (IGNORED_LEAGUES.has(fixture.league.name)) return null;

  const kickoffAt = new Date(fixture.kickoffUtc);
  if (Number.isNaN(kickoffAt.getTime())) return null;

  const opponent = isHome ? fixture.awayTeam : fixture.homeTeam;
  const status = mapStatus(fixture);
  // The score after extra time, without penalties - what the old sources stored.
  const score =
    status === 'FINISHED' && fixture.homeTeamScore !== null && fixture.awayTeamScore !== null
      ? { homeGoals: fixture.homeTeamScore, awayGoals: fixture.awayTeamScore }
      : null;

  // HNL has numbered rounds; cup and UEFA put the stage in the league name.
  const stage = fixture.leagueName.split(' - ')[1]?.trim() ?? null;

  return {
    fixtureId: goalFixtureId(fixture.apiId),
    kickoffAt,
    status,
    round: fixture.matchRound ?? stage,
    venue: fixture.matchStadium,
    isHome,
    opponent: {
      apiTeamId: goalHashId(opponent.id),
      name: opponent.name,
      logoUrl: opponent.badge,
    },
    competition: competitionFor(fixture),
    score,
    raw: fixture,
  };
}

async function request(path: string): Promise<{ data: GoalFixture[]; hasMore: boolean }> {
  const key = getEnv().GOAL_API_KEY;
  if (!key) throw new Error('GOAL_API_KEY nije postavljen');

  const response = await fetch(`${BASE_URL}${path}`, {
    headers: { authorization: `Bearer ${key}` },
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Goal-API greška ${response.status}`);

  const body = (await response.json()) as {
    data?: GoalFixture[];
    pagination?: { hasMore?: boolean };
  };
  return { data: body.data ?? [], hasMore: body.pagination?.hasMore === true };
}

/** All of Hajduk's fixtures between two dates (YYYY-MM-DD), every page. */
async function listHajdukFixtures(from: string, to: string): Promise<FixtureDto[]> {
  const fixtures: FixtureDto[] = [];

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await request(
      `/fixtures?teamId=${GOAL_HAJDUK_ID}&from=${from}&to=${to}&limit=${PAGE_SIZE}&offset=${offset}`,
    );
    for (const raw of page.data) {
      const fixture = mapGoalFixture(raw);
      if (fixture) fixtures.push(fixture);
    }
    if (!page.hasMore || page.data.length === 0) break;
  }

  return fixtures;
}

function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export const goalApiClient: FootballApiPort = {
  async listSeasonFixtures(seasonApiYear) {
    // A season runs summer to summer; June on both ends catches early UEFA
    // qualifiers and a late cup final.
    const fixtures = await listHajdukFixtures(`${seasonApiYear}-06-01`, `${seasonApiYear + 1}-06-30`);

    // Hajduk always has fixtures in a season, so nothing at all means the
    // answer was wrong, not that the schedule is empty.
    if (fixtures.length === 0) {
      throw new Error(`Goal-API: nema nijedne Hajdukove utakmice za sezonu ${seasonApiYear}`);
    }

    logger.info({ count: fixtures.length }, 'Goal-API raspored dohvacen');
    return fixtures;
  },

  async getFixture(fixtureId) {
    // Fixtures are addressed by cuid upstream; we store the numeric apiId. The
    // poller only asks about matches that kicked off in the last few hours, so
    // one request for the surrounding days finds it.
    const now = new Date();
    const from = day(new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000));
    const to = day(new Date(now.getTime() + 24 * 60 * 60 * 1000));
    const fixtures = await listHajdukFixtures(from, to);
    return fixtures.find((f) => f.fixtureId === fixtureId) ?? null;
  },
};
