import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AuditRow, AuthConfig, ComputerSetup, Machine, StorageConfig } from "@agenteschat/client";
import { showsAbout } from "@agenteschat/client/lib/about";
import type { AccessResource } from "@agenteschat/client/lib/access-levels";
import {
  auditDetailEntries,
  auditOutcome,
  auditReason,
  auditReasonLabel,
  auditSentence,
  auditSubLine,
} from "@agenteschat/client/lib/audit";
import { type SetupView, setupView } from "@agenteschat/client/lib/computer";
import { storageUsageLine } from "@agenteschat/client/lib/storage";
import { showPlanReplies } from "../../src/features/ai/logic";
import {
  accessFacts,
  advancedScreenParts,
  agentComputerPick,
  areaValues,
  exportFileName,
  grantCommand,
  isGithubSkillLink,
  loneGroup,
  machineFacts,
  missingIdeas,
  NO_COMPUTER,
  nameOnLeave,
  noComputerKey,
  pauseText,
  peoplesMachines,
  personalSections,
  platformText,
  reduceTexts,
  type S3Form,
  SETTINGS_SECTIONS,
  s3FormOf,
  s3Missing,
  searchSkills,
  seenText,
  skillLine,
  skillSourceKey,
  stepAt,
  storageKey,
  toS3Input,
  visibleSections,
  withIdea,
} from "../../src/features/settings/logic";
import { pushedByDefault } from "../main-stack";
import { translator } from "./fixtures";

const APP = join(import.meta.dir, "..", "..", "app", "(app)", "(main)");
const NOW = new Date(2026, 9, 28, 15, 0);

const machine = (over: Partial<Machine> & { id: string }): Machine => ({
  name: "Mac mini",
  kind: "connected",
  online: true,
  lastSeenAt: null,
  hostname: "mini",
  os: "darwin",
  arch: "arm64",
  runnerVersion: "1.4.0",
  execAllowed: true,
  pairedBy: { id: "u1", name: "Dev" },
  agents: [],
  workspace: null,
  canManage: true,
  createdAt: "2026-10-01T10:00:00.000Z",
  ...over,
});

const preparing = (): SetupView =>
  setupView(
    {
      mode: "external",
      state: "preparing",
      step: "installing",
      reason: null,
      since: null,
      requestedAt: null,
      expectedReadyAt: null,
      secondsLeft: null,
      secondsWaited: null,
      notifyByEmail: false,
      specs: null,
      machineId: null,
    } satisfies ComputerSetup,
    NOW.getTime(),
  ) as SetupView;

describe("the workspace's settings on the phone: who opens what (the web's sub-nav)", () => {
  test("each section opens with its permission (ADR 0085); a member keeps only their own and what they use", () => {
    const as = (role: "owner" | "member", permissions: string[]) => ({ id: "o", name: "Acme", role, permissions });
    const ids = (permissions: string[]) => visibleSections(as("member", permissions)).map((s) => s.id);
    const all = [
      "read",
      "invite_people",
      "view_audit",
      "view_usage",
      "manage_agents",
      "configure",
      "create_agents",
      "manage_roles",
      "manage_connectors",
    ];
    // Email (ADR 0333) is there only where the server gives agents an address.
    const agentMail = { domain: "agents.example.com", suffix: null, newAgents: true, ownDomain: false };
    expect(visibleSections({ ...as("owner", all), agentMail }).length).toBe(SETTINGS_SECTIONS.length);
    expect(ids(all)).not.toContain("email");
    expect(visibleSections({ ...as("member", ["read"]), agentMail }).map((s) => s.id)).not.toContain("email");
    // Integration apps (ADR 0251): only for who manages connectors.
    expect(ids(["read", "manage_connectors"])).toContain("integrations");
    // No Geral (what the agents know of the workspace) or GIFs: those are the workspace's, for admins. Uso stays:
    // their own plans' meters, in percentages (ADR 0063).
    // The Vault and Skills are every member's (ADR 0144): their own items, and the team's shared with them.
    expect(ids(["read", "post"])).toEqual([
      "members",
      "usage",
      "connectors",
      "skills",
      "apps",
      "vault",
      "approvals",
      "computers",
    ]);
    expect(ids(["read", "manage_agents"])).toEqual([
      "members",
      "usage",
      "connectors",
      "skills",
      "access",
      "apps",
      "vault",
      "approvals",
      "computers",
    ]);
    expect(ids(["read", "configure"])).toEqual(expect.arrayContaining(["general", "media", "storage"]));
    expect(ids(["read", "view_audit"])).toContain("audit");
    expect(ids(["read", "create_agents"])).toContain("import");
    expect(visibleSections(undefined).map((s) => s.id)).toEqual(["usage", "connectors", "apps", "approvals"]);
  });

  test("every settings screen is in the stack, pushed", () => {
    const routes = readdirSync(join(APP, "settings"), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".tsx"))
      .map((f) => `settings/${f.replace(/\\/g, "/").replace(/\.tsx$/, "")}`);
    expect(routes.length).toBeGreaterThan(10);
    // The workspace's settings page sits on the grouped gray like the screens it opens: all scroll under the bar (the
    // stack's default for every screen it doesn't list).
    for (const route of routes) expect({ route, pushed: pushedByDefault(route) }).toEqual({ route, pushed: true });
  });
});

