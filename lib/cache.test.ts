import { expect, test } from 'vitest';

import { cacheSetMany } from '@app/lib/cache.ts';
import redis from '@app/lib/redis.ts';

const getKey = (id: number) => `test:cacheSetMany:${id}`;

test('cacheSetMany stores each item as JSON with an expiry', async () => {
  const items = Array.from({ length: 250 }, (_, id) => ({ id, name: `item ${id}` }));
  const keys = items.map(({ id }) => getKey(id));
  try {
    await cacheSetMany(items, getKey, 60);
    expect(await redis.mget(keys)).toEqual(items.map((item) => JSON.stringify(item)));
    const ttl = await redis.ttl(getKey(249));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
  } finally {
    await redis.del(keys);
  }
});

test('cacheSetMany propagates Redis command errors', async () => {
  await expect(cacheSetMany([{ id: 1 }, { id: 2 }], getKey, 0)).rejects.toThrow(/expire time/i);
});
