import { timingSafeEqual } from 'node:crypto';
import type { preHandlerHookHandler } from 'fastify';

/** OpenAPI `security` for routes behind adminAuth: makes the docs' Authorize button send the key. */
export const adminKeySecurity = [{ adminKey: [] }];

/**
 * Checks the x-admin-key header in constant time, so response timing does not reveal
 * how many leading characters were right. A length mismatch is rejected before comparing
 * (timingSafeEqual requires equal lengths; the key length is not a secret).
 */
export function adminAuth(expectedKey: string): preHandlerHookHandler {
  const expected = Buffer.from(expectedKey);
  return async (req, reply) => {
    const header = req.headers['x-admin-key'];
    const given = Buffer.from(typeof header === 'string' ? header : '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return reply.code(401).send({ error: 'unauthorized' });
    }
  };
}
