import {
  AstronomyProvider,
  DawnSky,
  DawnSunriseExtremes,
  FullMoon,
  Location,
  MoonDetails,
  MoonPhase,
  MoonRise,
  MoonRiseSet,
  MoonTransit,
  NewMoon,
  StarMarker,
  StarMarkerAppearanceWindow,
  StarMarkerDefinition,
  StarMarkerNightInvisibilityPeriod,
  StarMarkerWindowAppearance,
} from './astronomy-provider';
import { BoundedCache, CacheProfile } from './bounded-cache';

const STAR_DAWN_SAMPLING_CACHE_VERSION = 'dawn-window-first-appearance-v1';
const STAR_NIGHT_INVISIBILITY_CACHE_VERSION = 'night-invisibility-v1';

export class CachedAstronomyProvider implements AstronomyProvider {
  private readonly moonPhaseCache: BoundedCache<number, Promise<MoonPhase[]>>;
  private readonly newMoonCache: BoundedCache<number, Promise<NewMoon[]>>;
  private readonly fullMoonCache: BoundedCache<number, Promise<FullMoon[]>>;
  private readonly moonRiseCache: BoundedCache<string, Promise<MoonRise>>;
  private readonly moonRiseSetCache: BoundedCache<string, Promise<MoonRiseSet>>;
  private readonly moonTransitCache: BoundedCache<string, Promise<MoonTransit>>;
  private readonly moonDetailsCache: BoundedCache<string, Promise<MoonDetails>>;
  private readonly dawnSkyCache: BoundedCache<string, Promise<DawnSky>>;
  private readonly sunriseExtremesCache: BoundedCache<
    string,
    Promise<DawnSunriseExtremes>
  >;
  private readonly starFirstAppearanceCache: BoundedCache<
    string,
    Promise<StarMarker[]>
  >;
  private readonly starFirstAppearanceWindowCache: BoundedCache<
    string,
    Promise<StarMarkerWindowAppearance[]>
  >;
  private readonly starNightInvisibilityCache: BoundedCache<
    string,
    Promise<StarMarkerNightInvisibilityPeriod[]>
  >;

  constructor(private readonly provider: AstronomyProvider, profile?: CacheProfile) {
    this.moonPhaseCache = new BoundedCache(256, profile, 'moonPhase');
    this.newMoonCache = new BoundedCache(256, profile, 'newMoon');
    this.fullMoonCache = new BoundedCache(256, profile, 'fullMoon');
    this.moonRiseCache = new BoundedCache(4096, profile, 'moonRise');
    this.moonRiseSetCache = new BoundedCache(256, profile, 'moonRiseSet');
    this.moonTransitCache = new BoundedCache(256, profile, 'moonTransit');
    this.moonDetailsCache = new BoundedCache(256, profile, 'moonDetails');
    this.dawnSkyCache = new BoundedCache(256, profile, 'dawnSky');
    this.sunriseExtremesCache = new BoundedCache(
      256,
      profile,
      'sunriseExtremes',
    );
    this.starFirstAppearanceCache = new BoundedCache(
      256,
      profile,
      'starFirstAppearance',
    );
    this.starFirstAppearanceWindowCache = new BoundedCache(
      256,
      profile,
      'starFirstAppearanceWindow',
    );
    this.starNightInvisibilityCache = new BoundedCache(
      256,
      profile,
      'starNightInvisibility',
    );
  }

  async getMoonPhases(year: number): Promise<MoonPhase[]> {
    const cachedRequest = this.moonPhaseCache.get(year);
    if (cachedRequest) {
      return cachedRequest;
    }

    const request = this.provider.getMoonPhases(year).catch((error) => {
      this.moonPhaseCache.delete(year);
      throw error;
    });

    this.moonPhaseCache.set(year, request);
    return request;
  }

  async getNewMoons(year: number): Promise<NewMoon[]> {
    const cachedRequest = this.newMoonCache.get(year);
    if (cachedRequest) {
      return cachedRequest;
    }

    const request = this.provider.getNewMoons(year).catch((error) => {
      this.newMoonCache.delete(year);
      throw error;
    });

    this.newMoonCache.set(year, request);
    return request;
  }

  async getFullMoons(year: number): Promise<FullMoon[]> {
    const cachedRequest = this.fullMoonCache.get(year);
    if (cachedRequest) {
      return cachedRequest;
    }

    const request = this.provider.getFullMoons(year).catch((error) => {
      this.fullMoonCache.delete(year);
      throw error;
    });

    this.fullMoonCache.set(year, request);
    return request;
  }

