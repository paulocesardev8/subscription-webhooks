import { loadConfig } from '../config.js';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { createQueue } from '../queue/queue.js';
import { startWorker } from './start.js';

const config = loadConfig(process.env);
await runMigrations(config.databaseUrl);
const { db, pool } = createDb(config.databaseUrl);
const boss = await createQueue(config.databaseUrl);
const stopWorker = await startWorker(boss, db, config);
console.log('[worker] consuming stripe-events');

const shutdown = async () => {
  await stopWorker();
  await boss.stop({ graceful: true });
  await pool.end();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
