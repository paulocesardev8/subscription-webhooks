import { eq } from 'drizzle-orm';
import type Stripe from 'stripe';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { auditLog, customers, subscriptions } from '../src/db/schema.js';
import { getAccess } from '../src/domain/access-query.js';
import { applyEvent } from '../src/domain/apply-event.js';
import { UnknownPriceError } from '../src/domain/plans.js';
import { closeTestDb, resetDb, testDb } from './helpers/db.js';
import {
  chargeRefundedEvent,
  chargeSucceededEvent,
  checkoutCompletedEvent,
  disputeEvent,
  invoiceEvent,
  otherEvent,
  subscriptionEvent,
} from './helpers/stripe.js';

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

const apply = (event: Stripe.Event) => db.transaction((tx) => applyEvent(tx, event, config));
const access = async (customer = 'cus_1') => (await getAccess(db, customer))?.hasAccess ?? false;
const t0 = Math.floor(Date.now() / 1000);

describe('applyEvent', () => {
  it('full lifecycle', async () => {
    await apply(checkoutCompletedEvent({ email: 'buyer@example.com' }));
    const [customer] = await db.select().from(customers).where(eq(customers.stripeCustomerId, 'cus_1'));
    expect(customer?.email).toBe('buyer@example.com');
    expect(await access()).toBe(false);

    await apply(subscriptionEvent('customer.subscription.created', { status: 'active', created: t0 }));
    expect(await access()).toBe(true);

    await apply(subscriptionEvent('customer.subscription.updated', { status: 'past_due', created: t0 + 1 }));
    expect(await access()).toBe(true);

    await apply(subscriptionEvent('customer.subscription.deleted', { status: 'canceled', created: t0 + 2 }));
    expect(await access()).toBe(false);

    const audit = await db.select().from(auditLog).where(eq(auditLog.stripeCustomerId, 'cus_1'));
    expect(audit.length).toBeGreaterThanOrEqual(4);
    expect(audit.every((a) => a.actor.startsWith('webhook:evt_'))).toBe(true);
  });

  it('stores the plan from the first item price', async () => {
    await apply(subscriptionEvent('customer.subscription.created', { priceId: 'price_pro' }));
    expect((await getAccess(db, 'cus_1'))?.plan).toBe('pro');
  });

  it('older subscription.updated is stale', async () => {
    await apply(subscriptionEvent('customer.subscription.updated', { status: 'active', created: t0 + 10 }));
    const result = await apply(subscriptionEvent('customer.subscription.updated', { status: 'canceled', created: t0 }));
    expect(result.note).toBe('stale');
    const [sub] = await db.select().from(subscriptions);
    expect(sub?.status).toBe('active');
  });

  it('full refund revokes and a later active update does not restore', async () => {
    await apply(subscriptionEvent('customer.subscription.created', { created: t0 }));
    await apply(chargeRefundedEvent({ amount: 1000, amountRefunded: 1000 }));
    expect(await access()).toBe(false);
    expect((await getAccess(db, 'cus_1'))?.revokedReason).toBe('refund');
    await apply(subscriptionEvent('customer.subscription.updated', { status: 'active', created: t0 + 5 }));
    expect(await access()).toBe(false);
  });

  it('partial refund keeps access', async () => {
    await apply(subscriptionEvent('customer.subscription.created'));
    const result = await apply(chargeRefundedEvent({ amount: 1000, amountRefunded: 300 }));
    expect(result.note).toBe('partial_refund');
    expect(await access()).toBe(true);
  });

  it('dispute revokes; closed won restores', async () => {
    await apply(subscriptionEvent('customer.subscription.created'));
    await apply(chargeSucceededEvent({ id: 'ch_9' }));
    await apply(disputeEvent('charge.dispute.created', { charge: 'ch_9' }));
    expect((await getAccess(db, 'cus_1'))?.revokedReason).toBe('dispute');
    await apply(disputeEvent('charge.dispute.closed', { charge: 'ch_9', status: 'won' }));
    expect(await access()).toBe(true);
  });

  it('dispute closed lost keeps access revoked', async () => {
    await apply(subscriptionEvent('customer.subscription.created'));
    await apply(chargeSucceededEvent({ id: 'ch_9' }));
    await apply(disputeEvent('charge.dispute.created', { charge: 'ch_9' }));
    await apply(disputeEvent('charge.dispute.closed', { charge: 'ch_9', status: 'lost' }));
    expect(await access()).toBe(false);
  });

  it('won dispute does not lift a refund revocation', async () => {
    await apply(subscriptionEvent('customer.subscription.created'));
    await apply(chargeSucceededEvent({ id: 'ch_9' }));
    await apply(chargeRefundedEvent({ amount: 1000, amountRefunded: 1000 }));
    await apply(disputeEvent('charge.dispute.closed', { charge: 'ch_9', status: 'won' }));
    expect((await getAccess(db, 'cus_1'))?.revokedReason).toBe('refund');
  });

  it('dispute for an unknown charge throws so the queue retries it', async () => {
    await expect(apply(disputeEvent('charge.dispute.created', { charge: 'ch_unknown' }))).rejects.toThrow(/ch_unknown/);
  });

  it('unknown customer gets a placeholder row', async () => {
    await apply(invoiceEvent('invoice.payment_failed', { customer: 'cus_new' }));
    const [row] = await db.select().from(customers).where(eq(customers.stripeCustomerId, 'cus_new'));
    expect(row).toBeDefined();
    expect(row?.email).toBeNull();
  });

  it('subscription for an unknown customer creates the placeholder first', async () => {
    await apply(subscriptionEvent('customer.subscription.created', { customer: 'cus_new' }));
    expect(await access('cus_new')).toBe(true);
  });

  it('charge without customer is a no-op', async () => {
    const result = await apply(chargeRefundedEvent({ customer: null }));
    expect(result.note).toBe('no_customer');
    expect(await db.select().from(auditLog)).toHaveLength(0);
  });

  it('unknown price throws UnknownPriceError and writes nothing', async () => {
    await expect(apply(subscriptionEvent('customer.subscription.created', { priceId: 'price_x' }))).rejects.toThrow(
      UnknownPriceError,
    );
    expect(await db.select().from(subscriptions)).toHaveLength(0);
  });

  it('unhandled type is ignored', async () => {
    expect((await apply(otherEvent('product.created'))).note).toBe('ignored_type');
  });
});
