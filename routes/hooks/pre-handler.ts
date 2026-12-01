/* eslint-disable @typescript-eslint/require-await */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import * as authCode from '@app/lib/auth/authcode.ts';
import type { IAuth } from '@app/lib/auth/index.ts';
import * as auth from '@app/lib/auth/index.ts';
import {
  emptyAuth,
  MissingScopeError,
  NeedLoginError,
  NotAllowedError,
} from '@app/lib/auth/index.ts';
import * as session from '@app/lib/auth/session.ts';
import { CookieKey, LegacyCookieKey } from '@app/lib/auth/session.ts';
import config from '@app/lib/config.ts';
import { CaptchaError } from '@app/lib/error';
import { Security } from '@app/lib/openapi/index.ts';
import { hasScope } from '@app/lib/scope.ts';
import { turnstile } from '@app/lib/services/turnstile';
import * as res from '@app/lib/types/res.ts';
import { md5 } from '@app/lib/utils/index.ts';

export const requireLogin = (s: string) => async (req: { auth: IAuth }) => {
  if (!req.auth.login) {
    throw new NeedLoginError(s);
  }
};

export function requirePermission(s: string, allowed: (auth: IAuth) => boolean | undefined) {
  return async ({ auth }: { auth: IAuth }) => {
    if (!allowed(auth)) {
      throw new NotAllowedError(s);
    }
  };
}

export function requireScope(scope: string) {
  return async ({ auth }: { auth: IAuth }) => {
    if (!auth.login) {
      throw new NeedLoginError(scope);
    }

    if (!hasScope(auth.scope, scope)) {
      throw new MissingScopeError(scope);
    }
  };
}

/**
 * 从路由 `security` 声明中提取 OAuth2 scope，自动补齐 `requireScope` preHandler 与 403 `MISSING_SCOPE` 示例，避免
 * scope 在 `security` 和 `requireScope` 里各写一遍。
 */
export function addScopeHooks(app: FastifyInstance) {
  app.addHook('onRoute', (routeOptions) => {
    const scopes = routeOptions.schema?.security
      ?.map((requirement) => requirement[Security.OAuth2])
      .find((scopes) => scopes && scopes.length > 0);
    const requiredScopes = scopes ?? [];
    const [firstScope] = requiredScopes;
    if (!firstScope) {
      return;
    }

    const preHandler = routeOptions.preHandler
      ? Array.isArray(routeOptions.preHandler)
        ? routeOptions.preHandler
        : [routeOptions.preHandler]
      : [];
    routeOptions.preHandler = [
      ...preHandler,
      ...requiredScopes.map((scope) => requireScope(scope)),
    ];

    const schema = (routeOptions.schema ??= {});
    const response = (schema.response ??= {}) as Record<number, unknown>;
    const missingScope = res.errorResponses(new MissingScopeError(firstScope))[403];
    const existing = response[403];
    if (existing && typeof existing === 'object') {
      const existingExamples = (existing as { 'x-examples'?: Record<string, unknown> })[
        'x-examples'
      ];
      response[403] = {
        ...existing,
        'x-examples': {
          ...(missingScope as { 'x-examples'?: Record<string, unknown> })['x-examples'],
          ...existingExamples,
        },
      };
    } else {
      response[403] = missingScope;
    }
  });
}

async function turnstileTokenMiddleware({ body }: { body: { turnstileToken: string } }) {
  if (!(await turnstile.verify(body.turnstileToken))) {
    throw new CaptchaError();
  }
}

export function requireTurnstileToken() {
  return turnstileTokenMiddleware;
}

async function legacySessionAuth(req: FastifyRequest): Promise<boolean> {
  const ua = req.headers['user-agent'];
  if (!ua) {
    return false;
  }

  const sessionRaw = req.cookies[LegacyCookieKey];
  if (!sessionRaw) {
    return false;
  }

  const s = authCode.decode(sessionRaw, md5(config.php_session_secret_key + ua));

  const [passwordCrypt, userIDRaw] = s.split('\t', 2);
  if (!userIDRaw || !passwordCrypt) {
    return false;
  }

  const userID = Number(userIDRaw);
  if (Number.isNaN(userID) || !Number.isSafeInteger(userID)) {
    return false;
  }

  const password = await auth.fetchPasswordCrypt(userID);
  if (!password) {
    return false;
  }

  if (password === passwordCrypt) {
    req.auth = await auth.byUserID(userID);
    req.requestContext.set('user', req.auth.userID);
    return true;
  }

  return false;
}

export async function sessionAuth(req: FastifyRequest, res: FastifyReply) {
  if (await legacySessionAuth(req)) {
    return;
  }

  const newSessionValue = req.cookies[session.CookieKey];

  if (!newSessionValue) {
    req.auth = emptyAuth();
    return;
  }

  const a = await session.get(newSessionValue);
  if (!a) {
    void res.clearCookie(CookieKey);
    req.auth = emptyAuth();
    return;
  }

  req.auth = a;
  req.requestContext.set('user', a.userID);
}

export async function Auth(req: FastifyRequest, res: FastifyReply) {
  if (await accessTokenAuth(req)) {
    return;
  }
  await sessionAuth(req, res);
}

export async function accessTokenAuth(req: FastifyRequest): Promise<boolean> {
  const token = req.headers.authorization;
  if (!token) {
    return false;
  }
  const a = await auth.byHeader(token);
  if (a) {
    req.auth = a;
    req.requestContext.set('user', a.userID);
    return true;
  }
  return false;
}

export async function redirectIfNotLogin(req: FastifyRequest, reply: FastifyReply) {
  if (req.auth.login) {
    return;
  }

  const qs = new URLSearchParams({ backTo: req.url });
  return reply.redirect(`/demo/login?${qs.toString()}`);
}
