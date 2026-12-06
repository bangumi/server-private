import { afterEach, describe, expect, test, vi } from 'vitest';

import redis from '@app/lib/redis.ts';
import { getItemCacheKey, TIMELINE_EVENT_CHANNEL } from '@app/lib/timeline/cache';

import { handle } from './timeline.ts';
import { EventOp, type KafkaMessage } from './type.ts';

const timeline = {
  tml_id: 123,
  tml_uid: 456,
  tml_cat: 5,
  tml_dateline: 1_700_000_000,
};

function createMessage(op: EventOp): KafkaMessage {
  return {
    topic: 'debezium.chii.bangumi.chii_timeline',
    key: JSON.stringify({ tml_id: timeline.tml_id }),
    value: Buffer.from(
      JSON.stringify({
        op,
        before: op === EventOp.Delete ? timeline : null,
        after: op === EventOp.Create ? timeline : null,
      }),
    ),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('timeline event', () => {
  test('should only publish an SSE event on create', async () => {
    const publishSpy = vi.spyOn(redis, 'publish').mockResolvedValue(1);
    const deleteSpy = vi.spyOn(redis, 'del');

    await handle(createMessage(EventOp.Create));

    expect(publishSpy).toHaveBeenCalledExactlyOnceWith(
      TIMELINE_EVENT_CHANNEL,
      JSON.stringify({ tml_id: timeline.tml_id, cat: timeline.tml_cat, uid: timeline.tml_uid }),
    );
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  test('should invalidate only the item cache on update', async () => {
    const deleteSpy = vi.spyOn(redis, 'del').mockResolvedValue(1);
    const publishSpy = vi.spyOn(redis, 'publish');

    await handle(createMessage(EventOp.Update));

    expect(deleteSpy).toHaveBeenCalledExactlyOnceWith(getItemCacheKey(timeline.tml_id));
    expect(publishSpy).not.toHaveBeenCalled();
  });

  test('should invalidate only the item cache on delete', async () => {
    const deleteSpy = vi.spyOn(redis, 'del').mockResolvedValue(1);
    const publishSpy = vi.spyOn(redis, 'publish');

    await handle(createMessage(EventOp.Delete));

    expect(deleteSpy).toHaveBeenCalledExactlyOnceWith(getItemCacheKey(timeline.tml_id));
    expect(publishSpy).not.toHaveBeenCalled();
  });
});
