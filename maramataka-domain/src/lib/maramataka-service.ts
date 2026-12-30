import {
  AstronomyProvider,
  AstronomyProviderError,
  BoundedCache,
  CacheProfile,
  DawnSky,
  findAstronomyProviderError,
  formatIsoDateInTimezone,
  Location,
  MoonDetails,
  FullMoon,
  MoonRise,
  NewMoon,
  parseLocalDateTimeInTimezone,
  StarMarker,
  StarMarkerAppearanceWindow,
  StarMarkerDefinition,
  StarMarkerNightInvisibilityPeriod,
  StarMarkerWindowAppearance,
} from '@maramataka-calendar/astronomy';
import {
  CurrentMaramatakaNight,
  MaramatakaCycleAnchor,
  MaramatakaCycleDetails,
  MaramatakaMonth,
  MaramatakaNight,
  MaramatakaStarMonth,
  MaramatakaYear,
  MaramatakaYearDiagnostic,
  MaramatakaYearEvent,
  MaramatakaYearMonth,
} from './maramataka';
import { Mata, MaramatakaVersion } from './mata';
import {
  createMaramatakaRuleSetFingerprint,
  MaramatakaRuleSet,
  summarizeRuleSet,
} from './maramataka-rule-set';
import { generateMaramatakaMonth } from './maramataka-month-generator';
import {
  MITA_TE_TAI_BEST_MATA,
  MITA_TE_TAI_BEST_OBSERVATIONAL_RULE_SET,
} from './mita-te-tai-best';
import {
  LIVING_BY_THE_STARS_MATA,
  LIVING_BY_THE_STARS_OBSERVATIONAL_RULE_SET,
} from './living-by-the-stars';
import { calculateWhiroStart, findWhiroMoonrise } from './whiro-calculator';

type WhiroCalculatorFn = typeof calculateWhiroStart;
type MonthGeneratorFn = typeof generateMaramatakaMonth;

interface CurrentMaramatakaNightContext extends CurrentMaramatakaNight {
  month: MaramatakaMonth;
}

interface PhaseFetchResult<T> {
  year: number;
  values: T[];
  error?: string;
}

type MonthScopedStarMarker = StarMarker & {
  monthSequence: number;
  monthName: string;
  scope: 'month';
};

type SeasonalStarMarker = StarMarker & {
  scope: 'seasonal';
  monthSequence?: undefined;
  monthName?: undefined;
};

type TimelineStarMarker = MonthScopedStarMarker | SeasonalStarMarker;

interface TimelineStarMarkerWindow extends StarMarkerAppearanceWindow {
  scope: 'month' | 'seasonal';
  monthSequence?: number;
  monthName?: string;
}

const ASTRONOMICAL_NIGHT_SUN_ALTITUDE_DEGREES = -18;
const DEFAULT_MATARIKI_PUBLIC_HOLIDAY_TARGET_MATA = [
  'Tangaroa-ā-mua',
  'Tangaroa-ā-roto',
  'Tangaroa-whakapau',
  'Tangaroa whāriki kio-kio',
];
const MONTH_CACHE_LIMIT = 48;
const YEAR_CACHE_LIMIT = 12;
const YEAR_CORE_CACHE_LIMIT = 12;

// Resolving the following Pipiri can require counting through its next candidate.
function starYearAnchorYears(year: number): number[] {
  return [year - 1, year, year + 1, year + 2];
}

interface YearMonthResult {
  month: MaramatakaYearMonth;
  events: MaramatakaYearEvent[];
}

interface MaramatakaYearCore {
  year: number;
  startsAt: Date;
  endsAt: Date;
  months: MaramatakaYearMonth[];
  diagnostics: MaramatakaYearDiagnostic[];
  yearStartsAt?: NewMoon;
  yearEndsAt?: NewMoon;
  yearSpecificEvents: MaramatakaYearEvent[];
}

interface StarYearPlan {
  year: number;
  yearStartsAt?: NewMoon;
  yearEndsAt?: NewMoon;
  maramaPlans: MaramaPlan[];
}

interface MaramaPlan {
  sequence: number;
  newMoon: NewMoon;
  nextNewMoon?: NewMoon;
  starMonthSequence?: number;
}

interface MoonRiseDateRange {
  startsOn: string;
  endsOn: string;
}

export interface MaramatakaServiceDependencies {
  cacheProfile?: CacheProfile;
  astronomyProvider: AstronomyProvider;
  calculateWhiroStartFn?: WhiroCalculatorFn;
  generateMaramatakaMonthFn?: MonthGeneratorFn;
  ruleSet?: MaramatakaRuleSet;
  mata?: Mata[];
  version?: MaramatakaVersion;
}

export interface MaramatakaYearOptions {
  includeTimelineEvents?: boolean;
}

export class MaramatakaService {
  private readonly astronomyProvider: AstronomyProvider;
  private readonly calculateWhiroStartFn: WhiroCalculatorFn;
  private readonly generateMaramatakaMonthFn: MonthGeneratorFn;
  private readonly ruleSet: MaramatakaRuleSet;
  private readonly ruleSetFingerprint: string;
  private readonly ruleSetMarkerDefinitions: StarMarkerDefinition[];
  private readonly matarikiHolidayNewMoonCache: BoundedCache<
    string,
    NewMoon | undefined
  >;
  private readonly annualMarkerFirstAppearanceCache: BoundedCache<
    string,
    Promise<StarMarker | undefined>
  >;
  private readonly annualCalibrationMarkerFirstAppearancesCache: BoundedCache<
    string,
    Promise<Map<string, StarMarker>>
  >;
  private readonly monthCache: BoundedCache<string, Promise<MaramatakaMonth>>;
  private readonly yearCache: BoundedCache<string, Promise<MaramatakaYear>>;
  private readonly yearCoreCache: BoundedCache<
    string,
    Promise<MaramatakaYearCore>
  >;

  constructor(dependencies: MaramatakaServiceDependencies) {
    this.matarikiHolidayNewMoonCache = new BoundedCache(
      512,
      dependencies.cacheProfile,
      'matarikiHolidayNewMoon',
    );
    this.annualMarkerFirstAppearanceCache = new BoundedCache(
      512,
      dependencies.cacheProfile,
      'annualMarkerFirstAppearance',
    );
    this.annualCalibrationMarkerFirstAppearancesCache = new BoundedCache(
      512,
      dependencies.cacheProfile,
      'annualCalibrationMarkerFirstAppearances',
    );
    this.monthCache = new BoundedCache(
      MONTH_CACHE_LIMIT,
      dependencies.cacheProfile,
      'month',
    );
    this.yearCache = new BoundedCache(
      YEAR_CACHE_LIMIT,
      dependencies.cacheProfile,
      'year',
    );
    this.yearCoreCache = new BoundedCache(
      YEAR_CORE_CACHE_LIMIT,
      dependencies.cacheProfile,
      'yearCore',
    );
    this.astronomyProvider = dependencies.astronomyProvider;
    this.calculateWhiroStartFn =
      dependencies.calculateWhiroStartFn ?? calculateWhiroStart;
    this.generateMaramatakaMonthFn =
      dependencies.generateMaramatakaMonthFn ?? generateMaramatakaMonth;
    this.ruleSet =
      dependencies.ruleSet ??
      this.createLegacyRuleSet(dependencies.mata, dependencies.version);
    this.ruleSetFingerprint = createMaramatakaRuleSetFingerprint(this.ruleSet);
    this.ruleSetMarkerDefinitions = this.createRuleSetMarkerDefinitions();
  }

  async getMonth(location: Location, date: Date): Promise<MaramatakaMonth> {
    const requestedYear = date.getUTCFullYear();
    const requestedTime = date.getTime();

    const [previousYearNewMoons, requestedYearNewMoons, nextYearNewMoons] =
      await Promise.all([
        this.astronomyProvider.getNewMoons(requestedYear - 1),
        this.astronomyProvider.getNewMoons(requestedYear),
        this.astronomyProvider.getNewMoons(requestedYear + 1),
      ]);
    const newMoons = [
      ...this.asArray(previousYearNewMoons),
      ...this.asArray(requestedYearNewMoons),
      ...this.asArray(nextYearNewMoons),
    ];

    const relevantNewMoon = this.findRelevantNewMoon(newMoons, requestedTime);

    if (!relevantNewMoon) {
      throw new Error('No New Moon found for requested period');
    }

    const monthCacheKey = this.monthCacheKey(
      location,
      relevantNewMoon.occursAt,
    );
    const cachedMonth = this.monthCache.get(monthCacheKey);
    if (cachedMonth) {
      return cachedMonth;
    }

    const monthPromise = (async () => {
      const whiroDate = this.formatIsoDateForLocation(
        relevantNewMoon.occursAt,
        location,
      );
      const moonRises = await this.fetchMoonRisesForMonth(whiroDate, location);

      try {
        return {
          ...this.createDetailedMonthFromMoonRises({
            relevantNewMoon,
            newMoons,
            location,
            moonRises,
          }),
          starMonthSequence: await this.calculateStarMonthSequence(
            newMoons,
            relevantNewMoon,
            location,
          ),
        };
      } catch (error) {
        throw new Error(
          `Failed to generate Maramataka month: ${this.getErrorMessage(error)}`,
        );
      }
    })();

    this.monthCache.set(monthCacheKey, monthPromise);

    try {
      return await monthPromise;
    } catch (error) {
      this.monthCache.delete(monthCacheKey);
      throw error;
    }
  }

  private createDetailedMonthFromMoonRises(input: {
    relevantNewMoon: NewMoon;
    newMoons: NewMoon[];
    location: Location;
    moonRises: MoonRise[];
  }): MaramatakaMonth {
    const { relevantNewMoon, newMoons, location, moonRises } = input;
    const whiroDate = this.formatIsoDateForLocation(
      relevantNewMoon.occursAt,
      location,
    );

    let whiroStartsAt: Date;
    try {
      whiroStartsAt = this.calculateWhiroStartFn({
        newMoonAt: relevantNewMoon.occursAt,
        newMoonLocalDate: whiroDate,
        moonRises,
      });
    } catch (error) {
      throw new Error(
        `Failed to calculate Whiro start: ${this.getErrorMessage(error)}`,
      );
    }

    const whiroStartIndex = moonRises.findIndex(
      (moonRise) => moonRise.risesAt.getTime() === whiroStartsAt.getTime(),
    );

    if (whiroStartIndex === -1) {
      throw new Error(
        'Calculated Whiro start does not match retrieved moonrise intervals',
      );
    }

    const monthMoonRises = moonRises.slice(
      whiroStartIndex,
      this.findMonthEndMoonRiseIndex(
        moonRises,
        whiroStartIndex,
        newMoons,
        relevantNewMoon,
        location,
      ) + 1,
    );
    const monthMata = this.selectMataForMoonRiseIntervals(
      this.ruleSet.mata,
      monthMoonRises,
    );

    return this.generateMaramatakaMonthFn({
      version: this.version,
      ruleSet: summarizeRuleSet(this.ruleSet),
      whiroStartsAt,
      mata: monthMata,
      moonRises: monthMoonRises,
    });
  }

  private monthCacheKey(location: Location, newMoonAt: Date): string {
    return [
      this.ruleSetFingerprint,
      location.latitude,
      location.longitude,
      location.timezone,
      newMoonAt.toISOString(),
    ].join(':');
  }

