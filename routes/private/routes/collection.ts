import { DateTime } from 'luxon';
import type { Static } from 'typebox';
import t from 'typebox';

import { db, decr, incr, op, type orm, schema } from '@app/drizzle';
import { Dam, dam } from '@app/lib/dam';
import { BadRequestError, NotFoundError, UnexpectedNotFoundError } from '@app/lib/error';
import { IndexPrivacy } from '@app/lib/index/types';
import { Security, Tag } from '@app/lib/openapi/index.ts';
import { PersonCat } from '@app/lib/person/type.ts';
import { markEpisodesAsWatched, updateSubjectEpisodeProgress } from '@app/lib/subject/ep';
import {
  CollectionPrivacy,
  CollectionType,
  EpisodeCollectionStatus,
  getCollectionTypeField,
  SubjectType,
} from '@app/lib/subject/type.ts';
import {
  completeSubjectProgress,
  updateSubjectCollectionCounts,
  updateSubjectRating,
} from '@app/lib/subject/utils.ts';
import { insertUserTags, TagCat } from '@app/lib/tag';
import { TimelineMonoCat, TimelineMonoType } from '@app/lib/timeline/type';
import { AsyncTimelineWriter } from '@app/lib/timeline/writer.ts';
import * as convert from '@app/lib/types/convert.ts';
import * as fetcher from '@app/lib/types/fetcher.ts';
import * as req from '@app/lib/types/req.ts';
import * as res from '@app/lib/types/res.ts';
import { fetchFriends } from '@app/lib/user/utils.ts';
import { LimitAction } from '@app/lib/utils/rate-limit';
import { requireEmailVerified, requireLogin, requireScope } from '@app/routes/hooks/pre-handler.ts';
import { rateLimit } from '@app/routes/hooks/rate-limit';
import type { App } from '@app/routes/type.ts';

export type IFriendSubjectCollectionActivity = Static<typeof FriendSubjectCollectionActivity>;
const FriendSubjectCollectionActivity = t.Object(
  {
    user: res.Ref(res.SlimUser),
    subject: res.Ref(res.SlimSubject),
    collectionType: res.Ref(res.CollectionType),
    updatedAt: t.Integer({ description: '收藏最后修改时间，unix time stamp in seconds' }),
  },
  { $id: 'FriendSubjectCollectionActivity', title: 'FriendSubjectCollectionActivity' },
);