describe("a personal workspace's settings on the phone (ADR 0159 §3): one short list, the rest under Advanced", () => {
  const ALL = ["read", "invite_people", "view_audit", "view_usage", "manage_agents", "configure", "create_agents"];
  const owner = (mode?: "personal" | "team", permissions = [...ALL, "manage_roles"]) => ({
    id: "o",
    name: "Pessoal",
    role: "owner" as const,
    permissions,
    ...(mode ? { mode } : {}),
  });
  const ids = (entries: readonly { id: string }[]) => entries.map((s) => s.id);

  test("alone: About you, AI and usage, Connectors, Vault, Computers; every other section under Advanced", () => {
    const { main, advanced } = personalSections(owner("personal"), 0);
    expect(ids(main)).toEqual(["general", "usage", "connectors", "vault", "computers"]);
    expect(ids(advanced)).toEqual([
      "media",
      "members",
      "invites",
      "roles",
      "skills",
      "access",
      "apps",
      "approvals",
      "storage",
      "import",
      "audit",
    ]);
    // The Advanced screen draws Approvals first, ahead of the groups that would otherwise put it after People.
    const { lead, rest } = advancedScreenParts(advanced);
    expect(ids(lead)).toEqual(["approvals"]);
    expect(ids(rest)).toEqual(ids(advanced).filter((id) => id !== "approvals"));
    // Every section is in one list or the other.
    expect([...main, ...advanced].length).toBe(visibleSections(owner("personal")).length);
  });

  test("People joins the short list after About you once someone else is a member, never while that loads", () => {
    expect(ids(personalSections(owner("personal"), 2).main)).toEqual([
      "general",
      "members",
      "usage",
      "connectors",
      "vault",
      "computers",
    ]);
    expect(ids(personalSections(owner("personal"), 2).advanced)).not.toContain("members");
    expect(ids(personalSections(owner("personal"), undefined).main)).not.toContain("members");
  });

  test("only where a section is listed changes: a family member opens the same sections as in a team's", () => {
    const member = { id: "o", name: "Pessoal", role: "member" as const, permissions: ["read", "post"] };
    const { main, advanced } = personalSections({ ...member, mode: "personal" }, 1);
    // No About you (the workspace's context is who configures it).
    expect(ids(main)).toEqual(["members", "usage", "connectors", "vault", "computers"]);
    expect(ids(advanced)).toEqual(["skills", "apps", "approvals"]);
    expect(new Set([...ids(main), ...ids(advanced)])).toEqual(
      new Set(ids(visibleSections({ ...member, mode: "personal" }))),
    );
  });

  test("Advanced always shows the plan's reply switch, even when setup hides it for a solo owner", () => {
    expect(showPlanReplies({ solo: true, on: false })).toBe(false);
    expect(showPlanReplies({ solo: true, on: false, advanced: true })).toBe(true);
    expect(showPlanReplies({ solo: true, on: true })).toBe(true);
    expect(showPlanReplies({ solo: false, on: false })).toBe(true);
  });
});