  async getMoonDetails(location: Location, date: Date): Promise<MoonDetails> {
    const localDate = this.formatIsoDateForLocation(date, location);

    return this.astronomyProvider.getMoonDetails(localDate, location);
  }

  async getYear(
    location: Location,
    date: Date,
    options: MaramatakaYearOptions = {},
  ): Promise<MaramatakaYear> {
    const includeTimelineEvents = options.includeTimelineEvents ?? true;
    const requestedLocalDate = this.formatIsoDateForLocation(date, location);
    const localYear = Number(requestedLocalDate.slice(0, 4));
    const localMonth = Number(requestedLocalDate.slice(5, 7));
    let starYear = localMonth >= 6 ? localYear : localYear - 1;
    const newMoonResults = await Promise.all(
      starYearAnchorYears(starYear).map((year) =>
        this.getOptionalNewMoons(year),
      ),
    );
    const newMoonDiagnostics = this.createPhaseProviderDiagnostics(
      newMoonResults,
      'New Moon anchors',
    );
    const newMoons = newMoonResults
      .flatMap((result) => result.values)
      .sort((a, b) => a.occursAt.getTime() - b.occursAt.getTime());
    const candidateYearStartsAt = await this.findStarYearStartNewMoon(
      newMoons,
      starYear,
      location,
    );
    if (
      candidateYearStartsAt &&
      date.getTime() < candidateYearStartsAt.occursAt.getTime()
    ) {
      starYear -= 1;
    } else if (candidateYearStartsAt) {
      const candidateYearEndsAt = await this.findStarYearEndNewMoon(
        newMoons,
        starYear,
        candidateYearStartsAt,
        location,
      );
      if (
        candidateYearEndsAt &&
        date.getTime() >= candidateYearEndsAt.occursAt.getTime()
      ) {
        starYear += 1;
      }
    }
    const yearCacheKey = this.yearCacheKey(
      location,
      starYear,
      includeTimelineEvents,
    );
    const cachedYear = this.yearCache.get(yearCacheKey);
    if (cachedYear) {
      return cachedYear;
    }

    const yearPromise = (async () => {
      const core = await this.getYearCore(
        location,
        starYear,
        newMoons,
        newMoonDiagnostics,
      );
      const timelineStartDate = this.formatIsoDateForLocation(
        core.startsAt,
        location,
      );
      const timelineEndDate = this.formatIsoDateForLocation(
        core.endsAt,
        location,
      );
      const includeAnnualTimelineLayers =
        includeTimelineEvents && core.months.length > 0;
      const timelineStarFirstAppearancesPromise = includeAnnualTimelineLayers
        ? this.getTimelineStarFirstAppearances(
            location,
            timelineStartDate,
            timelineEndDate,
            core.months,
          )
        : Promise.resolve<TimelineStarMarker[]>([]);
      const matarikiCalibrationMarkerAppearanceEventsPromise =
        includeAnnualTimelineLayers
          ? this.createMatarikiCalibrationMarkerAppearanceEvents(
              location,
              timelineStartDate,
              timelineEndDate,
            )
          : Promise.resolve<MaramatakaYearEvent[]>([]);
      const starInvisibilityEventsPromise = includeAnnualTimelineLayers
        ? this.createStarInvisibilityEvents(
            location,
            timelineStartDate,
            timelineEndDate,
          )
        : Promise.resolve<MaramatakaYearEvent[]>([]);
      const sunriseExtremeEventsPromise = includeTimelineEvents
        ? this.createSunriseExtremeEvents(location, core.startsAt, core.endsAt)
        : Promise.resolve<MaramatakaYearEvent[]>([]);
      const [
        timelineStarFirstAppearances,
        matarikiCalibrationMarkerAppearanceEvents,
        starInvisibilityEvents,
        sunriseExtremeEvents,
      ] = await Promise.all([
        timelineStarFirstAppearancesPromise,
        matarikiCalibrationMarkerAppearanceEventsPromise,
        starInvisibilityEventsPromise,
        sunriseExtremeEventsPromise,
      ]);

      return {
        version: this.version,
        ruleSet: summarizeRuleSet(this.ruleSet),
        year: core.year,
        timezone: location.timezone,
        startsAt: core.startsAt,
        endsAt: core.endsAt,
        months: core.months,
        events: this.createYearEvents(
          core.months,
          core.yearStartsAt,
          core.yearEndsAt,
          timelineStarFirstAppearances,
          [
            ...core.yearSpecificEvents,
            ...matarikiCalibrationMarkerAppearanceEvents,
            ...starInvisibilityEvents,
            ...sunriseExtremeEvents,
          ],
        ),
        diagnostics: core.diagnostics,
      };
    })();

    this.yearCache.set(yearCacheKey, yearPromise);

    try {
      return await yearPromise;
    } catch (error) {
      this.yearCache.delete(yearCacheKey);
      throw error;
    }
  }

  private async getYearCore(
    location: Location,
    starYear: number,
    newMoons: NewMoon[],
    newMoonDiagnostics: MaramatakaYearDiagnostic[],
  ): Promise<MaramatakaYearCore> {
    const yearCoreCacheKey = this.yearCoreCacheKey(location, starYear);
    const cachedYearCore = this.yearCoreCache.get(yearCoreCacheKey);
    if (cachedYearCore) {
      return cachedYearCore;
    }

    const yearCorePromise = this.createYearCore(
      location,
      starYear,
      newMoons,
      newMoonDiagnostics,
    );
    this.yearCoreCache.set(yearCoreCacheKey, yearCorePromise);

    try {
      return await yearCorePromise;
    } catch (error) {
      this.yearCoreCache.delete(yearCoreCacheKey);
      throw error;
    }
  }

  private async createYearCore(
    location: Location,
    starYear: number,
    newMoons: NewMoon[],
    newMoonDiagnostics: MaramatakaYearDiagnostic[],
  ): Promise<MaramatakaYearCore> {
    const diagnostics: MaramatakaYearDiagnostic[] = [...newMoonDiagnostics];
    const fullMoonResults = await Promise.all(
      starYearAnchorYears(starYear).map((year) =>
        this.getOptionalFullMoons(year),
      ),
    );
    diagnostics.push(
      ...this.createPhaseProviderDiagnostics(
        fullMoonResults,
        'Full Moon anchors',
      ),
    );
    const fullMoons = fullMoonResults
      .flatMap((result) => result.values)
      .sort((a, b) => a.occursAt.getTime() - b.occursAt.getTime());
    const yearPlan = await this.createStarYearPlan(
      starYear,
      newMoons,
      location,
    );
    const yearMoonRises = await this.fetchMoonRisesForYearPlan(
      yearPlan,
      location,
    );
    const months: MaramatakaYearMonth[] = [];
    const yearSpecificEvents: MaramatakaYearEvent[] = [];
    for (const maramaPlan of yearPlan.maramaPlans) {
      const monthResult = await this.createYearMonthSafe({
        maramaPlan,
        fullMoons,
        location,
        allNewMoons: newMoons,
        yearMoonRises,
      });

      if (monthResult) {
        const { month } = monthResult;
        months.push(month);
        yearSpecificEvents.push(...monthResult.events);
        if (month.isEstimated && month.unavailableReason) {
          diagnostics.push({
            type: 'estimated-month',
            sequence: month.sequence,
            name: month.name,
            anchorDate:
              month.anchors.whiro.astronomicalOccursAt ??
              month.anchors.whiro.occursAt,
            reason: month.unavailableReason,
          });
        }
      } else {
        diagnostics.push({
          type: 'skipped-month',
          sequence: maramaPlan.sequence,
          name: `Marama ${maramaPlan.sequence}`,
          anchorDate: maramaPlan.newMoon.occursAt,
          reason:
            'No following New Moon anchor was available to close this marama.',
        });
      }
    }
    const timelineStartsAt =
      months[0]?.startsAt ??
      yearPlan.yearStartsAt?.occursAt ??
      this.localYearBoundary(starYear, location, 5);
    const timelineEndsAt =
      yearPlan.yearEndsAt?.occursAt ??
      months[months.length - 1]?.anchors.nextWhiro.occursAt ??
      this.localYearBoundary(starYear + 1, location, 5);

    return {
      year: yearPlan.year,
      startsAt: timelineStartsAt,
      endsAt: timelineEndsAt,
      months,
      diagnostics,
      yearStartsAt: yearPlan.yearStartsAt,
      yearEndsAt: yearPlan.yearEndsAt,
      yearSpecificEvents,
    };
  }

  private async createStarYearPlan(
    starYear: number,
    newMoons: NewMoon[],
    location: Location,
  ): Promise<StarYearPlan> {
    const yearStartsAt =
      (await this.findStarYearStartNewMoon(newMoons, starYear, location)) ??
      newMoons.find(
        (newMoon) =>
          this.formatIsoDateForLocation(newMoon.occursAt, location) >=
          `${starYear}-06-01`,
      );
    const yearEndsAt = yearStartsAt
      ? await this.findStarYearEndNewMoon(
          newMoons,
          starYear,
          yearStartsAt,
          location,
        )
      : undefined;
    const yearNewMoonAnchors =
      yearStartsAt && yearEndsAt
        ? newMoons.filter(
            (newMoon) =>
              newMoon.occursAt.getTime() >= yearStartsAt.occursAt.getTime() &&
              newMoon.occursAt.getTime() < yearEndsAt.occursAt.getTime(),
          )
        : [];
    const ruhanuiStart = yearStartsAt
      ? await this.findRuhanuiStartNewMoon(
          newMoons,
          starYear,
          yearStartsAt,
          location,
        )
      : undefined;
    const ruhanuiTime = ruhanuiStart?.occursAt.getTime();
    const regularMonthCount = this.regularStarMonthCount();

    return {
      year: starYear,
      yearStartsAt,
      yearEndsAt,
      maramaPlans: yearNewMoonAnchors.map((newMoon, index) => ({
        sequence: index + 1,
        newMoon,
        nextNewMoon: this.findNextNewMoon(newMoons, newMoon.occursAt.getTime()),
        starMonthSequence: this.starMonthSequenceForYearPlan({
          rawSequence: index + 1,
          newMoon,
          ruhanuiTime,
          regularMonthCount,
        }),
      })),
    };
  }

  private starMonthSequenceForYearPlan(input: {
    rawSequence: number;
    newMoon: NewMoon;
    ruhanuiTime?: number;
    regularMonthCount: number;
  }): number {
    const { rawSequence, newMoon, ruhanuiTime, regularMonthCount } = input;

    if (ruhanuiTime !== undefined) {
      if (newMoon.occursAt.getTime() === ruhanuiTime) {
        return 0;
      }

      if (newMoon.occursAt.getTime() > ruhanuiTime) {
        const shiftedSequence = rawSequence - 1;

        return ((shiftedSequence - 1) % regularMonthCount) + 1;
      }
    }

    if (rawSequence > regularMonthCount) {
      return ((rawSequence - 1) % regularMonthCount) + 1;
    }

    return rawSequence;
  }

  private createPhaseProviderDiagnostics<T>(
    results: PhaseFetchResult<T>[],
    label: string,
  ): MaramatakaYearDiagnostic[] {
    return results.flatMap((result) =>
      result.error
        ? [
            {
              type: 'phase-provider' as const,
              name: `${result.year} ${label}`,
              reason: result.error,
            },
          ]
        : [],
    );
  }

  private yearCoreCacheKey(location: Location, starYear: number): string {
    return [
      this.ruleSetFingerprint,
      location.latitude,
      location.longitude,
      location.timezone,
      starYear,
      'core',
    ].join(':');
  }

