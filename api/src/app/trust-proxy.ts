import type { Express } from 'express';

export function configureTrustProxy(server: Express, setting?: string): void {
  const value = setting?.trim();
  if (!value) return;

  // Express interprets strings as addresses, not hop counts.
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    if (!Number.isSafeInteger(hops)) {
      throw new Error('TRUST_PROXY hop count is too large');
    }
    server.set('trust proxy', hops);
    return;
  }
  server.set('trust proxy', value);
}
