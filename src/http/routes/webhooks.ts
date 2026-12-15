import type { FastifyPluginAsync } from 'fastify';
import { getEvent, storeEvent } from '../../events/store.js';
import { InvalidSignatureError, verifyStripeEvent } from '../../stripe/verify.js';
import type { AppDeps } from '../app.js';

/**
 * A duplicate that is still pending this long after it was first received was most likely
 * stored but never enqueued (the queue was down). Stripe's retry then re-enqueues it.
 */
export const RE_ENQUEUE_AFTER_MS = 60_000;

export const webhookRoutes =
  (deps: AppDeps): FastifyPluginAsync =>
  async (app) => {
    // Keep the body as raw bytes in this plugin only: the signature is computed over them.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    app.post(
      '/webhooks/stripe',
      { schema: { summary: 'Receive a Stripe event (signature verified on the raw body)', tags: ['webhooks'] } },
      async (req, reply) => {
        let event;
        try {
          const header = req.headers['stripe-signature'];
          event = verifyStripeEvent(
            req.body as Buffer,
            Array.isArray(header) ? header[0] : header,
            deps.config.stripeWebhookSecret,
          );
        } catch (err) {
          if (err instanceof InvalidSignatureError) {
            req.log.warn({ err: err.message }, 'rejected webhook');
            return reply.code(400).send({ error: 'invalid_signature' });
          }
          throw err;
        }

        const log = req.log.child({ eventId: event.id, eventType: event.type });
        if ((await storeEvent(deps.db, event)) === 'duplicate') {
          const stored = await getEvent(deps.db, event.id);
          if (stored?.status === 'pending' && Date.now() - stored.receivedAt.getTime() > RE_ENQUEUE_AFTER_MS) {
            await deps.enqueue(event.id);
            log.info('re-enqueued a pending duplicate');
          }
          return { received: true, duplicate: true };
        }

        // If this throws, Fastify answers 500, Stripe retries, and the branch above re-enqueues.
        await deps.enqueue(event.id);
        log.info('stored and enqueued');
        return { received: true };
      },
    );
  };
