import {
  invalidateForceResetPasswordCache,
  invalidatePasswordCache,
  invalidateUserCache,
} from '@app/lib/auth/index.ts';
import redis from '@app/lib/redis.ts';
import { getPrivacyCacheKey, getSlimCacheKey } from '@app/lib/user/cache';
import { invalidateFriendshipCaches } from '@app/lib/user/utils.ts';

import { EventOp, type KafkaMessage } from './type';

interface UserPayload {
  op: EventOp;
  before?: {
    password_crypt: string;
  };
  after?: {
    password_crypt: string;
  };
}

interface UserKey {
  uid: number;
}

export async function handle({ key, value }: KafkaMessage) {
  const idx = JSON.parse(key) as UserKey;
  const payload = JSON.parse(value.toString()) as UserPayload;
  switch (payload.op) {
    case EventOp.Create: {
      break;
    }
    case EventOp.Update: {
      await redis.del(getSlimCacheKey(idx.uid));
      await invalidateUserCache(idx.uid);

      if (payload.before?.password_crypt !== payload.after?.password_crypt) {
        await invalidatePasswordCache(idx.uid);
      }
      break;
    }
    case EventOp.Delete: {
      await redis.del(getSlimCacheKey(idx.uid));
      await invalidateUserCache(idx.uid);
      await invalidatePasswordCache(idx.uid);
      break;
    }
    case EventOp.Snapshot: {
      break;
    }
  }
}

interface UserFieldsPayload {
  op: EventOp;
  before?: {
    reset_password_force: number;
    email_verified: number;
    email_verify_dateline: number;
  } | null;
  after?: {
    reset_password_force: number;
    email_verified: number;
    email_verify_dateline: number;
  } | null;
}

export async function handleFields({ key, value }: KafkaMessage) {
  const idx = JSON.parse(key) as UserKey;
  const payload = JSON.parse(value.toString()) as UserFieldsPayload;
  switch (payload.op) {
    case EventOp.Create:
    case EventOp.Update:
    case EventOp.Delete: {
      await redis.del(getPrivacyCacheKey(idx.uid));

      if (payload.before?.reset_password_force !== payload.after?.reset_password_force) {
        await invalidateForceResetPasswordCache(idx.uid);
      }

      const emailStateChanged =
        payload.op !== EventOp.Update ||
        payload.before?.email_verified !== payload.after?.email_verified ||
        payload.before?.email_verify_dateline !== payload.after?.email_verify_dateline;
      if (emailStateChanged) {
        await invalidateUserCache(idx.uid);
      }
      break;
    }
    case EventOp.Snapshot: {
      break;
    }
  }
}

interface FriendPayload {
  op: EventOp;
  before?: {
    frd_uid: number;
    frd_fid: number;
  };
  after?: {
    frd_uid: number;
    frd_fid: number;
  };
}

export async function handleFriend({ value }: KafkaMessage) {
  const payload = JSON.parse(value.toString()) as FriendPayload;
  const uid = payload.before?.frd_uid ?? payload.after?.frd_uid;
  const fid = payload.before?.frd_fid ?? payload.after?.frd_fid;

  if (!uid || !fid) {
    return;
  }
  switch (payload.op) {
    case EventOp.Create:
    case EventOp.Update:
    case EventOp.Delete: {
      await invalidateFriendshipCaches(uid, fid);
      break;
    }
    case EventOp.Snapshot: {
      break;
    }
  }
}
