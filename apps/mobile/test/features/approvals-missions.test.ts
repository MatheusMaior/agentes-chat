import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MachineTask } from "@agenteschat/client";
import {
  approvalCardItems,
  approvalCards,
  approvalLine,
  approveAllScope,
  approveAlwaysAlso,
  approveAlwaysOn,
  asOfNow,
  cardDeadline,
  STALE_HOLD_MS,
} from "@agenteschat/client/lib/approval-card";
import { approvalEffects } from "@agenteschat/client/lib/approval-review";
import { approvalRuleWords, approvalTitle } from "@agenteschat/client/lib/approval-words";
import {
  approvalAction,
  approvalRisk,
  approvalTable,
  approvalTraits,
  approveAlwaysHint,
  approveAlwaysLabel,
  approveAlwaysOffered,
  approveAlwaysToast,
  waitingApprovals,
} from "../../src/features/approvals/logic";
import {
  hoursSince,
  liveSessions,
  missionTrack,
  planProgress,
  planRows,
  recommendedOption,
  takenDecisions,
  trackCells,
  waitingCards,
  waitingCount,
} from "../../src/features/missions/logic";
import { approval, decision, mission, translator } from "./fixtures";

describe("requests to approve", () => {
  test("a custom server's tool, as Higgsfield's: its words, never its code name, and Aprovar sempre, as on the web", async () => {
    const pt = await translator("pt-BR");
    const image = approval({
      id: "img",
      tool: "higgsfield_generate_image",
      scope: "custom:c-hf:approval",
      connector: "custom:c-hf",
      title: "Higgsfield: Generate image",
      detail: "generate_image · prompt=Capa",
      params: { prompt: "Capa" },
      approveAlways: { tool: "generate_image", actions: [] },
    });
    expect(approvalTitle(pt, image)).toBe("Gerar imagem");
    expect(approveAlwaysOffered(image)).toBe(true);
    expect(approveAlwaysHint(pt, image, "Ada")).toBe(
      "Cobre Gerar imagem, de agora em diante, com qualquer valor. Para desfazer: Aplicativos, na página da Ada.",
    );
    expect(approvalRuleWords(pt, { tool: "generate_image", action: "", toolLabel: "Generate image" })).toBe(
      "Gerar imagem",
    );
  });

  test("deploys, deletes and sends take a hold; merges are a tap", () => {
    expect(approvalRisk({ tool: "github_merge_pull_request", scope: "github:pulls.merge" })).toBe("normal");
    expect(approvalRisk({ tool: "deploy_production", scope: "vercel:deploy" })).toBe("high");
    expect(approvalRisk({ tool: "send_campaign", scope: "mail:send" })).toBe("high");
    expect(approvalRisk({ tool: "delete_file", scope: "drive:write" })).toBe("high");
    expect(approvalAction({ tool: "post_message", scope: "slack:post_message" })).toBe("other");
  });

  test("a mailbox's scope says what a mail tool does: a draft is a tap, nothing leaves", () => {
    const draft = { tool: "mail_support_draft", scope: "mail:draft", params: {} };
    expect(approvalAction(draft)).toBe("draft");
    expect(approvalRisk(draft)).toBe("normal");
    expect(approvalTraits(draft)).toEqual(["unsent", "deletable"]);
    expect(approvalRisk({ tool: "mail_support_archive", scope: "mail:organize" })).toBe("normal");
    expect(approvalRisk({ tool: "mail_support_reply", scope: "mail:send" })).toBe("high");
    expect(approvalAction({ tool: "mail_support_trash", scope: "mail:delete" })).toBe("delete");
  });

  test("what it touches, in plain words", () => {
    expect(approvalTraits({ tool: "deploy", scope: "x", params: {} })).toEqual(["production", "reversible"]);
    expect(approvalTraits({ tool: "send_email", scope: "mail", params: {} })).toEqual(["irreversible", "external"]);
    expect(approvalTraits({ tool: "update", scope: "x", params: { env: "production" } })).toEqual(["production"]);
  });

  test("waiting on you: pending, yours to decide, not expired, in the order the agents asked", () => {
    const now = Date.now();
    const asked = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
    // Asked first, though it expires later (a request approved ahead expires at its routine's time).
    const first = approval({ id: "first", createdAt: asked(30), expiresAt: new Date(now + 50 * 60_000).toISOString() });
    const next = approval({ id: "next", createdAt: asked(20), expiresAt: new Date(now + 5 * 60_000).toISOString() });
    const notMine = approval({ id: "nm", canDecide: false });
    const gone = approval({ id: "gone", expiresAt: new Date(now - 60_000).toISOString() });
    const done = approval({ id: "done", status: "approved" });
    expect(waitingApprovals([next, notMine, first, gone, done], now).map((a) => a.id)).toEqual(["first", "next"]);
  });
});

