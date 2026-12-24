import { afterEach, describe, expect, test } from "bun:test";
import type { PubSub } from "@agenteschat/adapters";
import { type Database, eq, schema } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import type { FakeReply } from "@agenteschat/providers/testing";
import { WIDGET_LIMITS } from "@agenteschat/ui/widgets/spec";
import {
  createDashboard,
  createDashboardToolSource,
  createWidget,
  type DashboardDeps,
  decideDashboardProposal,
  drainOutbox,
  postPersonMessage,
  proposeDashboardAudience,
  removeWidget,
  runRoutineNow,
  setDashboardAudience,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { channelRoutine, notificationsOf, routineDeps } from "./routine-fixtures";

/** ADR 0135 §10, §11: agents make boards and widgets for the person behind the run, and never widen them alone. */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

type Call = { name: string; input: Record<string, unknown> };

/**
 * A fixture whose agent, in a run that isn't a widget's, calls `calls` once (in order, one per turn) and then answers
 * that it is done; `results` gets each tool result it read. `ai`: what the tools check a widget's build against.
 */
async function setupAgent(calls: (req: ModelRequest) => Call[], results: string[] = [], ai?: DashboardDeps["ai"]) {
  const deps = { db: undefined as unknown as Database, pubsub: undefined as unknown as PubSub, ai } as DashboardDeps;
  const source = createDashboardToolSource(deps);
  f = await setup({
    toolSources: [source],
    reply: (req): FakeReply => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) {
        results.push(last);
        return { chunks: ["Pronto."] };
      }
      const toolUses = calls(req);
      return toolUses.length > 0 ? { chunks: [], toolUses } : { chunks: ["Pronto."] };
    },
  });
  deps.db = f.db;
  deps.pubsub = f.pubsub;
  return results;
}

const dash = (): DashboardDeps => ({ db: f.db, pubsub: f.pubsub, context: f.context });
const isRoutineRun = (req: ModelRequest) => systemText(req.system ?? "").includes("This is a routine run");

async function ask(body: string, userId = f.owner.id) {
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, f.general.id, { body: `@dev ${body}` });
  await drainOutbox(f.db, f.handlers);
}

const boards = () => f.db.select().from(schema.dashboards).orderBy(schema.dashboards.createdAt);
const widgets = () => f.db.select().from(schema.dashboardWidgets).orderBy(schema.dashboardWidgets.createdAt);

async function roleFor(userId: string, name = "Vendas") {
  const [role] = await f.db.insert(schema.orgRoles).values({ orgId: f.org.id, name }).returning();
  if (!role) throw new Error("no role");
  await f.db.insert(schema.organizationMemberRoles).values({ orgId: f.org.id, userId, roleId: role.id });
  return role;
}

const KPI = { kind: "kpi", value: 18420, prefix: "R$" };
const WHY = "O time de vendas acompanha a Black Friday pelo mesmo painel.";

describe("create_dashboard", () => {
  test("a board for the person behind the run, private, by the agent; a wider audience waits on them", async () => {
    const results = await setupAgent((req) =>
      JSON.stringify(req.messages).includes("painel")
        ? [{ name: "create_dashboard", input: { title: "Black Friday", audience: "workspace", why: WHY } }]
        : [],
    );
    await ask("monta um painel da Black Friday para o workspace");
    const [board] = await boards();
    expect(board).toMatchObject({
      title: "Black Friday",
      kind: "board",
      ownerUserId: f.owner.id,
      ownerAgentId: f.agent.id,
      audience: "private",
    });
    expect(board?.proposal).toMatchObject({ audience: "workspace", roleIds: [], agentId: f.agent.id, why: WHY });
    expect(results[0]).toContain("only ana sees it for now");
    expect(results[0]).toContain("waits on ana");

    const [request] = await notificationsOf(f, "dashboard_proposal");
    expect(request).toMatchObject({
      userId: f.owner.id,
      waiting: true,
      source: { dashboardId: board?.id, agentId: f.agent.id, label: "Black Friday" },
    });
    expect(request?.latest).toMatchObject({ statusTo: "workspace", text: WHY });
  });
});

