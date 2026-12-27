import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { eq, like, schema } from "@agenteschat/db";
import { LOCALES } from "@agenteschat/i18n/locale";
import type { ModelRequest } from "@agenteschat/providers";
import {
  claimLink,
  confirmLink,
  createIssue,
  createSurfaceViewToolSource,
  DESKTOP_SCOPE,
  drainOutbox,
  grantScopes,
  insertMessage,
  listSurfaceDeliveries,
  lodiFor,
  markViewControl,
  mintLinkCode,
  openPersonAgentDm,
  openSurfaceView,
  postFromSurface,
  postPersonMessage,
  pruneSurfaceRows,
  removeLink,
  removeMember,
  SEND_VIEW_LINK_TOOL,
  setIssueAudience,
  setSurface,
  settleLinkedPull,
  surfaceViewInfo,
  surfaceViewSession,
  updateIssue,
  VIEW_CONTROL_MS,
  VIEW_LINK_MS,
  VIEW_SESSIONS_PER_LINK,
  viewBoard,
  viewLinksOf,
  viewTask,
  viewTitle,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

const { verifications, surfaceDeliveries, agentRuns, agentRunSteps, messages } = schema;

const SENDER = "sender-5005";
const SURFACE = { id: "example chat", name: "Example Chat", openUrl: "https://chat.example.com/open?text={text}" };

let f: Fixture;
afterEach(async () => {
  setSurface(null);
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** What the model answers: `ask` names the view the person's words ask for. */
const reply = (ask: Record<string, unknown>) => (req: ModelRequest) => {
  const last = JSON.stringify(req.messages.at(-1)?.content);
  if (last.includes("tool_result")) return { chunks: ["Aqui está."] };
  if (last.includes("mostra")) return { chunks: [], toolUses: [{ name: SEND_VIEW_LINK_TOOL, input: ask }] };
  return { chunks: ["ok"] };
};

async function start(ask: Record<string, unknown> = { view: "board" }, options: Parameters<typeof setup>[0] = {}) {
  f = await setup({ rightHand: true, toolSources: [createSurfaceViewToolSource()], reply: reply(ask), ...options });
  setSurface({ ...SURFACE, only: null });
}

async function link(userId = f.owner.id, externalId = SENDER) {
  const { code } = await mintLinkCode(f.db, userId, f.org.id);
  const claimed = await claimLink({ db: f.db }, { externalId, display: "+1 555 0100", profileName: null, code });
  await confirmLink({ db: f.db }, userId, claimed.link.id);
  await f.db.delete(surfaceDeliveries);
  return claimed.link.id;
}

const fromSurface = (text: string, inboundId: string, externalId = SENDER) =>
  postFromSurface(
    {
      db: f.db,
      pubsub: f.pubsub,
      judge: f.context.judge,
      artifacts: f.artifactDeps,
      voice: null,
      rateLimiter: createMemoryRateLimiter(),
    },
    { externalId, inboundId, text, files: [] },
  );

const list = () => listSurfaceDeliveries({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps }, 10);
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code ?? "error",
  );
const tokenOf = (url: string) => url.split("#t=")[1] ?? "";
const toolResults = async () =>
  (await f.db.select().from(agentRunSteps))
    .filter((s) => s.kind === "tool_result" && s.data.name === SEND_VIEW_LINK_TOOL)
    .map((s) => s.data as { content: string; isError: boolean });

/** A surface turn that asks for the view, drained: the links its delivery carries. */
async function asked(inboundId = "in-1") {
  await fromSurface("mostra aí", inboundId);
  await drainOutbox(f.db, f.handlers);
  const [delivery] = await list();
  return delivery?.views ?? [];
}

describe("asking for a view", () => {
  test("on a surface turn the reply's delivery carries the link, and the model never reads one", async () => {
    await start();
    await link();
    const views = await asked();
    expect(views.map((v) => [v.kind, v.title])).toEqual([["board", "Tarefas"]]);
    expect(views[0]?.url).toMatch(/^http:\/\/localhost:3000\/v\/board#t=[A-Za-z0-9_-]{40,}$/);
    const [result] = await toolResults();
    expect(result?.isError).toBe(false);
    expect(result?.content).not.toContain("http");
    expect(result?.content).not.toContain("#t=");
    // Only its hash is kept.
    const rows = await f.db.select().from(verifications).where(like(verifications.identifier, "surface-view:%"));
    expect(rows.every((r) => !r.value.includes(tokenOf(views[0]?.url ?? "x")))).toBe(true);
  });

  test("each listing mints its own links, each one working", async () => {
    await start();
    await link();
    const [first] = await asked();
    const [second] = (await list())[0]?.views ?? [];
    expect(first?.url).not.toBe(second?.url);
    expect(await codeOf(openSurfaceView(f.db, tokenOf(first?.url ?? "")))).toBe("ok");
    expect(await codeOf(openSurfaceView(f.db, tokenOf(second?.url ?? "")))).toBe("ok");
  });

  test("typed in the app, the tool sends nothing and says so", async () => {
    await start();
    await link();
    const lodi = await lodiFor(f.db, f.org.id);
    if (!lodi) throw new Error("no right hand");
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, lodi.id);
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, { body: "mostra aí" });
    await drainOutbox(f.db, f.handlers);
    const [result] = await toolResults();
    expect(result?.isError).toBe(true);
    expect(await list()).toEqual([]);
  });

  test("a run another member started gets no link, though the DM is on the surface: its post stays in the app", async () => {
    await start();
    await link();
    const lodi = await lodiFor(f.db, f.org.id);
    if (!lodi) throw new Error("no right hand");
    const bea = await addMember(f.db, f.org.id, "member", "bea");
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, lodi.id);
    // The person's own word on the surface comes first, so it steers no run started after it.
    await fromSurface("bom dia", "in-own");
    const asked = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: bea.id },
      body: "mostra o quadro",
      createdAt: new Date(Date.now() - 60_000),
    });
    const [run] = await f.db
      .insert(agentRuns)
      .values({
        orgId: f.org.id,
        agentId: lodi.id,
        channelId: dm.id,
        threadRootId: asked.id,
        triggerMessageId: asked.id,
        trigger: "dm",
        hop: 1,
        status: "running",
      })
      .returning();
    if (!run) throw new Error("no run");
    const ctx = { db: f.db, orgId: f.org.id, agentId: lodi.id, runId: run.id, channelId: dm.id } as never;
    const [tool] = await createSurfaceViewToolSource().tools(ctx);
    const out = await tool?.execute({ view: "board" }, ctx);
    expect(out?.isError).toBe(true);
    expect(out?.content).toContain("Nobody reads this conversation on an outside chat");
  });

  test("only the right hand has the tool, and only where a surface is on", async () => {
    await start();
    const source = createSurfaceViewToolSource();
    const lodi = await lodiFor(f.db, f.org.id);
    const ctx = (agentId: string) => ({ db: f.db, orgId: f.org.id, agentId, runId: "run" }) as never;
    expect((await source.tools(ctx(lodi?.id ?? ""))).map((t) => t.name)).toEqual([SEND_VIEW_LINK_TOOL]);
    expect(await source.tools(ctx(f.agent.id))).toEqual([]);
    setSurface(null);
    expect(await source.tools(ctx(lodi?.id ?? ""))).toEqual([]);
  });

  test("a link is minted only for the link the turn came on: another sender's delivery gets none", async () => {
    await start();
    const mine = await link();
    await asked();
    const [reply] = await f.db.select().from(messages).where(eq(messages.body, "Aqui está."));
    if (!reply) throw new Error("no reply");
    const person = { id: mine, userId: f.owner.id };
    expect(await viewLinksOf(f.db, f.org.id, reply, person, "en")).toHaveLength(1);
    expect(await viewLinksOf(f.db, f.org.id, reply, { ...person, id: crypto.randomUUID() }, "en")).toEqual([]);
    const bea = await addMember(f.db, f.org.id, "member", "bea");
    expect(await viewLinksOf(f.db, f.org.id, reply, { id: mine, userId: bea.id }, "en")).toEqual([]);
  });

  test("a line the surface never got takes no link with it: the reply that goes out after it has them", async () => {
    await start();
    const mine = await link();
    await asked();
    const [reply] = await f.db.select().from(messages).where(eq(messages.body, "Aqui está."));
    const steps = await f.db.select().from(agentRunSteps);
    const posted = steps.find((s) => s.kind === "message" && s.data.messageId === reply?.id);
    if (!reply || !posted) throw new Error("no reply");
    await f.db
      .update(agentRunSteps)
      .set({ seq: posted.seq + 1000 })
      .where(eq(agentRunSteps.id, posted.id));
    const between = (messageId: string, seq: number) =>
      f.db.insert(agentRunSteps).values({
        orgId: f.org.id,
        runId: posted.runId,
        seq,
        kind: "message",
        data: { messageId },
      });
    const links = () => viewLinksOf(f.db, f.org.id, reply, { id: mine, userId: f.owner.id }, "en");
    await between(crypto.randomUUID(), posted.seq + 500);
    expect(await links()).toHaveLength(1);

    const sent = crypto.randomUUID();
    await f.db.insert(surfaceDeliveries).values({ orgId: f.org.id, linkId: mine, kind: "reply", messageId: sent });
    await between(sent, posted.seq + 501);
    expect(await links()).toEqual([]);
  });

  test("the same reply in the app carries the view by kind and id, never a link, and the model writes for both", async () => {
    await start();
    await link();
    await asked();
    const [reply] = await f.db.select().from(messages).where(eq(messages.body, "Aqui está."));
    expect(reply?.meta.views).toEqual([{ kind: "board", id: f.org.id }]);
    expect(JSON.stringify(reply?.meta)).not.toContain("#t=");
    const content = (await toolResults())[0]?.content ?? "";
    expect(content).toContain("reads right in both places");
    // How long the link works is the result sentence's to say: the note never contradicts it.
    expect(content.split("reads right in both places")[1]).not.toMatch(/how long|lasts/);
  });

  test("the app's reply shows the same pages the outside chat sends: each once, no more than it carries", async () => {
    const asks = [
      { view: "board" },
      { view: "task", task: 1 },
      { view: "board" },
      { view: "task", task: 2 },
      { view: "task", task: 3 },
    ];
    await start(
      {},
      {
        reply: (req: ModelRequest) => {
          const last = JSON.stringify(req.messages.at(-1)?.content);
          if (last.includes("tool_result")) return { chunks: ["Aqui está."] };
          if (!last.includes("mostra")) return { chunks: ["ok"] };
          return { chunks: [], toolUses: asks.map((input) => ({ name: SEND_VIEW_LINK_TOOL, input })) };
        },
      },
    );
    await link();
    const tasks = [];
    for (const title of ["Relatório", "Campanha", "Orçamento"])
      tasks.push(
        await createIssue({ db: f.db, pubsub: f.pubsub }, { type: "person", userId: f.owner.id }, f.org.id, { title }),
      );
    const sent = await asked();
    const [reply] = await f.db.select().from(messages).where(eq(messages.body, "Aqui está."));
    expect(reply?.meta.views).toEqual([
      { kind: "board", id: f.org.id },
      { kind: "task", id: tasks[0]?.id, number: 1 },
      { kind: "task", id: tasks[1]?.id, number: 2 },
    ]);
    expect(sent.map((v) => v.kind)).toEqual(["board", "task", "task"]);
  });

  test("a task goes on the app's reply with its number, the way the app opens it", async () => {
    await start({ view: "task", task: 1 });
    await link();
    const task = await createIssue({ db: f.db, pubsub: f.pubsub }, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Relatório",
    });
    await asked();
    const [reply] = await f.db.select().from(messages).where(eq(messages.body, "Aqui está."));
    expect(reply?.meta.views).toEqual([{ kind: "task", id: task.id, number: 1 }]);
  });

  test("a view refused to the model leaves no button on the app's reply", async () => {
    await start({ view: "task", task: 99 });
    await link();
    await asked();
    const [reply] = await f.db.select().from(messages).where(eq(messages.body, "Aqui está."));
    expect(reply?.meta.views).toBeUndefined();
  });

  test("a task the person can't see is refused to the model, and no link goes out", async () => {
    await start({ view: "task", task: 99 });
    await link();
    expect(await asked()).toEqual([]);
    expect((await toolResults())[0]).toMatchObject({ isError: true, content: "They see no task #99." });
  });
});

