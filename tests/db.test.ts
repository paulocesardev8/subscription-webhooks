import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { customers, stripeEvents, subscriptions } from '../src/db/schema.js';
import { closeTestDb, resetDb, testDb } from './helpers/db.js';

const db = testDb();
beforeEach(() => resetDb(db));
afterAll(() => closeTestDb());

const pgCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'no error';
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.code ?? e.cause?.code;
  }
};

describe('database schema', () => {
  it('migrations create the four tables', async () => {
    const result = await db.execute<{ table_name: string }>(
      sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
    );
    expect(result.rows.map((r) => r.table_name)).toEqual(
      expect.arrayContaining(['audit_log', 'customers', 'stripe_events', 'subscriptions']),
    );
  });

  it('stripe_events.id is unique', async () => {
    const row = { id: 'evt_1', type: 't', payload: {}, stripeCreatedAt: new Date() };
    await db.insert(stripeEvents).values(row);
    expect(await pgCode(db.insert(stripeEvents).values(row))).toBe('23505');
  });

  it('subscriptions.status rejects unknown values', async () => {
    await db.insert(customers).values({ stripeCustomerId: 'cus_1' });
    const insert = db.insert(subscriptions).values({
      stripeSubscriptionId: 'sub_1',
      stripeCustomerId: 'cus_1',
      plan: 'basic',
      status: 'bogus',
      currentPeriodEnd: new Date(),
      lastEventAt: new Date(),
    });
    expect(await pgCode(insert)).toBe('23514');
  });
});