describe("the person decides", () => {
  test("Publish shows it to the audience asked for; Keep only for me leaves it; both clear the request", async () => {
    await setupAgent(() => []);
    const maker = { agentId: f.agent.id, runId: null };
    const one = await createDashboard(dash(), f.owner.id, f.org.id, {
      title: "Um",
      audience: "private",
      editPolicy: "owner",
    });
    await proposeDashboardAudience(dash(), {
      orgId: f.org.id,
      dashboardId: one.id,
      ...maker,
      audience: "workspace",
      roleIds: [],
      why: WHY,
    });
    const published = await decideDashboardProposal(dash(), f.owner.id, f.org.id, one.id, "publish");
    expect(published).toMatchObject({ audience: "workspace", proposal: null });
    expect((await notificationsOf(f, "dashboard_proposal"))[0]?.doneAt).not.toBeNull();
    await expect(decideDashboardProposal(dash(), f.owner.id, f.org.id, one.id, "keep")).rejects.toMatchObject({
      code: "dashboard.proposal_none",
    });

    const two = await createDashboard(dash(), f.owner.id, f.org.id, {
      title: "Dois",
      audience: "private",
      editPolicy: "owner",
    });
    await proposeDashboardAudience(dash(), {
      orgId: f.org.id,
      dashboardId: two.id,
      ...maker,
      audience: "workspace",
      roleIds: [],
      why: WHY,
    });
    const kept = await decideDashboardProposal(dash(), f.owner.id, f.org.id, two.id, "keep");
    expect(kept).toMatchObject({ audience: "private", proposal: null });
    const [row] = await f.db.select().from(schema.dashboards).where(eq(schema.dashboards.id, two.id));
    expect(row?.proposal).toBeNull();
  });

  test("only the person it was made for decides; a narrower or equal audience isn't a request", async () => {
    await setupAgent(() => []);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const role = await roleFor(bia.id);
    const created = await createDashboard(dash(), f.owner.id, f.org.id, {
      title: "Vendas",
      audience: "private",
      editPolicy: "owner",
    });
    const [row] = await f.db.select().from(schema.dashboards).where(eq(schema.dashboards.id, created.id));
    if (!row) throw new Error("no board");
    await setDashboardAudience(dash(), row, "roles", [role.id]);
    const propose = (audience: "workspace" | "roles") =>
      proposeDashboardAudience(dash(), {
        orgId: f.org.id,
        dashboardId: created.id,
        agentId: f.agent.id,
        runId: null,
        audience,
        roleIds: [role.id],
        why: WHY,
      });
    // The same roles: nothing to ask.
    await propose("roles");
    expect((await boards())[0]?.proposal).toBeNull();
    await propose("workspace");
    await expect(decideDashboardProposal(dash(), bia.id, f.org.id, created.id, "publish")).rejects.toMatchObject({
      code: "dashboard.proposal_not_yours",
    });
    expect((await notificationsOf(f, "dashboard_proposal")).map((n) => n.userId)).toEqual([f.owner.id]);
  });
});

