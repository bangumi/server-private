import { request as httpRequest } from 'node:http';

import fastifySSE from '@fastify/sse';
import { DateTime } from 'luxon';
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { db, op, schema } from '@app/drizzle';
import { emptyAuth } from '@app/lib/auth/index.ts';
import { Notify, NotifyType } from '@app/lib/notify.ts';
import redis, { Subscriber } from '@app/lib/redis.ts';
import { createTestServer } from '@app/tests/utils.ts';

import { setup } from './misc.ts';

const SSE_REQUEST_TIMEOUT = 7000;

async function createSSEApp(auth = emptyAuth()) {
  const app = createTestServer({ auth });
  await app.register(fastifySSE);
  await app.register(setup);
  return app;
}

async function collectSSEBody(
  app: ReturnType<typeof createTestServer>,
  path: string,
  publish: () => Promise<void>,
): Promise<string> {
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const chunks: Buffer[] = [];

  try {
    await new Promise<void>((resolve, reject) => {
      let published = false;

      const req = httpRequest(
        `${address}${path}`,
        { headers: { accept: 'text/event-stream' } },
        (res) => {
          res.on('data', (chunk: Buffer) => {
            chunks.push(chunk);

            // 首个事件在订阅注册之后才发送，收到它再 publish 不会丢消息
            if (published || !chunk.includes('data:')) {
              return;
            }

            published = true;
            publish().catch((error: unknown) => {
              reject(error instanceof Error ? error : new Error(String(error)));
              req.destroy();
            });
          });
          res.on('end', resolve);
        },
      );

      const timer = setTimeout(() => {
        req.destroy();
      }, SSE_REQUEST_TIMEOUT);
      const cleanup = () => {
        clearTimeout(timer);
      };

      req.on('error', (error) => {
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      });
      req.on('close', () => {
        cleanup();
        resolve();
      });

      req.end();
    });
  } finally {
    await app.close();
  }

  return Buffer.concat(chunks).toString('utf8');
}

describe('notify', () => {
  beforeEach(async () => {
    await db.delete(schema.chiiNotify);
    await db.delete(schema.chiiNotifyField);
  });

  afterEach(async () => {
    await db.delete(schema.chiiNotify);
    await db.delete(schema.chiiNotifyField);
  });

  test('should list notify', async () => {
    await db.transaction(async (t) => {
      await Notify.create(t, {
        destUserID: 287622,
        sourceUserID: 382951,
        mainID: 2,
        createdAt: DateTime.now().toUnixInteger(),
        type: NotifyType.GroupTopicReply,
        title: 'tt',
        relatedID: 1,
      });
    });

    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 287622,
      },
    });

    await app.register(setup);
    const res = await app.inject({ url: '/notify' });

    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json())).toContain('data');
  });

  test('should reject listing notify without read:notify scope', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 287622,
        scope: ['write:notify'],
      },
    });

    await app.register(setup);
    const res = await app.inject({ url: '/notify' });

    expect(res.statusCode).toBe(403);
  });

  test('should clear notify', async () => {
    await db.transaction(async (t) => {
      await Notify.create(t, {
        destUserID: 287622,
        sourceUserID: 382951,
        mainID: 2,
        createdAt: DateTime.now().toUnixInteger(),
        type: NotifyType.GroupTopicReply,
        title: 'tt',
        relatedID: 1,
      });
    });

    const [notification] = await db
      .select()
      .from(schema.chiiNotify)
      .where(op.eq(schema.chiiNotify.uid, 287622))
      .limit(1);
    if (!notification) {
      throw new Error('missing notification');
    }

    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 287622,
      },
    });

    await app.register(setup);
    const res = await app.inject({
      method: 'post',
      url: '/clear-notify',
      body: { id: [notification.id] },
    });

    expect(res.statusCode).toBe(200);
    const [cleared] = await db
      .select()
      .from(schema.chiiNotify)
      .where(op.eq(schema.chiiNotify.id, notification.id))
      .limit(1);
    expect(cleared?.unread).toBe(false);
  });

  test('should reject clearing notify without write:notify scope', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 287622,
        scope: ['write:topic'],
      },
    });

    await app.register(setup);
    const res = await app.inject({
      method: 'post',
      url: '/clear-notify',
      body: {},
    });

    expect(res.statusCode).toBe(403);
  });
});

describe('notify events', () => {
  beforeAll(async () => {
    await Subscriber.psubscribe('event-user-notify-*');
  });

  test('should receive notify events', async () => {
    const app = await createSSEApp({ ...emptyAuth(), login: true, userID: 287622 });

    const body = await collectSSEBody(app, '/notify/events', async () => {
      await redis.publish('event-user-notify-287622', JSON.stringify({ new_notify: 42 }));
    });

    expect(body).toContain('event: notify');
    expect(body).toContain('"count":42');
  });

  test('should reject subscribing without login', async () => {
    const app = await createSSEApp();

    try {
      const res = await app.inject({ url: '/notify/events' });

      expect(res.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  test('should reject subscribing without read:notify scope', async () => {
    const app = await createSSEApp({
      ...emptyAuth(),
      login: true,
      userID: 287622,
      scope: ['write:notify'],
    });

    try {
      const res = await app.inject({ url: '/notify/events' });

      expect(res.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });
});
