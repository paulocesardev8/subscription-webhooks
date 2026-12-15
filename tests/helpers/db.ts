import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { createDb, type Db } from '../../src/db/client.js';

let cached: { db: Db; pool: pg.Pool } | undefined;

export function testDb(): Db {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL not set: is tests/global-setup.ts configured?');
  cached ??= createDb(url);
  return cached.db;
}

export function testDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL not set');
  return url;
}

export async function resetDb(db: Db): Promise<void> {
  await db.execute(
    sql`truncate table audit_log, charges, subscriptions, customers, stripe_events restart identity cascade`,
  );
}

export async function closeTestDb(): Promise<void> {
  await cached?.pool.end();
  cached = undefined;
}