describe("Aprovar sempre on the phone", () => {
  const offered = approval({
    id: "always",
    tool: "composio_COMPOSIO_MULTI_EXECUTE_TOOL",
    scope: "custom:c1:write",
    approveAlways: { tool: "COMPOSIO_MULTI_EXECUTE_TOOL", actions: ["GITHUB_CREATE_AN_ISSUE_COMMENT"] },
  });

  test("the quiet third button: only where the server offers it, to who decides, on a high-risk request too", () => {
    expect(approveAlwaysOffered(offered)).toBe(true);
    expect(approveAlwaysOffered({ ...offered, canDecide: false })).toBe(false);
    expect(approveAlwaysOffered({ ...offered, approveAlways: null })).toBe(false);
    expect(approveAlwaysOffered({ ...offered, approveAlways: undefined })).toBe(false);
    expect(approveAlwaysOffered({ ...offered, status: "approved" })).toBe(false);
    // What the server offers shows, whatever the action: a deploy may be approved for good.
    expect(approveAlwaysOffered({ ...offered, tool: "deploy_production", scope: "vercel:deploy" })).toBe(true);
  });

  test("under the button, before the tap: what it approves for good, with any values, and where to undo it", async () => {
    expect(approveAlwaysHint(await translator("pt-BR"), offered, "Ada")).toBe(
      "Cobre Comentar numa issue (GitHub), de agora em diante, com qualquer valor. Para desfazer: Aplicativos, na página da Ada.",
    );
    expect(approveAlwaysHint(await translator("en"), offered, "Theo")).toBe(
      "Covers Comment on an issue (GitHub) from now on, with any values. To undo: Apps, on Theo's page.",
    );
  });

  test("a SQL read: Aprovar sempre leituras, that project's reads only, in both languages", async () => {
    const reads = {
      ...offered,
      tool: "db_execute_sql",
      approveAlways: { tool: "execute_sql", actions: ["sql-read:project_id=p1"] },
    };
    const pt = await translator("pt-BR");
    const en = await translator("en");
    expect(approveAlwaysLabel(pt, reads)).toBe("Aprovar sempre leituras");
    expect(approveAlwaysLabel(en, offered)).toBe("Always approve");
    expect(approveAlwaysHint(pt, reads, "Theo")).toBe(
      "Cobre só leituras de Rodar SQL, neste projeto (project_id=p1), de agora em diante. O que muda dados continua pedindo. Para desfazer: Aplicativos, na página do Theo.",
    );
    expect(approveAlwaysHint(en, reads, "Ada")).toBe(
      "Covers only reads by Run SQL in this project (project_id=p1) from now on. Anything that changes data still asks. To undo: Apps, on Ada's page.",
    );
    const rule = { tool: "execute_sql", action: "sql-read:project_id=p1", toolLabel: "Execute sql" };
    expect(approvalRuleWords(pt, rule)).toBe("Leituras de Execute sql · project_id=p1");

    // A tool that takes only the SQL (the reference Postgres server's query): the connection, no empty project.
    const whole = { ...reads, approveAlways: { tool: "query", actions: ["sql-read:"] } };
    expect(approveAlwaysHint(pt, whole, "Theo")).toBe(
      "Cobre só leituras de Consultar, nesta conexão, de agora em diante. O que muda dados continua pedindo. Para desfazer: Aplicativos, na página do Theo.",
    );
    expect(approveAlwaysHint(en, whole, "Ada")).toBe(
      "Covers only reads by Query on this connection from now on. Anything that changes data still asks. To undo: Apps, on Ada's page.",
    );
    expect(approvalRuleWords(pt, { tool: "query", action: "sql-read:", toolLabel: "Query" })).toBe("Leituras de Query");
  });

  test("its toast: it won't ask again, and where to undo it, in both languages", async () => {
    const pt = await translator("pt-BR");
    expect(approveAlwaysToast(pt, "Ada")).toEqual({
      title: "Aprovado. Ada não pede mais para isso.",
      subtitle: "Para desfazer, abra o perfil dela, em Aprovado sempre.",
    });
    expect(approveAlwaysToast(pt, "Theo").subtitle).toBe("Para desfazer, abra o perfil dele, em Aprovado sempre.");
    expect(approveAlwaysToast(await translator("en"), "Ada")).toEqual({
      title: "Approved. Ada won't ask for this again.",
      subtitle: "To undo it, open her profile, in Always approved.",
    });
  });

  test('"Sempre nesta rotina": the routine won\'t ask, and the place to undo it is its settings', async () => {
    const pt = await translator("pt-BR");
    const routine = {
      ...offered,
      scope: "gmail:send",
      origin: { kind: "routine" as const, routineId: "r1", routineName: "Resumo da semana" },
      approveAlways: { tool: "composio_exec", actions: ["GMAIL_SEND_EMAIL"], routineId: "r1" },
    };
    expect(approveAlwaysOffered(routine)).toBe(true);
    expect(approveAlwaysLabel(pt, routine)).toBe("Sempre nesta rotina");
    expect(approveAlwaysHint(pt, routine, "Ada")).toContain("Para desfazer: configurações da rotina.");
    expect(approveAlwaysToast(pt, "Ada", "Resumo da semana")).toEqual({
      title: "Aprovado. Resumo da semana não pede mais para isso.",
      subtitle: "Para desfazer, vá nas configurações da rotina.",
    });
  });
});

