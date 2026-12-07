import { db, op, schema } from '@app/drizzle';

import type { TimelineListOptions } from './type.ts';

export async function getTimelineUser(
  uid: number,
  limit: number,
  options?: TimelineListOptions,
): Promise<number[]> {
  const { until, cat, type } = options ?? {};
  const data = await db
    .select({ id: schema.chiiTimeline.id })
    // 对齐 PHP：无分类筛选时限定 tml_uid，避免在多个 uid 前缀索引间误选
    .from(schema.chiiTimeline, cat === undefined ? { useIndex: ['tml_uid'] } : undefined)
    .where(
      op.and(
        until === undefined ? undefined : op.lt(schema.chiiTimeline.id, until),
        op.eq(schema.chiiTimeline.uid, uid),
        cat === undefined ? undefined : op.eq(schema.chiiTimeline.cat, cat),
        type === undefined ? undefined : op.eq(schema.chiiTimeline.type, type),
      ),
    )
    .orderBy(op.desc(schema.chiiTimeline.id))
    .limit(limit);
  return data.map((d) => d.id);
}
