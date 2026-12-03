import { StatusCodes } from 'http-status-codes';
import { DateTime } from 'luxon';
import type { Static } from 'typebox';
import t from 'typebox';

import { db, op, schema } from '@app/drizzle';
import { HeaderInvalidError, NotAllowedError } from '@app/lib/auth/index.ts';
import config from '@app/lib/config.ts';
import { BadRequestError, LockedError, NotFoundError } from '@app/lib/error.ts';
import { Security, Tag } from '@app/lib/openapi/index.ts';
import { createRevision } from '@app/lib/rev/common.ts';
import { pushRev } from '@app/lib/rev/ep.ts';
import type { ISubjectPersonRev } from '@app/lib/rev/type.ts';
import {
  RevType,
  SubjectCharacterRev,
  SubjectPersonRev,
  SubjectRelationRev,
} from '@app/lib/rev/type.ts';
import { deserializeRevText } from '@app/lib/rev/utils.ts';
import * as Subject from '@app/lib/subject/index.ts';
import { InvalidMetaTagsError, InvalidWikiSyntaxError } from '@app/lib/subject/index.ts';
import { SubjectType } from '@app/lib/subject/type.ts';
import * as fetcher from '@app/lib/types/fetcher.ts';
import * as req from '@app/lib/types/req.ts';
import * as res from '@app/lib/types/res.ts';
import { formatErrors } from '@app/lib/types/res.ts';
import { ghostUser } from '@app/lib/user/utils';
import { validateDate } from '@app/lib/utils/date.ts';
import { parseConvertedValue, validateDuration } from '@app/lib/utils/index.ts';
import { LimitAction } from '@app/lib/utils/rate-limit';
import { genRelationComment, matchExpected, WikiChangedError } from '@app/lib/wiki';
import { requireLogin } from '@app/routes/hooks/pre-handler.ts';
import { rateLimit } from '@app/routes/hooks/rate-limit';
import type { App } from '@app/routes/type.ts';
import { findSubjectStaffPosition } from '@app/vendor';
import { getSubjectPlatforms } from '@app/vendor/index.ts';

import * as imageRoutes from './image.ts';
import * as manageRoutes from './mgr.ts';

const exampleSubjectEdit = {
  name: '沙盒',
  infobox: `{{Infobox animanga/TVAnime
|中文名= 沙盒
|别名={
}
|话数= 7
|放送开始= 0000-10-06
|放送星期=
|官方网站=
|播放电视台=
|其他电视台=
|播放结束=
|其他=
|Copyright=
|平台={
[龟壳]
[Xbox Series S]
[Xbox Series X]
[Xbox Series X/S]
[PC]
[Xbox Series X|S]
}
}}`,
  platform: 0,
  nsfw: false,
  summary: `本条目是一个沙盒，可以用于尝试bgm功能。

普通维基人可以随意编辑条目信息以及相关关联查看编辑效果，但是请不要完全删除沙盒说明并且不要关联非沙盒条目/人物/角色。

https://bgm.tv/group/topic/366812#post_1923517`,
};

export type ISubjectNew = Static<typeof SubjectNew>;
export const SubjectNew = t.Object(
  {
    name: t.String({ minLength: 1 }),
    type: res.Ref(res.SubjectType),
    platform: t.Integer(),
    infobox: t.String({ minLength: 1 }),
    series: t.Optional(t.Boolean()),
    nsfw: t.Boolean(),
    metaTags: t.Array(t.String()),
    summary: t.String(),
    date: t.Optional(
      t.String({
        pattern: String.raw`^\d{4}-\d{2}-\d{2}$`,
        examples: ['0000-00-00', '2007-01-30'],
      }),
    ),
  },
  {
    $id: 'SubjectNew',
  },
);

export type ISubjectEdit = Static<typeof SubjectEdit>;
export const SubjectEdit = t.Object(
  {
    name: t.String({ minLength: 1 }),
    infobox: t.String({ minLength: 1 }),
    platform: t.Integer(),
    series: t.Optional(t.Boolean()),
    nsfw: t.Boolean(),
    date: t.Optional(
      t.String({
        pattern: String.raw`^\d{4}-\d{2}-\d{2}$`,
        examples: ['0000-00-00', '2007-01-30'],
      }),
    ),
    metaTags: t.Array(t.String()),
    summary: t.String(),
  },
  {
    examples: [exampleSubjectEdit],
    $id: 'SubjectEdit',
  },
);

const SubjectExpected = t.Optional(
  t.Partial(
    t.Object(
      {
        name: t.Union([t.Null(), t.String({ minLength: 1 })]),
        infobox: t.Union([t.Null(), t.String({ minLength: 1 })]),
        platform: t.Union([t.Null(), t.Integer()]),
        summary: t.Union([t.Null(), t.String({ minLength: 1 })]),
        metaTags: t.Union([t.Null(), t.Array(t.String())]),
      },
      {
        additionalProperties: false,
        description:
          "a optional object to check if input is changed by others\nif `infobox` is given, and current data in database doesn't match input, subject will not be changed",
      },
    ),
  ),
);

const Platform = t.Object(
  {
    id: t.Integer(),
    text: t.String(),
    wiki_tpl: t.Optional(t.String()),
  },
  { $id: 'WikiPlatform' },
);

export const SubjectWikiInfo = t.Object(
  {
    id: t.Integer(),
    name: t.String(),
    typeID: res.Ref(res.SubjectType),
    infobox: t.String(),
    locked: t.Boolean(),
    redirect: t.Integer(),
    platform: t.Integer(),
    availablePlatform: t.Array(res.Ref(Platform)),
    metaTags: t.Array(t.String()),
    summary: t.String(),
    series: t.Optional(t.Boolean()),
    nsfw: t.Boolean(),
  },
  { $id: 'SubjectWikiInfo' },
);

type ISubjectRelationRevisionWikiInfo = Static<typeof SubjectRelationRevisionWikiInfo>;
export const SubjectRelationRevisionWikiInfo = t.Array(
  t.Object({
    subject: t.Object({
      id: t.Integer(),
      typeID: res.Ref(res.SubjectType),
      name: t.String(),
      nameCN: t.String(),
    }),
    type: t.Integer(),
    order: t.Integer(),
  }),
  {
    $id: 'SubjectRelationRevisionWikiInfo',
  },
);

type ISubjectCharacterRevisionWikiInfo = Static<typeof SubjectCharacterRevisionWikiInfo>;
export const SubjectCharacterRevisionWikiInfo = t.Array(
  t.Object({
    character: t.Object({
      id: t.Integer(),
      name: t.String(),
      nameCN: t.String(),
    }),
    type: t.Integer(),
    order: t.Integer(),
  }),
  {
    $id: 'SubjectCharacterRevisionWikiInfo',
  },
);

