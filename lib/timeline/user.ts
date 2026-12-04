import { db, op, schema } from '@app/drizzle';

export async function getTimelineUser(
  uid: number,
  limit: number,
  until?: number,
): Promise<number[]> {
  const data = await db
    .select({ id: schema.chiiTimeline.id })
    .from(schema.chiiTimeline)
    .where(
      op.and(
        until === undefined ? undefined : op.lt(schema.chiiTimeline.id, until),
        op.eq(schema.chiiTimeline.uid, uid),
      ),
    )
    .orderBy(op.desc(schema.chiiTimeline.id))
    .limit(limit);
  return data.map((d) => d.id);
}