describe("git requests on the phone", () => {
  const branches = ["old-1", "old-2", "old-3", "old-4", "old-5", "old-6", "old-7"];
  const remove = approval({
    id: "del",
    tool: "delete_branches",
    scope: "github:git.write",
    connector: "github",
    title: "Apagar 7 branches em acme/app",
    params: { repo: "acme/app", branches },
  });
  const push = approval({
    id: "push",
    tool: "request_branch_push",
    scope: "github:git.write",
    connector: "github",
    title: "Enviar para ana/fix em acme/app (24 h, sem force push)",
    params: { repo: "acme/app", branch: "ana/fix" },
    approveAlways: { tool: "request_branch_push", actions: ["acme/app:ana/fix"] },
  });
  const rule = { tool: "request_branch_push", action: "acme/app:ana/fix", toolLabel: "request_branch_push" };

  test("titles, the hint under Aprovar sempre and the remembered push, in both languages", async () => {
    const pt = await translator("pt-BR");
    const en = await translator("en");
    expect(approvalTitle(pt, remove)).toBe("Apagar 7 branches em acme/app");
    expect(approvalTitle(en, remove)).toBe("Delete 7 branches in acme/app");
    expect(approvalTitle(pt, { ...remove, params: { repo: "acme/app", branches: ["old-1"] } })).toBe(
      "Apagar 1 branch em acme/app",
    );
    expect(approvalTitle(pt, push)).toBe("Enviar para ana/fix em acme/app (24 h, sem force push)");
    expect(approvalTitle(en, push)).toBe("Push to ana/fix in acme/app (24 h, no force push)");
    expect(approveAlwaysHint(pt, push, "Ada")).toBe(
      "Cobre enviar para ana/fix em acme/app, de agora em diante. Para desfazer: Aplicativos, na página da Ada.",
    );
    expect(approveAlwaysHint(en, push, "Theo")).toBe(
      "Covers push to ana/fix in acme/app from now on. To undo: Apps, on Theo's page.",
    );
    expect(approvalRuleWords(pt, rule)).toBe("enviar para ana/fix em acme/app");
    expect(approvalRuleWords(en, rule)).toBe("push to ana/fix in acme/app");
  });

  test("deleting takes a hold; it and the push show Aprovar sempre where the server offers it; the branches show", () => {
    expect(approvalRisk(remove)).toBe("high");
    expect(approvalAction(remove)).toBe("delete");
    expect(approvalTraits(remove)).toEqual(["irreversible"]);
    expect(approveAlwaysOffered({ ...remove, approveAlways: { tool: "delete_branches", actions: [] } })).toBe(true);
    expect(approveAlwaysOffered(remove)).toBe(false);
    expect(approvalRisk(push)).toBe("normal");
    expect(approveAlwaysOffered(push)).toBe(true);
    // The card's rows carry the branch names (the phone shows values, never the detail).
    const rows = approvalTable(remove, 3, () => "GitHub", true);
    expect(rows).toEqual([
      { label: null, value: "GitHub" },
      { label: "Repo", value: "acme/app" },
      { label: "Branches", value: branches.join(", ") },
    ]);
    expect(approvalTable(remove, 3, () => "GitHub").at(-1)?.value).toBe(branches.join(", "));
  });

  test("a move to the Drive's trash takes one tap, can be undone, and its rows name the files", () => {
    const trash = approval({
      id: "trash",
      tool: "delete_files",
      scope: "drive:write",
      connector: null,
      title: "Move 2 files to the Drive's trash",
      detail: "Plano Q1, Logo antigo",
      params: { artifact_ids: ["0c7d9f4e-1111-4a5b-9c3d-000000000001", "0c7d9f4e-1111-4a5b-9c3d-000000000002"] },
    });
    expect(approvalRisk(trash)).toBe("normal");
    expect(approvalTraits(trash)).toEqual(["reversible"]);
    expect(approvalTable(trash, 3, () => "", true)).toEqual([{ label: "Files", value: "Plano Q1, Logo antigo" }]);
  });

  test("the profile lists what it runs without asking, × for its owner and whoever decides approvals", async () => {
    // The screens are components the tests can't render: what they wire in, as text.
    const screen = await Bun.file(
      new URL("../../src/features/agents/AgentProfileScreen.tsx", import.meta.url).pathname,
    ).text();
    expect(screen).toContain(
      '<AlwaysApproved agentId={id} name={name} mayRemove={mine || can(org, "approve_actions")} />',
    );
    expect(screen).toContain("const rules = useApprovalRules(orgId, agentId);");
    expect(screen).toContain("const what = approvalRuleWords(t, rule);");
    // The row's own ×, as the system's lists take a row out: never a hand-made row around a button.
    expect(screen).toContain("{...(mayRemove && !remove.isPending");
    expect(screen).toContain("remove.mutate(rule.id, {");
    expect(screen).not.toContain("function ButtonRow");
    const pt = await translator("pt-BR");
    expect(pt("agentPage.access.always.title")).toBe("Aprovado sempre");
    expect(pt("agentPage.access.always.remove", { what: approvalRuleWords(pt, rule) })).toBe(
      "Voltar a pedir: enviar para ana/fix em acme/app",
    );
    expect((await translator("en"))("agentPage.access.always.removed", { name: "Ada" })).toBe(
      "Ada will ask for this again.",
    );
  });
});

