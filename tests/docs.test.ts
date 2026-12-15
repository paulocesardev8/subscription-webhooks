import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/http/app.js';
import { closeTestDb, testDb } from './helpers/db.js';

const KEY = 'k'.repeat(40);
type Operation = { security?: unknown; parameters?: { name: string; in: string; schema: { enum?: string[] } }[] };
let app: FastifyInstance;
let paths: Record<string, Record<string, Operation>>;

beforeAll(async () => {
  app = await buildApp({
    db: testDb(),
    config: {
      databaseUrl: '',
      stripeWebhookSecret: 'whsec_test',
      adminApiKey: KEY,
      priceIdBasic: 'price_basic',
      priceIdPro: 'price_pro',
      port: 3000,
    },
    enqueue: async () => {},
    checkQueue: async () => true,
    logger: false,
  });
  paths = (await app.inject({ method: 'GET', url: '/docs/json' })).json().paths;
});
afterAll(async () => {
  await app.close();
  await closeTestDb();
});

const queryNames = (op?: Operation) => op?.parameters?.filter((p) => p.in === 'query').map((p) => p.name);

describe('OpenAPI docs', () => {
  it.each([
    ['get', '/customers/{stripeCustomerId}/access'],
    ['get', '/admin/events'],
    ['post', '/admin/events/{id}/replay'],
    ['get', '/admin/audit-log'],
  ])('%s %s declares the admin key, so Authorize sends it', (method, path) => {
    expect(paths[path]?.[method]?.security).toEqual([{ adminKey: [] }]);
  });

  it('leaves the webhook and health open', () => {
    expect(paths['/webhooks/stripe']?.post?.security).toBeUndefined();
    expect(paths['/health']?.get?.security).toBeUndefined();
  });

  it('lists the query filters', () => {
    const events = paths['/admin/events']?.get;
    expect(queryNames(events)).toEqual(['status', 'type', 'limit', 'cursor']);
    expect(events?.parameters?.find((p) => p.name === 'status')?.schema.enum).toContain('dead');
    expect(queryNames(paths['/admin/audit-log']?.get)).toEqual(['customer', 'limit', 'cursor']);
  });

  it('documenting the filters does not change validation: 401 comes first, then our own 400', async () => {
    const url = '/admin/events?status=nope';
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    const res = await app.inject({ method: 'GET', url, headers: { 'x-admin-key': KEY } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_query');
  });
});