describe("opening a link", () => {
  test("a board's link opens again and again for 48 hours, each open a session of its own that ends with it", async () => {
    await start();
    await link();
    const [view] = await asked();
    const token = tokenOf(view?.url ?? "");
    const [row] = await f.db.select().from(verifications).where(like(verifications.identifier, "surface-view:%"));
    const sentFor = (row?.expiresAt.getTime() ?? 0) - Date.now();
    expect(sentFor).toBeLessThanOrEqual(VIEW_LINK_MS.board ?? 0);
    expect(sentFor).toBeGreaterThan((VIEW_LINK_MS.board ?? 0) - 5_000);
    const opened = await openSurfaceView(f.db, token);
    expect(opened.view).toMatchObject({
      kind: "board",
      control: false,
      orgId: f.org.id,
      orgName: "Acme",
      title: "Tarefas",
      locale: "pt-BR",
      surface: "Example Chat",
    });
    expect(Date.parse(opened.view.expiresAt)).toBe(row?.expiresAt.getTime() ?? 0);
    const again = await openSurfaceView(f.db, token);
    expect(again.session).not.toBe(opened.session);
    expect((await surfaceViewInfo(f.db, opened.session)).kind).toBe("board");
    expect(await codeOf(openSurfaceView(f.db, "x".repeat(43)))).toBe("view.gone");
    // The token is no session: only what the trade answered reads the page.
    expect(await codeOf(surfaceViewInfo(f.db, token))).toBe("view.gone");
    setSystemTime(new Date(Date.now() + 47 * 60 * 60_000));
    try {
      expect(await codeOf(openSurfaceView(f.db, token))).toBe("ok");
      setSystemTime(new Date(Date.now() + 2 * 60 * 60_000));
      expect(await codeOf(openSurfaceView(f.db, token))).toBe("view.gone");
      expect(await codeOf(surfaceViewSession(f.db, opened.session))).toBe("view.gone");
    } finally {
      setSystemTime();
    }
  });

  test("a link keeps so many pages open at once: one more open ends its oldest, and its last opens stay on its row", async () => {
    await start();
    await link();
    const [view] = await asked();
    const token = tokenOf(view?.url ?? "");
    const sessions: string[] = [];
    for (let i = 0; i <= VIEW_SESSIONS_PER_LINK; i++) sessions.push((await openSurfaceView(f.db, token)).session);
    expect(await codeOf(surfaceViewSession(f.db, sessions[0] ?? ""))).toBe("view.gone");
    for (const session of sessions.slice(1)) expect(await codeOf(surfaceViewSession(f.db, session))).toBe("ok");
    const live = await f.db
      .select()
      .from(verifications)
      .where(like(verifications.identifier, "surface-view-session:%"));
    expect(live).toHaveLength(VIEW_SESSIONS_PER_LINK);
    const rows = await f.db.select().from(verifications).where(like(verifications.identifier, "surface-view:%"));
    expect(rows).toHaveLength(1);
    const [row] = rows;
    const record = JSON.parse(row?.value ?? "{}") as { opened: { at: string; session: string }[]; opens: number };
    expect(record.opens).toBe(VIEW_SESSIONS_PER_LINK + 1);
    expect(record.opened.map((o) => o.session).sort()).toEqual(live.map((s) => s.id).sort());
    expect(record.opened.every((o) => Math.abs(Date.parse(o.at) - Date.now()) < 60_000)).toBe(true);
    // What the row keeps of its opens never reaches a session's grant.
    expect(live.every((s) => !s.value.includes("opened"))).toBe(true);
  });

  test("the daily pruning drops what ran out, never a link that still opens", async () => {
    await start();
    await link();
    const [view] = await asked();
    await list();
    const links = () => f.db.select().from(verifications).where(like(verifications.identifier, "surface-view%"));
    expect(await links()).toHaveLength(2);
    expect(await pruneSurfaceRows(f.db)).toBe(0);
    await openSurfaceView(f.db, tokenOf(view?.url ?? ""));
    await f.db
      .update(verifications)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(like(verifications.identifier, "surface-view:%"));
    expect(await pruneSurfaceRows(f.db)).toBe(2);
    // The opened page's session stays until its own time.
    expect(await links()).toHaveLength(1);
  });

  test("a link past its time ran out", async () => {
    await start();
    await link();
    const [view] = await asked();
    await f.db
      .update(verifications)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(like(verifications.identifier, "surface-view:%"));
    expect(await codeOf(openSurfaceView(f.db, tokenOf(view?.url ?? "")))).toBe("view.gone");
  });

  test("an opened page ends when its time is up", async () => {
    await start();
    await link();
    const [view] = await asked();
    const { session } = await openSurfaceView(f.db, tokenOf(view?.url ?? ""));
    await f.db
      .update(verifications)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(like(verifications.identifier, "surface-view-session:%"));
    expect(await codeOf(surfaceViewSession(f.db, session))).toBe("view.gone");
  });

  test("it ends at once with the link, with the membership, and with the surface", async () => {
    await start();
    const bea = await addMember(f.db, f.org.id, "member", "bea");
    await link(bea.id, "sender-bea");
    await fromSurface("mostra aí", "in-1", "sender-bea");
    await drainOutbox(f.db, f.handlers);
    const views = (await list())[0]?.views ?? [];
    const open = async () => (await openSurfaceView(f.db, tokenOf(views[0]?.url ?? ""))).session;
    const session = await open();
    expect(await codeOf(surfaceViewSession(f.db, session))).toBe("ok");
    setSurface(null);
    expect(await codeOf(surfaceViewSession(f.db, session))).toBe("view.gone");
    setSurface({ ...SURFACE, only: ["someone@example.com"] });
    expect(await codeOf(surfaceViewSession(f.db, session))).toBe("view.gone");
    setSurface({ ...SURFACE, only: null });
    expect(await codeOf(surfaceViewSession(f.db, session))).toBe("ok");
    const standing = (state: "suspended" | "active") =>
      f.db.update(schema.organizations).set({ standing: state }).where(eq(schema.organizations.id, f.org.id));
    await standing("suspended");
    expect(await codeOf(surfaceViewSession(f.db, session))).toBe("view.gone");
    await standing("active");
    await removeMember(f.db, f.owner.id, f.org.id, bea.id);
    expect(await codeOf(surfaceViewSession(f.db, session))).toBe("view.gone");
    // The link itself, though within its 48 hours, opens nothing more.
    expect(await codeOf(open())).toBe("view.gone");
  });

  test("unlinking ends the page, and a link not yet opened with it", async () => {
    await start();
    const mine = await link();
    const [first] = await asked();
    const [second] = (await list())[0]?.views ?? [];
    const { session } = await openSurfaceView(f.db, tokenOf(first?.url ?? ""));
    await removeLink({ db: f.db }, f.owner.id, mine);
    expect(await codeOf(surfaceViewSession(f.db, session))).toBe("view.gone");
    expect(await codeOf(openSurfaceView(f.db, tokenOf(first?.url ?? "")))).toBe("view.gone");
    expect(await codeOf(openSurfaceView(f.db, tokenOf(second?.url ?? "")))).toBe("view.gone");
  });
});

