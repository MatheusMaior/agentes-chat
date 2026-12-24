import { afterEach, describe, expect, test } from "bun:test";
import type { PubSub } from "@agenteschat/adapters";
import { type Database, eq, schema } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import type { FakeReply } from "@agenteschat/providers/testing";
import {
  createDashboard,
  createDashboardToolSource,
  createWidget,
  type DashboardDeps,
  drainOutbox,
  getWidget,
  insertWidget,
  postPersonMessage,
  pressWidget,
  refreshWidgetNow,
  setDashboardAudience,
  updateWidget,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/** ADR 0324: a widget's look, the custom kind's data that people press, and who chooses what. */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

type Call = { name: string; input: Record<string, unknown> };

/**
 * A fixture whose agent calls `calls` in a conversation's run and `widget` in a widget's refresh run, once each, and
 * then says it is done; `results` gets each tool result it read.
 */
async function setupAgent(
  options: { calls?: (req: ModelRequest) => Call[]; widget?: (req: ModelRequest) => Call[] } = {},
  results: string[] = [],
) {
  const deps = { db: undefined as unknown as Database, pubsub: undefined as unknown as PubSub } as DashboardDeps;
  const source = createDashboardToolSource(deps);
  f = await setup({
    toolSources: [source],
    reply: (req): FakeReply => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) {
        results.push(last);
        return { chunks: ["Pronto."] };
      }
      const refresh = (req.tools ?? []).some((t) => t.name === "update_widget");
      const toolUses = (refresh ? options.widget : options.calls)?.(req) ?? [];
      return toolUses.length > 0 ? { chunks: [], toolUses } : { chunks: ["Pronto."] };
    },
  });
  deps.db = f.db;
  deps.pubsub = f.pubsub;
  return results;
}

const dash = (): DashboardDeps => ({ db: f.db, pubsub: f.pubsub, context: f.context });

async function board(audience: "private" | "workspace" = "private") {
  const b = await createDashboard(dash(), f.owner.id, f.org.id, {
    title: "Time",
    audience: "private",
    editPolicy: "owner",
  });
  if (audience === "workspace") await setDashboardAudience(dash(), await boardRow(b.id), "workspace", []);
  return b;
}

async function boardRow(id: string) {
  const [row] = await f.db.select().from(schema.dashboards).where(eq(schema.dashboards.id, id));
  if (!row) throw new Error("no board");
  return row;
}

async function widgetRow(id: string) {
  const [row] = await f.db.select().from(schema.dashboardWidgets).where(eq(schema.dashboardWidgets.id, id));
  if (!row) throw new Error("no widget");
  return row;
}

async function ask(body: string) {
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: `@dev ${body}` });
  await drainOutbox(f.db, f.handlers);
}

/** Days without an incident: a number its button resets, the record in a caption. */
const DAYS = {
  kind: "custom",
  parts: [
    { type: "number", key: "days", unit: "dias" },
    { type: "caption", text: "Recorde: {record} dias" },
  ],
  buttons: [{ label: "Zerar", action: { set: { days: 0 } } }],
  data: { days: 12, record: 41 },
};

/** A custom widget that already shows its data, on `dashboardId`. */
function customWidget(dashboardId: string, spec: Record<string, unknown> = DAYS) {
  return insertWidget(dash(), {
    orgId: f.org.id,
    dashboardId,
    agentId: f.agent.id,
    title: "Sem incidentes",
    prompt: "Dias sem incidente no Sentry.",
    format: "custom",
    schedule: "manual",
    spec: spec as never,
    createdByUserId: f.owner.id,
  });
}