describe("the workspace's page: one short value per row", () => {
  test("a count or a state, never a sentence; nothing while an area loads or has nothing to count", async () => {
    const t = await translator("pt-BR");
    expect(
      areaValues(t, "pt-BR", {
        overview: { people: 5, agents: 4, budgetUsedPercent: 40 },
        usesApi: true,
        connectors: ["Planilhas", "E-mail"],
        skills: 0,
        computers: { count: 2, online: 1 },
      }),
    ).toEqual({ members: "5", access: "4", usage: "40% usado", connectors: "2", computers: "1 de 2 online" });
    // On plans alone the budget says nothing; nothing connected, no computer: no value at all.
    expect(
      areaValues(t, "pt-BR", {
        overview: { people: 1, agents: 0, budgetUsedPercent: 0 },
        usesApi: false,
        connectors: [],
        computers: { count: 0, online: 0 },
      }),
    ).toEqual({ members: "1", access: "0" });
  });

  test("a group whose one row says its name takes the gap of a group without a header, never its name twice", () => {
    expect(loneGroup("AI and usage", ["AI and usage"])).toBe(true);
    // Two rows, another name, or no header at all: as it is.
    expect(loneGroup("People", ["Members", "Roles"])).toBe(false);
    expect(loneGroup("Connectors", ["Connectors", "Skills"])).toBe(false);
    expect(loneGroup("People", ["Members"])).toBe(false);
    expect(loneGroup(null, ["Vault"])).toBe(false);
  });
});

describe("Agentes e acesso: what a row of an agent's access says under its name", () => {
  const tool = (scope: string, sensitive = false): AccessResource["tools"][number] => ({
    name: scope,
    label: scope,
    description: "",
    readOnly: scope.endsWith(":read"),
    connectionId: null,
    scope,
    sensitive,
    state: "off",
  });
  const app = (over: Partial<AccessResource> = {}): AccessResource => ({
    id: "connector:c1",
    kind: "connector",
    connectionId: "c1",
    connector: "github",
    area: null,
    label: "GitHub",
    custom: false,
    levels: ["none", "read", "write"],
    readScopes: ["github:read"],
    writeScopes: [],
    scopes: ["github:read", "github:write"],
    tools: [tool("github:read"), tool("github:write"), tool("github:write", true)],
    whole: false,
    notInAll: false,
    personal: false,
    ...over,
  });
  const area = (name: string): AccessResource =>
    app({ id: `area:${name}`, kind: "builtin", connectionId: null, connector: null, area: name });

  test("that it asks for approval, only at a level that gives something sensitive", async () => {
    const t = await translator("pt-BR");
    const at = (level: Parameters<typeof accessFacts>[2]) => accessFacts(t, app(), level, "model", "pt-BR");
    expect(at("write")).toEqual({ line: "Pede aprovação", hint: null });
    expect(at("read")).toEqual({ line: "", hint: null });
    expect(at("none")).toEqual({ line: "", hint: null });
    // An agent that never asks: the same level says nothing of approval.
    expect(accessFacts(t, app(), "write", "model", "pt-BR", "never").line).toBe("");
    expect(accessFacts(t, app(), "write", "model", "pt-BR", "risky").line).toBe("Pede aprovação");
  });

  test("an app of the person's own says so first, and when it works behind its ⓘ", async () => {
    const t = await translator("pt-BR");
    const mine = app({ personal: true });
    expect(accessFacts(t, mine, "write", "model", "pt-BR")).toEqual({
      line: "Pessoal · pede aprovação",
      hint: "Só funciona quando você pede.",
    });
    expect(accessFacts(t, mine, "none", "model", "pt-BR").line).toBe("Pessoal");
  });

  test("picked tool by tool, the ⓘ says what that is", async () => {
    const t = await translator("en");
    expect(accessFacts(t, app(), "custom", "model", "en")).toEqual({
      line: "",
      hint: "Granted tool by tool. Pick a level to simplify it.",
    });
  });

  test("running code says what it leaves an agent that thinks with a coding program, and no other area does", async () => {
    const t = await translator("en");
    expect(accessFacts(t, area("sandbox"), "none", "claude_code", "en").line).toBe(t("access.lockedShell"));
    expect(accessFacts(t, area("sandbox"), "read", "claude_code", "en").line).toBe(t("access.filesOnlyShell"));
    expect(accessFacts(t, area("sandbox"), "none", "model", "en").line).toBe("");
    expect(accessFacts(t, area("drive"), "none", "claude_code", "en").line).toBe("");
  });
});

