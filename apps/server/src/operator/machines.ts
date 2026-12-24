import { TASK_EXECUTORS, type TaskExecutor } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  issueManagedMachine,
  listMachineRequests,
  machineNetworkFailures,
  NETWORK_FAILURES_MINUTES_MAX,
  OPERATOR_MACHINE_ACCOUNTS,
  OPERATOR_TASK_STATUSES,
  operatorAgentsReach,
  operatorMachine,
  operatorMachines,
  operatorTasks,
  PROVISIONING_REASONS,
  PROVISIONING_STATES,
  PROVISIONING_STEPS,
  revokeManagedMachine,
  setMachineEgressWaiting,
  setMachineMaintenance,
  setMachineMoving,
  setMachineStandby,
  setProvisioning,
} from "@agenteschat/engine";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../http/errors";
import { body, iso, json, noContent, OrgParams } from "../routes/app/context";
import type { OperatorDeps } from "./app";
import { accountFacts, Next, paging } from "./lookups";
import { Count, Instant, Time } from "./runs";

const tags = ["Operator"];
const MAX_AHEAD_MS = 7 * 86_400_000;
const errors = {
  400: errorResponse("Invalid request"),
  401: errorResponse("Missing or wrong token"),
  404: errorResponse("Not found"),
};

const Specs = z
  .object({
    cpus: z.number().int().min(1).max(1024),
    memoryGb: z.number().min(0).max(65536),
    diskGb: z.number().min(0).max(1_000_000),
  })
  .openapi("OperatorMachineSpecs", { description: "What the workspace is told it gets." });

const Provisioning = z
  .object({
    state: z.enum(PROVISIONING_STATES),
    step: z.enum(PROVISIONING_STEPS).nullable(),
    stage: z.string().nullable().openapi({ description: "With `preparing`: the stage you gave." }),
    reason: z.enum(PROVISIONING_REASONS).nullable(),
    since: z.string().nullable().openapi({ description: "When this state (and step or reason) began." }),
    requestedAt: z.string().openapi({
      description: "When its people started waiting: the computer's last removal, else the workspace's creation.",
    }),
    expectedReadyAt: z
      .string()
      .nullable()
      .openapi({ description: "With `preparing`: the earliest ready time you gave in this wait." }),
    specs: Specs.nullable(),
  })
  .openapi("OperatorProvisioning");

const MachineRequest = z
  .object({
    orgId: z.uuid(),
    orgName: z.string(),
    createdAt: z.string(),
    owner: z.object({ userId: z.string(), email: z.string() }).nullable().openapi({ description: "Its first owner." }),
    provisioning: Provisioning.nullable().openapi({ description: "What you last said about it; null: nothing yet." }),
  })
  .openapi("OperatorMachineRequest");

const RequestPage = z
  .object({
    requests: z.array(MachineRequest),
    next: z.string().nullable().openapi({ description: "`cursor` for the next page; null on the last one." }),
  })
  .openapi("OperatorMachineRequestPage");

const ProvisioningInput = z.object({
  state: z.enum(["preparing", "waiting", "problem"]).openapi({
    description: "`ready` is not yours to set: it comes with the computer's first hello.",
  }),
  step: z
    .enum(PROVISIONING_STEPS)
    .optional()
    .openapi({ description: "With `preparing`: reserving, starting, installing or connecting; ignored otherwise." }),
  stage: z.string().max(64).optional().openapi({
    description:
      "With `preparing`: what the computer is doing within `step` (ordering, wiping, starting, booting, updating, restarting, network, firewall, apps, connecting); ignored otherwise. Any word is kept: the apps say one they have no words for as its step.",
  }),
  reason: z
    .enum(PROVISIONING_REASONS)
    .optional()
    .openapi({ description: "With `waiting`: capacity; ignored otherwise." }),
  expectedReadyAt: z.iso
    .datetime({ offset: true })
    .refine((at) => Date.parse(at) <= Date.now() + MAX_AHEAD_MS, "At most 7 days ahead")
    .optional()
    .openapi({
      description:
        "With `preparing`: when the computer should be ready, at most 7 days ahead; ignored otherwise. A wait counts down to the earliest time it was told: a later one, or a report without one, leaves it as it is, so people see the wait run over.",
    }),
  specs: Specs.optional().openapi({ description: "Kept from before when absent." }),
});

