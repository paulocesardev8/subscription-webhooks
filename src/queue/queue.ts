import { PgBoss } from 'pg-boss';

export type QueueSettings = {
  name: string;
  deadLetterName: string;
  retryLimit: number;
  /** Seconds before the first retry; doubled each time when retryBackoff is on. */
  retryDelay: number;
  retryBackoff: boolean;
  pollingIntervalSeconds: number;
};

export const DEFAULT_QUEUE_SETTINGS: QueueSettings = {
  name: 'stripe-events',
  deadLetterName: 'stripe-events-dead',
  retryLimit: 5,
  retryDelay: 2,
  retryBackoff: true,
  pollingIntervalSeconds: 2,
};

/**
 * pg-boss keeps jobs in Postgres (its own `pgboss` schema), so the queue needs no extra
 * infrastructure and shares backups with the data it drives.
 */
export async function createQueue(
  databaseUrl: string,
  settings: QueueSettings = DEFAULT_QUEUE_SETTINGS,
): Promise<PgBoss> {
  const boss = new PgBoss(databaseUrl);
  boss.on('error', (err) => console.error('[queue]', err));
  await boss.start();
  if (!(await boss.getQueue(settings.deadLetterName))) await boss.createQueue(settings.deadLetterName);
  if (!(await boss.getQueue(settings.name))) {
    await boss.createQueue(settings.name, {
      retryLimit: settings.retryLimit,
      retryDelay: settings.retryDelay,
      retryBackoff: settings.retryBackoff,
      deadLetter: settings.deadLetterName,
    });
  }
  return boss;
}

/**
 * Sends a job for the event. Duplicate jobs for one event are harmless: processEvent locks the
 * event row and skips it once processed. The event row, not the job, is the source of truth.
 */
export async function enqueueEvent(
  boss: PgBoss,
  eventId: string,
  settings: QueueSettings = DEFAULT_QUEUE_SETTINGS,
): Promise<void> {
  await boss.send(settings.name, { eventId });
}

export type EventJob = { eventId: string };