describe("missions", () => {
  const items = [
    { id: "1", title: "Ler o app web", status: "done" as const },
    { id: "2", title: "Login", status: "done" as const },
    { id: "3", title: "Tela Início", status: "doing" as const },
    { id: "4", title: "Pergunta", status: "waiting_you" as const },
    { id: "5", title: "Fora", status: "dropped" as const },
    { id: "6", title: "Testes", status: "todo" as const },
  ];

  test("the plan as cells (dropped left out, waiting moves)", () => {
    expect(trackCells(items)).toEqual(["done", "done", "run", "run", "todo"]);
    expect(planRows(items).map((i) => i.id)).toEqual(["1", "2", "3", "4", "6"]);
  });

  test("work can start before the first plan and dropped items do not leave a progress bar", () => {
    const empty = mission({ id: "m", runningTasks: 1, plan: { version: 1, done: 0, total: 0, waiting: 0, items: [] } });
    expect(planProgress(empty)).toBeNull();
    expect(missionTrack(empty)).toEqual([]);
    const dropped = { ...empty, plan: { ...empty.plan, total: 1, items: items.filter((i) => i.status === "dropped") } };
    expect(planProgress(dropped)).toBeNull();
    expect(missionTrack(dropped)).toEqual([]);
  });

  test("progress from the items, or from the counts on older servers", () => {
    const m = mission({ id: "m", plan: { version: 1, done: 2, total: 5, waiting: 1, doing: 1, items } });
    expect(missionTrack(m)).toEqual(["done", "done", "run", "run", "todo"]);
    expect(planProgress(m)).toEqual({ done: 2, total: 5 });
    const counts = mission({
      id: "m",
      runningTasks: 1,
      plan: { version: 1, done: 5, total: 12, waiting: 0, doing: 1, items: [] },
    });
    expect(missionTrack(counts)).toEqual([...Array(5).fill("done"), "run", ...Array(6).fill("todo")]);
    expect(planProgress(counts)).toEqual({ done: 5, total: 12 });
  });

  test("what waits on you counts only when you may act", () => {
    const pending = { decisions: 1, provisional: 0, reviews: 1, suggestions: 3, joinRequests: 0, commands: 0 };
    expect(waitingCount(mission({ id: "m", pending }))).toBe(2);
    expect(waitingCount(mission({ id: "m", pending, canAct: false }))).toBe(0);
  });

  test("decisions: waiting ones, taken ones newest first, the recommended option", () => {
    const list = [
      decision({ id: "p" }),
      decision({ id: "t1", status: "taken", chosen: "Início", chosenAt: "2026-10-12T10:00:00.000Z" }),
      decision({ id: "t2", status: "taken", chosen: "Expo", chosenAt: "2026-10-14T10:00:00.000Z" }),
      decision({ id: "t0", status: "taken", chosen: null }),
    ];
    expect(waitingCards([], list).decisions.map((d) => d.id)).toEqual(["p"]);
    expect(takenDecisions(list).map((d) => d.id)).toEqual(["t2", "t1"]);
    expect(recommendedOption(decision({ id: "x" }))).toBe("Início");
    expect(recommendedOption(decision({ id: "x", recommendation: "Outra" }))).toBeNull();
  });

  test("sessions on the computer now, and hours of work", () => {
    const task = (id: string, status: MachineTask["status"], missionId = "m1") =>
      ({
        id,
        status,
        missionId,
        startedAt: "2026-10-17T10:00:00.000Z",
        createdAt: "2026-10-17T10:00:00.000Z",
      }) as MachineTask;
    expect(
      liveSessions([task("a", "running"), task("b", "done"), task("c", "running", "m2")], "m1").map((t) => t.id),
    ).toEqual(["a"]);
    expect(hoursSince(null)).toBeNull();
    expect(hoursSince("2026-10-17T00:00:00.000Z", Date.parse("2026-10-17T14:30:00.000Z"))).toBe(14);
  });
});

