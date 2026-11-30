import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { db, op, schema } from '@app/drizzle';
import * as session from '@app/lib/auth/session.ts';
import redis from '@app/lib/redis.ts';
import { createServer } from '@app/lib/server.ts';

const app = await createServer();

const fixtureUserID = 382_951;

describe('login', { timeout: 30_000 }, () => {
  beforeEach(async () => {
    await redis.flushdb('SYNC');
    await db.delete(schema.chiiOsWebSessions);
  });

  afterEach(async () => {
    await redis.flushdb('SYNC');
    await db.delete(schema.chiiOsWebSessions);
  });

  test('should failed on too many requests', async () => {
    const opt = {
      method: 'post',
      url: '/p1/login',
      payload: { email: 'ee', password: 'eepp', turnstileToken: 'fake-response' },
    } as const;

    const login = () => app.inject(opt);

    const all = await Promise.all(Array.from({ length: 20 }, () => login()));

    const res = await login();

    expect(all.filter((x) => x.statusCode === 429)).not.toHaveLength(0);

    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchSnapshot();
  });

  test('should login', async () => {
    const res = await app.inject({
      method: 'post',
      url: '/p1/login',
      payload: {
        email: 'treeholechan@gmail.com',
        password: 'lovemeplease',
        turnstileToken: 'fake-response',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.cookies.filter((x) => x.name === session.CookieKey)).toHaveLength(1);
    expect(res.json()).toMatchSnapshot();
  });

  test('should reject login when password reset is forced', async () => {
    await db
      .update(schema.chiiUserFields)
      .set({ resetPasswordForce: 1 })
      .where(op.eq(schema.chiiUserFields.uid, fixtureUserID));

    try {
      const res = await app.inject({
        method: 'post',
        url: '/p1/login',
        payload: {
          email: 'treeholechan@gmail.com',
          password: 'lovemeplease',
          turnstileToken: 'fake-response',
        },
      });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'RESET_PASSWORD_REQUIRED' });
      expect(res.cookies.filter((x) => x.name === session.CookieKey)).toHaveLength(0);
    } finally {
      await db
        .update(schema.chiiUserFields)
        .set({ resetPasswordForce: 0 })
        .where(op.eq(schema.chiiUserFields.uid, fixtureUserID));
    }
  });
});
