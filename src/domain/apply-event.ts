import { eq, lte, sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import { writeAudit } from '../audit/audit.js';
import type { Config } from '../config.js';
import type { Tx } from '../db/client.js';
import { charges, customers, subscriptions } from '../db/schema.js';
import { planForPrice } from './plans.js';

export type ApplyNote = 'stale' | 'ignored_type' | 'no_customer' | 'partial_refund';
export type ApplyResult = { note?: ApplyNote };

export class UnknownChargeError extends Error {
  constructor(chargeId: string) {
    super(`No customer known for charge ${chargeId} yet`);
    this.name = 'UnknownChargeError';
  }
}

const SUBSCRIPTION_EVENTS = new Set([
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
]);

/** Stripe fields can be an id or an expanded object. */
const idOf = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string') return value.id;
  return null;
};

type Ctx = { tx: Tx; event: Stripe.Event; actor: string; config: Config };

/**
 * Applies one verified Stripe event. Runs inside the caller's transaction, so the state change,
 * its audit entry and the event's `processed` mark commit together or not at all.
 * Trusts the signed payload; never calls the Stripe API.
 */
export async function applyEvent(tx: Tx, event: Stripe.Event, config: Config): Promise<ApplyResult> {
  const ctx: Ctx = { tx, event, actor: `webhook:${event.id}`, config };
  const object = event.data.object as unknown as Record<string, unknown>;

  if (SUBSCRIPTION_EVENTS.has(event.type)) return applySubscription(ctx, object);

  switch (event.type) {
    case 'checkout.session.completed':
      return applyCheckout(ctx, object);
    case 'invoice.paid':
    case 'invoice.payment_failed':
      return applyInvoice(ctx, object);
    case 'charge.succeeded':
      return applyChargeSucceeded(ctx, object);
    case 'charge.refunded':
      return applyRefund(ctx, object);
    case 'charge.dispute.created':
    case 'charge.dispute.closed':
      return applyDispute(ctx, object);
    default:
      return { note: 'ignored_type' };
  }
}

/** Placeholder row when an event names a customer we have not seen yet (no FK failure, no retry loop). */
async function ensureCustomer(tx: Tx, stripeCustomerId: string): Promise<void> {
  await tx.insert(customers).values({ stripeCustomerId }).onConflictDoNothing();
}

async function applyCheckout(ctx: Ctx, session: Record<string, unknown>): Promise<ApplyResult> {
  const customerId = idOf(session.customer);
  if (!customerId) return { note: 'no_customer' };
  const details = session.customer_details as { email?: string | null } | null | undefined;
  const email = details?.email ?? null;
  const [before] = await ctx.tx.select().from(customers).where(eq(customers.stripeCustomerId, customerId));
  await ctx.tx
    .insert(customers)
    .values({ stripeCustomerId: customerId, email })
    .onConflictDoUpdate({
      target: customers.stripeCustomerId,
      set: { email: sql`coalesce(excluded.email, ${customers.email})` },
    });
  await writeAudit(ctx.tx, {
    actor: ctx.actor,
    stripeCustomerId: customerId,
    action: 'customer.upserted',
    before: before ? { email: before.email } : null,
    after: { email: email ?? before?.email ?? null },
  });
  return {};
}

async function applySubscription(ctx: Ctx, sub: Record<string, unknown>): Promise<ApplyResult> {
  const subscriptionId = idOf(sub);
  const customerId = idOf(sub.customer);
  if (!subscriptionId || !customerId) return { note: 'no_customer' };

  const eventAt = new Date(ctx.event.created * 1000);
  const [existing] = await ctx.tx
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, subscriptionId))
    .for('update');
  // Stripe does not guarantee delivery order: never let an older event overwrite newer state.
  if (existing && eventAt < existing.lastEventAt) return { note: 'stale' };

  const items = (sub.items as { data?: Array<Record<string, unknown>> } | undefined)?.data ?? [];
  const firstItem = items[0];
  const priceId = idOf(firstItem?.price);
  if (!priceId) throw new Error(`Subscription ${subscriptionId} has no price`);
  const plan = planForPrice(priceId, ctx.config);
  // Newer API versions put the period on the item; older ones on the subscription.
  const periodEndSec = Number(firstItem?.current_period_end ?? sub.current_period_end);
  if (!Number.isFinite(periodEndSec)) throw new Error(`Subscription ${subscriptionId} has no current_period_end`);
  const status = String(sub.status);

  const values = {
    stripeSubscriptionId: subscriptionId,
    stripeCustomerId: customerId,
    plan,
    status,
    currentPeriodEnd: new Date(periodEndSec * 1000),
    lastEventAt: eventAt,
    updatedAt: new Date(),
  };
  await ensureCustomer(ctx.tx, customerId);
  // The ordering rule also lives in the upsert itself: when two workers race on a subscription
  // that does not exist yet, FOR UPDATE above locks nothing, but this WHERE still refuses to let
  // an older event overwrite a newer one.
  const written = await ctx.tx
    .insert(subscriptions)
    .values(values)
    .onConflictDoUpdate({
      target: subscriptions.stripeSubscriptionId,
      set: values,
      setWhere: lte(subscriptions.lastEventAt, sql`excluded.last_event_at`),
    })
    .returning({ id: subscriptions.stripeSubscriptionId });
  if (written.length === 0) return { note: 'stale' };

  await writeAudit(ctx.tx, {
    actor: ctx.actor,
    stripeCustomerId: customerId,
    action: 'subscription.upserted',
    before: existing ? { plan: existing.plan, status: existing.status } : null,
    after: { subscription: subscriptionId, plan, status },
  });
  return {};
}