  private yearCacheKey(
    location: Location,
    starYear: number,
    includeTimelineEvents: boolean,
  ): string {
    return [
      this.ruleSetFingerprint,
      location.latitude,
      location.longitude,
      location.timezone,
      starYear,
      includeTimelineEvents ? 'full' : 'light',
    ].join(':');
  }

  async getStarMarkers(location: Location, date: Date): Promise<StarMarker[]> {
    const dawnSky = await this.getDawnSky(location, date);

    return dawnSky.starMarkers;
  }

  async getDawnSky(location: Location, date: Date): Promise<DawnSky> {
    const localDate = this.formatIsoDateForLocation(date, location);

    if (this.astronomyProvider.getDawnSky) {
      return this.astronomyProvider.getDawnSky(
        localDate,
        location,
        this.ruleSetMarkerDefinitions,
      );
    }

    const starMarkers =
      (await this.astronomyProvider.getStarMarkers?.(
        localDate,
        location,
        this.ruleSetMarkerDefinitions,
      )) ?? [];

    return {
      starMarkers,
      sunPath: {
        startsAt: new Date(0),
        sunriseAt: new Date(0),
        points: [],
        calculation: 'Dawn sun path unavailable from astronomy provider.',
      },
    };
  }

  async getCurrentNight(
    location: Location,
    date: Date,
  ): Promise<CurrentMaramatakaNight | undefined> {
    const context = await this.getCurrentNightContext(location, date);

    return context
      ? {
          version: context.version,
          ruleSet: context.ruleSet,
          night: context.night,
        }
      : undefined;
  }

  async getBirthday(
    location: Location,
    date: Date,
    timeKnown: boolean,
    now = new Date(),
  ) {
    const context = await this.getCurrentNightContext(location, date);
    if (!context) return undefined;
    const { month, night } = context;
    if (month.starMonthSequence === undefined) return undefined;
    const note = this.findStarMonthNote(month.starMonthSequence);
    if (!note) return undefined;
    const birthday = await this.nextBirthday(
      location,
      date > now ? date : now,
      month.starMonthSequence,
      night,
    );
    const marker = this.ruleSetMarkerDefinitions.find((item) =>
      note.markerIds.includes(item.id),
    );
    const skyFor = async (
      interval: Pick<MaramatakaNight, 'startsAt' | 'endsAt'> | null,
    ) => {
      if (!marker || !interval) return null;
      try {
        return (
          (await this.astronomyProvider.getBirthdaySky?.(
            location,
            marker,
            interval.startsAt,
            interval.endsAt,
          )) ?? null
        );
      } catch (error) {
        if (!findAstronomyProviderError(error)) throw error;
        return null;
      }
    };
    const [selectedSky, birthdaySky] = await Promise.all([
      skyFor(night),
      skyFor(birthday.nextBirthday),
    ]);
    return {
      ruleSet: summarizeRuleSet(this.ruleSet),
      timezone: location.timezone,
      timeBasis: timeKnown ? 'birth-time' : 'local-midnight',
      mata: night.mata.name,
      marama: note.name,
      birthMarker: marker
        ? {
            name: marker.name,
            englishName: marker.englishName,
            type: marker.type,
          }
        : null,
      selectedAt: date,
      selectedSky,
      birthdaySky,
      startsAt: night.startsAt,
      endsAt: night.endsAt,
      moon: timeKnown
        ? await this.birthMoonPosition(location, night.startsAt, date)
        : null,
      ...birthday,
    };
  }

  private async nextBirthday(
    location: Location,
    now: Date,
    sequence: number,
    birth: MaramatakaNight,
  ) {
    const year = Number(
      this.formatIsoDateForLocation(now, location).slice(0, 4),
    );
    // Ruhanui follows Pipiri, so it cannot carry over from December.
    const isRuhanui = sequence === 0;
    let ruhanuiAbsentThisYear = false;
    const firstYear = isRuhanui ? year : year - 1;
    // Short marama can omit the selected mata in multiple successive cycles.
    const lastYear = year + 19;
    let nextRuhanuiStartsAt: Date | null = null;
    let skippedShortMarama = false;
    for (let y = firstYear; y <= lastYear; y++) {
      const anchors = await Promise.all(
        starYearAnchorYears(y).map((value) =>
          this.astronomyProvider.getNewMoons(value),
        ),
      );
      const moons = anchors.flat();
      moons.sort((a, b) => a.occursAt.getTime() - b.occursAt.getTime());
      const plan = await this.createStarYearPlan(y, moons, location);
      if (!plan.maramaPlans.length) {
        throw new AstronomyProviderError(
          'calendar',
          'data-unavailable',
          'Missing year plan',
        );
      }
      const candidates = plan.maramaPlans.filter(
        (candidate) => candidate.starMonthSequence === sequence,
      );
      if (isRuhanui && y === year) ruhanuiAbsentThisYear = !candidates.length;
      for (const candidate of candidates) {
        const month = await this.getMonth(location, candidate.newMoon.occursAt);
        if (month.starMonthSequence !== sequence) continue;
        if (ruhanuiAbsentThisYear) nextRuhanuiStartsAt ??= month.whiroStartsAt;
        const match = month.nights.find(
          (night) => night.mata.name === birth.mata.name,
        );
        if (!match) {
          if (
            month.whiroStartsAt > birth.startsAt &&
            (month.nights.at(-1)?.endsAt.getTime() ?? 0) >= now.getTime()
          ) {
            skippedShortMarama = true;
          }
          continue;
        }
        if (match.startsAt <= birth.startsAt || match.endsAt <= now) continue;
        return {
          ruhanuiAbsentThisYear,
          nextRuhanuiStartsAt,
          skippedShortMarama,
          nextBirthday: {
            startsAt: match.startsAt,
            endsAt: match.endsAt,
            isCurrent: match.startsAt <= now,
            observedOnWhiro: false,
          },
        };
      }
    }
    return {
      ruhanuiAbsentThisYear,
      nextRuhanuiStartsAt,
      skippedShortMarama,
      nextBirthday: null,
    };
  }

  private async birthMoonPosition(location: Location, start: Date, date: Date) {
    // A birth before today's moonrise belongs to an earlier rise/set pair.
    const riseDate = this.formatIsoDateForLocation(start, location);
    try {
      const { risesAt, setsAt } = await this.astronomyProvider.getMoonRiseSet(
        riseDate,
        location,
      );
      const elapsed = date.getTime() - risesAt.getTime();
      const duration = setsAt.getTime() - risesAt.getTime();
      if (elapsed < 0 || duration <= 0) return null;
      return {
        risesAt,
        setsAt,
        elapsedSeconds: Math.floor(elapsed / 1000),
        aboveHorizon: date < setsAt,
        progressPercent: date < setsAt ? (elapsed / duration) * 100 : null,
      };
    } catch (error) {
      if (findAstronomyProviderError(error)?.code === 'data-unavailable') {
        return null;
      }
      throw error;
    }
  }

  async getCycleDetails(
    location: Location,
    date: Date,
  ): Promise<MaramatakaCycleDetails | undefined> {
    const currentNight = await this.getCurrentNightContext(location, date);
    if (!currentNight) {
      return undefined;
    }

    const { month } = currentNight;
    const currentMataIndex =
      month.nights.findIndex(
        (night) =>
          night.startsAt.getTime() === currentNight.night.startsAt.getTime() &&
          night.endsAt.getTime() === currentNight.night.endsAt.getTime(),
      ) + 1;
    if (currentMataIndex === 0) {
      return undefined;
    }

    const [fullMoon, starMarkers] = await Promise.all([
      this.findFullMoonForCycle(month, date),
      this.getOptionalStarMarkers(location, month.whiroStartsAt),
    ]);
    const fullMoonNight = fullMoon
      ? this.findPhaseNight(month.nights, fullMoon.occursAt)
      : undefined;
    const fullMoonAnchorAt = fullMoonNight?.startsAt ?? fullMoon?.occursAt;
    const nextWhiroStartsAt = month.nights[month.nights.length - 1]?.endsAt;
    if (!nextWhiroStartsAt) {
      return undefined;
    }
    const starMonth = this.selectStarMonth(
      starMarkers,
      month.starMonthSequence,
    );

    return {
      version: month.version,
      ruleSet: month.ruleSet,
      timezone: location.timezone,
      currentMataIndex,
      currentNight: currentNight.night,
      anchors: {
        whiro: this.createCycleAnchor({
          type: 'whiro',
          label: 'Whiro / Kohititanga',
          occursAt: month.whiroStartsAt,
          location,
          source: 'astronomy-engine moonrise',
          mata: month.nights[0]?.mata,
        }),
        ...(fullMoon && fullMoonAnchorAt
          ? {
              fullMoon: this.createCycleAnchor({
                type: 'full-moon',
                label: 'Rākaunui / Full Moon',
                occursAt: fullMoonAnchorAt,
                location,
                source: `${fullMoon.source} observation moonrise`,
                mata: fullMoonNight?.mata,
                astronomicalOccursAt: fullMoon.occursAt,
              }),
            }
          : {}),
        nextWhiro: this.createCycleAnchor({
          type: 'next-whiro',
          label: 'Next Whiro / Kohititanga',
          occursAt: nextWhiroStartsAt,
          location,
          source: 'astronomy-engine moonrise',
          mata: this.ruleSet.mata[0],
        }),
      },
      nights: month.nights,
      starMonth,
      starMarkers: this.selectRelevantStarMarkers(starMarkers, starMonth),
    };
  }

  private selectRelevantStarMarkers(
    starMarkers: StarMarker[],
    starMonth: MaramatakaStarMonth | undefined,
  ): StarMarker[] {
    const markerIds = starMonth?.note?.markerIds;
    if (markerIds) {
      // Once a named marama is selected, show the current details for its
      // mentioned markers. Do not hide them merely because they are below the
      // horizon or away from the configured dawn sky band at the sample time.
      return starMarkers.filter((marker) => markerIds.includes(marker.id));
    }

    if (starMonth?.marker) {
      return [starMonth.marker];
    }

    return starMarkers.filter(
      (marker) => marker.visibility !== 'below-horizon',
    );
  }

  private selectStarMonth(
    starMarkers: StarMarker[],
    starMonthSequence: number | undefined,
  ): MaramatakaStarMonth | undefined {
    const starMonthNaming = this.ruleSet.starMonthNaming;
    if (!starMonthNaming) {
      return undefined;
    }

    const visibleEasternMarkers = starMarkers.filter(
      (candidate) =>
        candidate.visibility !== 'below-horizon' &&
        ['NE', 'E', 'SE'].includes(candidate.direction),
    );
    const note = this.findStarMonthNote(starMonthSequence);
    // Month naming follows the rule-set sequence from the star-year start.
    // Visible configured-band markers are only a fallback when there is no sequence
    // note, not the primary naming rule.
    const marker = note
      ? starMarkers.find((candidate) => note.markerIds.includes(candidate.id))
      : visibleEasternMarkers[0];
    const name = note?.name ?? marker?.name;
    if (!name) {
      return undefined;
    }

    return {
      name,
      marker,
      rule: starMonthNaming.strategy,
      source: starMonthNaming.source,
      sourceUrl: starMonthNaming.sourceUrl,
      note,
    };
  }

