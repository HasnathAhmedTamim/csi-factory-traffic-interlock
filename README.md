# CSI Smart Tech — Factory Floor Traffic & Bay Interlock System

An event-driven traffic interlock for factory junctions: a TypeScript backend that enforces the
signal safety invariants (no conflicting greens, mandatory clearance, desired vs actual state,
fail-safe on controller faults), and a Next.js operator console that drives it through the real API
and live Server-Sent Events.

Built for the CSI Smart Tech Backend Developer Intern Assessment (V3). Junction A is seed data;
any number of junctions (B, C, D, …) can be created at runtime, and nothing in the domain engine or
UI is specific to Junction A.

| | |
|---|---|
| **Backend** | Node.js 20+, Express 5, TypeScript, Prisma 6, PostgreSQL, Zod, Server-Sent Events |
| **Frontend** | Next.js 16 (App Router), React 19, Tailwind CSS 4, shadcn/ui |
| **Tests** | Vitest + Supertest (unit, integration on PostgreSQL), Playwright (browser, real stack) |
| **API docs** | [docs/openapi.yaml](docs/openapi.yaml) (OpenAPI 3.1) · [docs/postman-collection.json](docs/postman-collection.json) |

**Contents:** [Quick start](#quick-start) ·
[1. Architecture & concurrency](#1-architecture--concurrency-strategy) ·
[2. Scheduling & state machine](#2-scheduling--state-machine) ·
[3. Crash recovery](#3-crash-recovery-protocol) ·
[4. Assumptions & trade-offs](#4-assumptions-questions--requirement-issues) ·
[5. Status & next steps](#5-implementation-status--next-steps) ·
[6. AI / tool usage](#6-ai--tool-usage) ·
[API](#api) · [Tests](#tests) · [Deployment](#deployment-manual)

---

## Quick start

**Prerequisites:** Node.js 20.9+ (developed on 22.x), npm 10+, PostgreSQL 14+ (developed against
Neon PostgreSQL 18). Chrome is only needed for the browser tests.

```bash
npm install                                     # installs both workspaces (backend, frontend)

cp backend/.env.example backend/.env            # then set DATABASE_URL and DIRECT_URL
cp frontend/.env.example frontend/.env.local    # optional; defaults to http://localhost:4000

npm run prisma:generate -w backend
npm run prisma:deploy -w backend                # apply migrations
npm run db:seed -w backend                      # creates Junction A (idempotent)

npm run dev:backend                             # API      → http://localhost:4000
npm run dev:frontend                            # Console  → http://localhost:3000
```

### Environment variables

| Variable | Where | Purpose |
|---|---|---|
| `DATABASE_URL` | `backend/.env` | Connection used by the API (a pooled URL such as Neon's `-pooler` host is fine) |
| `DIRECT_URL` | `backend/.env` | Non-pooled connection for Prisma Migrate and the tests. Without a pooler, same as `DATABASE_URL` |
| `PORT` | `backend/.env` | API port (default `4000`) |
| `CORS_ORIGIN` | `backend/.env` | Allowed console origin(s), comma-separated (default `http://localhost:3000`) |
| `NEXT_PUBLIC_API_URL` | `frontend/.env.local` | Backend URL used by the browser (default `http://localhost:4000`) |

`.env` files are git-ignored; only the `.env.example` files are committed.

### Using the console

The console is an operator view of the selected junction. Every value comes from the API and the
live SSE stream; nothing is simulated in the browser.

| Page | Purpose |
|---|---|
| **Overview** (`/`) | Everything on one screen: status cards, live intersection, all controls, vehicle queues, audit history |
| **Junction Monitor** | Intersection, transition and safety status, queues, controller state |
| **Vehicle Simulation** | Send arrivals, clearances and emergency vehicles; waiting vehicles with type priority and waiting time |
| **Traffic Controls** | Manual GREEN, return to automatic and the concurrent stress test, next to the live intersection |
| **Controller Simulator** | Answer PLC commands (ACK, delayed ACK, NACK, OFFLINE); PLC link and command status shown separately |
| **Audit History** | Immutable history, filtered by event type, direction and mode |
| **Junction Management** | All junctions, read-only configuration of the selected one, and the create form |

1. Pick a junction in the top bar, or create one with **New junction** (e.g. `junction-b`). A new
   junction starts at fail-safe ALL_RED and serves traffic once its (simulated) controller has
   confirmed ALL_RED. The selection is kept in the URL (`?j=`) and across pages; all pages share one
   live connection.
2. **Vehicles:** choose a direction and type, then **Arrive** / **Clear oldest**, or
   **Emergency vehicle arrives**.
3. **Operator commands:** **Manual GREEN N–S / E–W** and **Return to automatic**. These and the
   emergency button ask for confirmation before anything is sent; the backend still validates every
   request and the console shows its error code when it rejects one (e.g. `409 JUNCTION_DEGRADED`).
4. **Controller:** the simulated PLC acknowledges automatically (`AUTO_ACK`). Switch it to `MANUAL`
   to answer each command yourself with **ACK**, **Delayed ACK 3s**, **NACK** or **OFFLINE**, or
   leave it unanswered to see a timeout.
5. **Run stress test** fires 5 requests at the same instant (truck, emergency, manual override, a
   duplicate event, forklift) and shows each outcome.
6. **Reading the signals:** in each signal head the **ringed** lamp is the *desired* color
   (commanded by the backend) and the **lit** lamp the *actual* color (confirmed by the
   controller), both also written out as text; `?` means not verified. The safety indicator
   reads SAFE only when every actual signal is confirmed, no command is awaiting acknowledgement,
   no conflict is detected and the junction is not in fail-safe.
7. **Audit results** show only the outcome recorded with an event (telemetry outcome, rejection
   code, or the signals a controller reported); events without a recorded outcome show "—".
   Junction settings are read-only because the API has no update endpoint.

---

## 1. Architecture & Concurrency Strategy

### The four required separations

| Required by the brief | Where it lives | How it is kept separate |
|---|---|---|
| **Transport layer** (REST) | `backend/src/modules/*/presentation/` + `app.ts` | Express routes and Zod validation only; no business rules |
| **Domain engine** (framework-agnostic) | `backend/src/modules/traffic-control/domain/`, `backend/src/modules/telemetry/domain/` | Pure TypeScript: no Express, Prisma or I/O imports. Unit-tested without HTTP or a browser (the 159 backend unit tests run in ~3 s) |
| **Persistence layer** | `backend/src/modules/*/infrastructure/prisma-*-repository.ts`, `backend/prisma/` | PostgreSQL via Prisma; junction state, queues, commands and the audit log survive restarts |
| **Controller adapter** | `backend/src/modules/controller/` | Simulated PLC (`AUTO_ACK` / `MANUAL`) and the ACK API; it talks to the core only through its public interface |

### Modules (modular monolith)

```text
backend/src/
├── server.ts            startup: recovery, HTTP server, timer loop, graceful shutdown
├── composition.ts       wires the modules together (shared by the server and the tests)
├── app.ts               Express app, CORS, JSON errors
└── modules/
    ├── traffic-control/ CORE: signal state machine, scheduler, arbitration, controller rules,
    │                    recovery (domain) · junction control service · persistence · commands API
    ├── telemetry/       event validation, deduplication, sequence ordering, queues
    ├── junctions/       create / list / view junctions
    ├── controller/      simulated PLC + POST /api/controller/ack
    ├── audit/           read side of the immutable history
    └── realtime/        change notifications + SSE stream
```

- Dependencies point one way, towards `traffic-control`, which depends on no other module. Modules
  import each other only through their `index.ts`.
- Layers exist only where there are business rules: `traffic-control` and `telemetry` have
  domain / application / infrastructure / presentation; the thin modules do not.
- **Data ownership trade-off:** audit entries and controller-command records are written by the
  module that performs the operation, inside the same database transaction (e.g. a signal step,
  its controller command and its audit entry commit together). The `audit` module owns the read
  side. Separate module-owned writes would need a shared transaction or an outbox with eventual
  consistency; atomicity was preferred.

The frontend groups code by feature: `frontend/src/features/` → `intersection/`, `controls/`,
`vehicles/`, `controller/`, `history/`, `junctions/`, `overview/`, with `lib/` for the typed API client
and the SSE hook. Pages under `src/app/` only compose these features. `ConsoleProvider`
(`features/console-context.tsx`) lives in the root layout and owns the junction list, the single SSE
connection and the health check, so navigating between pages never reconnects.

### Race-condition prevention (two layers)

1. **Per-junction in-process queue (actor).** Every operation on a junction (telemetry, operator
   command, controller response, timer evaluation) runs through one `KeyedSerialQueue` keyed by
   junction id: one at a time per junction, junctions in parallel.
2. **PostgreSQL row lock.** Each operation is one transaction that starts with
   `UPDATE junctions SET version = version + 1 WHERE id = …`. This locks the junction row **before
   any state is read**, so writers are serialized across processes too, and `version` gives every
   committed change a monotonic number (used by the SSE stream to never send stale state).

On top of that:

- **Idempotency.** Telemetry is deduplicated by a unique `event_id` (database constraint). A
  concurrent duplicate from another instance fails on the constraint and is answered as a duplicate.
  The same `event_id` with different content is rejected (409). Operator commands accept an optional
  `request_id` (unique) and replay the original outcome.
- **Database guards (defence in depth):** a deferred constraint trigger rejects any commit in which
  both phases are non-RED, in desired *or* actual state; partial unique indexes allow at most one
  in-progress transition and one pending controller command per junction; the audit log rejects
  UPDATE and DELETE.

**Verified by tests:** concurrent bursts through one and through two backend instances (separate
queues and connection pools); a same-vehicle race that **fails when the lock is taken after reading
state** (checked by deliberately breaking it); concurrent duplicate `event_id`s and `request_id`s
across instances; the console's stress test in the browser.

---

## 2. Scheduling & State Machine

### Phase model and the mandatory sequence

NORTH+SOUTH form one phase and EAST+WEST the other; the two phases conflict. A junction's signals are
derived from a single **aspect**: `GREEN(phase)`, `YELLOW(phase)` or `ALL_RED`, so conflicting
greens cannot even be represented. Every phase change is:

```text
GREEN(p) ──▶ YELLOW(p) ──[≥ 5 s]──▶ ALL_RED ──[≥ 2 s]──▶ GREEN(q)
```

- Clients never write colors. They set intents; the engine sets a **target** (a phase, or none =
  hold ALL_RED) and moves towards it one validated step at a time.
- Rejected with explicit errors: GREEN→GREEN (`DIRECT_GREEN_TO_GREEN`), GREEN→ALL_RED
  (`YELLOW_SKIPPED`), a shortened clearance (`CLEARANCE_TOO_SHORT`), any other shortcut.
- YELLOW 5 s and ALL_RED 2 s are fixed safety constants, not configuration.
- A stage is timed from when it actually started (and is re-timed from the controller's ACK), so a
  late timer or a slow controller can only lengthen a clearance, never shorten it.
- Timers never block a request: each junction persists `nextEvaluationAt`, and a 1 s loop evaluates
  due junctions (safe with several instances, since evaluation runs under the row lock).

### Scoring formula (AUTOMATIC mode)

```text
score(phase) = 10 × Σ weight(type) × waiting(type)  +  ⌊seconds the oldest vehicle has waited⌋

weights: TRUCK 3 · FORKLIFT 2 · EMPLOYEE_VEHICLE 1 · EMERGENCY 0 (handled by pre-emption instead)
```

Decision order:

1. **Emergency:** any waiting EMERGENCY vehicle makes its phase the target (the longest-waiting
   emergency wins; NORTH_SOUTH on a tie). It may cut a GREEN short but never skips YELLOW / ALL_RED.
2. **Starvation:** a phase whose oldest vehicle has waited ≥ the junction's
   `starvation_threshold_seconds` (default 60 s) is served next (longest wait first).
3. **Score:** switch only to a **strictly** higher score; a tie keeps the current GREEN.

Constraints: a GREEN is held for at least `min_green_seconds` (default 10 s) unless an emergency
pre-empts; a GREEN is never given up while the other phase is empty; no re-planning during a
clearance; from ALL_RED the best phase with demand is served (ties: longest wait, then NORTH_SOUTH).
While a GREEN is contested, scores are re-evaluated every 5 s because waiting time keeps growing.

### Operating modes and arbitration policy

| Situation | Policy |
|---|---|
| `MANUAL_GREEN_REQUEST` | Accepted when the junction is at rest, or when it asks for the phase a transition is already moving to; otherwise **409 `TRANSITION_IN_PROGRESS`**. It is served through YELLOW/ALL_RED. |
| Conflicting operator commands | Serialized per junction and judged at processing time (first processed wins; the other is accepted or rejected against the new state). Rejections are recorded in the audit log. |
| Manual override expiry | After `manual_override_seconds` (default 120 s) the override is `EXPIRED` and the junction returns to AUTOMATIC. |
| **Emergency during MANUAL** | Emergency outranks manual: the override is `SUPERSEDED`, the junction enters EMERGENCY, and returns to **AUTOMATIC** (not manual) once the emergency vehicle has cleared. Operator commands get **409 `EMERGENCY_ACTIVE`** meanwhile. |
| DEGRADED (fail-safe) | Outranks everything: target ALL_RED and hold. Emergencies are not served by a controller that is in fault. |

### Desired vs actual state, and the controller

- Every desired-signal change becomes **one controller command** (unique id, PENDING, timeout
  `command_timeout_seconds`, default 5 s). At most one command is pending per junction.
- `actual` changes **only on a valid ACK**. Outside DEGRADED the next step waits until the
  controller is ONLINE, nothing is pending and actual equals desired, so **a GREEN is only ever
  commanded from a confirmed ALL_RED**.
- **NACK, OFFLINE, timeout, an ACK reporting other signals than commanded, or a reported conflict**
  → DEGRADED. A conflicting report is never stored: all actual values become unverified.
- The timeout window starts when the command is dispatched (after commit). A response is judged by
  when it **arrived**; one that arrived in time but is still queued is protected for at least 30 s.
- Late and duplicate responses are recorded and ignored; an unknown command id → 404; a response
  naming the wrong junction → 409.
- While the controller is not ONLINE, the current desired signals are re-sent as a probe once per
  timeout period, so the junction can be re-verified.
- Leaving DEGRADED after a fault requires an operator `RETURN_TO_AUTOMATIC`, accepted only once the
  controller is ONLINE, nothing is pending and actual ALL_RED is confirmed.

---

## 3. Crash Recovery Protocol

**What persists:** junction configuration, mode, the aspect with its start time and target, desired
and actual signals per direction, `nextEvaluationAt`, vehicles and queues, telemetry events (with
`event_id` and sequence numbers), operator commands, controller commands (status, timeout, receipt
time), phase transitions and the append-only audit log.

**On every start, before serving requests** (`recoverAll` in `junction-control-service.ts`):

1. Pending controller commands are marked `SUPERSEDED` ("process restarted"): their outcome is
   unknown.
2. Every actual signal is marked **unverified**: the last confirmed state cannot be trusted after a
   crash.
3. The junction enters **DEGRADED with reason `RECOVERY`** (an active manual override is
   superseded), target ALL_RED. A fault reason active before the crash is kept.
4. The engine clears through YELLOW → ALL_RED and commands those states. **It never resumes a GREEN.**
5. When the controller confirms ALL_RED, a RECOVERY junction returns to **AUTOMATIC by itself**
   (audit `RECOVERY`); a junction that was in a fault still needs the operator's confirmation.
6. Normal scheduling then resumes from persisted queues and timers.

**Database errors during recovery.** Each junction is recovered independently, and a failed step is
retried with backoff (0.5 s, 2 s, 5 s), so a transient connection drop neither stops the process nor
skips the remaining junctions. A junction that still cannot be recovered stays marked as
unrecovered: the server starts and serves the other junctions, the timer loop keeps retrying it, and
any work for it (telemetry, an operator command, a controller response or a timer evaluation)
runs its recovery first, so stale state is never acted on. The startup log reports
`Recovery pending for …` in that case. Only a failure to list the junctions, before any junction
has been touched, still stops the process after the retries.

Killed mid-transition (e.g. during YELLOW), the junction therefore comes back fail-safe and serves
traffic again only after the controller has confirmed ALL_RED. This was verified live (restart
during a manual GREEN: DEGRADED/RECOVERY → YELLOW → ALL_RED confirmed → AUTOMATIC) and in the tests.

---

## 4. Assumptions, Questions & Requirement Issues

**Interpretations**

- **Phases:** NORTH+SOUTH and EAST+WEST each move together; there are no protected turns.
- **"No conflicting greens"** is enforced as "at most one phase non-RED", so YELLOW on one phase with
  GREEN on the other is also forbidden.
- **`sequence_no` scope:** ordered per vehicle per junction. An event that is not newer than the last
  one seen for that vehicle is stored as `IGNORED_STALE` and changes nothing. A CLEARED that arrives
  before its ARRIVED makes the late arrival stale, so the vehicle is never counted.
- **Queues** are derived from waiting vehicles, not a counter, so they cannot go negative. Clearing a
  vehicle that is not waiting is stored as `IGNORED_NO_EFFECT`.
- **Timestamps** must carry a timezone and may be at most 5 minutes in the future (clock skew).
- **"Diverge → DEGRADED":** desired ≠ actual while a command is in flight is normal. Divergence is a
  fault when the controller reports a different state, or does not answer in time.
- **Fail-safe clears through YELLOW** instead of jumping to red, so vehicles are never given a
  sudden red.
- **"Emergency immediately triggers a safe transition":** it may cut the minimum GREEN short, but
  never YELLOW or ALL_RED.
- **Persistence:** PostgreSQL (one of the allowed options); MQTT (optional) was not implemented.

**Trade-offs and known limitations**

- **Latency:** development used a Neon database in another region; each query is a cross-continent
  round trip, so a signal step takes ~6 s and the backend test suite ~18 min. Correctness is not
  affected (lateness only lengthens clearances). Deploy the backend in the database's region.
- **Multiple instances:** junction state is safe (row locks), but startup recovery runs on every
  instance start and the simulated PLC's mode is held in memory. In production one process would own
  the controller links. Live updates from other instances arrive via a 3 s version poll.
- **No authentication** and no deletion or reconfiguration of junctions (the history is kept
  forever); both are out of the brief's scope.
- While a controller stays unreachable, a probe command and its timeout are logged every timeout
  period (noisy, but an honest record).
- A freshly accepted command's response shows the new controller command without its id (not yet
  persisted at that point); the junction view and the stream carry the real id.

**Questions I would ask the product owner:** Should emergencies be served in DEGRADED if the
controller recovers mid-emergency? Should an expired manual override hand back to the previous
manual phase after an emergency? What are realistic controller response times (to tune the default
5 s timeout)? Are per-direction (protected) phases needed for Junctions B–D?

---

## 5. Implementation Status & Next Steps

**Completed and verified**

- All hard safety invariants, enforced in the domain and backed by database guards.
- Idempotent telemetry ingestion with sequence handling and non-negative queues.
- Deterministic scheduling, starvation protection, non-blocking persisted timers.
- Emergency pre-emption, manual override with expiry, command arbitration and idempotency.
- Per-junction actor + PostgreSQL row locking, tested across two instances.
- Simulated PLC with ACK / NACK / OFFLINE / delayed ACK / timeout, desired vs actual, DEGRADED.
- Crash recovery that never resumes a GREEN, with per-junction retries on database errors.
- REST API, filterable paginated audit history, SSE live updates, OpenAPI 3.1 and a Postman collection.
- Operator console covering all four sections of the brief across seven pages, including the
  concurrent stress test and confirmation of sensitive operator actions.

**Partially implemented**

- Multi-instance operation (see limitations): state is safe; recovery and the PLC link assume a
  single controller-owning instance.

**Next steps**

1. Co-locate backend and database (removes the ~6 s step latency).
2. A real controller adapter (e.g. Modbus/OPC UA) behind the same interface as the simulated PLC.
3. A leader (e.g. a PostgreSQL advisory lock) for recovery and the controller link when scaling out;
   `LISTEN/NOTIFY` for instant cross-instance live updates.
4. Authentication and roles for operator commands; junction reconfiguration with history.
5. MQTT ingestion as an alternative transport to the same telemetry use case.

---

## 6. AI / Tool Usage

- **Claude Code (Anthropic, Claude Opus model)** was used as a pair programmer for the
  implementation: backend, frontend, tests and documentation, working milestone by milestone under
  the author's direction. The author reviewed each milestone's report, decided the open design
  questions and approved every commit.
- **ChatGPT** was used by the author to turn the assessment brief into a detailed working
  requirements document before implementation.
- **Development tools:** Prisma (schema and migrations), Vitest and Supertest, Playwright (browser
  tests), Redocly CLI (OpenAPI validation) and openapi-to-postmanv2 (Postman collection).
- **How AI output was checked:** behaviour is covered by unit, integration and browser tests; safety
  tests were checked by deliberately breaking the rules they protect; every milestone was exercised
  live against the real database. Several defects were found and fixed this way (timeouts measured
  before dispatch, a controller re-verification deadlock, in-time responses lost in the queue, and
  a startup recovery that exited on a transient database error).
- No AI functionality is part of the application itself.

---

## API

Full reference with request/response examples and error cases: [docs/openapi.yaml](docs/openapi.yaml).
[docs/postman-collection.json](docs/postman-collection.json) is generated from it with runnable
bodies (variables `baseUrl`, `junctionId`, `commandId`).

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | API and database health |
| `POST` / `GET` | `/api/junctions` | Create / list junctions |
| `GET` | `/api/junctions/:id` | Current state: desired vs actual signals, queues, waiting vehicles, mode, controller |
| `GET` | `/api/junctions/:id/history` | Audit history, filter `event_type`, `direction`, `mode`; paging `limit`, `before_id` |
| `GET` | `/api/junctions/:id/stream` | Live updates (Server-Sent Events) |
| `POST` | `/api/telemetry/events` | `VEHICLE_ARRIVED` / `VEHICLE_CLEARED` |
| `POST` | `/api/junctions/:id/commands` | `MANUAL_GREEN_REQUEST` / `RETURN_TO_AUTOMATIC` |
| `POST` | `/api/controller/ack` | Controller `ACK` / `NACK` / `OFFLINE`, optional `delay_ms` |
| `GET` / `PUT` | `/api/controller/simulation/:id` | Simulated PLC mode (`AUTO_ACK` / `MANUAL`) |

Errors always have the shape `{ "error": { "code", "message", "details"? } }`.

---

## Tests

```bash
npm test               # backend: unit + integration (PostgreSQL)
npm run test:e2e       # browser tests: real backend + production frontend build, in Chrome
npm run typecheck      # backend + frontend
npm run lint           # backend + frontend
npm run build          # production builds
```

| Suite | Scope |
|---|---|
| Backend unit (Vitest) | Safety rules, state machine, scheduler, arbitration, controller rules, recovery, telemetry rules, routes; includes seeded randomized simulations (thousands of steps, with faulty controllers) |
| Backend integration (Vitest + PostgreSQL) | Persistence and database guards, idempotency, ordering, concurrency across two instances, exact clearance timing with an injected clock, controller faults, recovery, API and SSE |
| Browser (Playwright) | Every console control against the real stack: junction creation, traffic, emergency (conflict check sampled throughout), manual override, delayed ACK / NACK / OFFLINE / timeout, stress test, history filters and paging, backend outage and recovery; navigation across all pages on one live connection; confirmation dialogs (Cancel sends nothing); recorded audit outcomes; every page at phone width |

- Integration and browser tests use an isolated `test` schema on `DIRECT_URL` and never touch the
  `public` schema. Integration tests empty that schema between tests; run the two suites one after
  the other, not at the same time.
- Browser tests start their own backend (port 4100) and a production build of the console
  (port 3100, built into `frontend/.next-e2e`), using the installed Chrome.

---

## Deployment (manual)

The backend is a long-running process (timer loop, SSE, simulated PLC), so it needs a host that
runs a persistent Node.js service (e.g. Render, Railway, Fly.io), not serverless functions. The
console can be hosted anywhere Next.js runs (e.g. Vercel).

**Database:** create a PostgreSQL database (e.g. Neon) **in the same region as the backend**. Use the
pooled URL as `DATABASE_URL` and the direct URL as `DIRECT_URL`.

**Backend service** (repository root):

| Setting | Value |
|---|---|
| Build | `npm ci && npm run prisma:generate -w backend && npm run build -w backend` |
| Release / pre-start | `npm run prisma:deploy -w backend` (applies migrations; non-destructive) |
| Start | `npm run start -w backend` |
| Health check | `GET /api/health` (200 when the database is reachable, 503 otherwise) |
| Environment | `DATABASE_URL`, `DIRECT_URL`, `PORT` (if the host requires it), `CORS_ORIGIN=https://<console-domain>`, `NODE_ENV=production` |
| Instances | **1** (the simulated controller link and recovery assume a single instance) |

Run `npm run db:seed -w backend` once to create Junction A (optional: junctions can be created from
the console). The host must not buffer responses on `/api/junctions/:id/stream` (the server sends
`X-Accel-Buffering: no`).

**Console** (`frontend` directory):

| Setting | Value |
|---|---|
| Build / start | `npm run build` / `npm run start` (or the platform's Next.js defaults) |
| Environment | `NEXT_PUBLIC_API_URL=https://<backend-domain>` (read at **build** time) |

**After deploying:** open the console, check the top bar shows "Backend online · DB up" and
"Live updates: connected", confirm that Junction A's PLC link turns ONLINE after startup recovery,
and run the stress test once. The backend log should read `Recovery started for N junction(s)`; a
`Recovery pending for …` line means the database was unreliable at startup and recovery is being
retried.