describe("create_widget", () => {
  test("on the board it is given, with data at once; without data its first build is queued", async () => {
    let boardId = "";
    const results = await setupAgent((req) => {
      const said = JSON.stringify(req.messages);
      if (!said.includes("vendas")) return [];
      return [
        {
          name: "create_widget",
          input: {
            dashboard_id: boardId,
            title: "Vendas hoje",
            prompt: "Quanto vendemos hoje contra ontem",
            schedule: "hour",
            alert: "cair 20% abaixo de ontem",
            data: { kind: "kpi", value: 18420, prefix: "R$" },
          },
        },
        {
          name: "create_widget",
          input: {
            dashboard_id: boardId,
            title: "Pedidos atrasados",
            prompt: "Pedidos atrasados por canal",
            kind: "list",
            schedule: "manual",
          },
        },
      ];
    });
    const created = await createDashboard(dash(), f.owner.id, f.org.id, {
      title: "Loja",
      audience: "private",
      editPolicy: "owner",
    });
    boardId = created.id;
    await ask("quero acompanhar as vendas da loja no painel Loja");
    const [shown, building] = await widgets();
    expect(shown).toMatchObject({
      dashboardId: created.id,
      agentId: f.agent.id,
      title: "Vendas hoje",
      status: "ok",
      kind: "kpi",
      schedule: "hour",
      alertEnabled: true,
      alertCondition: "cair 20% abaixo de ontem",
      alertUserId: f.owner.id,
      // The person behind the run that made it.
      createdByUserId: f.owner.id,
    });
    expect(shown?.createdByRunId).not.toBeNull();
    expect(shown?.routineId).not.toBeNull();
    const [routine] = await f.db
      .select()
      .from(schema.routines)
      .where(eq(schema.routines.id, shown?.routineId ?? ""));
    // Its routine runs for the person who asked.
    expect(routine?.createdByUserId).toBe(f.owner.id);
    expect(building).toMatchObject({ dashboardId: created.id, format: "list", schedule: "manual" });
    // Built in the background: its routine and a run were made for it.
    expect(building?.routineId).not.toBeNull();
    expect(results.some((r) => r.includes("It shows your data now"))).toBe(true);
  });

  test("a source its updates can't use is said when the widget is added; one they can use says nothing", async () => {
    const ledger = {
      name: "ledger",
      async tools() {
        return [
          {
            name: "fetch_ledger",
            description: "Read the ledger",
            scope: "",
            inputSchema: { type: "object", properties: {} },
            execute: async () => ({ content: "Saldo: 120" }),
          },
        ];
      },
    };
    const results: string[] = [];
    const deps = { db: undefined as unknown as Database, pubsub: undefined as unknown as PubSub } as DashboardDeps;
    let source = "fetch_ledger";
    f = await setup({
      toolSources: [createDashboardToolSource(deps), ledger],
      reply: (req): FakeReply => {
        const last = JSON.stringify(req.messages.at(-1)?.content);
        if (last.includes("Added widget")) {
          results.push(last);
          return { chunks: ["Pronto."] };
        }
        if (last.includes("tool_result")) {
          const input = { title: "Saldo", prompt: "Saldo do caixa", schedule: "day", data: KPI };
          return { chunks: [], toolUses: [{ name: "create_widget", input }] };
        }
        return { chunks: [], toolUses: [{ name: source, input: {} }] };
      },
    });
    deps.db = f.db;
    deps.pubsub = f.pubsub;
    await ask("acompanha o saldo do caixa na minha Home");
    expect(results.at(-1)).toContain("they can't use fetch_ledger");
    expect(results.at(-1)).toContain("edit_widget");

    source = "list_dashboards";
    await ask("acompanha o saldo do caixa de novo");
    expect(results).toHaveLength(2);
    expect(results.at(-1)).not.toContain("can't use");
  });

  test("a note is one line of its card: a small card's shorter limit is said and the agent writes again", async () => {
    const results: string[] = [];
    const note = "Duas assinaturas anuais viraram mensais na quinta";
    await setupAgent((req) => {
      const said = JSON.stringify(req.messages.at(-1)?.content);
      if (!said.includes("receita")) return [];
      return [
        {
          name: "create_widget",
          input: { title: "MRR", prompt: "MRR em reais", schedule: "day", data: { kind: "kpi", value: 54737, note } },
        },
        {
          name: "create_widget",
          input: {
            title: "MRR",
            prompt: "MRR em reais",
            schedule: "day",
            size: "4x2",
            data: { kind: "kpi", value: 54737, note },
          },
        },
      ];
    }, results);
    await ask("põe a receita no meu início");
    // A number starts small: a quarter of the board, 28 letters on the line; half the board takes the same note.
    expect(results.some((r) => r.includes(`at most ${WIDGET_LIMITS.noteSmall} characters`))).toBe(true);
    expect((await widgets()).map((w) => [w.w, (w.spec as { note?: string } | null)?.note])).toEqual([[4, note]]);
  });

  test("without a board, it goes on the person's Home; a board they can't edit is refused", async () => {
    const results: string[] = [];
    let other = "";
    await setupAgent((req) => {
      const said = JSON.stringify(req.messages.at(-1)?.content);
      if (said.includes("fixa")) {
        return [
          {
            name: "create_widget",
            input: {
              title: "PRs",
              prompt: "PRs esperando revisão",
              schedule: "day",
              data: { kind: "text", items: ["3 PRs"] },
            },
          },
        ];
      }
      if (said.includes("outro")) {
        return [
          {
            name: "create_widget",
            input: { dashboard_id: other, title: "X", prompt: "X", schedule: "manual" },
          },
        ];
      }
      return [];
    }, results);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const hers = await createDashboard(dash(), bia.id, f.org.id, {
      title: "Dela",
      audience: "private",
      editPolicy: "owner",
    });
    other = hers.id;
    await ask("fixa os PRs no meu início");
    const [home] = (await boards()).filter((b) => b.kind === "home");
    if (!home) throw new Error("no home board");
    expect(home.ownerUserId).toBe(f.owner.id);
    expect((await widgets()).map((w) => [w.dashboardId, w.title])).toEqual([[home.id, "PRs"]]);
    await ask("põe no outro painel");
    expect(results.at(-1)).toContain(`No dashboard ${other}`);
    expect(await widgets()).toHaveLength(1);
  });

  test("its agent with no AI for its build: it waits for one, and the reply says why and who fixes it", async () => {
    const results = await setupAgent(
      (req) =>
        JSON.stringify(req.messages.at(-1)?.content).includes("visitas")
          ? [{ name: "create_widget", input: { title: "Visitas", prompt: "Visitas do site hoje", schedule: "day" } }]
          : [],
      [],
      // The chat thinks on its key; where a build looks, there's none.
      { gateway: { hasModelCredential: async () => false } },
    );
    await ask("mostra as visitas do site no meu início");
    const [made] = await widgets();
    expect(made).toMatchObject({ status: "failed", failureCode: "missing_credential", failureDetail: "no_key" });
    expect(await f.db.select().from(schema.routineRuns)).toEqual([]);
    expect(results[0]).toContain("It can't be built yet");
    expect(results[0]).toContain("you have no AI to think with. Tell ana to connect one on your page");
    expect(results[0]).not.toContain("builds it in the background shortly");
  });

  test("made in a routine's run, nobody is behind it: it names no person, and its routine is its creator's", async () => {
    await setupAgent((req) =>
      isRoutineRun(req)
        ? [{ name: "create_widget", input: { title: "Vendas", prompt: "Vendas de hoje", schedule: "day", data: KPI } }]
        : [],
    );
    const routine = await channelRoutine(f, { prompt: "Monte o widget de vendas." });
    await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
    await drainOutbox(f.db, f.handlers);
    const [made] = await widgets();
    expect(made).toMatchObject({ title: "Vendas", createdByUserId: null });
    expect(made?.createdByRunId).not.toBeNull();
    const [its] = await f.db
      .select()
      .from(schema.routines)
      .where(eq(schema.routines.id, made?.routineId ?? ""));
    expect(its?.createdByUserId).toBe(f.owner.id);
  });

  test("invalid data is refused with what to fix", async () => {
    const goal = { title: "Meta", prompt: "Meta do mês", schedule: "manual", data: { kind: "goal" } };
    const results = await setupAgent((req) =>
      JSON.stringify(req.messages.at(-1)?.content).includes("meta") ? [{ name: "create_widget", input: goal }] : [],
    );
    await ask("mostra a meta do mês");
    expect(results[0]).toContain("The data isn't a widget's");
    expect(await widgets()).toHaveLength(0);
  });
});

