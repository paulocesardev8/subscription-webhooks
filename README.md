# Subscription Webhooks API

A small service that turns **Stripe webhooks into correct subscription access**. It takes each event once, retries failures, ignores out-of-order deliveries and keeps an audit log of every access change.

It rebuilds, in the open, a problem I first solved in production for my own digital-products business. That version worked, but running it showed me where it was fragile. This repository fixes those weak points and tests each fix.

`TypeScript` · `Fastify` · `PostgreSQL` · `Drizzle` · `pg-boss` · `Stripe` · `Vitest + Testcontainers` · `Docker` · `GitHub Actions`

---

## Lessons from production

| Before (production v1)                                                                                                                                                     | After (this project)                                                                                                                                                                       | Proof                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The duplicate check ran a select, then an insert, with no unique index. Two retries arriving at the same time could both be processed.                                     | Stripe's event id is the primary key. A single `INSERT … ON CONFLICT DO NOTHING` decides, atomically.                                                                                      | [`store.test.ts`](tests/store.test.ts): _concurrent deliveries store once_; [`webhooks.test.ts`](tests/webhooks.test.ts): _same event twice concurrently_ |
| Events were processed inside the HTTP request. On failure the route still answered 200, so the provider never retried and the event sat unprocessed until someone noticed. | The request only verifies, stores and enqueues, then answers 200 fast. A worker retries with backoff. After 5 failed retries the event is marked `dead`, and an admin endpoint replays it. | [`worker.test.ts`](tests/worker.test.ts): _an event that keeps failing ends dead_, _replay after fix_                                                     |
| Authentication used a token in the URL, compared with `!==`.                                                                                                               | The Stripe HMAC signature is checked over the raw body, with a 5-minute tolerance. The admin key is compared in constant time.                                                             | [`verify.test.ts`](tests/verify.test.ts), [`admin.test.ts`](tests/admin.test.ts)                                                                          |
| No tests.                                                                                                                                                                  | 80 tests against a real Postgres, covering concurrency, ordering, refunds, disputes and retries.                                                                                           | `npm test`                                                                                                                                                |

## How it works

```mermaid
flowchart LR
  S[Stripe] -- POST /webhooks/stripe --> A[API]
  A -- bad signature --> X[400]
  A -- "INSERT ... ON CONFLICT DO NOTHING" --> E[(stripe_events)]
  A -- duplicate --> D[200 duplicate]
  A -- new: enqueue id --> Q[[pg-boss queue]]
  A --> OK[200]
  Q --> W[Worker]
  W -- one transaction --> T[(customers · subscriptions · audit_log)]
  W -- error: retry with backoff --> Q
  Q -- 5 failed retries --> DL[[dead-letter]] --> M[event marked dead]
  M -. POST /admin/events/:id/replay .-> Q
```

1. **Intake** ([`webhooks.ts`](src/http/routes/webhooks.ts)) keeps the body as raw bytes, because the signature is computed over them. It verifies the signature, stores the event once and enqueues its id. It does no business logic.
2. **Worker** ([`process-event.ts`](src/worker/process-event.ts)) claims the event and applies it. In the same transaction it writes the audit entry and marks the event processed, so a crash can never leave access changed while the event looks unprocessed.
3. **State machine** ([`apply-event.ts`](src/domain/apply-event.ts)) upserts the subscription from the full object in the payload. It skips the update when the event is older than the last one applied.
4. **Access** ([`access.ts`](src/domain/access.ts)) is a pure function of stored rows. A customer has access if at least one subscription is `trialing`, `active` or `past_due` and access was not revoked by a refund or dispute.

## Decisions and trade-offs