describe("the exact request", () => {
  test("the details table: where it goes first, then the values, at most three rows", () => {
    const a = approval({
      id: "ap",
      connector: "github",
      connectorAccount: "acme/app",
      params: { pull_number: 128, base: "main", method: "squash", extra: "x" },
    });
    expect(approvalTable(a, 3, (id) => (id === "github" ? "GitHub" : id))).toEqual([
      { label: null, value: "GitHub · acme/app" },
      { label: "Pull number", value: "128" },
      { label: "Base", value: "main" },
    ]);
    expect(approvalTable(approval({ id: "b", params: { title: "Oi" } }))).toEqual([{ label: "Title", value: "Oi" }]);
  });

  test("a tool run by name: its arguments in words, without the name; objects one level in", () => {
    const a = approval({
      id: "s",
      tool: "sentry_execute_sentry_tool",
      connector: "custom:sentry",
      params: { name: "get_event_stacktrace", arguments: { issueId: "ACME-177", eventId: "abc" }, files: ["a"] },
    });
    expect(approvalTable(a, 6)).toEqual([
      { label: null, value: "custom:sentry" },
      { label: "Issue id", value: "ACME-177" },
      { label: "Event id", value: "abc" },
      { label: "Files", value: "a" },
    ]);
    const long = "x".repeat(80);
    expect(approvalTable(approval({ id: "l", params: { query: long } }))).toEqual([]);
    expect(approvalTable(approval({ id: "l", params: { query: long } }), 6, undefined, true)).toEqual([
      { label: "Query", value: long },
    ]);
  });
});

