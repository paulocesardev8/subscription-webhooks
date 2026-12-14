import { sql } from 'drizzle-orm';
import { bigserial, check, index, integer, jsonb, pgEnum, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

export const eventStatus = pgEnum('event_status', ['pending', 'processing', 'processed', 'failed', 'dead']);
export const planEnum = pgEnum('plan', ['basic', 'pro']);
export const revokedReasonEnum = pgEnum('revoked_reason', ['refund', 'dispute']);

/** Every Stripe subscription status, stored as-is. Access is decided in domain/access.ts. */
export const STRIPE_SUBSCRIPTION_STATUSES = [
  'incomplete',
  'incomplete_expired',
  'trialing',
  'active',
  'past_due',
  'unpaid',
  'paused',
  'canceled',
] as const;

// Millisecond precision matches JS Date, so keyset cursors built from a Date never skip rows.
const tz = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });

/** One row per Stripe event. The primary key on Stripe's own id is what makes intake idempotent. */
export const stripeEvents = pgTable(
  'stripe_events',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    stripeCreatedAt: tz('stripe_created_at').notNull(),
    status: eventStatus('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    note: text('note'),
    receivedAt: tz('received_at').notNull().defaultNow(),
    processedAt: tz('processed_at'),
  },
  (t) => [index('stripe_events_status_idx').on(t.status), index('stripe_events_received_idx').on(t.receivedAt, t.id)],
);

export const customers = pgTable('customers', {
  stripeCustomerId: text('stripe_customer_id').primaryKey(),
  // Null for placeholder rows created when an event names a customer we have not seen yet.
  email: text('email'),
  accessRevokedReason: revokedReasonEnum('access_revoked_reason'),
  accessRevokedAt: tz('access_revoked_at'),
  createdAt: tz('created_at').notNull().defaultNow(),
});

export const subscriptions = pgTable(
  'subscriptions',
  {
    stripeSubscriptionId: text('stripe_subscription_id').primaryKey(),
    stripeCustomerId: text('stripe_customer_id')
      .notNull()
      .references(() => customers.stripeCustomerId),
    plan: planEnum('plan').notNull(),
    status: text('status').notNull(),
    currentPeriodEnd: tz('current_period_end').notNull(),
    // Stripe `created` of the last event applied; older events are ignored as stale.
    lastEventAt: tz('last_event_at').notNull(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('subscriptions_customer_idx').on(t.stripeCustomerId),
    check(
      'subscriptions_status_check',
      sql.raw(`status in (${STRIPE_SUBSCRIPTION_STATUSES.map((s) => `'${s}'`).join(', ')})`),
    ),
  ],
);

/**
 * Charge → customer map. Dispute payloads carry only the charge id, and we do not call the
 * Stripe API, so charge.succeeded / charge.refunded events record who each charge belongs to.
 */
export const charges = pgTable('charges', {
  stripeChargeId: text('stripe_charge_id').primaryKey(),
  // Null for guest charges (no Stripe customer): a dispute on one is a no-op, not a retry loop.
  stripeCustomerId: text('stripe_customer_id').references(() => customers.stripeCustomerId),
  createdAt: tz('created_at').notNull().defaultNow(),
});

/** Append-only: rows are inserted, never updated or deleted. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: tz('at').notNull().defaultNow(),
    actor: text('actor').notNull(),
    stripeCustomerId: text('stripe_customer_id').notNull(),
    action: text('action').notNull(),
    before: jsonb('before'),
    after: jsonb('after'),
  },
  (t) => [index('audit_log_customer_idx').on(t.stripeCustomerId, t.id)],
);

export type StoredEvent = typeof stripeEvents.$inferSelect;
export type CustomerRow = typeof customers.$inferSelect;
export type SubscriptionRow = typeof subscriptions.$inferSelect;
export type AuditRow = typeof auditLog.$inferSelect;
