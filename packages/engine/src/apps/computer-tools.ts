import { ACCOUNT_KINDS, FETCH_NAMES, INSTALLABLE_CLIS } from "@agenteschat/adapters";
import { z } from "zod";
import { removeAgentProxy, setAgentProxy, testAgentProxy } from "../agent-proxies";
import { releaseAccountAgents } from "../ai-accounts/agents";
import { setPlanKeyFallback } from "../ai-accounts/fallback";
import { setAccountPermissions } from "../ai-accounts/permissions";
import { setAccountServes, takeBackPlan } from "../brain-settings";
import { retryCliFetch } from "../cli-fetch";
import { createDatabaseConnection, revokeDatabaseConnection, updateDatabaseConnection } from "../databases/connections";
import { setAgentDatabase } from "../databases/policies";
import { stopAgentHold } from "../desktop";
import { approveDeviceJoin, createConnectLink, denyDeviceJoin } from "../device-links";
import { PHONE_POWER_LIMIT, powerPhone } from "../device-power";
import { decideDeviceAccess, firstNames } from "../device-resolve";
import { afterDeviceAccessDecided, deviceWaitAction } from "../device-waits";
import { forgetPhone, setDevicesHelp, stopPhone, updateComputerDevice, updatePhoneDevice } from "../devices";
import { NotFoundError, TooManyError, ValidationError } from "../errors";
import { restoreHostComputer } from "../host-computer";
import {
  allowMachineTool,
  askMachineFolder,
  askMachineTool,
  MACHINE_TOOLS,
  reduceMachineAccess,
  refuseFolderRequest,
} from "../machine-access";
import {
  beginAccountLogin,
  cancelAccountLogin,
  keepSignedInAccount,
  moveAccountInOrder,
  refreshAiAccounts,
  removeMachineAccount,
  renameMachineAccount,
  retryHeldAccount,
  setAccountCredits,
  setOwnCredits,
} from "../machine-accounts";
import { askMachineCliInstall, checkMachineClis, installHelpClis, machineCliInstall } from "../machine-clis";
import { confirmDeviceCode, denyDeviceCode } from "../machine-device";
import { moveAgentsFromMachine } from "../machine-outages";
import { setMachinePause } from "../machine-pause";
import { deleteMachine, publishMachineAgentsChanged, renameMachine, setRightHandPlace } from "../machines";
import { saveProxyFromCard } from "../proxy-card";
import { updateSandboxSettings } from "../sandbox";
import type { AppPrincipal } from "./grants";
import { type AppsToolDeps, AppToolError, type RegisterTool } from "./tools";
import { appWrites, areaInput, asData, confirmed, fieldsOf, givenFields, needArgs, needKey, services } from "./writes";

/**
 * Connected computers, phones, AI accounts and plans, the agents' sandbox and proxy, and read-only database
 * connections on `/mcp` (ADR 0119 addendum on parity), each through the engine call its app route makes with the
 * same owner, pairer or `configure` check. A connection string, a password or a proxy's address sent in is never
 * answered back. What needs the person at the device (Wi-Fi pairing, Xcode, a sign-in code typed on the computer)
 * stays in the app.
 */

export const APP_COMPUTER_TOOLS = { computers: "manage" } as const;

const ACTIONS = [
  "confirm_code",
  "deny_code",
  "rename",
  "remove",
  "pause",
  "resume",
  "reduce_access",
  "allow_tool",
  "ask_tool",
  "refuse_folder",
  "ask_folder",
  "check_clis",
  "fetch_cli",
  "install_cli",
  "stop_install",
  "ask_install",
  "use_host",
  "move_agents",
  "right_hand_place",
  "devices_help",
  "device_edit",
  "phone_edit",
  "phone_forget",
  "phone_stop",
  "phone_power",
  "connect_link",
  "approve_join",
  "deny_join",
  "decide_device_access",
  "device_wait",
  "account_login",
  "account_cancel",
  "account_rename",
  "account_retry",
  "account_remove",
  "account_keep",
  "accounts_refresh",
  "plan_take_back",
  "plan_serves",
  "plan_key_fallback",
  "plan_credits",
  "plan_permissions",
  "plan_release",
  "plan_order",
  "sandbox_settings",
  "proxy_set",
  "proxy_remove",
  "proxy_test",
  "proxy_from_card",
  "stop_hold",
  "db_connect",
  "db_update",
  "db_disconnect",
  "db_agent",
] as const;

