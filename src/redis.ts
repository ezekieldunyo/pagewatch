import { Redis } from 'ioredis';

export function createRedis(url: string): Redis {
  // Fail fast when Redis is down instead of queueing commands forever.
  return new Redis(url, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
}