  private findStarMonthNote(starMonthSequence: number | undefined) {
    const starMonthNaming = this.ruleSet.starMonthNaming;
    if (
      !starMonthNaming ||
      !starMonthNaming.months.length ||
      starMonthSequence === undefined
    ) {
      return undefined;
    }

    if (starMonthSequence <= 0) {
      return starMonthNaming.months.find(
        (month) => month.sequence === starMonthSequence,
      );
    }

    const positiveMonths = starMonthNaming.months.filter(
      (month) => month.sequence > 0,
    );
    if (starMonthSequence > positiveMonths.length) {
      return starMonthNaming.months.find((month) => month.sequence === 0);
    }

    const wrappedSequence =
      ((starMonthSequence - 1) % positiveMonths.length) + 1;

    return starMonthNaming.months.find(
      (month) => month.sequence === wrappedSequence,
    );
  }

  private async getCurrentNightContext(
    location: Location,
    date: Date,
  ): Promise<CurrentMaramatakaNightContext | undefined> {
    const month = await this.getMonth(location, date);
    const night = this.findNightForDate(month.nights, date);

    if (night) {
      return {
        version: month.version,
        ruleSet: month.ruleSet,
        month,
        night,
      };
    }

    const firstNight = month.nights[0];
    const lastNight = month.nights[month.nights.length - 1];
    if (!firstNight || !lastNight) {
      return undefined;
    }

    const requestedTime = date.getTime();
    const adjacentDate =
      requestedTime < firstNight.startsAt.getTime()
        ? this.addMilliseconds(date, -24 * 60 * 60 * 1000)
        : requestedTime >= lastNight.endsAt.getTime()
          ? this.addMilliseconds(date, 24 * 60 * 60 * 1000)
          : undefined;

    if (!adjacentDate) {
      return undefined;
    }

    const adjacentMonth = await this.getMonth(location, adjacentDate);
    const adjacentNight = this.findNightForDate(adjacentMonth.nights, date);

    return adjacentNight
      ? {
          version: adjacentMonth.version,
          ruleSet: adjacentMonth.ruleSet,
          month: adjacentMonth,
          night: adjacentNight,
        }
      : undefined;
  }

  private async createYearMonth(input: {
    maramaPlan: MaramaPlan;
    fullMoons: FullMoon[];
    location: Location;
    allNewMoons: NewMoon[];
    yearMoonRises?: MoonRise[];
  }): Promise<YearMonthResult | undefined> {
    const { maramaPlan, fullMoons, location, allNewMoons, yearMoonRises } =
      input;
    const { newMoon, nextNewMoon, sequence, starMonthSequence } = maramaPlan;
    let month: MaramatakaMonth;
    try {
      month = yearMoonRises?.length
        ? this.createDetailedMonthFromMoonRises({
            relevantNewMoon: newMoon,
            newMoons: allNewMoons,
            location,
            moonRises: yearMoonRises,
          })
        : await this.getMonth(location, newMoon.occursAt);
    } catch (error) {
      // The year view is an annual rhythm map, not the source of truth for the
      // current mata. If a detailed moonrise-to-moonrise marama cannot be
      // resolved, keep the New Moon / Full Moon / next New Moon anchors visible.
      return this.createEstimatedYearMonth({
        newMoon,
        nextNewMoon,
        starMonthSequence,
        fullMoons,
        location,
        sequence,
        unavailableReason: this.getErrorMessage(error),
      });
    }

    const nextWhiroStartsAt = month.nights[month.nights.length - 1]?.endsAt;
    if (!nextWhiroStartsAt) {
      return undefined;
    }

    const fullMoon = nextNewMoon
      ? this.findRelevantFullMoon(fullMoons, newMoon, nextNewMoon)
      : undefined;
    const fullMoonNight = fullMoon
      ? this.findPhaseNight(month.nights, fullMoon.occursAt)
      : undefined;
    const fullMoonAnchorAt = fullMoonNight?.startsAt ?? fullMoon?.occursAt;

    const starMarkers = await this.getOptionalStarMarkers(
      location,
      month.whiroStartsAt,
    );
    const starMonth = this.selectStarMonth(starMarkers, starMonthSequence);
    const isMatarikiHolidayMonth = await this.isMatarikiPublicHolidayStarMonth(
      allNewMoons,
      newMoon,
      starMonthSequence,
      location,
      month,
    );

    const yearMonth: MaramatakaYearMonth = {
      sequence,
      name: starMonth?.name ?? `Marama ${sequence}`,
      starMonth,
      starMarkers: this.selectRelevantStarMarkers(starMarkers, starMonth),
      startsAt: month.whiroStartsAt,
      endsAt: nextWhiroStartsAt,
      durationDays: this.roundTo(
        (nextWhiroStartsAt.getTime() - month.whiroStartsAt.getTime()) /
          (24 * 60 * 60 * 1000),
        2,
      ),
      nightsCount: month.nights.length,
      repeatedMata: this.repeatedMataNames(month),
      anchors: {
        whiro: this.createCycleAnchor({
          type: 'whiro',
          label: 'Whiro / Kohititanga',
          occursAt: month.whiroStartsAt,
          location,
          source: 'astronomy-engine moonrise',
          mata: month.nights[0]?.mata,
          astronomicalOccursAt: newMoon.occursAt,
        }),
        ...(fullMoon && fullMoonAnchorAt
          ? {
              fullMoon: this.createCycleAnchor({
                type: 'full-moon',
                label: 'Rākaunui / Full Moon',
                occursAt: fullMoonAnchorAt,
                location,
                source: `${fullMoon.source} observation moonrise`,
                mata: fullMoonNight?.mata,
                astronomicalOccursAt: fullMoon.occursAt,
              }),
            }
          : {}),
        nextWhiro: this.createCycleAnchor({
          type: 'next-whiro',
          label: 'Next Whiro / Kohititanga',
          occursAt: nextWhiroStartsAt,
          location,
          source: 'astronomy-engine moonrise',
          mata: this.ruleSet.mata[0],
          astronomicalOccursAt: nextNewMoon?.occursAt,
        }),
      },
    };

    return {
      month: yearMonth,
      events: this.createMatarikiPublicHolidayEvents(
        month,
        yearMonth,
        isMatarikiHolidayMonth,
        location,
      ),
    };
  }

  private createMatarikiPublicHolidayEvents(
    month: MaramatakaMonth,
    yearMonth: MaramatakaYearMonth,
    isMatarikiHolidayMonth: boolean,
    location: Location,
  ): MaramatakaYearEvent[] {
    if (!isMatarikiHolidayMonth) {
      return [];
    }

    const targetNights = month.nights
      .filter((night) => this.isMatarikiPublicHolidayTargetNight(night))
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    const firstTargetNight = targetNights[0];
    const lastTargetNight = targetNights[targetNights.length - 1];
    if (!firstTargetNight || !lastTargetNight) {
      return [];
    }

    const holidayDate = this.closestFridayInDateRangeToInterval(
      this.formatIsoDateForLocation(yearMonth.startsAt, location),
      this.formatIsoDateForLocation(yearMonth.endsAt, location),
      firstTargetNight.startsAt,
      lastTargetNight.endsAt,
      location,
    );

    return [
      {
        type: 'public-holiday',
        name: 'Matariki public holiday',
        occursAt: this.localDateStart(holidayDate, location),
        monthSequence: yearMonth.sequence,
        monthName: yearMonth.name,
        description: `Estimated as the Friday within the selected holiday marama closest to the configured Tangaroa period: ${this.matarikiPublicHolidayTargetMataNames().join(', ')}.`,
        source: 'Matariki public holiday maramataka rule',
      },
    ];
  }

  private isMatarikiPublicHolidayTargetNight(night: MaramatakaNight): boolean {
    return this.matarikiPublicHolidayTargetMataNames().includes(
      night.mata.name,
    );
  }

  private async createStarInvisibilityEvents(
    location: Location,
    startDate: string,
    endDate: string,
  ): Promise<MaramatakaYearEvent[]> {
    const calibrationMarker = this.getMatarikiCalibrationMarkerDefinition();
    if (!calibrationMarker) {
      return [];
    }

    const periods = await this.getOptionalStarNightInvisibilityPeriods(
      location,
      startDate,
      endDate,
      [calibrationMarker],
    );
    const longestPeriod = periods
      .filter((period) => period.markerId === calibrationMarker.id)
      .sort((a, b) => b.days - a.days)[0];
    if (!longestPeriod) {
      return [];
    }

    return [
      {
        type: 'star-invisibility',
        name: `${calibrationMarker.name} disappears`,
        occursAt: this.localDateStart(longestPeriod.startsOn, location),
        description: `${calibrationMarker.name} is not visible during astronomical night until ${longestPeriod.endsOn} (${longestPeriod.days} days).`,
        source: longestPeriod.calculation,
      },
    ];
  }

  private async createMatarikiCalibrationMarkerAppearanceEvents(
    location: Location,
    startDate: string,
    endDate: string,
  ): Promise<MaramatakaYearEvent[]> {
    const calibrationMarker = this.getMatarikiCalibrationMarkerDefinition();
    if (!calibrationMarker) {
      return [];
    }

    const [appearance] = await this.getOptionalStarFirstAppearances(
      location,
      startDate,
      endDate,
      [calibrationMarker],
    );
    if (!appearance) {
      return [];
    }

    return [
      {
        type: 'star-appearance',
        name: `${calibrationMarker.name} appears`,
        occursAt: appearance.observedAt,
        description: `${calibrationMarker.name} first appears in the sampled dawn sky for this maramataka year.`,
        source: appearance.calculation ?? appearance.source,
      },
    ];
  }

  private async createSunriseExtremeEvents(
    location: Location,
    timelineStartsAt: Date,
    timelineEndsAt: Date,
  ): Promise<MaramatakaYearEvent[]> {
    const startYear = Number.parseInt(
      this.formatIsoDateForLocation(timelineStartsAt, location).slice(0, 4),
      10,
    );
    const endYear = Number.parseInt(
      this.formatIsoDateForLocation(timelineEndsAt, location).slice(0, 4),
      10,
    );
    const years = Array.from(
      { length: endYear - startYear + 1 },
      (_, index) => startYear + index,
    );
    const extremes = (
      await Promise.all(
        years.map((year) => this.getOptionalSunriseExtremes(year, location)),
      )
    ).filter((result): result is NonNullable<DawnSky['sunriseExtremes']> =>
      Boolean(result),
    );

    return extremes
      .flatMap((extreme) => [
        {
          type: 'sunrise-extreme' as const,
          name: 'Northernmost sunrise',
          occursAt: extreme.northernmost.observedAt,
          description: `Sunrise reaches its northernmost horizon point for ${extreme.year}.`,
          source: extreme.calculation,
        },
        {
          type: 'sunrise-extreme' as const,
          name: 'Southernmost sunrise',
          occursAt: extreme.southernmost.observedAt,
          description: `Sunrise reaches its southernmost horizon point for ${extreme.year}.`,
          source: extreme.calculation,
        },
      ])
      .filter(
        (event) =>
          event.occursAt.getTime() >= timelineStartsAt.getTime() &&
          event.occursAt.getTime() < timelineEndsAt.getTime(),
      )
      .sort((a, b) => a.occursAt.getTime() - b.occursAt.getTime());
  }

