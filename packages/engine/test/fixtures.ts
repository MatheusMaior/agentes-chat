import {
  channelTopic,
  createFakeS3,
  createMemoryBlobStore,
  createMemoryPubSub,
  createPostgresSearchResolver,
  type ErrorReporter,
  type GifProvider,
  type KeyWrapper,
  noPlatformCredentials,
  type PlatformCredentials,
  type RealtimeEvent,
} from "@agenteschat/adapters";
import { and, arrayContains, type Database, eq, schema, sql } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import { PROVIDER_IDS, systemText, textOf } from "@agenteschat/providers";
import { createFakeEmbeddings, createFakeProvider, type FakeProvider } from "@agenteschat/providers/testing";
import {
  type AgentRun,
  type ArtifactDeps,
  addChannelMember,
  CHANNEL_JOINED_JOB,
  type ContextDeps,
  captchaJobHandlers,
  createAgent,
  createAgentGifPoster,
  createArtifactToolSource,
  createAskAgentToolSource,
  createAskLocationToolSource,
  createAskUserToolSource,
  createBlobStoreResolver,
  createBlockToolSource,
  createCalendarToolSource,
  createChatToolSource,
  createContextToolSource,
  createCredential,
  createDefaultRoles,
  createFakeJudge,
  createFakeScheduleReader,
  createFindAgentToolSource,
  createFollowUpToolSource,
  createHandOffToolSource,
  createIssueToolSource,
  createJobHandlers,
  createLiveDocs,
  createLocalKeyWrapper,
  createMachineHub,
  createMediaToolSource,
  createMissionHooks,
  createMissionToolSource,
  createModelGateway,
  createOrganization,
  createPermissionToolSource,
  createReactToolSource,
  createRoutineScriptToolSource,
  createSandboxToolSource,
  createSayNowToolSource,
  createScheduleToolSource,
  createSkillToolSource,
  createToolGateway,
  createWikiToolSource,
  createWorkToolSource,
  type FakeScheduleAnswer,
  type FakeScheduleAnswers,
  type GatewayEmbeddings,
  localDateTimeOf,
  type RunExecutorDeps,
  type SandboxDeps,
  SETTLE_JOB,
  type ServerCatalog,
  type SettleOrigin,
  type StorageDeps,
  type ToolGateway,
  type ToolSource,
  type WorkspaceComputer,
  zonedParts,
} from "../src";
import { settleProposals } from "../src/context/proposal-review";
import { type LiveSteeringHooks, listenLiveSteering } from "../src/live-steer";
import { FAST, quietLog } from "./live-fixtures";

export const SECRET = "test-secret-".padEnd(48, "x");

/** A person who reads Portuguese, as the tests' people do (a person with no language reads English). */
export async function addUser(db: Database, name: string) {
  const id = `user_${name}_${crypto.randomUUID().slice(0, 8)}`;
  await db.insert(schema.users).values({ id, name, email: `${name}-${id.slice(-8)}@example.com`, locale: "pt-BR" });
  return { id, name, email: `${name}-${id.slice(-8)}@example.com` };
}

/** How tests name people: `admin` is a member holding the workspace's "Admin" role (ADR 0085). */
export type TestRole = "owner" | "admin" | "member";

/** The workspace's base and "Admin" roles, made when a test inserted the workspace itself. */
export async function ensureRoles(db: Database, orgId: string) {
  const [base] = await db
    .select({ id: schema.orgRoles.id })
    .from(schema.orgRoles)
    .where(and(eq(schema.orgRoles.orgId, orgId), eq(schema.orgRoles.kind, "everyone")));
  if (!base) await createDefaultRoles(db, orgId);
}

/** The workspace's role holding `administrator` (its "Admin"). */
export async function adminRoleId(db: Database, orgId: string) {
  await ensureRoles(db, orgId);
  const [role] = await db
    .select({ id: schema.orgRoles.id })
    .from(schema.orgRoles)
    .where(
      and(
        eq(schema.orgRoles.orgId, orgId),
        eq(schema.orgRoles.kind, "custom"),
        arrayContains(schema.orgRoles.permissions, ["administrator"]),
      ),
    )
    .limit(1);
  if (!role) throw new Error("no administrator role");
  return role.id;
}

