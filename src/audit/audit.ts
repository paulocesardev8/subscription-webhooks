import { and, desc, eq, lt, type SQL } from 'drizzle-orm';
import type { Queryable } from '../db/client.js';
import { auditLog, type AuditRow } from '../db/schema.js';
import type { Page } from '../lib/cursor.js';

export type AuditEntry = {
  actor: string;
  stripeCustomerId: string;
  action: string;
  before?: unknown;
  after?: unknown;
};

export async function writeAudit(db: Queryable, entry: AuditEntry): Promise<void> {
  await db.insert(auditLog).values({
    actor: entry.actor,
    stripeCustomerId: entry.stripeCustomerId,
    action: entry.action,
    before: entry.before ?? null,
    after: entry.after ?? null,
  });
}

export class InvalidAuditCursorError extends Error {}

/** Newest first. The id is a bigserial, so it is itself a stable cursor. */
export async function listAudit(
  db: Queryable,
  q: { customer?: string; limit: number; cursor?: string },
): Promise<Page<AuditRow>> {
  const filters: SQL[] = [];
  if (q.customer) filters.push(eq(auditLog.stripeCustomerId, q.customer));
  if (q.cursor) {
    const id = Number(q.cursor);
    if (!Number.isSafeInteger(id) || id < 1) throw new InvalidAuditCursorError('Invalid cursor');
    filters.push(lt(auditLog.id, id));
  }
  const rows = await db
    .select()
    .from(auditLog)
    .where(filters.length ? and(...filters) : undefined)
    .orderBy(desc(auditLog.id))
    .limit(q.limit + 1);
  const items = rows.slice(0, q.limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > q.limit && last ? String(last.id) : null };
}
