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
    .from(schema.chiiTimeline)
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
