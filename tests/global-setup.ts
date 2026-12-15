import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { runMigrations } from '../src/db/migrate.js';

let container: StartedPostgreSqlContainer | undefined;

/** One real Postgres for the whole run, migrated once. Tests share it and reset tables between cases. */
export async function setup() {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  process.env.DATABASE_URL = container.getConnectionUri();
  await runMigrations(process.env.DATABASE_URL);
}

export async function teardown() {
  await container?.stop();
}
