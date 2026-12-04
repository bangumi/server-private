import { db, op, schema } from '@app/drizzle';

import {
  cacheGlobalTimelineIDs,
  getCachedGlobalTimelineIDs,
  TIMELINE_LIST_CACHE_LIMIT,
} from './cache.ts';

export async function getTimelineInbox(
  uid: number,
  limit: number,
  until?: number,
): Promise<number[]> {
  const cacheGlobal = uid === 0 && until === undefined;
  if (cacheGlobal) {
    const cached = await getCachedGlobalTimelineIDs();
    if (cached !== undefined) {
      return cached.slice(0, limit);
    }
  }

  const conditions = [];
  if (uid > 0) {
    const friendIDs = await db
      .select({ fid: schema.chiiFriends.fid })
      .from(schema.chiiFriends)
      .where(op.eq(schema.chiiFriends.uid, uid))
      .then((data) => data.map((d) => d.fid));
    // 对于没有好友的用户，返回全站时间线
    if (friendIDs.length === 0) {
      return getTimelineInbox(0, limit, until);
    }
    // 自己的动态也在需要首页显示
    friendIDs.push(uid);
    conditions.push(op.inArray(schema.chiiTimeline.uid, friendIDs));
  }
  if (until !== undefined) {
    conditions.push(op.lt(schema.chiiTimeline.id, until));
  }
  const data = await db
    .select({ id: schema.chiiTimeline.id })
    .from(schema.chiiTimeline)
    .where(conditions.length > 0 ? op.and(...conditions) : undefined)
    .orderBy(op.desc(schema.chiiTimeline.id))
    .limit(cacheGlobal ? TIMELINE_LIST_CACHE_LIMIT : limit);
  const ids = data.map((d) => d.id);
  if (cacheGlobal) {
    await cacheGlobalTimelineIDs(ids);
  }
  return ids.slice(0, limit);
}