describe("share_dashboard and list_dashboards", () => {
  test("narrower applies at once; wider waits on the person; list_dashboards shows who sees each", async () => {
    let boardId = "";
    let step = "";
    const results = await setupAgent(() => {
      if (step === "narrow") {
        return [{ name: "share_dashboard", input: { dashboard_id: boardId, audience: "private" } }];
      }
      if (step === "widen") {
        const input = { dashboard_id: boardId, audience: "roles", roles: ["vendas"], why: WHY };
        return [{ name: "share_dashboard", input }];
      }
      if (step === "list") return [{ name: "list_dashboards", input: {} }];
      return [];
    });
    await roleFor(f.owner.id);
    const created = await createDashboard(dash(), f.owner.id, f.org.id, {
      title: "Metas",
      audience: "workspace",
      editPolicy: "owner",
    });
    boardId = created.id;
    step = "narrow";
    await ask("deixa o painel só para mim");
    expect((await boards())[0]).toMatchObject({ audience: "private", proposal: null });
    expect(results.at(-1)).toContain("Done");

    step = "widen";
    await ask("mostra para o time de vendas");
    const [after] = await boards();
    expect(after).toMatchObject({ audience: "private" });
    expect(after?.proposal).toMatchObject({ audience: "roles", why: WHY });
    expect(results.at(-1)).toContain("Nothing changed yet");

    step = "list";
    await ask("quais painéis eu tenho?");
    expect(results.at(-1)).toContain(boardId);
    expect(results.at(-1)).toContain("Home has no widgets yet");
  });

  test("list_dashboards says why each failing widget fails", async () => {
    const results = await setupAgent((req) =>
      JSON.stringify(req.messages).includes("painéis") ? [{ name: "list_dashboards", input: {} }] : [],
    );
    const board = await createDashboard(dash(), f.owner.id, f.org.id, {
      title: "Metas",
      audience: "private",
      editPolicy: "owner",
    });
    const widget = (title: string, failureCode: string, failureDetail: string | null = null) => ({
      orgId: f.org.id,
      dashboardId: board.id,
      agentId: f.agent.id,
      title,
      status: "failed",
      failureCode,
      failureDetail,
    });
    await f.db
      .insert(schema.dashboardWidgets)
      .values([
        widget("Vendas", "agent_reported", "O relatório de exemplo veio vazio."),
        widget("Leads", "no_update"),
        widget("Caixa", "failing", "O site example.com respondeu 503."),
      ]);
    await ask("quais painéis eu tenho?");
    const listed = results.at(-1) ?? "";
    expect(listed).toContain("«Vendas» (yours, only when someone asks, failing: «O relatório de exemplo veio vazio.»)");
    expect(listed).toContain("«Leads» (yours, only when someone asks, failing (no_update))");
    expect(listed).toContain(
      "«Caixa» (yours, only when someone asks, failing: «O site example.com respondeu 503.»; stopped after failing in a row, until a person clicks Resolve)",
    );
  });

  test("who edits: by roles on create; share_dashboard changes it at once, alone, never a request", async () => {
    let boardId = "";
    let step = "";
    const results = await setupAgent(() => {
      if (step === "create") {
        const input = { title: "Pipeline", edit: "roles", edit_roles: ["vendas"] };
        return [{ name: "create_dashboard", input }];
      }
      if (step === "nobody") {
        const input = { dashboard_id: boardId, edit: "roles", edit_roles: ["Marketing"] };
        return [{ name: "share_dashboard", input }];
      }
      if (step === "viewers") return [{ name: "share_dashboard", input: { dashboard_id: boardId, edit: "viewers" } }];
      return [];
    });
    const sales = await roleFor(f.owner.id);
    step = "create";
    await ask("cria um painel do pipeline que o time de vendas edita");
    const [made] = await boards();
    boardId = made?.id ?? "";
    expect(made).toMatchObject({ audience: "private", editPolicy: "roles", editRoleIds: [sales.id], proposal: null });
    expect(results.at(-1)).toContain("people with the role Vendas who see it");

    step = "nobody";
    await ask("deixa o marketing editar");
    expect((await boards())[0]).toMatchObject({ editPolicy: "roles", editRoleIds: [sales.id] });
    expect(results.at(-1)).toContain("No role matched Marketing");

    step = "viewers";
    await ask("quem vê pode editar");
    expect((await boards())[0]).toMatchObject({
      audience: "private",
      editPolicy: "viewers",
      editRoleIds: [],
      proposal: null,
    });
    expect(results.at(-1)).toContain("edited by whoever sees it");
    expect(await notificationsOf(f, "dashboard_proposal")).toHaveLength(0);
  });

  test("a routine's run never widens a board: it only asks", async () => {
    let boardId = "";
    await setupAgent((req) =>
      isRoutineRun(req)
        ? [{ name: "share_dashboard", input: { dashboard_id: boardId, audience: "workspace", why: WHY } }]
        : [],
    );
    const created = await createDashboard(dash(), f.owner.id, f.org.id, {
      title: "Diário",
      audience: "private",
      editPolicy: "owner",
    });
    boardId = created.id;
    const routine = await channelRoutine(f, { prompt: "Publique o painel diário para o workspace." });
    await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
    await drainOutbox(f.db, f.handlers);
    const [board] = await boards();
    expect(board).toMatchObject({ audience: "private" });
    expect(board?.proposal).toMatchObject({ audience: "workspace" });
    expect((await notificationsOf(f, "dashboard_proposal")).map((n) => n.userId)).toEqual([f.owner.id]);
  });
});

