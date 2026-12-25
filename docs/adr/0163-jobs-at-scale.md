# 0163. Jobs at scale: workspaces take turns, runs sized by memory, worker processes

- Status: Accepted
- Date: 2026-11-09
- Amends: 0053 §10 (its addendum of 2026-11-09), 0005 (how the outbox claims)
- Code: engine `outbox.ts` (`claimWhere`, `turnKey`, `laneLimits`, `memoryBudget`, `resizeLanes`, `laneAlarm`,
  `claimLaneAlarm`, `RUN_MEMORY_BYTES`, `APP_JOB_KINDS`), `cache.ts` (`shareCacheInvalidations`); db `client.ts`
  (`MIGRATIONS_LOCK`); server `start.ts` (`SERVER_ROLE`, the lanes' limits at boot), `workers.ts` (the late beats,
  `slowLaneMessage`), `routes/health.ts` (`workerHealth`); config `OUTBOX_MAX_IN_FLIGHT_CEILING`, `SERVER_ROLE`; tests
  `outbox.test.ts`, `run-cost.test.ts`, `cache-share.test.ts`, db `migrate-lock.test.ts`

## Context

ADR 0053's addendum of 2026-11-09 split the job pump into a quick lane and a long one, and let the slots grow while
jobs wait, but no further than 4 jobs per database connection: 64 slots by default. More people would bring the same
waits back. Claims were also first come, first served across workspaces, so a burst of routines in one workspace made
every other workspace's routines wait behind it.

## Decision

