import { DateTime, Duration } from 'luxon';
import t from 'typebox';

import { db, op, schema } from '@app/drizzle';
import { invalidateTokenCache, NotAllowedError } from '@app/lib/auth/index.ts';
import { CSRF } from '@app/lib/csrf.ts';
import { BadRequestError } from '@app/lib/error.ts';
import { LegacyDefaultScope, Scope, scopeColumnValue, ScopeDescription } from '@app/lib/scope.ts';
import { randomBase62String } from '@app/lib/utils/index.ts';
import { LimitAction } from '@app/lib/utils/rate-limit';
import { redirectIfNotLogin, requireLogin } from '@app/routes/hooks/pre-handler.ts';
import { rateLimit } from '@app/routes/hooks/rate-limit';
import { TokenType } from '@app/routes/oauth';
import type { App } from '@app/routes/type.ts';

interface TokenInfo {
  created_at: string; // RFC3339 string
  name: string;
}

const ScopeName = t.Union(Object.keys(Scope.properties).map((name) => t.Literal(name)));

export function setup(app: App) {
  const csrf = new CSRF();

  app.delete(
    '/access-tokens',
    {
      schema: {
        hide: true,
        body: t.Object({ id: t.Integer() }),
      },
      preHandler: [requireLogin('delete your token')],
    },
    async ({ auth, body }) => {
      const token = await db.query.chiiAccessToken.findFirst({
        where: op.eq(schema.chiiAccessToken.id, body.id),
      });

      if (!token) {
        throw new NotAllowedError("delete a token not belong to you or token doesn't exist");
      }

      if (token.userID !== auth.userID.toString()) {
        throw new NotAllowedError("delete a token not belong to you or token doesn't exist");
      }

      await rateLimit(LimitAction.User, auth.userID);
      await db
        .update(schema.chiiAccessToken)
        .set({ expiredAt: new Date() })
        .where(op.eq(schema.chiiAccessToken.id, body.id));

      await invalidateTokenCache(token.accessToken);
    },
  );

  app.post(
    '/access-tokens',
    {
      schema: {
        hide: true,
        body: t.Object({
          name: t.String({}),
          days: t.Integer({ minimum: 1 }),
          csrf_token: t.String({}),
          scope: t.Optional(t.Array(ScopeName)),
        }),
        response: {
          200: t.String(),
        },
      },
      preHandler: [requireLogin('create your token')],
    },
    async (req, reply) => {
      const fetchSite = req.headers['sec-fetch-site'];
      if (fetchSite && fetchSite !== 'same-origin') {
        throw new NotAllowedError('create tokens from cross-site requests');
      }

      if (!csrf.verifyToken(req.body.csrf_token, req)) {
        throw new BadRequestError('Invalid CSRF token');
      }

      const { auth, body } = req;
      await rateLimit(LimitAction.User, auth.userID);
      const token = await randomBase62String(40);
      const scopes = body.scope ? [...new Set(body.scope)] : Object.keys(LegacyDefaultScope());
      await db.insert(schema.chiiAccessToken).values({
        userID: auth.userID.toString(),
        expiredAt: DateTime.now()
          .plus(Duration.fromObject({ day: body.days }))
          .toJSDate(),
        type: TokenType.AccessToken,
        clientID: '',
        accessToken: token,
        scope: scopeColumnValue(scopes),
        info: JSON.stringify({
          name: body.name,
          created_at: new Date().toISOString(),
        } satisfies TokenInfo),
      });

      reply.header('Cache-Control', 'no-store');
      return JSON.stringify(token);
    },
  );

  app.get(
    '/access-token',
    {
      preHandler: [redirectIfNotLogin],
      schema: { hide: true },
    },
    async (req, reply) => {
      const tokens = await db
        .select()
        .from(schema.chiiAccessToken)
        .leftJoin(
          schema.chiiOauthClients,
          op.eq(schema.chiiOauthClients.clientID, schema.chiiAccessToken.clientID),
        )
        .leftJoin(schema.chiiApp, op.eq(schema.chiiApp.id, schema.chiiOauthClients.appID))
        .where(
          op.and(
            op.eq(schema.chiiAccessToken.userID, req.auth.userID.toString()),
            op.gt(schema.chiiAccessToken.expiredAt, new Date()),
          ),
        );

      const data = tokens.map(
        ({ chii_oauth_access_tokens: token, chii_oauth_clients: client, chii_apps: app }) => {
          if (token.type === TokenType.OauthToken) {
            return {
              ...token,
              createdAt: DateTime.fromJSDate(token.expiredAt)
                .plus(Duration.fromObject({ hour: -168 }))
                .toJSDate(),
              name: app?.name ?? '',
              client,
            };
          }

          const info = JSON.parse(token.info) as TokenInfo;

          return {
            ...token,
            client,
            createdAt: DateTime.fromISO(info.created_at).toJSDate(),
            name: info.name,
          };
        },
      );

      await reply.view('token/list', { tokens: data });
    },
  );

  app.get(
    '/access-token/create',
    { preHandler: [redirectIfNotLogin], schema: { hide: true } },
    async (req, reply) => {
      const csrfToken = await csrf.newToken(req, reply);
      const defaultScopes = new Set(Object.keys(LegacyDefaultScope()));
      const scopes = Object.entries(ScopeDescription).map(([name, description]) => ({
        name,
        description,
        checked: defaultScopes.has(name),
      }));

      reply.header('Cache-Control', 'no-store');
      await reply.view('token/create', { csrfToken, scopes });
    },
  );
}
