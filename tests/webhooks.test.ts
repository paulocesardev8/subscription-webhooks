import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { stripeEvents } from '../src/db/schema.js';
import { buildApp } from '../src/http/app.js';
import { closeTestDb, resetDb, testDb } from './helpers/db.js';
import { TEST_SECRET, signHeader, subscriptionEvent } from './helpers/stripe.js';

const db = testDb();
const config: Config = {
  databaseUrl: '',
  stripeWebhookSecret: TEST_SECRET,
  adminApiKey: 'a'.repeat(32),
  priceIdBasic: 'price_basic',
  priceIdPro: 'price_pro',
  port: 3000,
};
let enqueued: string[] = [];
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({
    db,
    config,
    enqueue: async (id) => {
      enqueued.push(id);
    },
    checkQueue: async () => true,
    logger: false,
  });
});
beforeEach(async () => {
  enqueued = [];
  await resetDb(db);
});
afterAll(async () => {
  await app.close();
  await closeTestDb();
});

const post = (body: string, headers: Record<string, string>) =>
  app.inject({ method: 'POST', url: '/webhooks/stripe', payload: body, headers });

describe('POST /webhooks/stripe', () => {
  it('valid event → 200 and enqueued once', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    const body = JSON.stringify(event);
    const res = await post(body, { 'content-type': 'application/json', 'stripe-signature': signHeader(body) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ received: true });
    expect(enqueued).toEqual([event.id]);
  });

  it('tampered body → 400, nothing stored', async () => {
    const body = JSON.stringify(subscriptionEvent('customer.subscription.created'));
    const res = await post(body.replace('active', 'canceled'), {
      'content-type': 'application/json',
      'stripe-signature': signHeader(body),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_signature' });
    expect(await db.select().from(stripeEvents)).toHaveLength(0);
    expect(enqueued).toEqual([]);
  });

  it('non-JSON body with a header → 400', async () => {
    const body = 'not json at all';
    const res = await post(body, { 'content-type': 'text/plain', 'stripe-signature': signHeader(body) });
    expect(res.statusCode).toBe(400);
    expect(await db.select().from(stripeEvents)).toHaveLength(0);
  });

  it('missing signature header → 400', async () => {
    const res = await post('{}', { 'content-type': 'application/json' });
    expect(res.statusCode).toBe(400);
  });

  it('same event twice concurrently → one row, enqueued once', async () => {
    const event = subscriptionEvent('customer.subscription.created');
    const body = JSON.stringify(event);
    const headers = { 'content-type': 'application/json', 'stripe-signature': signHeader(body) };
    const [a, b] = await Promise.all([post(body, headers), post(body, headers)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect([a.json(), b.json()]).toContainEqual({ received: true, duplicate: true });
    expect(await db.select().from(stripeEvents)).toHaveLength(1);
    expect(enqueued).toEqual([event.id]);
  });

  it('enqueue failure → 500 so Stripe retries', async () => {
    const failing = await buildApp({
      db,
      config,
      enqueue: async () => {
        throw new Error('queue down');
      },
      checkQueue: async () => false,
      logger: false,
    });
    const body = JSON.stringify(subscriptionEvent('customer.subscription.created'));
    const res = await failing.inject({
      method: 'POST',
      url: '/webhooks/stripe',
      payload: body,
      headers: { 'content-type': 'application/json', 'stripe-signature': signHeader(body) },
    });
    expect(res.statusCode).toBe(500);
    await failing.close();
  });
});

describe('recovery of a stored but never-enqueued event', () => {
  it('a Stripe retry re-enqueues an event still pending after 60 s', async () => {
    const { eq } = await import('drizzle-orm');
    const event = subscriptionEvent('customer.subscription.created');
    const body = JSON.stringify(event);
    const headers = { 'content-type': 'application/json', 'stripe-signature': signHeader(body) };
    await post(body, headers);
    enqueued = [];
    // Simulate: the first enqueue failed and Stripe retries two minutes later.
    await db
      .update(stripeEvents)
      .set({ receivedAt: new Date(Date.now() - 120_000) })
      .where(eq(stripeEvents.id, event.id));
    const res = await post(body, headers);
    expect(res.json()).toEqual({ received: true, duplicate: true });
    expect(enqueued).toEqual([event.id]);
  });
});
