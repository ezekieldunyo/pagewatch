import type { Redis } from 'ioredis';

/**
 * Per-hostname concurrency limit, shared by every worker process through Redis.
 *
 * Each running job holds a lease: a member of a sorted set keyed by hostname,
 * scored by its expiry time. Expired leases are dropped before counting, so a
 * worker that crashes mid-job can't block a host forever.
 */
const ACQUIRE = `
local key, now, ttl, limit, member = KEYS[1], tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
if redis.call('ZSCORE', key, member) or redis.call('ZCARD', key) < limit then
  redis.call('ZADD', key, now + ttl, member)
  redis.call('PEXPIRE', key, ttl)
  return 1
end
return 0
`;

export type HostLimiterOptions = {
  /** Max concurrent jobs per hostname. */
  perHost: number;
  /** Lease lifetime. Must be longer than the slowest job (client timeout 30s, plus one retry). */
  leaseMs?: number;
  keyPrefix?: string;
  now?: () => number;
};

export class HostLimiter {
  private readonly leaseMs: number;
  private readonly keyPrefix: string;
  private readonly now: () => number;

  constructor(
    private readonly redis: Redis,
    private readonly opts: HostLimiterOptions,
  ) {
    this.leaseMs = opts.leaseMs ?? 120_000;
    this.keyPrefix = opts.keyPrefix ?? 'pagewatch:host:';
    this.now = opts.now ?? Date.now;
  }

  private key(hostname: string): string {
    return this.keyPrefix + hostname.toLowerCase();
  }

  /** Try to take a slot for `hostname`. Returns false if the host is at its limit. */
  async acquire(hostname: string, holder: string): Promise<boolean> {
    const got = await this.redis.eval(
      ACQUIRE,
      1,
      this.key(hostname),
      this.now(),
      this.leaseMs,
      this.opts.perHost,
      holder,
    );
    return got === 1;
  }

  async release(hostname: string, holder: string): Promise<void> {
    await this.redis.zrem(this.key(hostname), holder);
  }
}