- **The queue lives in Postgres (pg-boss), not Redis.** At this scale it means one less moving part, and jobs share the same backups and transactions as the data they change.
- **The worker trusts the signed payload and never calls the Stripe API.** The system runs and is tested fully offline. The cost is that ordering relies on `event.created`, which has one-second resolution, so two subscription events from the same second are applied in arrival order. The complete fix is to re-fetch the subscription from Stripe before applying it (see future improvements).
- **`past_due` keeps access.** It is a grace period while Stripe retries the card. `unpaid`, `incomplete`, `paused` and `canceled` give no access.
- **Refunds and disputes revoke access at the customer level.** In Stripe a subscription can stay `active` after a refund, so a later `customer.subscription.updated` must not hand access back. Only a dispute closed as `won` restores it. A partial refund is only logged.
- **Disputes are resolved through stored charges.** A dispute payload only carries a charge id, so `charge.succeeded` and `charge.refunded` record which customer each charge belongs to. If the charge is not known yet, the event fails and is retried, so it is not lost.
- **Safe with more than one worker.** The worker locks the event row (`SELECT … FOR UPDATE`) in the transaction that applies it, so overlapping jobs for one event (a retry or replay while the first is still running) apply it once. The ordering rule is also part of the subscription upsert itself, so two workers racing on a brand-new subscription cannot let an older event win. A late failure or a dead-letter message never overwrites an event that was already processed.
- **Replay is limited to `failed` and `dead` events.** Replaying a processed event could re-apply old state.
- **A stored event that was never enqueued is recovered.** If enqueueing fails, the route answers 500 and Stripe retries. A duplicate that is still `pending` after 60 s is enqueued again.

## Run it

Requires Docker.

```bash
cp .env.example .env      # optional: defaults work for a local demo
docker compose up --build
```

- API docs (OpenAPI): http://localhost:3000/docs
- Health: http://localhost:3000/health

### Live demo with real Stripe test events

With a Stripe account in **test mode** and the [Stripe CLI](https://stripe.com/docs/stripe-cli):

```bash
stripe login
npm run stripe:listen          # prints a whsec_... secret: put it in .env as STRIPE_WEBHOOK_SECRET
docker compose up --build      # restart so the API picks up the secret
stripe trigger customer.subscription.created
stripe events resend evt_...   # send the same event again: stored once, processed once
```

Set `PRICE_ID_BASIC` and `PRICE_ID_PRO` to the price ids from your test-mode products.

Admin endpoints need the `x-admin-key` header (`ADMIN_API_KEY`, at least 32 characters):

```bash
curl -H "x-admin-key: $ADMIN_API_KEY" localhost:3000/customers/cus_123/access
curl -H "x-admin-key: $ADMIN_API_KEY" "localhost:3000/admin/events?status=dead"
curl -X POST -H "x-admin-key: $ADMIN_API_KEY" localhost:3000/admin/events/evt_123/replay
```

## Tests

```bash
npm test   # starts a real Postgres 16 with Testcontainers
```

| File                                               | What it proves                                                                                                   |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [`verify.test.ts`](tests/verify.test.ts)           | Tampered bodies, old timestamps and missing headers are rejected                                                 |
| [`store.test.ts`](tests/store.test.ts)             | Concurrent deliveries are stored once; replay rules; keyset pagination                                           |
| [`access.test.ts`](tests/access.test.ts)           | Access rule for every Stripe status, revocations and multiple subscriptions                                      |
| [`apply-event.test.ts`](tests/apply-event.test.ts) | Full lifecycle, stale events, refunds, disputes, unknown customers and prices                                    |
| [`worker.test.ts`](tests/worker.test.ts)           | Retries end in `dead`; replay after a fix; recovery after a worker crash                                         |
| [`webhooks.test.ts`](tests/webhooks.test.ts)       | Signature check on the raw body; concurrent duplicates; recovery when enqueueing fails                           |
| [`admin.test.ts`](tests/admin.test.ts)             | Admin auth, replay status codes, query validation, health and OpenAPI                                            |
| [`concurrency.test.ts`](tests/concurrency.test.ts) | Overlapping jobs apply an event once; racing workers keep the newest state; status guards; guest-charge disputes |

CI runs lint, format check, typecheck, the tests and a Docker build on every push.

## Future improvements

- Re-fetch the subscription from the Stripe API before applying it, to remove the one-second ordering limit.
- A periodic sweeper for events left `pending`, as a second safety net beside the duplicate re-enqueue.
- Metrics (events by status, retry counts, processing latency).
- Cloud deploy.

## License

MIT
