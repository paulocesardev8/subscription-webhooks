import type { Config } from '../config.js';

export type Plan = 'basic' | 'pro';

/** Higher number = more features. Used to pick the plan when a customer has several subscriptions. */
export const PLAN_RANK: Record<Plan, number> = { basic: 1, pro: 2 };

export class UnknownPriceError extends Error {
  constructor(priceId: string) {
    super(`Unknown Stripe price id: ${priceId}`);
    this.name = 'UnknownPriceError';
  }
}

/** Maps a Stripe price id to our plan. An unknown price is an error, never a silent default. */
export function planForPrice(priceId: string, config: Pick<Config, 'priceIdBasic' | 'priceIdPro'>): Plan {
  if (priceId === config.priceIdBasic) return 'basic';
  if (priceId === config.priceIdPro) return 'pro';
  throw new UnknownPriceError(priceId);
}