const CREATES = new Set<string>(["connect_link", "account_login", "db_connect"]);

/** Per person, as the app's routes limit them (the same keys, so both count together). */
const LIMITS = {
  code: { limit: 30, windowMs: 10 * 60_000 },
  cli: { limit: 20, windowMs: 10 * 60_000 },
  link: { limit: 20, windowMs: 10 * 60_000 },
  login: { limit: 10, windowMs: 15 * 60_000 },
  proxyTest: { limit: 30, windowMs: 3600_000 },
};

const ID = z.string().min(1).max(64);
const IDS = z.array(ID).max(100);
const AUDIENCE = z.object({ mode: z.enum(["everyone", "people", "owner"]), userIds: IDS, roleIds: IDS }).strict();
const ACCOUNT_AUDIENCE = z
  .object({ mode: z.enum(["owner", "admins", "roles", "people", "everyone"]), userIds: IDS, roleIds: IDS })
  .strict();

/** Each action's fields, checked when it runs: `describe_actions` lists them, `tools/list` doesn't. */
export const COMPUTER_FIELDS = z
  .object({
    machine_id: ID.optional(),
    phone_id: ID.optional(),
    account_id: ID.optional(),
    request_id: ID.optional(),
    connection_id: ID.optional(),
    run_id: ID.optional(),
    hold_id: ID.optional(),
    message_id: ID.optional(),
    code: z.string().min(6).max(16).optional(),
    name: z.string().min(1).max(80).optional(),
    folder: z.string().min(1).max(1024).optional(),
    agent: ID.optional(),
    agents: IDS.optional(),
    to_machine_id: ID.optional(),
    tool: z.enum(MACHINE_TOOLS).optional(),
    cli: z.enum(INSTALLABLE_CLIS).optional(),
    fetch: z.enum(FETCH_NAMES).optional(),
    until: z.iso.datetime({ offset: true }).optional(),
    on: z.boolean().optional(),
    audience: AUDIENCE.optional(),
    device: z
      .object({
        belongsToWorkspace: z.boolean(),
        spill: z.object({ own: z.boolean(), first: z.boolean() }).partial().strict(),
        maxTasks: z.number().int().min(1).max(64),
        pushHarder: z.boolean(),
        shareInternet: z.boolean(),
        internetOnly: z.boolean(),
      })
      .partial()
      .strict()
      .optional(),
    link: z.enum(["server", "computer"]).optional(),
    decision: z.enum(["once", "always", "no"]).optional(),
    wait: z.enum(["retry", "stop"]).optional(),
    kind: z.enum(ACCOUNT_KINDS as [string, ...string[]]).optional(),
    email: z.string().max(254).optional(),
    provider: z.string().max(20).optional(),
    serves: z.enum(["everyone", "owner"]).optional(),
    permissions: z
      .object({ manage: ACCOUNT_AUDIENCE, use: ACCOUNT_AUDIENCE, reply: ACCOUNT_AUDIENCE })
      .partial()
      .strict()
      .optional(),
    preview: z.boolean().optional(),
    index: z.number().int().min(0).optional(),
    sandbox: z
      .object({
        enabled: z.boolean(),
        execTimeoutSeconds: z.number().int().min(5).max(3600),
        requireApproval: z.boolean(),
      })
      .partial()
      .strict()
      .optional(),
    proxy_url: z.string().min(8).max(1200).optional(),
    database: z
      .object({
        label: z.string().max(80),
        provider: z.enum(["supabase", "neon", "railway", "rds", "render", "other"]),
        url: z.string().max(2000),
        host: z.string().max(253),
        port: z.number().int().min(1).max(65535),
        database: z.string().max(63),
        username: z.string().max(63),
        password: z.string().min(1).max(500),
        sslmode: z.enum(["require", "disable"]),
        wholeServer: z.boolean(),
        databasePrefix: z.string().max(63),
      })
      .partial()
      .strict()
      .optional(),
    level: z.enum(["none", "read"]).optional(),
    policy: z
      .object({
        tables: z.array(z.string().max(130)).max(500),
        hiddenColumns: z.array(z.string().max(200)).max(500),
        dailyQueryCap: z.number().int().min(1).max(100_000).nullable(),
        timeoutSeconds: z.number().int().min(1).max(60),
        databases: z.array(z.string().min(1).max(63)).max(2000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export function registerComputerTools(deps: AppsToolDeps, p: AppPrincipal, tool: RegisterTool) {
  const { act } = appWrites(deps, p);
  const svc = () => services(deps);
  const hub = () => {
    const h = svc().hub;
    if (!h) throw new ValidationError("Connected computers are not available on this server");
    return h;
  };
  const limited = async (key: string, rule: { limit: number; windowMs: number }) => {
    if (!(await deps.rateLimiter.consume(key, rule)).allowed) throw new TooManyError("Too many tries.");
  };
  const data = (value: unknown, extra: Record<string, unknown> = {}) => {
    const d = asData(value);
    return {
      ...(d && typeof d === "object" && !Array.isArray(d) ? (d as Record<string, unknown>) : { result: d }),
      ...extra,
    };
  };
  const ev = { db: deps.db, pubsub: deps.pubsub };

  tool(
    "computers",
    {
      scope: "manage",
      title: "Manage computers, AI accounts and databases",
      description: `Connected computers and phones, their access, programs and pauses, AI accounts and plans, the agents' sandbox and proxy, and read-only database connections, with ${p.personName}'s own permission. machine_id for a computer's actions, phone_id for a phone's, account_id for accounts and plans, connection_id for databases, request_id for joins, access asks and sign-ins. Passwords, connection strings and proxy addresses sent in stay out of every answer. remove, phone_forget, account_remove and db_disconnect need confirm. Each action's fields go in fields, listed by describe_actions.`,
      input: areaInput(ACTIONS),
      readOnly: false,
      destructive: true,
      idempotent: false,
      openWorld: true,
    },
    async (raw) => {
      const args = {
        ...fieldsOf(COMPUTER_FIELDS, raw.fields),
        action: raw.action,
        confirm: raw.confirm,
        idempotency_key: raw.idempotency_key,
      };
      const a = args.action;
      const creates = CREATES.has(a);
      if (creates) needKey(args, a);
      const machine = () => needArgs(args, a, "machine_id").machine_id;
      const phone = () => needArgs(args, a, "phone_id").phone_id;
      const account = () => needArgs(args, a, "account_id").account_id;
      const request = () => needArgs(args, a, "request_id").request_id;
      const connection = () => needArgs(args, a, "connection_id").connection_id;
      const withHub = () => ({ ...ev, hub: hub() });
      const kind = a.startsWith("db_")
        ? "database"
        : a.startsWith("account") || a.startsWith("plan_")
          ? "ai_account"
          : a.startsWith("phone_")
            ? "phone"
            : "computer";
      return act(
        { scope: "manage", kind, action: a, creates, fields: givenFields(args), key: args.idempotency_key },
        async () => {
          switch (a) {
            case "confirm_code": {
              await limited(`machine-device-code:user:${p.userId}`, LIMITS.code);
              return data(
                await confirmDeviceCode(ev, p.userId, p.orgId, needArgs(args, a, "code").code, { name: args.name }),
              );
            }
            case "deny_code":
              await limited(`machine-device-code:user:${p.userId}`, LIMITS.code);
              await denyDeviceCode(ev, p.userId, needArgs(args, a, "code").code);
              return { denied: true };
            case "rename":
              return data(
                await renameMachine(ev, p.userId, p.orgId, machine(), { name: needArgs(args, a, "name").name }),
              );
            case "remove":
              confirmed(
                args,
                "Removing a computer disconnects it: agents working on it stop, and it has to pair again.",
              );
              await deleteMachine(ev, p.userId, p.orgId, machine());
              return { id: machine(), removed: true };
            case "pause":
              return data(
                await setMachinePause(withHub(), p.userId, p.orgId, machine(), {
                  paused: true,
                  until: args.until ?? null,
                }),
              );
            case "resume":
              return data(await setMachinePause(withHub(), p.userId, p.orgId, machine(), { paused: false }));
            case "reduce_access":
              return data({
                access: await reduceMachineAccess(withHub(), p.userId, p.orgId, machine(), {
                  ...(args.folder ? { removeFolder: { path: args.folder, agentId: args.agent } } : {}),
                  ...(args.tool ? { disableTool: args.tool } : {}),
                }),
              });
            case "allow_tool":
              return data({
                access: await allowMachineTool(withHub(), p.userId, p.orgId, machine(), needArgs(args, a, "tool").tool),
              });
            case "ask_tool":
              return data(await askMachineTool(ev, p.userId, p.orgId, machine(), needArgs(args, a, "tool").tool));
            case "refuse_folder":
              return data(await refuseFolderRequest(ev, p.userId, p.orgId, machine(), request()));
            case "ask_folder":
              return data(
                await askMachineFolder(withHub(), p.userId, p.orgId, machine(), {
                  agentId: args.agent,
                  requestId: args.request_id,
                }),
              );
            case "check_clis":
              await limited(`machine-cli-check:user:${p.userId}`, LIMITS.cli);
              return data(await checkMachineClis(withHub(), p.userId, p.orgId, machine()));
            case "fetch_cli":
              await limited(`machine-cli-fetch:user:${p.userId}`, LIMITS.cli);
              return data(
                await retryCliFetch(withHub(), p.userId, p.orgId, machine(), needArgs(args, a, "fetch").fetch),
              );
            case "install_cli":
              await limited(`machine-cli-install:user:${p.userId}`, LIMITS.cli);
              return data(
                await machineCliInstall(withHub(), p.userId, p.orgId, machine(), "start", needArgs(args, a, "cli").cli),
              );
            case "stop_install":
              return data(
                await machineCliInstall(
                  withHub(),
                  p.userId,
                  p.orgId,
                  machine(),
                  "cancel",
                  needArgs(args, a, "cli").cli,
                ),
              );
            case "ask_install":
              return data(await askMachineCliInstall(ev, p.userId, p.orgId, machine(), needArgs(args, a, "cli").cli));
            case "use_host":
              if (!svc().hostComputer)
                throw new NotFoundError("This server's computer doesn't work for this organization");
              return data(await restoreHostComputer(ev, p.userId, p.orgId));
            case "move_agents":
              return data(
                await moveAgentsFromMachine(ev, p.userId, p.orgId, machine(), {
                  agentIds: needArgs(args, a, "agents").agents,
                  target: { kind: "machine", machineId: needArgs(args, a, "to_machine_id").to_machine_id },
                }),
              );
            case "right_hand_place":
              return data(await setRightHandPlace(ev, p.userId, p.orgId, args.machine_id ?? null));
            case "devices_help":
              return { on: await setDevicesHelp(ev, p.userId, p.orgId, needArgs(args, a, "on").on) };
            case "device_edit": {
              const input = { ...args.device, name: args.name, audience: args.audience };
              const device = await updateComputerDevice(
                { ...ev, hub: svc().hub ?? undefined },
                p.userId,
                p.orgId,
                machine(),
                input,
              );
              const h = svc().hub;
              // Best effort, as in the app: the switch is saved, and a turn that finds no CLI there says so later.
              if ((input.spill?.own === true || input.spill?.first === true) && h)
                await installHelpClis({ ...ev, hub: h }, p.userId, p.orgId, machine()).catch(() => []);
              return data(device);
            }
            case "phone_edit":
              return data(
                await updatePhoneDevice(ev, p.userId, p.orgId, phone(), { name: args.name, audience: args.audience }),
              );
            case "phone_forget":
              confirmed(args, "Forgetting a phone disconnects it from every agent that uses it.");
              await forgetPhone(withHub(), p.userId, p.orgId, phone());
              return { id: phone(), forgotten: true };
            case "phone_stop":
              await stopPhone(withHub(), p.userId, p.orgId, phone());
              return { id: phone(), stopped: true };
            case "phone_power":
              await limited(`phone-power:user:${p.userId}`, PHONE_POWER_LIMIT);
              await powerPhone(withHub(), p.userId, p.orgId, phone(), needArgs(args, a, "on").on);
              return { id: phone(), on: args.on };
            case "connect_link":
              await limited(`device-link:user:${p.userId}`, LIMITS.link);
              return data(
                await createConnectLink(ev, deps.publicUrl, p.userId, p.orgId, needArgs(args, a, "link").link),
                {
                  shown_once: true,
                },
              );
            case "approve_join":
              return data(
                await approveDeviceJoin(ev, p.userId, p.orgId, request(), { name: args.name, audience: args.audience }),
              );
            case "deny_join":
              await denyDeviceJoin(ev, p.userId, p.orgId, request());
              return { id: request(), denied: true };
            case "decide_device_access": {
              const decided = await decideDeviceAccess(
                ev,
                p.userId,
                p.orgId,
                request(),
                needArgs(args, a, "decision").decision,
              );
              const owner = (await firstNames(deps.db, [p.userId])).get(p.userId) ?? "The owner";
              await afterDeviceAccessDecided(ev, p.orgId, decided, owner);
              return { id: request(), decision: args.decision };
            }
            case "device_wait":
              await deviceWaitAction(
                ev,
                p.userId,
                p.orgId,
                needArgs(args, a, "run_id").run_id,
                needArgs(args, a, "wait").wait,
              );
              return { run_id: args.run_id, done: args.wait };
            case "account_login":
              await limited(`account-login:${p.userId}:${machine()}`, LIMITS.login);
              return data(
                await beginAccountLogin(
                  withHub(),
                  p.userId,
                  p.orgId,
                  machine(),
                  needArgs(args, a, "kind").kind,
                  args.account_id,
                  args.email,
                  args.provider,
                ),
              );
            case "account_cancel":
              await cancelAccountLogin(
                withHub(),
                p.userId,
                p.orgId,
                machine(),
                needArgs(args, a, "request_id").request_id,
              );
              return { id: args.request_id, canceled: true };
            case "account_rename":
              return data(
                await renameMachineAccount(ev, p.userId, p.orgId, machine(), account(), needArgs(args, a, "name").name),
              );
            case "account_retry":
              return data(await retryHeldAccount(ev, p.userId, p.orgId, machine(), account()));
            case "account_remove":
              confirmed(args, "Removing an AI account signs it out of the computer; agents on it go back to the API.");
              await removeMachineAccount(withHub(), p.userId, p.orgId, machine(), account());
              return { id: account(), removed: true };
            case "account_keep":
              return data(
                await keepSignedInAccount(
                  withHub(),
                  p.userId,
                  p.orgId,
                  machine(),
                  account(),
                  needArgs(args, a, "email").email,
                ),
              );
            case "accounts_refresh":
              await refreshAiAccounts(withHub(), p.userId, p.orgId);
              return { refreshing: true };
            case "plan_take_back": {
              const result = await takeBackPlan(ev, p.userId, p.orgId, account(), args.agent);
              if (result.agentIds.length) await publishMachineAgentsChanged(deps.pubsub, p.orgId);
              return data(result);
            }
            case "plan_serves": {
              const result = await setAccountServes(
                ev,
                p.userId,
                p.orgId,
                account(),
                needArgs(args, a, "serves").serves,
              );
              if (result.agentIds.length) await publishMachineAgentsChanged(deps.pubsub, p.orgId);
              return data(result);
            }
            case "plan_key_fallback":
              return { on: await setPlanKeyFallback(deps.db, p.userId, p.orgId, needArgs(args, a, "on").on) };
            case "plan_credits": {
              // An AI account by account_id, or a computer's own ChatGPT sign-in by machine_id.
              const on = needArgs(args, a, "on").on;
              return args.account_id
                ? await setAccountCredits(ev, p.userId, p.orgId, args.account_id, on)
                : await setOwnCredits(ev, p.userId, p.orgId, machine(), on);
            }
            case "plan_permissions": {
              const result = await setAccountPermissions(
                ev,
                p.userId,
                p.orgId,
                account(),
                needArgs(args, a, "permissions").permissions,
              );
              if (result.agentIds.length) await publishMachineAgentsChanged(deps.pubsub, p.orgId);
              return data(result);
            }
            case "plan_release":
              return {
                results: asData(
                  await releaseAccountAgents(ev, p.userId, p.orgId, account(), {
                    agentIds: needArgs(args, a, "agents").agents,
                    preview: args.preview,
                  }),
                ),
              };
            case "plan_order":
              return data(await moveAccountInOrder(ev, p.userId, p.orgId, account(), needArgs(args, a, "index").index));
            case "sandbox_settings":
              await updateSandboxSettings(deps.db, p.userId, p.orgId, needArgs(args, a, "sandbox").sandbox);
              return { sandbox: "saved" };
            case "proxy_set":
              await setAgentProxy(svc().proxies, p.userId, p.orgId, {
                machineId: args.machine_id ?? null,
                url: needArgs(args, a, "proxy_url").proxy_url,
              });
              return { machine_id: args.machine_id ?? null, proxy: "saved" };
            case "proxy_remove":
              await removeAgentProxy(svc().proxies, p.userId, p.orgId, args.machine_id ?? null);
              return { machine_id: args.machine_id ?? null, proxy: null };
            case "proxy_test":
              await limited(`proxy-test:${p.userId}`, LIMITS.proxyTest);
              return data(
                await testAgentProxy(svc().proxies, p.userId, p.orgId, {
                  machineId: args.machine_id ?? null,
                  url: args.proxy_url,
                }),
              );
            case "proxy_from_card":
              await limited(`proxy-test:${p.userId}`, LIMITS.proxyTest);
              return data(
                await saveProxyFromCard(svc().proxies, p.userId, p.orgId, needArgs(args, a, "message_id").message_id),
              );
            case "stop_hold":
              await stopAgentHold(
                { ...ev, hub: svc().hub ?? undefined },
                p.userId,
                p.orgId,
                needArgs(args, a, "agent").agent,
                needArgs(args, a, "hold_id").hold_id,
              );
              return { id: args.hold_id, stopped: true };
            case "db_connect": {
              const r = await createDatabaseConnection(
                svc().databases,
                p.userId,
                p.orgId,
                needArgs(args, a, "database").database,
              );
              if (!r.ok) throw new AppToolError(`The database refused the connection: ${r.error}.`);
              return data(r.connection);
            }
            case "db_update": {
              const r = await updateDatabaseConnection(
                svc().databases,
                p.userId,
                p.orgId,
                connection(),
                args.database ?? {},
              );
              if (!r.ok) throw new AppToolError(`The database refused the connection: ${r.error}.`);
              return data(r.connection);
            }
            case "db_disconnect":
              confirmed(args, "Disconnecting a database takes it from every agent that reads it.");
              await revokeDatabaseConnection(svc().databases, p.userId, p.orgId, connection());
              return { id: connection(), disconnected: true };
            case "db_agent": {
              const n = needArgs(args, a, "agent", "level", "policy");
              return data(
                await setAgentDatabase(deps.db, p.userId, p.orgId, n.agent, connection(), {
                  level: n.level,
                  policy: n.policy,
                }),
              );
            }
          }
        },
      );
    },
  );
}