const Issued = z
  .object({
    machineId: z.uuid(),
    enrollCode: z.string().openapi({
      description:
        "Single use. The computer redeems it at `POST /api/machines/device/token` (`{ deviceCode }`) on the public address, like a confirmed connection code. Never log it.",
    }),
    expiresAt: z.string(),
  })
  .openapi("OperatorIssuedMachine");

const Machine = z
  .object({
    id: z.uuid(),
    kind: z.enum(["connected", "host", "managed"]),
    managed: z.boolean().openapi({ description: "The workspace's own computer, the one you issue." }),
    name: z.string(),
    online: z.boolean(),
    lastSeenAt: z.string().nullable(),
    runnerVersion: z.string(),
    protocol: z.number().int(),
    standby: z.boolean().openapi({
      description:
        "You put the workspace's computer in standby (`PUT …/standby`) and it hasn't connected since. False for every other computer.",
    }),
    busy: z.boolean().openapi({
      description:
        "The workspace's computer is in use now: a run of the workspace queued or running, a run waiting for this computer, a task running on it, someone in control of one of its agents' screens, or someone wanting it in the last 2 minutes (an open view of it asks every few seconds). Busy in standby: something waits for it. False for every other computer.",
    }),
    lastUsedAt: z.string().nullable().openapi({
      description:
        "When the workspace's computer was last used: the latest of the workspace's runs and this computer's tasks of the last 7 days, the last time something wanted it, and its people's last visit. Null for every other computer, or when nothing says.",
    }),
    workedAt: z.string().nullable().openapi({
      description:
        "`lastUsedAt` without its people's visit: the latest of the workspace's runs and this computer's tasks of the last 7 days and the last time something wanted it. A wake on a guess (`machine.wake_wanted` with `why: intent`) not followed by any of these is no use of it. Null for every other computer, or when nothing says.",
    }),
    routineDueAt: z.string().nullable().openapi({
      description:
        "When the workspace's computer is next needed by a routine: the soonest firing of an active scheduled or one-time routine (reminders left out) of an agent that works on it, its spread past the slot included. Pausing, editing or deleting a routine changes it at once; a slot just past stays until it fires, within minutes. Have the computer awake by then. Null for every other computer, or when none is due.",
    }),
    orgId: z.uuid(),
    executors: z.array(z.object({ name: z.string(), version: z.string().nullable() })).openapi({
      description:
        "What its runner found on it that says its version: its coding CLIs (`claude`, `codex`…) and its agents' `browser`. `version` is the line each printed; null when that isn't a plain version.",
    }),
    accounts: z.array(z.object({ ...accountFacts, shared: z.boolean() })).openapi({
      description: `Its AI accounts, most recently used first: at most ${OPERATOR_MACHINE_ACCOUNTS} across one answer's computers (\`GET /ai-accounts?orgId=\` pages them all). \`shared\`: one sign-in thinks for every agent its owner gives it. No email or label.`,
    }),
    accountCount: Count.openapi({ description: "How many AI accounts it has." }),
    openTasks: Count.openapi({
      description: "Background tasks queued or running on it, and interrupted ones that may still come back.",
    }),
    holds: Count.openapi({ description: "What agents keep running on it now (`keep_running`)." }),
    waitingRuns: Count.openapi({ description: "Runs waiting for it: for it to come back, or for room on it." }),
    deletedAt: z.string().nullable().openapi({
      description: "When it was removed. Always null in a workspace's list, which leaves removed computers out.",
    }),
    egressStalledAt: z.string().nullable().openapi({
      description:
        "A person's computer that lends its internet (ADR 0237): since when it is online but its lent connections fail, so the workspace's agents go their usual way, or have none where it is lent \"only\". Cleared by the next connection it carries. Null for every other computer.",
    }),
    egressShare: z.boolean().openapi({
      description:
        "A person's computer: whether it lends its internet to the workspace's agents (ADR 0237). The column's value for every other computer, where it means nothing.",
    }),
    egressOnly: z.boolean().openapi({
      description:
        "With `egressShare`: the workspace's agents use only this computer's internet (\"Use only this computer's internet\"), and have none while it carries nothing.",
    }),
    egressVia: z.uuid().nullable().openapi({
      description:
        "The lending computer carrying this computer's agents' connections now (ADR 0237). Null: none does, and they go their own way.",
    }),
    lentCutOffSince: z.string().nullable().openapi({
      description:
        "The workspace's computer: since when its agents have no internet because they use only a person's computer's (\"Use only this computer's internet\") and none such carries it, offline or passing nothing on. Null: they have internet, and for every other computer.",
    }),
  })
  .openapi("OperatorMachine");