// eslint-disable-next-line @typescript-eslint/require-await
export async function setup(app: App) {
  app.addSchema(FriendSubjectCollectionActivity);

  app.get(
    '/me/friends/subject-collections',
    {
      schema: {
        summary: '获取好友最近的条目收藏',
        operationId: 'getFriendsSubjectCollections',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['read:collection'] },
        ],
        querystring: t.Object({
          subjectType: req.Ref(req.SubjectType),
          limit: t.Optional(
            t.Integer({ default: 10, minimum: 1, maximum: 100, description: 'max 100' }),
          ),
          offset: t.Optional(t.Integer({ default: 0, minimum: 0, description: 'min 0' })),
        }),
        response: {
          200: res.Paged(res.Ref(FriendSubjectCollectionActivity)),
        },
      },
      preHandler: [
        requireLogin('get friends subject collections'),
        requireScope('read:collection'),
      ],
    },
    async ({ auth, query: { subjectType, limit = 10, offset = 0 } }) => {
      const friendIDs = await fetchFriends(auth.userID);
      if (friendIDs.length === 0) {
        return { data: [], total: 0 };
      }
      const conditions = [
        op.inArray(schema.chiiSubjectInterests.uid, friendIDs),
        op.eq(schema.chiiSubjectInterests.subjectType, subjectType),
        op.eq(schema.chiiSubjectInterests.privacy, CollectionPrivacy.Public),
        op.ne(schema.chiiSubjectInterests.type, 0),
        op.ne(schema.chiiSubjects.ban, 1),
        auth.allowNsfw ? undefined : op.eq(schema.chiiSubjects.nsfw, false),
      ];
      const [{ count = 0 } = {}] = await db
        .select({ count: op.count() })
        .from(schema.chiiSubjectInterests)
        .innerJoin(
          schema.chiiSubjects,
          op.eq(schema.chiiSubjectInterests.subjectID, schema.chiiSubjects.id),
        )
        .where(op.and(...conditions));
      const data = await db
        .select()
        .from(schema.chiiSubjectInterests)
        .innerJoin(
          schema.chiiSubjects,
          op.eq(schema.chiiSubjectInterests.subjectID, schema.chiiSubjects.id),
        )
        .where(op.and(...conditions))
        .orderBy(op.desc(schema.chiiSubjectInterests.updatedAt))
        .limit(limit)
        .offset(offset);
      const users = await fetcher.fetchSlimUsersByIDs(
        data.map((d) => d.chii_subject_interests.uid),
      );
      const subjects = await fetcher.fetchSlimSubjectsByIDs(
        data.map((d) => d.chii_subject_interests.subjectID),
        auth.allowNsfw,
      );
      const result: IFriendSubjectCollectionActivity[] = [];
      for (const d of data) {
        const interest = d.chii_subject_interests;
        const user = users[interest.uid];
        if (!user) {
          continue;
        }
        const subject = subjects[interest.subjectID];
        if (!subject) {
          continue;
        }
        result.push({
          user,
          subject,
          collectionType: interest.type,
          updatedAt: interest.updatedAt,
        });
      }
      return { data: result, total: count };
    },
  );

  app.get(
    '/collections/subjects',
    {
      schema: {
        summary: '获取当前用户的条目收藏',
        operationId: 'getMySubjectCollections',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['read:collection'] },
        ],
        querystring: t.Object({
          subjectType: t.Optional(req.Ref(req.SubjectType)),
          type: t.Optional(req.Ref(req.CollectionType)),
          since: t.Optional(t.Integer({ minimum: 0, description: '起始时间戳' })),
          limit: t.Optional(
            t.Integer({ default: 20, minimum: 1, maximum: 100, description: 'max 100' }),
          ),
          offset: t.Optional(t.Integer({ default: 0, minimum: 0, description: 'min 0' })),
        }),
        response: {
          200: res.Paged(res.Ref(res.Subject)),
        },
      },
      preHandler: [requireLogin('get my subject collections'), requireScope('read:collection')],
    },
    async ({ auth, query: { subjectType, type, since, limit = 20, offset = 0 } }) => {
      const conditions = op.and(
        op.eq(schema.chiiSubjectInterests.uid, auth.userID),
        subjectType ? op.eq(schema.chiiSubjectInterests.subjectType, subjectType) : undefined,
        type
          ? op.eq(schema.chiiSubjectInterests.type, type)
          : op.ne(schema.chiiSubjectInterests.type, 0),
        since ? op.gte(schema.chiiSubjectInterests.updatedAt, since) : undefined,
        op.ne(schema.chiiSubjects.ban, 1),
        op.eq(schema.chiiSubjectFields.redirect, 0),
        auth.allowNsfw ? undefined : op.eq(schema.chiiSubjects.nsfw, false),
      );

      const [{ count = 0 } = {}] = await db
        .select({ count: op.count() })
        .from(schema.chiiSubjectInterests)
        .innerJoin(
          schema.chiiSubjects,
          op.eq(schema.chiiSubjectInterests.subjectID, schema.chiiSubjects.id),
        )
        .innerJoin(
          schema.chiiSubjectFields,
          op.eq(schema.chiiSubjects.id, schema.chiiSubjectFields.id),
        )
        .where(conditions);

      const data = await db
        .select()
        .from(schema.chiiSubjectInterests)
        .innerJoin(
          schema.chiiSubjects,
          op.eq(schema.chiiSubjectInterests.subjectID, schema.chiiSubjects.id),
        )
        .innerJoin(
          schema.chiiSubjectFields,
          op.eq(schema.chiiSubjects.id, schema.chiiSubjectFields.id),
        )
        .where(conditions)
        .orderBy(op.desc(schema.chiiSubjectInterests.updatedAt))
        .limit(limit)
        .offset(offset);

      const collections = data.map((d) => {
        const interest = convert.toSubjectInterest(d.chii_subject_interests);
        const subject = convert.toSubject(d.chii_subjects, d.chii_subject_fields);
        return {
          ...subject,
          interest,
        };
      });

      return {
        data: collections,
        total: count,
      };
    },
  );

  app.patch(
    '/collections/subjects/:subjectID',
    {
      schema: {
        summary: '更新条目进度',
        operationId: 'updateSubjectProgress',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['write:collection'] },
        ],
        params: t.Object({
          subjectID: t.Integer(),
        }),
        body: req.Ref(req.UpdateSubjectProgress),
        response: {
          200: t.Object({}),
          429: res.Ref(res.Error),
        },
      },
      preHandler: [
        requireLogin('update subject progress'),
        requireScope('write:collection'),
        requireEmailVerified('modify collection'),
      ],
    },
    async ({ ip, auth, params: { subjectID }, body: { epStatus, volStatus } }) => {
      const subject = await fetcher.fetchSubjectByID(subjectID, auth.allowNsfw);
      if (!subject) {
        throw new NotFoundError(`subject ${subjectID}`);
      }
      const [interest] = await db
        .select()
        .from(schema.chiiSubjectInterests)
        .where(
          op.and(
            op.eq(schema.chiiSubjectInterests.uid, auth.userID),
            op.eq(schema.chiiSubjectInterests.subjectID, subjectID),
          ),
        )
        .limit(1);
      if (!interest) {
        throw new NotFoundError(`subject not collected`);
      }

      await rateLimit(LimitAction.Subject, auth.userID);

      await db.transaction(async (t) => {
        const toUpdate: Partial<orm.ISubjectInterest> = {};
        switch (subject.type) {
          case SubjectType.Anime:
          case SubjectType.Real: {
            if (epStatus === undefined) {
              break;
            }
            toUpdate.epStatus = epStatus;
            const episodes = await t
              .select({ id: schema.chiiEpisodes.id })
              .from(schema.chiiEpisodes)
              .where(
                op.and(
                  op.eq(schema.chiiEpisodes.subjectID, subjectID),
                  // 只更新 main 类型的章节
                  op.eq(schema.chiiEpisodes.type, 0),
                  op.eq(schema.chiiEpisodes.ban, 0),
                ),
              )
              .orderBy(op.asc(schema.chiiEpisodes.type), op.asc(schema.chiiEpisodes.sort))
              .limit(epStatus);
            const episodeIDs = episodes.map((e) => e.id);
            if (episodeIDs.length === 0) {
              break;
            }
            await markEpisodesAsWatched(t, auth.userID, subjectID, episodeIDs, true);
            break;
          }
          case SubjectType.Book: {
            if (epStatus !== undefined) {
              toUpdate.epStatus = epStatus;
            }
            if (volStatus !== undefined) {
              toUpdate.volStatus = volStatus;
            }
            break;
          }
          default: {
            throw new BadRequestError(`subject not supported for progress`);
          }
        }

        if (Object.keys(toUpdate).length === 0) {
          throw new BadRequestError('no update');
        }
        toUpdate.updatedAt = DateTime.now().toUnixInteger();
        toUpdate.updateIp = ip;
        await t
          .update(schema.chiiSubjectInterests)
          .set(toUpdate)
          .where(
            op.and(
              op.eq(schema.chiiSubjectInterests.uid, auth.userID),
              op.eq(schema.chiiSubjectInterests.subjectID, subjectID),
            ),
          )
          .limit(1);
      });

      await AsyncTimelineWriter.progressSubject({
        uid: auth.userID,
        subject: {
          id: subject.id,
          type: subject.type,
          eps: subject.eps,
          volumes: subject.volumes,
        },
        collect: {
          epsUpdate: epStatus,
          volsUpdate: volStatus,
        },
        createdAt: DateTime.now().toUnixInteger(),
        source: auth.source,
      });
      return {};
    },
  );

  app.put(
    '/collections/subjects/:subjectID',
    {
      schema: {
        summary: '新增或修改条目收藏',
        operationId: 'updateSubjectCollection',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['write:collection'] },
        ],
        params: t.Object({
          subjectID: t.Integer(),
        }),
        body: req.Ref(req.CollectSubject),
        response: {
          200: t.Object({}),
          429: res.Ref(res.Error),
        },
      },
      preHandler: [
        requireLogin('update subject collection'),
        requireScope('write:collection'),
        requireEmailVerified('modify collection'),
      ],
    },
    async ({
      ip,
      auth,
      params: { subjectID },
      body: { type, rate, comment, private: priv, tags, progress },
    }) => {
      const slimSubject = await fetcher.fetchSlimSubjectByID(subjectID, auth.allowNsfw);
      if (!slimSubject) {
        throw new NotFoundError(`subject ${subjectID}`);
      }
      let privacy: number | undefined;
      if (priv !== undefined) {
        privacy = priv ? CollectionPrivacy.Private : CollectionPrivacy.Public;
      }
      if (comment) {
        if (!Dam.allCharacterPrintable(comment)) {
          throw new BadRequestError('comment contains invalid invisible character');
        }
        comment = comment.normalize('NFC');
        if (comment.length > 380) {
          throw new BadRequestError('comment too long');
        }
      }
      if (
        auth.permission.ban_subject_interest ||
        (comment && (dam.needReview(comment) || auth.permission.ban_post))
      ) {
        privacy = CollectionPrivacy.Ban;
      }

      await rateLimit(LimitAction.Subject, auth.userID);

      let needTimeline = false;
      let interestID = 0;
      await db.transaction(async (t) => {
        if (tags !== undefined) {
          tags = await insertUserTags(
            t,
            auth.userID,
            TagCat.Subject,
            slimSubject.type,
            subjectID,
            tags,
          );
        }

        const [subject] = await t
          .select()
          .from(schema.chiiSubjects)
          .where(op.eq(schema.chiiSubjects.id, subjectID))
          .limit(1);
        if (!subject) {
          throw new UnexpectedNotFoundError(`subject ${subjectID}`);
        }
        let needUpdateRate = false;
        const [interest] = await t
          .select()
          .from(schema.chiiSubjectInterests)
          .where(
            op.and(
              op.eq(schema.chiiSubjectInterests.uid, auth.userID),
              op.eq(schema.chiiSubjectInterests.subjectID, subjectID),
            ),
          )
          .limit(1);
        let oldRate = 0;
        if (rate === undefined) {
          rate = 0;
        }
        if (interest) {
          interestID = interest.id;
          oldRate = interest.rate;
          const oldType = interest.type;
          const oldPrivacy = interest.privacy;
          if (privacy === undefined) {
            privacy = oldPrivacy;
          }
          const toUpdate: Partial<orm.ISubjectInterest> = {};
          if (type && oldType !== type) {
            needTimeline = true;
            const now = DateTime.now().toUnixInteger();
            toUpdate.type = type;
            toUpdate.updatedAt = now;
            toUpdate.updateIp = ip;
            toUpdate[`${getCollectionTypeField(type)}Dateline`] = now;
            //若收藏类型改变,则更新数据
            await updateSubjectCollectionCounts(t, subjectID, type, oldType);
            if (progress && type === CollectionType.Collect) {
              await completeSubjectProgress(t, auth.userID, subject, toUpdate);
            }
          }
          if (oldRate !== rate) {
            needUpdateRate = true;
            toUpdate.rate = rate;
          }
          if (comment !== undefined) {
            toUpdate.comment = comment;
          }
          if (oldPrivacy !== privacy) {
            needUpdateRate = true;
            toUpdate.privacy = privacy;
          }
          if (tags !== undefined) {
            toUpdate.tag = tags.join(' ');
          }
          if (Object.keys(toUpdate).length > 0) {
            await t
              .update(schema.chiiSubjectInterests)
              .set(toUpdate)
              .where(
                op.and(
                  op.eq(schema.chiiSubjectInterests.uid, auth.userID),
                  op.eq(schema.chiiSubjectInterests.subjectID, subjectID),
                ),
              )
              .limit(1);
          }
        } else {
          if (!type) {
            throw new BadRequestError('type is required on new subject interest');
          }
          if (privacy === undefined) {
            privacy = CollectionPrivacy.Public;
          }
          const now = DateTime.now().toUnixInteger();
          const toInsert: typeof schema.chiiSubjectInterests.$inferInsert = {
            uid: auth.userID,
            subjectID,
            subjectType: slimSubject.type,
            rate,
            type,
            hasComment: comment ? 1 : 0,
            comment: comment ?? '',
            tag: tags?.join(' ') ?? '',
            epStatus: 0,
            volStatus: 0,
            wishDateline: 0,
            doingDateline: 0,
            collectDateline: 0,
            onHoldDateline: 0,
            droppedDateline: 0,
            createIp: ip,
            updateIp: ip,
            updatedAt: now,
            privacy,
          };
          if (progress && type === CollectionType.Collect) {
            await completeSubjectProgress(t, auth.userID, subject, toInsert);
          }
          const field = getCollectionTypeField(type);
          toInsert[`${field}Dateline`] = now;
          const [result] = await t.insert(schema.chiiSubjectInterests).values(toInsert);
          interestID = result.insertId;
          needTimeline = true;
          if (rate) {
            needUpdateRate = true;
          }
          if (type) {
            // 收藏计数＋1
            await updateSubjectCollectionCounts(t, subjectID, type);
          }
        }

        // 更新评分
        if (needUpdateRate) {
          await updateSubjectRating(t, subjectID, oldRate, rate);
        }
      });

      // 插入时间线
      if (needTimeline && type && privacy === CollectionPrivacy.Public) {
        await AsyncTimelineWriter.subject({
          uid: auth.userID,
          subject: {
            id: slimSubject.id,
            type: slimSubject.type,
          },
          collect: {
            id: interestID,
            type,
            rate: rate ?? 0,
            comment: comment ?? '',
          },
          createdAt: DateTime.now().toUnixInteger(),
          source: auth.source,
        });
      }
      return {};
    },
  );

  app.patch(
    '/collections/episodes/:episodeID',
    {
      schema: {
        summary: '更新章节进度',
        operationId: 'updateEpisodeProgress',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['write:collection'] },
        ],
        params: t.Object({
          episodeID: t.Integer(),
        }),
        body: req.Ref(req.UpdateEpisodeProgress),
        response: {
          200: t.Object({}),
          429: res.Ref(res.Error),
        },
      },
      preHandler: [
        requireLogin('update episode progress'),
        requireScope('write:collection'),
        requireEmailVerified('modify collection'),
      ],
    },
    async ({ auth, params: { episodeID }, body: { type, batch } }) => {
      const episode = await fetcher.fetchEpisodeByID(episodeID);
      if (!episode) {
        throw new NotFoundError(`episode ${episodeID}`);
      }
      const subject = await fetcher.fetchSubjectByID(episode.subjectID, auth.allowNsfw);
      if (!subject) {
        throw new NotFoundError(`subject ${episode.subjectID}`);
      }
      switch (subject.type) {
        case SubjectType.Anime:
        case SubjectType.Real: {
          break;
        }
        default: {
          throw new BadRequestError('subject not supported for progress');
        }
      }
      if (type === undefined) {
        if (batch) {
          type = EpisodeCollectionStatus.Done;
        } else {
          throw new BadRequestError('type is required on single update');
        }
      }

      await rateLimit(LimitAction.Episode, auth.userID);

      const now = DateTime.now().toUnixInteger();
      await db.transaction(async (t) => {
        const [interest] = await t
          .select()
          .from(schema.chiiSubjectInterests)
          .where(
            op.and(
              op.eq(schema.chiiSubjectInterests.uid, auth.userID),
              op.eq(schema.chiiSubjectInterests.subjectID, episode.subjectID),
            ),
          )
          .limit(1);
        if (!interest) {
          throw new BadRequestError(`subject not collected`);
        }
        let watchedEpisodes: number;
        if (batch) {
          const episodes = await t
            .select({ id: schema.chiiEpisodes.id })
            .from(schema.chiiEpisodes)
            .where(
              op.and(
                op.eq(schema.chiiEpisodes.subjectID, episode.subjectID),
                op.eq(schema.chiiEpisodes.type, 0),
                op.lte(schema.chiiEpisodes.sort, episode.sort),
              ),
            )
            .orderBy(op.asc(schema.chiiEpisodes.type), op.asc(schema.chiiEpisodes.sort));
          const episodeIDs = episodes.map((e) => e.id);
          if (episodeIDs.length === 0) {
            throw new BadRequestError('no episodes to update');
          }
          watchedEpisodes = await markEpisodesAsWatched(
            t,
            auth.userID,
            episode.subjectID,
            episodeIDs,
            false,
          );
        } else {
          watchedEpisodes = await updateSubjectEpisodeProgress(
            t,
            auth.userID,
            episode.subjectID,
            episodeID,
            type,
          );
        }
        await t
          .update(schema.chiiSubjectInterests)
          .set({
            epStatus: watchedEpisodes,
            updatedAt: now,
          })
          .where(
            op.and(
              op.eq(schema.chiiSubjectInterests.uid, auth.userID),
              op.eq(schema.chiiSubjectInterests.subjectID, episode.subjectID),
            ),
          )
          .limit(1);

        if (interest.privacy !== CollectionPrivacy.Public) {
          return;
        }
        if (batch) {
          await AsyncTimelineWriter.progressSubject({
            uid: auth.userID,
            subject: {
              id: subject.id,
              type: subject.type,
              eps: subject.eps,
              volumes: subject.volumes,
            },
            collect: {
              epsUpdate: watchedEpisodes,
            },
            createdAt: now,
            source: auth.source,
          });
        } else if (type !== EpisodeCollectionStatus.None) {
          await AsyncTimelineWriter.progressEpisode({
            uid: auth.userID,
            subject: {
              id: subject.id,
              type: subject.type,
            },
            episode: {
              id: episode.id,
              status: type,
            },
            createdAt: now,
            source: auth.source,
          });
        }
      });
      return {};
    },
  );

  app.get(
    '/collections/characters',
    {
      schema: {
        summary: '获取当前用户的角色收藏',
        operationId: 'getMyCharacterCollections',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['read:collection'] },
        ],
        querystring: t.Object({
          limit: t.Optional(
            t.Integer({ default: 20, minimum: 1, maximum: 100, description: 'max 100' }),
          ),
          offset: t.Optional(t.Integer({ default: 0, minimum: 0, description: 'min 0' })),
        }),
        response: {
          200: res.Paged(res.Ref(res.Character)),
        },
      },
      preHandler: [requireLogin('get my character collections'), requireScope('read:collection')],
    },
    async ({ auth, query: { limit = 20, offset = 0 } }) => {
      const conditions = op.and(
        op.eq(schema.chiiPersonCollects.cat, PersonCat.Character),
        op.eq(schema.chiiPersonCollects.uid, auth.userID),
        op.ne(schema.chiiCharacters.ban, 1),
        op.eq(schema.chiiCharacters.redirect, 0),
        auth.allowNsfw ? undefined : op.eq(schema.chiiCharacters.nsfw, false),
      );

      const [{ count = 0 } = {}] = await db
        .select({ count: op.count() })
        .from(schema.chiiPersonCollects)
        .innerJoin(
          schema.chiiCharacters,
          op.eq(schema.chiiPersonCollects.mid, schema.chiiCharacters.id),
        )
        .where(conditions);

      const data = await db
        .select()
        .from(schema.chiiPersonCollects)
        .innerJoin(
          schema.chiiCharacters,
          op.eq(schema.chiiPersonCollects.mid, schema.chiiCharacters.id),
        )
        .where(conditions)
        .orderBy(op.desc(schema.chiiPersonCollects.createdAt))
        .limit(limit)
        .offset(offset);
      const collection = data.map((d) => {
        const character = convert.toCharacter(d.chii_characters);
        return {
          ...character,
          collectedAt: d.chii_person_collects.createdAt,
        };
      });

      return {
        data: collection,
        total: count,
      };
    },
  );

  app.put(
    '/collections/characters/:characterID',
    {
      schema: {
        summary: '新增角色收藏',
        operationId: 'addCharacterCollection',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['write:collection'] },
        ],
        params: t.Object({
          characterID: t.Integer(),
        }),
        response: {
          200: t.Object({}),
          429: res.Ref(res.Error),
        },
      },
      preHandler: [
        requireLogin('add character collection'),
        requireScope('write:collection'),
        requireEmailVerified('modify collection'),
      ],
    },
    async ({ auth, params: { characterID } }) => {
      const character = await fetcher.fetchSlimCharacterByID(characterID);
      if (!character) {
        throw new NotFoundError(`character ${characterID}`);
      }

      await rateLimit(LimitAction.Character, auth.userID);

      const createdAt = DateTime.now().toUnixInteger();

      await db.transaction(async (t) => {
        const [previous] = await t
          .select()
          .from(schema.chiiPersonCollects)
          .where(
            op.and(
              op.eq(schema.chiiPersonCollects.cat, PersonCat.Character),
              op.eq(schema.chiiPersonCollects.uid, auth.userID),
              op.eq(schema.chiiPersonCollects.mid, characterID),
            ),
          )
          .limit(1);
        if (previous) {
          return;
        }
        await t.insert(schema.chiiPersonCollects).values({
          cat: PersonCat.Character,
          uid: auth.userID,
          mid: characterID,
          createdAt,
        });
        await t
          .update(schema.chiiCharacters)
          .set({
            collects: incr(schema.chiiCharacters.collects),
          })
          .where(op.eq(schema.chiiCharacters.id, characterID))
          .limit(1);
        await AsyncTimelineWriter.mono({
          uid: auth.userID,
          cat: TimelineMonoCat.Character,
          type: TimelineMonoType.Collected,
          id: characterID,
          name: character.name,
          createdAt,
          source: auth.source,
        });
      });
      return {};
    },
  );

  app.delete(
    '/collections/characters/:characterID',
    {
      schema: {
        summary: '删除角色收藏',
        operationId: 'deleteCharacterCollection',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['write:collection'] },
        ],
        params: t.Object({
          characterID: t.Integer(),
        }),
        response: {
          200: t.Object({}),
          429: res.Ref(res.Error),
        },
      },
      preHandler: [
        requireLogin('remove character collection'),
        requireScope('write:collection'),
        requireEmailVerified('modify collection'),
      ],
    },
    async ({ auth, params: { characterID } }) => {
      const character = await fetcher.fetchSlimCharacterByID(characterID);
      if (!character) {
        throw new NotFoundError(`character ${characterID}`);
      }

      await rateLimit(LimitAction.Character, auth.userID);

      await db.transaction(async (t) => {
        const [previous] = await t
          .select()
          .from(schema.chiiPersonCollects)
          .where(
            op.and(
              op.eq(schema.chiiPersonCollects.cat, PersonCat.Character),
              op.eq(schema.chiiPersonCollects.uid, auth.userID),
              op.eq(schema.chiiPersonCollects.mid, characterID),
            ),
          )
          .limit(1);
        if (!previous) {
          return;
        }
        await t
          .delete(schema.chiiPersonCollects)
          .where(op.eq(schema.chiiPersonCollects.id, previous.id))
          .limit(1);
        await t
          .update(schema.chiiCharacters)
          .set({
            collects: decr(schema.chiiCharacters.collects),
          })
          .where(op.eq(schema.chiiCharacters.id, characterID))
          .limit(1);
      });
      return {};
    },
  );

  app.get(
    '/collections/persons',
    {
      schema: {
        summary: '获取当前用户的人物收藏',
        operationId: 'getMyPersonCollections',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['read:collection'] },
        ],
        querystring: t.Object({
          limit: t.Optional(
            t.Integer({ default: 20, minimum: 1, maximum: 100, description: 'max 100' }),
          ),
          offset: t.Optional(t.Integer({ default: 0, minimum: 0, description: 'min 0' })),
        }),
        response: {
          200: res.Paged(res.Ref(res.Person)),
        },
      },
      preHandler: [requireLogin('get my person collections'), requireScope('read:collection')],
    },
    async ({ auth, query: { limit = 20, offset = 0 } }) => {
      const conditions = op.and(
        op.eq(schema.chiiPersonCollects.cat, PersonCat.Person),
        op.eq(schema.chiiPersonCollects.uid, auth.userID),
        op.ne(schema.chiiPersons.ban, 1),
        op.eq(schema.chiiPersons.redirect, 0),
        auth.allowNsfw ? undefined : op.eq(schema.chiiPersons.nsfw, false),
      );

      const [{ count = 0 } = {}] = await db
        .select({ count: op.count() })
        .from(schema.chiiPersonCollects)
        .innerJoin(schema.chiiPersons, op.eq(schema.chiiPersonCollects.mid, schema.chiiPersons.id))
        .where(conditions);

      const data = await db
        .select()
        .from(schema.chiiPersonCollects)
        .innerJoin(schema.chiiPersons, op.eq(schema.chiiPersonCollects.mid, schema.chiiPersons.id))
        .where(conditions)
        .orderBy(op.desc(schema.chiiPersonCollects.createdAt))
        .limit(limit)
        .offset(offset);
      const collection = data.map((d) => {
        const person = convert.toPerson(d.chii_persons);
        return {
          ...person,
          collectedAt: d.chii_person_collects.createdAt,
        };
      });

      return {
        data: collection,
        total: count,
      };
    },
  );

  app.put(
    '/collections/persons/:personID',
    {
      schema: {
        summary: '新增人物收藏',
        operationId: 'addPersonCollection',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['write:collection'] },
        ],
        params: t.Object({
          personID: t.Integer(),
        }),
        response: {
          200: t.Object({}),
          429: res.Ref(res.Error),
        },
      },
      preHandler: [
        requireLogin('add person collection'),
        requireScope('write:collection'),
        requireEmailVerified('modify collection'),
      ],
    },
    async ({ auth, params: { personID } }) => {
      const person = await fetcher.fetchSlimPersonByID(personID);
      if (!person) {
        throw new NotFoundError(`person ${personID}`);
      }

      await rateLimit(LimitAction.Person, auth.userID);

      const createdAt = DateTime.now().toUnixInteger();

      await db.transaction(async (t) => {
        const [previous] = await t
          .select()
          .from(schema.chiiPersonCollects)
          .where(
            op.and(
              op.eq(schema.chiiPersonCollects.cat, PersonCat.Person),
              op.eq(schema.chiiPersonCollects.uid, auth.userID),
              op.eq(schema.chiiPersonCollects.mid, personID),
            ),
          )
          .limit(1);
        if (previous) {
          return;
        }
        await t.insert(schema.chiiPersonCollects).values({
          cat: PersonCat.Person,
          uid: auth.userID,
          mid: personID,
          createdAt,
        });
        await t
          .update(schema.chiiPersons)
          .set({
            collects: incr(schema.chiiPersons.collects),
          })
          .where(op.eq(schema.chiiPersons.id, personID))
          .limit(1);
        await AsyncTimelineWriter.mono({
          uid: auth.userID,
          cat: TimelineMonoCat.Person,
          type: TimelineMonoType.Collected,
          id: personID,
          name: person.name,
          createdAt,
          source: auth.source,
        });
      });
      return {};
    },
  );

  app.delete(
    '/collections/persons/:personID',
    {
      schema: {
        summary: '删除人物收藏',
        operationId: 'deletePersonCollection',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['write:collection'] },
        ],
        params: t.Object({
          personID: t.Integer(),
        }),
        response: {
          200: t.Object({}),
          429: res.Ref(res.Error),
        },
      },
      preHandler: [
        requireLogin('delete person collection'),
        requireScope('write:collection'),
        requireEmailVerified('modify collection'),
      ],
    },
    async ({ auth, params: { personID } }) => {
      const person = await fetcher.fetchSlimPersonByID(personID);
      if (!person) {
        throw new NotFoundError(`person ${personID}`);
      }

      await rateLimit(LimitAction.Person, auth.userID);

      await db.transaction(async (t) => {
        const [previous] = await t
          .select()
          .from(schema.chiiPersonCollects)
          .where(
            op.and(
              op.eq(schema.chiiPersonCollects.cat, PersonCat.Person),
              op.eq(schema.chiiPersonCollects.uid, auth.userID),
              op.eq(schema.chiiPersonCollects.mid, personID),
            ),
          )
          .limit(1);
        if (!previous) {
          return;
        }
        await t
          .delete(schema.chiiPersonCollects)
          .where(op.eq(schema.chiiPersonCollects.id, previous.id))
          .limit(1);
        await t
          .update(schema.chiiPersons)
          .set({
            collects: decr(schema.chiiPersons.collects),
          })
          .where(op.eq(schema.chiiPersons.id, personID))
          .limit(1);
      });
      return {};
    },
  );

  app.get(
    '/collections/indexes',
    {
      schema: {
        summary: '获取当前用户的目录收藏',
        operationId: 'getMyIndexCollections',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['read:collection'] },
        ],
        querystring: t.Object({
          limit: t.Optional(
            t.Integer({ default: 20, minimum: 1, maximum: 100, description: 'max 100' }),
          ),
          offset: t.Optional(t.Integer({ default: 0, minimum: 0, description: 'min 0' })),
        }),
        response: {
          200: res.Paged(res.Ref(res.Index)),
        },
      },
      preHandler: [requireLogin('get my index collections'), requireScope('read:collection')],
    },
    async ({ auth, query: { limit = 20, offset = 0 } }) => {
      const conditions = op.and(
        op.eq(schema.chiiIndexCollects.uid, auth.userID),
        op.eq(schema.chiiIndexes.ban, IndexPrivacy.Normal),
      );

      const [{ count = 0 } = {}] = await db
        .select({ count: op.count() })
        .from(schema.chiiIndexCollects)
        .innerJoin(schema.chiiIndexes, op.eq(schema.chiiIndexCollects.mid, schema.chiiIndexes.id))
        .where(conditions);

      const data = await db
        .select()
        .from(schema.chiiIndexCollects)
        .innerJoin(schema.chiiIndexes, op.eq(schema.chiiIndexCollects.mid, schema.chiiIndexes.id))
        .where(conditions)
        .orderBy(op.desc(schema.chiiIndexCollects.createdAt))
        .limit(limit)
        .offset(offset);
      const collection = data.map((d) => {
        const index = convert.toIndex(d.chii_index);
        return {
          ...index,
          collectedAt: d.chii_index_collects.createdAt,
        };
      });

      return {
        data: collection,
        total: count,
      };
    },
  );

  app.put(
    '/collections/indexes/:indexID',
    {
      schema: {
        summary: '新增目录收藏',
        operationId: 'addIndexCollection',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['write:collection'] },
        ],
        params: t.Object({
          indexID: t.Integer(),
        }),
        response: {
          200: t.Object({}),
          429: res.Ref(res.Error),
        },
      },
      preHandler: [
        requireLogin('add index collection'),
        requireScope('write:collection'),
        requireEmailVerified('modify collection'),
      ],
    },
    async ({ auth, params: { indexID } }) => {
      const index = await fetcher.fetchSlimIndexByID(indexID);
      if (!index) {
        throw new NotFoundError(`index ${indexID}`);
      }

      await rateLimit(LimitAction.Index, auth.userID);

      await db.transaction(async (t) => {
        const [previous] = await t
          .select()
          .from(schema.chiiIndexCollects)
          .where(
            op.and(
              op.eq(schema.chiiIndexCollects.uid, auth.userID),
              op.eq(schema.chiiIndexCollects.mid, indexID),
            ),
          )
          .limit(1);
        if (previous) {
          return;
        }
        await t.insert(schema.chiiIndexCollects).values({
          uid: auth.userID,
          mid: indexID,
          createdAt: DateTime.now().toUnixInteger(),
        });
        await t
          .update(schema.chiiIndexes)
          .set({
            collects: incr(schema.chiiIndexes.collects),
          })
          .where(op.eq(schema.chiiIndexes.id, indexID))
          .limit(1);
      });
      return {};
    },
  );

  app.delete(
    '/collections/indexes/:indexID',
    {
      schema: {
        summary: '删除目录收藏',
        operationId: 'deleteIndexCollection',
        tags: [Tag.Collection],
        security: [
          { [Security.CookiesSession]: [], [Security.HTTPBearer]: [] },
          { [Security.OAuth2]: ['write:collection'] },
        ],
        params: t.Object({
          indexID: t.Integer(),
        }),
        response: {
          200: t.Object({}),
          429: res.Ref(res.Error),
        },
      },
      preHandler: [
        requireLogin('delete index collection'),
        requireScope('write:collection'),
        requireEmailVerified('modify collection'),
      ],
    },
    async ({ auth, params: { indexID } }) => {
      const index = await fetcher.fetchSlimIndexByID(indexID);
      if (!index) {
        throw new NotFoundError(`index ${indexID}`);
      }

      await rateLimit(LimitAction.Index, auth.userID);

      await db.transaction(async (t) => {
        const [previous] = await t
          .select()
          .from(schema.chiiIndexCollects)
          .where(
            op.and(
              op.eq(schema.chiiIndexCollects.uid, auth.userID),
              op.eq(schema.chiiIndexCollects.mid, indexID),
            ),
          )
          .limit(1);
        if (!previous) {
          return;
        }
        await t
          .delete(schema.chiiIndexCollects)
          .where(op.eq(schema.chiiIndexCollects.id, previous.id))
          .limit(1);
        await t
          .update(schema.chiiIndexes)
          .set({
            collects: decr(schema.chiiIndexes.collects),
          })
          .where(op.eq(schema.chiiIndexes.id, indexID))
          .limit(1);
      });
      return {};
    },
  );
}
