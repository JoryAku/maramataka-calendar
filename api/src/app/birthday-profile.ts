import { CacheProfile } from '@maramataka-calendar/astronomy';
import type { RequestHandler } from 'express';

export const birthdayOnly = process.env.MARAMATAKA_PROFILE === 'birthday';
export const BIRTHDAY_SERVICE = Symbol('BirthdayService');

export function isBirthdayRequest(path: string) {
  return (
    birthdayOnly || /^\/(api\/maramataka\/birthday|birthday)(\/|$)/i.test(path)
  );
}

export function birthdayCacheProfile(env: NodeJS.ProcessEnv) {
  const scope = env.BIRTHDAY_CACHE_SCOPE ?? 'all';
  if (scope !== 'all' && scope !== 'calibration') {
    throw new Error('BIRTHDAY_CACHE_SCOPE must be all or calibration');
  }
  return new CacheProfile(
    Number(env.BIRTHDAY_CACHE_MULTIPLIER ?? 8),
    scope === 'calibration'
      ? 'annualCalibrationMarkerFirstAppearances'
      : undefined,
  );
}

const publicPaths = new Set([
  '/birthday',
  '/birthday/',
  '/birthday/index.html',
  '/birthday/birthday.css',
  '/birthday/birthday.js',
  '/api/locations',
  '/api/health',
  '/api/health/live',
  '/api/health/ready',
]);

export function birthdayAccess(
  limit = Number(process.env.BIRTHDAY_RATE_LIMIT ?? 60),
): RequestHandler {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error('BIRTHDAY_RATE_LIMIT must be a positive integer');
  }
  const counts = new Map<string, number>();
  let resetAt = 0;
  return (request, response, next) => {
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (request.path === '/') return response.redirect('/birthday/');
      if (publicPaths.has(request.path)) return next();
    }
    if (
      request.method !== 'POST' ||
      request.path !== '/api/maramataka/birthday'
    ) {
      response.sendStatus(404);
      return;
    }

    const now = Date.now();
    if (now >= resetAt) {
      counts.clear();
      resetAt = now + 60_000;
    }
    const ip = request.ip ?? 'unknown';
    const count = counts.get(ip) ?? 0;
    if (count >= limit || (!count && counts.size >= 10000)) {
      response.setHeader('Retry-After', Math.ceil((resetAt - now) / 1000));
      response.status(429).json({ message: 'Please try again in a minute.' });
      return;
    }
    counts.set(ip, count + 1);
    next();
  };
}