  async getMoonRise(date: string, location: Location): Promise<MoonRise> {
    const key = this.locationCacheKey(date, location);

    const cachedRequest = this.moonRiseCache.get(key);
    if (cachedRequest) {
      return cachedRequest;
    }

    const request = this.provider.getMoonRise(date, location).catch((error) => {
      this.moonRiseCache.delete(key);
      throw error;
    });

    this.moonRiseCache.set(key, request);
    return request;
  }

  async getMoonRiseSet(date: string, location: Location): Promise<MoonRiseSet> {
    const key = this.locationCacheKey(date, location);

    const cachedRequest = this.moonRiseSetCache.get(key);
    if (cachedRequest) {
      return cachedRequest;
    }

    const request = this.provider
      .getMoonRiseSet(date, location)
      .catch((error) => {
        this.moonRiseSetCache.delete(key);
        throw error;
      });

    this.moonRiseSetCache.set(key, request);
    return request;
  }

  async getMoonTransit(date: string, location: Location): Promise<MoonTransit> {
    const key = this.locationCacheKey(date, location);

    const cachedRequest = this.moonTransitCache.get(key);
    if (cachedRequest) {
      return cachedRequest;
    }

    const request = this.provider
      .getMoonTransit(date, location)
      .catch((error) => {
        this.moonTransitCache.delete(key);
        throw error;
      });

    this.moonTransitCache.set(key, request);
    return request;
  }

  async getMoonDetails(date: string, location: Location): Promise<MoonDetails> {
    const key = this.locationCacheKey(date, location);

    const cachedRequest = this.moonDetailsCache.get(key);
    if (cachedRequest) {
      return cachedRequest;
    }

    const request = this.provider
      .getMoonDetails(date, location)
      .catch((error) => {
        this.moonDetailsCache.delete(key);
        throw error;
      });

    this.moonDetailsCache.set(key, request);
    return request;
  }

  async getBirthdaySky(
    location: Location,
    marker: StarMarkerDefinition,
    start: Date,
    end: Date,
  ) {
    return this.provider.getBirthdaySky?.(location, marker, start, end);
  }

  async getStarMarkers(
    date: string,
    location: Location,
    markers?: StarMarkerDefinition[],
  ): Promise<StarMarker[]> {
    const dawnSky = await this.getDawnSky(date, location, markers);

    return dawnSky.starMarkers;
  }

  async getDawnSky(
    date: string,
    location: Location,
    markers?: StarMarkerDefinition[],
  ): Promise<DawnSky> {
    const key = [
      STAR_DAWN_SAMPLING_CACHE_VERSION,
      this.locationCacheKey(date, location),
      this.starMarkerCacheKey(markers),
    ].join(':');

    const cachedRequest = this.dawnSkyCache.get(key);
    if (cachedRequest) {
      return cachedRequest;
    }

    const request = (
      this.provider.getDawnSky?.(date, location, markers) ??
      this.provider.getStarMarkers?.(date, location, markers).then(
        (starMarkers) => ({
          starMarkers,
          sunPath: {
            startsAt: new Date(0),
            sunriseAt: new Date(0),
            points: [],
            calculation: 'Dawn sun path unavailable from astronomy provider.',
          },
          sunriseExtremes: undefined,
          moon: undefined,
        }),
      ) ??
      Promise.resolve({
        starMarkers: [],
        sunPath: {
          startsAt: new Date(0),
          sunriseAt: new Date(0),
          points: [],
          calculation: 'Dawn sun path unavailable from astronomy provider.',
        },
        sunriseExtremes: undefined,
        moon: undefined,
      })
    ).catch((error) => {
      this.dawnSkyCache.delete(key);
      throw error;
    });

    this.dawnSkyCache.set(key, request);
    return request;
  }

  async getSunriseExtremes(
    year: number,
    location: Location,
  ): Promise<DawnSunriseExtremes> {
    const key = [
      STAR_DAWN_SAMPLING_CACHE_VERSION,
      year,
      this.locationOnlyCacheKey(location),
    ].join(':');
    const cachedRequest = this.sunriseExtremesCache.get(key);
    if (cachedRequest) {
      return cachedRequest;
    }

    const request = this.provider.getSunriseExtremes?.(year, location).catch(
      (error) => {
        this.sunriseExtremesCache.delete(key);
        throw error;
      },
    );

    if (!request) {
      throw new Error('Sunrise extremes are unavailable from astronomy provider.');
    }

    this.sunriseExtremesCache.set(key, request);
    return request;
  }

