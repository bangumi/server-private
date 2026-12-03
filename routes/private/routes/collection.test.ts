import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { db, op, schema } from '@app/drizzle';
import { emptyAuth } from '@app/lib/auth/index.ts';
import { producer } from '@app/lib/kafka.ts';
import { getEpStatus } from '@app/lib/subject/ep.ts';
import {
  CollectionPrivacy,
  CollectionType,
  EpisodeCollectionStatus,
} from '@app/lib/subject/type.ts';
import { createTestServer } from '@app/tests/utils.ts';

import { setup } from './collection.ts';

async function resetSubjectInterest() {
  await db
    .delete(schema.chiiSubjectInterests)
    .where(
      op.and(
        op.eq(schema.chiiSubjectInterests.uid, 382951),
        op.eq(schema.chiiSubjectInterests.subjectID, 12),
      ),
    );
  await db
    .delete(schema.chiiEpStatus)
    .where(op.and(op.eq(schema.chiiEpStatus.uid, 382951), op.eq(schema.chiiEpStatus.sid, 12)));
  // reset collection count
  await db
    .update(schema.chiiSubjects)
    .set({
      wish: 1159,
      collect: 4534,
      doing: 215,
    })
    .where(op.eq(schema.chiiSubjects.id, 12));
  // reset rating count
  await db
    .update(schema.chiiSubjectFields)
    .set({
      rate10: 168,
    })
    .where(op.eq(schema.chiiSubjectFields.id, 12));
}

