import type { Request, Response } from 'express';
import { birthdayAccess, birthdayCacheProfile } from './birthday-profile';

describe('birthday profile', () => {
  it('defaults to eight times capacity for both astronomy and calendar caches', () => {
    const profile = birthdayCacheProfile({});
    expect(profile.register('moonRise', 4096).limit).toBe(32768);
    expect(profile.register('month', 48).limit).toBe(384);
  });

  it('allows the original limits and calibration-only experiments', () => {
    const original = birthdayCacheProfile({ BIRTHDAY_CACHE_MULTIPLIER: '1' });
    expect(original.register('month', 48).limit).toBe(48);
    const scoped = birthdayCacheProfile({
      BIRTHDAY_CACHE_SCOPE: 'calibration',
    });
    expect(scoped.register('month', 48).limit).toBe(48);
    expect(
      scoped.register('annualCalibrationMarkerFirstAppearances', 512).limit,
    ).toBe(4096);
  });

  const endpoint = '/api/maramataka/birthday';
  function client() {
    const middleware = birthdayAccess(1);
    return (method: string, path: string, ip = '127.0.0.1') => {
      const response = {
        redirect: jest.fn(),
        sendStatus: jest.fn(),
        setHeader: jest.fn(),
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      };
      const next = jest.fn();
      middleware(
        { method, path, ip } as Request,
        response as unknown as Response,
        next,
      );
      return { ...response, next };
    };
  }

  it('restricts both the route and the method', () => {
    const send = client();
    expect(send('GET', '/').redirect).toHaveBeenCalledWith('/birthday/');
    for (const path of [
      '/birthday/',
      '/birthday/birthday.js',
      '/birthday/birthday.css',
      '/api/health/ready',
      '/api/locations',
    ]) {
      expect(send('GET', path).next).toHaveBeenCalled();
    }
    for (const path of [
      endpoint,
      '/api/openapi.json',
      '/api/maramataka/year',
      '/birthday/other',
    ]) {
      expect(send('GET', path).sendStatus).toHaveBeenCalledWith(404);
    }
    expect(send('POST', '/api/locations').sendStatus).toHaveBeenCalledWith(404);
  });

  it('limits only birthday submissions by client and resets after a minute', () => {
    jest.useFakeTimers();
    try {
      const send = client();
      expect(send('POST', endpoint).next).toHaveBeenCalled();
      const limited = send('POST', endpoint);
      expect(limited.status).toHaveBeenCalledWith(429);
      expect(limited.setHeader).toHaveBeenCalledWith('Retry-After', 60);
      expect(limited.next).not.toHaveBeenCalled();
      expect(send('GET', '/api/locations').next).toHaveBeenCalled();
      expect(send('POST', endpoint, '192.0.2.1').next).toHaveBeenCalled();
      jest.advanceTimersByTime(60000);
      expect(send('POST', endpoint).next).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
  it('rejects invalid rate limits', () => {
    expect(() => birthdayAccess(NaN)).toThrow('BIRTHDAY_RATE_LIMIT');
  });
});
