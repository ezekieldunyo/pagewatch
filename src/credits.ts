import type { Redis } from 'ioredis';

export type CreditStatus = {
  /** UTC day the counter covers, `YYYY-MM-DD`. */
  date: string;
  used: number;
  budget: number;
  remaining: number;
};

/**
 * Daily Context.dev credit counter in Redis (one key per UTC day, expires after
 * two days). The worker records what each fetch actually cost; the scheduler
 * stops queuing when the day's budget is spent.
 */
export class CreditLedger {
  constructor(
    private readonly redis: Redis,
    readonly dailyBudget: number,
    private readonly opts: { keyPrefix?: string; now?: () => Date } = {},
  ) {}

  private today(): string {
    return (this.opts.now?.() ?? new Date()).toISOString().slice(0, 10);
  }

  private key(date: string): string {
    return `${this.opts.keyPrefix ?? 'pagewatch:credits:'}${date}`;
  }

  /** Add credits spent today. */
  async record(credits: number): Promise<void> {
    if (credits <= 0) return;
    const key = this.key(this.today());
    await this.redis
      .multi()
      .incrby(key, credits)
      .expire(key, 2 * 24 * 3600)
      .exec();
  }

  async status(): Promise<CreditStatus> {
    const date = this.today();
    const used = Number((await this.redis.get(this.key(date))) ?? 0);
    return {
      date,
      used,
      budget: this.dailyBudget,
      remaining: Math.max(0, this.dailyBudget - used),
    };
  }
}
