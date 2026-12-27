import { afterEach, describe, expect, test } from "bun:test";
import { createFakeMillionSend, createFakeVoiceService } from "@agenteschat/adapters";
import { and, eq, isNull, schema } from "@agenteschat/db";
import {
  type ActionServices,
  AGENT_MAIL_DOMAIN_JOB,
  actionsFor,
  addChannelMember,
  createCalendarEvent,
  createChannel,
  createFileArtifact,
  createInviteLink,
  createIssue,
  createRoutine,
  createSetupToolSource,
  createToolGateway,
  createWikiPage,
  decideWorkspaceAction,
  drainOutbox,
  forgetVoiceConfig,
  insertMessage,
  linkRunActions,
  openPersonAgentDm,
  postPersonMessage,
  RIGHT_HAND,
  saveSkill,
  setAgentMailServer,
  type ToolContext,
  undoAgentAction,
  undoMessageActions,
  WORKSPACE_ACTION_TOOL,
  type WorkspaceActionCard,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const lodiOf = async (fx: Fixture) => {
  const [lodi] = await fx.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
  if (!lodi) throw new Error("no right hand");
  return lodi;
};

/** A run of Lodi on what `userId` wrote in their DM with it; `outside`: their message relays outside content. */
async function lodiRun(fx: Fixture, userId: string, body: string, outside = false): Promise<ToolContext> {
  const lodi = await lodiOf(fx);
  const dm = await openPersonAgentDm(fx.db, fx.org.id, userId, lodi.id);
  const trigger = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, userId, fx.org.id, dm.id, { body });
  if (outside)
    await fx.db
      .update(schema.messages)
      .set({ meta: { readOutside: true } })
      .where(eq(schema.messages.id, trigger.id));
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, trigger.id));
  if (!run) throw new Error("no run");
  return {
    db: fx.db,
    orgId: fx.org.id,
    agentId: lodi.id,
    runId: run.id,
    channelId: dm.id,
    threadRootId: run.threadRootId,
    triggerMessageId: trigger.id,
  };
}

const SERVER = { publicUrl: "https://agentes.test" };
async function act(fx: Fixture, ctx: ToolContext, input: Record<string, unknown>, services?: ActionServices) {
  const gateway = createToolGateway({
    sources: [createSetupToolSource({ pubsub: fx.pubsub, server: SERVER, services })],
  });
  const res = await gateway.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name: WORKSPACE_ACTION_TOOL, input });
  if (res.type !== "result") throw new Error(`not a result: ${res.type}`);
  return res.output;
}

/** Lodi's reply to the run, carrying its receipts. */
async function reply(fx: Fixture, ctx: ToolContext) {
  const message = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: ctx.channelId,
    author: { type: "agent", agentId: ctx.agentId, runId: ctx.runId, hop: 0 },
    body: "Pronto.",
  });
  await linkRunActions(fx.db, fx.org.id, ctx.runId, message.id);
  return message.id;
}

async function lastCard(fx: Fixture) {
  const rows = await fx.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.orgId, fx.org.id))
    .orderBy(schema.messages.createdAt);
  const m = rows
    .filter((r) => (r.meta.actionCard as { kind?: string } | undefined)?.kind === "workspace_action")
    .at(-1);
  return m ? { id: m.id, card: m.meta.actionCard as WorkspaceActionCard } : null;
}

const undoAll = async (fx: Fixture, ctx: ToolContext, services?: ActionServices) => {
  const messageId = await reply(fx, ctx);
  const undone = await undoMessageActions(
    { db: fx.db, pubsub: fx.pubsub, services },
    fx.owner.id,
    fx.org.id,
    messageId,
  );
  expect(undone.failed).toEqual([]);
  return messageId;
};

const departments = async (fx: Fixture) =>
  fx.db.select().from(schema.agentGroups).where(eq(schema.agentGroups.orgId, fx.org.id));

