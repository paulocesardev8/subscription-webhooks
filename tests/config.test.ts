import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const fullEnv = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
  ADMIN_API_KEY: 'a'.repeat(32),
  PRICE_ID_BASIC: 'price_basic',
  PRICE_ID_PRO: 'price_pro',
};

describe('loadConfig', () => {
  it('loads a full env', () => {
    const config = loadConfig(fullEnv);
    expect(config).toEqual({
      databaseUrl: fullEnv.DATABASE_URL,
      stripeWebhookSecret: 'whsec_test',
      adminApiKey: 'a'.repeat(32),
      priceIdBasic: 'price_basic',
      priceIdPro: 'price_pro',
      port: 3000,
    });
  });

  it('names every missing variable', () => {
    expect(() => loadConfig({})).toThrow(/STRIPE_WEBHOOK_SECRET/);
    expect(() => loadConfig({})).toThrow(/ADMIN_API_KEY/);
  });

  it('rejects ADMIN_API_KEY shorter than 32 chars', () => {
    expect(() => loadConfig({ ...fullEnv, ADMIN_API_KEY: 'short' })).toThrow(/ADMIN_API_KEY/);
  });
});