describe("Geral", () => {
  test("the context's ideas: the ones still missing, and one started on a paragraph of its own", () => {
    const ideas = ["Para quem", "O que importa agora", "O que nunca fazer"];
    expect(missingIdeas("", ideas)).toEqual(ideas);
    expect(missingIdeas("Somos uma agência.\n\npara quem: famílias", ideas)).toEqual(ideas.slice(1));
    expect(withIdea("", "Para quem")).toBe("Para quem: ");
    expect(withIdea("Somos uma agência.  \n", "Para quem")).toBe("Somos uma agência.\n\nPara quem: ");
  });

  test("leaving the name: saved when it changed, the saved one back when emptied", () => {
    expect(nameOnLeave(" Acme Brasil ", "Acme")).toEqual({ save: "Acme Brasil" });
    expect(nameOnLeave("Acme", "Acme")).toBeNull();
    expect(nameOnLeave("   ", "Acme")).toEqual({ reset: "Acme" });
  });
});

describe("Skills", () => {
  const skills = [
    { name: "Relatório", description: "Quando pedirem um resumo da semana" },
    { name: "Deploy", description: "Publicar a versão nova" },
  ];

  test("search by name or what it's for, accents aside", () => {
    expect(searchSkills(skills, "relatorio")).toEqual([skills[0]]);
    expect(searchSkills(skills, "versão")).toEqual([skills[1]]);
    expect(searchSkills(skills, "  ")).toEqual(skills);
  });

  test("where a skill came from, and only GitHub links install", () => {
    expect(skillSourceKey({ source: "url", sourceUrl: "https://github.com/acme/skills/tree/main/deploy" })).toBe(
      "github",
    );
    expect(skillSourceKey({ source: "url", sourceUrl: "https://example.com/skill.zip" })).toBe("url");
    expect(skillSourceKey({ source: "manual", sourceUrl: null })).toBe("manual");
    expect(isGithubSkillLink(" https://github.com/acme/skills ")).toBe(true);
    expect(isGithubSkillLink("https://github.com/acme")).toBe(false);
    expect(isGithubSkillLink("https://gitlab.com/acme/skills")).toBe(false);
  });

  test("its facts in the list", async () => {
    const t = await translator("pt-BR");
    const s = { source: "url" as const, sourceUrl: "https://github.com/acme/s", version: 3, defaultForNewAgents: true };
    expect(skillLine(t, s, 2)).toBe("GitHub · Em agentes novos · 2 agentes usam");
    // Made here, its version: its page says them.
    expect(skillLine(t, { ...s, source: "manual", defaultForNewAgents: false }, 0)).toBe("Nenhum agente usa");
    expect(skillLine(t, { ...s, source: "manual", defaultForNewAgents: false }, null)).toBe("");
    expect(skillLine(t, { ...s, autoUpdate: true }, null)).toBe("GitHub · Em agentes novos · Atualiza sozinha");
    const waiting = { scripts: ["run.sh"], at: "2026-11-03T10:00:00Z", dismissed: false };
    expect(skillLine(t, { ...s, autoUpdate: true, pendingUpdate: waiting }, null)).toBe(
      "GitHub · Em agentes novos · Atualização esperando",
    );
    expect(skillLine(t, { ...s, pendingUpdate: { ...waiting, edited: true } }, null)).toBe(
      "GitHub · Em agentes novos · Link e agentes mudaram",
    );
  });

  test("a long install's line moves on and stays on the last step", () => {
    expect(stepAt(0, 0, 3)).toBe(0);
    expect(stepAt(0, 2600, 3)).toBe(1);
    expect(stepAt(0, 60_000, 3)).toBe(2);
  });
});

