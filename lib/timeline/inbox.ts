import { db, op, schema } from '@app/drizzle';

import {
  cacheGlobalTimelineIDs,
  getCachedGlobalTimelineIDs,
  TIMELINE_LIST_CACHE_LIMIT,
} from './cache.ts';
import { TimelineCat, type TimelineListOptions } from './type.ts';

export async function getTimelineInbox(
  uid: number,
  limit: number,
  options?: TimelineListOptions,
): Promise<number[]> {
  const { until, cat, type } = options ?? {};
  const cacheGlobal = uid === 0 && until === undefined && cat === undefined && type === undefined;
  if (cacheGlobal) {
    const cached = await getCachedGlobalTimelineIDs();
    if (cached !== undefined) {
      return cached.slice(0, limit);
    }
  }

  let usePrimaryIndex = false;
  const conditions = [];
  if (uid > 0) {
    const friendIDs = await db
      .select({ fid: schema.chiiFriends.fid })
      .from(schema.chiiFriends)
      .where(op.eq(schema.chiiFriends.uid, uid))
      .then((data) => data.map((d) => d.fid));
    // 对于没有好友的用户，返回全站时间线
    if (friendIDs.length === 0) {
      return getTimelineInbox(0, limit, options);
    }
    // 自己的动态也在需要首页显示
    friendIDs.push(uid);
    conditions.push(op.inArray(schema.chiiTimeline.uid, friendIDs));
    // 对齐 PHP TimelineCore::PersonalTmlUpdate：好友数较多且未细分 type 时，
    // 对全站/收藏/进度限定 PRIMARY 反向扫描，避免 query_tml_cat 多好友 range + filesort
    if (
      type === undefined &&
      friendIDs.length >= 10 &&
      (cat === undefined || cat === TimelineCat.Subject || cat === TimelineCat.Progress)
    ) {
      usePrimaryIndex = true;
    }
  }
  if (until !== undefined) {
    conditions.push(op.lt(schema.chiiTimeline.id, until));
  }
  if (cat !== undefined) {
    conditions.push(op.eq(schema.chiiTimeline.cat, cat));
  }
  if (type !== undefined) {
    conditions.push(op.eq(schema.chiiTimeline.type, type));
  }
  const data = await db
    .select({ id: schema.chiiTimeline.id })
    .from(schema.chiiTimeline, usePrimaryIndex ? { useIndex: ['PRIMARY'] } : undefined)
    .where(conditions.length > 0 ? op.and(...conditions) : undefined)
    .orderBy(op.desc(schema.chiiTimeline.id))
    .limit(cacheGlobal ? TIMELINE_LIST_CACHE_LIMIT : limit);
  const ids = data.map((d) => d.id);
  if (cacheGlobal) {
    await cacheGlobalTimelineIDs(ids);
  }
  return ids.slice(0, limit);
}
