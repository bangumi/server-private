import { DateTime } from 'luxon';
import t from 'typebox';

import { db, op, schema } from '@app/drizzle';
import { NotAllowedError } from '@app/lib/auth/index.ts';
import { Security, Tag } from '@app/lib/openapi/index.ts';
import { RevType } from '@app/lib/rev/type.ts';
import * as res from '@app/lib/types/res.ts';
import { LimitAction } from '@app/lib/utils/rate-limit';
import { requireLogin, requireScope } from '@app/routes/hooks/pre-handler.ts';
import { rateLimit } from '@app/routes/hooks/rate-limit';
import type { App } from '@app/routes/type.ts';

export function setup(app: App) {
  app.post(
    '/lock/subjects',
    {
      schema: {
        operationId: 'lockSubject',
        tags: [Tag.Wiki],
        body: t.Object({
          subjectID: t.Integer({ examples: [184017] }),
          reason: t.String(),
        }),
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['write:wiki'] },
        ],
        response: {
          200: t.Object({}),
          401: res.Ref(res.Error),
          403: res.Ref(res.Error),
        },
      },
      preHandler: [requireLogin('lock a subject'), requireScope('write:wiki')],
    },
    async ({ body, auth }) => {
      if (!auth.permission.subject_lock) {
        throw new NotAllowedError('lock a subject');
      }

      await rateLimit(LimitAction.Wiki, auth.userID);
      await db.transaction(async (t) => {
        await t
          .update(schema.chiiSubjects)
          .set({ ban: 2 })
          .where(op.eq(schema.chiiSubjects.id, body.subjectID));

        await t.insert(schema.chiiSubjectRev).values({
          type: RevType.subjectLock,
          subjectID: body.subjectID,
          typeID: 0,
          name: '',
          nameCN: '',
          infobox: '',
          metaTags: '',
          summary: '',
          commitMessage: body.reason,
          creatorID: auth.userID,
          createdAt: DateTime.now().toUnixInteger(),
          eps: 0,
          platform: 0,
        });
      });

      return {};
    },
  );

  app.post(
    '/unlock/subjects',
    {
      schema: {
        operationId: 'unlockSubject',
        tags: [Tag.Wiki],
        body: t.Object({
          subjectID: t.Integer({ examples: [184017] }),
          reason: t.String(),
        }),
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['write:wiki'] },
        ],
        response: {
          200: t.Object({}),
          401: res.Ref(res.Error),
          403: res.Ref(res.Error),
        },
      },
      preHandler: [requireLogin('unlock a subject'), requireScope('write:wiki')],
    },
    async ({ body, auth }) => {
      if (!auth.permission.subject_lock) {
        throw new NotAllowedError('unlock a subject');
      }

      await rateLimit(LimitAction.Wiki, auth.userID);
      await db.transaction(async (t) => {
        const [result] = await t
          .update(schema.chiiSubjects)
          .set({ ban: 0 })
          .where(
            op.and(
              op.eq(schema.chiiSubjects.id, body.subjectID),
              op.eq(schema.chiiSubjects.ban, 2),
            ),
          );

        if (result.affectedRows === 0) {
          return;
        }

        await t.insert(schema.chiiSubjectRev).values({
          type: RevType.subjectUnlock,
          subjectID: body.subjectID,
          typeID: 0,
          name: '',
          nameCN: '',
          infobox: '',
          metaTags: '',
          summary: '',
          commitMessage: body.reason,
          creatorID: auth.userID,
          createdAt: DateTime.now().toUnixInteger(),
          eps: 0,
          platform: 0,
        });
      });

      return {};
    },
  );
}
