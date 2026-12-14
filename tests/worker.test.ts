import { eq } from 'drizzle-orm';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { stripeEvents } from '../src/db/schema.js';
import { claimEvent, markDead, resetForReplay, storeEvent } from '../src/events/store.js';
import { createQueue, enqueueEvent, type QueueSettings } from '../src/queue/queue.js';
import { processEvent } from '../src/worker/process-event.js';
import { startWorker } from '../src/worker/start.js';
import { closeTestDb, resetDb, testDatabaseUrl, testDb } from './helpers/db.js';
import { subscriptionEvent } from './helpers/stripe.js';

const db = testDb();
beforeEach(() => resetDb(db));
afterAll(() => closeTestDb());

const config: Config = {
  databaseUrl: '',
  stripeWebhookSecret: 'whsec_test',
  adminApiKey: 'a'.repeat(32),
  priceIdBasic: 'price_basic',
  priceIdPro: 'price_pro',
  port: 3000,
};
const brokenConfig: Config = { ...config, priceIdBasic: 'price_renamed' };

const status = async (id: string) => (await db.select().from(stripeEvents).where(eq(stripeEvents.id, id)))[0];

describe('processEvent', () => {
  it('processes a pending event', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, event);
    expect(await processEvent(db, event.id, config)).toBe('processed');
    const row = await status(event.id);
    expect(row?.status).toBe('processed');
    expect(row?.attempts).toBe(1);
  });

  it('second call skips a processed event', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, event);
    await processEvent(db, event.id, config);
    expect(await processEvent(db, event.id, config)).toBe('skipped');
  });

  it('failure records the error, rolls back state and rethrows', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, event);
    await expect(processEvent(db, event.id, brokenConfig)).rejects.toThrow(/price_basic/);
    const row = await status(event.id);
    expect(row?.status).toBe('failed');
    expect(row?.lastError).toMatch(/price_basic/);
  });

  it('replay after fix', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, event);
    await expect(processEvent(db, event.id, brokenConfig)).rejects.toThrow();
    await markDead(db, event.id);
    expect(await resetForReplay(db, event.id)).toBe('ok');
    expect(await processEvent(db, event.id, config)).toBe('processed');
  });

  it('row stuck in processing is processed on retry', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, event);
    await claimEvent(db, event.id); // worker "crashed" after claiming
    expect(await processEvent(db, event.id, config)).toBe('processed');
    expect((await status(event.id))?.attempts).toBe(2);
  });
});

describe('queue wiring', () => {
  it('an event that keeps failing ends dead', { timeout: 60_000 }, async () => {
    const settings: QueueSettings = {
      name: 'test-events',
      deadLetterName: 'test-events-dead',
      retryLimit: 1,
      retryDelay: 0,
      retryBackoff: false,
      pollingIntervalSeconds: 0.5,
    };
    const boss: PgBoss = await createQueue(testDatabaseUrl(), settings);
    const stop = await startWorker(boss, db, brokenConfig, settings);
    try {
      const event = subscriptionEvent('customer.subscription.created');
      await storeEvent(db, event);
      await enqueueEvent(boss, event.id, settings);
      await expect
        .poll(async () => (await status(event.id))?.status, { timeout: 30_000, interval: 250 })
        .toBe('dead');
      expect((await status(event.id))?.attempts).toBe(2);
    } finally {
      await stop();
      await boss.stop({ graceful: false });
    }
  });
});