const MachineList = z
  .object({
    machines: z.array(Machine),
    provisioning: Provisioning.nullable().openapi({
      description: "How far the workspace's own computer is, as a provisioner last said; null: nothing said.",
    }),
  })
  .openapi("OperatorMachineList");

const machineJson = (m: NonNullable<Awaited<ReturnType<typeof operatorMachine>>>) => ({
  ...m,
  lastSeenAt: iso(m.lastSeenAt),
  lastUsedAt: iso(m.lastUsedAt),
  workedAt: iso(m.workedAt),
  routineDueAt: iso(m.routineDueAt),
  deletedAt: iso(m.deletedAt),
  egressStalledAt: iso(m.egressStalledAt),
  lentCutOffSince: iso(m.lentCutOffSince),
  accounts: m.accounts.map((a) => ({
    ...a,
    lastSuccessAt: iso(a.lastSuccessAt),
    lastFailureAt: iso(a.lastFailureAt),
  })),
});

const NetworkFailure = z
  .object({
    machineId: z.string(),
    orgId: z.string(),
    lastNetworkFailureAt: z.string(),
    lastSuccessAt: z.string().nullable(),
    lentOnly: z
      .object({
        lending: z.boolean(),
        lenders: z.array(
          z.object({ machineId: z.string(), online: z.boolean(), paused: z.boolean(), stalled: z.boolean() }),
        ),
      })
      .nullable(),
  })
  .openapi("OperatorMachineNetworkFailure");

const ReachCauses = ["lent_offline", "lent_stalled", "ours", "own"] as const;
const AgentsReach = z
  .object({
    machineId: z.string(),
    kind: z.enum(["connected", "host", "managed"]),
    ok: z.boolean(),
    cause: z.enum(ReachCauses).nullable().openapi({
      description:
        "Why its agents have no internet: `lent_offline` / `lent_stalled` the workspace uses only a person's computer's internet and it is offline or carries nothing, `ours` our side reconnects the workspace's computer, `own` a person's computer or a server with no internet of its own. Null: they reach it.",
    }),
    since: z.string().nullable().openapi({ description: "When the outage began; it stays put for the whole cut." }),
    causeMachineId: z
      .string()
      .nullable()
      .openapi({ description: "The lent computer for a lent cause, else this one." }),
    lender: z
      .object({
        machineId: z.string(),
        online: z.boolean(),
        stalled: z.boolean(),
        only: z.boolean(),
        pairedByUserId: z.string().nullable(),
      })
      .nullable(),
    waitingRuns: z.number().int().openapi({ description: "Runs waiting on that outage now." }),
    lastNetworkFailureAt: z.string().nullable(),
    lastSuccessAt: z.string().nullable(),
    fix: z
      .object({ code: z.enum([...ReachCauses, "ok"]), words: z.string() })
      .openapi({ description: "Fixed English of ours for the cause and its fix: never anything a customer typed." }),
  })
  .openapi("OperatorAgentsReach");

const TaskQuery = z.object({
  agentId: z.uuid().optional(),
  from: Instant.optional().openapi({ description: "Created at or after." }),
  ...paging,
});

