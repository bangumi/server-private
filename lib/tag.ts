import { DateTime } from 'luxon';

import { op, schema, type Txn } from '@app/drizzle';
import { dam } from '@app/lib/dam';

export type TagCat = (typeof TagCat)[keyof typeof TagCat];
export const TagCat = Object.freeze({
  Subject: 0,
  Entry: 1,
  Doujin: 2,
  Meta: 3,
});

// 标签名会原样输出到未转义的旧站模板里，这些字符会破坏 HTML/属性/内联 JS 上下文
const unsafeTagChars = /[<>"'\\]/;

export function validateTags(tags: string[]): string[] {
  const result = new Set<string>();
  for (const tag of tags) {
    const t = tag.trim().normalize('NFKC');
    if (t.length < 2) {
      continue;
    }
    if (unsafeTagChars.test(t)) {
      continue;
    }
    if (dam.needReview(t)) {
      continue;
    }
    result.add(t);
    if (result.size >= 10) {
      break;
    }
  }
  return [...result].toSorted();
}

/**
 * 插入用户收藏标签，需要在事务中执行
 *
 * @param t - 事务
 * @param uid - 用户ID
 * @param cat - 标签分类
 * @param type - 标签类型
 * @param mid - 条目 ID 等
 * @param tags - 输入的标签
 * @returns 清理后的标签
 */
export async function insertUserTags(
  t: Txn,
  uid: number,
  cat: TagCat,
  type: number,
  mid: number,
  tags: string[],
): Promise<string[]> {
  tags = validateTags(tags);

  const where = op.and(
    op.eq(schema.chiiTagList.userID, uid),
    op.eq(schema.chiiTagList.cat, cat),
    op.eq(schema.chiiTagList.type, type),
    op.eq(schema.chiiTagList.mainID, mid),
  );

  const oldTagRows = await t
    .select({ tagID: schema.chiiTagList.tagID })
    .from(schema.chiiTagList)
    .where(where);
  await t.delete(schema.chiiTagList).where(where);

  const tagIDs = await ensureTags(t, cat, type, tags);
  const tids = Object.values(tagIDs).toSorted();

  if (tids.length > 0) {
    const now = DateTime.now().toUnixInteger();
    await t.insert(schema.chiiTagList).values(
      tids.map((id) => ({
        tagID: id,
        userID: uid,
        cat,
        type,
        mainID: mid,
        createdAt: now,
      })),
    );
  }

  const affected = [...new Set([...oldTagRows.map((row) => row.tagID), ...tids])];
  if (affected.length > 0) {
    await updateTagResult(t, affected);
  }
  return tags;
}

export async function updateTagResult(t: Txn, tagIDs: number[]) {
  const now = DateTime.now().toUnixInteger();
  const counts = await t
    .select({
      tagID: schema.chiiTagList.tagID,
      count: op.count(schema.chiiTagList.tagID),
    })
    .from(schema.chiiTagList)
    .where(op.inArray(schema.chiiTagList.tagID, tagIDs))
    .groupBy(schema.chiiTagList.tagID);
  const countMap = new Map(counts.map((c) => [c.tagID, c.count]));
  for (const tagID of tagIDs) {
    await t
      .update(schema.chiiTagIndex)
      .set({
        count: countMap.get(tagID) ?? 0,
        updatedAt: now,
      })
      .where(op.eq(schema.chiiTagIndex.id, tagID))
      .limit(1);
  }
}

export async function ensureTags(
  t: Txn,
  cat: TagCat,
  type: number,
  tags: string[],
): Promise<Record<string, number>> {
  const tagIDs: Record<string, number> = {};
  if (tags.length === 0) {
    return tagIDs;
  }

  const existTags = await t
    .select()
    .from(schema.chiiTagIndex)
    .where(
      op.and(
        op.eq(schema.chiiTagIndex.cat, cat),
        op.eq(schema.chiiTagIndex.type, type),
        op.inArray(schema.chiiTagIndex.name, tags),
      ),
    );
  for (const tag of existTags) {
    tagIDs[tag.name] = tag.id;
  }

  const now = DateTime.now().toUnixInteger();
  const insertTags = tags.filter((tag) => !tagIDs[tag]);
  if (insertTags.length > 0) {
    const insertResult = await t
      .insert(schema.chiiTagIndex)
      .values(
        insertTags.map((tag) => ({
          name: tag,
          cat: cat,
          type: type,
          count: 0,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .$returningId();
    for (const [idx, r] of insertResult.entries()) {
      const tag = insertTags[idx];
      if (tag) {
        tagIDs[tag] = r.id;
      }
    }
  }
  return tagIDs;
}