describe("a person's look", () => {
  test("stays the widget's: set, cleared to the standard one, never a colour off the palette", async () => {
    await setupAgent();
    const b = await board();
    const w = await customWidget(b.id);
    expect((await getWidget(dash(), f.owner.id, f.org.id, w.id)).look).toBeNull();

    const sea = await updateWidget(dash(), f.owner.id, f.org.id, w.id, {
      look: { ground: "sea", voice: "display" } as never,
    });
    expect(sea.look).toEqual({ ground: "sea", voice: "display", texture: "plain" });
    expect(await widgetRow(w.id)).toMatchObject({ lookSetByUser: true });

    await expect(
      updateWidget(dash(), f.owner.id, f.org.id, w.id, { look: { ground: "#ff00aa" } as never }),
    ).rejects.toMatchObject({ code: "widget.invalid_look" });

    const score = { ground: "lime", voice: "display", texture: "plain", layout: "score" } as const;
    await updateWidget(dash(), f.owner.id, f.org.id, w.id, { look: score });
    expect((await getWidget(dash(), f.owner.id, f.org.id, w.id)).look).toEqual(score);
    await expect(
      updateWidget(dash(), f.owner.id, f.org.id, w.id, { look: { ...score, layout: "invalid" } as never }),
    ).rejects.toMatchObject({ code: "widget.invalid_look" });
    expect((await getWidget(dash(), f.owner.id, f.org.id, w.id)).look).toEqual(score);

    // The standard look is a choice too: its agent never puts one back.
    const plain = await updateWidget(dash(), f.owner.id, f.org.id, w.id, { look: null });
    expect(plain.look).toBeNull();
    expect(await widgetRow(w.id)).toMatchObject({ look: null, lookSetByUser: true });
  });
});

describe("the agent's look", () => {
  test("create_widget makes a custom widget with its look; read_widget says it; a look off the palette is refused", async () => {
    let made = "";
    const results = await setupAgent({
      calls: (req) => {
        // What was just asked: the run's last message.
        const said = JSON.stringify(req.messages.at(-1)?.content);
        if (said.includes("mostra")) return [{ name: "read_widget", input: { widget_id: made } }];
        if (said.includes("vermelho")) {
          return [
            {
              name: "create_widget",
              input: { title: "Outro", prompt: "x", schedule: "manual", data: DAYS, look: { ground: "red" } },
            },
          ];
        }
        if (said.includes("contador")) {
          return [
            {
              name: "create_widget",
              input: {
                title: "Sem incidentes",
                prompt: "Dias sem incidente no Sentry",
                kind: "custom",
                schedule: "day",
                data: DAYS,
                look: { ground: "night", voice: "dots", texture: "dots" },
              },
            },
          ];
        }
        return [];
      },
    });
    await ask("faz um contador de dias sem incidente");
    const [row] = await f.db.select().from(schema.dashboardWidgets);
    made = row?.id ?? "";
    expect(row).toMatchObject({
      kind: "custom",
      format: "custom",
      status: "ok",
      look: { ground: "night", voice: "dots", texture: "dots" },
      lookSetByUser: false,
    });
    expect(results[0]).toContain("Added widget");
    // Its reply draws it (ADR 0324 §6): its ids, the apps read it for whoever sees its board, and the size it was made
    // at, the room its reply holds while it loads.
    const replies = await f.db.select().from(schema.messages).where(eq(schema.messages.authorType, "agent"));
    expect(replies.map((m) => (m.meta as { widgets?: unknown }).widgets).filter(Boolean)).toEqual([
      [{ id: made, dashboardId: row?.dashboardId, w: row?.w, h: row?.h }],
    ]);
    expect([row?.w, row?.h]).toEqual([4, 2]);

    await ask("me mostra o widget");
    expect(results[1]).toContain("Kind: custom. Look: night ground, dots voice, dots texture.");

    // Only the palette's words: the tool's schema refuses any other.
    await ask("e um vermelho");
    expect(results[2]).toContain('must be one of \\"paper\\"');
    expect(await f.db.select().from(schema.dashboardWidgets)).toHaveLength(1);
  });

  test("update_widget gives a look on a first build, never over a person's, and keeps what people pressed", async () => {
    let send: Record<string, unknown> = {};
    const briefs: string[] = [];
    await setupAgent({
      widget: (req) => {
        briefs.push(systemText(req.system ?? ""));
        return [{ name: "update_widget", input: { summary: "Atualizado", title: "Sem incidentes", ...send } }];
      },
    });
    const b = await board();
    send = { data: DAYS, look: { ground: "clay" } };
    const w = await createWidget(dash(), f.owner.id, f.org.id, b.id, {
      agentId: f.agent.id,
      prompt: "Dias sem incidente",
      format: "custom",
      schedule: "manual",
    });
    await drainOutbox(f.db, f.handlers);
    expect(briefs[0]).toContain("You may give it one now");
    expect(briefs[0]).toContain("- custom (its own parts");
    expect(await widgetRow(w.id)).toMatchObject({
      status: "ok",
      look: { ground: "clay", voice: "sans", texture: "plain" },
    });

    // Someone resets the count; the next refresh leaves `days` out and gives a new record: both stay.
    await pressWidget(dash(), f.owner.id, f.org.id, w.id, { button: 0 });
    send = { data: { ...DAYS, data: { record: 42 } }, look: { ground: "sun" } };
    await refreshWidgetNow(dash(), f.owner.id, f.org.id, w.id);
    await drainOutbox(f.db, f.handlers);
    expect(briefs[1]).toContain("Don't send `look`");
    expect(briefs[1]).toContain("ana pressed «Zerar»");
    expect(briefs[1]).toContain("leave them out of `data`");
    const after = await widgetRow(w.id);
    expect(after.spec).toMatchObject({ data: { days: 0, record: 42 } });
    // A plain refresh doesn't restyle it.
    expect(after.look).toMatchObject({ ground: "clay" });

    // A person's look stays, even on a change request.
    await updateWidget(dash(), f.owner.id, f.org.id, w.id, { look: { ground: "leaf" } as never });
    expect((await widgetRow(w.id)).look).toMatchObject({ ground: "leaf" });
  });
});