describe('subject collection', () => {
  beforeEach(async () => {
    await resetSubjectInterest();
  });

  afterEach(async () => {
    await resetSubjectInterest();
  });

  test('should get subject collections', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 382951,
        emailVerified: true,
      },
    });
    await app.register(setup);
    const res = await app.inject({
      method: 'get',
      url: '/collections/subjects',
      query: { limit: '2', offset: '0' },
    });
    expect(res.json()).toMatchSnapshot();
  });

  test('should create subject collection', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 382951,
        emailVerified: true,
      },
    });
    await app.register(setup);
    const res = await app.inject({
      method: 'put',
      url: '/collections/subjects/12',
      body: {
        type: CollectionType.Doing,
        rate: 10,
        comment: 'test',
        private: false,
        progress: true,
      },
    });
    expect(res.statusCode).toBe(200);
    const [collection] = await db
      .select()
      .from(schema.chiiSubjectInterests)
      .where(
        op.and(
          op.eq(schema.chiiSubjectInterests.uid, 382951),
          op.eq(schema.chiiSubjectInterests.subjectID, 12),
        ),
      );
    expect(collection).toBeDefined();
    expect(collection?.type).toBe(CollectionType.Doing);
    expect(collection?.epStatus).toBe(0);
    expect(collection?.volStatus).toBe(0);
    expect(collection?.rate).toBe(10);
    expect(collection?.comment).toBe('test');
    expect(collection?.privacy).toBe(CollectionPrivacy.Public);
    const [subject] = await db
      .select()
      .from(schema.chiiSubjects)
      .where(op.eq(schema.chiiSubjects.id, 12));
    expect(subject?.doing).toBe(216);
    const [subjectFields] = await db
      .select()
      .from(schema.chiiSubjectFields)
      .where(op.eq(schema.chiiSubjectFields.id, 12));
    expect(subjectFields?.rate10).toBe(169);
  });

  describe('subject collection updates', () => {
    const app = createTestServer({ auth: { login: true, userID: 382951 } });
    const url = '/collections/subjects/12';
    const subjectInterestFilter = op.and(
      op.eq(schema.chiiSubjectInterests.uid, 382951),
      op.eq(schema.chiiSubjectInterests.subjectID, 12),
    );

    beforeAll(async () => {
      await app.register(setup);
    });
    afterAll(async () => {
      await app.close();
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    async function getSubjectInterest() {
      const [collection] = await db
        .select()
        .from(schema.chiiSubjectInterests)
        .where(subjectInterestFilter);
      return collection;
    }

    test('should preserve omitted ratings and comments when changing collection status', async () => {
      const comment = 'original comment';
      const created = await app.inject({
        method: 'put',
        url,
        body: { type: CollectionType.Doing, rate: 10, comment },
      });
      expect(created.statusCode).toBe(200);
      const send = vi.spyOn(producer, 'send');

      for (const { body, collect, hasComment, rate10 } of [
        {
          body: { type: CollectionType.Collect },
          collect: { type: CollectionType.Collect, rate: 10, comment },
          hasComment: 1,
          rate10: 169,
        },
        {
          body: { type: CollectionType.Doing, rate: 0, comment: '' },
          collect: { type: CollectionType.Doing, rate: 0, comment: '' },
          hasComment: 0,
          rate10: 168,
        },
      ]) {
        send.mockClear();
        const res = await app.inject({ method: 'put', url, body });
        expect(res.statusCode).toBe(200);
        expect(await getSubjectInterest()).toMatchObject({ ...collect, hasComment });
        const [subjectFields] = await db
          .select({ rate10: schema.chiiSubjectFields.rate10 })
          .from(schema.chiiSubjectFields)
          .where(op.eq(schema.chiiSubjectFields.id, 12));
        expect(subjectFields?.rate10).toBe(rate10);
        expect(send).toHaveBeenCalledExactlyOnceWith('timeline', '382951', expect.any(String));
        expect(JSON.parse(send.mock.lastCall?.[2] ?? 'null')).toMatchObject({
          op: 'subject',
          message: { collect },
        });
      }
    });

    test('should clear the rating when switching to wish', async () => {
      const created = await app.inject({
        method: 'put',
        url,
        body: { type: CollectionType.Doing, rate: 10 },
      });
      expect(created.statusCode).toBe(200);
      const send = vi.spyOn(producer, 'send');

      const res = await app.inject({
        method: 'put',
        url,
        body: { type: CollectionType.Wish },
      });
      expect(res.statusCode).toBe(200);
      expect(await getSubjectInterest()).toMatchObject({
        type: CollectionType.Wish,
        rate: 0,
      });
      const [subjectFields] = await db
        .select({ rate10: schema.chiiSubjectFields.rate10 })
        .from(schema.chiiSubjectFields)
        .where(op.eq(schema.chiiSubjectFields.id, 12));
      expect(subjectFields?.rate10).toBe(168);
      expect(JSON.parse(send.mock.lastCall?.[2] ?? 'null')).toMatchObject({
        op: 'subject',
        message: { collect: { type: CollectionType.Wish, rate: 0 } },
      });
    });

    test('should keep a blocked collection from becoming public without changing its comment', async () => {
      const created = await app.inject({
        method: 'put',
        url,
        body: { type: CollectionType.Doing, comment: 'original comment' },
      });
      expect(created.statusCode).toBe(200);
      await db
        .update(schema.chiiSubjectInterests)
        .set({ privacy: CollectionPrivacy.Ban })
        .where(subjectInterestFilter);
      const send = vi.spyOn(producer, 'send');

      const res = await app.inject({
        method: 'put',
        url,
        body: { type: CollectionType.Collect, private: false },
      });
      expect(res.statusCode).toBe(200);
      expect(await getSubjectInterest()).toMatchObject({
        type: CollectionType.Collect,
        privacy: CollectionPrivacy.Ban,
      });
      expect(send).not.toHaveBeenCalled();
    });
  });

  test('should reject reading collections without read:collection scope', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 382951,
        scope: ['write:collection'],
      },
    });
    await app.register(setup);
    const res = await app.inject({
      method: 'get',
      url: '/collections/subjects',
    });
    expect(res.statusCode).toBe(403);
  });

  test('should reject request from token without write:collection scope', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 382951,
        scope: ['write:indices'],
      },
    });
    await app.register(setup);
    const res = await app.inject({
      method: 'put',
      url: '/collections/subjects/12',
      body: {
        type: CollectionType.Doing,
        rate: 10,
        comment: 'test',
        private: false,
        progress: true,
      },
    });
    expect(res.statusCode).toBe(403);
  });

  test('should create subject collection with write:collection scope', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 382951,
        scope: ['write:collection'],
      },
    });
    await app.register(setup);
    const res = await app.inject({
      method: 'put',
      url: '/collections/subjects/12',
      body: {
        type: CollectionType.Doing,
        rate: 10,
        comment: 'test',
        private: false,
        progress: true,
      },
    });
    expect(res.statusCode).toBe(200);
  });

  test('should create subject collection with progress', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 382951,
        emailVerified: true,
      },
    });
    await app.register(setup);
    const res = await app.inject({
      method: 'put',
      url: '/collections/subjects/12',
      body: {
        type: CollectionType.Collect,
        progress: true,
      },
    });
    expect(res.statusCode).toBe(200);
    const [collection] = await db
      .select()
      .from(schema.chiiSubjectInterests)
      .where(
        op.and(
          op.eq(schema.chiiSubjectInterests.uid, 382951),
          op.eq(schema.chiiSubjectInterests.subjectID, 12),
        ),
      );
    expect(collection).toBeDefined();
    expect(collection?.type).toBe(CollectionType.Collect);
    expect(collection?.epStatus).toBe(27);
    expect(collection?.volStatus).toBe(0);
    expect(collection?.privacy).toBe(CollectionPrivacy.Public);
    const [subject] = await db
      .select()
      .from(schema.chiiSubjects)
      .where(op.eq(schema.chiiSubjects.id, 12));
    expect(subject?.collect).toBe(4535);
  });

  test('should revoke episode progress', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 382951,
        emailVerified: true,
      },
    });
    await app.register(setup);
    const send = vi.spyOn(producer, 'send');

    let res = await app.inject({
      method: 'put',
      url: '/collections/subjects/12',
      body: {
        type: CollectionType.Doing,
      },
    });
    expect(res.statusCode).toBe(200);

    res = await app.inject({
      method: 'patch',
      url: '/collections/episodes/1027',
      body: { type: EpisodeCollectionStatus.Done },
    });
    expect(res.statusCode).toBe(200);
    let status = await getEpStatus(382951, 12);
    expect(status.get(1027)?.type).toBe(EpisodeCollectionStatus.Done);

    send.mockClear();
    res = await app.inject({
      method: 'patch',
      url: '/collections/episodes/1027',
      body: { type: EpisodeCollectionStatus.None },
    });
    expect(res.statusCode).toBe(200);
    status = await getEpStatus(382951, 12);
    expect(status.get(1027)).toBeUndefined();
    // 撤销不产生时间线，下游 TimelineWriter 不接受 None 状态
    expect(send).not.toHaveBeenCalled();
  });
});

