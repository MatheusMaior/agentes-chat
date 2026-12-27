/**
 * Test fake — connected computers (ADR 0025, ADR 0036). Mirrors
 * apps/server/src/routes/machines.ts:
 * - `GET    …/machines` → `{ machines: Machine[] }`
 * - `PATCH  …/machines/{id}` `{ name }`, `DELETE …/machines/{id}`
 * - `GET    …/machines/host` → `{ machineId, on }` (404 = `null`: no computer of the server's own here);
 * - `GET    …/computer-setup` → `{ mode, state, step, reason, … }` (`pair` unless a test calls `setSetup()`);
 * - `GET|PUT …/me/right-hand-place` `{ machineId }` → where the viewer's right hand works (`setRightHandPlace()`;
 *   none and nothing to pick by default)
 *   `POST …/machines/host` → `{ machineId, on: true }`
 * - `GET    /api/app/machines/device/{userCode}` → the computer that made the code (404 once gone)
 * - `POST   …/organizations/{orgId}/machines/device/{userCode}/confirm` `{ name? }` → 201, the machine
 *   (the same one when the code's `reconnect` names a machine of that organization)
 * - `POST   /api/app/machines/device/{userCode}/deny` → 204
 * - `POST   …/machines/{id}/access/reduce` `{ removeFolder?, disableTool? }` → the new access
 * - `POST   …/machines/{id}/clis/check` → 200; `POST|GET|DELETE …/machines/{id}/cli-install` → `{ install }`
 *   (`running` once started, until a test calls `setCliInstall()`); `POST …/cli-install/ask` → 200
 * - `GET    /api/desktop/latest?target=&arch=` → the release, or 404 (`null`)
 * - `GET    …/machines/outages` → `{ outages, targets }` (offline computers agents wait for)
 * - `GET    …/machines/{id}/queue` → the computer's line (`setQueue()`; nothing working or waiting by default)
 * - `POST   …/machines/{id}/move-agents` `{ agentIds, target }` → `{ moved, skipped, resumed, stillWaiting }`
 * - `POST   …/machines/{id}/account-logins` `{ kind }` → 201 `{ loginId, kind, url, publicKey? | userCode?, expiresAt }`
 * - `POST   …/account-logins/{loginId}/code` `{ box }` → 204; `GET …/account-logins/{loginId}` → `{ state, account? }`
 * - `DELETE …/account-logins/{loginId}` → 204
 * - `POST   …/ai-accounts/refresh` → 202 (the usage arrives later as `machine.updated`; nothing here)
 * - `GET    …/ai-accounts` → what `setAiAccounts()` set (none by default); `PATCH`/`DELETE …/accounts/{id}`
 *   rename or drop one of them
 * - `POST   …/account-logins` `{ kind, provider }` → a coding plan's key: no sign-in page but the plan's own
 * Sign-ins wait until a test calls `endLogin()`.
 * Tests add machines with `pair()`, codes with `addDevice()`, a release with `setRelease()`, outages with
 * `setOutages()` and the move's answer with `setMoveResult()`. No machines, codes, release or outages by default.
 */
import type {
  AccountLoginStatus,
  AccountOrderGroup,
  AiAccounts,
  ApiClient,
  CliInstall,
  ComputerQueue,
  ComputerSetup,
  DesktopRelease,
  DeviceRequest,
  HostComputer,
  Machine,
  MachineAccount,
  MachineAccountKind,
  MachineOutages,
  MoveAgentsResult,
  RightHandPlace,
  SecretBox,
} from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { orderAccounts } from "@agenteschat/client/lib/ai-accounts";
import { isPlanId, planOf } from "@agenteschat/client/lib/plans";
import { clone, type MockContext, MockNotFoundError } from "./context";

/** The server's automatic names (`defaultAccountLabel`): the maker, or a coding plan's name. */
const AUTO_NAMES: Record<string, string> = {
  claude_code: "Claude",
  codex: "ChatGPT",
  cursor: "Cursor",
  opencode: "OpenCode",
  grok: "Grok",
  antigravity: "Gemini",
};
const OLD_LABEL_WORDS = /^(code|pro\+?|max|ultra|team|teams|enterprise|plus|business|free)$/i;

