import { sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { AppDeps } from '../app.js';

export const healthRoutes =
  (deps: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.get(
      '/health',
      { schema: { summary: 'Database and queue reachability', tags: ['ops'] } },
      async (_req, reply) => {
        const db = await deps.db
          .execute(sql`select 1`)
          .then(() => 'ok' as const)
          .catch(() => 'down' as const);
        const queue = await deps
          .checkQueue()
          .then((ok) => (ok ? ('ok' as const) : ('down' as const)))
          .catch(() => 'down' as const);
        return reply.code(db === 'ok' && queue === 'ok' ? 200 : 503).send({ db, queue });
      },
    );
  };