describe("departments", () => {
  test("the owner's words make, change and undo a department at once; deleting one is a card", async () => {
    f = await setup({ rightHand: true });
    const lia = await addMember(f.db, f.org.id, "member", "Lia Lead");
    const ctx = await lodiRun(f, f.owner.id, "cria o setor Suporte, liderado pela Lia");
    const made = await act(f, ctx, {
      action: "department",
      input: { op: "create", name: "Suporte", lead: "Lia Lead" },
    });
    expect(made.content).toContain("Done at once, with Undo");
    expect(await departments(f)).toMatchObject([{ name: "Suporte", leadUserId: lia.id }]);
    const changed = await act(f, ctx, {
      action: "department",
      input: { op: "update", department: "suporte", name: "Atendimento", color: "amber" },
    });
    expect(changed.content).toContain("Done at once");
    expect(await departments(f)).toMatchObject([{ name: "Atendimento", color: "amber" }]);
    await undoAll(f, ctx);
    expect(await departments(f)).toEqual([]);

    await act(f, ctx, { action: "department", input: { op: "create", name: "Vendas" } });
    const del = await act(f, ctx, { action: "department", input: { op: "delete", department: "Vendas" } });
    expect(del.content).toContain("Posted a card");
    expect(await departments(f)).toHaveLength(1);
    const posted = await lastCard(f);
    await decideWorkspaceAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, posted?.id ?? "", "apply");
    expect(await departments(f)).toEqual([]);
  });

  test("a name already taken is reused, not made again; two of one name merge on a card", async () => {
    f = await setup({ rightHand: true });
    const ctx = await lodiRun(f, f.owner.id, "cria o setor Financeiro");
    await act(f, ctx, { action: "department", input: { op: "create", name: "Financeiro" } });
    const again = await act(f, ctx, { action: "department", input: { op: "create", name: " financeiro" } });
    expect(again.content).toContain("There is already a department called Financeiro: use it.");
    expect(await departments(f)).toHaveLength(1);
    // Two of one name, as workspaces made before names were unique have them.
    await f.db.insert(schema.agentGroups).values({ orgId: f.org.id, name: "Financeiro", position: 1 });
    await f.db
      .update(schema.channels)
      .set({ groupId: (await departments(f)).find((g) => g.position === 1)?.id })
      .where(eq(schema.channels.id, f.general.id));
    const [first] = (await departments(f)).sort((a, b) => a.position - b.position);
    const card = await act(f, ctx, {
      action: "department",
      input: { op: "merge", department: "Financeiro", into: "financeiro" },
    });
    expect(card.content).toContain("Posted a card");
    const posted = await lastCard(f);
    await decideWorkspaceAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, posted?.id ?? "", "apply");
    expect((await departments(f)).map((g) => g.id)).toEqual([first?.id ?? ""]);
    const [general] = await f.db.select().from(schema.channels).where(eq(schema.channels.id, f.general.id));
    expect(general?.groupId).toBe(first?.id ?? "");
  });

  test("a member without manage_agents gets a card; text from outside waits on the card too", async () => {
    f = await setup({ rightHand: true });
    const nina = await addMember(f.db, f.org.id, "member", "Nina Teste");
    const hers = await lodiRun(f, nina.id, "cria o setor Suporte");
    const out = await act(f, hers, { action: "department", input: { op: "create", name: "Suporte" } });
    expect(out.content).toContain("They can't make this change");
    expect(await departments(f)).toEqual([]);
    const outside = await lodiRun(f, f.owner.id, "cria o setor Suporte", true);
    const waits = await act(f, outside, { action: "department", input: { op: "create", name: "Suporte" } });
    expect(waits.content).toContain("They apply it there");
    expect(await departments(f)).toEqual([]);
  });
});

