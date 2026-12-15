import type { FastifyPluginAsync } from 'fastify';
import { getAccess } from '../../domain/access-query.js';
import { adminAuth, adminKeySecurity } from '../admin-auth.js';
import type { AppDeps } from '../app.js';

export const customerRoutes =
  (deps: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.addHook('preHandler', adminAuth(deps.config.adminApiKey));

    app.get<{ Params: { stripeCustomerId: string } }>(
      '/customers/:stripeCustomerId/access',
      {
        schema: {
          summary: "A customer's current access",
          tags: ['customers'],
          security: adminKeySecurity,
          params: {
            type: 'object',
            properties: { stripeCustomerId: { type: 'string' } },
            required: ['stripeCustomerId'],
          },
        },
      },
      async (req, reply) => {
        const view = await getAccess(deps.db, req.params.stripeCustomerId);
        if (!view) return reply.code(404).send({ error: 'customer_not_found' });
        return view;
      },
    );
  };