/**
 * An account as the server sends it (`isDefaultAccountLabel`): `named` false while its name is the automatic one
 * ("Claude", "Claude 2", an older "Claude Max 2"), true for any other. A test that sets `named` keeps it.
 */
export function withNamed<A extends Pick<MachineAccount, "label" | "kind" | "provider" | "named">>(a: A): A {
  if (a.named !== undefined) return a;
  const base = planOf(a.provider)?.label ?? AUTO_NAMES[a.kind] ?? "";
  const rest = a.label.startsWith(base) ? a.label.slice(base.length).trim().split(/\s+/).filter(Boolean) : null;
  if (rest && rest.length > 0 && /^\d+$/.test(rest[rest.length - 1] ?? "")) rest.pop();
  const auto =
    rest !== null &&
    (rest.length === 0 || (rest.length === 1 && OLD_LABEL_WORDS.test(rest[0] ?? "") && a.label[base.length] === " "));
  return { ...a, named: !auto };
}

/** A run may move to it (`movable`): a fixture's own say, else shared and signed in. */
const movable = (a: AiAccounts["accounts"][number]) => a.movable ?? (a.shared === true && a.status === "active");

/**
 * The order of use as the server lists it: Claude, ChatGPT and Gemini sign-ins, one order per computer, those a run
 * never moves to last. None for a computer with Gemini alone.
 */
function orderGroups(ai: AiAccounts): AccountOrderGroup[] {
  const groups: AccountOrderGroup[] = [];
  const kinds = ["claude_code", "codex", "antigravity"];
  const listed = ai.accounts
    .map((a, i) => ({ a, i }))
    .filter(({ a }) => kinds.includes(a.kind) && a.provider === null)
    .sort(
      (x, y) =>
        Number(movable(y.a)) - Number(movable(x.a)) ||
        (x.a.useOrder ?? Infinity) - (y.a.useOrder ?? Infinity) ||
        x.i - y.i,
    );
  for (const { a } of listed) {
    let g = groups.find((x) => x.machineId === a.machineId);
    if (!g) {
      g = { machineId: a.machineId, computer: a.computer, kind: a.kind, accounts: [] };
      groups.push(g);
    }
    // An admin may move anyone's: a fixture says so with its own `canMove`.
    g.accounts.push({ ...withNamed(a), movable: movable(a), canMove: (a as { canMove?: boolean }).canMove ?? a.mine });
  }
  return groups.filter((g) => g.accounts.some((a) => a.kind !== "antigravity"));
}

export interface FakeMachines {
  client: ApiClient["machines"];
  /** The computer connected (the device flow finished on the server): a new machine, online. */
  pair(input: Partial<Machine> & { name: string }): Machine;
  /** The stored machine (for the sandbox fake's `target`). */
  peek(id: string): Machine | undefined;
  /** Agents moved onto or off a machine. */
  setAgents(id: string, agents: Machine["agents"]): void;
  /** What the machine reports (pause, access) changes. */
  patch(id: string, patch: Partial<Machine>): void;
  all(): Machine[];
  /** A computer asked for a code (`POST /api/machines/device`). */
  addDevice(userCode: string, input?: Partial<DeviceRequest>): DeviceRequest;
  /** The newest desktop build; `null` = none (404). With `targets`, only those systems have it (`darwin`, `windows`, `linux`). */
  /** `targets`: the builds that have it (`darwin`, `windows`, `linux`, `windows-arm64`, `linux-arm64`); all when unset. */
  setRelease(release: DesktopRelease | null, targets?: string[]): void;
  /** Offline computers and where their agents could go. */
  setOutages(outages: MachineOutages): void;
  /** A computer's line (`queue`); unset: nothing working or waiting on it. */
  setQueue(queue: ComputerQueue): void;
  /** Where a computer's install of a coding CLI stands (`null`: none ran). */
  setCliInstall(machineId: string, install: CliInstall | null): void;
  /** What `moveAgents` answers (default: every agent moved, nothing else). */
  setMoveResult(result: MoveAgentsResult | null): void;
  /** The server's own computer in the organization; `null` (default): it has none. */
  setHost(state: HostComputer | null): void;
  /** How far the workspace's own computer is (ADR 0056 §10); the default is `pair` (people connect theirs). */
  setSetup(setup: Partial<ComputerSetup>): void;
  /** Where the viewer's right hand works and may move (ADR 0175); default: none, nothing to pick. */
  setRightHandPlace(place: Partial<RightHandPlace>): void;
  /** The newest sign-in started (ADR 0041), with the code box sent for it, if any. */
  lastLogin(): { loginId: string; kind: MachineAccountKind; box: SecretBox | null; cancelled: boolean } | undefined;
  /** Every sign-in started, oldest first. */
  logins(): { loginId: string; kind: MachineAccountKind; box: SecretBox | null; cancelled: boolean }[];
  /** The computer finished (or gave up on) a sign-in. */
  endLogin(loginId: string, status: AccountLoginStatus): void;
  /** What "Contas de IA" lists. */
  setAiAccounts(view: AiAccounts): void;
  /** An agent now thinks with this account (`null`: with none of them), as the list says it from then on. */
  putOn(agent: { id: string; name: string }, accountId: string | null): void;
}