describe("channels for the person themselves", () => {
  test("leave and mute their own channel, then Undo puts them back", async () => {
    f = await setup({ rightHand: true });
    const ctx = await lodiRun(f, f.owner.id, "silencia o #general e me tira do #general");
    const muted = await act(f, ctx, { action: "my_channel", input: { channel: "general", op: "mute" } });
    expect(muted.content).toContain("Done at once, with Undo");
    const read = async () =>
      (
        await f.db
          .select({ muted: schema.channelReads.muted })
          .from(schema.channelReads)
          .where(and(eq(schema.channelReads.channelId, f.general.id), eq(schema.channelReads.userId, f.owner.id)))
      )[0]?.muted;
    expect(await read()).toBe(true);
    await undoAll(f, ctx);
    expect(await read()).toBe(false);
  });

  test("leaving a private channel is a card only they apply, with no Undo: only someone in it adds them back", async () => {
    f = await setup({ rightHand: true });
    const nina = await addMember(f.db, f.org.id, "member", "Nina Teste");
    const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "help-desk", visibility: "private" });
    await addChannelMember(f.db, f.owner.id, f.org.id, room.id, { userId: nina.id });
    const seat = () =>
      f.db
        .select()
        .from(schema.channelMembers)
        .where(and(eq(schema.channelMembers.channelId, room.id), eq(schema.channelMembers.userId, nina.id)));
    const ctx = await lodiRun(f, nina.id, "me tira do #help-desk");
    const out = await act(f, ctx, { action: "my_channel", input: { channel: "help-desk", op: "leave" } });
    expect(out.content).toContain("They apply it there");
    expect(await seat()).toHaveLength(1);
    const posted = await lastCard(f);
    await expect(
      decideWorkspaceAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, posted?.id ?? "", "apply"),
    ).rejects.toThrow();
    await decideWorkspaceAction({ db: f.db, pubsub: f.pubsub }, nina.id, f.org.id, posted?.id ?? "", "apply");
    expect(await seat()).toEqual([]);
    const [receipt] = (await actionsFor(f.db, f.org.id, [posted?.id ?? ""])).get(posted?.id ?? "") ?? [];
    expect(receipt?.params).toMatchObject({ action: "my_channel", variant: "leave" });
    await expect(
      undoAgentAction({ db: f.db, pubsub: f.pubsub }, nina.id, f.org.id, receipt?.id ?? ""),
    ).rejects.toThrow();
    expect(await seat()).toEqual([]);
  });

  test("duplicate a channel, Undo archives the copy", async () => {
    f = await setup({ rightHand: true });
    const ctx = await lodiRun(f, f.owner.id, "duplica o #general como general-2");
    const out = await act(f, ctx, { action: "duplicate_channel", input: { channel: "general", name: "general-2" } });
    expect(out.content).toContain("Done at once");
    const copy = async () =>
      (
        await f.db
          .select()
          .from(schema.channels)
          .where(and(eq(schema.channels.orgId, f.org.id), eq(schema.channels.name, "general-2")))
      )[0];
    expect((await copy())?.archivedAt).toBeNull();
    const messageId = await undoAll(f, ctx);
    expect((await copy())?.archivedAt).not.toBeNull();
    const [receipt] = (await actionsFor(f.db, f.org.id, [messageId])).get(messageId) ?? [];
    expect(receipt?.params).toMatchObject({ action: "duplicate_channel", channel: "general-2" });
    await expect(
      undoAgentAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, receipt?.id ?? ""),
    ).rejects.toThrow();
  });
});

describe("routines", () => {
  test("duplicate another agent's routine at once, Undo deletes the copy; taking it over is a card", async () => {
    f = await setup({ rightHand: true });
    const routine = await createRoutine({ db: f.db, pubsub: f.pubsub, context: f.context }, f.owner.id, f.org.id, {
      agentId: f.agent.id,
      prompt: "Summarize the day.",
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "schedule", phrase: "0 9 * * 1-5" },
    });
    const live = async () =>
      (
        await f.db
          .select({ id: schema.routines.id, active: schema.routines.active })
          .from(schema.routines)
          .where(and(eq(schema.routines.orgId, f.org.id), isNull(schema.routines.deletedAt)))
      ).length;
    const ctx = await lodiRun(f, f.owner.id, "duplica a rotina do dev");
    const out = await act(f, ctx, { action: "routine_run", input: { routine: routine.id, op: "duplicate" } });
    expect(out.content).toContain("Done at once, with Undo");
    expect(await live()).toBe(2);
    await undoAll(f, ctx);
    expect(await live()).toBe(1);
    const take = await act(f, ctx, { action: "routine_run", input: { routine: routine.id, op: "take_over" } });
    expect(take.content).toContain("Posted a card");
  });
});