  private createYearEvents(
    months: MaramatakaYearMonth[],
    yearStartsAt?: NewMoon,
    yearEndsAt?: NewMoon,
    starFirstAppearances: (MonthScopedStarMarker | SeasonalStarMarker)[] = [],
    yearSpecificEvents: MaramatakaYearEvent[] = [],
  ): MaramatakaYearEvent[] {
    const events = months.flatMap((month) => {
      const monthEvents: MaramatakaYearEvent[] = [
        {
          type: 'month-start',
          name: month.name,
          occursAt: month.startsAt,
          monthSequence: month.sequence,
          monthName: month.name,
          description: 'Maramataka month begins at Whiro.',
          source: month.anchors.whiro.source,
        },
      ];

      const newMoonAt =
        month.anchors.whiro.astronomicalOccursAt ??
        month.anchors.whiro.occursAt;
      monthEvents.push({
        type: 'new-moon',
        name: 'New Moon',
        occursAt: newMoonAt,
        monthSequence: month.sequence,
        monthName: month.name,
        description: 'Astronomical New Moon anchor for Whiro.',
        source: month.anchors.whiro.source,
      });

      if (month.anchors.fullMoon) {
        monthEvents.push({
          type: 'full-moon',
          name: 'Full Moon',
          occursAt:
            month.anchors.fullMoon.astronomicalOccursAt ??
            month.anchors.fullMoon.occursAt,
          monthSequence: month.sequence,
          monthName: month.name,
          description: 'Astronomical Full Moon anchor for Rākaunui.',
          source: month.anchors.fullMoon.source,
        });
      }

      return monthEvents;
    });

    for (const marker of starFirstAppearances) {
      events.push({
        type: 'star-marker',
        name: marker.name,
        occursAt: marker.observedAt,
        monthSequence: marker.monthSequence,
        monthName: marker.monthName,
        starMarkerScope: marker.scope,
        description: marker.seasonalAssociation,
        source: marker.source,
      });
    }

    events.push(...yearSpecificEvents);

    const yearStartBoundary = months[0]
      ? {
          occursAt: months[0].startsAt,
          source: months[0].anchors.whiro.source,
        }
      : yearStartsAt;

    if (
      yearStartBoundary &&
      !events.some(
        (event) =>
          event.type === 'month-start' &&
          event.occursAt.getTime() === yearStartBoundary.occursAt.getTime(),
      )
    ) {
      events.push({
        type: 'month-start',
        name: 'Te Tahi o Pipiri',
        occursAt: yearStartBoundary.occursAt,
        monthSequence: 1,
        monthName: 'Te Tahi o Pipiri',
        description: 'The maramataka year begins.',
        source: yearStartBoundary.source,
      });
    }

    if (yearEndsAt) {
      events.push({
        type: 'month-start',
        name: 'Next Te Tahi o Pipiri',
        occursAt: yearEndsAt.occursAt,
        description: 'The next maramataka year begins.',
        source: yearEndsAt.source,
      });
    }

    return events.sort((a, b) => a.occursAt.getTime() - b.occursAt.getTime());
  }

  private async createYearMonthSafe(input: {
    maramaPlan: MaramaPlan;
    fullMoons: FullMoon[];
    location: Location;
    allNewMoons: NewMoon[];
    yearMoonRises?: MoonRise[];
  }): Promise<YearMonthResult | undefined> {
    try {
      return await this.createYearMonth(input);
    } catch (error) {
      const { newMoon, nextNewMoon, sequence, starMonthSequence } =
        input.maramaPlan;
      return this.createEstimatedYearMonth({
        newMoon,
        nextNewMoon,
        starMonthSequence,
        sequence,
        fullMoons: input.fullMoons,
        location: input.location,
        unavailableReason: this.getErrorMessage(error),
      });
    }
  }

  private async createEstimatedYearMonth(input: {
    newMoon: NewMoon;
    nextNewMoon: NewMoon | undefined;
    starMonthSequence?: number;
    fullMoons: FullMoon[];
    location: Location;
    sequence: number;
    unavailableReason: string;
  }): Promise<YearMonthResult | undefined> {
    const {
      newMoon,
      nextNewMoon,
      starMonthSequence,
      fullMoons,
      location,
      sequence,
      unavailableReason,
    } = input;
    if (!nextNewMoon) {
      return undefined;
    }

    const starMarkers = await this.getOptionalStarMarkers(
      location,
      newMoon.occursAt,
    );
    const starMonth = this.selectStarMonth(starMarkers, starMonthSequence);
    const fullMoon = this.findRelevantFullMoon(fullMoons, newMoon, nextNewMoon);

    return {
      month: {
        sequence,
        name: starMonth?.name ?? `Marama ${sequence}`,
        starMonth,
        starMarkers: this.selectRelevantStarMarkers(starMarkers, starMonth),
        isEstimated: true,
        unavailableReason,
        startsAt: newMoon.occursAt,
        endsAt: nextNewMoon.occursAt,
        durationDays: this.roundTo(
          (nextNewMoon.occursAt.getTime() - newMoon.occursAt.getTime()) /
            (24 * 60 * 60 * 1000),
          2,
        ),
        nightsCount: 0,
        repeatedMata: [],
        anchors: {
          whiro: this.createCycleAnchor({
            type: 'whiro',
            label: 'Whiro / Kohititanga',
            occursAt: newMoon.occursAt,
            location,
            source: newMoon.source,
            mata: this.ruleSet.mata[0],
            astronomicalOccursAt: newMoon.occursAt,
          }),
          ...(fullMoon
            ? {
                fullMoon: this.createCycleAnchor({
                  type: 'full-moon',
                  label: 'Rākaunui / Full Moon',
                  occursAt: fullMoon.occursAt,
                  location,
                  source: fullMoon.source,
                  astronomicalOccursAt: fullMoon.occursAt,
                }),
              }
            : {}),
          nextWhiro: this.createCycleAnchor({
            type: 'next-whiro',
            label: 'Next Whiro / Kohititanga',
            occursAt: nextNewMoon.occursAt,
            location,
            source: nextNewMoon.source,
            mata: this.ruleSet.mata[0],
          }),
        },
      },
      events: [],
    };
  }

  private async getOptionalStarMarkers(
    location: Location,
    date: Date,
    markers?: StarMarkerDefinition[],
  ): Promise<StarMarker[]> {
    try {
      if (markers) {
        return (
          this.astronomyProvider.getStarMarkers?.(
            this.formatIsoDateForLocation(date, location),
            location,
            markers,
          ) ?? []
        );
      }

      return await this.getStarMarkers(location, date);
    } catch {
      return [];
    }
  }

  private async getOptionalSunriseExtremes(
    year: number,
    location: Location,
  ): Promise<DawnSky['sunriseExtremes'] | undefined> {
    try {
      return await this.astronomyProvider.getSunriseExtremes?.(year, location);
    } catch {
      return undefined;
    }
  }

  private async getTimelineStarFirstAppearances(
    location: Location,
    startDate: string,
    endDate: string,
    months: MaramatakaYearMonth[],
  ): Promise<TimelineStarMarker[]> {
    const windows = this.createTimelineStarMarkerWindows(
      location,
      startDate,
      endDate,
      months,
    );

    if (!windows.length) {
      return [];
    }

    const appearances = await this.getOptionalStarFirstAppearancesForWindows(
      location,
      windows,
    );
    const windowsById = new Map(windows.map((window) => [window.id, window]));

    const timelineMarkers: TimelineStarMarker[] = [];

    for (const appearance of appearances) {
      if (!appearance.marker) {
        continue;
      }

      const window = windowsById.get(appearance.id);
      if (!window) {
        continue;
      }

      if (window.scope === 'seasonal') {
        timelineMarkers.push({
          ...appearance.marker,
          scope: 'seasonal',
        });
        continue;
      }

      if (!window.monthSequence || !window.monthName) {
        continue;
      }

      timelineMarkers.push({
        ...appearance.marker,
        monthSequence: window.monthSequence,
        monthName: window.monthName,
        scope: 'month',
      });
    }

    return timelineMarkers;
  }

  private createTimelineStarMarkerWindows(
    location: Location,
    startDate: string,
    endDate: string,
    months: MaramatakaYearMonth[],
  ): TimelineStarMarkerWindow[] {
    const markerDefinitions = this.ruleSet.starMonthNaming?.markers ?? [];
    const monthMarkerIds = new Set(
      (this.ruleSet.starMonthNaming?.months ?? []).flatMap(
        (month) => month.markerIds,
      ),
    );
    const monthWindows = months.flatMap((month) => {
      const markerIds = month.starMonth?.note?.markerIds ?? [];
      const monthMarkers = markerDefinitions.filter((marker) =>
        markerIds.includes(marker.id),
      );

      return monthMarkers.map((marker) => ({
        id: `month:${month.sequence}:${marker.id}`,
        startDate: this.formatIsoDateForLocation(month.startsAt, location),
        endDate: this.formatIsoDateForLocation(month.endsAt, location),
        marker,
        monthSequence: month.sequence,
        monthName: month.name,
        scope: 'month' as const,
      }));
    });
    const seasonalWindows = markerDefinitions
      .filter((marker) => !monthMarkerIds.has(marker.id))
      .map((marker) => ({
        id: `seasonal:${marker.id}`,
        startDate,
        endDate,
        marker,
        scope: 'seasonal' as const,
      }));

    return [...monthWindows, ...seasonalWindows];
  }

  private async getOptionalStarFirstAppearances(
    location: Location,
    startDate: string,
    endDate: string,
    markers: StarMarkerDefinition[],
  ): Promise<StarMarker[]> {
    try {
      return await (this.astronomyProvider.getStarFirstAppearances?.(
        startDate,
        endDate,
        location,
        markers,
      ) ?? []);
    } catch {
      return [];
    }
  }

  private async getOptionalStarFirstAppearancesForWindows(
    location: Location,
    windows: TimelineStarMarkerWindow[],
  ): Promise<StarMarkerWindowAppearance[]> {
    try {
      if (this.astronomyProvider.getStarFirstAppearancesForWindows) {
        return await this.astronomyProvider.getStarFirstAppearancesForWindows(
          windows,
          location,
        );
      }

      return await Promise.all(
        windows.map(async (window) => {
          const [marker] = await this.getOptionalStarFirstAppearances(
            location,
            window.startDate,
            window.endDate,
            [window.marker],
          );

          return {
            id: window.id,
            marker,
          };
        }),
      );
    } catch {
      return [];
    }
  }

  private async getOptionalFullMoons(
    year: number,
  ): Promise<PhaseFetchResult<FullMoon>> {
    try {
      return {
        year,
        values: this.asArray(await this.astronomyProvider.getFullMoons(year)),
      };
    } catch (error) {
      return {
        year,
        values: [],
        error: this.getErrorMessage(error),
      };
    }
  }

  private async getOptionalNewMoons(
    year: number,
  ): Promise<PhaseFetchResult<NewMoon>> {
    try {
      return {
        year,
        values: this.asArray(await this.astronomyProvider.getNewMoons(year)),
      };
    } catch (error) {
      return {
        year,
        values: [],
        error: this.getErrorMessage(error),
      };
    }
  }

  private findRelevantNewMoon(
    newMoons: NewMoon[],
    requestedTime: number,
  ): NewMoon | undefined {
    return newMoons
      .filter((newMoon) => newMoon.occursAt.getTime() <= requestedTime)
      .sort((a, b) => b.occursAt.getTime() - a.occursAt.getTime())[0];
  }

  private findNextNewMoon(
    newMoons: NewMoon[],
    currentNewMoonTime: number,
  ): NewMoon | undefined {
    return newMoons
      .filter((newMoon) => newMoon.occursAt.getTime() > currentNewMoonTime)
      .sort((a, b) => a.occursAt.getTime() - b.occursAt.getTime())[0];
  }