describe("Computadores", () => {
  test("a computer's line: system, version, seen and who connected it; the server's says what it is", async () => {
    const t = await translator("pt-BR");
    expect(machineFacts(t, "pt-BR", machine({ id: "mini" }), NOW)).toBe(
      "macOS · versão 1.4.0 · conectado agora · Conectado por Dev",
    );
    const offline = machine({
      id: "box",
      os: "linux",
      online: false,
      lastSeenAt: new Date(2026, 9, 28, 13, 0).toISOString(),
      runnerVersion: "",
      pairedBy: null,
    });
    expect(machineFacts(t, "pt-BR", offline, NOW)).toBe("Linux · visto há 2 h");
    expect(seenText(t, "pt-BR", { online: false, lastSeenAt: null }, NOW)).toBe("ainda não conectou");
    expect(machineFacts(t, "pt-BR", machine({ id: "host", kind: "host", os: "linux" }), NOW)).toBe(
      "Onde o agentes.chat está instalado, um usuário por agente.",
    );
  });

  test("paused until a time, until resumed, or not paused", async () => {
    const t = await translator("pt-BR");
    expect(pauseText(t, "pt-BR", { until: new Date(2026, 9, 28, 16, 0).toISOString() }, NOW)).toBe("Pausado até 16:00");
    expect(pauseText(t, "pt-BR", { until: null }, NOW)).toBe("Pausado");
    expect(pauseText(t, "pt-BR", { until: new Date(2026, 9, 28, 14, 0).toISOString() }, NOW)).toBeNull();
    expect(pauseText(t, "pt-BR", null, NOW)).toBeNull();
  });

  test("people's computers apart from the server's and the workspace's own", () => {
    const list = [machine({ id: "a" }), machine({ id: "h", kind: "host" }), machine({ id: "w", kind: "managed" })];
    expect(peoplesMachines(list).map((m) => m.id)).toEqual(["a"]);
  });

  describe("which computer each agent uses", () => {
    const mini = machine({ id: "mini", agents: [{ id: "infra", name: "Infra", handle: "infra" }] });
    const box = machine({ id: "box", os: "linux", pairedBy: { id: "u2", name: "Infra" } });
    const own = machine({ id: "own", kind: "managed", os: "", pairedBy: null });
    const machines = [mini, box, own];

    test("admins pick any computer", () => {
      const pick = agentComputerPick({
        agent: { id: "infra", ownerUserId: "u9" },
        meId: "u9",
        admin: true,
        machines,
        setup: null,
      });
      expect(pick).toMatchObject({ value: "mini", noComputer: null, canPick: true });
      expect(pick.choices.map((m) => m.id)).toEqual(["mini", "box", "own"]);
    });

    test("the right hand's row only says its computer: it always uses the workspace's own", () => {
      const lodi = agentComputerPick({
        agent: { id: "lodi", ownerUserId: "u9", builtin: "right_hand" },
        meId: "u9",
        admin: true,
        machines,
        setup: null,
      });
      expect(lodi.canPick).toBe(false);
    });

    test("an agent's owner, the ones they connected (and the one it uses); anyone else only reads", () => {
      const owner = agentComputerPick({
        agent: { id: "infra", ownerUserId: "u2" },
        meId: "u2",
        admin: false,
        machines,
        setup: null,
      });
      expect(owner.choices.map((m) => m.id)).toEqual(["mini", "box"]);
      expect(owner.canPick).toBe(true);
      const member = agentComputerPick({
        agent: { id: "infra", ownerUserId: "u2" },
        meId: "u3",
        admin: false,
        machines,
        setup: null,
      });
      expect(member.canPick).toBe(false);
    });

    test("no computer: offered only for an agent that has none", () => {
      const pick = agentComputerPick({
        agent: { id: "dev", ownerUserId: null },
        meId: "u1",
        admin: true,
        machines,
        setup: null,
      });
      expect(pick).toMatchObject({ value: NO_COMPUTER, noComputer: "none" });
      expect(noComputerKey("none")).toBe("computer.target.none");
    });

    test("while the workspace's own computer is on its way, no computer stands for it", () => {
      const pick = agentComputerPick({
        agent: { id: "dev", ownerUserId: null },
        meId: "u1",
        admin: true,
        machines,
        setup: preparing(),
      });
      expect(pick.noComputer).toBe("workspace");
      expect(pick.choices.map((m) => m.id)).toEqual(["mini", "box"]);
      expect(noComputerKey("workspace")).toBe("computerSetup.title");
    });
  });

  test("taking things away: the confirmation's words, its button, the toast and the request", async () => {
    const t = await translator("pt-BR");
    expect(reduceTexts(t, { kind: "folder", path: "/Users/dev/Projects/loja/" })).toEqual({
      title: "Remover loja?",
      text: "Nenhum agente daqui pode mais usar esta pasta. Só o próprio computador pode liberar de novo.",
      action: "Remover",
      done: "loja foi removida.",
      input: { removeFolder: { path: "/Users/dev/Projects/loja/" } },
    });
    expect(reduceTexts(t, { kind: "folder", path: "/srv/loja", agent: { id: "infra", name: "Infra" } }).input).toEqual({
      removeFolder: { path: "/srv/loja", agentId: "infra" },
    });
    expect(reduceTexts(t, { kind: "tool", tool: "browser" })).toMatchObject({
      title: "Desligar Navegador?",
      action: "Desligar",
      input: { disableTool: "browser" },
    });
  });

  test("allowing more happens on the computer, as its administrator in system mode", () => {
    expect(grantCommand({ mode: "single" }, "<pasta>", "<agente>")).toBe(
      "agentes-runner folders allow <pasta> --agent <agente>",
    );
    expect(grantCommand({ mode: "system" }, "<pasta>", "<agente>")).toBe(
      "sudo agentes-runner folders allow <pasta> --agent <agente>",
    );
  });
});

