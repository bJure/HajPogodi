import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FixtureDto } from '@/application/ports/services';

/**
 * In November 2026 HNS semafor stopped answering and every daily sync still
 * reported SUCCESS with only the ESPN half. HNL kickoffs stayed frozen at the
 * 12:00 placeholder and a match locked six hours early. A failing source must
 * surface as an error - while the half that did answer is still handed over.
 */
const semafor = vi.fn<() => Promise<FixtureDto[]>>();
const espn = vi.fn<() => Promise<FixtureDto[]>>();

vi.mock('@/infrastructure/football/semaforClient', () => ({
  listSemaforFixtures: () => semafor(),
  getSemaforFixture: vi.fn(),
}));
vi.mock('@/infrastructure/football/espnClient', () => ({
  listEspnFixtures: () => espn(),
  getEspnFixture: vi.fn(),
}));

const { compositeFootballApi, PartialScheduleError } = await import(
  '@/infrastructure/football/compositeClient'
);

const fixture = { fixtureId: 1 } as FixtureDto;

describe('composite schedule', () => {
  beforeEach(() => {
    semafor.mockReset();
    espn.mockReset();
  });

  it('returns everything when both sources answer', async () => {
    semafor.mockResolvedValue([fixture]);
    espn.mockResolvedValue([{ fixtureId: 2 } as FixtureDto]);

    await expect(compositeFootballApi.listSeasonFixtures(2026)).resolves.toHaveLength(2);
  });

  it('fails loudly when semafor is down, but keeps the ESPN half', async () => {
    semafor.mockRejectedValue(new Error('HNS semafor greška 403'));
    espn.mockResolvedValue([fixture]);

    const error = await compositeFootballApi.listSeasonFixtures(2026).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PartialScheduleError);
    const partial = error as InstanceType<typeof PartialScheduleError>;
    expect(partial.failedSources).toEqual(['semafor']);
    expect(partial.fixtures).toEqual([fixture]);
  });
});
