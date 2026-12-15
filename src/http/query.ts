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

/** OpenAPI descriptions of the shared list parameters. */
export const listQueryDocs = {
  limit: { type: 'integer', minimum: 1, default: 20, description: `Page size; values above ${MAX_LIMIT} are clamped` },
  cursor: { type: 'string', description: 'nextCursor from the previous page' },
} as const;

/**
 * Route option for a querystring schema that is documentation only. Fastify would otherwise
 * validate it before the auth hook runs; zod in the handler stays the single validator.
 */
export const docsOnlySchema = { validatorCompiler: () => (value: unknown) => ({ value }) };
