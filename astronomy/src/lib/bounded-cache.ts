export interface CacheStats {
  limit: number;
  hits: number;
  misses: number;
  evictions: number;
}

export class CacheProfile {
  readonly stats: Record<string, CacheStats> = {};

  constructor(
    private readonly multiplier: number,
    private readonly scaleOnly?: string,
  ) {
    if (!Number.isInteger(multiplier) || multiplier < 1 || multiplier > 16) {
      throw new RangeError('Cache multiplier must be an integer from 1 to 16');
    }
  }

  register(name: string, capacity: number): CacheStats {
    const scale = this.scaleOnly === undefined || name === this.scaleOnly;
    return (this.stats[name] = {
      limit: scale ? capacity * this.multiplier : capacity,
      hits: 0,
      misses: 0,
      evictions: 0,
    });
  }
}

/** Evict the oldest entry on insertion, keeping cache hits allocation-free. */
export class BoundedCache<K, V> extends Map<K, V> {
  private readonly stats?: CacheStats;
  private readonly limit: number;

  constructor(capacity: number, profile?: CacheProfile, name = 'default') {
    super();
    this.stats = profile?.register(name, capacity);
    this.limit = this.stats?.limit ?? capacity;
  }

  override get(key: K): V | undefined {
    const value = super.get(key);
    if (this.stats) {
      if (value !== undefined || super.has(key)) this.stats.hits++;
      else this.stats.misses++;
    }
    return value;
  }

  override set(key: K, value: V): this {
    if (this.size >= this.limit && !this.has(key)) {
      this.delete(this.keys().next().value as K);
      if (this.stats) this.stats.evictions++;
    }
    return super.set(key, value);
  }
}
