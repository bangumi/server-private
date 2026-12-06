import { logger } from '@app/lib/logger';
import redis from '@app/lib/redis.ts';

export const TIMELINE_EVENT_CHANNEL = 'events:tml:create';

export const TIMELINE_LIST_CACHE_TTL = 60;
export const TIMELINE_LIST_CACHE_LIMIT = 20;

export function getItemCacheKey(id: number): string {
  return `tml:v4:item:${id}`;
}

export function getGlobalCacheKey() {
  return 'tml:v4:inbox:0';
}

export async function getCachedGlobalTimelineIDs(): Promise<number[] | undefined> {
  const cacheKey = getGlobalCacheKey();
  try {
    const cached = await redis.get(cacheKey);
    if (cached === null) {
      return;
    }
    return JSON.parse(cached) as number[];
  } catch (error) {
    logger.warn({ error, cacheKey }, 'failed to read global timeline cache');
    return;
  }
}

export async function cacheGlobalTimelineIDs(ids: number[]): Promise<void> {
  const cacheKey = getGlobalCacheKey();
  try {
    await redis.setex(
      cacheKey,
      TIMELINE_LIST_CACHE_TTL,
      JSON.stringify(ids.slice(0, TIMELINE_LIST_CACHE_LIMIT)),
    );
  } catch (error) {
    logger.warn({ error, cacheKey }, 'failed to write global timeline cache');
  }
}
