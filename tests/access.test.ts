import { describe, expect, it } from 'vitest';
import { computeAccess, type SubscriptionAccessInput } from '../src/domain/access.js';
import { UnknownPriceError, planForPrice } from '../src/domain/plans.js';

const customer = { accessRevokedReason: null };
const end = new Date('2027-01-31T00:00:00Z');
const sub = (o: Partial<SubscriptionAccessInput> = {}): SubscriptionAccessInput => ({
  stripeSubscriptionId: 'sub_1',
  plan: 'basic',
  status: 'active',
  currentPeriodEnd: end,
  ...o,
});

describe('computeAccess', () => {
  it('active grants access', () => {
    const view = computeAccess(customer, [sub()]);
    expect(view).toEqual({
      hasAccess: true,
      plan: 'basic',
      revokedReason: null,
      subscriptions: [{ id: 'sub_1', plan: 'basic', status: 'active', currentPeriodEnd: end.toISOString() }],
    });
  });

  it('past_due grants access', () => {
    expect(computeAccess(customer, [sub({ status: 'past_due' })]).hasAccess).toBe(true);
  });

  it.each(['incomplete', 'incomplete_expired', 'unpaid', 'paused', 'canceled'])('%s gives no access', (status) => {
    const view = computeAccess(customer, [sub({ status })]);
    expect(view.hasAccess).toBe(false);
    expect(view.plan).toBeNull();
  });

  it('revocation overrides an active subscription', () => {
    const view = computeAccess({ accessRevokedReason: 'refund' }, [sub()]);
    expect(view.hasAccess).toBe(false);
    expect(view.revokedReason).toBe('refund');
    expect(view.plan).toBeNull();
  });

  it('two subscriptions, canceled pro + active basic', () => {
    const view = computeAccess(customer, [
      sub({ stripeSubscriptionId: 'sub_pro', plan: 'pro', status: 'canceled' }),
      sub({ stripeSubscriptionId: 'sub_basic', plan: 'basic', status: 'active' }),
    ]);
    expect(view.hasAccess).toBe(true);
    expect(view.plan).toBe('basic');
  });

  it('two granting subscriptions report the highest plan', () => {
    const view = computeAccess(customer, [
      sub({ stripeSubscriptionId: 'sub_a', plan: 'basic' }),
      sub({ stripeSubscriptionId: 'sub_b', plan: 'pro', status: 'trialing' }),
    ]);
    expect(view.plan).toBe('pro');
  });

  it('no subscriptions means no access', () => {
    expect(computeAccess(customer, []).hasAccess).toBe(false);
  });
});

describe('planForPrice', () => {
  const config = { priceIdBasic: 'price_basic', priceIdPro: 'price_pro' };

  it('maps configured price ids', () => {
    expect(planForPrice('price_basic', config)).toBe('basic');
    expect(planForPrice('price_pro', config)).toBe('pro');
  });

  it('throws UnknownPriceError for an unknown id', () => {
    expect(() => planForPrice('price_other', config)).toThrow(UnknownPriceError);
  });
});