async function applyInvoice(ctx: Ctx, invoice: Record<string, unknown>): Promise<ApplyResult> {
  const customerId = idOf(invoice.customer);
  if (!customerId) return { note: 'no_customer' };
  await ensureCustomer(ctx.tx, customerId);
  // Status changes arrive as customer.subscription.updated; the invoice is only recorded.
  await writeAudit(ctx.tx, {
    actor: ctx.actor,
    stripeCustomerId: customerId,
    action: ctx.event.type,
    after: { invoice: idOf(invoice) },
  });
  return {};
}

/** Records who a charge belongs to; null for a guest charge, so a later dispute knows to ignore it. */
async function rememberCharge(tx: Tx, chargeId: string, customerId: string | null): Promise<void> {
  if (customerId) await ensureCustomer(tx, customerId);
  await tx.insert(charges).values({ stripeChargeId: chargeId, stripeCustomerId: customerId }).onConflictDoNothing();
}

async function applyChargeSucceeded(ctx: Ctx, charge: Record<string, unknown>): Promise<ApplyResult> {
  const chargeId = idOf(charge);
  if (!chargeId) return { note: 'no_customer' };
  const customerId = idOf(charge.customer);
  await rememberCharge(ctx.tx, chargeId, customerId);
  return customerId ? {} : { note: 'no_customer' };
}

async function revoke(ctx: Ctx, customerId: string, reason: 'refund' | 'dispute'): Promise<void> {
  const [before] = await ctx.tx
    .select()
    .from(customers)
    .where(eq(customers.stripeCustomerId, customerId))
    .for('update');
  // Keep the first reason: a refund after a dispute (or the reverse) still blocks access.
  if (before?.accessRevokedReason) return;
  await ctx.tx
    .update(customers)
    .set({ accessRevokedReason: reason, accessRevokedAt: new Date() })
    .where(eq(customers.stripeCustomerId, customerId));
  await writeAudit(ctx.tx, {
    actor: ctx.actor,
    stripeCustomerId: customerId,
    action: 'access.revoked',
    before: { revokedReason: null },
    after: { revokedReason: reason },
  });
}

async function applyRefund(ctx: Ctx, charge: Record<string, unknown>): Promise<ApplyResult> {
  const chargeId = idOf(charge);
  if (!chargeId) return { note: 'no_customer' };
  const customerId = idOf(charge.customer);
  await rememberCharge(ctx.tx, chargeId, customerId);
  if (!customerId) return { note: 'no_customer' };

  const amount = Number(charge.amount);
  const refunded = Number(charge.amount_refunded);
  if (refunded < amount) {
    await writeAudit(ctx.tx, {
      actor: ctx.actor,
      stripeCustomerId: customerId,
      action: 'refund.partial',
      after: { charge: chargeId, amount, refunded },
    });
    return { note: 'partial_refund' };
  }
  await revoke(ctx, customerId, 'refund');
  return {};
}

async function applyDispute(ctx: Ctx, dispute: Record<string, unknown>): Promise<ApplyResult> {
  const chargeId = idOf(dispute.charge);
  if (!chargeId) return { note: 'no_customer' };
  const [known] = await ctx.tx.select().from(charges).where(eq(charges.stripeChargeId, chargeId));
  // The charge may simply not have arrived yet: fail so the queue retries (and replay is possible).
  if (!known) throw new UnknownChargeError(chargeId);
  const customerId = known.stripeCustomerId;
  if (!customerId) return { note: 'no_customer' };

  if (ctx.event.type === 'charge.dispute.created') {
    await revoke(ctx, customerId, 'dispute');
    return {};
  }

  // charge.dispute.closed: only a won dispute lifts a dispute revocation.
  const [customer] = await ctx.tx
    .select()
    .from(customers)
    .where(eq(customers.stripeCustomerId, customerId))
    .for('update');
  if (dispute.status === 'won' && customer?.accessRevokedReason === 'dispute') {
    await ctx.tx
      .update(customers)
      .set({ accessRevokedReason: null, accessRevokedAt: null })
      .where(eq(customers.stripeCustomerId, customerId));
    await writeAudit(ctx.tx, {
      actor: ctx.actor,
      stripeCustomerId: customerId,
      action: 'access.restored',
      before: { revokedReason: 'dispute' },
      after: { revokedReason: null },
    });
  } else {
    await writeAudit(ctx.tx, {
      actor: ctx.actor,
      stripeCustomerId: customerId,
      action: 'dispute.closed',
      after: { charge: chargeId, status: String(dispute.status) },
    });
  }
  return {};
}