  private async calculateStarMonthSequence(
    newMoons: NewMoon[],
    relevantNewMoon: NewMoon,
    location: Location,
  ): Promise<number | undefined> {
    const starMonthNaming = this.ruleSet.starMonthNaming;
    if (!starMonthNaming?.months.length) {
      return undefined;
    }

    const relevantLocalDate = this.formatIsoDateForLocation(
      relevantNewMoon.occursAt,
      location,
    );
    const relevantYear = Number(relevantLocalDate.slice(0, 4));
    const starYearBounds = await this.findStarYearBoundsForNewMoon(
      newMoons,
      relevantNewMoon,
      relevantYear,
      location,
    );
    const yearStart = starYearBounds?.start;
    if (!yearStart) {
      return undefined;
    }

    const rawSequence = newMoons.filter(
      (newMoon) =>
        newMoon.occursAt.getTime() >= yearStart.occursAt.getTime() &&
        newMoon.occursAt.getTime() <= relevantNewMoon.occursAt.getTime(),
    ).length;
    const regularMonthCount = this.regularStarMonthCount();
    const ruhanuiStart = await this.findRuhanuiStartNewMoon(
      newMoons,
      starYearBounds.year,
      yearStart,
      location,
    );
    const ruhanuiTime = ruhanuiStart?.occursAt.getTime();

    if (ruhanuiTime !== undefined) {
      if (relevantNewMoon.occursAt.getTime() === ruhanuiTime) {
        return 0;
      }

      if (relevantNewMoon.occursAt.getTime() > ruhanuiTime) {
        const shiftedSequence = rawSequence - 1;

        return ((shiftedSequence - 1) % regularMonthCount) + 1;
      }
    }

    if (rawSequence > regularMonthCount) {
      return ((rawSequence - 1) % regularMonthCount) + 1;
    }

    return rawSequence;
  }

  private async isMatarikiPublicHolidayStarMonth(
    newMoons: NewMoon[],
    relevantNewMoon: NewMoon,
    starMonthSequence: number | undefined,
    location: Location,
    currentMonth?: MaramatakaMonth,
  ): Promise<boolean> {
    if (starMonthSequence === undefined) {
      return false;
    }

    const holidayNewMoon = await this.findMatarikiPublicHolidayNewMoon(
      newMoons,
      relevantNewMoon,
      location,
      currentMonth,
    );

    return (
      holidayNewMoon?.occursAt.getTime() === relevantNewMoon.occursAt.getTime()
    );
  }

  private async findMatarikiPublicHolidayNewMoon(
    newMoons: NewMoon[],
    relevantNewMoon: NewMoon,
    location: Location,
    currentMonth?: MaramatakaMonth,
  ): Promise<NewMoon | undefined> {
    const relevantLocalDate = this.formatIsoDateForLocation(
      relevantNewMoon.occursAt,
      location,
    );
    const relevantYear = Number(relevantLocalDate.slice(0, 4));
    const starYearBounds = await this.findStarYearBoundsForNewMoon(
      newMoons,
      relevantNewMoon,
      relevantYear,
      location,
    );
    const yearStart = starYearBounds?.start;
    if (!yearStart) {
      return undefined;
    }
    const cacheKey = [
      this.ruleSetFingerprint,
      location.latitude,
      location.longitude,
      location.timezone,
      this.ruleSet.matarikiHoliday?.monthSelection ?? 'year-start-or-ruhanui',
      yearStart.occursAt.toISOString(),
    ].join(':');
    const cached = this.matarikiHolidayNewMoonCache.get(cacheKey);
    if (this.matarikiHolidayNewMoonCache.has(cacheKey)) {
      return cached;
    }

    let holidayNewMoon: NewMoon | undefined;

    if (
      this.ruleSet.matarikiHoliday?.monthSelection ===
      'after-te-tahi-tangaroa-use-next-marama'
    ) {
      const knownYearStartMonth =
        relevantNewMoon.occursAt.getTime() === yearStart.occursAt.getTime()
          ? currentMonth
          : undefined;
      holidayNewMoon = await this.findTangaroaCalibratedMatarikiHolidayNewMoon(
        newMoons,
        starYearBounds.year,
        yearStart,
        location,
        knownYearStartMonth,
      );
      this.matarikiHolidayNewMoonCache.set(cacheKey, holidayNewMoon);

      return holidayNewMoon;
    }

    holidayNewMoon = await this.findLegacyMatarikiHolidayNewMoon(
      newMoons,
      starYearBounds.year,
      yearStart,
      location,
    );
    this.matarikiHolidayNewMoonCache.set(cacheKey, holidayNewMoon);

    return holidayNewMoon;
  }

  private async findTangaroaCalibratedMatarikiHolidayNewMoon(
    newMoons: NewMoon[],
    year: number,
    yearStart: NewMoon,
    location: Location,
    currentMonth?: MaramatakaMonth,
  ): Promise<NewMoon | undefined> {
    const calibrationMarker =
      await this.getMatarikiCalibrationMarkerFirstAppearance(year, location);
    if (!calibrationMarker) {
      return yearStart;
    }

    const teTahiMonth =
      currentMonth ?? (await this.getMonthSafe(location, yearStart.occursAt));
    if (!teTahiMonth) {
      return this.findLegacyMatarikiHolidayNewMoon(
        newMoons,
        year,
        yearStart,
        location,
      );
    }

    const tangaroaNights = teTahiMonth.nights
      .filter((night) => this.isMatarikiPublicHolidayTargetNight(night))
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    const lastTangaroaNight = tangaroaNights[tangaroaNights.length - 1];
    if (!lastTangaroaNight) {
      return this.findLegacyMatarikiHolidayNewMoon(
        newMoons,
        year,
        yearStart,
        location,
      );
    }

    if (
      calibrationMarker.observedAt.getTime() <=
      lastTangaroaNight.endsAt.getTime()
    ) {
      return yearStart;
    }

    return this.findNextNewMoon(newMoons, yearStart.occursAt.getTime());
  }

  private async findLegacyMatarikiHolidayNewMoon(
    newMoons: NewMoon[],
    year: number,
    yearStart: NewMoon,
    location: Location,
  ): Promise<NewMoon | undefined> {
    return (
      (await this.findRuhanuiStartNewMoon(
        newMoons,
        year,
        yearStart,
        location,
      )) ?? yearStart
    );
  }

  private async getMonthSafe(
    location: Location,
    date: Date,
  ): Promise<MaramatakaMonth | undefined> {
    try {
      return await this.getMonth(location, date);
    } catch {
      return undefined;
    }
  }

  private matarikiPublicHolidayTargetMataNames(): string[] {
    return (
      this.ruleSet.matarikiHoliday?.targetMataNames ??
      DEFAULT_MATARIKI_PUBLIC_HOLIDAY_TARGET_MATA
    );
  }

  private async findStarYearBoundsForNewMoon(
    newMoons: NewMoon[],
    relevantNewMoon: NewMoon,
    relevantYear: number,
    location: Location,
  ): Promise<{ year: number; start: NewMoon; end?: NewMoon } | undefined> {
    for (const candidateYear of [relevantYear, relevantYear - 1]) {
      const start = await this.findStarYearStartNewMoon(
        newMoons,
        candidateYear,
        location,
      );
      if (
        !start ||
        relevantNewMoon.occursAt.getTime() < start.occursAt.getTime()
      ) {
        continue;
      }

      const end = await this.findStarYearEndNewMoon(
        newMoons,
        candidateYear,
        start,
        location,
      );
      if (!end || relevantNewMoon.occursAt.getTime() < end.occursAt.getTime()) {
        return {
          year: candidateYear,
          start,
          end,
        };
      }
    }

    return undefined;
  }

  private async findStarYearEndNewMoon(
    newMoons: NewMoon[],
    year: number,
    yearStart: NewMoon,
    location: Location,
  ): Promise<NewMoon | undefined> {
    const ruhanuiStart = await this.findRuhanuiStartNewMoon(
      newMoons,
      year,
      yearStart,
      location,
    );
    if (ruhanuiStart) {
      return newMoons
        .filter(
          (newMoon) =>
            newMoon.occursAt.getTime() > yearStart.occursAt.getTime(),
        )
        .sort((a, b) => a.occursAt.getTime() - b.occursAt.getTime())[
        this.regularStarMonthCount()
      ];
    }

    return (
      (await this.findStarYearStartNewMoon(newMoons, year + 1, location)) ??
      newMoons.find(
        (newMoon) =>
          newMoon.occursAt.getTime() > yearStart.occursAt.getTime() &&
          this.formatIsoDateForLocation(newMoon.occursAt, location) >=
            `${year + 1}-06-01`,
      )
    );
  }

  private async findStarYearStartNewMoon(
    newMoons: NewMoon[],
    year: number,
    location: Location,
  ): Promise<NewMoon | undefined> {
    const pipiriStart = await this.findPipiriStartNewMoon(
      newMoons,
      year,
      location,
    );
    if (!pipiriStart) {
      return undefined;
    }

    const previousPipiriStart = await this.findPipiriStartNewMoon(
      newMoons,
      year - 1,
      location,
    );
    const previousRuhanuiStart = previousPipiriStart
      ? await this.findRuhanuiStartNewMoon(
          newMoons,
          year - 1,
          previousPipiriStart,
          location,
        )
      : undefined;
    if (
      previousRuhanuiStart?.occursAt.getTime() ===
      pipiriStart.occursAt.getTime()
    ) {
      return this.findNextNewMoon(newMoons, pipiriStart.occursAt.getTime());
    }

    return pipiriStart;
  }

  private async findPipiriStartNewMoon(
    newMoons: NewMoon[],
    year: number,
    location: Location,
  ): Promise<NewMoon | undefined> {
    const pipiriStart = await this.findPipiriCandidateStartNewMoon(
      newMoons,
      year,
      location,
    );
    if (!pipiriStart) {
      return undefined;
    }

    const matarikiAppearance =
      await this.getMatarikiCalibrationMarkerFirstAppearance(year, location);
    if (
      !matarikiAppearance ||
      matarikiAppearance.observedAt.getTime() <= pipiriStart.occursAt.getTime()
    ) {
      return pipiriStart;
    }

    const nextPipiriCandidateStart = await this.findPipiriCandidateStartNewMoon(
      newMoons,
      year + 1,
      location,
    );
    if (!nextPipiriCandidateStart) {
      return pipiriStart;
    }

    const newMoonsInCandidateYear = this.countNewMoonsInRange(
      newMoons,
      pipiriStart,
      nextPipiriCandidateStart,
    );
    if (newMoonsInCandidateYear > this.regularStarMonthCount()) {
      return this.findNextNewMoon(newMoons, pipiriStart.occursAt.getTime());
    }

    return pipiriStart;
  }

  private async findPipiriCandidateStartNewMoon(
    newMoons: NewMoon[],
    year: number,
    location: Location,
  ): Promise<NewMoon | undefined> {
    const pipiriMarker = await this.getPipiriMarkerFirstAppearance(
      year,
      location,
    );
    if (pipiriMarker) {
      const pipiriMarkerLocalDate = this.formatIsoDateForLocation(
        pipiriMarker.observedAt,
        location,
      );

      return newMoons
        .filter(
          (newMoon) =>
            this.formatIsoDateForLocation(newMoon.occursAt, location) >=
            pipiriMarkerLocalDate,
        )
        .sort((a, b) => a.occursAt.getTime() - b.occursAt.getTime())[0];
    }

    const earliestStartDate = `${year}-01-01`;
    return newMoons
      .filter(
        (newMoon) =>
          this.formatIsoDateForLocation(newMoon.occursAt, location) >=
          earliestStartDate,
      )
      .sort((a, b) => a.occursAt.getTime() - b.occursAt.getTime())[0];
  }