describe("what a page reads", () => {
  const person = (userId: string) => ({ type: "person" as const, userId });

  test("the board shows what the person sees in the app, and a board's page opens any of those tasks", async () => {
    await start();
    const bea = await addMember(f.db, f.org.id, "member", "bea");
    await link(bea.id, "sender-bea");
    const deps = { db: f.db, pubsub: f.pubsub };
    const open = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Relatório de vendas" });
    const hidden = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Só da Ana" });
    await setIssueAudience(deps, person(f.owner.id), f.org.id, hidden.id, { mode: "people", userIds: [f.owner.id] });
    await fromSurface("mostra aí", "in-1", "sender-bea");
    await drainOutbox(f.db, f.handlers);
    const [view] = (await list())[0]?.views ?? [];
    const session = await surfaceViewSession(f.db, (await openSurfaceView(f.db, tokenOf(view?.url ?? ""))).session);

    const board = await viewBoard(f.db, session);
    expect(board.tasks.map((t) => t.title)).toEqual(["Relatório de vendas"]);
    expect(board.columns.map((c) => c.stage)).toEqual(["todo", "in_progress", "in_review", "done", "canceled"]);
    expect((await viewTask(f.db, session, open.id)).title).toBe("Relatório de vendas");
    await expect(viewTask(f.db, session, hidden.id)).rejects.toThrow("Issue not found");
  });

  test("a task's page reads its own task alone, and ends when the person stops seeing it", async () => {
    await start({ view: "task", task: 1 });
    const bea = await addMember(f.db, f.org.id, "member", "bea");
    await link(bea.id, "sender-bea");
    const deps = { db: f.db, pubsub: f.pubsub };
    const one = await createIssue(deps, person(f.owner.id), f.org.id, {
      title: "Relatório de vendas",
      description: "Fechar o mês.",
      criteria: ["Números conferidos"],
    });
    const other = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Outra" });
    await fromSurface("mostra aí", "in-1", "sender-bea");
    await drainOutbox(f.db, f.handlers);
    const [view] = (await list())[0]?.views ?? [];
    expect([view?.kind, view?.title]).toEqual(["task", "#1 Relatório de vendas"]);
    const { session: secret } = await openSurfaceView(f.db, tokenOf(view?.url ?? ""));
    const session = await surfaceViewSession(f.db, secret);

    // Merged by a GitHub account that is nobody's here: its name, not the person's who linked it.
    const url = "https://github.com/acme/app/pull/7";
    await updateIssue(deps, person(f.owner.id), f.org.id, one.id, { addPullRequest: { number: 7, url } });
    await settleLinkedPull(deps, f.org.id, { url, state: "merged" }, { actor: null, login: "octocat" });

    const task = await viewTask(f.db, session, one.id);
    expect(task.activity.at(-1)?.author).toMatchObject({ type: "person", name: "octocat" });
    expect(task).toMatchObject({
      number: 1,
      status: "in_review",
      description: "Fechar o mês.",
      criteria: [{ text: "Números conferidos", done: false }],
    });
    expect(task.activity.length).toBeGreaterThan(0);
    expect(await codeOf(viewTask(f.db, session, other.id))).toBe("view.not_allowed");
    expect(await codeOf(viewBoard(f.db, session))).toBe("view.not_allowed");
    expect(await codeOf(markViewControl(f.db, secret))).toBe("view.not_allowed");

    await setIssueAudience(deps, person(f.owner.id), f.org.id, one.id, { mode: "people", userIds: [f.owner.id] });
    expect(await codeOf(surfaceViewSession(f.db, secret))).toBe("view.gone");
  });
});

