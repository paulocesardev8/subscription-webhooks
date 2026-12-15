import { eq } from 'drizzle-orm';
import type Stripe from 'stripe';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { auditLog, stripeEvents, subscriptions } from '../src/db/schema.js';
import { applyEvent } from '../src/domain/apply-event.js';
import { claimEvent, markDead, markFailed, markProcessed, storeEvent } from '../src/events/store.js';
import { processEvent } from '../src/worker/process-event.js';
import { closeTestDb, resetDb, testDb } from './helpers/db.js';
import { chargeSucceededEvent, disputeEvent, subscriptionEvent } from './helpers/stripe.js';

// Found by the final review: these cases only happen with more than one worker or overlapping jobs.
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
const apply = (e: Stripe.Event) => db.transaction((tx) => applyEvent(tx, e, config));
const statusOf = async (id: string) => (await db.select().from(stripeEvents).where(eq(stripeEvents.id, id)))[0]?.status;

describe('concurrency and status guards', () => {
  it('the same event processed by two jobs at once is applied once', async () => {
    for (let i = 0; i < 10; i++) {
      await resetDb(db);
      const event = subscriptionEvent('customer.subscription.created');
      await storeEvent(db, event);
      // A first job is still active (row in processing) when a replay or retry starts two more.
      await claimEvent(db, event.id);
      const results = await Promise.all([processEvent(db, event.id, config), processEvent(db, event.id, config)]);
      expect(results.sort()).toEqual(['processed', 'skipped']);
      expect(await db.select().from(auditLog)).toHaveLength(1);
    }
  });

  it('a late failure never overwrites a processed event', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, event);
    await markProcessed(db, event.id);
    await markFailed(db, event.id, 'late failure from an overlapping job');
    expect(await statusOf(event.id)).toBe('processed');
  });

  it('the dead-letter consumer never marks a processed event dead', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, event);
    await markProcessed(db, event.id);
    await markDead(db, event.id);
    expect(await statusOf(event.id)).toBe('processed');
  });

  it('concurrent created/updated for a new subscription keep the newest state', async () => {
    const t0 = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 15; i++) {
      await resetDb(db);
      const older = subscriptionEvent('customer.subscription.created', { status: 'incomplete', created: t0 });
      const newer = subscriptionEvent('customer.subscription.updated', { status: 'active', created: t0 + 5 });
      // Newer first in the array so, without a guard, the older one tends to commit last and win.
      await Promise.allSettled([apply(newer), apply(older)]);
      const [sub] = await db.select().from(subscriptions);
      expect(sub?.status).toBe('active');
    }
  });

  it('a dispute on a guest charge is a no-op, not a retry loop', async () => {
    await apply(chargeSucceededEvent({ id: 'ch_guest', customer: null }));
    const result = await apply(disputeEvent('charge.dispute.created', { charge: 'ch_guest' }));
    expect(result.note).toBe('no_customer');
  });
});
