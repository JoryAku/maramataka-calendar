import { BoundedCache, CacheProfile } from './bounded-cache';

describe('BoundedCache', () => {
  it('scales capacity and records only lookup and eviction counts', () => {
    const profile = new CacheProfile(2);
    const cache = new BoundedCache<string, number | undefined>(
      1,
      profile,
      'sample',
    );
    cache.get('a');
    cache.set('a', undefined).set('b', 1);
    cache.get('a');
    cache.set('b', 2).set('c', 3);
    cache.get('a');
    cache.delete('c');
    expect(profile.stats).toEqual({
      sample: { limit: 2, hits: 1, misses: 2, evictions: 1 },
    });
  });

  it('can isolate one capacity without disabling other counters', () => {
    const profile = new CacheProfile(8, 'target');
    const target = new BoundedCache(1, profile, 'target');
    const control = new BoundedCache(1, profile, 'control');
    for (const cache of [target, control]) cache.set(1, 1).set(2, 2);
    expect(target.size).toBe(2);
    expect(control.size).toBe(1);
    expect(profile.stats['control'].evictions).toBe(1);
  });

  it.each([0, -1, 1.5, NaN, 17])('rejects invalid multiplier %s', (value) => {
    expect(() => new CacheProfile(value)).toThrow(RangeError);
  });

  it('evicts in insertion order without losing entries on updates', () => {
    const cache = new BoundedCache<string, number>(2);
    cache.set('a', 1).set('b', 2).set('a', 3);
    expect(cache.get('a')).toBe(3);
    expect(cache.get('b')).toBe(2);
    cache.set('c', 4);
    expect([...cache.keys()]).toEqual(['b', 'c']);
  });
});
