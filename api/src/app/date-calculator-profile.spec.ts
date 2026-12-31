import type { Request, Response } from 'express';
import {
  birthdayAccess,
  birthdayCacheProfile,
} from './date-calculator-profile';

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

  const endpoint = '/api/maramataka/date';
  function client(middleware = birthdayAccess(1)) {
    return (
      method: string,
      path: string,
      ip = '127.0.0.1',
      headers: Record<string, string> = {},
    ) => {
      const response = {
        redirect: jest.fn(),
        sendStatus: jest.fn(),
        setHeader: jest.fn(),
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      };
      const next = jest.fn();
      middleware(
        { method, path, ip, get: (key: string) => headers[key] } as Request,
        response as unknown as Response,
        next,
      );
      return { ...response, next };
    };
  }

  it('restricts both the route and the method', () => {
    const send = client();
    expect(send('GET', '/date/').redirect).toHaveBeenCalledWith(308, '/');
    for (const path of [
      '/',
      '/date.js',
      '/date.css',
      '/date/date.js',
      '/date/date.css',
      '/api/health/ready',
      '/api/locations',
    ]) {
      expect(send('GET', path).next).toHaveBeenCalled();
    }
    for (const path of [
      endpoint,
      '/api/openapi.json',
      '/api/maramataka/year',
      '/date/other',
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
  it('admits 15 per IP and 60 in total, without counting rejected requests', () => {
    jest.useFakeTimers();
    try {
      const send = client(birthdayAccess());
      for (let i = 1; i <= 4; i++) {
        const ip = '192.0.2.' + i;
        for (let n = 0; n < 15; n++)
          expect(send('POST', endpoint, ip).next).toHaveBeenCalled();
        expect(send('POST', endpoint, ip).status).toHaveBeenCalledWith(429);
      }
      jest.advanceTimersByTime(12500);
      expect(send('POST', endpoint).setHeader).toHaveBeenCalledWith(
        'Retry-After',
        48,
      );
      expect(send('GET', '/api/health/ready').next).toHaveBeenCalled();
      jest.advanceTimersByTime(47500);
      expect(send('POST', endpoint, '192.0.2.1').next).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('matches the Render edge suffix and shares a fallback for ambiguous requests', () => {
    const send = client(birthdayAccess(1, 60, true));
    const submit = (
      ip: string,
      chain = ip + ', 192.0.2.2, 192.0.2.3',
      ray = 'test',
    ) =>
      send('POST', endpoint, '127.0.0.1', {
        'cf-connecting-ip': ip,
        'cf-ray': ray,
        'x-forwarded-for': chain,
      });
    expect(submit('192.0.2.1').next).toHaveBeenCalled();
    expect(
      submit('192.0.2.1', '192.0.2.9, 192.0.2.1, 192.0.2.2, 192.0.2.3').status,
    ).toHaveBeenCalledWith(429);
    expect(submit('2001:db8::1').next).toHaveBeenCalled();
    expect(submit('', '').next).toHaveBeenCalled();
    expect(submit('invalid').status).toHaveBeenCalledWith(429);
    expect(
      submit('192.0.2.4', '192.0.2.5, 192.0.2.2, 192.0.2.3').status,
    ).toHaveBeenCalledWith(429);
    expect(submit('192.0.2.6', undefined, '').status).toHaveBeenCalledWith(429);
  });

  it('rejects invalid rate limits', () => {
    expect(() => birthdayAccess(1, 0)).toThrow('BIRTHDAY_GLOBAL_RATE_LIMIT');
    expect(() => birthdayAccess(NaN)).toThrow('BIRTHDAY_RATE_LIMIT');
  });
});
