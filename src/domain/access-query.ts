import { eq } from 'drizzle-orm';
import type { Queryable } from '../db/client.js';
import { customers, subscriptions } from '../db/schema.js';
import { computeAccess, type AccessView } from './access.js';

/** Loads a customer's rows and applies the access rule. Null when the customer is unknown. */
export async function getAccess(db: Queryable, stripeCustomerId: string): Promise<AccessView | null> {
  const [customer] = await db.select().from(customers).where(eq(customers.stripeCustomerId, stripeCustomerId));
  if (!customer) return null;
  const subs = await db.select().from(subscriptions).where(eq(subscriptions.stripeCustomerId, stripeCustomerId));
  return computeAccess(customer, subs);
}
