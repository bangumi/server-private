import { logger } from '@app/lib/logger';
import redis from '@app/lib/redis.ts';
import { getItemCacheKey, TIMELINE_EVENT_CHANNEL } from '@app/lib/timeline/cache';

import { EventOp, type KafkaMessage } from './type';

interface Key {
  tml_id: number;
}

interface TimelineItem {
  tml_id: number;
  tml_uid: number;
  tml_cat: number;
  tml_dateline: number;
}

interface Payload {
  op: EventOp;
  before: TimelineItem | null;
  after: TimelineItem | null;
}

export async function handle({ key, value }: KafkaMessage) {
  const idx = JSON.parse(key) as Key;
  const payload = JSON.parse(value.toString()) as Payload;

  switch (payload.op) {
    case EventOp.Create: {
      if (!payload.after) {
        logger.error({ payload }, 'invalid timeline payload for create');
        return;
      }
      const tml = payload.after;
      await redis.publish(
        TIMELINE_EVENT_CHANNEL,
        JSON.stringify({ tml_id: tml.tml_id, cat: tml.tml_cat, uid: tml.tml_uid }),
      );
      break;
    }
    case EventOp.Delete: {
      await redis.del(getItemCacheKey(idx.tml_id));
      break;
    }
    case EventOp.Update: {
      await redis.del(getItemCacheKey(idx.tml_id));
      break;
    }
    case EventOp.Snapshot: {
      // do nothing
      break;
    }
  }
}