describe("a press", () => {
  test("whoever sees the board presses; it changes only the widget's data and is kept with who pressed", async () => {
    await setupAgent();
    const b = await board("workspace");
    const w = await customWidget(b.id);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const seen: unknown[] = [];
    await f.pubsub.subscribe(`org:${f.org.id}`, (e) => seen.push(e));

    // Bia only sees the board: she can't edit it, and still presses.
    const view = await pressWidget(dash(), bia.id, f.org.id, w.id, { button: 0 });
    expect(view.spec).toMatchObject({ kind: "custom", data: { days: 0, record: 41 } });
    await expect(updateWidget(dash(), bia.id, f.org.id, w.id, { look: null })).rejects.toMatchObject({
      code: "dashboard.forbidden",
    });
    const detail = await getWidget(dash(), f.owner.id, f.org.id, w.id);
    expect(detail.history[0]).toMatchObject({
      status: "ok",
      summary: "0 dias · Recorde: 41 dias",
      press: { by: { id: bia.id, name: "bia" }, button: "Zerar" },
    });

    await expect(pressWidget(dash(), bia.id, f.org.id, w.id, { button: 4 })).rejects.toMatchObject({
      code: "widget.press_invalid",
    });
    // A private board's widget isn't Bia's to see.
    const mine = await customWidget((await board()).id);
    await expect(pressWidget(dash(), bia.id, f.org.id, mine.id, { button: 0 })).rejects.toMatchObject({
      code: "widget.not_found",
    });
  });

  test("ticks a checklist and picks a name; a widget with nothing to press says so", async () => {
    await setupAgent();
    const b = await board();
    const lunch = await customWidget(b.id, {
      kind: "custom",
      parts: [
        { type: "word", key: "chosen" },
        { type: "checklist", key: "todo" },
      ],
      buttons: [{ label: "Sortear", action: { pick: "names", into: "chosen" } }],
      data: {
        names: ["Ana", "Bia"],
        chosen: "Ana",
        todo: [
          { text: "Testes", done: false },
          { text: "Changelog", done: true },
        ],
      },
    });
    const picked = await pressWidget(dash(), f.owner.id, f.org.id, lunch.id, { button: 0 });
    expect(picked.spec).toMatchObject({ data: { chosen: "Bia" } });
    const ticked = await pressWidget(dash(), f.owner.id, f.org.id, lunch.id, { check: { key: "todo", index: 0 } });
    expect(ticked.spec).toMatchObject({ data: { todo: [{ text: "Testes", done: true }, { done: true }] } });
    const history = (await getWidget(dash(), f.owner.id, f.org.id, lunch.id)).history;
    expect(history[0]?.press).toMatchObject({ check: "Testes", done: true });

    const kpi = await insertWidget(dash(), {
      orgId: f.org.id,
      dashboardId: b.id,
      agentId: f.agent.id,
      title: "Vendas",
      prompt: "Vendas",
      format: "kpi",
      schedule: "manual",
      spec: { kind: "kpi", value: 1 },
      createdByUserId: f.owner.id,
    });
    await expect(pressWidget(dash(), f.owner.id, f.org.id, kpi.id, { button: 0 })).rejects.toMatchObject({
      code: "widget.press_not_ready",
    });
  });
});