/** Gives a member the workspace's "Admin" role. */
export async function makeAdmin(db: Database, orgId: string, userId: string) {
  const roleId = await adminRoleId(db, orgId);
  await db.insert(schema.organizationMemberRoles).values({ orgId, userId, roleId }).onConflictDoNothing();
}

/** Takes `key` off the workspace's base role ("Todos"), as an admin may in Cargos. */
export async function everyoneWithout(db: Database, orgId: string, key: string) {
  await ensureRoles(db, orgId);
  await db
    .update(schema.orgRoles)
    .set({ permissions: sql`array_remove(${schema.orgRoles.permissions}, ${key}::text)` })
    .where(and(eq(schema.orgRoles.orgId, orgId), eq(schema.orgRoles.kind, "everyone")));
}

export async function addMember(db: Database, orgId: string, role: TestRole, name: string = role) {
  const user = await addUser(db, name);
  await ensureRoles(db, orgId);
  await db
    .insert(schema.organizationMembers)
    .values({ orgId, userId: user.id, role: role === "owner" ? "owner" : "member" });
  if (role === "admin") await makeAdmin(db, orgId, user.id);
  return user;
}

const WORKDAYS = ["MO", "TU", "WE", "TH", "FR"];
/** "YYYY-MM-DDTHH:mm" `days` after today at `time`, in the question's zone (date math, not language). */
const dayAt =
  (days: number, time: string) =>
  ({ timezone, now }: { timezone: string; now: Date }): FakeScheduleAnswer => {
    const p = zonedParts(now, timezone);
    const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
    return { at: `${d.toISOString().slice(0, 10)}T${time}` };
  };
/** `minutes` from now, in the question's zone. */
const inMinutes =
  (minutes: number) =>
  ({ timezone, now }: { timezone: string; now: Date }): FakeScheduleAnswer => ({
    at: localDateTimeOf(new Date(now.getTime() + minutes * 60_000), timezone),
  });

/**
 * What the fake schedule reader answers for the phrases these tests write:
 * a lookup table standing in for the model, not a parser.
 */
export const TEST_SCHEDULES: FakeScheduleAnswers = {
  "todo dia às 8h": { rule: { freq: "daily", times: ["08:00"] } },
  "todo dia às 9h": { rule: { freq: "daily", times: ["09:00"] } },
  "todo dia às 18h": { rule: { freq: "daily", times: ["18:00"] } },
  "dias úteis às 9h": { rule: { freq: "weekly", byWeekday: WORKDAYS, times: ["09:00"] } },
  "toda segunda às 9h": { rule: { freq: "weekly", byWeekday: ["MO"], times: ["09:00"] } },
  "toda segunda às 10h": { rule: { freq: "weekly", byWeekday: ["MO"], times: ["10:00"] } },
  "toda sexta às 17h": { rule: { freq: "weekly", byWeekday: ["FR"], times: ["17:00"] } },
  "a cada hora": { rule: { freq: "hourly", times: ["00:00"] } },
  "amanhã às 9h": dayAt(1, "09:00"),
  "amanhã às 10h": dayAt(1, "10:00"),
  "em 2 horas": inMinutes(120),
  amanhã: { error: "time_missing" },
};

/**
 * A fresh database with one organization (owner `ana`), its `general`
 * channel, an Anthropic credential and one agent `@dev` in `general`.
 * Uses the fake provider and in-memory pub/sub: no network.
 */
