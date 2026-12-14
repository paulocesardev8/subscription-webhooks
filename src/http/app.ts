import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { adminRoutes } from './routes/admin.js';
import { customerRoutes } from './routes/customers.js';
import { healthRoutes } from './routes/health.js';
import { webhookRoutes } from './routes/webhooks.js';

export type AppDeps = {
  db: Db;
  config: Config;
  enqueue: (eventId: string) => Promise<void>;
  /** True when the queue can be reached; used by /health. */
  checkQueue: () => Promise<boolean>;
  logger?: boolean;
};

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? true });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Subscription Webhooks API',
        version: '0.1.0',
        description: 'Turns Stripe webhooks into correct subscription access.',
      },
      components: {
        securitySchemes: { adminKey: { type: 'apiKey', in: 'header', name: 'x-admin-key' } },
      },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  // Each plugin is encapsulated: the webhook's raw-body parser and the admin auth hook stay in their own scope.
  await app.register(webhookRoutes(deps));
  await app.register(customerRoutes(deps));
  await app.register(adminRoutes(deps));
  await app.register(healthRoutes(deps));
  return app;
}
