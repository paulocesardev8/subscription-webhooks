import type { FastifyInstance } from 'fastify';
import type Stripe from 'stripe';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { applyEvent } from '../src/domain/apply-event.js';
import { markDead, markFailed, markProcessed, storeEvent } from '../src/events/store.js';
import { buildApp } from '../src/http/app.js';
import { closeTestDb, resetDb, testDb } from './helpers/db.js';
import { checkoutCompletedEvent, subscriptionEvent } from './helpers/stripe.js';

const db = testDb();
const KEY = 'k'.repeat(40);
const config: Config = {
  databaseUrl: '',
  stripeWebhookSecret: 'whsec_test',
  adminApiKey: KEY,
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

const get = (url: string, key: string | null = KEY) =>
  app.inject({ method: 'GET', url, headers: key ? { 'x-admin-key': key } : {} });
const apply = (e: Stripe.Event) => db.transaction((tx) => applyEvent(tx, e, config));

describe('admin auth', () => {
  it('rejects a missing key', async () => {
    expect((await get('/admin/events', null)).statusCode).toBe(401);
  });
  it('rejects a wrong key, including one of a different length', async () => {
    expect((await get('/admin/events', 'x'.repeat(40))).statusCode).toBe(401);
    expect((await get('/admin/events', 'short')).statusCode).toBe(401);
  });
  it('protects the customer access route too', async () => {
    expect((await get('/customers/cus_1/access', null)).statusCode).toBe(401);
  });
});

describe('GET /customers/:id/access', () => {
  it('returns the AccessView for a known customer', async () => {
    await apply(checkoutCompletedEvent());
    await apply(subscriptionEvent('customer.subscription.created', { priceId: 'price_pro' }));
    const res = await get('/customers/cus_1/access');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ hasAccess: true, plan: 'pro', revokedReason: null });
    expect(res.json().subscriptions).toHaveLength(1);
  });
  it('unknown customer → 404', async () => {
    expect((await get('/customers/cus_nobody/access')).statusCode).toBe(404);
  });
});

describe('events and replay', () => {
  it('lists events filtered by status', async () => {
    const a = subscriptionEvent('customer.subscription.created');
    const b = subscriptionEvent('customer.subscription.updated');
    await storeEvent(db, a);
    await storeEvent(db, b);
    await markFailed(db, b.id, 'boom');
    await markDead(db, b.id);
    const res = await get('/admin/events?status=dead');
    expect(res.statusCode).toBe(200);
    expect(res.json().items.map((e: { id: string }) => e.id)).toEqual([b.id]);
  });

  it('replay of a processed event → 409', async () => {
    const e = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, e);
    await markProcessed(db, e.id);
    const res = await app.inject({
      method: 'POST',
      url: `/admin/events/${e.id}/replay`,
      headers: { 'x-admin-key': KEY },
    });
    expect(res.statusCode).toBe(409);
    expect(enqueued).toEqual([]);
  });

  it('replay of a dead event → 202 and enqueued', async () => {
    const e = subscriptionEvent('customer.subscription.created');
    await storeEvent(db, e);
    await markFailed(db, e.id, 'boom');
    await markDead(db, e.id);
    const res = await app.inject({
      method: 'POST',
      url: `/admin/events/${e.id}/replay`,
      headers: { 'x-admin-key': KEY },
    });
    expect(res.statusCode).toBe(202);
    expect(enqueued).toEqual([e.id]);
  });

  it('replay of an unknown event → 404', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/admin/events/evt_nope/replay',
      headers: { 'x-admin-key': KEY },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('query validation', () => {
  it('limit above 100 is clamped to 100', { timeout: 30_000 }, async () => {
    for (let i = 0; i < 101; i++) await storeEvent(db, subscriptionEvent('customer.subscription.updated'));
    const res = await get('/admin/events?limit=500');
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toHaveLength(100);
    expect(res.json().nextCursor).not.toBeNull();
  });
  it('non-numeric limit → 400', async () => {
    expect((await get('/admin/events?limit=abc')).statusCode).toBe(400);
  });
  it('unknown status → 400', async () => {
    expect((await get('/admin/events?status=weird')).statusCode).toBe(400);
  });
  it('garbage cursor → 400', async () => {
    expect((await get('/admin/events?cursor=!!!')).statusCode).toBe(400);
    expect((await get('/admin/audit-log?cursor=abc')).statusCode).toBe(400);
  });
});

describe('audit log, health and docs', () => {
  it('lists audit entries for a customer', async () => {
    await apply(checkoutCompletedEvent());
    await apply(subscriptionEvent('customer.subscription.created'));
    const res = await get('/admin/audit-log?customer=cus_1');
    expect(res.statusCode).toBe(200);
    expect(res.json().items.map((a: { action: string }) => a.action)).toEqual([
      'subscription.upserted',
      'customer.upserted',
    ]);
  });

  it('health reports db and queue', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ db: 'ok', queue: 'ok' });
  });

  it('health is 503 when the queue is unreachable', async () => {
    const down = await buildApp({ db, config, enqueue: async () => {}, checkQueue: async () => false, logger: false });
    const res = await down.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ db: 'ok', queue: 'down' });
    await down.close();
  });

  it('GET /docs/json has the webhook path', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json().paths)).toEqual(
      expect.arrayContaining(['/webhooks/stripe', '/customers/{stripeCustomerId}/access', '/admin/events']),
    );
  });
});