export async function setup(
  options: {
    reply?: Parameters<typeof createFakeProvider>[0];
    budgetNanoUsd?: number | null;
    /** The server's output cap of an agent's call (`AGENT_MAX_OUTPUT_TOKENS`); null: unset. Default 1000. */
    maxOutputTokens?: number | null;
    platform?: PlatformCredentials;
    /** Tool sources for the Tool Gateway (none = agents only chat). */
    toolSources?: ToolSource[];
    /** Add the built-in context tools (search_context, remember…) to the tool sources. */
    contextTools?: boolean;
    /** Add the built-in `ask_user` tool. */
    askUser?: boolean;
    /** Add the built-in `ask_location` tool (ADR 0277). */
    askLocation?: boolean;
    /** Add the built-in `request_permission` tool. */
    permissionTools?: boolean;
    /** Add the built-in `ask_agent` tool. */
    askAgent?: boolean;
    /** Add the built-in `react` tool. */
    react?: boolean;
    /**
     * Add the built-in `say_now` tool (ADR 0207): one short line before slow work. Off by default, so the prompts and
     * tool lists other tests pin stay as they are.
     */
    sayNow?: boolean;
    openingLineMs?: number;
    /**
     * Add the built-in `send_gif` and `send_sticker` tools (ADR 0091), with `gifs` as the server's GIF search (also
     * `post_message`'s `gif`).
     */
    mediaTools?: boolean;
    /** Add the built-in `follow_up` and `cancel_follow_up` tools. */
    followUps?: boolean;
    /** Add the built-in `hand_off` tool (background runs: routines). */
    handOff?: boolean;
    /** Add `propose_routine_script` (ADR 0317): a routine's agent writes its work as a script. */
    routineScripts?: boolean;
    /** Add the Drive tools (create_artifact…). Storage is always wired (memory platform store, fake S3). */
    artifactTools?: boolean;
    /** Live files' documents for the Drive and sandbox tools (`f.live`, the test's to stop): a table sent to a spreadsheet. */
    live?: boolean;
    /** Add `show_block` and `start_poll` (ADR 0113). */
    blockTools?: boolean;
    chatTools?: boolean;
    /** Add the issue tools (create_issue, comment_issue…). */
    issueTools?: boolean;
    /** Add the calendar tools (list_events, get_event, find_free_time, propose_event). */
    calendarTools?: boolean;
    /** Add the skill tools (load_skill, read_skill_file). */
    skillTools?: boolean;
    /**
     * Embeddings (hybrid search): `true`, the fake for every kind; an object sets the provider (the fake when left
     * out), the kinds that get vectors and the query's timeout. Off: full-text only, no embedding usage rows.
     */
    embeddings?: boolean | Partial<Omit<GatewayEmbeddings, "apiKey">>;
    /** Where the gateway reports an embeddings outage. */
    errors?: ErrorReporter;
    /** Add the scheduling tools (schedule_reminder, create_routine…). */
    scheduleTools?: boolean;
    /** Keep the workspace's right hand (ADR 0137). Off: its only agent is `@dev`. */
    rightHand?: boolean;
    /** Each workspace gets its own computer (`MACHINE_PROVISIONING=external`). */
    workspaceComputer?: WorkspaceComputer;
    /** Add the wiki tools (search_wiki, read_wiki_page, create_wiki_page…). */
    wikiTools?: boolean;
    /** Add the sandbox tools with connected machines (a machine hub on this db). */
    machines?: boolean;
    /** With `machines`: the mission tools (propose_mission and, in a mission thread, its tools). The hub's mission hooks are always set. */
    missionTools?: boolean;
    /**
     * Answers of the fake judge (judge.ts): by judgment kind and question id. Default: every Noul 0, but an agent's
     * mention needs nothing (`createFakeJudge`).
     */
    judge?: Parameters<typeof createFakeJudge>[0];
    /** The fake schedule reader's table (phrase → answer), on top of `TEST_SCHEDULES`. */
    schedules?: FakeScheduleAnswers;
    /** Tools on demand (ADR 0043): the judge picks the tool groups each run lists. */
    toolsOnDemand?: boolean;
    /** The agent's browser started ahead when a run's judge chose it (ADR 0040 §11). */
    warmBrowser?: RunExecutorDeps["warmBrowser"];
    /** What the server can connect: `find_tools` names the connectors an agent lacks. None: it names none. */
    catalog?: ServerCatalog;
    /**
     * GIF search for the jobs (ADR 0091): an agent's GIF after its reply, and `send_gif` with `mediaTools`. None: its
     * own stickers only.
     */
    gifs?: GifProvider | null;
    /** The unit of how long a run holds its first model call while the person types (`waitWhileTyping`). None: never. */
    quietMs?: number;
    /** Add long work's tools (work_in_background, post_update, steer_work, stop_work; ADR 0121). */
    workTools?: boolean;
    /** Long work's safety net (ADR 0121 §1). None: off (no test moves by accident). */
    workAuto?: { afterMs?: number; afterCalls?: number; minMs?: number; tickMs?: number };
    /** Brains the jobs think with besides the model brain (computer brains). None: a computer brain's turn waits. */
    brains?: RunExecutorDeps["brains"];
  } = {},
) {
  const { db, close } = await createTestDatabase();
  const keyWrapper: KeyWrapper = createLocalKeyWrapper(SECRET);
  const owner = await addUser(db, "ana");
  const { organization: org, general } = await createOrganization(db, owner.id, {
    name: "Acme",
    context: "Acme builds rockets.",
  });
  // The tests' workspace asks for what is risky, as every workspace from before new ones started at `never` does.
  await db
    .update(schema.organizationSettings)
    .set({ approvalsLevel: "risky" })
    .where(eq(schema.organizationSettings.orgId, org.id));
  await db.update(schema.agents).set({ approvalsLevel: "risky" }).where(eq(schema.agents.orgId, org.id));
  // Every workspace comes with its right hand (ADR 0137); the tests about it keep it, the others count only theirs.
  if (!options.rightHand) await db.delete(schema.agents).where(eq(schema.agents.orgId, org.id));
  const credential = await createCredential(db, keyWrapper, owner.id, org.id, {
    provider: "anthropic",
    label: "main",
    apiKey: "sk-ant-test-key-1234",
  });
  const first = await createAgent(
    db,
    owner.id,
    org.id,
    {
      name: "Dev",
      handle: "dev",
      role: "Developer",
      instructions: "Answer briefly.",
      credentialId: credential.id,
      monthlyBudgetNanoUsd: options.budgetNanoUsd ?? null,
      audienceMode: "everyone",
    },
    { model: "claude-sonnet-5-5" },
  );
  const agent = first;
  // New agents get their computer and the task board by default; tests that use them grant them themselves.
  await db
    .delete(schema.agentScopes)
    .where(
      sql`${schema.agentScopes.agentId} = ${agent.id} and ${schema.agentScopes.scope} in ('sandbox:run', 'browser:use', 'desktop:use', 'issues:write')`,
    );
  await addChannelMember(db, owner.id, org.id, general.id, { agentId: agent.id });

  const provider: FakeProvider = createFakeProvider(options.reply);
  const openaiProvider: FakeProvider = createFakeProvider(options.reply);
  const pubsub = createMemoryPubSub();
  const embeddings = createFakeEmbeddings();
  const gateway = createModelGateway({
    db,
    keyWrappers: [keyWrapper],
    // Every provider but OpenAI answers through `provider`.
    providers: { ...Object.fromEntries(PROVIDER_IDS.map((id) => [id, provider])), openai: openaiProvider },
    platformCredentials: options.platform ?? noPlatformCredentials,
    embeddings: options.embeddings
      ? { provider: embeddings, apiKey: "test", ...(options.embeddings === true ? {} : options.embeddings) }
      : undefined,
    errors: options.errors,
  });
  const search = createPostgresSearchResolver(db);
  const context: ContextDeps = {
    db,
    gateway,
    search,
    summaryModel: "claude-haiku-5-5",
    pubsub,
    reflect: { everyMessages: 1000, idleMinutes: 120, maxPerThread: 5 },
    judge: createFakeJudge(options.judge),
    schedules: createFakeScheduleReader({ ...TEST_SCHEDULES, ...options.schedules }),
  };
  // Platform storage in memory; org buckets on a fake S3 server at s3.example.com (DNS faked: public IP).
  const platformBlobs = createMemoryBlobStore();
  const s3 = createFakeS3({
    host: "s3.example.com",
    region: "us-east-1",
    accessKeyId: "AKIATEST",
    secretAccessKey: "secret-test-key-123456",
    buckets: ["acme-files", "acme-new"],
  });
  const storage: StorageDeps = {
    db,
    keyWrappers: [keyWrapper],
    platform: platformBlobs,
    fetch: s3.fetch,
    resolveHost: async (host) => (host.endsWith("example.com") ? ["93.184.216.34"] : ["10.0.0.5"]),
  };
  const artifactDeps: ArtifactDeps = { db, blobs: createBlobStoreResolver(storage), pubsub };
  const live = options.live
    ? createLiveDocs({ ...artifactDeps, pubsub, replicaId: "replica-a", log: quietLog, timing: FAST })
    : undefined;
  const machineHub = options.machines ? createMachineHub({ db, pubsub, replicaId: "replica-a" }) : null;
  const sandboxDeps: SandboxDeps | null = machineHub
    ? { db, machines: { hub: machineHub }, publicUrl: "http://localhost:3000" }
    : null;
  const missionDeps = {
    pubsub,
    hub: machineHub,
    artifacts: artifactDeps,
    search: context,
    publicUrl: "http://localhost:3000",
    judge: context.judge,
  };
  const sources = [
    ...(options.missionTools && machineHub ? [createMissionToolSource(missionDeps)] : []),
    ...(options.askUser
      ? [createAskUserToolSource({ judge: context.judge, tools: (): ToolGateway | undefined => tools })]
      : []),
    ...(options.askLocation ? [createAskLocationToolSource()] : []),
    ...(options.permissionTools ? [createPermissionToolSource()] : []),
    ...(options.askAgent
      ? [
          createAskAgentToolSource({ pubsub, ai: { gateway, machines: machineHub }, judge: context.judge }),
          createFindAgentToolSource({ machines: machineHub }),
        ]
      : []),
    ...(options.react ? [createReactToolSource({ pubsub })] : []),
    ...(options.sayNow ? [createSayNowToolSource({ pubsub })] : []),
    ...(options.mediaTools ? [createMediaToolSource({ pubsub, gifs: options.gifs ?? null })] : []),
    ...(options.followUps ? [createFollowUpToolSource({ pubsub })] : []),
    ...(options.workTools ? [createWorkToolSource({ pubsub })] : []),
    ...(options.handOff
      ? [
          createHandOffToolSource({
            pubsub,
            judge: context.judge,
            tools: (): ToolGateway | undefined => tools,
            gif: createAgentGifPoster(options.gifs),
            artifacts: artifactDeps,
          }),
        ]
      : []),
    ...(options.routineScripts
      ? [createRoutineScriptToolSource({ tools: (): ToolGateway | undefined => tools, judge: context.judge })]
      : []),
    ...(options.artifactTools ? [createArtifactToolSource(artifactDeps, live)] : []),
    ...(options.blockTools ? [createBlockToolSource(artifactDeps)] : []),
    ...(options.chatTools
      ? [
          createChatToolSource({
            pubsub,
            artifacts: artifactDeps,
            gif: createAgentGifPoster(options.gifs),
            relayWaitMs: 0,
          }),
        ]
      : []),
    ...(options.issueTools ? [createIssueToolSource(artifactDeps)] : []),
    ...(options.calendarTools ? [createCalendarToolSource({ db, pubsub })] : []),
    ...(options.skillTools
      ? [
          createSkillToolSource({
            db,
            blobs: artifactDeps.blobs,
            pubsub,
            judge: context.judge,
            context,
            ...(sandboxDeps ? { computer: sandboxDeps } : {}),
          }),
        ]
      : []),
    ...(options.contextTools ? [createContextToolSource(context)] : []),
    ...(options.scheduleTools ? [createScheduleToolSource({ pubsub, context })] : []),
    ...(options.wikiTools ? [createWikiToolSource({ pubsub, search: context })] : []),
    ...(sandboxDeps
      ? [
          createSandboxToolSource({
            ...sandboxDeps,
            artifacts: artifactDeps,
            skills: { blobs: artifactDeps.blobs },
            pubsub,
            live,
          }),
        ]
      : []),
    ...(options.toolSources ?? []),
  ];
  const tools: ToolGateway | undefined =
    sources.length > 0 ? createToolGateway({ sources, catalog: options.catalog }) : undefined;
  machineHub?.setMissionHooks(createMissionHooks({ db, ...missionDeps, tools }));
  const jobDeps = {
    db,
    gateway,
    pubsub,
    ...(options.maxOutputTokens === null ? {} : { maxOutputTokens: options.maxOutputTokens ?? 1000 }),
    contextMessages: 30,
    workspaceComputer: options.workspaceComputer,
    maxHops: 100,
    tools,
    context,
    search,
    storage,
    artifacts: artifactDeps,
    sandbox: sandboxDeps,
    toolsOnDemand: options.toolsOnDemand ?? false,
    ...(options.warmBrowser ? { warmBrowser: options.warmBrowser } : {}),
    ...(options.gifs ? { gifs: options.gifs } : {}),
    ...(options.quietMs ? { quietMs: options.quietMs } : {}),
    workAutoAfterMs: options.workAuto?.afterMs ?? 24 * 3600_000,
    workAutoAfterCalls: options.workAuto?.afterCalls ?? 100_000,
    workAutoMinMs: options.workAuto?.minMs,
    openingLineMs: options.openingLineMs,
    workTickMs: options.workAuto?.tickMs ?? 60_000,
    ...(options.brains ? { brains: options.brains } : {}),
  };
  const handlers = {
    ...createJobHandlers(jobDeps),
    ...captchaJobHandlers({
      db,
      hub: {
        call: async () => {
          throw new Error("No CAPTCHA runner in the fixture");
        },
      },
      solvers: {},
      providerOrder: () => [],
      freshRead: async () => ({ url: null }),
    }),
  };
  // The workspace as it starts: its agents' joins aren't news, so no test meets their lines' jobs.
  await db.delete(schema.outbox).where(eq(schema.outbox.kind, CHANNEL_JOINED_JOB));

  /** Records every event published to a channel. */
  const listen = (channelId: string) => {
    const events: RealtimeEvent[] = [];
    pubsub.subscribe(channelTopic(channelId), (e) => events.push(e));
    return events;
  };

  return {
    db,
    close,
    keyWrapper,
    owner,
    org,
    general,
    credential,
    agent,
    provider,
    openaiProvider,
    pubsub,
    gateway,
    tools,
    context,
    search,
    embeddings,
    handlers,
    jobDeps,
    listen,
    platformBlobs,
    s3,
    storage,
    artifactDeps,
    live,
    sandboxDeps,
    machineHub,
    missionDeps: { db, ...missionDeps },
  };
}

