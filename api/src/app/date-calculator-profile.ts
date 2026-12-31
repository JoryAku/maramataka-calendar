import { CacheProfile } from '@maramataka-calendar/astronomy';
import type { Request, RequestHandler } from 'express';
import { isIP } from 'node:net';

export const birthdayOnly = process.env.MARAMATAKA_PROFILE === 'birthday';
export const BIRTHDAY_SERVICE = Symbol('BirthdayService');

export function isBirthdayRequest(path: string) {
  return (
    birthdayOnly || /^\/(api\/maramataka\/)?(date|birthday)(\/|$)/i.test(path)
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
  '/',
  '/date.css',
  '/date.js',
  '/date/date.css',
  '/date/date.js',
  '/api/locations',
  '/api/health',
  '/api/health/live',
  '/api/health/ready',
]);

// Only for the public Render free web service. Never extend Express proxy
// trust globally. If the observed edge chain changes, share one fallback quota.
function renderVisitor(request: Request): string {
  const visitor = request.get('cf-connecting-ip');
  const chain = request
    .get('x-forwarded-for')
    ?.split(',')
    .map((ip) => ip.trim());
  if (
    !visitor ||
    !isIP(visitor) ||
    !request.get('cf-ray') ||
    !chain ||
    chain.at(-3) !== visitor ||
    !chain.slice(-2).every((ip) => isIP(ip))
  ) {
    return 'unknown';
  }
  return visitor;
}

export function birthdayAccess(
  limit = Number(process.env.BIRTHDAY_RATE_LIMIT ?? 15),
  globalLimit = Number(process.env.BIRTHDAY_GLOBAL_RATE_LIMIT ?? 60),
  renderEdge = process.env.RENDER === 'true' &&
    process.env.RENDER_SERVICE_TYPE === 'web' &&
    process.env.BIRTHDAY_RENDER_EDGE === 'true',
): RequestHandler {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error('BIRTHDAY_RATE_LIMIT must be a positive integer');
  }
  if (!Number.isSafeInteger(globalLimit) || globalLimit < 1) {
    throw new Error('BIRTHDAY_GLOBAL_RATE_LIMIT must be a positive integer');
  }
  const counts = new Map<string, number>();
  let accepted = 0;
  let resetAt = 0;
  return (request, response, next) => {
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (['/date', '/date/', '/date/index.html'].includes(request.path))
        return response.redirect(308, '/');
      if (publicPaths.has(request.path)) return next();
    }
    if (
      request.method !== 'POST' ||
      (request.path !== '/api/maramataka/date' &&
        request.path !== '/api/maramataka/birthday')
    ) {
      response.sendStatus(404);
      return;
    }

    const now = Date.now();
    if (now >= resetAt) {
      counts.clear();
      accepted = 0;
      resetAt = now + 60_000;
    }
    const ip = renderEdge ? renderVisitor(request) : (request.ip ?? 'unknown');
    const count = counts.get(ip) ?? 0;
    if (
      accepted >= globalLimit ||
      count >= limit ||
      (!count && counts.size >= 10000)
    ) {
      response.setHeader('Retry-After', Math.ceil((resetAt - now) / 1000));
      response.status(429).json({ message: 'Please try again in a minute.' });
      return;
    }
    accepted++;
    counts.set(ip, count + 1);
    next();
  };
}