describe("connected apps", () => {
  test("a mailbox's name and actions at once with Undo; disconnecting it is a card", async () => {
    f = await setup({ rightHand: true });
    const [box] = await f.db
      .insert(schema.mailAccounts)
      .values({
        orgId: f.org.id,
        provider: "imap",
        via: "imap",
        address: "help@example.com",
        label: "Help",
        status: "active",
        createdByUserId: f.owner.id,
      })
      .returning();
    if (!box) throw new Error("no mailbox");
    const services: ActionServices = { mail: { keyWrappers: [f.keyWrapper], publicUrl: SERVER.publicUrl } };
    const ctx = await lodiRun(f, f.owner.id, "renomeia a caixa help e desliga o envio");
    const out = await act(
      f,
      ctx,
      { action: "mailbox", input: { mailbox: "help@example.com", name: "Help desk", off_actions: ["send"] } },
      services,
    );
    expect(out.content).toContain("Done at once, with Undo");
    const now = async () =>
      (await f.db.select().from(schema.mailAccounts).where(eq(schema.mailAccounts.id, box.id)))[0];
    expect(await now()).toMatchObject({ label: "Help desk", offActions: ["send"] });
    await undoAll(f, ctx, services);
    expect(await now()).toMatchObject({ label: "Help", offActions: [] });
    const off = await act(
      f,
      ctx,
      { action: "disconnect", input: { name: "help@example.com", kind: "mailbox" } },
      services,
    );
    expect(off.content).toContain("Posted a card");
    expect((await now())?.revokedAt).toBeNull();
  });

  test("without the server's wiring, an entry that needs it says so and changes nothing", async () => {
    f = await setup({ rightHand: true });
    await f.db.insert(schema.mailAccounts).values({
      orgId: f.org.id,
      provider: "imap",
      via: "imap",
      address: "help@example.com",
      label: "Help",
      status: "active",
      createdByUserId: f.owner.id,
    });
    const ctx = await lodiRun(f, f.owner.id, "renomeia a caixa help");
    const out = await act(f, ctx, { action: "mailbox", input: { mailbox: "help@example.com", name: "Help desk" } });
    expect(out.content).toContain("can't do that from the chat");
  });
});

