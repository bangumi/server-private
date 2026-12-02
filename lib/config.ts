/**
 * 从配置文件和环境变量读取配置。
 *
 * 在设置了 `CHII_CONFIG_FILE` 环境变量时会加载，如果未设置或者是空字符串则会从 `projectRoot/config.yaml` 加载。
 *
 * 配置文件参考 `config.example.yaml`。
 *
 * {@link schema} 定义了配置文件的 json schema
 *
 * 可以使用环境变量会覆盖对应的文件配置，如 `MYSQL_DB` 会覆盖 `mysql.db`, 具体可用的环境变量和对应的配置项也定义在 {@link schema}。
 *
 * 除此之外可以设置的环境变量：
 *
 * {@link NODE_ENV}
 *
 * 'production' | 'stage' | 'test' 在测试时会被 vitest 会设置此环境变量为 'test'， 在生产环境会被设置为 'production',
 * 在测试部属环境被会设置为 stage
 *
 * {@link HTTPS_PROXY}
 *
 * 默认为空，如果设置了的话，会作为 turnstile 的代理
 *
 * {@link REF}
 *
 * 用于 docker 镜像，不用设置。
 *
 * @packageDocumentation
 */
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as process from 'node:process';
import * as url from 'node:url';

import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import ajvKeywords from 'ajv-keywords';
import * as yaml from 'js-yaml';
import * as lo from 'lodash-es';
import type { Static, TObject, TObjectOptions, TProperties, TSchema } from 'typebox';
import t from 'typebox';
import { Value } from 'typebox/value';

// read from env

const { HTTPS_PROXY = '', NODE_ENV, REF, CHII_CONFIG_FILE } = process.env;

export const production = NODE_ENV === 'production';
export const stage = NODE_ENV === 'stage';
export const developing = NODE_ENV === 'development';
export const testing = NODE_ENV === 'test';

export const projectRoot = path.dirname(url.fileURLToPath(new URL('.', import.meta.url)));
export const pkg = JSON.parse(
  fs.readFileSync(path.resolve(projectRoot, 'package.json'), 'utf8'),
) as { version: string };

export const VERSION = developing || testing ? 'development' : REF || pkg.version;

export const redisPrefix = `graphql-${VERSION}`;
export const redisOauthPrefix = `oauth`;

export { HTTPS_PROXY };

function Obj<T extends TProperties>(properties: T): TObject<T> {
  return t.Object(properties, { additionalProperties: false });
}

export const Image = Object.freeze({
  S3: 's3',
  FileSystem: 'fs',
});
export type Image = (typeof Image)[keyof typeof Image];