type ISubjectPersonRevisionWikiInfo = Static<typeof SubjectPersonRevisionWikiInfo>;
export const SubjectPersonRevisionWikiInfo = t.Array(
  t.Object({
    person: t.Object({
      id: t.Integer(),
      name: t.String(),
      nameCN: t.String(),
    }),
    position: t.Integer(),
  }),
  {
    $id: 'SubjectPersonRevisionWikiInfo',
  },
);

type ISubjectPersonWikiInfo = Static<typeof SubjectPersonWikiInfo>;
export const SubjectPersonWikiInfo = t.Array(
  t.Object({
    person: t.Object({
      id: t.Integer(),
      name: t.String(),
    }),
    position: t.Integer(),
    appearEps: t.String(),
  }),
  {
    $id: 'SubjectPersonWikiInfo',
  },
);

type ISubjectPersonWikiEdit = Static<typeof SubjectPersonWikiEdit>;
export const SubjectPersonWikiEdit = t.Object({
  person: t.Object({
    id: t.Integer(),
  }),
  position: t.Integer(),
  appearEps: t.Optional(t.String({ default: '' })),
});

const SubjectPersonExpected = t.Optional(
  t.Object(
    {
      person: t.Object({ id: t.Integer() }),
      position: t.Integer(),
      appearEps: t.String(),
    },
    {
      additionalProperties: false,
      description: 'a optional object to check if input is changed by others',
    },
  ),
);

const EpisodePartial = t.Partial(t.Omit(req.EpisodeWikiInfo, ['id', 'subjectID']));

export const EpsisodesNew = t.Object(
  {
    episodes: t.Array(
      // EpisodePartial with required ep
      t.Interface([t.Omit(EpisodePartial, ['ep']), t.Object({ ep: t.Number() })], {}),
    ),
  },
  { $id: 'EpsisodesNew' },
);

export const EpsisodesEdit = t.Object(
  {
    commitMessage: t.String(),
    episodes: t.Array(
      // EpisodePartial with required id
      t.Interface([EpisodePartial, t.Object({ id: t.Integer() })], {}),
    ),
    expectedRevision: t.Optional(t.Array(req.EpisodeExpected)),
  },
  { $id: 'EpsisodesEdit' },
);