describe("the workspace", () => {
  test("accent, usage limits and the sandbox at once, all undone together; a member gets a card", async () => {
    f = await setup({ rightHand: true });
    const ctx = await lodiRun(
      f,
      f.owner.id,
      "muda a cor do workspace, limite de 50 dólares por pessoa e liga o sandbox",
    );
    expect((await act(f, ctx, { action: "workspace_accent", input: { accent: "#3366FF" } })).content).toContain(
      "Done at once",
    );
    expect((await act(f, ctx, { action: "usage_limits", input: { default_usd: 50, warn: true } })).content).toContain(
      "Done at once",
    );
    expect((await act(f, ctx, { action: "sandbox_settings", input: { timeout_seconds: 120 } })).content).toContain(
      "Done at once",
    );
    const org = async () =>
      (await f.db.select().from(schema.organizations).where(eq(schema.organizations.id, f.org.id)))[0];
    expect((await org())?.accent).toBe("#3366ff");
    await undoAll(f, ctx);
    expect((await org())?.accent).toBeNull();
    const nina = await addMember(f.db, f.org.id, "member", "Nina Teste");
    const hers = await act(f, await lodiRun(f, nina.id, "muda a cor"), {
      action: "workspace_accent",
      input: { accent: "#112233" },
    });
    expect(hers.content).toContain("They can't make this change");
    expect((await org())?.accent).toBeNull();
  });

  test("the agents' own email domain: asked for, used and stopped at once with Undo; removing it is a card", async () => {
    f = await setup({ rightHand: true });
    const ctx = await lodiRun(f, f.owner.id, "usa example.org para o e-mail dos agentes");
    const mail = (input: Record<string, unknown>) => act(f, ctx, { action: "set_email_domain", input });
    expect((await mail({ op: "add", domain: "example.org" })).content).toContain("no email domain of its own");
    const ms = createFakeMillionSend();
    setAgentMailServer(ms.mail, null, { orgs: null, appHost: "chat.example.net", dns: ms.resolver });
    try {
      expect((await mail({ op: "show" })).content).toContain("no domain of its own");
      expect((await mail({ op: "use" })).isError).toBe(true);
      // Refused before the change is tried, with the name to use instead.
      ms.dns.mx.set("example.edu", [{ host: "mx.mail.example.info", priority: 1 }]);
      expect((await mail({ op: "add", domain: "example.edu" })).content).toContain("agents.example.edu");
      expect((await mail({ op: "add", domain: "example.org" })).content).toContain("Done at once");
      // The provider is asked by a job: the change could still be rolled back with its receipt.
      expect(ms.calls.some((c) => c.method === "POST")).toBe(false);
      await drainOutbox(f.db, { [AGENT_MAIL_DOMAIN_JOB]: f.handlers[AGENT_MAIL_DOMAIN_JOB] as never });
      const { records } = JSON.parse((await mail({ op: "show" })).content);
      ms.publish(records);
      expect((await mail({ op: "use" })).content).toContain("not all there");
      await f.db.update(schema.agentMailDomains).set({ checkedAt: null });
      expect(JSON.parse((await mail({ op: "check" })).content).state).toBe("ready");
      expect((await mail({ op: "use" })).content).toContain("Done at once");
      const now = async () => (await f.db.select().from(schema.agentMailDomains))[0];
      expect((await now())?.inUse).toBe(true);
      expect((await mail({ op: "remove" })).content).toContain("Posted a card");
      expect(await now()).toBeDefined();
      const posted = await lastCard(f);
      await undoAll(f, ctx);
      expect(await now()).toBeUndefined();
      // Its domain went meanwhile: the card's click changes nothing.
      await expect(
        decideWorkspaceAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, posted?.id ?? "", "apply"),
      ).rejects.toThrow();
    } finally {
      setAgentMailServer(null);
    }
  });

  test("their own cover and handle at once; a card of theirs is applied by them alone", async () => {
    f = await setup({ rightHand: true });
    const lia = await addMember(f.db, f.org.id, "member", "Lia Teste");
    const ctx = await lodiRun(f, f.owner.id, "a Lia cobre minhas aprovações, e meu @ passa a ser chefe");
    const cover = await act(f, ctx, { action: "my_cover", input: { person: "Lia Teste", mode: "always" } });
    expect(cover.content).toContain("Done at once, with Undo");
    expect((await act(f, ctx, { action: "set_my_profile", input: { handle: "chefe" } })).content).toContain(
      "Done at once",
    );
    const covers = () => f.db.select().from(schema.approvalCovers).where(eq(schema.approvalCovers.orgId, f.org.id));
    expect(await covers()).toMatchObject([{ fromUserId: f.owner.id, toUserId: lia.id }]);
    await undoAll(f, ctx);
    expect(await covers()).toEqual([]);
  });

  test("a request relayed with a token changes no safety switch (ADR 0250)", async () => {
    f = await setup({ rightHand: true });
    const ctx = await lodiRun(f, f.owner.id, "desliga a checagem de ações e deixa o Lodi aprovar por mim");
    await f.db.update(schema.messages).set({ origin: "mcp" }).where(eq(schema.messages.id, ctx.triggerMessageId));
    for (const [action, input] of [
      ["set_action_check", { on: false }],
      ["right_hand_approvals", { on: true }],
    ] as const) {
      const out = await act(f, ctx, { action, input });
      expect(out.data?.code).toBe("request.relayed");
    }
    expect(await lastCard(f)).toBeNull();
  });

  test("their own change from outside text waits on a card only they apply", async () => {
    f = await setup({ rightHand: true });
    const lia = await addMember(f.db, f.org.id, "member", "Lia Teste");
    const outside = await lodiRun(f, f.owner.id, "a Lia cobre minhas aprovações", true);
    const waits = await act(f, outside, { action: "my_cover", input: { person: "Lia Teste" } });
    expect(waits.content).toContain("They apply it there");
    const posted = await lastCard(f);
    await expect(
      decideWorkspaceAction({ db: f.db, pubsub: f.pubsub }, lia.id, f.org.id, posted?.id ?? "", "apply"),
    ).rejects.toThrow();
  });
});