describe("Armazenamento", () => {
  const config: StorageConfig = {
    kind: "s3",
    s3: {
      endpoint: "https://s3.amazonaws.com",
      region: "us-east-1",
      bucket: "acme",
      prefix: null,
      pathStyle: false,
      accessKeyIdHint: "AKIA",
      secretHint: "x9z0",
    },
    migration: null,
    platform: { kind: "disk", folder: null },
  };

  test("the option's name by where the server runs", () => {
    expect(storageKey("s3", "cloud")).toBe("storage.s3");
    expect(storageKey("agentes", "cloud")).toBe("storage.agentes");
    expect(storageKey("agentes", "selfhost")).toBe("storage.server");
  });

  test("where this server keeps the files, by its folder when it says", async () => {
    const t = await translator("pt-BR");
    expect(platformText(t, { kind: "disk", folder: "/var/lib/agentes" })).toBe(
      "Os arquivos ficam em /var/lib/agentes.",
    );
    expect(platformText(t, { kind: "database", folder: null })).toBe("Os arquivos ficam no banco de dados dele.");
    // A disk with no path: "Este servidor" already says it.
    expect(platformText(t, { kind: "disk", folder: null })).toBeNull();
  });

  test("the option in use says what its files take, and on this server's disk what is free", async () => {
    const GB = 1024 ** 3;
    const [pt, en] = [await translator("pt-BR"), await translator("en")];
    const line = (t: typeof pt, lng: string, over: Partial<StorageConfig>) =>
      storageUsageLine(t, lng, { ...config, kind: "agentes", s3: null, ...over })?.replaceAll("\u00a0", " ");
    const usage = {
      platformBytes: 2.4 * GB,
      ownBucketBytes: 1.2 * GB,
      disk: { sizeBytes: 256 * GB, freeBytes: 38 * GB },
    };
    expect(line(pt, "pt-BR", { usage })).toBe("2,4 GB de arquivos · 38 GB livres no disco");
    expect(line(en, "en", { usage })).toBe("2.4 GB of files · 38 GB free on disk");
    // On its own bucket: what the bucket holds, and no disk.
    expect(line(pt, "pt-BR", { kind: "s3", usage })).toBe("1,2 GB de arquivos");
    // In this server's database or bucket, or on the Cloud: what the workspace keeps there.
    const held = (platformBytes: number) => ({ platformBytes, ownBucketBytes: 0, disk: null });
    expect(line(en, "en", { usage: held(300 * 1024 ** 2) })).toBe("300 MB of files");
    expect(line(pt, "pt-BR", { usage: held(0) })).toBe("Nenhum arquivo ainda");
    expect(line(en, "en", { usage: { ...held(0), disk: { sizeBytes: 4096 * GB, freeBytes: 1536 * GB } } })).toBe(
      "No files yet · 1.5 TB free on disk",
    );
    // The Cloud keeps files on its own disk too, which every workspace there shares: its server sends no disk.
    const cloud = { platform: { kind: "disk" as const, folder: null } };
    expect(line(pt, "pt-BR", { ...cloud, usage: held(3.2 * GB) })).toBe("3,2 GB de arquivos");
    expect(line(en, "en", { ...cloud, usage: held(0) })).toBe("No files yet");
    // A first short document: bytes, plural in both languages.
    expect(line(en, "en", { usage: held(7) })).toBe("7 bytes of files");
    expect(line(pt, "pt-BR", { usage: held(820) })).toBe("820 bytes de arquivos");
    // A server from before it says nothing, and no line shows.
    expect(line(pt, "pt-BR", {})).toBeUndefined();
  });

  test("the form from the saved bucket, keys blank (kept), and what the server gets", () => {
    const form = s3FormOf(config);
    expect(form).toMatchObject({ bucket: "acme", prefix: "", accessKeyId: "", secretAccessKey: "" });
    expect(toS3Input(form)).toEqual({
      endpoint: "https://s3.amazonaws.com",
      region: "us-east-1",
      bucket: "acme",
      prefix: null,
      pathStyle: false,
    });
    const typed: S3Form = { ...form, prefix: " agentes/ ", accessKeyId: " AKIA2 ", secretAccessKey: "s3cr3t" };
    expect(toS3Input(typed)).toMatchObject({ prefix: "agentes/", accessKeyId: "AKIA2", secretAccessKey: "s3cr3t" });
  });

  test("a test needs the fields, and the keys unless saved ones stay", () => {
    expect(s3Missing(s3FormOf(undefined), false)).toEqual({ fields: true, keys: true, complete: false });
    expect(s3Missing(s3FormOf(config), true)).toEqual({ fields: false, keys: false, complete: true });
    expect(s3Missing({ ...s3FormOf(config), accessKeyId: "AKIA2" }, false).keys).toBe(true);
  });
});

