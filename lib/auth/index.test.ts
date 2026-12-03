import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { db, op, schema } from '@app/drizzle';

import { byUserID, comparePassword, invalidateUserCache, UserGroup } from './index.ts';

describe('compare password', () => {
  test('should pass', async () => {
    const hashed = '$2a$12$GA5Pr9GhsyLJcSPoTpYBY.JqTzYZb2nfgSeZ1EK38bfgk/Rykkvuq';
    const input = 'lovemeplease';
    await expect(comparePassword(hashed, input)).resolves.toBe(true);
  });

  test('should not pass', async () => {
    const hashed = '$2a$12$GA5Pr9GhsyLJcSPoTpYBY.JqTzYZb2nfgSeZ1EK38bfgk/Rykkvuq';
    const input = 'lovemeplease1';
    await expect(comparePassword(hashed, input)).resolves.toBe(false);
  });
});

describe('email verification', () => {
  const testUserID = 900_101;

  beforeEach(async () => {
    await invalidateUserCache(testUserID);
    await db.delete(schema.chiiUserFields).where(op.eq(schema.chiiUserFields.uid, testUserID));
    await db.delete(schema.chiiUsers).where(op.eq(schema.chiiUsers.id, testUserID));
    await db.insert(schema.chiiUsers).values({
      id: testUserID,
      nickname: '',
      avatar: '',
      groupid: UserGroup.Normal,
      newNotify: 0,
      sign: '',
      passwordCrypt: '',
      acl: '',
    });
  });

  afterEach(async () => {
    await invalidateUserCache(testUserID);
    await db.delete(schema.chiiUserFields).where(op.eq(schema.chiiUserFields.uid, testUserID));
    await db.delete(schema.chiiUsers).where(op.eq(schema.chiiUsers.id, testUserID));
  });

  test('should treat accounts without verify dateline as verified', async () => {
    await db.insert(schema.chiiUserFields).values({
      uid: testUserID,
      site: '',
      location: '',
      bio: '',
      homepage: '',
      privacy: '',
      blocklist: '',
      emailVerified: 0,
      emailVerifyDateline: 0,
    });

    await expect(byUserID(testUserID)).resolves.toMatchObject({ emailVerified: true });
  });

  test('should reject unverified email', async () => {
    await db.insert(schema.chiiUserFields).values({
      uid: testUserID,
      site: '',
      location: '',
      bio: '',
      homepage: '',
      privacy: '',
      blocklist: '',
      emailVerified: 0,
      emailVerifyDateline: 1_700_000_000,
    });

    await expect(byUserID(testUserID)).rejects.toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });
  });
});
