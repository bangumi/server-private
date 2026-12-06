import { afterEach, describe, expect, test, vi } from 'vitest';

import { db, op, schema } from '@app/drizzle';
import redis from '@app/lib/redis.ts';

import { getGlobalCacheKey, TIMELINE_LIST_CACHE_LIMIT, TIMELINE_LIST_CACHE_TTL } from './cache.ts';
import { getTimelineInbox } from './inbox.ts';
import { getTimelineUser } from './user.ts';

const testUserID = 287622;
const globalCacheKey = getGlobalCacheKey();

async function fetchGlobalIDs(limit: number, until?: number): Promise<number[]> {
  const data = await db
    .select({ id: schema.chiiTimeline.id })
    .from(schema.chiiTimeline)
    .where(until === undefined ? undefined : op.lt(schema.chiiTimeline.id, until))
    .orderBy(op.desc(schema.chiiTimeline.id))
    .limit(limit);
  return data.map((d) => d.id);
}

async function fetchUserIDs(limit: number): Promise<number[]> {
  const data = await db
    .select({ id: schema.chiiTimeline.id })
    .from(schema.chiiTimeline)
    .where(op.eq(schema.chiiTimeline.uid, testUserID))
    .orderBy(op.desc(schema.chiiTimeline.id))
    .limit(limit);
  return data.map((d) => d.id);
}

afterEach(async () => {
  vi.restoreAllMocks();
  await redis.del(globalCacheKey);
});

describe('timeline list cache', () => {
  test('should backfill only the global timeline from MySQL and serve cached IDs by limit', async () => {
    await redis.del(globalCacheKey);
    const expected = await fetchGlobalIDs(TIMELINE_LIST_CACHE_LIMIT);

    expect(await getTimelineInbox(0, 5)).toEqual(expected.slice(0, 5));
    expect(JSON.parse((await redis.get(globalCacheKey)) ?? 'null')).toEqual(expected);
    expect(await redis.ttl(globalCacheKey)).toBeGreaterThan(0);
    expect(await redis.ttl(globalCacheKey)).toBeLessThanOrEqual(TIMELINE_LIST_CACHE_TTL);

    await redis.set(globalCacheKey, JSON.stringify([999_999_999, 123]));
    expect(await getTimelineInbox(0, 1)).toEqual([999_999_999]);
    expect(await getTimelineInbox(0, 5)).toEqual([999_999_999, 123]);
  });

  test('should fall back to MySQL when Redis is unavailable', async () => {
    const expected = await fetchGlobalIDs(5);
    vi.spyOn(redis, 'get').mockRejectedValueOnce(new Error('redis unavailable'));
    vi.spyOn(redis, 'setex').mockRejectedValueOnce(new Error('redis unavailable'));

    expect(await getTimelineInbox(0, 5)).toEqual(expected);
  });

  test('should bypass the global cache for cursor pagination', async () => {
    const until = Number.MAX_SAFE_INTEGER;
    const expected = await fetchGlobalIDs(5, until);
    await redis.set(globalCacheKey, JSON.stringify([999_999_999]));

    expect(await getTimelineInbox(0, 5, until)).toEqual(expected);
    expect(JSON.parse((await redis.get(globalCacheKey)) ?? 'null')).toEqual([999_999_999]);
  });

  test('should always query the friends timeline from MySQL', async () => {
    const getSpy = vi.spyOn(redis, 'get');
    const setexSpy = vi.spyOn(redis, 'setex');
    const friendIDs = await db
      .select({ fid: schema.chiiFriends.fid })
      .from(schema.chiiFriends)
      .where(op.eq(schema.chiiFriends.uid, testUserID))
      .then((data) => data.map((d) => d.fid));
    expect(friendIDs.length).toBeGreaterThan(0);
    friendIDs.push(testUserID);
    const expected = await db
      .select({ id: schema.chiiTimeline.id })
      .from(schema.chiiTimeline)
      .where(op.inArray(schema.chiiTimeline.uid, friendIDs))
      .orderBy(op.desc(schema.chiiTimeline.id))
      .limit(5)
      .then((data) => data.map((d) => d.id));

    expect(await getTimelineInbox(testUserID, 5)).toEqual(expected);
    expect(getSpy).not.toHaveBeenCalled();
    expect(setexSpy).not.toHaveBeenCalled();
  });

  test('should always query the user timeline from MySQL', async () => {
    const getSpy = vi.spyOn(redis, 'get');
    const setexSpy = vi.spyOn(redis, 'setex');
    const expected = await fetchUserIDs(5);

    expect(await getTimelineUser(testUserID, 5)).toEqual(expected);
    expect(getSpy).not.toHaveBeenCalled();
    expect(setexSpy).not.toHaveBeenCalled();
  });
});