export type Fixture = Awaited<ReturnType<typeof setup>>;

/** `n` runs of the fixture's agent, each with a step and what it cost. */
export async function insertRuns(f: Pick<Fixture, "db" | "org" | "agent" | "general">, n: number) {
  const orgId = f.org.id;
  const runs = await f.db
    .insert(schema.agentRuns)
    .values(
      Array.from({ length: n }, () => ({
        orgId,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: crypto.randomUUID(),
        triggerMessageId: crypto.randomUUID(),
        trigger: "mention" as const,
        hop: 1,
      })),
    )
    .returning();
  await f.db
    .insert(schema.agentRunSteps)
    .values(runs.map((r) => ({ orgId, runId: r.id, seq: 1, kind: "message" as const, data: {} })));
  await f.db.insert(schema.usageRecords).values(
    runs.map((r) => ({
      orgId,
      agentId: f.agent.id,
      runId: r.id,
      provider: "anthropic",
      model: "claude-haiku-5-5",
      requestedModel: "claude-haiku-5-5",
      inputTokens: 1,
      outputTokens: 1,
      costNanoUsd: 1,
    })),
  );
  return runs;
}

/** The operator's deletion hold lands on the workspace right after the next statement that deletes from `table`. */
export async function holdAfterDelete(f: Pick<Fixture, "db" | "org">, table: "messages" | "agent_runs") {
  await f.db.execute(sql`create function hold_org() returns trigger language plpgsql as $$
    begin update organizations set deletion_hold_at = now() where id = ${sql.raw(`'${f.org.id}'`)}; return null; end $$`);
  await f.db.execute(sql`create trigger hold_org after delete on ${sql.identifier(table)}
    for each statement execute function hold_org()`);
}

