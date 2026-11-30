import Cookie from '@fastify/cookie';
import * as cheerio from 'cheerio';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { db, op, schema } from '@app/drizzle';
import { emptyAuth } from '@app/lib/auth/index.ts';
import { cookiesPluginOption } from '@app/lib/auth/session.ts';
import config from '@app/lib/config.ts';
import { LegacyDefaultScope, parseScopeColumn } from '@app/lib/scope.ts';
import { createTestServer } from '@app/tests/utils.ts';

import { setup } from './index.ts';

const testUserID = 987004;

async function deleteTestTokens() {
  await db
    .delete(schema.chiiAccessToken)
    .where(op.eq(schema.chiiAccessToken.userID, testUserID.toString()));
}

async function createApp() {
  const app = createTestServer({
    auth: {
      ...emptyAuth(),
      login: true,
      userID: testUserID,
    },
  });
  await app.register(Cookie, {
    secret: Buffer.from(config.cookie_secret_token, 'hex'),
    hook: 'preHandler',
    parseOptions: cookiesPluginOption,
  });
  await app.register(setup);
  return app;
}

interface ICsrf {
  csrfToken: string;
  cookie: string;
}

async function fetchCsrf(app: Awaited<ReturnType<typeof createApp>>): Promise<ICsrf> {
  const page = await app.inject({ method: 'GET', url: '/access-token/create' });
  expect(page.statusCode).toBe(200);

  const $ = cheerio.load(page.body);
  const csrfToken = $('input[name="csrf_token"]').val();

  const cookie = page.cookies.find((c) => c.name === 'csrf-secret');
  if (typeof csrfToken !== 'string' || !cookie) {
    throw new Error('create page did not issue a CSRF token');
  }

  return { csrfToken, cookie: `csrf-secret=${cookie.value}` };
}

async function findToken(accessToken: string) {
  const [row] = await db
    .select()
    .from(schema.chiiAccessToken)
    .where(
      op.and(
        op.eq(schema.chiiAccessToken.userID, testUserID.toString()),
        op.eq(schema.chiiAccessToken.accessToken, accessToken),
      ),
    )
    .limit(1);
  return row;
}

async function countTokens() {
  const rows = await db
    .select({ id: schema.chiiAccessToken.id })
    .from(schema.chiiAccessToken)
    .where(op.eq(schema.chiiAccessToken.userID, testUserID.toString()));
  return rows.length;
}

function createToken(
  app: Awaited<ReturnType<typeof createApp>>,
  csrf: ICsrf,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method: 'POST',
    url: '/access-tokens',
    headers: {
      cookie: csrf.cookie,
      'sec-fetch-site': 'same-origin',
      ...headers,
    },
    body: {
      name: 'test token',
      days: 1,
      csrf_token: csrf.csrfToken,
      ...body,
    },
  });
}

describe('demo tokens', () => {
  beforeEach(deleteTestTokens);
  afterEach(deleteTestTokens);

  test('should create and delete access token', async () => {
    const app = await createApp();
    const csrf = await fetchCsrf(app);

    const created = await createToken(app, csrf, {});
    expect(created.statusCode).toBe(200);
    expect(created.headers['cache-control']).toBe('no-store');

    const token = created.json();
    const tokenRow = await findToken(token);
    if (!tokenRow) {
      throw new Error('missing token row');
    }

    const deleted = await app.inject({
      method: 'delete',
      url: '/access-tokens',
      body: {
        id: tokenRow.id,
      },
    });

    expect(deleted.statusCode).toBe(200);
    const [expired] = await db
      .select()
      .from(schema.chiiAccessToken)
      .where(op.eq(schema.chiiAccessToken.id, tokenRow.id))
      .limit(1);
    expect(expired?.expiredAt.getTime()).toBeLessThan(tokenRow.expiredAt.getTime());
  });

  test('create page lists scopes and checks the legacy defaults', async () => {
    const app = await createApp();

    const page = await app.inject({ method: 'GET', url: '/access-token/create' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');

    const $ = cheerio.load(page.body);
    const scopeInputs = $('input[name="scope"]');
    expect(scopeInputs).toHaveLength(14);

    for (const name of Object.keys(LegacyDefaultScope())) {
      expect($(`input[name="scope"][value="${name}"]`).is(':checked')).toBe(true);
    }
    expect($('input[name="scope"][value="write:wiki"]').is(':checked')).toBe(false);
  });

  test('stores the selected scopes', async () => {
    const app = await createApp();
    const csrf = await fetchCsrf(app);

    const created = await createToken(app, csrf, {
      scope: ['read:collection', 'write:wiki', 'read:collection'],
    });
    expect(created.statusCode).toBe(200);

    const row = await findToken(created.json());
    if (!row) {
      throw new Error('missing token row');
    }
    expect(row.scope).toBe('{"read:collection":true,"write:wiki":true}');
    expect(parseScopeColumn(row.scope)).toEqual(['read:collection', 'write:wiki']);
  });

  test('falls back to the legacy scope set when scope is omitted', async () => {
    const app = await createApp();
    const csrf = await fetchCsrf(app);

    const created = await createToken(app, csrf, {});
    expect(created.statusCode).toBe(200);

    const row = await findToken(created.json());
    expect(parseScopeColumn(row?.scope)).toEqual(Object.keys(LegacyDefaultScope()));
  });

  test('stores an explicit empty scope set', async () => {
    const app = await createApp();
    const csrf = await fetchCsrf(app);

    const created = await createToken(app, csrf, { scope: [] });
    expect(created.statusCode).toBe(200);

    const row = await findToken(created.json());
    expect(row?.scope).toBe('{}');
    expect(parseScopeColumn(row?.scope)).toEqual([]);
  });

  test('rejects unknown scopes', async () => {
    const app = await createApp();
    const csrf = await fetchCsrf(app);

    const created = await createToken(app, csrf, { scope: ['write:unknown'] });
    expect(created.statusCode).toBe(400);
    expect(await countTokens()).toBe(0);
  });

  test('rejects requests without a valid CSRF token', async () => {
    const app = await createApp();
    const csrf = await fetchCsrf(app);

    const missing = await app.inject({
      method: 'POST',
      url: '/access-tokens',
      headers: { cookie: csrf.cookie, 'sec-fetch-site': 'same-origin' },
      body: { name: 'test token', days: 1 },
    });
    expect(missing.statusCode).toBe(400);

    const forged = await createToken(app, csrf, { csrf_token: 'forged' });
    expect(forged.statusCode).toBe(400);

    expect(await countTokens()).toBe(0);
  });

  test('rejects cross-site requests', async () => {
    const app = await createApp();
    const csrf = await fetchCsrf(app);

    const created = await createToken(app, csrf, {}, { 'sec-fetch-site': 'cross-site' });
    expect(created.statusCode).toBe(403);
    expect(await countTokens()).toBe(0);
  });
});