describe("several requests on one card", () => {
  const now = Date.now();
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const goal = (id: string, extra: Partial<Parameters<typeof approval>[0]> = {}) =>
    approval({ id, messageId: "card-1", createdAt: at(-10 + id.length), expiresAt: at(60), ...extra });

  test("the card's items, 'Aprovar tudo' over the ones listed and yours, the earliest deadline", () => {
    const items = [
      goal("g1"),
      goal("g22", { expiresAt: at(20) }),
      goal("g333", { canDecide: false }),
      goal("g4444", { status: "approved" }),
    ];
    const list = [...items, approval({ id: "other", messageId: "card-2" })];
    expect(approvalCardItems(list, "card-1").map((a) => a.id)).toEqual(["g1", "g22", "g333", "g4444"]);
    // The card's own request is there even before the list has it.
    expect(approvalCardItems([], "card-1", goal("g1")).map((a) => a.id)).toEqual(["g1"]);
    // The org's list and the card's own fetch together: each request once, the list's (fresher) copy kept.
    const merged = approvalCardItems([goal("g1", { status: "approved" }), goal("g1"), goal("g22")], "card-1");
    expect(merged.map((a) => [a.id, a.status])).toEqual([
      ["g1", "approved"],
      ["g22", "pending"],
    ]);
    expect(approveAllScope(items, now)).toEqual({ ids: ["g1", "g22"], waiting: 3, blocked: 1 });
    // One past its deadline isn't covered, and reads as expired.
    expect(approveAllScope([goal("late", { expiresAt: at(-1) })], now).ids).toEqual([]);
    expect(asOfNow(goal("late", { expiresAt: at(-1) }), now).status).toBe("expired");
    expect(cardDeadline(items)).toBe(at(20));
    expect(cardDeadline([goal("done", { status: "refused" })])).toBeNull();
    // "Aprovar sempre": once per kind, on the first request offering it.
    const kind = { tool: "goal_upsert", actions: [] };
    const other = { tool: "branch_delete", actions: [] };
    expect([
      ...approveAlwaysOn([
        goal("g1", { approveAlways: kind, canDecide: true }),
        goal("g22", { approveAlways: kind, canDecide: true }),
        goal("g333", { approveAlways: other, canDecide: true }),
        goal("g4444", { approveAlways: null, canDecide: true }),
      ]),
    ]).toEqual(["g1", "g333"]);
    // Aprovações, in the order asked: the card's requests together at its first, one without a card alone.
    expect(approvalCards(list).map((card) => card.map((a) => a.id))).toEqual([
      ["other"],
      ["g1", "g22", "g333", "g4444"],
    ]);
  });

  test("a card's line: an approved action waits for what its run was told already waited, and runs from when that settled", () => {
    // Run r1 asked g1; run r2, started while it waited and told so, asked g22 later.
    const r1 = goal("g1", { runId: "r1" });
    const r2 = goal("g22", { runId: "r2", status: "approved", decidedAt: at(-1), afterIds: ["g1"] });
    // Approved first, while the one asked before it still waits: in line behind it.
    let line = approvalLine([r1, r2], undefined, now);
    expect(line.get("g22")).toMatchObject({ position: 2, count: 2, waitsOnAt: 1, freeSince: null });
    expect(line.get("g22")?.waitsOn?.id).toBe("g1");
    expect(line.get("g1")).toMatchObject({ position: 1, waitsOn: null });
    // Not told about it: another conversation's request holds nothing.
    const untold = { ...r2, afterIds: [] };
    expect(approvalLine([r1, untold], undefined, now).get("g22")?.waitsOn).toBeNull();
    // Waiting for a person longer than the hold limit: it holds nothing any more.
    expect(approvalLine([r1, r2], undefined, now + STALE_HOLD_MS).get("g22")?.waitsOn).toBeNull();
    // On another card, found among the requests at hand.
    const elsewhere = { ...r1, messageId: "card-2" };
    line = approvalLine([r2], [elsewhere, r2], now);
    expect(line.get("g22")).toMatchObject({ waitsOn: { id: "g1" }, waitsOnAt: null });
    // The earlier one approved, or claimed by its run, but with no result yet: still before it.
    const approved = goal("g1", { runId: "r1", status: "approved", decidedAt: at(-30) });
    expect(approvalLine([approved, r2], undefined, now).get("g22")?.waitsOn?.id).toBe("g1");
    const claimed = goal("g1", { runId: "r1", status: "approved", decidedAt: at(-0.5), executedAt: at(-0.4) });
    expect(approvalLine([claimed, r2], undefined, now).get("g22")?.waitsOn?.id).toBe("g1");
    // Done: free since it ran.
    const ran = goal("g1", {
      runId: "r1",
      status: "approved",
      decidedAt: at(-0.5),
      executedAt: at(-0.2),
      result: { ok: true, text: "ok" },
    });
    line = approvalLine([ran, r2], undefined, now);
    expect(line.get("g22")).toMatchObject({ waitsOn: null, freeSince: at(-0.2) });
    // Its own run's other request, wherever it sits, holds it too: the run goes on once all of its are decided.
    const sibling = goal("g333", { runId: "r2" });
    expect(approvalLine([ran, r2, sibling], undefined, now).get("g22")).toMatchObject({
      waitsOn: { id: "g333" },
      waitsOnAt: 3,
    });
    // Approved ahead and a mission's requests stand outside the line.
    const ahead = goal("g1", { runId: "r1", runAt: at(120) });
    expect(approvalLine([ahead, r2], undefined, now).get("g22")?.waitsOn).toBeNull();
    const mission = goal("g1", { runId: null });
    expect(approvalLine([mission, r2], undefined, now).get("g22")?.waitsOn).toBeNull();
  });

  test("Aprovar sempre on a card takes the like requests waiting beside it, never another connection's", () => {
    const sql = { tool: "supabase_execute_sql", title: "Executar sql" };
    const reads = { tool: "supabase_execute_sql", actions: ["sql-read:project_id=p1"] };
    const items = [
      goal("s1", { ...sql, approveAlways: reads }),
      goal("s22", { ...sql, approveAlways: reads }),
      goal("s333", { ...sql, approveAlways: null }),
      goal("m4444"),
    ];
    // The write among the reads keeps asking; so do one this person can't decide and the same server tool on another
    // connection (another agent tool name: the rule is per connection).
    const card = [
      ...items,
      goal("s8", { ...sql, approveAlways: reads, canDecide: false }),
      goal("s9", { ...sql, tool: "supabase_beta_execute_sql", approveAlways: reads }),
    ];
    expect(approveAlwaysAlso(card, card[0] ?? goal("x"))).toEqual(["s22"]);
    expect(approveAlwaysAlso(card, card[2] ?? goal("x"))).toEqual([]);
  });

  test("its words in both languages", async () => {
    const pt = await translator("pt-BR");
    const en = await translator("en");
    expect(pt("approval.all.approve")).toBe("Aprovar tudo");
    expect(en("approval.all.approve")).toBe("Approve all");
    expect(pt("approval.all.refuse")).toBe("Recusar todos");
    expect(en("approval.all.refuse")).toBe("Refuse all");
    expect(pt("approval.askMany", { count: 4 })).toBe("Preciso do seu ok para seguir com estes 4:");
    expect(en("approval.askMany", { count: 4 })).toBe("I need your OK for these 4 to go on:");
    expect(pt("approval.all.partial", { mine: 3, count: 4, who: "Bia" })).toBe(
      "Você pode decidir 3 de 4: Aprovar tudo vale só para esses. Os outros esperam Bia.",
    );
    expect(en("approval.all.partial", { mine: 3, count: 4, who: "Bia" })).toBe(
      "You can decide 3 of 4: Approve all covers only those. The rest wait for Bia.",
    );
  });
});