export const schema = Obj({
  server: Obj({
    port: t.Integer({ default: 4000, env: 'PORT' }),
    host: t.String({ default: '0.0.0.0', env: 'HOST' }),
    requestIDHeader: t.String({ default: 'x-request-id', transform: ['toLowerCase'] }),
    clientIpHeader: t.String({ default: 'x-real-ip', transform: ['toLowerCase'] }),
  }),

  admin_token: t.String({
    minLength: 16,
    env: 'ADMIN_TOKEN',
    description: 'a admin token to let server know that the api caller can be trusted',
  }),

  siteUrl: t.String({ default: 'https://next.bgm.tv ', transform: ['trim'] }),

  /** 日志等级，默认由 NODE_ENV 推导（production/stage 为 info，test 为 error，其余为 trace） */
  logLevel: t.Optional(
    t.Enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'], { env: 'LOG_LEVEL' }),
  ),

  cookie_secret_token: t.String({
    env: 'COOKIE_SECRET_TOKEN',
    description: 'hex encoded secret token for cookies',
    minLength: 32,
    default: randomBytes(32).toString('hex'),
  }),

  nsfw_word: t.Optional(t.String({ minLength: 1 })),
  disable_words: t.Optional(t.String()),
  banned_domain: t.Optional(t.String()),

  php_session_secret_key: t.String({
    default: 'default-secret-key-not-safe-in-production',
    env: 'PHP_SESSION_SECRET_KEY',
    pattern: new RegExp('[0-9a-zA-Z]').source,
    description: '用于读取 `bgm.tv` 域名的 cookies session',
  }),

  redisUri: t.String({ default: 'redis://127.0.0.1:3306/0', env: 'REDIS_URI' }),

  /** 旧站 (bgm.tv PHP) 使用的 memcached，设置后才会在写操作后失效旧站缓存 */
  memcachedServers: t.Optional(t.String({ env: 'MEMCACHED_SERVERS' })),

  kafkaBrokers: t.String({ default: '127.0.0.1:9092', env: 'KAFKA_BROKERS' }),

  kafkaJsMqGroupId: t.String({
    default: 'server-private',
    env: 'KAFKA_JS_MQ_GROUP_ID',
  }),

  /** Producer 等待投递回执的上限，超时后 `send()` 失败 */
  kafkaDeliveryTimeoutMs: t.Integer({
    default: 3000,
    minimum: 1,
    env: 'KAFKA_DELIVERY_TIMEOUT_MS',
  }),

  meilisearch: Obj({
    url: t.String({ default: 'http://127.0.0.1:7700/', env: 'MEILISEARCH_URL' }),
    key: t.String({ default: 'meilisearch-api-key', env: 'MEILISEARCH_KEY' }),
  }),

  image: Obj({
    gatewayDomain: t.String({ default: 'lain.bgm.tv' }),
    provider: t.Enum(Image, { default: Image.FileSystem, env: 'CHII_IMAGE_PROVIDER' }),
    imaginaryUrl: t.Optional(
      t.String({
        description: 'url to docker image running https://github.com/h2non/imaginary',
      }),
    ),
    fs: Obj({
      path: t.String({ default: './tmp/images' }),
    }),
    s3: Obj({
      endPoint: t.String({ env: 'CHII_IMAGE_S3_ENDPOINT' }),
      bucket: t.String({ default: 'chii-image', env: 'CHII_IMAGE_S3_BUCKET' }),
      port: t.Integer({ default: 9000, env: 'CHII_IMAGE_S3_PORT' }),
      useSSL: t.Boolean({ default: false, env: 'CHII_IMAGE_S3_USE_SSL' }),
      accessKey: t.String({ env: 'CHII_IMAGE_S3_ACCESS_KEY' }),
      secretKey: t.String({ env: 'CHII_IMAGE_S3_SECRET_KEY' }),
    }),
  }),

  turnstile: Obj({
    secretKey: t.String({
      default: '1x0000000000000000000000000000000AA',
      env: 'TURNSTILE_SECRET_KEY',
    }),
    siteKey: t.String({ default: '1x00000000000000000000AA', env: 'TURNSTILE_SITE_KEY' }),
  }),

  passkey: Obj({
    rpName: t.String({ default: 'Bangumi', env: 'PASSKEY_RP_NAME' }),
    rpIds: t.String({ default: 'bgm.tv,bangumi.tv,chii.in', env: 'PASSKEY_RP_IDS' }),
    origins: t.String({
      default: 'https://bgm.tv,https://bangumi.tv,https://chii.in',
      env: 'PASSKEY_ORIGINS',
    }),
  }),

  mysql: Obj({
    db: t.String({ default: 'bangumi', env: 'MYSQL_DB' }),
    host: t.String({ default: '127.0.0.1', env: 'MYSQL_HOST' }),
    port: t.Integer({ default: 3306, env: 'MYSQL_PORT' }),
    user: t.String({ default: 'user', env: 'MYSQL_USER' }),
    password: t.String({ default: 'password', env: 'MYSQL_PASS' }),
  }),
});

function readConfig(): Static<typeof schema> {
  const configFilePath = CHII_CONFIG_FILE || path.resolve(projectRoot, 'config.yaml');

  let configFileContent = '{}';
  if (fs.existsSync(configFilePath)) {
    configFileContent = fs.readFileSync(configFilePath, 'utf8');
  }

  const config = lo.merge(Value.Create(schema), yaml.load(configFileContent));

  function readFromEnv(keyPath: string[], o: TSchema) {
    if (t.IsKind(o, 'Object')) {
      for (const [key, value] of Object.entries(
        (o as TObjectOptions).properties as Record<string, TSchema>,
      )) {
        readFromEnv([...keyPath, key], value);
      }

      return;
    }

    const envKey = (o as Record<string, string | undefined>).env;
    if (!envKey) {
      return;
    }

    const v = process.env[envKey];
    if (v !== undefined) {
      lo.set(config, keyPath, v);
    }
  }

  readFromEnv([], schema);

  validateConfig(config);

  return config;
}

export function validateConfig(config: unknown) {
  const ajv = new Ajv({
    allErrors: true,
    coerceTypes: true,
    keywords: ['env'],
    strict: false,
  });
  addFormats(ajv);
  ajvKeywords(ajv, 'transform');

  const valid = ajv.validate(schema, config);

  if (valid) {
    return;
  }

  const errorMessage =
    ajv.errors
      ?.map((x) => {
        if (x.keyword === 'additionalProperties') {
          return `$${x.instancePath}: ${x.message}: ${JSON.stringify(x.params.additionalProperty)}`;
        }

        return '  ' + (x.instancePath + ': ' + (x.message ?? `wrong data type ${x.schemaPath}`));
      })
      .join('\n') ?? '';

  throw new TypeError('failed to validate config file:\n' + errorMessage);
}

// read config file
const config: Static<typeof schema> = readConfig();

export default config;
export const imageDomain = config.image.gatewayDomain;
export const siteUrl = config.siteUrl;
