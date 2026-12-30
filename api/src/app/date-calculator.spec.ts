import {
  AstronomyEngineProvider,
  AstronomyProviderError,
  CachedAstronomyProvider,
} from '@maramataka-calendar/astronomy';
import {
  DEFAULT_MARAMATAKA_RULE_SET,
  MaramatakaService,
} from '@maramataka-calendar/maramataka-domain';
import { parseBirthday } from './api-query.dto';
import { MaramatakaController } from './maramataka.controller';
import { Logger } from '@nestjs/common';

describe('date lookup', () => {
  const birth = { date: '1990-03-15', location: 'wellington' };

  it('omits private provider messages and stacks from calculator errors', async () => {
    const service = new MaramatakaService({
      astronomyProvider: new AstronomyEngineProvider(),
      ruleSet: DEFAULT_MARAMATAKA_RULE_SET,
    });
    const error = new AstronomyProviderError(
      'astronomy-engine',
      'request-failed',
      'private-date',
    );
    error.stack = 'private-stack';
    const log = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      const controller = new MaramatakaController(service, {
        getBirthday: jest.fn().mockRejectedValue(error),
      });
      await expect(controller.getBirthday(birth)).rejects.toMatchObject({
        response: { message: 'Astronomy data is currently unavailable' },
      });
      expect(log).toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toMatch(
        /private-date|private-stack/,
      );
    } finally {
      log.mockRestore();
    }
  });

  it.each([
    ['2026-01-01', 'daylight'],
    ['2026-04-01', 'night'],
    ['2026-08-01', 'twilight'],
  ])('reports the light at Altair’s rise on %s UTC', async (day, light) => {
    const marker = DEFAULT_MARAMATAKA_RULE_SET.starMonthNaming?.markers.find(
      (item) => item.englishName === 'Altair',
    );
    if (!marker) throw new Error('Missing Altair fixture');
    const start = new Date(day);
    const sky = await new AstronomyEngineProvider().getBirthdaySky(
      parseBirthday(birth).location,
      marker,
      start,
      new Date(start.getTime() + 86_400_000),
    );
    expect(sky.rise?.light).toBe(light);
  });

  it('defaults to local midnight and distinguishes an explicit midnight birth', () => {
    const midnight = new Date('1990-03-14T11:00:00Z');
    expect(parseBirthday(birth)).toMatchObject({
      date: midnight,
      timeKnown: false,
    });
    expect(parseBirthday({ ...birth, time: '00:00' })).toMatchObject({
      date: midnight,
      timeKnown: true,
    });
  });

  it.each(['1900-01-01', '2099-12-31'])(
    'accepts the local boundary %s',
    (date) => {
      expect(() => parseBirthday({ ...birth, date })).not.toThrow();
    },
  );

  it.each(['1899-12-31', '2100-01-01', '9999-12-31'])(
    'rejects out-of-range %s',
    (date) => {
      expect(() => parseBirthday({ ...birth, date })).toThrow(
        '1900 through 2099',
      );
    },
  );

  it('rejects invalid dates, missing local times and unknown places', () => {
    expect(() => parseBirthday({ ...birth, date: '1990-02-30' })).toThrow();
    expect(() => parseBirthday({ ...birth, time: '24:00' })).toThrow();
    expect(() =>
      parseBirthday({ ...birth, date: '2024-09-29', time: '02:30' }),
    ).toThrow();
    expect(() => parseBirthday({ ...birth, location: 'unknown' })).toThrow();
  });

  it('keeps the final Pipiri recurrence before a shifted Christchurch year boundary', async () => {
    const service = new MaramatakaService({
      astronomyProvider: new CachedAstronomyProvider(
        new AstronomyEngineProvider(),
      ),
      ruleSet: DEFAULT_MARAMATAKA_RULE_SET,
    });
    const { location } = parseBirthday({ ...birth, location: 'christchurch' });
    const lookup = (now: Date) =>
      service.getBirthday(
        location,
        new Date('2028-05-24T12:00:00+12:00'),
        true,
        now,
      );
    const current = await lookup(new Date('2029-05-14T12:00:00+12:00'));
    expect(current).toMatchObject({
      mata: 'Whiro',
      marama: 'Te Tahi o Pipiri',
      nextBirthday: { isCurrent: true, observedOnWhiro: false },
    });
    expect(current?.nextBirthday?.startsAt.toISOString()).toMatch(
      /^2029-05-13T20:07/,
    );
    if (!current?.nextBirthday) throw new Error('Expected May recurrence');
    const next = await lookup(current.nextBirthday.endsAt);
    expect(next?.nextBirthday?.startsAt.toISOString()).toMatch(
      /^2029-06-11T19:54/,
    );
  });

  it('distinguishes absent Ruhanui from a shortened marama in Wellington', async () => {
    const service = new MaramatakaService({
      astronomyProvider: new CachedAstronomyProvider(
        new AstronomyEngineProvider(),
      ),
      ruleSet: DEFAULT_MARAMATAKA_RULE_SET,
    });
    const { location } = parseBirthday(birth);
    // All fixture dates are in Wellington winter (UTC+12).
    const lookup = (day: string, now: string) =>
      service.getBirthday(
        location,
        new Date(day + 'T12:00:00+12:00'),
        true,
        new Date(now),
      );
    const leap = await lookup('2023-06-19', '2024-01-01');
    expect(leap).toMatchObject({
      mata: 'Tirea',
      marama: 'Ruhanui',
      ruhanuiAbsentThisYear: true,
      nextBirthday: { observedOnWhiro: false },
    });
    expect(leap?.nextRuhanuiStartsAt?.toISOString()).toMatch(
      /^2026-06-14T19:52/,
    );
    expect(leap?.nextBirthday?.startsAt.toISOString()).toMatch(
      /^2026-06-15T20:59/,
    );

    const both = await lookup('2023-07-17', '2024-01-01');
    expect(both).toMatchObject({
      mata: 'Ōmutu',
      marama: 'Ruhanui',
      birthMarker: { name: 'Ruhanui', englishName: 'Sharatan' },
      ruhanuiAbsentThisYear: true,
      skippedShortMarama: true,
      nextBirthday: { observedOnWhiro: false },
    });
    expect(both?.nextBirthday?.startsAt.toISOString()).toMatch(
      /^2029-07-10T19:08/,
    );
    const restored = await lookup('2023-07-17', '2027-01-01');
    expect(restored?.nextBirthday?.observedOnWhiro).toBe(false);
    expect(restored?.nextBirthday?.startsAt.toISOString()).toMatch(
      /^2029-07-10T19:08/,
    );

    const short = await lookup('2028-06-22', '2029-06-12T00:00Z');
    expect(short).toMatchObject({
      marama: 'Te Tahi o Pipiri',
      ruhanuiAbsentThisYear: false,
      nextBirthday: { observedOnWhiro: false, isCurrent: false },
    });
    expect(short?.nextBirthday?.startsAt.getTime()).toBeGreaterThan(
      Date.parse('2029-06-12T00:00Z'),
    );
    if (!short?.nextBirthday) throw new Error('Expected an exact repeat');
    const repeat = await service.getCurrentNight(
      location,
      short.nextBirthday.startsAt,
    );
    expect(repeat?.night.mata.name).toBe(short.mata);
  }, 60000);

  it('resolves a previous evening rise and rolls forward after the matching mata ends', async () => {
    const service = new MaramatakaService({
      astronomyProvider: new CachedAstronomyProvider(
        new AstronomyEngineProvider(),
      ),
      ruleSet: DEFAULT_MARAMATAKA_RULE_SET,
    });
    const controller = new MaramatakaController(service, service);
    const lookup = jest.spyOn(service, 'getBirthday');
    const original = MaramatakaService.prototype.getBirthday.bind(service);
    lookup.mockImplementation((location, date, known) =>
      original(location, date, known, new Date('2026-12-01T00:00:00Z')),
    );
    const result = await controller.getBirthday({ ...birth, time: '08:30' });
    expect(result.timeBasis).toBe('birth-time');
    expect(result.mata).toBe('Takirau');
    expect(result.birthMarker).toMatchObject({
      name: 'Poutūterangi',
      englishName: 'Altair',
    });
    expect(result.marama).toBe('Te Ngahuru o Poutūterangi');
    expect(result.moon?.progressPercent).toBeCloseTo(83.8, 1);
    expect(result.nextBirthday?.startsAt.toISOString()).toMatch(
      /^2027-03-25T07:23/,
    );
    const { location, date } = parseBirthday(birth);
    if (!result.nextBirthday) throw new Error('Expected a birthday');
    const { startsAt, endsAt } = result.nextBirthday;
    expect(result.selectedSky?.rise?.risesAt.getTime()).toBeGreaterThanOrEqual(
      +result.startsAt,
    );
    expect(result.selectedSky?.rise?.risesAt.getTime()).toBeLessThan(
      +result.endsAt,
    );
    const sky = result.birthdaySky;
    if (!sky?.rise) throw new Error('Expected Altair to rise');
    expect(sky.rise.risesAt.getTime()).toBeGreaterThanOrEqual(+startsAt);
    expect(sky.rise.risesAt.getTime()).toBeLessThan(+endsAt);
    expect(sky.rise.direction).toBe('E');
    expect(sky.fractionIlluminated).toBeGreaterThan(0.5);
    expect(sky.waxing).toBe(false);
    const at = (instant: Date) => original(location, date, false, instant);
    const before = await at(new Date(startsAt.getTime() - 1));
    expect(before?.nextBirthday?.isCurrent).toBe(false);
    for (const instant of [startsAt, new Date(endsAt.getTime() - 1)]) {
      const current = await at(instant);
      expect(current?.birthdaySky).toEqual(sky);
      expect(current?.nextBirthday).toEqual({
        startsAt,
        endsAt,
        isCurrent: true,
        observedOnWhiro: false,
      });
    }
    const later = await at(endsAt);
    expect(later?.nextBirthday?.isCurrent).toBe(false);
    expect(later?.timeBasis).toBe('local-midnight');
    expect(later?.moon).toBeNull();
    expect(later?.nextBirthday?.startsAt.getUTCFullYear()).toBe(2028);
  }, 30000);
});