describe('character collection', () => {
  test('should get character collections', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 382951,
        emailVerified: true,
      },
    });
    await app.register(setup);
    const res = await app.inject({
      method: 'get',
      url: '/collections/characters',
      query: { limit: '2', offset: '0' },
    });
    expect(res.json()).toMatchSnapshot();
  });
});

describe('person collection', () => {
  test('should get person collections', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 382951,
        emailVerified: true,
      },
    });
    await app.register(setup);
    const res = await app.inject({
      method: 'get',
      url: '/collections/persons',
      query: { limit: '2', offset: '0' },
    });
    expect(res.json()).toMatchSnapshot();
  });
});

describe('index collection', () => {
  test('should get index collections', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 382951,
        emailVerified: true,
      },
    });
    await app.register(setup);
    const res = await app.inject({
      method: 'get',
      url: '/collections/indexes',
      query: { limit: '2', offset: '0' },
    });
    expect(res.json()).toMatchSnapshot();
  });
});

describe('friends subject collections', () => {
  test('should get friends subject collections', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 287622,
      },
    });
    await app.register(setup);
    const res = await app.inject({
      method: 'get',
      url: '/me/friends/subject-collections',
      query: { subjectType: '2', limit: '10', offset: '0' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Array.isArray(body.data)).toBe(true);
    expect(typeof body.total).toBe('number');
    for (const item of body.data) {
      expect(item).toMatchObject({
        user: expect.objectContaining({ id: expect.any(Number) }),
        subject: expect.objectContaining({ type: 2 }),
        collectionType: expect.any(Number),
        updatedAt: expect.any(Number),
      });
    }
  });

  test('should require login for friends subject collections', async () => {
    const app = createTestServer();
    await app.register(setup);
    const res = await app.inject({
      method: 'get',
      url: '/me/friends/subject-collections',
      query: { subjectType: '2' },
    });
    expect(res.statusCode).toBe(401);
  });

  test('should require subjectType for friends subject collections', async () => {
    const app = createTestServer({
      auth: {
        ...emptyAuth(),
        login: true,
        userID: 287622,
      },
    });
    await app.register(setup);
    const res = await app.inject({
      method: 'get',
      url: '/me/friends/subject-collections',
    });
    expect(res.statusCode).toBe(400);
  });
});