  private async findRuhanuiStartNewMoon(
    newMoons: NewMoon[],
    year: number,
    pipiriStart: NewMoon,
    location: Location,
  ): Promise<NewMoon | undefined> {
    const pipiriCandidateStart = await this.findPipiriCandidateStartNewMoon(
      newMoons,
      year,
      location,
    );
    if (
      !pipiriCandidateStart ||
      pipiriCandidateStart.occursAt.getTime() !== pipiriStart.occursAt.getTime()
    ) {
      return undefined;
    }

    const matarikiAppearance =
      await this.getMatarikiCalibrationMarkerFirstAppearance(year, location);
    if (
      !matarikiAppearance ||
      matarikiAppearance.observedAt.getTime() <= pipiriStart.occursAt.getTime()
    ) {
      return undefined;
    }

    const nextPipiriStart = await this.findPipiriCandidateStartNewMoon(
      newMoons,
      year + 1,
      location,
    );
    if (!nextPipiriStart) {
      return undefined;
    }

    const newMoonsInHamalYear = this.countNewMoonsInRange(
      newMoons,
      pipiriStart,
      nextPipiriStart,
    );

    if (newMoonsInHamalYear > this.regularStarMonthCount()) {
      return undefined;
    }

    return this.findNextNewMoon(newMoons, pipiriStart.occursAt.getTime());
  }

  private countNewMoonsInRange(
    newMoons: NewMoon[],
    start: NewMoon,
    end: NewMoon,
  ): number {
    return newMoons.filter(
      (newMoon) =>
        newMoon.occursAt.getTime() >= start.occursAt.getTime() &&
        newMoon.occursAt.getTime() < end.occursAt.getTime(),
    ).length;
  }

  private regularStarMonthCount(): number {
    return (
      this.ruleSet.starMonthNaming?.months.filter((month) => month.sequence > 0)
        .length ?? 12
    );
  }

  private async getOptionalStarNightInvisibilityPeriods(
    location: Location,
    startDate: string,
    endDate: string,
    markers: StarMarkerDefinition[],
  ): Promise<StarMarkerNightInvisibilityPeriod[]> {
    try {
      return (
        (await this.astronomyProvider.getStarNightInvisibilityPeriods?.(
          startDate,
          endDate,
          location,
          markers,
          ASTRONOMICAL_NIGHT_SUN_ALTITUDE_DEGREES,
        )) ?? []
      );
    } catch {
      return [];
    }
  }

  private async getMatarikiCalibrationMarkerFirstAppearance(
    year: number,
    location: Location,
  ): Promise<StarMarker | undefined> {
    const marker = this.getMatarikiCalibrationMarkerDefinition();
    if (!marker) {
      return undefined;
    }

    return this.getAnnualMarkerFirstAppearance(marker, year, location);
  }

  private async getPipiriMarkerFirstAppearance(
    year: number,
    location: Location,
  ): Promise<StarMarker | undefined> {
    const marker = this.getPipiriMarkerDefinition();
    if (!marker) {
      return undefined;
    }

    return this.getAnnualMarkerFirstAppearance(marker, year, location);
  }

  private async getAnnualMarkerFirstAppearance(
    marker: StarMarkerDefinition,
    year: number,
    location: Location,
  ): Promise<StarMarker | undefined> {
    const calibrationMarkerIds = new Set(
      this.annualCalibrationMarkerDefinitions().map(
        (definition) => definition.id,
      ),
    );
    if (calibrationMarkerIds.has(marker.id)) {
      return (
        await this.getAnnualCalibrationMarkerFirstAppearances(year, location)
      ).get(marker.id);
    }

    const cacheKey = [
      this.ruleSetFingerprint,
      location.latitude,
      location.longitude,
      location.timezone,
      year,
      marker.id,
      JSON.stringify(marker.dawnRising ?? {}),
    ].join(':');
    const cachedAppearance =
      this.annualMarkerFirstAppearanceCache.get(cacheKey);
    if (cachedAppearance) {
      return cachedAppearance;
    }

    const appearancePromise = (async () => {
      const [appearance] = await this.getOptionalStarFirstAppearances(
        location,
        `${year}-01-01`,
        `${year + 1}-01-01`,
        [marker],
      );

      return appearance;
    })();
    this.annualMarkerFirstAppearanceCache.set(cacheKey, appearancePromise);

    try {
      return await appearancePromise;
    } catch (error) {
      this.annualMarkerFirstAppearanceCache.delete(cacheKey);
      throw error;
    }
  }

  private async getAnnualCalibrationMarkerFirstAppearances(
    year: number,
    location: Location,
  ): Promise<Map<string, StarMarker>> {
    const markers = this.annualCalibrationMarkerDefinitions();
    if (!markers.length) {
      return new Map();
    }

    const cacheKey = [
      this.ruleSetFingerprint,
      location.latitude,
      location.longitude,
      location.timezone,
      year,
      'annual-calibration-markers',
      JSON.stringify(
        markers.map((marker) => ({
          id: marker.id,
          dawnRising: marker.dawnRising ?? {},
        })),
      ),
    ].join(':');
    const cachedAppearances =
      this.annualCalibrationMarkerFirstAppearancesCache.get(cacheKey);
    if (cachedAppearances) {
      return cachedAppearances;
    }

    const appearancesPromise = (async () => {
      const appearances = await this.getOptionalStarFirstAppearances(
        location,
        `${year}-01-01`,
        `${year + 1}-01-01`,
        markers,
      );

      return new Map(
        appearances.map((appearance) => [appearance.id, appearance]),
      );
    })();
    this.annualCalibrationMarkerFirstAppearancesCache.set(
      cacheKey,
      appearancesPromise,
    );

    try {
      return await appearancesPromise;
    } catch (error) {
      this.annualCalibrationMarkerFirstAppearancesCache.delete(cacheKey);
      throw error;
    }
  }

  private annualCalibrationMarkerDefinitions(): StarMarkerDefinition[] {
    const markers = [
      this.getPipiriMarkerDefinition(),
      this.getMatarikiCalibrationMarkerDefinition(),
    ].filter((marker): marker is StarMarkerDefinition => Boolean(marker));
    const seen = new Set<string>();

    return markers.filter((marker) => {
      if (seen.has(marker.id)) {
        return false;
      }

      seen.add(marker.id);
      return true;
    });
  }

  private async getWhiroStartsAt(
    newMoon: NewMoon,
    location: Location,
  ): Promise<Date | undefined> {
    const whiroDate = this.formatIsoDateForLocation(newMoon.occursAt, location);
    const moonRises = await this.fetchMoonRisesForMonth(whiroDate, location);

    try {
      return this.calculateWhiroStartFn({
        newMoonAt: newMoon.occursAt,
        newMoonLocalDate: whiroDate,
        moonRises,
      });
    } catch {
      return undefined;
    }
  }

  private getPipiriMarkerDefinition(): StarMarkerDefinition | undefined {
    const markerIds = this.ruleSet.starMonthNaming?.months.find(
      (month) => month.sequence === 1,
    )?.markerIds;
    const markers = this.ruleSet.starMonthNaming?.markers ?? [];

    return (
      markerIds
        ?.map((markerId) => markers.find((marker) => marker.id === markerId))
        .find((marker): marker is StarMarkerDefinition => Boolean(marker)) ??
      markers[0]
    );
  }

  private getYearStartMarkerDefinition(): StarMarkerDefinition | undefined {
    return this.ruleSet.yearStartRule?.marker;
  }

  private getMatarikiCalibrationMarkerDefinition():
    | StarMarkerDefinition
    | undefined {
    return (
      this.ruleSet.matarikiHoliday?.calibrationMarker ??
      this.getYearStartMarkerDefinition()
    );
  }

  private createRuleSetMarkerDefinitions(): StarMarkerDefinition[] {
    const markers = [
      ...(this.ruleSet.yearStartRule
        ? [this.ruleSet.yearStartRule.marker]
        : []),
      ...(this.ruleSet.matarikiHoliday?.calibrationMarker
        ? [this.ruleSet.matarikiHoliday.calibrationMarker]
        : []),
      ...(this.ruleSet.starMonthNaming?.markers ?? []),
    ];
    const seen = new Set<string>();

    return markers.filter((marker) => {
      if (seen.has(marker.id)) {
        return false;
      }

      seen.add(marker.id);
      return true;
    });
  }

  private async fetchMoonRisesForYearPlan(
    yearPlan: StarYearPlan,
    location: Location,
  ): Promise<MoonRise[]> {
    const range = this.moonRiseDateRangeForYearPlan(yearPlan, location);
    if (!range) {
      return [];
    }

    return this.fetchMoonRisesForDateRange(
      range.startsOn,
      range.endsOn,
      location,
    );
  }

  private moonRiseDateRangeForYearPlan(
    yearPlan: StarYearPlan,
    location: Location,
  ): MoonRiseDateRange | undefined {
    const firstPlan = yearPlan.maramaPlans[0];
    const lastPlan = yearPlan.maramaPlans[yearPlan.maramaPlans.length - 1];
    if (!firstPlan || !lastPlan) {
      return undefined;
    }

    const firstNewMoonDate = this.formatIsoDateForLocation(
      firstPlan.newMoon.occursAt,
      location,
    );
    const finalAnchor =
      lastPlan.nextNewMoon?.occursAt ??
      yearPlan.yearEndsAt?.occursAt ??
      lastPlan.newMoon.occursAt;
    const finalAnchorDate = this.formatIsoDateForLocation(
      finalAnchor,
      location,
    );

    return {
      startsOn: this.addIsoDateDays(firstNewMoonDate, -1),
      endsOn: this.addIsoDateDays(finalAnchorDate, 5),
    };
  }

  private async fetchMoonRisesForMonth(
    startDate: string,
    location: Location,
  ): Promise<MoonRise[]> {
    const datesToFetch = Array.from(
      { length: this.ruleSet.mata.length + 5 },
      (_, offset) => this.addIsoDateDays(startDate, offset - 1),
    );

    return this.fetchMoonRisesForDates(datesToFetch, location);
  }

  private async fetchMoonRisesForDateRange(
    startDate: string,
    endDate: string,
    location: Location,
  ): Promise<MoonRise[]> {
    const datesToFetch: string[] = [];
    let date = startDate;
    while (date <= endDate) {
      datesToFetch.push(date);
      date = this.addIsoDateDays(date, 1);
    }

    return this.fetchMoonRisesForDates(datesToFetch, location);
  }