  async getStarFirstAppearances(
    startDate: string,
    endDate: string,
    location: Location,
    markers?: StarMarkerDefinition[],
  ): Promise<StarMarker[]> {
    const key = [
      STAR_DAWN_SAMPLING_CACHE_VERSION,
      this.locationCacheKey(startDate, location),
      endDate,
      this.starMarkerCacheKey(markers),
    ].join(':');

    const cachedRequest = this.starFirstAppearanceCache.get(key);
    if (cachedRequest) {
      return cachedRequest;
    }

    const request = (
      this.provider.getStarFirstAppearances?.(
        startDate,
        endDate,
        location,
        markers,
      ) ?? Promise.resolve([])
    ).catch((error) => {
      this.starFirstAppearanceCache.delete(key);
      throw error;
    });

    this.starFirstAppearanceCache.set(key, request);
    return request;
  }

  async getStarFirstAppearancesForWindows(
    windows: StarMarkerAppearanceWindow[],
    location: Location,
  ): Promise<StarMarkerWindowAppearance[]> {
    const key = [
      STAR_DAWN_SAMPLING_CACHE_VERSION,
      'windows',
      this.locationOnlyCacheKey(location),
      this.starMarkerAppearanceWindowsCacheKey(windows),
    ].join(':');

    const cachedRequest = this.starFirstAppearanceWindowCache.get(key);
    if (cachedRequest) {
      return cachedRequest;
    }

    const request = this.getStarFirstAppearanceWindows(
      windows,
      location,
    ).catch((error) => {
      this.starFirstAppearanceWindowCache.delete(key);
      throw error;
    });

    this.starFirstAppearanceWindowCache.set(key, request);
    return request;
  }

  async getStarNightInvisibilityPeriods(
    startDate: string,
    endDate: string,
    location: Location,
    markers?: StarMarkerDefinition[],
    sunAltitudeThresholdDegrees?: number,
  ): Promise<StarMarkerNightInvisibilityPeriod[]> {
    const key = [
      STAR_NIGHT_INVISIBILITY_CACHE_VERSION,
      this.locationCacheKey(startDate, location),
      endDate,
      this.starMarkerCacheKey(markers),
      sunAltitudeThresholdDegrees ?? 'default',
    ].join(':');

    const cachedRequest = this.starNightInvisibilityCache.get(key);
    if (cachedRequest) {
      return cachedRequest;
    }

    const request = (
      this.provider.getStarNightInvisibilityPeriods?.(
        startDate,
        endDate,
        location,
        markers,
        sunAltitudeThresholdDegrees,
      ) ?? Promise.resolve([])
    ).catch((error) => {
      this.starNightInvisibilityCache.delete(key);
      throw error;
    });

    this.starNightInvisibilityCache.set(key, request);
    return request;
  }

  private async getStarFirstAppearanceWindows(
    windows: StarMarkerAppearanceWindow[],
    location: Location,
  ): Promise<StarMarkerWindowAppearance[]> {
    if (this.provider.getStarFirstAppearancesForWindows) {
      return this.provider.getStarFirstAppearancesForWindows(windows, location);
    }

    return Promise.all(
      windows.map(async (window) => {
        const [marker] =
          (await this.provider.getStarFirstAppearances?.(
            window.startDate,
            window.endDate,
            location,
            [window.marker],
          )) ?? [];

        return {
          id: window.id,
          marker,
        };
      }),
    );
  }

  private locationCacheKey(date: string, location: Location): string {
    return `${date}:${location.latitude}:${location.longitude}:${location.timezone}`;
  }

  private locationOnlyCacheKey(location: Location): string {
    return `${location.latitude}:${location.longitude}:${location.timezone}`;
  }

  private starMarkerAppearanceWindowsCacheKey(
    windows: StarMarkerAppearanceWindow[],
  ): string {
    return JSON.stringify(
      windows.map((window) => ({
        id: window.id,
        startDate: window.startDate,
        endDate: window.endDate,
        marker: JSON.parse(this.starMarkerCacheKey([window.marker])),
      })),
    );
  }

  private starMarkerCacheKey(markers?: StarMarkerDefinition[]): string {
    return markers
      ? JSON.stringify(
          markers.map((marker) => ({
            id: marker.id,
            type: marker.type,
            representative: marker.representative,
            dawnRising: marker.dawnRising,
          })),
        )
      : 'default';
  }
}