describe("read_widget, edit_widget and refresh_widget", () => {
  /** Another agent of the team, as the fixture's, that a widget was asked of. */
  async function otherAgent(name = "Theo") {
    const [base] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    if (!base) throw new Error("no agent");
    const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = base;
    const [made] = await f.db
      .insert(schema.agents)
      .values({ ...rest, name, handle: name.toLowerCase() })
      .returning();
    if (!made) throw new Error("no agent");
    return made;
  }

  /** A board of the owner's with one widget `agentId` keeps, on a schedule. */
  async function boardWithWidget(agentId: string) {
    const board = await createDashboard(dash(), f.owner.id, f.org.id, {
      title: "Assinaturas",
      audience: "private",
      editPolicy: "owner",
    });
    const widget = await createWidget(dash(), f.owner.id, f.org.id, board.id, {
      agentId,
      prompt: "Assinaturas ativas no Stripe, contra a semana passada",
      format: "kpi",
      schedule: "day",
      alert: { enabled: false, condition: "" },
    });
    return { board, widget };
  }

  test("an agent reads a widget another agent keeps: its instructions and who keeps it", async () => {
    let widgetId = "";
    const results = await setupAgent((req) => {
      const said = JSON.stringify(req.messages);
      if (!said.includes("assinaturas")) return [];
      return [
        { name: "list_dashboards", input: {} },
        { name: "read_widget", input: { widget_id: widgetId } },
      ];
    });
    const theo = await otherAgent();
    widgetId = (await boardWithWidget(theo.id)).widget.id;
    await ask("o que tem no widget de assinaturas?");
    const said = results.join("\n");
    expect(said).toContain(widgetId);
    expect(said).toContain("Theo");
    expect(said).toContain("Assinaturas ativas no Stripe, contra a semana passada");
  });

  test("a widget removed since and one on a board the person doesn't see read alike, with no guess why", async () => {
    const ids: string[] = [];
    const results = await setupAgent((req) =>
      JSON.stringify(req.messages).includes("widget antigo")
        ? ids.map((id) => ({ name: "read_widget", input: { widget_id: id } }))
        : [],
    );
    const { widget: removed } = await boardWithWidget(f.agent.id);
    await removeWidget(dash(), f.owner.id, f.org.id, removed.id);
    const nina = await addMember(f.db, f.org.id, "member", "nina");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: nina.id });
    const ninas = await createDashboard(dash(), nina.id, f.org.id, {
      title: "Da Nina",
      audience: "private",
      editPolicy: "owner",
    });
    const hidden = await createWidget(dash(), nina.id, f.org.id, ninas.id, {
      agentId: f.agent.id,
      prompt: "Leads da semana",
      format: "kpi",
      schedule: "day",
      alert: { enabled: false, condition: "" },
    });
    ids.push(removed.id, hidden.id);
    await ask("leia o widget antigo de novo");
    const said = results.join("\n");
    for (const id of ids) {
      expect(said).toContain(`No widget ${id} that`);
    }
    expect(
      said.match(/it may have been removed since\. Don't guess why; use list_dashboards for the ids\./g),
    ).toHaveLength(2);
    expect(said).not.toContain("Leads da semana");
  });

  test("take_over: the widget of an archived agent is the asking agent's, with its routine, and is built again", async () => {
    let widgetId = "";
    const results = await setupAgent((req) =>
      JSON.stringify(req.messages).includes("assuma")
        ? [{ name: "edit_widget", input: { widget_id: widgetId, take_over: true } }]
        : [],
    );
    const theo = await otherAgent();
    const { widget } = await boardWithWidget(theo.id);
    widgetId = widget.id;
    await f.db.update(schema.agents).set({ archivedAt: new Date() }).where(eq(schema.agents.id, theo.id));
    await ask("assuma os widgets do Theo");
    const [row] = await widgets();
    expect(row).toMatchObject({ id: widget.id, agentId: f.agent.id, createdByUserId: f.owner.id });
    const [routine] = await f.db
      .select()
      .from(schema.routines)
      .where(eq(schema.routines.id, row?.routineId ?? ""));
    expect(routine).toMatchObject({ agentId: f.agent.id, createdByUserId: f.owner.id });
    expect(results.at(-1)).toContain("Done.");
    expect(results.at(-1)).toContain("kept by you");
  });

  test("a person who only sees the board can't have its widget changed, and a routine's run changes none", async () => {
    let widgetId = "";
    const results = await setupAgent((req) =>
      JSON.stringify(req.messages).includes("assuma") || isRoutineRun(req)
        ? [{ name: "edit_widget", input: { widget_id: widgetId, take_over: true } }]
        : [],
    );
    const theo = await otherAgent();
    const nina = await addMember(f.db, f.org.id, "member", "nina");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: nina.id });
    const { board, widget } = await boardWithWidget(theo.id);
    widgetId = widget.id;
    const [boardRow] = await f.db.select().from(schema.dashboards).where(eq(schema.dashboards.id, board.id));
    if (!boardRow) throw new Error("no board");
    await setDashboardAudience(dash(), boardRow, "workspace", []);
    await ask("assuma o widget de assinaturas", nina.id);
    expect(results.at(-1)).toContain("can't change widgets");
    const routine = await channelRoutine(f, { prompt: "Assuma o widget de assinaturas." });
    await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
    await drainOutbox(f.db, f.handlers);
    expect(results.at(-1)).toContain("a routine's or background run changes no one's widget");
    const [row] = await widgets();
    expect(row?.agentId).toBe(theo.id);
  });
});