const TaskPage = z
  .object({
    tasks: z.array(
      z.object({
        id: z.uuid(),
        agentId: z.uuid(),
        machineId: z.uuid(),
        runId: z
          .uuid()
          .nullable()
          .openapi({ description: "The run whose `start_task` started it; null: the server resumed it." }),
        missionId: z.uuid().nullable(),
        channelId: z.uuid().openapi({ description: "The conversation it reports to." }),
        threadRootId: z.uuid().nullable().openapi({ description: "Its thread there; null: the main timeline." }),
        executor: z
          .enum(TASK_EXECUTORS as [TaskExecutor, ...TaskExecutor[]])
          .nullable()
          .openapi({ description: "Null: one this server doesn't know." }),
        status: z.enum(OPERATOR_TASK_STATUSES).openapi({
          description:
            "`interrupted`: its process went away without an exit (its computer went offline); with `endedAt` null it may still come back or be resumed.",
        }),
        exitCode: z.number().int().nullable(),
        signal: z.string().nullable().openapi({ description: "What ended its process, when a signal did." }),
        seconds: Count.nullable().openapi({
          description: "How long it ran, as its computer said, else from its times.",
        }),
        session: z.enum(["resumed", "cold"]).nullable().openapi({
          description:
            "`resumed`: it went on with a coding CLI session an earlier task of its agent had (the computer checks the session is on its disk), or resumed one after an interruption. `cold`: a new session. Null: no session (`shell`).",
        }),
        resumedFromId: z.uuid().nullable().openapi({ description: "The interrupted task it resumes." }),
        resumeCount: Count.openapi({ description: "Resumes in its chain so far." }),
        resultChars: Count.nullable().openapi({ description: "How long its result is; null: it kept none." }),
        createdAt: Time,
        startedAt: Time.nullable(),
        endedAt: Time.nullable(),
      }),
    ),
    next: Next,
  })
  .openapi("OperatorTaskPage");

const MachineParams = OrgParams.extend({ machineId: z.uuid().openapi({ param: { name: "machineId", in: "path" } }) });

