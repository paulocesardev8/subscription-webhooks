import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type Stripe from 'stripe';
import type { Queryable } from '../db/client.js';
import { stripeEvents, type StoredEvent } from '../db/schema.js';
import { decodeCursor, encodeCursor, type Page } from '../lib/cursor.js';

export type { StoredEvent };
export type EventStatus = StoredEvent['status'];

/**
 * Stores the event once. The primary key on Stripe's event id makes this atomic:
 * two concurrent deliveries cannot both insert, so no select-then-insert race.
 */
export async function storeEvent(db: Queryable, event: Stripe.Event): Promise<'stored' | 'duplicate'> {
  const inserted = await db
    .insert(stripeEvents)
    .values({
      id: event.id,
      type: event.type,
      payload: event,
      stripeCreatedAt: new Date(event.created * 1000),
    })
    .onConflictDoNothing({ target: stripeEvents.id })
    .returning({ id: stripeEvents.id });
  return inserted.length > 0 ? 'stored' : 'duplicate';
}

/**
 * Moves an event to `processing` and counts the attempt. Kept for operational use and tests
 * (simulating a job that is still running); processEvent locks the row itself.
 */
export async function claimEvent(db: Queryable, id: string): Promise<StoredEvent | null> {
  const [row] = await db
    .update(stripeEvents)
    .set({ status: 'processing', attempts: sql`${stripeEvents.attempts} + 1` })
    .where(and(eq(stripeEvents.id, id), inArray(stripeEvents.status, ['pending', 'failed', 'processing'])))
    .returning();
  return row ?? null;
}

export async function markProcessed(db: Queryable, id: string, note?: string): Promise<void> {
  await db
    .update(stripeEvents)
    .set({ status: 'processed', processedAt: new Date(), note: note ?? null, lastError: null })
    .where(eq(stripeEvents.id, id));
}

/**
 * Records a failed attempt. Guarded so a late failure from an overlapping job can never
 * overwrite an event another job has already processed.
 */
export async function markFailed(db: Queryable, id: string, error: string): Promise<void> {
  await db
    .update(stripeEvents)
    .set({ status: 'failed', lastError: error, attempts: sql`${stripeEvents.attempts} + 1` })
    .where(and(eq(stripeEvents.id, id), inArray(stripeEvents.status, ['pending', 'processing', 'failed'])));
}

/** Called by the dead-letter consumer. Only a still-failed event becomes dead (a replay may have fixed it). */
export async function markDead(db: Queryable, id: string): Promise<void> {
  await db
    .update(stripeEvents)
    .set({ status: 'dead' })
    .where(and(eq(stripeEvents.id, id), eq(stripeEvents.status, 'failed')));
}

/** Only failed or dead events can be replayed; replaying a processed one could re-apply old state. */
export async function resetForReplay(db: Queryable, id: string): Promise<'ok' | 'not_found' | 'not_replayable'> {
  const [row] = await db
    .update(stripeEvents)
    .set({ status: 'pending', lastError: null })
    .where(and(eq(stripeEvents.id, id), inArray(stripeEvents.status, ['failed', 'dead'])))
    .returning({ id: stripeEvents.id });
  if (row) return 'ok';
  const [exists] = await db.select({ id: stripeEvents.id }).from(stripeEvents).where(eq(stripeEvents.id, id));
  return exists ? 'not_replayable' : 'not_found';
}

export async function getEvent(db: Queryable, id: string): Promise<StoredEvent | null> {
  const [row] = await db.select().from(stripeEvents).where(eq(stripeEvents.id, id));
  return row ?? null;
}

export type ListEventsQuery = { status?: EventStatus; type?: string; limit: number; cursor?: string };

/** Newest first, keyset-paginated on (received_at, id). */
export async function listEvents(db: Queryable, q: ListEventsQuery): Promise<Page<StoredEvent>> {
  const filters: SQL[] = [];
  if (q.status) filters.push(eq(stripeEvents.status, q.status));
  if (q.type) filters.push(eq(stripeEvents.type, q.type));
  if (q.cursor) {
    const c = decodeCursor(q.cursor);
    filters.push(sql`(${stripeEvents.receivedAt}, ${stripeEvents.id}) < (${c.at.toISOString()}::timestamptz, ${c.id})`);
  }
  const rows = await db
    .select()
    .from(stripeEvents)
    .where(filters.length ? and(...filters) : undefined)
    .orderBy(desc(stripeEvents.receivedAt), desc(stripeEvents.id))
    .limit(q.limit + 1);
  const items = rows.slice(0, q.limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > q.limit && last ? encodeCursor({ at: last.receivedAt, id: last.id }) : null,
  };
}