// eslint-disable-next-line @typescript-eslint/require-await
export async function setup(app: App) {
  imageRoutes.setup(app);
  manageRoutes.setup(app);
  app.addSchema(SubjectEdit);
  app.addSchema(Platform);
  app.addSchema(SubjectWikiInfo);
  app.addSchema(SubjectRelationRevisionWikiInfo);
  app.addSchema(SubjectCharacterRevisionWikiInfo);
  app.addSchema(SubjectPersonRevisionWikiInfo);
  app.addSchema(SubjectPersonWikiInfo);

  app.get(
    '/subjects/:subjectID',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'subjectInfo',
        summary: '获取条目当前的 wiki 信息',
        params: t.Object({
          subjectID: t.Integer({ minimum: 1 }),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: [] }],
        response: {
          200: req.Ref(SubjectWikiInfo),
          401: req.Ref(res.Error, {
            'x-examples': formatErrors(new InvalidWikiSyntaxError()),
          }),
          404: req.Ref(res.Error, {
            'x-examples': formatErrors(new NotFoundError('subject')),
          }),
        },
      },
    },
    async ({ params: { subjectID } }): Promise<Static<typeof SubjectWikiInfo>> => {
      const [s] = await db
        .select()
        .from(schema.chiiSubjects)
        .where(op.eq(schema.chiiSubjects.id, subjectID))
        .limit(1);

      if (!s) {
        throw new NotFoundError(`subject ${subjectID}`);
      }

      const [f] = await db
        .select()
        .from(schema.chiiSubjectFields)
        .where(op.eq(schema.chiiSubjectFields.id, subjectID))
        .limit(1);

      if (!f) {
        throw new NotFoundError(`subject field ${subjectID}`);
      }

      const availablePlatforms = getSubjectPlatforms(s.typeID);

      return {
        id: s.id,
        name: s.name,
        infobox: s.infobox,
        locked: s.ban !== 0,
        redirect: f.redirect,
        metaTags: s.metaTags ? s.metaTags.split(' ') : [],
        summary: s.summary,
        platform: s.platform,
        availablePlatform: availablePlatforms.map((x) => ({
          id: x.id,
          text: x.type_cn,
          wiki_tpl: x.wiki_tpl,
        })),
        ...(s.typeID === SubjectType.Book && { series: s.series }),
        nsfw: s.nsfw,
        typeID: s.typeID,
      };
    },
  );

  app.addSchema(SubjectNew);

  app.post(
    '/subjects',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'createNewSubject',
        summary: '创建新条目',
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: ['write:wiki'] }],
        body: SubjectNew,
        response: {
          200: t.Object({ subjectID: t.Number() }),
          [StatusCodes.BAD_REQUEST]: res.Ref(res.Error, {
            'x-examples': formatErrors(new InvalidWikiSyntaxError(), new InvalidMetaTagsError()),
          }),
          401: res.Ref(res.Error, {}),
        },
      },
    },
    async ({ auth, body }) => {
      if (!auth.permission.subject_edit) {
        throw new NotAllowedError('edit subject');
      }

      await rateLimit(LimitAction.Wiki, auth.userID);
      const subjectID = await Subject.create({
        typeID: body.type,
        name: body.name,
        infobox: body.infobox,
        platform: body.platform,
        date: body.date,
        metaTags: body.metaTags,
        summary: body.summary,
        series: body.series,
        nsfw: body.nsfw,
        userID: auth.userID,
        now: DateTime.now(),
      });

      return { subjectID };
    },
  );

  const SubjectRevisionWikiInfo = t.Object(
    {
      id: t.Integer(),
      name: t.String(),
      infobox: t.String(),
      metaTags: t.Array(t.String()),
      summary: t.String(),
    },
    { $id: 'SubjectRevisionWikiInfo' },
  );
  app.addSchema(SubjectRevisionWikiInfo);

  app.get(
    '/subjects/-/revisions/:revisionID',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'getSubjectRevisionInfo',
        summary: '获取条目历史版本 wiki 信息',
        params: t.Object({
          revisionID: t.Integer({ minimum: 1 }),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: [] }],
        response: {
          200: req.Ref(SubjectRevisionWikiInfo),
          404: res.Ref(res.Error, {
            'x-examples': formatErrors(new NotFoundError('revision')),
          }),
        },
      },
    },
    async ({ params: { revisionID } }): Promise<Static<typeof SubjectRevisionWikiInfo>> => {
      const [r] = await db
        .select()
        .from(schema.chiiSubjectRev)
        .where(op.eq(schema.chiiSubjectRev.revId, revisionID));
      if (!r) {
        throw new NotFoundError(`revision ${revisionID}`);
      }

      return {
        id: r.subjectID,
        name: r.name,
        infobox: r.infobox,
        metaTags: r.metaTags ? r.metaTags.split(' ') : [],
        summary: r.summary,
      };
    },
  );

  app.get(
    '/subjects/:subjectID/history-summary',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'subjectEditHistorySummary',
        summary: '获取条目 wiki 历史编辑摘要',
        params: t.Object({
          subjectID: t.Integer({ minimum: 1 }),
        }),
        querystring: t.Object({
          limit: t.Optional(
            t.Integer({ default: 20, minimum: 1, maximum: 100, description: 'max 100' }),
          ),
          offset: t.Optional(t.Integer({ default: 0, minimum: 0, description: 'min 0' })),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: [] }],
        response: {
          200: res.Paged(res.Ref(res.RevisionHistory)),
          401: res.Ref(res.Error, {
            'x-examples': formatErrors(new InvalidWikiSyntaxError()),
          }),
        },
      },
    },
    async ({ params: { subjectID }, query: { limit = 20, offset = 0 } }) => {
      const [{ count = 0 } = {}] = await db
        .select({ count: op.count() })
        .from(schema.chiiSubjectRev)
        .where(op.eq(schema.chiiSubjectRev.subjectID, subjectID));

      const history = await db
        .select()
        .from(schema.chiiSubjectRev)
        .where(op.eq(schema.chiiSubjectRev.subjectID, subjectID))
        .orderBy(op.desc(schema.chiiSubjectRev.revId))
        .offset(offset)
        .limit(limit);

      const users = await fetcher.fetchSlimUsersByIDs(history.map((x) => x.creatorID));

      const revisions = history.map((x) => {
        return {
          id: x.revId,
          creator: {
            username: users[x.creatorID]?.username ?? ghostUser(x.creatorID).username,
            nickname: users[x.creatorID]?.nickname ?? ghostUser(x.creatorID).nickname,
          },
          type: x.type,
          createdAt: x.createdAt,
          commitMessage: x.commitMessage,
        } satisfies res.IRevisionHistory;
      });

      return {
        total: count,
        data: revisions,
      };
    },
  );

  app.put(
    '/subjects/:subjectID',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'putSubjectInfo',
        description: '需要 `subjectWikiEdit` 权限',
        params: t.Object({
          subjectID: t.Integer({ minimum: 1 }),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: ['write:wiki'] }],
        body: t.Object(
          {
            commitMessage: t.String({ minLength: 1 }),
            expectedRevision: SubjectExpected,
            subject: req.Ref(SubjectEdit),
          },
          {
            examples: [
              {
                commitMessage: '修正笔误',
                subject: exampleSubjectEdit,
              },
            ],
          },
        ),
        response: {
          200: t.Null(),
          401: res.Ref(res.Error, {
            'x-examples': formatErrors(new InvalidWikiSyntaxError(), new InvalidMetaTagsError()),
          }),
        },
      },
      preHandler: [requireLogin('editing a subject info')],
    },
    async ({
      auth,
      body: { commitMessage, subject: input, expectedRevision },
      params: { subjectID },
    }): Promise<void> => {
      if (!auth.permission.subject_edit) {
        throw new NotAllowedError('edit subject');
      }

      const [s] = await db
        .select()
        .from(schema.chiiSubjects)
        .where(op.eq(schema.chiiSubjects.id, subjectID))
        .limit(1);

      if (!s) {
        throw new NotFoundError(`subject ${subjectID}`);
      }

      const [f] = await db
        .select()
        .from(schema.chiiSubjectFields)
        .where(op.eq(schema.chiiSubjectFields.id, subjectID))
        .limit(1);

      if (!f) {
        throw new NotFoundError(`subject field ${subjectID}`);
      }

      if (s.ban !== 0 || f.redirect !== 0) {
        throw new LockedError();
      }

      const body: Static<typeof SubjectEdit> = input;

      await rateLimit(LimitAction.Wiki, auth.userID);
      await Subject.edit({
        subjectID: subjectID,
        name: body.name,
        infobox: body.infobox,
        platform: body.platform,
        date: body.date,
        metaTags: body.metaTags,
        summary: body.summary,
        series: body.series,
        nsfw: body.nsfw,
        userID: auth.userID,
        now: DateTime.now(),
        commitMessage,
        expectedRevision,
      });
    },
  );

  app.patch(
    '/subjects/:subjectID',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'patchSubjectInfo',
        params: t.Object({
          subjectID: t.Integer({ minimum: 1 }),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: ['write:wiki'] }],
        body: t.Object(
          {
            commitMessage: t.String({ minLength: 1 }),
            expectedRevision: SubjectExpected,
            subject: t.Partial(SubjectEdit, { $id: undefined }),
            authorID: t.Optional(
              t.Integer({
                exclusiveMinimum: 0,
                description: 'when header x-admin-token is provided, use this as author id.',
              }),
            ),
          },
          {
            examples: [
              {
                commitMessage: '修正笔误',
                subject: { infobox: exampleSubjectEdit.infobox },
              },
            ],
          },
        ),
        response: {
          200: t.Null(),
          401: res.Ref(res.Error, {
            'x-examples': formatErrors(new InvalidWikiSyntaxError(), new InvalidMetaTagsError()),
          }),
        },
      },
      preHandler: [requireLogin('editing a subject info')],
    },
    async ({
      auth,
      headers,
      body: { commitMessage, subject: input, expectedRevision, authorID },
      params: { subjectID },
    }): Promise<void> => {
      const adminToken = headers['x-admin-token'];
      if (authorID !== undefined && adminToken !== config.admin_token) {
        throw new HeaderInvalidError('invalid admin token');
      }

      if (!auth.permission.subject_edit) {
        throw new NotAllowedError('edit subject');
      }

      if (Object.keys(input).length === 0) {
        return;
      }

      const [s] = await db
        .select()
        .from(schema.chiiSubjects)
        .where(op.eq(schema.chiiSubjects.id, subjectID))
        .limit(1);

      if (!s) {
        throw new NotFoundError(`subject ${subjectID}`);
      }

      const [f] = await db
        .select()
        .from(schema.chiiSubjectFields)
        .where(op.eq(schema.chiiSubjectFields.id, subjectID))
        .limit(1);

      if (!f) {
        throw new NotFoundError(`subject field ${subjectID}`);
      }

      if (s.ban !== 0 || f.redirect !== 0) {
        throw new LockedError();
      }

      const {
        infobox = s.infobox,
        name = s.name,
        platform = s.platform,
        metaTags = s.metaTags ? s.metaTags.split(' ') : [],
        summary = s.summary,
        series = s.series,
        nsfw = s.nsfw,
        date,
      }: Partial<Static<typeof SubjectEdit>> = input;

      if (
        date === undefined &&
        infobox === s.infobox &&
        name === s.name &&
        platform === s.platform &&
        metaTags.toSorted().join(' ') === s.metaTags &&
        summary === s.summary &&
        series === s.series &&
        nsfw === s.nsfw
      ) {
        // no new data
        return;
      }

      let finalAuthorID = auth.userID;
      if (authorID !== undefined) {
        if (!(await fetcher.fetchSlimUserByID(authorID))) {
          throw new BadRequestError(`user ${authorID} does not exist`);
        }
        finalAuthorID = authorID;
      }

      if (adminToken !== config.admin_token) {
        await rateLimit(LimitAction.Wiki, auth.userID);
      }
      await Subject.edit({
        subjectID: subjectID,
        name: name,
        infobox: infobox,
        commitMessage: commitMessage,
        platform: platform,
        metaTags: metaTags,
        summary: summary,
        series,
        nsfw,
        date,
        userID: finalAuthorID,
        now: DateTime.now(),
        expectedRevision,
      });
    },
  );

  app.addSchema(EpsisodesNew);

  app.post(
    '/subjects/:subjectID/ep',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'createEpisodes',
        summary: '为条目添加新章节',
        description: '需要 `epEdit` 权限，一次最多可以添加 40 个章节',
        params: t.Object({
          subjectID: t.Integer({ minimum: 1 }),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: ['write:wiki'] }],
        body: EpsisodesNew,
        response: {
          200: t.Object({ episodeIDs: t.Array(t.Integer()) }),
          401: res.Ref(res.Error, {
            'x-examples': formatErrors(new InvalidWikiSyntaxError()),
          }),
        },
      },
      preHandler: [requireLogin('creating episodes')],
    },
    async ({
      auth,
      body: { episodes },
      params: { subjectID },
    }): Promise<{ episodeIDs: number[] }> => {
      if (!auth.permission.ep_edit) {
        throw new NotAllowedError('create episodes');
      }

      if (episodes.length === 0) {
        return { episodeIDs: [] };
      }
      if (episodes.length > 40) {
        throw new BadRequestError('too many episodes, max is 40');
      }

      const s = await fetcher.fetchSlimSubjectByID(subjectID);
      if (!s) {
        throw new NotFoundError(`subject ${subjectID}`);
      }

      if (s.locked) {
        throw new LockedError();
      }

      const now = DateTime.now().toUnixInteger();
      const discDefault = s.type === SubjectType.Music ? 1 : 0;
      const newEpisodes = episodes.map((ep) => {
        validateDate(ep.date);
        validateDuration(ep.duration);
        return {
          subjectID: subjectID,
          sort: ep.ep,
          type: ep.type ?? 0,
          disc: ep.disc ?? discDefault,
          name: ep.name ?? '',
          nameCN: ep.nameCN ?? '',
          rate: 0,
          duration: ep.duration ?? '',
          airdate: ep.date ?? '',
          online: '',
          comment: 0,
          resources: 0,
          desc: ep.summary ?? '',
          createdAt: now,
          updatedAt: now,
        };
      });

      await rateLimit(LimitAction.Wiki, auth.userID);
      const episodeIDs = await db.transaction(async (txn) => {
        const [{ insertId: firstEpID }] = await txn.insert(schema.chiiEpisodes).values(newEpisodes);

        await pushRev(txn, {
          revisions: newEpisodes.map((ep, i) => ({
            episodeID: firstEpID + i,
            rev: {
              ep_sort: ep.sort.toString(),
              ep_type: ep.type.toString(),
              ep_disc: ep.disc.toString(),
              ep_name: ep.name,
              ep_name_cn: ep.nameCN,
              ep_duration: ep.duration,
              ep_airdate: ep.airdate,
              ep_desc: ep.desc,
            },
          })),
          creator: auth.userID,
          now,
          comment: '新章节',
        });
        return Array.from({ length: newEpisodes.length }, (_, i) => firstEpID + i);
      });

      return { episodeIDs };
    },
  );

  app.addSchema(EpsisodesEdit);

  app.patch(
    '/subjects/:subjectID/ep',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'patchEpisodes',
        summary: '批量编辑条目章节',
        description: '需要 `epEdit` 权限，一次最多可以编辑 20 个章节',
        params: t.Object({ subjectID: t.Integer({ examples: [363612], minimum: 0 }) }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: ['write:wiki'] }],
        body: EpsisodesEdit,
        response: {
          200: t.Null(),
          401: res.Ref(res.Error, {
            'x-examples': formatErrors(new InvalidWikiSyntaxError()),
          }),
        },
      },
      preHandler: [requireLogin('editing episodes')],
    },
    async ({
      auth,
      body: { commitMessage, episodes: episodeEdits, expectedRevision },
      params: { subjectID },
    }): Promise<void> => {
      if (!auth.permission.ep_edit) {
        throw new NotAllowedError('edit episodes');
      }

      const s = await fetcher.fetchSlimSubjectByID(subjectID);
      if (!s) {
        throw new NotFoundError(`subject ${subjectID}`);
      }

      if (s.locked) {
        throw new NotAllowedError('edit a locked subject');
      }

      if (episodeEdits.length === 0) {
        throw new BadRequestError('no episodes to edit');
      }
      if (episodeEdits.length > 20) {
        throw new BadRequestError('too many episodes, max is 20');
      }
      if (expectedRevision && expectedRevision.length !== episodeEdits.length) {
        throw new BadRequestError('expected revision length is not equal to episodes length');
      }

      const episodeIDs = episodeEdits.map((ep) => ep.id);
      if (episodeIDs.length !== new Set(episodeIDs).size) {
        throw new BadRequestError('episode ids are not unique');
      }
      await rateLimit(LimitAction.Wiki, auth.userID);
      await db.transaction(async (t) => {
        const eps = await t
          .select()
          .from(schema.chiiEpisodes)
          .where(op.inArray(schema.chiiEpisodes.id, episodeIDs));
        const epsMap = new Map(eps.map((ep) => [ep.id, ep]));

        const now = DateTime.now().toUnixInteger();
        for (const [index, epEdit] of episodeEdits.entries()) {
          const ep = epsMap.get(epEdit.id);
          if (!ep) {
            throw new BadRequestError(`episode ${epEdit.id} not found`);
          }
          if (ep.subjectID !== subjectID) {
            throw new BadRequestError(`episode ${epEdit.id} is not for subject ${subjectID}`);
          }
          if (expectedRevision?.[index] !== undefined) {
            matchExpected(expectedRevision[index], {
              name: ep.name,
              nameCN: ep.nameCN,
              duration: ep.duration,
              date: ep.airdate,
              summary: ep.desc,
            });
          }

          if (epEdit.date !== undefined) {
            validateDate(epEdit.date);
            ep.airdate = epEdit.date;
          }
          if (epEdit.duration !== undefined) {
            validateDuration(epEdit.duration);
            ep.duration = epEdit.duration;
          }

          if (epEdit.name !== undefined) {
            ep.name = epEdit.name;
          }

          if (epEdit.nameCN !== undefined) {
            ep.nameCN = epEdit.nameCN;
          }

          if (epEdit.summary !== undefined) {
            ep.desc = epEdit.summary;
          }

          if (epEdit.ep !== undefined) {
            ep.sort = epEdit.ep;
          }

          if (epEdit.disc !== undefined) {
            ep.disc = epEdit.disc;
          }

          if (epEdit.type !== undefined) {
            ep.type = epEdit.type;
          }

          ep.updatedAt = now;
        }

        for (const ep of eps) {
          await t.update(schema.chiiEpisodes).set(ep).where(op.eq(schema.chiiEpisodes.id, ep.id));
        }
        await pushRev(t, {
          revisions: eps.map((ep) => ({
            episodeID: ep.id,
            rev: {
              ep_sort: ep.sort.toString(),
              ep_type: ep.type.toString(),
              ep_disc: ep.disc.toString(),
              ep_name: ep.name,
              ep_name_cn: ep.nameCN,
              ep_duration: ep.duration,
              ep_airdate: ep.airdate,
              ep_desc: ep.desc,
            },
          })),
          creator: auth.userID,
          now,
          comment: commitMessage,
        });
      });
    },
  );

  app.get(
    '/subjects/:subjectID/relations/history-summary',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'subjectRelationHistorySummary',
        summary: '获取条目关联 wiki 历史编辑摘要',
        params: t.Object({
          subjectID: t.Integer({ minimum: 1 }),
        }),
        querystring: t.Object({
          limit: t.Optional(
            t.Integer({ default: 20, minimum: 1, maximum: 100, description: 'max 100' }),
          ),
          offset: t.Optional(t.Integer({ default: 0, minimum: 0, description: 'min 0' })),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: [] }],
        response: {
          200: res.PagedRevisionHistory,
        },
      },
    },
    async ({ params: { subjectID }, query: { limit = 20, offset = 0 } }) => {
      const [{ count = 0 } = {}] = await db
        .select({ count: op.count() })
        .from(schema.chiiRevHistory)
        .where(
          op.and(
            op.eq(schema.chiiRevHistory.revMid, subjectID),
            op.eq(schema.chiiRevHistory.revType, RevType.subjectRelation),
          ),
        );

      const history = await db
        .select()
        .from(schema.chiiRevHistory)
        .where(
          op.and(
            op.eq(schema.chiiRevHistory.revMid, subjectID),
            op.eq(schema.chiiRevHistory.revType, RevType.subjectRelation),
          ),
        )
        .orderBy(op.desc(schema.chiiRevHistory.revId))
        .offset(offset)
        .limit(limit);

      const users = await fetcher.fetchSlimUsersByIDs(history.map((x) => x.revCreator));

      const revisions = history.map((x) => {
        return {
          id: x.revId,
          creator: {
            username: users[x.revCreator]?.username ?? ghostUser(x.revCreator).username,
            nickname: users[x.revCreator]?.nickname ?? ghostUser(x.revCreator).nickname,
          },
          type: x.revType,
          createdAt: x.createdAt,
          commitMessage: x.revEditSummary,
        } satisfies res.IRevisionHistory;
      });

      return {
        total: count,
        data: revisions,
      };
    },
  );

  app.get(
    '/subjects/-/relations/revisions/:revisionID',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'getSubjectRelationRevisionInfo',
        summary: '获取条目关联历史版本 wiki 信息',
        params: t.Object({
          revisionID: t.Integer({ minimum: 1 }),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: [] }],
        response: {
          200: res.Ref(SubjectRelationRevisionWikiInfo),
          404: res.Ref(res.Error, {
            'x-examples': formatErrors(new NotFoundError('revision')),
          }),
        },
      },
    },
    async ({ params: { revisionID } }): Promise<ISubjectRelationRevisionWikiInfo> => {
      const [r] = await db
        .select()
        .from(schema.chiiRevHistory)
        .where(op.eq(schema.chiiRevHistory.revId, revisionID))
        .limit(1);
      if (!r || r.revType !== RevType.subjectRelation) {
        throw new NotFoundError(`revision ${revisionID}`);
      }

      const [revText] = await db
        .select()
        .from(schema.chiiRevText)
        .where(op.eq(schema.chiiRevText.revTextId, r.revTextId))
        .limit(1);
      if (!revText) {
        throw new NotFoundError(`RevText ${r.revTextId}`);
      }

      const revRecord = await deserializeRevText(revText.revText);
      const revContentRaw = revRecord[revisionID];
      const revContent = parseConvertedValue(SubjectRelationRev, revContentRaw);
      const rels = Object.values(revContent.self);
      const subjectIDs = rels.map((rel) => rel.related_subject_id);
      const subjectsMap = await fetcher.fetchSlimSubjectsByIDs(subjectIDs, true);

      const relations = rels.map((rel) => {
        const subjectID = rel.related_subject_id;
        const subject = subjectsMap[subjectID];
        return {
          subject: {
            id: subjectID,
            typeID: rel.related_subject_type_id,
            name: subject?.name || '',
            nameCN: subject?.nameCN || '',
          },
          type: rel.relation_type,
          order: rel.relation_order,
        };
      });

      return relations;
    },
  );

  app.get(
    '/subjects/:subjectID/characters/history-summary',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'subjectCharacterHistorySummary',
        summary: '获取条目-角色关联 wiki 历史编辑摘要',
        params: t.Object({
          subjectID: t.Integer({ minimum: 1 }),
        }),
        querystring: t.Object({
          limit: t.Optional(
            t.Integer({ default: 20, minimum: 1, maximum: 100, description: 'max 100' }),
          ),
          offset: t.Optional(t.Integer({ default: 0, minimum: 0, description: 'min 0' })),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: [] }],
        response: {
          200: res.PagedRevisionHistory,
        },
      },
    },
    async ({ params: { subjectID }, query: { limit = 20, offset = 0 } }) => {
      const [{ count = 0 } = {}] = await db
        .select({ count: op.count() })
        .from(schema.chiiRevHistory)
        .where(
          op.and(
            op.eq(schema.chiiRevHistory.revMid, subjectID),
            op.eq(schema.chiiRevHistory.revType, RevType.subjectCharacterRelation),
          ),
        );

      const history = await db
        .select()
        .from(schema.chiiRevHistory)
        .where(
          op.and(
            op.eq(schema.chiiRevHistory.revMid, subjectID),
            op.eq(schema.chiiRevHistory.revType, RevType.subjectCharacterRelation),
          ),
        )
        .orderBy(op.desc(schema.chiiRevHistory.revId))
        .offset(offset)
        .limit(limit);

      const users = await fetcher.fetchSlimUsersByIDs(history.map((x) => x.revCreator));

      const revisions = history.map((x) => {
        return {
          id: x.revId,
          creator: {
            username: users[x.revCreator]?.username ?? ghostUser(x.revCreator).username,
            nickname: users[x.revCreator]?.nickname ?? ghostUser(x.revCreator).nickname,
          },
          type: x.revType,
          createdAt: x.createdAt,
          commitMessage: x.revEditSummary,
        } satisfies res.IRevisionHistory;
      });

      return {
        total: count,
        data: revisions,
      };
    },
  );

  app.get(
    '/subjects/-/characters/revisions/:revisionID',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'getSubjectCharacterRevisionInfo',
        summary: '获取条目-角色关联历史版本 wiki 信息',
        params: t.Object({
          revisionID: t.Integer({ minimum: 1 }),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: [] }],
        response: {
          200: res.Ref(SubjectCharacterRevisionWikiInfo),
          404: res.Ref(res.Error, {
            'x-examples': formatErrors(new NotFoundError('revision')),
          }),
        },
      },
    },
    async ({ params: { revisionID } }): Promise<ISubjectCharacterRevisionWikiInfo> => {
      const [r] = await db
        .select()
        .from(schema.chiiRevHistory)
        .where(op.eq(schema.chiiRevHistory.revId, revisionID))
        .limit(1);
      if (!r || r.revType !== RevType.subjectCharacterRelation) {
        throw new NotFoundError(`revision ${revisionID}`);
      }

      const [revText] = await db
        .select()
        .from(schema.chiiRevText)
        .where(op.eq(schema.chiiRevText.revTextId, r.revTextId))
        .limit(1);
      if (!revText) {
        throw new NotFoundError(`RevText ${r.revTextId}`);
      }

      const revRecord = await deserializeRevText(revText.revText);
      const revContentRaw = revRecord[revisionID];
      const revContent = parseConvertedValue(SubjectCharacterRev, revContentRaw);
      const rels = Object.values(revContent);
      const characterIDs = rels.map((rel) => rel.crt_id);
      const charactersMap = await fetcher.fetchSlimCharactersByIDs(characterIDs, true);

      const relations = rels.map((rel) => {
        const characterID = rel.crt_id;
        const character = charactersMap[characterID];
        return {
          character: {
            id: characterID,
            name: character?.name || '',
            nameCN: character?.nameCN || '',
          },
          type: rel.crt_type,
          order: rel.crt_order,
        };
      });

      return relations;
    },
  );

  app.get(
    '/subjects/:subjectID/persons/history-summary',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'subjectPersonHistorySummary',
        summary: '获取条目-人物关联 wiki 历史编辑摘要',
        params: t.Object({
          subjectID: t.Integer({ minimum: 1 }),
        }),
        querystring: t.Object({
          limit: t.Optional(
            t.Integer({ default: 20, minimum: 1, maximum: 100, description: 'max 100' }),
          ),
          offset: t.Optional(t.Integer({ default: 0, minimum: 0, description: 'min 0' })),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: [] }],
        response: {
          200: res.PagedRevisionHistory,
        },
      },
    },
    async ({ params: { subjectID }, query: { limit = 20, offset = 0 } }) => {
      const [{ count = 0 } = {}] = await db
        .select({ count: op.count() })
        .from(schema.chiiRevHistory)
        .where(
          op.and(
            op.eq(schema.chiiRevHistory.revMid, subjectID),
            op.eq(schema.chiiRevHistory.revType, RevType.subjectPersonRelation),
          ),
        );

      const history = await db
        .select()
        .from(schema.chiiRevHistory)
        .where(
          op.and(
            op.eq(schema.chiiRevHistory.revMid, subjectID),
            op.eq(schema.chiiRevHistory.revType, RevType.subjectPersonRelation),
          ),
        )
        .orderBy(op.desc(schema.chiiRevHistory.revId))
        .offset(offset)
        .limit(limit);

      const users = await fetcher.fetchSlimUsersByIDs(history.map((x) => x.revCreator));

      const revisions = history.map((x) => {
        return {
          id: x.revId,
          creator: {
            username: users[x.revCreator]?.username ?? ghostUser(x.revCreator).username,
            nickname: users[x.revCreator]?.nickname ?? ghostUser(x.revCreator).nickname,
          },
          type: x.revType,
          createdAt: x.createdAt,
          commitMessage: x.revEditSummary,
        } satisfies res.IRevisionHistory;
      });

      return {
        total: count,
        data: revisions,
      };
    },
  );

  app.get(
    '/subjects/-/persons/revisions/:revisionID',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'getSubjectPersonRevisionInfo',
        summary: '获取条目-人物关联历史版本 wiki 信息',
        params: t.Object({
          revisionID: t.Integer({ minimum: 1 }),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: [] }],
        response: {
          200: res.Ref(SubjectPersonRevisionWikiInfo),
          404: res.Ref(res.Error, {
            'x-examples': formatErrors(new NotFoundError('revision')),
          }),
        },
      },
    },
    async ({ params: { revisionID } }): Promise<ISubjectPersonRevisionWikiInfo> => {
      const [r] = await db
        .select()
        .from(schema.chiiRevHistory)
        .where(op.eq(schema.chiiRevHistory.revId, revisionID))
        .limit(1);
      if (!r || r.revType !== RevType.subjectPersonRelation) {
        throw new NotFoundError(`revision ${revisionID}`);
      }

      const [revText] = await db
        .select()
        .from(schema.chiiRevText)
        .where(op.eq(schema.chiiRevText.revTextId, r.revTextId))
        .limit(1);
      if (!revText) {
        throw new NotFoundError(`RevText ${r.revTextId}`);
      }

      const revRecord = await deserializeRevText(revText.revText);
      const revContentRaw = revRecord[revisionID];
      const revContent = parseConvertedValue(SubjectPersonRev, revContentRaw);
      const rels = Object.values(revContent);
      const personIDs = rels.map((rel) => rel.prsn_id);
      const personsMap = await fetcher.fetchSlimPersonsByIDs(personIDs, true);

      const relations = rels.map((rel) => {
        const personID = rel.prsn_id;
        const person = personsMap[personID];
        return {
          person: {
            id: personID,
            name: person?.name || '',
            nameCN: person?.nameCN || '',
          },
          position: rel.position,
        };
      });

      return relations;
    },
  );

  app.get(
    '/subjects/:subjectID/persons',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'getSubjectPersonWikiInfo',
        summary: '获取条目-人物关联当前 wiki 信息',
        params: t.Object({
          subjectID: t.Integer({ minimum: 1 }),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: [] }],
        response: {
          200: res.Ref(SubjectPersonWikiInfo),
          404: res.Ref(res.Error, {
            'x-examples': formatErrors(new NotFoundError('subject')),
          }),
        },
      },
    },
    async ({ params: { subjectID } }): Promise<ISubjectPersonWikiInfo> => {
      const subject = await fetcher.fetchSlimSubjectByID(subjectID, true);
      if (!subject) {
        throw new NotFoundError(`subject ${subjectID}`);
      }
      const data = await db
        .select()
        .from(schema.chiiPersonSubjects)
        .where(op.eq(schema.chiiPersonSubjects.subjectID, subjectID))
        .orderBy(
          op.asc(schema.chiiPersonSubjects.position),
          op.asc(schema.chiiPersonSubjects.personID),
        );
      const persons = await fetcher.fetchSlimPersonsByIDs(
        data.map((d) => d.personID),
        true,
      );
      const relations = data.map((d) => ({
        person: {
          id: d.personID,
          name: persons[d.personID]?.name ?? '',
        },
        position: d.position,
        appearEps: d.appearEps,
      }));
      return relations;
    },
  );

  app.put(
    '/subjects/:subjectID/persons',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'putSubjectPersonWikiInfo',
        summary: '修改条目-人物关联当前 wiki 信息',
        params: t.Object({
          subjectID: t.Integer({ minimum: 1 }),
        }),
        body: t.Object({
          commitMessage: t.String(),
          relations: t.Array(SubjectPersonWikiEdit, {
            $id: 'SubjectPersonWikiEdit',
          }),
          expectedRevision: t.Optional(
            t.Array(SubjectPersonExpected, {
              $id: 'SubjectPersonExpected',
            }),
          ),
          authorID: t.Optional(
            t.Integer({
              exclusiveMinimum: 0,
              description: 'when header x-admin-token is provided, use this as author id.',
            }),
          ),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: ['write:wiki'] }],
        response: {
          200: t.Null(),
          404: res.Ref(res.Error, {
            'x-examples': formatErrors(new NotFoundError('subject')),
          }),
          400: res.Ref(res.Error, { description: 'invalid input' }),
        },
        preHandler: [requireLogin('editing subject-person relations')],
      },
    },
    async ({
      params: { subjectID },
      auth,
      headers,
      body: { commitMessage, relations: relationEdits, expectedRevision, authorID },
    }) => {
      const adminToken = headers['x-admin-token'];
      if (authorID !== undefined && adminToken !== config.admin_token) {
        throw new HeaderInvalidError('invalid admin token');
      }

      if (!auth.permission.subject_edit) {
        throw new NotAllowedError('edit subject');
      }

      const [subject] = await db
        .select({
          type: schema.chiiSubjects.typeID,
          ban: schema.chiiSubjects.ban,
          redirect: schema.chiiSubjectFields.redirect,
        })
        .from(schema.chiiSubjects)
        .innerJoin(
          schema.chiiSubjectFields,
          op.eq(schema.chiiSubjectFields.id, schema.chiiSubjects.id),
        )
        .where(op.eq(schema.chiiSubjects.id, subjectID))
        .limit(1);
      if (!subject || subject.ban === 1) {
        throw new NotFoundError(`subject ${subjectID}`);
      }
      if (subject.ban !== 0 || subject.redirect) {
        throw new LockedError();
      }
      const positions = relationEdits.map((r) => r.position);
      const invalidPositions = positions.filter((p) => !findSubjectStaffPosition(subject.type, p));
      if (invalidPositions.length > 0) {
        throw new BadRequestError(`position ${invalidPositions.join(', ')} is not valid`);
      }
      const relationKeys = relationEdits.map((r) => `${r.person.id}|${r.position}`);
      if (relationKeys.length !== new Set(relationKeys).size) {
        throw new BadRequestError('relations are not unique');
      }

      let finalAuthorID = auth.userID;
      if (authorID !== undefined) {
        if (!(await fetcher.fetchSlimUserByID(authorID))) {
          throw new BadRequestError(`user ${authorID} does not exists`);
        }
        finalAuthorID = authorID;
      }

      if (adminToken !== config.admin_token) {
        await rateLimit(LimitAction.Wiki, auth.userID);
      }

      await db.transaction(async (txn) => {
        const data = await txn
          .select()
          .from(schema.chiiPersonSubjects)
          .where(op.eq(schema.chiiPersonSubjects.subjectID, subjectID));
        const oldRelations = data.map((d) => ({
          person: {
            id: d.personID,
          },
          position: d.position,
          appearEps: d.appearEps,
        }));

        if (expectedRevision !== undefined) {
          const oldMap = new Map(
            oldRelations.map((old) => [`${old.person.id}|${old.position}`, old]),
          );

          for (const old of oldRelations) {
            const key = `${old.person.id}|${old.position}`;
            if (expectedRevision.every((r) => `${r.person.id}|${r.position}` !== key)) {
              throw new WikiChangedError('missing expected relation');
            }
          }

          for (const expected of expectedRevision) {
            const key = `${expected.person.id}|${expected.position}`;
            const old = oldMap.get(key);
            if (!old) {
              throw new WikiChangedError('unexpected relation');
            }
            matchExpected({ appearEps: expected.appearEps }, { appearEps: old.appearEps });
          }
        }

        const relationEditMap: Record<string, ISubjectPersonWikiEdit> = {};
        const oldRelationMap: Record<string, ISubjectPersonWikiEdit> = {};
        const deleteRelationEdit: ISubjectPersonWikiEdit[] = [];
        const newRelationEdit: ISubjectPersonWikiEdit[] = [];
        const existingRelationEdit: ISubjectPersonWikiEdit[] = [];

        for (const r of oldRelations) {
          oldRelationMap[`${r.person.id}p${r.position}`] = r;
        }

        for (const r of relationEdits) {
          relationEditMap[`${r.person.id}p${r.position}`] = r;

          const old = oldRelationMap[`${r.person.id}p${r.position}`];
          if (!old) {
            newRelationEdit.push(r);
          } else if (old.appearEps !== r.appearEps) {
            existingRelationEdit.push(r);
          }
        }

        for (const r of oldRelations) {
          const edit = relationEditMap[`${r.person.id}p${r.position}`];
          if (!edit) {
            deleteRelationEdit.push(r);
          }
        }

        const changedPersonIDs = [
          ...new Set([...newRelationEdit, ...existingRelationEdit].map((r) => r.person.id)),
        ];
        if (changedPersonIDs.length > 0) {
          const changedPersons = await txn
            .select({
              id: schema.chiiPersons.id,
              lock: schema.chiiPersons.lock,
              redirect: schema.chiiPersons.redirect,
            })
            .from(schema.chiiPersons)
            .where(op.inArray(schema.chiiPersons.id, changedPersonIDs));
          if (changedPersons.some((p) => p.lock || p.redirect)) {
            throw new LockedError();
          }
        }

        if (newRelationEdit.length > 0) {
          const newRelatedIDs = newRelationEdit.map((r) => r.person.id);
          const relatedPersons = await fetcher.fetchSlimPersonsByIDs(
            [...new Set(newRelatedIDs)],
            true,
          );
          const lostIDs = newRelatedIDs.filter((id) => !relatedPersons[id]);
          if (lostIDs.length > 0) {
            throw new NotFoundError(`related person ${lostIDs.join(', ')}`);
          }
        }

        if (deleteRelationEdit.length > 0) {
          const deleteConditions = deleteRelationEdit.map((r) => {
            const condition = op.and(
              op.eq(schema.chiiPersonSubjects.subjectID, subjectID),
              op.eq(schema.chiiPersonSubjects.personID, r.person.id),
              op.eq(schema.chiiPersonSubjects.position, r.position),
            );
            return condition;
          });

          await txn.delete(schema.chiiPersonSubjects).where(op.or(...deleteConditions));
        }

        for (const r of existingRelationEdit) {
          await txn
            .update(schema.chiiPersonSubjects)
            .set({
              appearEps: r.appearEps,
            })
            .where(
              op.and(
                op.eq(schema.chiiPersonSubjects.subjectID, subjectID),
                op.eq(schema.chiiPersonSubjects.personID, r.person.id),
                op.eq(schema.chiiPersonSubjects.position, r.position),
              ),
            );
        }

        if (newRelationEdit.length > 0) {
          await txn.insert(schema.chiiPersonSubjects).values(
            newRelationEdit.map(
              (r) =>
                ({
                  subjectID,
                  personID: r.person.id,
                  position: r.position,
                  appearEps: r.appearEps ?? '',
                  personType: 'prsn',
                  subjectType: subject.type,
                  summary: '',
                }) satisfies typeof schema.chiiPersonSubjects.$inferInsert,
            ),
          );
        }

        const comment = genRelationComment(
          subject.type,
          commitMessage,
          newRelationEdit,
          existingRelationEdit,
          deleteRelationEdit,
        );
        await createRevision(txn, {
          mid: subjectID,
          type: RevType.subjectPersonRelation,
          rev: relationEdits.map((r) => ({
            subject_id: subjectID,
            prsn_id: r.person.id,
            position: r.position,
          })) satisfies ISubjectPersonRev,
          creator: finalAuthorID,
          comment,
        });
      });
    },
  );

  type IUserSubjectContribution = Static<typeof UserSubjectContribution>;
  const UserSubjectContribution = t.Object(
    {
      id: t.Integer(),
      type: t.Integer({
        description: '修改类型。`1` 正常修改， `11` 合并，`103` 锁定/解锁 `104` 未知',
      }),
      subjectID: t.Integer(),
      name: t.String(),
      commitMessage: t.String(),
      createdAt: t.Integer({ description: 'unix timestamp seconds' }),
    },
    { $id: 'UserSubjectContribution' },
  );

  app.addSchema(UserSubjectContribution);

  app.get(
    '/users/:username/contributions/subjects',
    {
      schema: {
        tags: [Tag.Wiki],
        operationId: 'getUserContributedSubjects',
        summary: '获取用户 wiki 条目编辑记录',
        params: t.Object({
          username: t.String(),
        }),
        querystring: t.Object({
          limit: t.Optional(
            t.Integer({ default: 20, minimum: 1, maximum: 100, description: 'max 100' }),
          ),
          offset: t.Optional(t.Integer({ default: 0, minimum: 0, description: 'min 0' })),
        }),
        security: [{ [Security.CookiesSession]: [] }, { [Security.OAuth2]: [] }],
        response: {
          200: res.Paged(res.Ref(UserSubjectContribution)),
          404: res.Ref(res.Error, {
            'x-examples': formatErrors(new NotFoundError('user')),
          }),
        },
      },
    },
    async ({ params: { username }, query: { limit = 20, offset = 0 } }) => {
      const user = await fetcher.fetchSlimUserByUsername(username);
      if (!user) {
        throw new NotFoundError('user');
      }

      const [{ count = 0 } = {}] = await db
        .select({ count: op.count(schema.chiiSubjectRev.subjectID) })
        .from(schema.chiiSubjectRev)
        .where(op.eq(schema.chiiSubjectRev.creatorID, user.id));

      const history = await db
        .select()
        .from(schema.chiiSubjectRev)
        .where(op.eq(schema.chiiSubjectRev.creatorID, user.id))
        .orderBy(op.desc(schema.chiiSubjectRev.revId))
        .offset(offset)
        .limit(limit);

      const revisions = history.map((r) => {
        return {
          id: r.revId,
          type: r.type,
          subjectID: r.subjectID,
          name: r.name,
          commitMessage: r.commitMessage,
          createdAt: r.createdAt,
        } satisfies IUserSubjectContribution;
      });

      return {
        total: count,
        data: revisions,
      };
    },
  );
}