test("the export's file name, as the web saves it", () => {
  expect(exportFileName(new Date("2026-10-28T12:00:00.000Z"))).toBe("agentes-chat-2026-10-28.json");
});

test("Sobre o agentes.chat in Você: on every self-hosted server, old ones too; never on agentes.chat Cloud", () => {
  const server = (cloud?: boolean): AuthConfig => ({
    socialProviders: { google: false, github: false },
    signupOpen: false,
    firstRun: false,
    ...(cloud === undefined ? {} : { cloud }),
  });
  expect(showsAbout(server(false))).toBe(true);
  expect(showsAbout(server())).toBe(true);
  expect(showsAbout(server(true))).toBe(false);
  // Nor before the server says which it is: the Cloud never shows it for a moment.
  expect(showsAbout(undefined)).toBe(false);
  const me = readFileSync(join(import.meta.dir, "..", "..", "src", "features", "me", "MeScreen.tsx"), "utf8");
  expect(me).toContain("const server = useAuthConfig().data;");
  expect(me).toContain("const about = showsAbout(server);");
  expect(me).toContain("{about ? (");
  expect(me).toContain('onPress={() => open("/me/about")}');
});

test("Auditoria says an operator's disclosure of a safety review as the web does: who reviewed, and under it how many items and which days", async () => {
  const [pt, en, ru] = [await translator("pt-BR"), await translator("en"), await translator("ru")];
  const year = new Date().getFullYear();
  const disclosed = (details: Record<string, unknown>): AuditRow => ({
    id: "d1",
    at: "2026-10-28T12:00:00Z",
    actor: { type: "system", id: null, name: null },
    action: "operator.content_review_disclosed",
    target: { type: "organization", id: null },
    details,
    runId: null,
    channelId: null,
    channel: null,
    onBehalfOf: null,
    outcome: null,
    approval: null,
    secret: null,
  });
  const week = { from: `${year}-03-03T12:00:00.000Z`, to: `${year}-03-09T12:00:00.000Z` };
  const many = disclosed({ ...week, count: 10000 });
  // The list's row: no name before the sentence (the system's), so the label is the sentence alone, with no number
  // and no date. Under it the count first, then the days.
  expect(auditSentence(pt, many, "pt-BR")).toEqual({
    name: null,
    text: "Quem cuida deste servidor analisou conteúdo por segurança",
  });
  expect(auditSubLine(pt, many, "pt-BR")).toBe("10.000 itens · 3 mar a 9 mar");
  expect(auditSentence(en, many, "en").text).toBe("Whoever runs this server reviewed content for safety");
  expect(auditSubLine(en, many, "en")).toBe("10,000 items · Mar 3 to Mar 9");
  // One item, on one day, on agentes.chat's own servers.
  const one = disclosed({
    from: `${year}-03-09T10:00:00.000Z`,
    to: `${year}-03-09T13:00:00.000Z`,
    count: 1,
    cloud: true,
  });
  expect(auditSentence(pt, one, "pt-BR").text).toBe("O suporte do agentes.chat analisou conteúdo por segurança");
  expect(auditSubLine(pt, one, "pt-BR")).toBe("1 item · 9 mar");
  expect(auditSentence(en, one, "en").text).toBe("agentes.chat support reviewed content for safety");
  expect(auditSubLine(en, one, "en")).toBe("1 item · Mar 9");
  // A date of another year says its year.
  const years = disclosed({ from: `${year - 1}-12-28T12:00:00.000Z`, to: `${year}-01-03T12:00:00.000Z`, count: 12 });
  expect(auditSubLine(en, years, "en")).toBe(`12 items · Dec 28, ${year - 1} to Jan 3, ${year}`);
  // Each plural form of a language that has four, the count the line's first word.
  const items = (count: number) => auditSubLine(ru, disclosed({ ...week, count }), "ru").split(" · ")[0];
  expect([1, 2, 5, 21].map(items)).toEqual(["1 элемент", "2 элемента", "5 элементов", "21 элемент"]);
  // The row's own screen says the same line where a reason goes, under no heading, and no outcome. The three values
  // are not listed again under its details.
  expect([auditReason(en, many, "en"), auditReasonLabel(en, many), auditOutcome(en, many)]).toEqual([
    "10,000 items · Mar 3 to Mar 9",
    null,
    null,
  ]);
  expect(auditDetailEntries(many.details, many.action)).toEqual([]);
  const src = readFileSync(join(import.meta.dir, "..", "..", "src", "features", "settings", "AuditScreen.tsx"), "utf8");
  expect(src).toContain("{...(sub ? { sub, subLines: 2 } : {})}");
  expect(src).toMatch(/\{reasonLabel \? `[^`]+` : reason\}/);
  expect(src).toContain("const changeDetails = isCall ? [] : auditDetailEntries(row.details, row.action);");
});