describe("knowledge", () => {
  test("a wiki page renamed and trashed, a skill locked, a Drive file renamed: at once, all undone", async () => {
    f = await setup({ rightHand: true });
    const owner = { type: "person" as const, userId: f.owner.id };
    await createWikiPage({ db: f.db }, owner, f.org.id, { title: "Onboarding" });
    await createWikiPage({ db: f.db }, owner, f.org.id, { title: "Old notes" });
    const skill = await saveSkill({ db: f.db, blobs: f.artifactDeps.blobs }, f.owner.id, f.org.id, {
      name: "deploy",
      description: "Before any deploy.",
      body: "# deploy\n1. Build.",
      metadata: {},
      source: "manual",
      files: [],
    });
    const file = await createFileArtifact(f.artifactDeps, owner, f.org.id, {
      title: "report.txt",
      name: "report.txt",
      bytes: new Uint8Array(1),
    });
    const services: ActionServices = { artifacts: { blobs: f.artifactDeps.blobs } };
    const ctx = await lodiRun(f, f.owner.id, "arruma a wiki, trava a skill deploy e renomeia o relatório");
    const did = async (action: string, input: Record<string, unknown>) =>
      expect((await act(f, ctx, { action, input }, services)).content).toContain("Done at once, with Undo");
    await did("wiki_page", { page: "Onboarding", op: "rename", title: "Welcome" });
    await did("wiki_page", { page: "Old notes", op: "delete" });
    await did("skill_admin", { skill: "deploy", op: "lock" });
    await did("drive_file", { file: "report.txt", op: "rename", title: "summary.txt" });
    const pages = async () =>
      (
        await f.db
          .select({ title: schema.wikiPages.title })
          .from(schema.wikiPages)
          .where(and(eq(schema.wikiPages.orgId, f.org.id), isNull(schema.wikiPages.deletedAt)))
      )
        .map((p) => p.title)
        .sort();
    expect(await pages()).toEqual(["Welcome"]);
    await undoAll(f, ctx, services);
    expect(await pages()).toEqual(["Old notes", "Onboarding"]);
    const [s] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, skill.id));
    expect(s?.locked).toBe(false);
    const [a] = await f.db.select().from(schema.artifacts).where(eq(schema.artifacts.id, file.id));
    expect(a?.title).toBe("report.txt");
  });

  test("their own calendar event made and moved at once, Undo takes both back; deleting one is a card", async () => {
    f = await setup({ rightHand: true });
    const made = await createCalendarEvent({ db: f.db }, f.owner.id, f.org.id, {
      title: "Planning",
      start: "2030-01-07T13:00:00Z",
      end: "2030-01-07T14:00:00Z",
      participants: [],
    });
    const ctx = await lodiRun(f, f.owner.id, "marca uma revisão e passa o planning pras 15h");
    const created = await act(f, ctx, {
      action: "calendar_event",
      input: { op: "create", title: "Review", start: "2030-01-08T13:00:00Z", end: "2030-01-08T14:00:00Z" },
    });
    expect(created.content).toContain("Done at once, with Undo");
    const moved = await act(f, ctx, {
      action: "calendar_event",
      input: { op: "update", event: made.id, start: "2030-01-07T15:00:00Z", end: "2030-01-07T16:00:00Z" },
    });
    expect(moved.content).toContain("Done at once, with Undo");
    const live = async () =>
      (
        await f.db
          .select({ title: schema.calendarEvents.title, startAt: schema.calendarEvents.startAt })
          .from(schema.calendarEvents)
          .where(and(eq(schema.calendarEvents.orgId, f.org.id), isNull(schema.calendarEvents.deletedAt)))
      ).map((e) => `${e.title} ${e.startAt.toISOString()}`);
    expect((await live()).sort()).toEqual(["Planning 2030-01-07T15:00:00.000Z", "Review 2030-01-08T13:00:00.000Z"]);
    await undoAll(f, ctx);
    expect(await live()).toEqual(["Planning 2030-01-07T13:00:00.000Z"]);
    const del = await act(f, ctx, { action: "calendar_event", input: { op: "delete", event: made.id } });
    expect(del.content).toContain("Posted a card");
  });

  test("an event becomes a call with an agent, named on its receipt, and Undo takes the call and the guest back", async () => {
    f = await setup({ rightHand: true });
    forgetVoiceConfig();
    const services: ActionServices = { calls: { voice: createFakeVoiceService() } };
    const made = await createCalendarEvent({ db: f.db }, f.owner.id, f.org.id, {
      title: "Planning",
      start: "2030-01-07T13:00:00Z",
      end: "2030-01-07T14:00:00Z",
      participants: [],
    });
    const ctx = await lodiRun(f, f.owner.id, "faz o planning numa chamada no geral com o dev");
    const input = { op: "update", event: made.id, call: `#${f.general.name}`, participants: [`@${f.agent.handle}`] };
    const held = await act(f, ctx, { action: "calendar_event", input }, services);
    expect(held.content).toContain("Done at once, with Undo");
    const [receipt] = await f.db.select().from(schema.agentActions).where(eq(schema.agentActions.runId, ctx.runId));
    expect(JSON.stringify(receipt)).toContain(`Planning (@${f.agent.handle})`);
    const live = async () => {
      const [e] = await f.db.select().from(schema.calendarEvents).where(eq(schema.calendarEvents.id, made.id));
      const guests = await f.db
        .select({ id: schema.calendarAttendees.attendeeId })
        .from(schema.calendarAttendees)
        .where(eq(schema.calendarAttendees.eventId, made.id));
      return { call: e?.call, channelId: e?.channelId, guests: guests.map((g) => g.id).sort() };
    };
    expect(await live()).toEqual({
      call: true,
      channelId: f.general.id,
      guests: [f.owner.id, f.agent.id].sort(),
    });
    await undoAll(f, ctx, services);
    expect(await live()).toEqual({ call: false, channelId: null, guests: [f.owner.id] });
  });

  test("someone else's limited task or event is never named on a card; what nothing undoes is a card", async () => {
    f = await setup({ rightHand: true });
    const nina = await addMember(f.db, f.org.id, "member", "Nina Teste");
    const task = await createIssue({ db: f.db }, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Private plan",
      audience: { mode: "people", userIds: [f.owner.id] },
    });
    const event = await createCalendarEvent({ db: f.db }, f.owner.id, f.org.id, {
      title: "Private review",
      start: "2030-01-07T13:00:00Z",
      end: "2030-01-07T14:00:00Z",
      participants: [],
    });
    const hers = await lodiRun(f, nina.id, "apaga a tarefa e muda o evento");
    const gone = await act(f, hers, { action: "delete_issue", input: { number: task.number } });
    expect(gone.isError).toBe(true);
    expect(gone.content).not.toContain("Private plan");
    const moved = await act(f, hers, {
      action: "calendar_event",
      input: { op: "update", event: event.id, title: "Mine now" },
    });
    expect(moved.isError).toBe(true);
    expect(moved.content).not.toContain("Private review");
    expect(await lastCard(f)).toBeNull();

    const ctx = await lodiRun(f, f.owner.id, "renova o link de convite");
    const { link } = await createInviteLink(f.db, "test-secret-not-real", f.owner.id, f.org.id, { maxUses: 1 });
    const renewed = await act(f, ctx, { action: "invite_link", input: { op: "renew", link: link.id } });
    expect(renewed.content).toContain("Posted a card");
  });
});

