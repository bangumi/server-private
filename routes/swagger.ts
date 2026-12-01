import * as fs from 'node:fs';
import * as path from 'node:path';

import type { JSONObject } from '@fastify/swagger';
import swagger from '@fastify/swagger';
import type { FastifySchema } from 'fastify';
import type { OpenAPIV3 } from 'openapi-types';

import { CookieKey } from '@app/lib/auth/session.ts';
import { projectRoot, VERSION } from '@app/lib/config.ts';
import { Security } from '@app/lib/openapi/index.ts';
import { ScopeDescription } from '@app/lib/scope.ts';
import * as res from '@app/lib/types/res.ts';
import type { App } from '@app/routes/type.ts';

const swaggerUI = fs.readFileSync(path.join(projectRoot, './static/swagger.html'));

const validChars = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_';

export function addRoute(app: App) {
  app.get('/', (req, res) => {
    if (!req.url.endsWith('/')) {
      return res.redirect(req.routeOptions.url + '/');
    }
    void res.type('text/html').send(swaggerUI);
  });

  app.get('/openapi.json', () => {
    return app.swagger();
  });

  app.addHook('onRoute', (route) => {
    if (!route.schema) {
      return;
    }

    if (route.schema.hide) {
      return;
    }

    if (!route.schema.operationId) {
      throw new Error(`missing operationId on router ${route.url}`);
    }

    for (const x of route.schema.operationId) {
      if (!validChars.includes(x)) {
        throw new Error(`invalid operationId ${route.schema.operationId} on router ${route.url}`);
      }
    }
  });
}

type transformer = <S extends FastifySchema = FastifySchema>({
  schema,
  url,
}: {
  schema: S;
  url: string;
}) => { schema: JSONObject; url: string };

const transform: transformer = ({ schema, url }) => {
  if (!schema) {
    return { schema, url };
  }

  const response = (schema.response ?? {}) as Record<number, unknown>;
  for (const [status, item] of Object.entries(response)) {
    if (!item || typeof item !== 'object') {
      continue;
    }

    const examples = (item as Record<string, unknown>)['x-examples'];
    if (!examples) {
      continue;
    }

    // OpenAPI 下 `$ref` 不能和 `x-examples` 并存，把示例移到 media type 层
    const errorSchema = { ...(item as Record<string, unknown>) };
    delete errorSchema['x-examples'];
    response[Number(status)] = {
      description: errorSchema.description ?? 'default error response type',
      content: {
        'application/json': {
          schema: errorSchema,
          examples,
        },
      },
    };
  }
  if (!response[500]) {
    response[500] = res.Ref(res.Error, {
      description: '意料之外的服务器错误',
    });
  }
  schema.response = response;
  return { schema: schema as unknown as JSONObject, url };
};

export async function addPlugin(app: App, openapi: Partial<OpenAPIV3.Document>) {
  await app.register(swagger, {
    openapi,
    transform,
    refResolver: {
      clone: true,
      buildLocalReference: (
        json: JSONObject,
        baseUri: unknown,
        /** `fragment` is the `$ref` string when the `$ref` is a relative reference. */
        fragment: string,
        /** `i` is a local counter to generate a unique key. */
        i: number,
      ): string => {
        const id = json.$id;
        if (typeof id === 'string') {
          return id;
        }
        return `def-${i}`;
      },
    },
  });
}

export async function privateAPI(app: App) {
  addRoute(app);
  await addPlugin(app, {
    info: {
      version: VERSION,
      title: 'bangumi private api',
      description:
        '关于订阅通知的 socket.io 相关的文档在 <https://github.com/bangumi/GraphQL/blob/master/docs/socket.io.md>',
    },
    components: {
      securitySchemes: {
        [Security.CookiesSession]: {
          type: 'apiKey',
          in: 'cookie',
          name: CookieKey,
          description:
            '使用 [login](#/auth/login) 调用 API 登录，或者 使用 [demo](/demo/login) 登录',
        },
        [Security.HTTPBearer]: {
          type: 'http',
          scheme: 'Bearer',
          description: '使用 [demo](/demo/login) 登录后创建个人令牌',
        },
        [Security.OAuth2]: {
          type: 'oauth2',
          flows: {
            authorizationCode: {
              authorizationUrl: '/oauth/authorize',
              tokenUrl: '/oauth/access_token',
              scopes: ScopeDescription,
            },
          },
        },
      },
    },
  });
}
