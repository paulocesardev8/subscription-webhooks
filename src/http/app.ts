import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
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
  await app.register(webhookRoutes(deps));
  return app;
}
