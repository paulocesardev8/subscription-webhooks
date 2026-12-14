import { z } from 'zod';

export type Config = {
  databaseUrl: string;
  stripeWebhookSecret: string;
  adminApiKey: string;
  priceIdBasic: string;
  priceIdPro: string;
  port: number;
};

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  STRIPE_WEBHOOK_SECRET: z.string().min(1),
  // Long enough that guessing it is not practical.
  ADMIN_API_KEY: z.string().min(32),
  PRICE_ID_BASIC: z.string().min(1),
  PRICE_ID_PRO: z.string().min(1),
  PORT: z.coerce.number().int().positive().default(3000),
});

/** Reads and validates the environment once, at startup. Fails fast and names every bad variable. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Invalid environment:\n  ${problems.join('\n  ')}`);
  }
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    stripeWebhookSecret: e.STRIPE_WEBHOOK_SECRET,
    adminApiKey: e.ADMIN_API_KEY,
    priceIdBasic: e.PRICE_ID_BASIC,
    priceIdPro: e.PRICE_ID_PRO,
    port: e.PORT,
  };
}