  private async fetchMoonRisesForDates(
    datesToFetch: string[],
    location: Location,
  ): Promise<MoonRise[]> {
    try {
      const uniqueDatesToFetch = [...new Set(datesToFetch)];
      const moonRises: (MoonRise | undefined)[] = [];
      const chunkSize = this.ruleSet.mata.length + 5;
      for (
        let index = 0;
        index < uniqueDatesToFetch.length;
        index += chunkSize
      ) {
        const chunk = uniqueDatesToFetch.slice(index, index + chunkSize);
        moonRises.push(
          ...(await Promise.all(
            chunk.map(async (date) => {
              try {
                return await this.astronomyProvider.getMoonRise(date, location);
              } catch (error) {
                if (this.isMissingMoonriseError(error)) {
                  return undefined;
                }

                throw error;
              }
            }),
          )),
        );
      }

      return moonRises
        .filter((moonRise): moonRise is MoonRise => Boolean(moonRise))
        .sort((a, b) => a.risesAt.getTime() - b.risesAt.getTime());
    } catch (error) {
      const astronomyError = findAstronomyProviderError(error);
      if (astronomyError) {
        throw new AstronomyProviderError(
          astronomyError.provider,
          astronomyError.code,
          `Failed to retrieve moonrise data: ${astronomyError.message}`,
          { cause: astronomyError },
        );
      }

      throw new Error(
        `Failed to retrieve moonrise data: ${this.getErrorMessage(error)}`,
      );
    }
  }

  private isMissingMoonriseError(error: unknown): boolean {
    return this.getErrorMessage(error).startsWith(
      'No moonrise data found for ',
    );
  }

  private addIsoDateDays(date: string, days: number): string {
    const [yearPart, monthPart, dayPart] = date.split('-');
    const result = new Date(
      Date.UTC(Number(yearPart), Number(monthPart) - 1, Number(dayPart) + days),
    );

    return [
      result.getUTCFullYear(),
      String(result.getUTCMonth() + 1).padStart(2, '0'),
      String(result.getUTCDate()).padStart(2, '0'),
    ].join('-');
  }

  private formatIsoDateForLocation(date: Date, location: Location): string {
    return formatIsoDateInTimezone(date, location.timezone);
  }

  private closestFridayInDateRangeToInterval(
    candidateStartsOn: string,
    candidateEndsOn: string,
    startsAt: Date,
    endsAt: Date,
    location: Location,
  ): string {
    const candidateStartDay = this.localDateOrdinal(candidateStartsOn);
    const candidateEndDay = this.localDateOrdinal(candidateEndsOn);
    let closestFriday: number | undefined;
    let closestDistance = Number.POSITIVE_INFINITY;

    for (let day = candidateStartDay; day < candidateEndDay; day += 1) {
      if (this.weekdayForOrdinal(day) !== 5) {
        continue;
      }

      const fridayDate = this.localDateFromOrdinal(day);
      const fridayStartsAt = this.localDateStart(fridayDate, location);
      const fridayEndsAt = this.localDateStart(
        this.addIsoDateDays(fridayDate, 1),
        location,
      );
      const distanceToRange = this.intervalDistanceMs(
        fridayStartsAt,
        fridayEndsAt,
        startsAt,
        endsAt,
      );
      if (
        distanceToRange < closestDistance ||
        (distanceToRange === closestDistance &&
          (closestFriday === undefined || day < closestFriday))
      ) {
        closestFriday = day;
        closestDistance = distanceToRange;
      }
    }

    return this.localDateFromOrdinal(closestFriday ?? candidateStartDay);
  }

  private intervalDistanceMs(
    firstStartsAt: Date,
    firstEndsAt: Date,
    secondStartsAt: Date,
    secondEndsAt: Date,
  ): number {
    if (firstEndsAt.getTime() <= secondStartsAt.getTime()) {
      return secondStartsAt.getTime() - firstEndsAt.getTime();
    }

    if (firstStartsAt.getTime() >= secondEndsAt.getTime()) {
      return firstStartsAt.getTime() - secondEndsAt.getTime();
    }

    return 0;
  }

  private localDateStart(localDate: string, location: Location): Date {
    const [year, month, day] = localDate
      .split('-')
      .map((part) => Number.parseInt(part, 10));

    return parseLocalDateTimeInTimezone(
      {
        year,
        month,
        day,
        hour: 0,
        minute: 0,
        second: 0,
      },
      location.timezone,
    );
  }

  private localDateOrdinal(localDate: string): number {
    const [year, month, day] = localDate
      .split('-')
      .map((part) => Number.parseInt(part, 10));

    return Math.floor(Date.UTC(year, month - 1, day) / (24 * 60 * 60 * 1000));
  }

  private localDateFromOrdinal(ordinal: number): string {
    return new Date(ordinal * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }

  private localDaysBetween(
    startsAt: Date,
    endsAt: Date,
    location: Location,
  ): number {
    return (
      this.localDateOrdinal(this.formatIsoDateForLocation(endsAt, location)) -
      this.localDateOrdinal(this.formatIsoDateForLocation(startsAt, location))
    );
  }

  private weekdayForOrdinal(ordinal: number): number {
    return new Date(ordinal * 24 * 60 * 60 * 1000).getUTCDay();
  }

  private async findFullMoonForCycle(
    month: MaramatakaMonth,
    date: Date,
  ): Promise<FullMoon | undefined> {
    const requestedYear = date.getUTCFullYear();
    const [previousYearFullMoons, requestedYearFullMoons, nextYearFullMoons] =
      await Promise.all([
        this.astronomyProvider.getFullMoons(requestedYear - 1),
        this.astronomyProvider.getFullMoons(requestedYear),
        this.astronomyProvider.getFullMoons(requestedYear + 1),
      ]);
    const cycleStartsAt = month.whiroStartsAt.getTime();
    const cycleEndsAt = month.nights[month.nights.length - 1]?.endsAt.getTime();

    if (!cycleEndsAt) {
      return undefined;
    }

    return [
      ...this.asArray(previousYearFullMoons),
      ...this.asArray(requestedYearFullMoons),
      ...this.asArray(nextYearFullMoons),
    ]
      .filter(
        (fullMoon) =>
          fullMoon.occursAt.getTime() >= cycleStartsAt &&
          fullMoon.occursAt.getTime() < cycleEndsAt,
      )
      .sort((a, b) => a.occursAt.getTime() - b.occursAt.getTime())[0];
  }

  private createCycleAnchor(input: {
    type: MaramatakaCycleAnchor['type'];
    label: string;
    occursAt: Date;
    location: Location;
    source: string;
    mata?: Mata;
    astronomicalOccursAt?: Date;
  }): MaramatakaCycleAnchor {
    return {
      type: input.type,
      label: input.label,
      occursAt: input.occursAt,
      astronomicalOccursAt: input.astronomicalOccursAt,
      ...this.formatLocalDateTime(input.occursAt, input.location),
      timezone: input.location.timezone,
      source: input.source,
      ...(input.mata ? { mata: input.mata } : {}),
    };
  }

  private formatLocalDateTime(
    date: Date,
    location: Location,
  ): { localDate: string; localTime: string } {
    const parts = new Intl.DateTimeFormat('en-NZ', {
      timeZone: location.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const valueFor = (type: Intl.DateTimeFormatPartTypes): string =>
      parts.find((part) => part.type === type)?.value ?? '00';
    const hour = valueFor('hour');

    return {
      localDate: `${valueFor('year')}-${valueFor('month')}-${valueFor('day')}`,
      localTime: `${hour === '24' ? '00' : hour}:${valueFor('minute')}:${valueFor('second')}`,
    };
  }

  private findNightForDate(
    nights: MaramatakaNight[],
    date: Date,
  ): MaramatakaNight | undefined {
    const requestedTime = date.getTime();

    return nights.find(
      (night) =>
        night.startsAt.getTime() <= requestedTime &&
        requestedTime < night.endsAt.getTime(),
    );
  }

  private findPhaseNight(
    nights: MaramatakaNight[],
    phaseAt: Date,
  ): MaramatakaNight | undefined {
    return this.findNightForDate(nights, phaseAt);
  }

  private addMilliseconds(date: Date, milliseconds: number): Date {
    return new Date(date.getTime() + milliseconds);
  }

  private localYearBoundary(
    year: number,
    location: Location,
    monthIndex: number,
  ): Date {
    return parseLocalDateTimeInTimezone(
      {
        year,
        month: monthIndex + 1,
        day: 1,
        hour: 0,
        minute: 0,
        second: 0,
      },
      location.timezone,
    );
  }

  private repeatedMataNames(month: MaramatakaMonth): string[] {
    const counts = new Map<string, number>();
    for (const night of month.nights) {
      counts.set(night.mata.name, (counts.get(night.mata.name) ?? 0) + 1);
    }

    return Array.from(counts.entries())
      .filter(([, count]) => count > 1)
      .map(([name, count]) => `${name} x${count}`);
  }

  private roundTo(value: number, decimals: number): number {
    const factor = 10 ** decimals;

    return Math.round(value * factor) / factor;
  }

  private findMonthEndMoonRiseIndex(
    moonRises: MoonRise[],
    whiroStartIndex: number,
    newMoons: NewMoon[],
    relevantNewMoon: NewMoon,
    location: Location,
  ): number {
    const nextNewMoon = this.findNextNewMoon(
      newMoons,
      relevantNewMoon.occursAt.getTime(),
    );

    if (!nextNewMoon) {
      return whiroStartIndex + this.ruleSet.mata.length;
    }

    const nextWhiroDate = this.formatIsoDateForLocation(
      nextNewMoon.occursAt,
      location,
    );
    const nextWhiro = findWhiroMoonrise({
      newMoonAt: nextNewMoon.occursAt,
      newMoonLocalDate: nextWhiroDate,
      moonRises,
    });
    const nextWhiroIndex = nextWhiro
      ? moonRises.findIndex(
          (moonRise) =>
            moonRise.risesAt.getTime() === nextWhiro.risesAt.getTime(),
        )
      : moonRises.findIndex((moonRise) => moonRise.date === nextWhiroDate);

    if (nextWhiroIndex > whiroStartIndex) {
      return nextWhiroIndex;
    }

    return whiroStartIndex + this.ruleSet.mata.length;
  }

  private findRelevantFullMoon(
    fullMoons: FullMoon[],
    relevantNewMoon: NewMoon,
    nextNewMoon: NewMoon | undefined,
  ): FullMoon | undefined {
    return fullMoons
      .filter(
        (fullMoon) =>
          fullMoon.occursAt.getTime() > relevantNewMoon.occursAt.getTime() &&
          (!nextNewMoon ||
            fullMoon.occursAt.getTime() < nextNewMoon.occursAt.getTime()),
      )
      .sort((a, b) => a.occursAt.getTime() - b.occursAt.getTime())[0];
  }

  private selectMataForMoonRiseIntervals(
    mata: Mata[],
    moonRises: MoonRise[],
  ): Mata[] {
    return mata.slice(0, Math.max(moonRises.length - 1, 0));
  }

  private asArray<T>(value: T[] | undefined): T[] {
    return value ?? [];
  }

  private get version(): MaramatakaVersion {
    return this.ruleSet.mataVersion;
  }

  private createLegacyRuleSet(
    mata = LIVING_BY_THE_STARS_MATA,
    version: MaramatakaVersion = 'mita-te-tai-best',
  ): MaramatakaRuleSet {
    if (mata === LIVING_BY_THE_STARS_MATA && version === 'mita-te-tai-best') {
      return LIVING_BY_THE_STARS_OBSERVATIONAL_RULE_SET;
    }

    if (mata === MITA_TE_TAI_BEST_MATA && version === 'mita-te-tai-best') {
      return MITA_TE_TAI_BEST_OBSERVATIONAL_RULE_SET;
    }

    return {
      ...MITA_TE_TAI_BEST_OBSERVATIONAL_RULE_SET,
      id: 'mita-te-tai-best-observational-v1',
      name: `${MITA_TE_TAI_BEST_OBSERVATIONAL_RULE_SET.name} (custom mata)`,
      mata,
      mataVersion: version,
    };
  }

  private getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