/** What the review of proposals (ADR 0219) answers for each change it is shown. */
/**
 * A database where the search index stores a memory's document again just before each transaction commits, as an
 * indexing job at work beside a deletion does: in there the memory is gone, and for that job it still exists.
 */
export function indexedMeanwhile(f: Pick<Fixture, "db" | "org">, sourceId: string, channelIds: string[]): Database {
  const doc = { orgId: f.org.id, kind: "context_item", sourceId, channelIds, body: "Stored meanwhile" };
  return new Proxy(f.db, {
    get(db, key) {
      if (key !== "transaction") return Reflect.get(db, key);
      return (work: Parameters<Database["transaction"]>[0]) =>
        db.transaction(async (tx) => {
          const [memory] = await tx.select().from(schema.contextItems).where(eq(schema.contextItems.id, sourceId));
          const result = await work(tx);
          const [left] = await tx.select().from(schema.contextItems).where(eq(schema.contextItems.id, sourceId));
          if (memory && !left) {
            await tx.insert(schema.searchDocuments).values({ ...doc, sourceCreatedAt: memory.createdAt });
          }
          return result;
        });
    },
  });
}

export interface ReviewVerdict {
  apply: boolean;
  why: string;
  rule?: string;
  replaces?: string;
}

type Reply = NonNullable<Parameters<typeof createFakeProvider>[0]>;

