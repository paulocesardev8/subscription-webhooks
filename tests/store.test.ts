import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { stripeEvents } from '../src/db/schema.js';
import {
  claimEvent,
  listEvents,
  markDead,
  markFailed,
  markProcessed,
  resetForReplay,
  storeEvent,
} from '../src/events/store.js';
import { closeTestDb, resetDb, testDb } from './helpers/db.js';
import { subscriptionEvent } from './helpers/stripe.js';

const db = testDb();
beforeEach(() => resetDb(db));
afterAll(() => closeTestDb());

const row = async (id: string) => (await db.select().from(stripeEvents).where(eq(stripeEvents.id, id)))[0];

describe('event store', () => {
  it('stores a new event as pending', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    expect(await storeEvent(db, event)).toBe('stored');
    const stored = await row(event.id);
    expect(stored?.status).toBe('pending');
    expect(stored?.type).toBe('customer.subscription.created');
    expect(stored?.stripeCreatedAt.getTime()).toBe(event.created * 1000);
  });

  it('second delivery is a duplicate', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, event);
    expect(await storeEvent(db, event)).toBe('duplicate');
    expect(await db.select().from(stripeEvents)).toHaveLength(1);
  });

  it('concurrent deliveries store once', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    const results = await Promise.all([storeEvent(db, event), storeEvent(db, event)]);
    expect(results.sort()).toEqual(['duplicate', 'stored']);
    expect(await db.select().from(stripeEvents)).toHaveLength(1);
  });

  it('claimEvent increments attempts and refuses processed', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, event);
    const claimed = await claimEvent(db, event.id);
    expect(claimed?.status).toBe('processing');
    expect(claimed?.attempts).toBe(1);
    await markProcessed(db, event.id, 'stale');
    expect(await claimEvent(db, event.id)).toBeNull();
    const done = await row(event.id);
    expect(done?.note).toBe('stale');
    expect(done?.processedAt).not.toBeNull();
  });

  it('claimEvent returns null for an unknown id', async () => {
    expect(await claimEvent(db, 'evt_missing')).toBeNull();
  });

  it('markFailed counts the attempt, keeps the error and allows another claim', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, event);
    await markFailed(db, event.id, 'boom');
    const failed = await row(event.id);
    expect(failed?.lastError).toBe('boom');
    expect(failed?.attempts).toBe(1);
    expect((await claimEvent(db, event.id))?.attempts).toBe(2);
  });

  it('resetForReplay only accepts failed or dead events', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, event);
    await markProcessed(db, event.id);
    expect(await resetForReplay(db, event.id)).toBe('not_replayable');

    const failing = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, failing);
    await markFailed(db, failing.id, 'boom');
    await markDead(db, failing.id);
    expect(await resetForReplay(db, failing.id)).toBe('ok');
    expect(await resetForReplay(db, event.id)).toBe('not_replayable');
    const reset = await row(failing.id);
    expect(reset?.status).toBe('pending');
    expect(reset?.lastError).toBeNull();
    expect(await resetForReplay(db, 'evt_missing')).toBe('not_found');
  });

  it('listEvents paginates with a cursor and filters by status', async () => {
    const events = [1, 2, 3].map(() => subscriptionEvent('customer.subscription.updated'));
    for (const e of events) await storeEvent(db, e);
    const page1 = await listEvents(db, { limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await listEvents(db, { limit: 2, cursor: page1.nextCursor ?? undefined });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    const ids = [...page1.items, ...page2.items].map((e) => e.id);
    expect(new Set(ids).size).toBe(3);

    await markFailed(db, events[0]!.id, 'boom');
    await markDead(db, events[0]!.id);
    const dead = await listEvents(db, { status: 'dead', limit: 10 });
    expect(dead.items.map((e) => e.id)).toEqual([events[0]!.id]);
  });
});
