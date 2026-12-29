import express from 'express';
import { configureTrustProxy } from './trust-proxy';

describe('proxy trust for client IPs', () => {
  function trust(setting?: string) {
    const server = express();
    configureTrustProxy(server, setting);
    return server.get('trust proxy fn') as (ip: string, hop: number) => boolean;
  }

  it('trusts exactly the configured number of hops', () => {
    const one = trust('1');
    expect(one('10.0.0.1', 0)).toBe(true);
    expect(one('192.0.2.1', 1)).toBe(false);
    expect(trust(' 2 ')('10.0.0.2', 1)).toBe(true);
  });

  it('ignores forwarding by default or at zero hops', () => {
    expect(trust()('10.0.0.1', 0)).toBe(false);
    expect(trust('0')('10.0.0.1', 0)).toBe(false);
  });

  it('preserves named ranges and subnet lists', () => {
    const allowed = trust('loopback, 10.0.0.0/24');
    expect(allowed('127.0.0.1', 0)).toBe(true);
    expect(allowed('10.0.0.1', 0)).toBe(true);
    expect(allowed('192.0.2.1', 0)).toBe(false);
  });
});