let seq = 0;

const gone = () => new ApiError(404, "machine.device_not_found", "This code expired or was already used");

export function createFakeMachines(ctx: MockContext, log: (method: string, ...args: unknown[]) => void): FakeMachines {
  const machines: Machine[] = [];
  const devices = new Map<string, DeviceRequest>();
  let release: DesktopRelease | null = null;
  let releaseTargets: string[] | undefined;
  let outages: MachineOutages = { outages: [], targets: [] };
  const queues = new Map<string, ComputerQueue>();
  let moveResult: MoveAgentsResult | null = null;
  let host: HostComputer | null = null;
  const PAIR: ComputerSetup = {
    mode: "pair",
    state: null,
    step: null,
    reason: null,
    since: null,
    requestedAt: null,
    expectedReadyAt: null,
    secondsLeft: null,
    secondsWaited: null,
    notifyByEmail: false,
    specs: null,
    machineId: null,
  };
  let setup: ComputerSetup = PAIR;
  let place: RightHandPlace = { current: null, fallback: null, workspace: null, canPick: true, computers: [] };
  type Login = { loginId: string; kind: MachineAccountKind; box: SecretBox | null; cancelled: boolean };
  let ai: AiAccounts = { accounts: [], computers: [] };
  let keyFallback = false;
  const logins: Login[] = [];
  const installs = new Map<string, CliInstall | null>();
  const loginStatus = new Map<string, AccountLoginStatus>();
  const login = (loginId: string) => {
    const l = logins.find((x) => x.loginId === loginId && !x.cancelled);
    if (!l) throw new MockNotFoundError("Login não encontrado.");
    return l;
  };
  const find = (id: string) => {
    const m = machines.find((x) => x.id === id);
    if (!m) throw new MockNotFoundError("Computador não encontrado.");
    return m;
  };
  const device = (userCode: string) => {
    const d = devices.get(userCode);
    if (!d || Date.parse(d.expiresAt) <= ctx.now().getTime()) throw gone();
    return d;
  };
  const pair: FakeMachines["pair"] = (input) => {
    const m: Machine = {
      id: `00000000-0000-4000-8000-0000000009${String(++seq).padStart(2, "0")}`,
      online: true,
      lastSeenAt: ctx.now().toISOString(),
      hostname: "office-1",
      os: "linux",
      arch: "x64",
      runnerVersion: "0.1.0",
      execAllowed: true,
      pairedBy: { id: "u-walter", name: "Walter" },
      agents: [],
      workspace: "/home/runner/agentes",
      canManage: true,
      createdAt: ctx.now().toISOString(),
      ...input,
    };
    machines.push(m);
    return clone(m);
  };
  return {
    client: {
      list: async () => clone(machines),
      rename: async (orgId, machineId, name) => {
        log("machines.rename", orgId, machineId, name);
        const m = find(machineId);
        m.name = name;
        return { id: m.id, name };
      },
      remove: async (orgId, machineId) => {
        log("machines.remove", orgId, machineId);
        find(machineId);
        // The server's own computer is only stopped here: it can come back.
        if (host?.machineId === machineId) host = { ...host, on: false };
        machines.splice(
          machines.findIndex((m) => m.id === machineId),
          1,
        );
      },
      host: async () => clone(host),
      computerSetup: async () => clone(setup),
      rightHandPlace: async () => clone(place),
      setRightHandPlace: async (orgId, machineId) => {
        log("machines.setRightHandPlace", orgId, machineId);
        const own = machineId ? place.computers.find((m) => m.machineId === machineId) : null;
        if (machineId && !own) throw new MockNotFoundError("Computador não encontrado.");
        const home = place.workspace ? { machineId: place.workspace.machineId, own: false } : null;
        place = { ...place, fallback: null, current: own ? { machineId: own.machineId, own: true } : home };
        return clone(place);
      },
      hostOn: async (orgId) => {
        log("machines.hostOn", orgId);
        if (!host) throw new MockNotFoundError("Sem computador deste servidor.");
        host = { ...host, on: true };
        return clone(host);
      },
      device: async (userCode) => {
        log("machines.device", userCode);
        return clone(device(userCode));
      },
      confirmDevice: async (orgId, userCode, input) => {
        log("machines.confirmDevice", orgId, userCode, input);
        const d = device(userCode);
        devices.delete(userCode);
        // A reconnect in the same organization brings back the same machine (name kept).
        const back = d.reconnect?.orgId === orgId ? machines.find((m) => m.id === d.reconnect?.machineId) : undefined;
        if (back) {
          Object.assign(back, { online: true, hostname: d.hostname, runnerVersion: d.version });
          return clone(back);
        }
        // A new computer gets no agents until someone points one at it.
        return pair({
          name: input.name ?? d.name,
          os: d.os,
          arch: d.arch,
          hostname: d.hostname,
          runnerVersion: d.version,
        });
      },
      denyDevice: async (userCode) => {
        log("machines.denyDevice", userCode);
        device(userCode);
        devices.delete(userCode);
      },
      reduceAccess: async (orgId, machineId, input) => {
        log("machines.reduceAccess", orgId, machineId, input);
        const m = find(machineId);
        const access = m.access ?? { folders: [], tools: { claude: false, codex: false, commands: false } };
        const remove = input.removeFolder;
        const folders = remove
          ? access.folders.flatMap((f) => {
              if (f.path !== remove.path) return [f];
              const agentId = remove.agentId;
              return agentId ? [{ ...f, agents: f.agents.filter((a) => a !== agentId) }] : [];
            })
          : access.folders;
        const tools = input.disableTool ? { ...access.tools, [input.disableTool]: false } : access.tools;
        m.access = { folders, tools };
        return clone(m.access);
      },
      allowTool: async (orgId, machineId, tool) => {
        log("machines.allowTool", orgId, machineId, tool);
        const m = find(machineId);
        const access = m.access ?? { folders: [], tools: { claude: false, codex: false, commands: false } };
        m.access = { ...access, tools: { ...access.tools, [tool]: true } };
        return clone(m.access);
      },
      askTool: async (orgId, machineId, tool) => {
        log("machines.askTool", orgId, machineId, tool);
      },
      refuseFolder: async (orgId, machineId, requestId) => {
        log("machines.refuseFolder", orgId, machineId, requestId);
        return { status: "denied" };
      },
      askFolder: async (orgId, machineId, input) => {
        log("machines.askFolder", orgId, machineId, input);
      },
      fetchCli: async (orgId, machineId, cli) => {
        log("machines.fetchCli", orgId, machineId, cli);
        return { fetch: { state: "fetching", version: "1.0.0", done: 0, total: null } };
      },
      checkClis: async (orgId, machineId) => {
        log("machines.checkClis", orgId, machineId);
        find(machineId);
      },
      cliInstall: async (orgId, machineId, tool, action) => {
        log("machines.cliInstall", orgId, machineId, tool, action);
        find(machineId);
        if (action === "start") installs.set(machineId, { tool, state: "running" });
        const now = installs.get(machineId) ?? null;
        if (action === "cancel" && now?.state === "running") installs.set(machineId, { ...now, state: "canceled" });
        return { install: clone(installs.get(machineId) ?? null) };
      },
      askCliInstall: async (orgId, machineId, tool) => {
        log("machines.askCliInstall", orgId, machineId, tool);
      },
      setPause: async (orgId, machineId, input) => {
        log("machines.setPause", orgId, machineId, input);
        const m = find(machineId);
        m.paused = input === "resume" ? null : { until: input.until, by: { id: "u-me", name: "You" } };
        return m.paused ? clone(m.paused) : null;
      },
      desktopLatest: async (target, arch) => {
        log("machines.desktopLatest", target, arch);
        const build = arch === "aarch64" && target !== "darwin" ? `${target}-arm64` : target;
        return release && (!releaseTargets || releaseTargets.includes(build)) ? clone(release) : null;
      },
      // Read on every workspace page (the notice): not logged, so tests' call lists stay as they were.
      outages: async () => clone(outages),
      // Read wherever an agent's line shows: not logged either.
      queue: async (_orgId, machineId) =>
        clone(queues.get(machineId) ?? { machineId, name: find(machineId).name, working: [], waiting: [] }),
      moveAgents: async (orgId, machineId, input) => {
        log("machines.moveAgents", orgId, machineId, input);
        return clone(moveResult ?? { moved: input.agentIds, skipped: [], resumed: 0, stillWaiting: 0 });
      },
      beginAccountLogin: async (orgId, machineId, kind, options = {}) => {
        log("machines.beginAccountLogin", orgId, machineId, kind, ...(Object.keys(options).length ? [options] : []));
        const loginId = `login_${logins.length + 1}`;
        logins.push({ loginId, kind, box: null, cancelled: false });
        const expiresAt = new Date(ctx.now().getTime() + 15 * 60_000).toISOString();
        if (kind === "codex")
          return { loginId, kind, url: "https://auth.openai.com/codex/device", userCode: "ABCD-1234", expiresAt };
        // Cursor's sign-in: its page, and the computer finishes by itself (no code).
        if (kind === "cursor" && !options.provider)
          return { loginId, kind, url: "https://cursor.com/loginDeepControl?challenge=fake", expiresAt };
        // A real one-time key, so the page can seal the code to it.
        const curve = { name: "ECDH", namedCurve: "P-256" };
        const eph = (await crypto.subtle.generateKey(curve, true, ["deriveBits"])) as CryptoKeyPair;
        const raw = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
        const publicKey = btoa(String.fromCharCode(...raw));
        const plan = planOf(options.provider);
        if (plan && isPlanId(options.provider)) {
          return { loginId, kind, url: plan.site, provider: options.provider, publicKey, expiresAt };
        }
        if (kind === "cursor") {
          return {
            loginId,
            kind,
            url: "https://cursor.com/dashboard?tab=integrations",
            provider: "cursor",
            publicKey,
            expiresAt,
          };
        }
        return {
          loginId,
          kind,
          url: "https://claude.ai/oauth/authorize?code=true&state=st4te",
          publicKey,
          expiresAt,
        };
      },
      sendAccountCode: async (orgId, machineId, loginId, box) => {
        log("machines.sendAccountCode", orgId, machineId, loginId);
        login(loginId).box = box;
      },
      // Asked every 2 s while the block is open: not logged.
      accountLogin: async (_orgId, machineId, loginId) => {
        login(loginId);
        const waiting: AccountLoginStatus = { state: "waiting" };
        const st = clone(loginStatus.get(loginId) ?? waiting);
        if (!st.account) return st;
        // The account it signed in as the server sends it: whether its name is the automatic one, and on the list.
        const account = withNamed(st.account);
        if (st.state === "done" && !ai.accounts.some((a) => a.id === account.id)) {
          const computer = machines.find((m) => m.id === machineId)?.name ?? "";
          ai.accounts.push({ ...account, machineId, computer });
        }
        return { ...st, account };
      },
      cancelAccountLogin: async (orgId, machineId, loginId) => {
        log("machines.cancelAccountLogin", orgId, machineId, loginId);
        const l = logins.find((x) => x.loginId === loginId);
        if (l) l.cancelled = true;
      },
      refreshAccountUsage: async (orgId) => {
        log("machines.refreshAccountUsage", orgId);
      },
      // Read whenever an accounts screen renders: not logged.
      aiAccounts: async () => {
        const all = clone(ai);
        return { ...all, accounts: all.accounts.map(withNamed) };
      },
      takeBackPlan: async (orgId, accountId, agentId) => {
        log("machines.takeBackPlan", orgId, accountId, agentId);
        return { agentIds: agentId ? [agentId] : [] };
      },
      // As the server: off every login of the account, onto another active one of its owner's of that kind on that
      // computer, else the API. A preview is a read: not logged.
      releaseAccountAgents: async (orgId, accountId, agentIds, preview) => {
        if (!preview) log("machines.releaseAccountAgents", orgId, accountId, [...agentIds]);
        const agents = await ctx.lookup.agents(orgId);
        const usersOf = (a: AiAccounts["accounts"][number]) =>
          a.usedByIds ?? a.usedBy.flatMap((name) => agents.find((x) => x.name === name)?.id ?? []);
        const account = ai.accounts.find((a) => a.id === accountId);
        const of = (a: AiAccounts["accounts"][number]) =>
          a.machineId === account?.machineId && a.kind === account.kind && a.ownerId === account.ownerId;
        const logins = ai.accounts.filter(
          (a) => a.id === accountId || (of(a) && !!a.sameAs && a.sameAs === account?.sameAs),
        );
        const next = ai.accounts.find((a) => !logins.includes(a) && of(a) && a.status === "active");
        const results = agentIds.map((agentId) => {
          const from = logins.find((a) => usersOf(a).includes(agentId));
          if (!from) return { agentId, status: "skipped" as const, reason: "not_on_account" as const };
          const to = next
            ? { kind: "account" as const, accountId: next.id, name: next.label }
            : { kind: "api" as const };
          const before = { brain: from.kind, model: null, machineId: from.machineId, account: from.id };
          return { agentId, status: "moved" as const, to, ...(preview ? {} : { before }) };
        });
        if (!preview) {
          const gone = new Set(agentIds);
          for (const a of logins) {
            const ids = usersOf(a);
            a.usedBy = a.usedBy.filter((_, i) => !gone.has(ids[i] ?? ""));
            a.usedByIds = ids.filter((id) => !gone.has(id));
          }
        }
        return { results };
      },
      setAccountServes: async (orgId, accountId, serves) => {
        log("machines.setAccountServes", orgId, accountId, serves);
        return { serves, agentIds: [] };
      },
      // Read whenever an order renders: not logged.
      accountOrder: async () => ({
        groups: clone(orderGroups(ai)),
        keyFallback,
        canConfigure: true,
      }),
      setAccountPermissions: async (orgId, accountId, input) => {
        log("machines.setAccountPermissions", orgId, accountId, input);
        const nobody = { mode: "owner" as const, userIds: [], roleIds: [] };
        return {
          permissions: {
            manage: input.manage ?? { ...nobody, mode: "admins" },
            use: input.use ?? { ...nobody, mode: "everyone" },
            reply: input.reply ?? nobody,
          },
          agentIds: [],
        };
      },
      setPlanCredits: async (orgId, target, on) => {
        log("machines.setPlanCredits", orgId, target, on);
        return { on };
      },
      setKeyFallback: async (orgId, on) => {
        log("machines.setKeyFallback", orgId, on);
        keyFallback = on;
        return { on };
      },
      moveAccountInOrder: async (orgId, accountId, index) => {
        log("machines.moveAccountInOrder", orgId, accountId, index);
        const group = orderGroups(ai).find((g) => g.accounts.some((a) => a.id === accountId && a.movable));
        if (!group) throw new MockNotFoundError("Conta não encontrada.");
        // As the server: a place is an account's among those with one, its logins (`sameAs`) move together.
        const accounts = orderAccounts(group.accounts.filter((a) => a.movable));
        const moved = accounts.find((b) => b.some((a) => a.id === accountId)) ?? [];
        const others = accounts.filter((b) => b !== moved);
        others.splice(Math.min(index, others.length), 0, moved);
        const ids = others.flat().map((a) => a.id);
        for (const a of ai.accounts) if (ids.includes(a.id)) a.useOrder = ids.indexOf(a.id);
        return clone(orderGroups(ai).find((g) => g.accounts.some((a) => a.id === accountId)) ?? group);
      },
      renameAccount: async (orgId, machineId, accountId, label) => {
        log("machines.renameAccount", orgId, machineId, accountId, label);
        // One listed, or one a sign-in here just finished.
        const a =
          ai.accounts.find((x) => x.id === accountId) ??
          [...loginStatus.values()].find((st) => st.account?.id === accountId)?.account;
        if (!a) throw new MockNotFoundError("Conta não encontrada.");
        a.label = label;
        a.named = true;
        return clone(a);
      },
      removeAccount: async (orgId, machineId, accountId) => {
        log("machines.removeAccount", orgId, machineId, accountId);
        ai = { ...ai, accounts: ai.accounts.filter((x) => x.id !== accountId) };
      },
      retryAccount: async (orgId, machineId, accountId) => {
        log("machines.retryAccount", orgId, machineId, accountId);
        const a = ai.accounts.find((x) => x.id === accountId);
        if (!a) throw new MockNotFoundError("Conta não encontrada.");
        a.hold = null;
        return clone(a);
      },
      keepSignedInAccount: async (orgId, machineId, accountId, email) => {
        log("machines.keepSignedInAccount", orgId, machineId, accountId, email);
        const a = ai.accounts.find((x) => x.id === accountId);
        if (!a) throw new MockNotFoundError("Conta não encontrada.");
        a.email = email;
        a.status = "active";
        return clone(a);
      },
    },
    pair,
    peek: (id) => machines.find((m) => m.id === id),
    setAgents: (id, agents) => {
      const m = machines.find((x) => x.id === id);
      if (m) m.agents = agents;
    },
    patch: (id, patch) => {
      const m = machines.find((x) => x.id === id);
      if (m) Object.assign(m, patch);
    },
    all: () => clone(machines),
    setOutages: (next) => {
      outages = clone(next);
    },
    setQueue: (next) => {
      queues.set(next.machineId, clone(next));
    },
    setCliInstall: (machineId, install) => {
      installs.set(machineId, install ? clone(install) : null);
    },
    setMoveResult: (next) => {
      moveResult = next;
    },
    setRightHandPlace: (next) => {
      place = { ...place, ...clone(next) };
    },
    setSetup: (next) => {
      setup = { ...PAIR, mode: "external", state: "preparing", ...next };
    },
    setHost: (next) => {
      host = clone(next);
    },
    lastLogin: () => {
      const l = logins.at(-1);
      return l ? { ...l } : undefined;
    },
    logins: () => logins.map((l) => ({ ...l })),
    endLogin: (loginId, status) => {
      loginStatus.set(loginId, status);
    },
    setAiAccounts: (view) => {
      ai = clone(view);
    },
    putOn: (agent, accountId) => {
      for (const a of ai.accounts) {
        const on = a.id === accountId;
        a.usedBy = [...a.usedBy.filter((name) => name !== agent.name), ...(on ? [agent.name] : [])];
        if (a.usedByIds) a.usedByIds = [...a.usedByIds.filter((id) => id !== agent.id), ...(on ? [agent.id] : [])];
      }
    },
    addDevice: (userCode, input = {}) => {
      const now = ctx.now();
      const d: DeviceRequest = {
        name: "MacBook do Walter",
        os: "darwin",
        arch: "arm64",
        hostname: "walter-mbp",
        version: "0.2.0",
        approxLocation: "Curitiba, PR, Brasil",
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 10 * 60_000).toISOString(),
        ...input,
      };
      devices.set(userCode, d);
      return clone(d);
    },
    setRelease: (r, targets) => {
      release = r;
      releaseTargets = targets;
    },
  };
}