/**
 * A fake model that answers the review of proposals (its system prompt, `context/proposal-review.ts`) with `verdict`
 * for every change it is shown, and any other call with `reply` ("ok" without one).
 */
export function withReview(verdict: ReviewVerdict | (() => ReviewVerdict), reply?: Reply): Reply {
  return (request, call) => {
    if (!systemText(request.system).includes("You look after how a team of AI agents is set up."))
      return reply ? reply(request, call) : { chunks: ["ok"] };
    const v = typeof verdict === "function" ? verdict() : verdict;
    const last = request.messages.at(-1)?.content ?? "";
    const ids = [...textOf(last).matchAll(/<change id="(c\d+)">/g)].map((m) => m[1]);
    return { chunks: [JSON.stringify({ changes: ids.map((id) => ({ id, rule: "", replaces: "", ...v })) })] };
  };
}

/** The reviews queued for new proposals (job `proposals.settle`), oldest first: their ids, origin and the words. */
export async function queuedJobs(f: Pick<Fixture, "db" | "org">) {
  const jobs = await f.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, SETTLE_JOB)))
    .orderBy(schema.outbox.createdAt);
  return jobs.map((j) => j.payload as { ids: string[]; origin: SettleOrigin; words?: string });
}

/** The reviews queued for new proposals: each one's ids and origin, oldest first (the words: `queuedJobs`). */
export async function queuedReviews(f: Pick<Fixture, "db" | "org">) {
  return (await queuedJobs(f)).map(({ ids, origin }) => ({ ids, origin }));
}

/** Runs the reviews queued for new proposals, as the worker would (with the fixture's model and skill files). */
export async function settleQueued(f: Fixture) {
  const out = { applied: [] as string[], left: [] as string[] };
  for (const job of await queuedJobs(f)) {
    const res = await settleProposals(
      { context: f.context, blobs: f.artifactDeps.blobs, deletion: { hub: f.machineHub } },
      { orgId: f.org.id, ...job },
    );
    out.applied.push(...res.applied);
    out.left.push(...res.left);
  }
  return out;
}

/**
 * What the executor of a run set to `running` by hand would do: answer a message steered into the run at once
 * (no turn takes it here, so it stays in the run's inbox). Unanswered, posting that message waits out
 * `LIVE_STEER_WAIT_MS`, 3 s of real time. `hooks`: the executor's own (its inbox, its background work), for a test
 * that hands it a turn.
 */
export const answerSteering = (f: Fixture, run: AgentRun, hooks: Partial<LiveSteeringHooks> = {}) =>
  listenLiveSteering(f, run, null, { take: async () => [], onRead: () => {}, ...hooks });
