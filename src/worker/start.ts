import type { PgBoss } from 'pg-boss';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { markDead } from '../events/store.js';
import { DEFAULT_QUEUE_SETTINGS, type EventJob, type QueueSettings } from '../queue/queue.js';
import { processEvent } from './process-event.js';

/** Starts both consumers and returns a function that stops them. */
export async function startWorker(
  boss: PgBoss,
  db: Db,
  config: Config,
  settings: QueueSettings = DEFAULT_QUEUE_SETTINGS,
): Promise<() => Promise<void>> {
  const opts = { pollingIntervalSeconds: settings.pollingIntervalSeconds };

  await boss.work<EventJob>(settings.name, opts, async (jobs) => {
    for (const job of jobs) await processEvent(db, job.data.eventId, config);
  });

  // pg-boss moves a job here once its retries are used up; the event row is marked to match.
  await boss.work<EventJob>(settings.deadLetterName, opts, async (jobs) => {
    for (const job of jobs) await markDead(db, job.data.eventId);
  });

  return async () => {
    await boss.offWork(settings.name);
    await boss.offWork(settings.deadLetterName);
  };
}