export function registerOperatorMachines(api: OpenAPIHono, { db, config, pubsub, emails }: OperatorDeps) {
  api.openapi(
    createRoute({
      method: "get",
      path: "/machine-requests",
      tags,
      summary: "Workspaces waiting for their computer, oldest first",
      description:
        "Active workspaces whose computer isn't ready (one on hold, suspended or being deleted is never listed). Empty unless `MACHINE_PROVISIONING=external`.",
      request: {
        query: z.object({
          limit: z.coerce.number().int().min(1).max(200).default(100),
          cursor: z.string().max(200).optional(),
        }),
      },
      responses: { 200: json(RequestPage), 400: errors[400], 401: errors[401] },
    }),
    async (c) => {
      const page = await listMachineRequests(db, config.MACHINE_PROVISIONING, c.req.valid("query"));
      return c.json(
        { ...page, requests: page.requests.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) },
        200,
      );
    },
  );

  api.openapi(
    createRoute({
      method: "put",
      path: "/orgs/{orgId}/provisioning",
      tags,
      summary: "Say how far the workspace's computer is",
      description:
        "Its people see it live, with the time left and the stage. The time `since` restarts only when the state, step or reason change. One wait counts down to the earliest ready time you gave it: a later one changes nothing they see, so a part running long reads as running over, until another state, a removal or a hold starts a new wait. A ready time over a minute ahead (the wait's earliest), `waiting` or `problem` tells the owners they'll get an email when it's ready (when this server sends email). Refused (409 `provisioning.ready`) once the computer is ready, until it is removed, and (403 `org.paused`, `org.suspended`, `org.deleting`) unless the workspace is active and not being deleted: one held, suspended or being deleted waits for no computer, and what you last said of it is gone.",
      request: { params: OrgParams, body: body(ProvisioningInput) },
      responses: {
        204: noContent[204],
        ...errors,
        403: errorResponse("The workspace isn't active"),
        409: errorResponse("The computer is ready"),
      },
    }),
    async (c) => {
      const { expectedReadyAt, ...input } = c.req.valid("json");
      const found = await setProvisioning({ db, pubsub, emails }, c.req.valid("param").orgId, {
        ...input,
        ...(expectedReadyAt ? { expectedReadyAt: new Date(expectedReadyAt) } : {}),
      });
      if (!found) return apiError(c, 404, "not_found", "No workspace with this id");
      return c.body(null, 204);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/orgs/{orgId}/machines",
      tags,
      summary: "The workspace's computer, and a code for it to connect with",
      description:
        "One per workspace: the first call makes it, every later one issues a new code for the same computer (an earlier unused code stops working), and one removed comes back. The code lives 10 minutes; once redeemed, the computer's first hello makes it ready and gives it the workspace's agents that have no computer. Refused (403 `org.paused`, `org.suspended`, `org.deleting`) unless the workspace is active and not being deleted.",
      request: { params: OrgParams, body: body(z.object({ name: z.string().trim().max(80).optional() })) },
      responses: { 200: json(Issued), ...errors, 403: errorResponse("The workspace isn't active") },
    }),
    async (c) => {
      const issued = await issueManagedMachine({ db }, c.req.valid("param").orgId, c.req.valid("json"));
      if (!issued) return apiError(c, 404, "not_found", "No workspace with this id");
      return c.json({ ...issued, expiresAt: issued.expiresAt.toISOString() }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/orgs/{orgId}/machines",
      tags,
      summary: "The workspace's computers, its own and the ones its people connected",
      description:
        "Oldest first. Whether each is there, what runs on it and what waits for it: never a token, a code, its hostname, its folders or its address.",
      request: { params: OrgParams },
      responses: { 200: json(MachineList), ...errors },
    }),
    async (c) => {
      const found = await operatorMachines(db, c.req.valid("param").orgId);
      if (!found) return apiError(c, 404, "not_found", "No workspace with this id");
      return c.json({ machines: found.machines.map(machineJson), provisioning: found.provisioning }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/orgs/{orgId}/tasks",
      tags,
      summary: "A workspace's background tasks on computers, newest first: how each ran and ended",
      description:
        "Facts alone: never a task's title, command, prompt, output or files. Of its result, only how long it is.",
      request: { params: OrgParams, query: TaskQuery },
      responses: { 200: json(TaskPage), ...errors },
    }),
    async (c) => {
      const { from, ...query } = c.req.valid("query");
      const page = await operatorTasks(db, c.req.valid("param").orgId, {
        ...query,
        ...(from ? { from: new Date(from) } : {}),
      });
      if (!page) return apiError(c, 404, "not_found", "No workspace with this id");
      const tasks = page.tasks.map((t) => ({
        ...t,
        createdAt: t.createdAt.toISOString(),
        startedAt: iso(t.startedAt),
        endedAt: iso(t.endedAt),
      }));
      return c.json({ tasks, next: page.next }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "put",
      path: "/orgs/{orgId}/machines/{machineId}/standby",
      tags,
      summary: "Say the workspace's computer is in standby, or no longer",
      description:
        "Say it when you put the computer to sleep (`true`), or that it no longer is (`false`; its first hello clears it too). In standby nothing is wrong to its people: it opens as it wakes, and it is never listed as disconnected. Whatever wants it meanwhile (a run, a person opening it, a request to it) records `machine.wake_wanted` in the events feed, at most every 10 seconds per computer: wake it then. `why: intent` is a guess that a run comes soon (a person opened a conversation with its agents, or is writing to them): wake it as you can, but don't make room for it nor page when it fails, and it may sleep again sooner when no work follows (`workedAt`). A run waits up to a minute for it before it tells its people the computer isn't answering. `true` again keeps the first time it was said. 404 when the workspace has no such managed computer.",
      request: { params: MachineParams, body: body(z.object({ standby: z.boolean() })) },
      responses: { 200: json(z.object({ standby: z.boolean() }).openapi("OperatorStandby")), ...errors },
    }),
    async (c) => {
      const { orgId, machineId } = c.req.valid("param");
      const set = await setMachineStandby({ db, pubsub }, orgId, machineId, c.req.valid("json").standby);
      if (!set) return apiError(c, 404, "not_found", "This workspace has no managed computer with this id");
      return c.json(set, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "put",
      path: "/orgs/{orgId}/machines/{machineId}/egress-waiting",
      tags,
      summary: "Say the workspace's computer's agents wait for their way out, or no longer",
      description:
        "Say it (`true`) when the computer's network sends its agents out only through a proxy and none works now, so their connections are refused for a while; `false` once one works. Its people see a line saying so on the computer, never an error, while it is online. `true` again keeps the first time it was said; removing the computer ends it. A change comes as `machine.updated`. 404 when the workspace has no such managed computer.",
      request: { params: MachineParams, body: body(z.object({ waiting: z.boolean() })) },
      responses: { 200: json(z.object({ waiting: z.boolean() }).openapi("OperatorEgressWaiting")), ...errors },
    }),
    async (c) => {
      const { orgId, machineId } = c.req.valid("param");
      const set = await setMachineEgressWaiting({ db, pubsub }, orgId, machineId, c.req.valid("json").waiting);
      if (!set) return apiError(c, 404, "not_found", "This workspace has no managed computer with this id");
      return c.json(set, 200);
    },
  );

  const Maintenance = z
    .object({
      kind: z.enum(schema.MAINTENANCE_KINDS).nullable().openapi({
        description:
          "What is done to it: `moving` to another server, `restarting`, `updating` its software, `converting` its disk, `host_maintenance` of the server it runs on. Null: done.",
      }),
      eta: z.string().datetime({ offset: true }).nullable().optional().openapi({
        description:
          "When it should be back (away) or done (a move's copy, a conversion). Its people read it as about how long; null or absent: unknown.",
      }),
      detail: z.enum(schema.MAINTENANCE_DETAILS).nullable().optional().openapi({
        description:
          "Which step, or why: a move's `copying` (it works, maybe slower) or `handover` (away a minute or two), a restart's `unresponsive` (it stopped answering).",
      }),
    })
    .openapi("OperatorMaintenanceInput");

  api.openapi(
    createRoute({
      method: "put",
      path: "/orgs/{orgId}/machines/{machineId}/maintenance",
      tags,
      summary: "Say what is done to the workspace's computer, or that it is done",
      description:
        "Say it when a move, a restart, an update, a disk conversion or its host's maintenance begins, again at each step (the same kind keeps its start), and `kind: null` once it is done or called off. While the computer is away its people see what is done, why and about when it is back, never that it is offline, and agents waiting for it say the same; online, only a move's copy and a conversion show (it may be slower). Shown until 30 minutes past `eta` (at most a day after the latest word), or two hours after the latest word with no `eta`. Removing the computer ends it. A change comes as `machine.updated`. 404 when the workspace has no such managed computer.",
      request: { params: MachineParams, body: body(Maintenance) },
      responses: {
        200: json(
          z
            .object({
              maintenance: z
                .object({
                  kind: z.enum(schema.MAINTENANCE_KINDS),
                  since: z.string(),
                  eta: z.string().nullable(),
                  detail: z.enum(schema.MAINTENANCE_DETAILS).nullable(),
                })
                .nullable(),
            })
            .openapi("OperatorMaintenance"),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, machineId } = c.req.valid("param");
      const { kind, eta, detail } = c.req.valid("json");
      const set = await setMachineMaintenance(
        { db, pubsub },
        orgId,
        machineId,
        kind ? { kind, eta: eta ? new Date(eta) : null, detail: detail ?? null } : null,
      );
      if (!set) return apiError(c, 404, "not_found", "This workspace has no managed computer with this id");
      return c.json(set, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "put",
      path: "/orgs/{orgId}/machines/{machineId}/moving",
      tags,
      summary: "Say the workspace's computer is moving to another server, or no longer",
      description:
        "From before `PUT …/maintenance`, which says it with a time and a step: `true` is `kind: moving`, `false` ends a move (another kind said meanwhile, such as a restart, stays). Say it (`true`) when its move starts, and `false` once its runner paired on the new server, or the move was cancelled or failed. While it is away its people see that it is moving and comes back in a few minutes, never that it is offline or not answering, for at most two hours after the latest `true` (say it again at each step of a long move). Removing the computer ends it. A change comes as `machine.updated`. 404 when the workspace has no such managed computer.",
      request: { params: MachineParams, body: body(z.object({ moving: z.boolean() })) },
      responses: { 200: json(z.object({ moving: z.boolean() }).openapi("OperatorMoving")), ...errors },
    }),
    async (c) => {
      const { orgId, machineId } = c.req.valid("param");
      const set = await setMachineMoving({ db, pubsub }, orgId, machineId, c.req.valid("json").moving);
      if (!set) return apiError(c, 404, "not_found", "This workspace has no managed computer with this id");
      return c.json(set, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "delete",
      path: "/orgs/{orgId}/machines/{machineId}",
      tags,
      summary: "Take the workspace's computer away",
      description:
        "Before wiping or retiring it: its token and unused codes stop working, its connection closes, its agents are left with no computer, and an active workspace is a request again, waiting from now (one held or suspended waits for none). 404 when the workspace has no such managed computer (also when it was already removed).",
      request: { params: MachineParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, machineId } = c.req.valid("param");
      if (!(await revokeManagedMachine({ db, pubsub, emails }, orgId, machineId))) {
        return apiError(c, 404, "not_found", "This workspace has no managed computer with this id");
      }
      return c.body(null, 204);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/orgs/{orgId}/agents-reach",
      tags,
      summary: "Whether each of the workspace's computers' agents reach the internet, and why not",
      description:
        "Oldest computer first. The same answer the apps read (the agents' line, their receipt, the computer's page, the inbox item): the cause, since when, the computer cut off, the lent computer's facts, how many runs wait on it, its sign-ins' last network failure and success, and the fix in fixed words. Ids, times and counts only: never a name anyone typed.",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ computers: z.array(AgentsReach) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const [org] = await db
        .select({ id: schema.organizations.id })
        .from(schema.organizations)
        .where(eq(schema.organizations.id, orgId));
      if (!org) return apiError(c, 404, "not_found", "No workspace with this id");
      return c.json({ computers: await operatorAgentsReach(db, orgId) }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/machine-network",
      tags,
      summary: "Workspaces' own computers whose agents can't get out now",
      description:
        "Each workspace's own computer whose newest failed turn on an AI sign-in failed for want of a network (DNS or connection errors: what a run reads as the provider's outage) within `minutes`, later than any turn on its sign-ins succeeded. `lentOnly`: its workspace uses only the internet of the people's computers listed, so a restart of its own computer changes nothing; null where it doesn't.",
      request: {
        query: z.object({ minutes: z.coerce.number().int().min(1).max(NETWORK_FAILURES_MINUTES_MAX).default(30) }),
      },
      responses: { 200: json(z.object({ machines: z.array(NetworkFailure) })), 400: errors[400], 401: errors[401] },
    }),
    async (c) => {
      const since = new Date(Date.now() - c.req.valid("query").minutes * 60_000);
      const rows = await machineNetworkFailures(db, since);
      return c.json(
        {
          machines: rows.map((m) => ({
            ...m,
            lastNetworkFailureAt: m.lastNetworkFailureAt.toISOString(),
            lastSuccessAt: iso(m.lastSuccessAt),
          })),
        },
        200,
      );
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/machines/{machineId}",
      tags,
      summary: "One computer, as its workspace's list shows it",
      description: "A removed one too (`deletedAt`): runs outlive the computer they waited for.",
      request: { params: z.object({ machineId: z.uuid().openapi({ param: { name: "machineId", in: "path" } }) }) },
      responses: { 200: json(Machine), ...errors },
    }),
    async (c) => {
      const machine = await operatorMachine(db, c.req.valid("param").machineId);
      if (!machine) return apiError(c, 404, "not_found", "No computer with this id");
      return c.json(machineJson(machine), 200);
    },
  );
}