1. **Workspaces take turns.** In each lane, a claim ranks the due jobs per workspace, oldest first, after the jobs of
   that lane the workspace already runs on any process (`processing`, lease live), and takes the lowest ranks: round
   robin, with credit for what each one holds. One workspace's burst queues only that workspace; a workspace alone
   uses every slot. Jobs of no workspace (an email to an address, an account's contact) take turns by kind
   (`coalesce(org_id::text, kind)`, bytewise), so a backfill of one kind holds back neither the workspaces nor the
   other kinds: a sync of every account's contact, say, and the sign-in emails. The ranking runs in materialized
   CTEs without locks (a window function can't take `FOR UPDATE`); one more, which runs once whatever the plan, locks
   with `FOR UPDATE … SKIP LOCKED` and checks the due condition again. It ranks every due job of the lane, however long
   one workspace's backlog is: the claim read them all before too, since the due condition's two states (pending, and
   a lease run out) can't come in order from the partial indexes, and it now sorts them by workspace as well.
2. **Runs hold no database connection while they wait.** Every transaction in the engine and the server (350 sites)
   was scanned for anything awaited besides the database, and the flagged ones read: none waits on a model, a tool
   or a computer. The gateway reserves the budget, streams outside any transaction, then settles; a call to a computer
   held by another process polls its `machine_rpc` row in short reads; secrets are sealed before their transaction.
   So the database bounds only the quick lane, and memory bounds the long one.
3. **Lanes sized by what bounds them.** Quick jobs read and write more than they wait: at most 4 per connection
   (`DATABASE_POOL_MAX`) run at once, claims included. Measured by `run-cost.test.ts` (100 real runs through the
   executor and the gateway, the fake model held after its first words, PGlite in the same process): a waiting run
   holds about 115 KB of heap; with all 100 waiting, timers fire at most 2 ms late; a run's whole life costs about
   47 ms of CPU, the database's work included. `RUN_MEMORY_BYTES` assumes 4 MB, and the long lane grows to as many
   runs as half the process's memory holds beside what it held at boot: about 400 on a 4 GB container, about 1,900 on
   16 GB. Its memory (`memoryBudget`) is its container's limit (`process.constrainedMemory()` on Linux), and on a
   computer it shares, as with the database and the speech server of the compose file, no more than it holds plus what
   was free there when it started. Runs that hold far more (images) meet the live brake below.
   `OUTBOX_MAX_IN_FLIGHT_CEILING` is now optional, a cap over both lanes. On the built-in database the slots stay
   where they start.
4. **Growth, and what stops it.** Every 30 s, a lane whose jobs waited over 2 s doubles, within its limit and the
   total's, quick first; one that waited for nothing and used half its slots or fewer halves, never below where it
   started. Nothing grows while the processor is busy (over 30 of the step's 300 timer beats late by 100 ms or more,
   each beat a long block swallowed counted) or the database is slow (a `select 1` over 100 ms, waiting for a
   connection included), and the lanes grow only by the slots the memory left under 80% holds (`RUN_MEMORY_BYTES`
   each); past 85%, the long lane halves, and between the two nothing grows or halves, so memory a process keeps
   doesn't shed at the line it just grew to. The runs it holds go on, no new one starts until they fit, and quick jobs
   keep their own slots. While something brakes, a quiet step halves nothing: the brake would keep the lane from
   growing back, and a process that held more memory each hour (a leak) ratcheted its long lane down to a third in
   two hours. The limits stay those worked out at boot: worked out again from a leaking process's memory, the long
   one fell to where the lane starts once the process held half its memory, and the lane, halved on quiet steps with
   nothing braking, could no longer grow back.
5. **Worker processes.** `SERVER_ROLE=worker` runs the jobs and the timers, with no app, API, sockets, operator API
   or usage report; over HTTP it answers `/api/health` alone, so its container turns healthy and a deploy that waits
   for it goes on. Every process claims from the same queue without two holding a job at once (a job whose process
   stopped mid-way runs again once its lease ends), and the turns count every process's jobs. A worker reaches
   computers through the process that holds their socket (`machine_rpc`), and leaves pushes to the app
   (`APP_JOB_KINDS`): a push waits while its person has the app open, which in core only the process holding their
   socket knows (`Presence` is in memory). So is a look at the agents' AI in a call (`call.ai`), as what their answers
   opened and found is in the app's memory (ADR 0298). PostgreSQL only.
   - Migrations: processes booting together take turns on an advisory lock (`MIGRATIONS_LOCK`, on a connection of
     its own): drizzle's migrator takes none, and two of them would both apply, and both record, a migration with no
     DDL, which every later boot then refuses. A process that finds the lock taken asks again every half second
     instead of waiting inside `pg_advisory_lock`: a session waiting there holds a snapshot, and a migration that
     builds an index concurrently (`migrateInSteps`) ends only once every older snapshot is gone, so the two would
     wait for each other. A worker may leave them to the app (`RUN_MIGRATIONS_ON_BOOT=false`).
   - Caches: an invalidation of the per-process caches (scopes, members, credentials, settings) made in one process
     is published over the Postgres pub/sub and applied in every other one, which never publishes it again. A process
     whose LISTEN came back after a gap forgets everything it cached: what was sent meanwhile never reached it.
   - Starting over: shedding gives back what runs hold, never what the process itself keeps (a leak), so a worker past
     the brake stays at the slots it was cut to while runs wait. After two minutes of that (`heldByMemory`: memory
     brakes, runs wait over 30 s and the runs going, not the slots left, explain under a quarter of its memory, four
     steps in a row) it stops as for a deploy, by the same signal, and its supervisor starts it again. One worker each
     10 minutes (`worker.startOver`, a row all of them take turns on), none in its first 10 minutes. The app never does:
     people's
     sockets are on it.
   - The way to scale: when jobs keep waiting, add a worker process (SELF_HOSTING.md, "More at once: worker
     processes"). Each one adds as many jobs at once as the app runs, with its own `DATABASE_POOL_MAX` connections
     and one it listens on.
6. **Told when to add one.** A lane whose wait (the p90 of its claims, or its oldest job still due) stays over its
   threshold for 5 minutes (quick jobs 5 s, agents' runs 30 s, routines 5 minutes) goes to the error reporter,
   naming the lane and saying to add a worker process, or, on the built-in database, to raise `OUTBOX_MAX_IN_FLIGHT`
   or move to PostgreSQL. Once per lane and hour across every process: the first to record it tells (a finished
   outbox row keyed by the lane and the hour). No page shows it: none shows the job queue today.

## Consequences

- A claim reads every due job of its lane and sorts them by workspace: under a millisecond at everyday backlogs, about
  60 ms for 100,000 due jobs on PGlite, where the claim before turns took about 25 ms. Past backlogs like that, the
  way on is an index on (workspace, due) and a lateral per workspace (`ponytail:` in `claimWhere`).
- Turns count jobs, not their length: a workspace keeps the slots its long runs hold, and the next free slot goes to
  whoever holds fewer.
- One process may run hundreds of agents' runs at once. Model providers' rate limits apply to each workspace's own
  keys, and computers keep their own lines.
- Tests: a workspace running jobs on another worker claims after one running none; jobs of no workspace take turns by
  kind; one workspace's burst of 20 routines leaves another's 3 their turns, and a backlog of 10,050 leaves another
  workspace its turn; two pumps on one database never claim a job twice and share the turns; quick jobs stay within
  their lane's limit; each brake and the shedding, quick jobs still claimed under runs left over a shed; the memory a
  process counts on beside a database; one alarm per lane and hour; a run's cost under its budget; a worker leaves
  pushes to the app; cache invalidations across processes, and a LISTEN gap that clears them; the worker's health
  check. On a real server only (`TEST_DATABASE_URL`): a claim skips the jobs another worker is taking, and
  processes booting together record each migration once.

## Addendum (2026-11-23): overload, restarts and the slots' ceiling

A process that fell behind (its memory nearly full, runs waiting minutes to be claimed) was restarted; the runs left
waiting all started in its first seconds while every app reconnected to it at once and read everything again, so
it fell behind again. Four changes keep a process that falls behind from taking everything with it:

- **Load shedding** (server `load-shed.ts`, `watchLoad`): every 5 s the process reads its event loop's p99 delay and
  how long a `select 1` waits for a connection; past `LOAD_SHED_EVENT_LOOP_MS` or `LOAD_SHED_DB_WAIT_MS` it is
  overloaded: new WebSocket upgrades and `GET /api/app/*` get a 503 `server_busy` with a `Retry-After` of 5 to 15 s
  (spread, so they don't all return in the same second); writes, sign-in and open sockets carry on. With
  `LOAD_SHED_MAX_SOCKETS` apps connected only new upgrades get the 503. `/api/health` says `overloaded` with a 200, and
  `/api/health?load=1` with a 503, so a proxy's active health check across several processes steers new requests to
  another one. Not 503 by default: overload often hits every process at once (one database) and passes by itself,
  and a container's health check, a deploy's wait, an uptime monitor or a single process's proxy would take it for
  down. Links a person opens (a provider's OAuth return, a download) are never shed. The web and phone apps try a busy read again after its
  `Retry-After` (client `busy-retry.ts`), up to 6 times.
- **Stale sockets** (server `realtime/ws.ts`): Bun's own heartbeat (`sendPings`, `idleTimeout`) closes a socket that
  answers nothing for 2 minutes. Each app connection now sends its own id (`?tab=`): its new socket replaces the one
  it left behind in this process at once, instead of both holding subscriptions until the timeout. A person has at
  most 50 sockets per process; past that a new one gets a 429 with `Retry-After`.
- **A ramp after a restart** (`createOutboxPump`'s `startupRamp`, `STARTUP_RAMP_MS`): for its first minute a process
  starts long jobs at most a tenth of its starting long slots per second; quick jobs don't wait for it.
- **A ceiling by connections** (`laneLimits`, `JOBS_PER_DB_CONNECTION`): unless `OUTBOX_MAX_IN_FLIGHT_CEILING` says
  otherwise, the lanes together grow to 8 jobs per database connection at most, not as far as memory alone allows.
  At boot the server warns when `DATABASE_POOL_MAX` is below one connection per 4 starting slots (`poolNeededFor`).

Tests: server `load-shed.test.ts` (each signal, the 503s and the health check, writes and open sockets carrying on,
a tab's socket replaced, the per-person cap); engine `outbox.test.ts` (the ramp, the ceiling, `poolNeededFor`);
client `busy-retry-lib.test.ts`, `realtime.test.ts` (the tab id).

## Addendum (2026-12-06): a cap per workspace, gates that don't wait on their locks

Taking turns orders the claims but caps nothing: a workspace alone in a lane for a moment took every slot, and its
slow jobs then held them, and the database connections behind them, while other workspaces' jobs came in.

- **A cap per workspace and lane** (`claimWhere`'s `cap`, `workspaceCapOf`, `ClaimOptions.workspaceCaps`): while
  another workspace (or, for jobs of none, another kind) has jobs due or running in a lane, a workspace holds at most
  a quarter of that lane's slots in the claiming process, at least 2, across every process (`busy` counts them all).
  The quick lane counts every slot it may take now. Alone in the lane, it still takes every slot. The cap grows with
  the slots; `OUTBOX_MAX_PER_WORKSPACE` sets it instead. It is checked as the claim ranks, so workers claiming at the
  same instant may each fill it once.
- **Gates that look again instead of waiting** (`tryXactLock`): a computer's room gate (`room:`, and a sign-in's
  `sign-in:`), a key's line (`key-line:`) and a parked wake's look (`inbox:`) take their advisory lock only if it is
  free within a few looks 25 ms apart (its holders keep it for a few short queries, so a gate that only raced another
  one goes on). Busy, they answer when to look again (`ROOM_BEHIND_RETRY_MS`, `KEY_LINE_SPACING_MS`, the next look after
  `INBOX_LOOK_MS`) instead of holding a connection while they wait.

Tests: engine `outbox.test.ts` (a burst of 500 against another workspace's jobs, the pump's default cap),
`calm-wakes.test.ts` (a busy room gate, a busy parked wake), `key-line.test.ts` (a busy line).

## Addendum (2026-12-21): a workspace's own burst is no slow worker

`GET /vitals`' `runClaims` says how long runs wait for a worker, and an operator's alarm reads it. It counted the runs
a workspace's cap held back, so one workspace's burst read as every worker being slow. Those runs are now apart, in
`runClaims.held` (`runClaimWaits`): the workspace had a run at work, and another workspace's later run was claimed
within 10 s of its creation, in the last 5 minutes of the wait. What the workers did is read, not the cap: each process
has its own, and it moves with the slots. When the workers stall nothing is claimed at once: runs created since count
right away, and the held ones after those 5 minutes.

Tests: engine `process-vitals.test.ts`.

## Addendum (2026-12-24): past its share, a workspace takes the free slots

The cap counts a workspace's runs on every worker and compares them with a quarter of one process's slots: with two
workers, an eighth of them all. A workspace whose agents ask each other reached it, and its next runs waited for its own
to end while most slots were empty.

- **Free slots past the cap** (`ClaimOptions.keepForShare`, `claimWhere`'s `spare`): in the long lane, a claim first takes
  every job under a cap, then jobs of workspaces past theirs, as long as the process keeps a quarter of its long slots
  (one workspace's share) free. A burst still can't take the slots before the others' runs come in: those start at once
  in the quarter kept, and rank before the burst's. Quick jobs and background work keep the cap as it was: quick jobs
  end in moments, and background work has nobody waiting on it.
- **The quarter is what a burst leaves, not a promise**: quick jobs past their own slots are taken off the room first, and
  background work may still use the quarter down to `personSlotsOf`. The burst's slots go to the others' runs as they free.
- **The ceiling stays** (`OUTBOX_MAX_IN_FLIGHT_CEILING`): no process runs more at once than before.
- **An operator's own cap is a hard one**: with `OUTBOX_MAX_PER_WORKSPACE` set, a workspace never goes past it.

Tests: engine `outbox.test.ts` (a burst of 500 next to another workspace's runs, by default, with the
operator's cap, and with quick jobs in the long slots).