describe("a request's screen on the phone", () => {
  const read = (path: string) => readFileSync(join(import.meta.dir, "../../src/features", path), "utf8");
  /** The request's screen cut between two of its own lines, both of which must be there. */
  const between = (sheet: string, from: string, to: string) => {
    const start = sheet.indexOf(from);
    const end = sheet.indexOf(to, start);
    expect({ from, found: start >= 0 }).toEqual({ from, found: true });
    expect({ to, found: end > start }).toEqual({ to, found: true });
    return sheet.slice(start, end);
  };

  test("its one warning says what can't be taken back, under what it does: no chip, no facts strip, no fuse (ADR 0273)", () => {
    const sheet = read("approvals/ApprovalSheet.tsx");
    const request = between(sheet, "function Request(", "function Heading(");
    // What it does wraps whole, never cut, at the subhead's size under the agent's words; then its one warning.
    const heading = between(sheet, "function Heading(", "function Change(");
    expect(heading).toContain('<Text variant="subhead">{title}</Text>');
    expect(heading).not.toContain("numberOfLines");
    expect(request.indexOf("{heading}")).toBeLessThan(request.indexOf("<ApprovalWarningLine approval={a} />"));
    for (const gone of ["<ApprovalUndoChip", "<ExpiryLine", "<OpenItemHead", "<RequestFacts"])
      expect([gone, sheet.includes(gone)]).toEqual([gone, false]);
    const parts = read("approvals/parts.tsx");
    expect(parts).toContain("const found = approvalWarning(a);");
    expect(parts).toContain('const color = found.tone === "warn" ? c.amberInk : c.muted;');
  });

  test("Aprovar sempre is a plain row with a switch: what it covers under its name, no paragraph, no ⓘ", () => {
    const sheet = read("approvals/ApprovalSheet.tsx");
    const row = between(sheet, "{offersAlways ? (", ") : null}");
    expect(row).toContain("label={approveAlwaysLabel(t, a)}");
    expect(row).toContain("sub={alwaysScope ? capitalize(alwaysScope) : undefined}");
    expect(row).toContain("toggle={always}");
    expect(row).not.toContain("hint=");
    expect(sheet).toContain("const offersAlways = pending && a.canDecide && approveAlwaysOffered(a);");
    expect(sheet).not.toContain("GroupedFooter");
    // Its rows lie plain on the sheet, as the prototype's (`SheetScreen`'s `flat`).
    expect(sheet).toContain("<SheetScreen fit flat>");
  });

  test("the decision ends the sheet: Aprovar, the kit's ink, held for high risk, then Recusar beside it", () => {
    const sheet = read("approvals/ApprovalSheet.tsx");
    // A sheet sized to what it holds (the request card in the system's sheet), never a pushed screen with a dock.
    expect(sheet).not.toContain("PushedLargeTitle");
    expect(sheet).not.toContain("const dock");
    const request = between(sheet, "function Request(", "function Heading(");
    const decision = between(request, "{pending ? (\n        a.canDecide ? (", "<Result approval={a} />");
    // The kit's decision (`ApprovalDecision`), at the sheet's size: its main action the ink, no color of the agent's.
    expect(decision).toContain('<ApprovalDecision\n              size="md"\n              high={high}');
    expect(decision).not.toContain("tint=");
    expect(decision).toMatch(/label=\{\s*high\s*\? t\("mobile\.approval\.hold"\)/);
    expect(decision).toContain('refuseLabel={t("mobile.approval.refuse")}');
    expect(decision).toContain('onApprove={() => done("approve", always)}');
    expect(decision).toContain("onRefuse={askRefusal}");
    // Who may not decide reads who can, where the buttons would be.
    expect(decision).toContain('t("mobile.approval.onlyAdmins")');
    // Decided, how it ended takes the buttons' place, as on the card (`useApprovalAnswer`: when, Cancel, what it
    // waits for).
    const result = between(sheet, "function Result(", "/** The agent's face");
    expect(result).toContain("const answer = useApprovalAnswer(a);");
    expect(result).toContain("{answer.actions}");
  });

  test("the foot shows one ending at a time: the choice between them is code, never words on the screen", () => {
    const sheet = read("approvals/ApprovalSheet.tsx");
    const request = between(sheet, "function Request(", "function Heading(");
    // Pending or not, who may decide or decided: each a condition in braces. Written as a fragment's own text, every
    // ending would draw at once with the conditions as loose words between them.
    expect(request).toMatch(/\{pending \? \(\s*a\.canDecide \? \(/);
    expect(request).not.toMatch(/<>\s*pending \?/);
    // What it asks with is imported, as on the conversation's cards.
    expect(sheet).toMatch(/import \{[^}]*\basOfNow\b[^}]*\} from "@agenteschat\/client\/lib\/approval-card";/);
  });

  test("the undo trait it shows: a merge can be undone, a delete can't, and the foot keeps what it touches", () => {
    const merge = approval({ id: "m" });
    expect(approvalEffects(merge).undo).toBe("reversible");
    const drop = approval({ id: "d", tool: "github_delete_branch", scope: "github:refs.delete" });
    expect(approvalEffects(drop).undo).toBe("irreversible");
    const deploy = approval({ id: "p", tool: "vercel_deploy", scope: "vercel:deploy" });
    expect(approvalTraits(deploy).filter((tr) => tr !== approvalEffects(deploy).undo)).toEqual(["production"]);
  });

  test("an approval's values in the card draw their code as code", () => {
    const parts = read("approvals/parts.tsx");
    const details = parts.slice(parts.indexOf("export function ApprovalDetails("));
    expect(details).toContain("<Spans inline={parseInline(r.value)} />");
  });
});

describe("hold to approve inside a message", () => {
  const root = join(import.meta.dir, "../../../..");
  const read = (path: string) => readFileSync(join(root, path), "utf8");

  test("on iOS the message's menu doesn't start on a hold of its own, so the hold fills instead of opening the menu", () => {
    const hold = read("apps/mobile/src/ui/HoldButton.tsx");
    expect(hold).toContain('export const OWN_HOLD = "own-hold";');
    expect(hold).toContain("testID={OWN_HOLD}");
    // The menu's view returns no menu before it cancels the press's touches.
    const patch = read("patches/expo-router@58.0.23.patch");
    expect(patch).toContain('current.accessibilityIdentifier == "own-hold"');
    expect(patch).toMatch(
      /\+\s+if startsOnOwnHold\(interaction, at: location\) \{\n\+\s+return nil\n\+\s+\}\n\s+cancelReactNativeTouches\(\)/,
    );
    expect(JSON.parse(read("package.json")).patchedDependencies["expo-router@58.0.23"]).toBe(
      "patches/expo-router@58.0.23.patch",
    );
    // The version patched is the one installed: a newer expo-router has to carry the patch over.
    expect(read("bun.lock")).toContain('"expo-router": ["expo-router@58.0.23"');
  });
});