describe("dashboard widgets on the person's Home board", () => {
  test.each(["", "home"])("remove_widget resolves %j to the person's Home board", async (target) => {
    f = await setup({ rightHand: true });
    const ctx = await lodiRun(f, f.owner.id, "remove the widget from my Home board");
    const [home] = await f.db
      .insert(schema.dashboards)
      .values({ orgId: f.org.id, kind: "home", title: "", ownerUserId: f.owner.id })
      .returning();
    const [widget] = await f.db
      .insert(schema.dashboardWidgets)
      .values({ orgId: f.org.id, dashboardId: home!.id, agentId: f.agent.id, title: "Despesas" })
      .returning();
    const out = await act(f, ctx, {
      action: "dashboard",
      input: { dashboard: target, op: "remove_widget", widget: "Despesas" },
    });
    expect(out.content).toContain("Posted a card");
    const posted = await lastCard(f);
    expect(posted?.card.params.input).toMatchObject({
      dashboardId: home!.id,
      widgetId: widget!.id,
      op: "remove_widget",
    });
    expect(posted?.card.params.words).toMatchObject({ name: "Home", widget: "Despesas" });
    await decideWorkspaceAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, posted?.id ?? "", "apply");
    expect(await f.db.select().from(schema.dashboardWidgets).where(eq(schema.dashboardWidgets.id, widget!.id))).toEqual(
      [],
    );
  });
});
