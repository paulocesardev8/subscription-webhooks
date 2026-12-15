import { z } from 'zod';

export const MAX_LIMIT = 100;

/** Shared list query: limit defaults to 20 and is clamped to 100; anything non-numeric is a 400. */
export const limitSchema = z.coerce
  .number()
  .int()
  .positive()
  .default(20)
  .transform((n) => Math.min(n, MAX_LIMIT));

export const zodMessage = (err: z.ZodError) => err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
