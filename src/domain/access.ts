import { PLAN_RANK, type Plan } from './plans.js';

/** Statuses that keep access. past_due is a grace period while Stripe retries the card. */
export const GRANTING_STATUSES = ['trialing', 'active', 'past_due'] as const;

export type RevokedReason = 'refund' | 'dispute';

export type CustomerAccessInput = { accessRevokedReason: RevokedReason | null };

export type SubscriptionAccessInput = {
  stripeSubscriptionId: string;
  plan: Plan;
  status: string;
  currentPeriodEnd: Date;
};

export type AccessView = {
  hasAccess: boolean;
  plan: Plan | null;
  revokedReason: RevokedReason | null;
  subscriptions: { id: string; plan: Plan; status: string; currentPeriodEnd: string }[];
};

const grants = (status: string) => (GRANTING_STATUSES as readonly string[]).includes(status);

/**
 * Pure access rule: at least one granting subscription and no customer-level revocation.
 * A refund or dispute wins over any subscription status.
 */
export function computeAccess(customer: CustomerAccessInput, subs: SubscriptionAccessInput[]): AccessView {
  const revokedReason = customer.accessRevokedReason;
  const granting = revokedReason ? [] : subs.filter((s) => grants(s.status));
  const plan = granting.reduce<Plan | null>(
    (best, s) => (best === null || PLAN_RANK[s.plan] > PLAN_RANK[best] ? s.plan : best),
    null,
  );
  return {
    hasAccess: granting.length > 0,
    plan,
    revokedReason,
    subscriptions: subs.map((s) => ({
      id: s.stripeSubscriptionId,
      plan: s.plan,
      status: s.status,
      currentPeriodEnd: s.currentPeriodEnd.toISOString(),
    })),
  };
}
