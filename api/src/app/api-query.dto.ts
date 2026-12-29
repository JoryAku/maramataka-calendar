import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  Location,
  formatIsoDateInTimezone,
  parseLocalDateTimeInTimezone,
  validateIanaTimezone,
} from '@maramataka-calendar/astronomy';
import { findLocationById } from '@maramataka-calendar/location';

interface LocalDateParts {
  year: number;
  month: number;
  day: number;
}

export interface DateLocationRequest {
  date: Date;
  location: Location;
}

export interface YearRequest extends DateLocationRequest {
  includeTimelineEvents: boolean;
}

export class DateLocationQueryDto {
  date?: string;
  instant?: string;
  location?: string;
  lat?: string;
  lon?: string;
  timezone?: string;

  validate(): DateLocationRequest {
    const dateParts = parseDateParts(this.date);
    const location = this.location
      ? parseNamedLocation(this.location)
      : parseCoordinatesOrThrow(this.lat, this.lon, this.timezone);
    const date = this.instant
      ? parseInstant(this.instant)
      : parseLocalDateForTimezone(dateParts, location.timezone);

    return { date, location };
  }
}

export interface BirthdayInput {
  date: string;
  location: string;
  time?: string;
}

export function parseBirthday(input: BirthdayInput) {
  if (typeof input?.date !== 'string' || typeof input.location !== 'string') {
    throw new BadRequestException('Birth date and location are required');
  }
  const parts = parseDateParts(input.date);
  const location = parseNamedLocation(input.location);
  const timeKnown = input.time !== undefined;
  const time = timeKnown ? input.time : '00:00';
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new BadRequestException('Use HH:mm for the local birth time');
  }
  const [hour, minute] = time.split(':').map(Number);
  try {
    const date = parseLocalDateTimeInTimezone(
      { ...parts, hour, minute, second: 0 },
      location.timezone,
    );
    const now = new Date();
    if (
      input.date > formatIsoDateInTimezone(now, location.timezone) ||
      (timeKnown && date > now)
    ) {
      throw new Error('Future birth');
    }
    return { date, location, timeKnown };
  } catch {
    throw new BadRequestException('Invalid local birth date or time');
  }
}

export class YearQueryDto extends DateLocationQueryDto {
  includeTimelineEvents?: string;

  override validate(): YearRequest {
    return {
      ...super.validate(),
      includeTimelineEvents: parseOptionalBoolean(
        this.includeTimelineEvents,
        true,
        'includeTimelineEvents',
      ),
    };
  }
}

function parseCoordinatesOrThrow(
  latInput?: string,
  lonInput?: string,
  timezoneInput?: string,
): Location {
  if (!latInput || !lonInput || !timezoneInput) {
    throw new BadRequestException(
      'Either location parameter or all of lat, lon, and timezone parameters are required',
    );
  }

  const latitude = parseNumber(latInput, 'lat');
  const longitude = parseNumber(lonInput, 'lon');

  validateLatitude(latitude);
  validateLongitude(longitude);
  validateTimezone(timezoneInput);

  return {
    latitude,
    longitude,
    timezone: timezoneInput,
  };
}

function parseNamedLocation(locationInput: string): Location {
  const locationData = findLocationById(locationInput);
  if (!locationData) {
    throw new NotFoundException(`Unknown location: ${locationInput}`);
  }

  return {
    latitude: locationData.latitude,
    longitude: locationData.longitude,
    timezone: locationData.timezone,
  };
}

function parseLocalDateForTimezone(
  dateParts: LocalDateParts,
  timezone: string,
): Date {
  try {
    return parseLocalDateTimeInTimezone(
      {
        ...dateParts,
        hour: 12,
        minute: 0,
        second: 0,
      },
      timezone,
    );
  } catch {
    throw new BadRequestException('date must be a valid local date');
  }
}

function parseDateParts(dateInput: string | undefined): LocalDateParts {
  if (!dateInput) {
    throw new BadRequestException('date query parameter is required');
  }

  const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
  const match = dateInput.match(datePattern);
  if (!match) {
    throw new BadRequestException('date must be in YYYY-MM-DD format');
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new BadRequestException('date must be a valid local date');
  }

  return {
    year,
    month,
    day,
  };
}

function parseInstant(instantInput: string): Date {
  const date = new Date(instantInput);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException('instant must be a valid ISO date-time');
  }

  return date;
}

function parseNumber(value: string, field: 'lat' | 'lon'): number {
  if (value === '') {
    throw new BadRequestException(`${field} query parameter is required`);
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new BadRequestException(`${field} must be a valid number`);
  }

  return parsed;
}

function parseOptionalBoolean(
  value: string | undefined,
  fallback: boolean,
  field: string,
): boolean {
  if (value === undefined) {
    return fallback;
  }

  if (value === 'true') {
    return true;
  }

  if (value === 'false') {
    return false;
  }

  throw new BadRequestException(`${field} must be true or false`);
}

function validateLatitude(latitude: number): void {
  if (latitude < -90 || latitude > 90) {
    throw new BadRequestException('lat must be between -90 and 90');
  }
}

function validateLongitude(longitude: number): void {
  if (longitude < -180 || longitude > 180) {
    throw new BadRequestException('lon must be between -180 and 180');
  }
}

function validateTimezone(timezone: string): void {
  try {
    validateIanaTimezone(timezone);
  } catch {
    throw new BadRequestException('timezone must be a valid IANA timezone');
  }
}
