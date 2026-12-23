import { gql } from 'graphql-tag';
import { createMercuriusTestClient } from 'mercurius-integration-testing';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

import { db, op, schema } from '@app/drizzle';
import * as auth from '@app/lib/auth/index.ts';
import redis from '@app/lib/redis.ts';
import { createServer } from '@app/lib/server.ts';
import { getPrivacyCacheKey } from '@app/lib/user/cache.ts';
import { patchPrivacyRaw, serializePrivacyRaw } from '@app/lib/user/privacy.ts';

const testClient = createMercuriusTestClient(await createServer(), { url: '/v0/graphql' });
const authUserID = 382951;
let originalPrivacy = '';

beforeAll(async () => {
  const [field] = await db
    .select({ privacy: schema.chiiUserFields.privacy })
    .from(schema.chiiUserFields)
    .where(op.eq(schema.chiiUserFields.uid, authUserID))
    .limit(1);
  // eslint-disable-next-line unicorn/no-top-level-assignment-in-function -- test setup
  originalPrivacy = field?.privacy ?? '';
  await db
    .update(schema.chiiUserFields)
    .set({
      privacy: serializePrivacyRaw(
        patchPrivacyRaw(originalPrivacy, { preferences: { showNsfwSubject: true } }),
      ),
    })
    .where(op.eq(schema.chiiUserFields.uid, authUserID));
  await redis.del(getPrivacyCacheKey(authUserID));
});

afterAll(async () => {
  await db
    .update(schema.chiiUserFields)
    .set({ privacy: originalPrivacy })
    .where(op.eq(schema.chiiUserFields.uid, authUserID));
  await redis.del(getPrivacyCacheKey(authUserID));
});

describe('subject', () => {
  test('should get', async () => {
    await expect(
      testClient.query(gql`
        query {
          subject(id: 8) {
            name_cn
          }
        }
      `),
    ).resolves.toEqual({
      data: {
        subject: { name_cn: 'Code Geass 反叛的鲁路修R2' },
      },
    });
  });

  test('should not found', async () => {
    await expect(
      testClient.query(gql`
        query {
          subject(id: 4040404) {
            name_cn
          }
        }
      `),
    ).resolves.toEqual({
      data: {
        subject: null,
      },
    });
  });

  test('should return object for authorized request', async () => {
    await expect(
      testClient.query(
        gql`
          query {
            subject(id: 16) {
              id
            }
          }
        `,
        {
          headers: { authorization: 'Bearer a_development_access_token' },
        },
      ),
    ).resolves.toEqual({
      data: {
        subject: { id: 16 },
      },
    });
  });

  test('should return null for non-authorized request', async () => {
    await expect(
      testClient.query(gql`
        query {
          subject(id: 16) {
            name_cn
          }
        }
      `),
    ).resolves.toEqual({
      data: {
        subject: null,
      },
    });
  });

  const episodeCollections = gql`
    query {
      subject(id: 8) {
        episodes(limit: 3) {
          id
          viewer_collection {
            type
            updated_at
          }
        }
      }
    }
  `;

  test('should return the current episode status and its timestamp', async ({ onTestFinished }) => {
    const [row] = await db.insert(schema.chiiEpStatus).values({
      uid: authUserID,
      sid: 8,
      status: JSON.stringify({
        522: { eid: '522', type: 2, updated_at: { 1: 100, 2: 200, 3: 250 } },
        523: { eid: '523', type: 1 },
      }),
      updatedAt: 300,
    });
    onTestFinished(async () => {
      await db.delete(schema.chiiEpStatus).where(op.eq(schema.chiiEpStatus.id, row.insertId));
    });

    await expect(
      testClient.query(episodeCollections, {
        headers: { authorization: 'Bearer a_development_access_token' },
      }),
    ).resolves.toEqual({
      data: {
        subject: {
          episodes: [
            { id: 522, viewer_collection: { type: 2, updated_at: 200 } },
            { id: 523, viewer_collection: { type: 1, updated_at: 0 } },
            { id: 524, viewer_collection: { type: 0, updated_at: 0 } },
          ],
        },
      },
    });
  });

  test('should keep episodes visible without collection access', async ({ onTestFinished }) => {
    const expected = {
      data: {
        subject: {
          episodes: [
            { id: 522, viewer_collection: null },
            { id: 523, viewer_collection: null },
            { id: 524, viewer_collection: null },
          ],
        },
      },
    };
    await expect(testClient.query(episodeCollections)).resolves.toEqual(expected);

    const byHeader = vi.spyOn(auth, 'byHeader').mockResolvedValueOnce({
      ...auth.emptyAuth(),
      login: true,
      userID: authUserID,
      scope: ['write:collection'],
    });
    onTestFinished(() => byHeader.mockRestore());
    await expect(testClient.query(episodeCollections)).resolves.toEqual(expected);
  });

  test('should get episodes, limit', async () => {
    const res = await testClient.query(gql`
      query {
        subject(id: 8) {
          id
          episodes(limit: 3) {
            id
          }
        }
      }
    `);

    expect(res.data.subject.id).toBe(8);
    expect(res.data.subject.episodes).toHaveLength(3);
  });

  test('should get episodes, -offset', async () => {
    const res = await testClient.query(gql`
      query {
        subject(id: 8) {
          id
          episodes(offset: -3) {
            id
          }
        }
      }
    `);

    expect(res.data.subject.id).toBe(8);
    expect(res.data.subject.episodes).toHaveLength(3);
  });

  test('should subject tags', async () => {
    const res = await testClient.query(gql`
      query {
        subject(id: 8) {
          tags(limit: 3) {
            name
            count
          }
        }
      }
    `);

    expect(res.data.subject).toMatchSnapshot();
  });

  test('should subject relations', async () => {
    const res = await testClient.query(gql`
      query {
        subject(id: 12) {
          relations(limit: 1) {
            relation
            subject {
              id
              name
            }
          }
        }
      }
    `);

    expect(res.data.subject.relations[0].relation).toBe(1004);
    expect(res.data.subject.relations[0].subject.id).toBe(11);
  });

  test('should subject relations with exclude', async () => {
    const res = await testClient.query(gql`
      query {
        subject(id: 12) {
          relations(limit: 1, excludeTypes: [1004]) {
            relation
            subject {
              id
              name
            }
          }
        }
      }
    `);

    expect(res.data.subject.relations).toHaveLength(0);
  });

  test('should subject characters', async () => {
    const res = await testClient.query(gql`
      query {
        subject(id: 12) {
          characters(limit: 3) {
            character {
              id
              name
            }
            order
            type
          }
        }
      }
    `);

    expect(res).toMatchSnapshot();
  });

  test('should subject persons', async () => {
    const res = await testClient.query(gql`
      query {
        subject(id: 12) {
          persons(limit: 3) {
            person {
              id
              name
            }
            position
          }
        }
      }
    `);

    expect(res).toMatchSnapshot();
  });

  test('should subject topics', async () => {
    const res = await testClient.query(gql`
      query {
        subject(id: 12) {
          topics(limit: 1) {
            id
            creator {
              id
              username
              nickname
            }
            created_at
            title
            replies
            state
            display
          }
        }
      }
    `);

    expect(res).toMatchSnapshot();
  });
});
