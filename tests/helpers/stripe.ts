import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';

export const TEST_SECRET = 'whsec_test_secret';

/** A Stripe-Signature header for `payload`, as Stripe would send it. */
export function signHeader(payload: string, secret = TEST_SECRET, timestampSec?: number): string {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp: timestampSec });
}

const nowSec = () => Math.floor(Date.now() / 1000);

function baseEvent(type: string, object: Record<string, unknown>, created = nowSec()): Stripe.Event {
  return {
    id: `evt_${randomUUID().replaceAll('-', '')}`,
    object: 'event',
    api_version: '2025-01-01',
    created,
    type,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    data: { object },
  } as unknown as Stripe.Event;
}

export type SubscriptionOverrides = {
  id?: string;
  customer?: string;
  status?: string;
  priceId?: string;
  currentPeriodEnd?: number;
  created?: number;
};

export function subscriptionEvent(type: string, o: SubscriptionOverrides = {}): Stripe.Event {
  const periodEnd = o.currentPeriodEnd ?? nowSec() + 30 * 24 * 3600;
  return baseEvent(
    type,
    {
      id: o.id ?? 'sub_1',
      object: 'subscription',
      customer: o.customer ?? 'cus_1',
      status: o.status ?? 'active',
      items: {
        object: 'list',
        data: [{ id: 'si_1', price: { id: o.priceId ?? 'price_basic' }, current_period_end: periodEnd }],
      },
    },
    o.created,
  );
}

export function checkoutCompletedEvent(o: { customer?: string | null; email?: string } = {}): Stripe.Event {
  return baseEvent('checkout.session.completed', {
    id: 'cs_1',
    object: 'checkout.session',
    customer: o.customer === undefined ? 'cus_1' : o.customer,
    customer_details: { email: o.email ?? 'buyer@example.com' },
  });
}

export function invoiceEvent(type: string, o: { customer?: string } = {}): Stripe.Event {
  return baseEvent(type, { id: 'in_1', object: 'invoice', customer: o.customer ?? 'cus_1' });
}

export function chargeRefundedEvent(
  o: { amount?: number; amountRefunded?: number; customer?: string | null } = {},
): Stripe.Event {
  return baseEvent('charge.refunded', {
    id: 'ch_1',
    object: 'charge',
    amount: o.amount ?? 1000,
    amount_refunded: o.amountRefunded ?? o.amount ?? 1000,
    customer: o.customer === undefined ? 'cus_1' : o.customer,
  });
}

/** Real dispute payloads carry only the charge id, not the customer. */
export function disputeEvent(type: string, o: { status?: string; charge?: string } = {}): Stripe.Event {
  return baseEvent(type, {
    id: 'dp_1',
    object: 'dispute',
    status: o.status ?? 'needs_response',
    charge: o.charge ?? 'ch_1',
  });
}

export function chargeSucceededEvent(o: { id?: string; customer?: string | null; amount?: number } = {}): Stripe.Event {
  return baseEvent('charge.succeeded', {
    id: o.id ?? 'ch_1',
    object: 'charge',
    amount: o.amount ?? 1000,
    amount_refunded: 0,
    customer: o.customer === undefined ? 'cus_1' : o.customer,
  });
}

export function otherEvent(type: string): Stripe.Event {
  return baseEvent(type, { id: 'x_1', object: 'unknown' });
}
