import type Stripe from 'stripe';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { applyEvent } from '../domain/apply-event.js';
import { claimEvent, markFailed, markProcessed } from '../events/store.js';

/**
 * Processes one stored event. The state change and the `processed` mark share a transaction,
 * so a crash can never leave access changed but the event looking unprocessed (or the reverse).
 * On error the transaction rolls back, the error is recorded, and the error is rethrown so the
 * queue schedules a retry.
 */
export async function processEvent(db: Db, eventId: string, config: Config): Promise<'processed' | 'skipped'> {
  const claimed = await claimEvent(db, eventId);
  if (!claimed) return 'skipped';
  try {
    await db.transaction(async (tx) => {
      const { note } = await applyEvent(tx, claimed.payload as Stripe.Event, config);
      await markProcessed(tx, eventId, note);
    });
    return 'processed';
  } catch (err) {
    await markFailed(db, eventId, err instanceof Error ? err.message : String(err));
    throw err;
  }
}
