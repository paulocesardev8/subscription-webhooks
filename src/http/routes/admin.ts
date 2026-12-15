import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { InvalidAuditCursorError, listAudit } from '../../audit/audit.js';
import { listEvents, resetForReplay } from '../../events/store.js';
import { InvalidCursorError } from '../../lib/cursor.js';
import { adminAuth, adminKeySecurity } from '../admin-auth.js';
import type { AppDeps } from '../app.js';
import { docsOnlySchema, limitSchema, listQueryDocs, zodMessage } from '../query.js';

const EVENT_STATUSES = ['pending', 'processing', 'processed', 'failed', 'dead'] as const;

const eventsQuery = z.object({
  status: z.enum(EVENT_STATUSES).optional(),
  type: z.string().min(1).optional(),
  limit: limitSchema,
  cursor: z.string().min(1).optional(),
});

const auditQuery = z.object({
  customer: z.string().min(1).optional(),
  limit: limitSchema,
  cursor: z.string().min(1).optional(),
});

export const adminRoutes =
  (deps: AppDeps): FastifyPluginAsync =>
  async (app) => {
    app.addHook('preHandler', adminAuth(deps.config.adminApiKey));

    app.setErrorHandler((err, req, reply) => {
      if (err instanceof InvalidCursorError || err instanceof InvalidAuditCursorError) {
        return reply.code(400).send({ error: 'invalid_cursor' });
      }
      req.log.error(err);
      return reply.code(500).send({ error: 'internal_error' });
    });

    app.get(
      '/admin/events',
      {
        ...docsOnlySchema,
        schema: {
          summary: 'List stored Stripe events',
          tags: ['admin'],
          security: adminKeySecurity,
          querystring: {
            type: 'object',
            properties: {
              status: { type: 'string', enum: EVENT_STATUSES },
              type: { type: 'string', description: 'Stripe event type, e.g. charge.refunded' },
              ...listQueryDocs,
            },
          },
        },
      },
      async (req, reply) => {
        const q = eventsQuery.safeParse(req.query);
        if (!q.success) return reply.code(400).send({ error: 'invalid_query', detail: zodMessage(q.error) });
        return listEvents(deps.db, q.data);
      },
    );

    app.post<{ Params: { id: string } }>(
      '/admin/events/:id/replay',
      { schema: { summary: 'Re-enqueue a failed or dead event', tags: ['admin'], security: adminKeySecurity } },
      async (req, reply) => {
        const result = await resetForReplay(deps.db, req.params.id);
        if (result === 'not_found') return reply.code(404).send({ error: 'event_not_found' });
        if (result === 'not_replayable') {
          return reply
            .code(409)
            .send({ error: 'not_replayable', detail: 'Only failed or dead events can be replayed' });
        }
        await deps.enqueue(req.params.id);
        return reply.code(202).send({ replayed: req.params.id });
      },
    );

    app.get(
      '/admin/audit-log',
      {
        ...docsOnlySchema,
        schema: {
          summary: 'List audit entries',
          tags: ['admin'],
          security: adminKeySecurity,
          querystring: {
            type: 'object',
            properties: { customer: { type: 'string', description: 'Stripe customer id' }, ...listQueryDocs },
          },
        },
      },
      async (req, reply) => {
        const q = auditQuery.safeParse(req.query);
        if (!q.success) return reply.code(400).send({ error: 'invalid_query', detail: zodMessage(q.error) });
        return listAudit(deps.db, q.data);
      },
    );
  };
