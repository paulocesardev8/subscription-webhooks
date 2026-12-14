import { eq } from 'drizzle-orm';
import type Stripe from 'stripe';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { stripeEvents } from '../db/schema.js';
import { applyEvent } from '../domain/apply-event.js';
import { markFailed } from '../events/store.js';

const PROCESSABLE = new Set(['pending', 'processing', 'failed']);

/**
 * Processes one stored event, safely even when two jobs for the same event overlap
 * (a replay or retry while the first job is still running).
 *
 * The event row is locked with SELECT ... FOR UPDATE inside the transaction that applies it,
 * so a second job waits, then sees `processed` and skips. The state change, its audit entry
 * and the `processed` mark commit together. On error the transaction rolls back, the error is
 * recorded, and it is rethrown so the queue schedules a retry.
 */
export async function processEvent(db: Db, eventId: string, config: Config): Promise<'processed' | 'skipped'> {
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.select().from(stripeEvents).where(eq(stripeEvents.id, eventId)).for('update');
      if (!row || !PROCESSABLE.has(row.status)) return 'skipped';
      const { note } = await applyEvent(tx, row.payload as Stripe.Event, config);
      await tx
        .update(stripeEvents)
        .set({
          status: 'processed',
          attempts: row.attempts + 1,
          processedAt: new Date(),
          note: note ?? null,
          lastError: null,
        })
        .where(eq(stripeEvents.id, eventId));
      return 'processed';
    });
  } catch (err) {
    await markFailed(db, eventId, err instanceof Error ? err.message : String(err));
    throw err;
  }
}
