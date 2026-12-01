import type { Static } from 'typebox';
import t from 'typebox';
import { Value } from 'typebox/value';

import { db, op, schema } from '@app/drizzle';
import { NeedLoginError } from '@app/lib/auth/index.ts';
import { BadRequestError, UnexpectedNotFoundError } from '@app/lib/error.ts';
import { avatar } from '@app/lib/images';
import { logger } from '@app/lib/logger.ts';
import { Notify } from '@app/lib/notify.ts';
import { Security, Tag } from '@app/lib/openapi/index.ts';
import { Subscriber } from '@app/lib/redis.ts';
import * as fetcher from '@app/lib/types/fetcher.ts';
import * as res from '@app/lib/types/res.ts';
import { LimitAction } from '@app/lib/utils/rate-limit';
import { requireLogin } from '@app/routes/hooks/pre-handler';
import { rateLimit } from '@app/routes/hooks/rate-limit';
import type { App } from '@app/routes/type.ts';

const UserNotifyEventSchema = t.Object({
  new_notify: t.Integer(),
});

type IUserNotifyEvent = Static<typeof UserNotifyEventSchema>;

export function setup(app: App) {
  app.get(
    '/me',
    {
      schema: {
        summary: '获取当前用户信息',
        operationId: 'getCurrentUser',
        tags: [Tag.Misc],
        security: [{ [Security.CookiesSession]: [] }],
        response: {
          200: res.Ref(res.Profile),
          401: res.Ref(res.Error, {
            examples: [res.formatError(new NeedLoginError('get current user'))],
          }),
        },
      },
      preHandler: [requireLogin('get current user')],
    },
    async function ({ auth }): Promise<res.IProfile> {
      const [u] = await db
        .select()
        .from(schema.chiiUsers)
        .innerJoin(schema.chiiUserFields, op.eq(schema.chiiUsers.id, schema.chiiUserFields.uid))
        .where(op.eq(schema.chiiUsers.id, auth.userID))
        .limit(1);
      if (!u) {
        throw new UnexpectedNotFoundError(`user ${auth.userID}`);
      }
      return {
        id: u.chii_members.id,
        username: u.chii_members.username,
        nickname: u.chii_members.nickname,
        avatar: avatar(u.chii_members.avatar),
        sign: u.chii_members.sign,
        group: u.chii_members.groupid,
        joinedAt: u.chii_members.regdate,
        site: u.chii_memberfields.site,
        location: u.chii_memberfields.location,
        permissions: {
          subjectWikiEdit: auth.permission.subject_edit ?? false,
        },
      };
    },
  );

  app.get(
    '/notify',
    {
      schema: {
        summary: '获取未读通知',
        operationId: 'listNotice',
        tags: [Tag.Misc],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['read:notify'] },
        ],
        querystring: t.Object({
          limit: t.Optional(t.Integer({ default: 20, maximum: 40, description: 'max 40' })),
          unread: t.Optional(t.Boolean()),
        }),
        response: {
          200: res.Paged(res.Ref(res.Notice)),
        },
      },
      preHandler: [requireLogin('list notice')],
    },
    async ({ auth, query: { limit = 20, unread } }) => {
      const data = await Notify.list(auth.userID, { limit, unread });
      if (data.length === 0) {
        return { total: 0, data: [] };
      }

      const users = await fetcher.fetchSlimUsersByIDs(data.map((x) => x.fromUid));

      return {
        total: await Notify.count(auth.userID),
        data: data.map((x) => {
          const sender = users[x.fromUid];
          if (!sender) {
            throw new UnexpectedNotFoundError(`user ${x.fromUid}`);
          }
          return {
            ...x,
            sender,
          };
        }),
      };
    },
  );

  app.post(
    '/clear-notify',
    {
      schema: {
        summary: '标记通知为已读',
        description: ['标记通知为已读', '不传id时会清空所有未读通知'].join('\n\n'),
        operationId: 'clearNotice',
        tags: [Tag.Misc],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['write:notify'] },
        ],
        body: t.Object(
          {
            id: t.Optional(t.Array(t.Integer())),
          },
          {
            'x-examples': {
              ClearAll: { value: {} },
              ClearSome: { value: { id: [1, 2] } },
            },
          },
        ),
        response: {
          200: t.Object({}),
        },
      },
      preHandler: [requireLogin('clear notice')],
    },
    async ({ auth: { userID }, body: { id } }) => {
      if (id?.length === 0) {
        id = undefined;
      }

      await rateLimit(LimitAction.User, userID);
      await Notify.markAllAsRead(userID, id);
      return {};
    },
  );

  app.get(
    '/notify/events',
    {
      sse: true,
      schema: {
        summary: '通知事件流 (SSE)',
        description: [
          '这是一个 SSE (Server-Sent Events) 流，不是普通的 JSON 响应。',
          '客户端需要使用 EventSource 或类似的 SSE 客户端来订阅此接口。',
          '连接建立后会立即发送一次当前的未读数，之后只在未读数变化时发送 `notify` 事件。',
        ].join('\n\n'),
        operationId: 'getNotifyEvents',
        tags: [Tag.Misc],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['read:notify'] },
        ],
        response: {
          200: t.Object(
            {
              count: t.Integer({ description: '未读通知数' }),
            },
            { description: 'SSE 事件数据，事件名为 notify' },
          ),
        },
      },
      preHandler: [requireLogin('subscribing to notify events')],
    },
    async (request, reply) => {
      const { auth, headers } = request;
      if (!reply.sse || !headers.accept?.includes('text/event-stream')) {
        throw new BadRequestError('Accept header must include text/event-stream');
      }

      reply.sse.keepAlive();

      const watch = `event-user-notify-${auth.userID}`;

      let cleaned = false;
      const send = (count: number) => {
        if (cleaned) {
          return;
        }

        void reply.sse.send({ event: 'notify', data: { count } }).catch((error: unknown) => {
          logger.error(error, 'failed to send notify event');
        });
      };

      let pushed = 0;
      const callback = (_pattern: string, ch: string, msg: string) => {
        if (ch !== watch) {
          return;
        }

        let event: IUserNotifyEvent;
        try {
          event = Value.Parse(UserNotifyEventSchema, JSON.parse(msg));
        } catch (error) {
          logger.error({ error, msg }, 'failed to parse user notify event');
          return;
        }

        pushed++;
        send(event.new_notify);
      };

      Subscriber.addListener('pmessage', callback);

      const cleanup = () => {
        if (cleaned) {
          return;
        }
        cleaned = true;
        Subscriber.removeListener('pmessage', callback);
      };

      request.raw.once('close', cleanup);
      reply.sse.onClose(cleanup);

      const count = await Notify.count(auth.userID);
      // 订阅期间已经收到推送时，初始计数可能已经过期，以推送为准
      if (pushed === 0) {
        send(count);
      }
    },
  );
}
