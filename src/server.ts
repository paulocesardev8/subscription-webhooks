import { loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { buildApp } from './http/app.js';
import { DEFAULT_QUEUE_SETTINGS, createQueue, enqueueEvent } from './queue/queue.js';

const config = loadConfig(process.env);
await runMigrations(config.databaseUrl);
const { db, pool } = createDb(config.databaseUrl);
const boss = await createQueue(config.databaseUrl);

const app = await buildApp({
  db,
  config,
  enqueue: (eventId) => enqueueEvent(boss, eventId),
  checkQueue: async () => Boolean(await boss.getQueue(DEFAULT_QUEUE_SETTINGS.name)),
});

const shutdown = async () => {
  await app.close();
  await boss.stop({ graceful: true });
  await pool.end();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port: config.port, host: '0.0.0.0' });