describe("an agent's screen", () => {
  /** `@dev` on a computer the owner paired, with a desktop. */
  async function withScreen() {
    const machine = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "Box" });
    await f.db.update(schema.agents).set({ machineId: machine.machineId }).where(eq(schema.agents.id, f.agent.id));
    await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: DESKTOP_SCOPE }]);
  }

  test("the page is the agent's, its link opens again within 30 minutes, and taking control closes it sooner", async () => {
    await start({ view: "screen", agent: "@dev" }, { machines: true });
    await withScreen();
    await link();
    const [view] = await asked();
    expect([view?.kind, view?.title]).toEqual(["screen", "Tela de Dev"]);
    expect(view?.url).toMatch(/\/v\/screen#t=/);
    const token = tokenOf(view?.url ?? "");
    const [row] = await f.db.select().from(verifications).where(like(verifications.identifier, "surface-view:%"));
    const lasts = (row?.expiresAt.getTime() ?? 0) - Date.now();
    expect(VIEW_LINK_MS.screen).toBe(30 * 60_000);
    expect(lasts).toBeLessThanOrEqual(VIEW_LINK_MS.screen);
    expect(lasts).toBeGreaterThan(VIEW_LINK_MS.screen - 5_000);
    const opened = await openSurfaceView(f.db, token);
    expect(opened.view).toMatchObject({ kind: "screen", agentId: f.agent.id, agentName: "Dev", control: false });
    expect(Date.parse(opened.view.expiresAt)).toBe(row?.expiresAt.getTime() ?? 0);
    // A reload, another tab or another phone opens it again while it lasts.
    const again = await openSurfaceView(f.db, token);
    expect(again.session).not.toBe(opened.session);
    expect(await codeOf(surfaceViewSession(f.db, opened.session))).toBe("ok");

    const taken = await markViewControl(f.db, opened.session);
    expect(taken.control).toBe(true);
    expect(Date.parse(taken.expiresAt) - Date.now()).toBeLessThanOrEqual(VIEW_CONTROL_MS);
    expect((await surfaceViewSession(f.db, opened.session)).control).toBe(true);
    // Never later than it would have closed: a second take leaves the time as it is.
    expect(Date.parse((await markViewControl(f.db, opened.session)).expiresAt)).toBeLessThanOrEqual(
      Date.parse(taken.expiresAt),
    );
  });

  test("a person who may not watch the agent's screen gets no link, and one who lost it loses the page", async () => {
    await start({ view: "screen", agent: "@dev" }, { machines: true });
    await withScreen();
    const bea = await addMember(f.db, f.org.id, "member", "bea");
    await link(bea.id, "sender-bea");
    await fromSurface("mostra aí", "in-1", "sender-bea");
    await drainOutbox(f.db, f.handlers);
    expect((await list())[0]?.views).toEqual([]);
    expect((await toolResults())[0]?.isError).toBe(true);

    // Made the agent's owner, the screen is hers to watch, until the agent goes back to someone else.
    const owned = (userId: string) =>
      f.db.update(schema.agents).set({ ownerUserId: userId }).where(eq(schema.agents.id, f.agent.id));
    await owned(bea.id);
    await fromSurface("mostra aí", "in-2", "sender-bea");
    await drainOutbox(f.db, f.handlers);
    const view = (await list()).flatMap((d) => d.views)[0];
    const { session } = await openSurfaceView(f.db, tokenOf(view?.url ?? ""));
    expect(await codeOf(surfaceViewSession(f.db, session))).toBe("ok");
    await owned(f.owner.id);
    expect(await codeOf(surfaceViewSession(f.db, session))).toBe("view.gone");
  });
});

test("the view's name is written in each of the 14 languages", () => {
  expect(LOCALES).toHaveLength(14);
  const titles = LOCALES.map((l) => viewTitle(l.code, { kind: "screen", agentId: "a", name: "Ada" }));
  for (const title of titles) {
    expect(title).toContain("Ada");
    expect(title).not.toContain("{{");
    expect(title).not.toContain("surface.view");
  }
  expect(new Set(LOCALES.map((l) => viewTitle(l.code, { kind: "board" }))).size).toBeGreaterThan(10);
  expect(viewTitle("en", { kind: "task", number: 7, title: "Ship it" })).toBe("#7 Ship it");
  const secrets = LOCALES.map((l) => viewTitle(l.code, { kind: "secret", title: "OpenAI", requestId: null }));
  for (const title of secrets) {
    expect(title).toContain("OpenAI");
    expect(title).not.toContain("{{");
  }
  expect(new Set(secrets).size).toBe(14);
});
