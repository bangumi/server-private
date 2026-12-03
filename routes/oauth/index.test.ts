import fastifyCookie from '@fastify/cookie';
import formBody from '@fastify/formbody';
import * as cheerio from 'cheerio';
import { describe, expect, test } from 'vitest';

import { db, op, schema } from '@app/drizzle';
import { EpochDefaultScope, ScopeDescription, scopeMessage } from '@app/lib/scope.ts';
import { fetchUserX } from '@app/lib/user/utils.ts';
import { userOauthRoutes } from '@app/routes/oauth/index.ts';
import { createTestServer } from '@app/tests/utils.ts';

const createApp = async () => {
  const app = createTestServer({
    auth: { login: true, userID: 4 },
  });
  app.addHook('preHandler', async function (req, reply) {
    if (!req.auth.login) {
      return;
    }

    const user = await fetchUserX(req.auth.userID);
    reply.locals = { user };
  });

  await app.register(formBody);
  await app.register(fastifyCookie, { secret: 'hello world' });
  await app.register(userOauthRoutes);

  return app;
};

describe('oauth authorization navigation', () => {
  test('rejects fetch and iframe requests before authentication and validation', async () => {
    const app = createTestServer();
    await app.register(userOauthRoutes);

    for (const method of ['GET', 'POST'] as const) {
      for (const headers of [
        { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', 'sec-fetch-site': 'same-origin' },
        { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' },
        { 'sec-fetch-mode': 'same-origin' },
        { 'sec-fetch-dest': 'empty' },
      ]) {
        const response = await app.inject({ method, url: '/authorize', headers });
        expect(response.statusCode).toBe(403);
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.headers['content-security-policy']).toBe("frame-ancestors 'none'");
      }
    }

    await app.close();
  });

  test('preserves the login redirect for cross-site navigation and older clients', async () => {
    const app = createTestServer();
    await app.register(userOauthRoutes);

    for (const headers of [
      {
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
        'sec-fetch-site': 'cross-site',
      },
      {},
    ]) {
      const response = await app.inject({
        url: '/authorize',
        query: { client_id: 'bgmabcdefg', response_type: 'code' },
        headers,
      });
      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toMatch(/^\/login\?/);
      expect(response.headers['cache-control']).toBe('no-store');
    }

    await app.close();
  });
});

describe('oauth', () => {
  const clientID = 'bgmabcdefg';
  const redirectUri = 'bangumi://oauth/callback';
  const clientSecret = 'abcdefg';

  const setClientScope = async (scope: string | null) => {
    await db
      .update(schema.chiiOauthClients)
      .set({ scope })
      .where(op.eq(schema.chiiOauthClients.clientID, clientID));
  };

  const authorizeAndExchangeToken = async (
    app: Awaited<ReturnType<typeof createApp>>,
    scopeColumn: string | null,
  ): Promise<{ html: string; scope: string | undefined }> => {
    await setClientScope(scopeColumn);

    const authorizePage = await app.inject({
      url: '/authorize',
      headers: {
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
        'sec-fetch-site': 'cross-site',
      },
      query: {
        client_id: clientID,
        response_type: 'code',
        redirect_uri: redirectUri,
        state: '233',
        scope: 'write:wiki',
      },
    });
    expect(authorizePage.statusCode).toBe(200);

    const $ = cheerio.load(authorizePage.body);
    const csrfToken = $('input[name="csrf_token"]').val() as string;

    const authorized = await app.inject({
      url: '/authorize',
      method: 'post',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: `csrf-secret=${authorizePage.cookies.find((c) => c.name === 'csrf-secret')?.value}`,
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
        'sec-fetch-site': 'same-origin',
      },
      payload: new URLSearchParams({
        client_id: clientID,
        csrf_token: csrfToken,
        redirect_uri: redirectUri,
        scope: 'write:wiki',
      }).toString(),
    });
    expect(authorized.statusCode).toBe(302);

    const code = new URL(authorized.headers.location!).searchParams.get('code')!;

    const token = await app.inject({
      url: '/access_token',
      method: 'post',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientID,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
      }).toString(),
    });
    expect(token.statusCode).toBe(200);

    return { html: authorizePage.body, scope: token.json<{ scope?: string }>().scope };
  };

  test.each([
    {
      name: 'legacy client',
      column: null,
      expected: Object.keys(EpochDefaultScope()),
    },
    {
      name: 'explicit client scope',
      column: '["read:collection","write:collection"]',
      expected: ['read:collection', 'write:collection'],
    },
    {
      name: 'empty client scope',
      column: '[]',
      expected: [],
    },
  ])('authorize uses $name', async ({ column, expected }) => {
    const app = await createApp();
    const { html, scope } = await authorizeAndExchangeToken(app, column);

    expect(scope).toBe(expected.join(' '));
    expect(html).not.toContain(ScopeDescription['write:wiki']);
    expect(html).not.toContain('name="scope"');
    for (const [, description] of scopeMessage(expected)) {
      expect(html).toContain(description);
    }

    await app.close();
  });

  test('should return 200', async () => {
    const app = await createApp();

    const res = await app.inject({
      url: '/authorize',
      headers: {
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
        'sec-fetch-site': 'cross-site',
      },
      query: {
        client_id: clientID,
        response_type: 'code',
        redirect_uri: redirectUri,
        state: '233',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatchInlineSnapshot(`"text/html; charset=utf-8"`);

    const $ = cheerio.load(res.body);
    const csrfToken = $('input[name="csrf_token"]').val() as string;

    const res2 = await app.inject({
      url: '/authorize',
      method: 'post',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: `csrf-secret=${res.cookies.find((c) => c.name === 'csrf-secret')?.value}`,
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
        'sec-fetch-site': 'same-origin',
      },
      payload: new URLSearchParams({
        client_id: 'bgmabcdefg',
        csrf_token: csrfToken,
        redirect_uri: 'bangumi://oauth/callback',
      }).toString(),
    });

    expect(res2.body).toMatchInlineSnapshot(`""`);
    expect(res2.statusCode).toBe(302);
    const u = new URL(res2.headers.location!);
    expect(u.protocol).toMatchInlineSnapshot(`"bangumi:"`);
    expect(u.hostname).toMatchInlineSnapshot(`"oauth"`);
    expect(u.pathname).toMatchInlineSnapshot(`"/callback"`);
    expect(u.searchParams.get('state')).toMatchInlineSnapshot(`null`);

    const code = u.searchParams.get('code')!;

    const fetch_token = await app.inject({
      url: '/access_token',
      method: 'post',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'sec-fetch-mode': 'cors',
        'sec-fetch-dest': 'empty',
      },
      payload: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientID,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
      }).toString(),
    });

    expect(fetch_token.statusCode).toBe(200);

    const data: { access_token: string; refresh_token: string } = fetch_token.json();
    expect(data).toMatchObject({
      access_token: expect.any(String),
      expires_in: expect.any(Number),
      refresh_token: expect.any(String),
      token_type: 'Bearer',
      user_id: expect.any(String),
    });

    const tokens = await db
      .select()
      .from(schema.chiiAccessToken)
      .where(
        op.and(
          op.eq(schema.chiiAccessToken.accessToken, data.access_token),
          op.gt(schema.chiiAccessToken.expiredAt, new Date()),
        ),
      );
    expect(tokens.length).toBe(1);

    const refreshTokens = await db
      .select()
      .from(schema.chiiOAuthRefreshToken)
      .where(
        op.and(
          op.eq(schema.chiiOAuthRefreshToken.refreshToken, data.refresh_token),
          op.gt(schema.chiiOAuthRefreshToken.expiredAt, new Date()),
        ),
      );

    expect(refreshTokens.length).toBe(1);

    const refreshTokenResult = await app.inject({
      url: '/access_token',
      method: 'post',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientID,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        refresh_token: data.refresh_token,
      }).toString(),
    });

    expect(refreshTokenResult.json()).toMatchObject({
      access_token: expect.any(String),
      expires_in: expect.any(Number),
      refresh_token: expect.any(String),
      token_type: 'Bearer',
      user_id: expect.any(String),
    });
    expect(refreshTokenResult.statusCode).toBe(200);

    await expect(
      db
        .select()
        .from(schema.chiiAccessToken)
        .where(
          op.and(
            op.eq(
              schema.chiiAccessToken.accessToken,
              refreshTokenResult.json().access_token as string,
            ),
            op.gt(schema.chiiAccessToken.expiredAt, new Date()),
          ),
        ),
    ).resolves.toHaveLength(1);
  });
});
