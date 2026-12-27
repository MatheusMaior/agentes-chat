import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
import {
  type ActionCard,
  ADD_MCP_CARD,
  actionsFor,
  CONNECT_AI_CARD,
  CONNECT_APP_CARD,
  type ConnectAppCard,
  catalogConnector,
  catalogNear,
  connectorListing,
  createChannel,
  createSetupToolSource,
  createToolGateway,
  DEFAULT_AGENT_SCOPES,
  decideWorkspaceAction,
  deferrableGroups,
  INVITE_CARD,
  type InviteCard,
  insertMessage,
  linkRunActions,
  MAX_CARDS_PER_RUN,
  MAX_CHANNELS_PER_RUN,
  MCP_PRESETS,
  openAgentDm,
  presentTools,
  redoAgentAction,
  replyThreadOf,
  SETUP_SCOPE,
  setAgentAccess,
  type ToolContext,
  undoAgentAction,
} from "../src";
import { toolKind } from "../src/tools/run-policy";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

/** A run of @dev on a message `userId` wrote in #general: the tools act for that person. */
async function runFor(fx: Fixture, userId: string, body: string, channelId = fx.general.id): Promise<ToolContext> {
  const trigger = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId,
    author: { type: "person", userId },
    body,
  });
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: fx.db,
    orgId: fx.org.id,
    agentId: fx.agent.id,
    runId: run.id,
    channelId,
    threadRootId: trigger.id,
    triggerMessageId: trigger.id,
  };
}

/** Through the Tool Gateway, as a run calls them: scopes, the run policy and the input's schema apply. */
const gatewayOf = (fx: Fixture) => createToolGateway({ sources: [createSetupToolSource({ pubsub: fx.pubsub })] });
async function call(fx: Fixture, ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const res = await gatewayOf(fx).invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
  if (res.type !== "result") throw new Error(`not a result: ${res.type}`);
  return res.output;
}

const addLia = async (fx: Fixture, ownerUserId: string) => {
  const [lia] = await fx.db
    .insert(schema.agents)
    .values({
      orgId: fx.org.id,
      name: "Lia",
      handle: "lia",
      role: "Research",
      instructions: "",
      model: "claude-sonnet-5-5",
      ownerUserId,
    })
    .returning();
  if (!lia) throw new Error("no lia");
  return lia;
};

const cards = async (fx: Fixture) =>
  (await fx.db.select().from(schema.messages).where(eq(schema.messages.orgId, fx.org.id))).filter(
    (m) => m.meta.actionCard,
  );
const channelNamed = async (fx: Fixture, name: string) =>
  (await fx.db.select().from(schema.channels).where(eq(schema.channels.orgId, fx.org.id))).find((c) => c.name === name);

describe("the setup group", () => {
  test("granted by default, its own group (loaded when the judge expects it), a card is a reply here and a channel goes elsewhere", async () => {
    f = await setup();
    expect(DEFAULT_AGENT_SCOPES).toContain(SETUP_SCOPE);
    const ctx = await runFor(f, f.owner.id, "cria um canal pro lançamento");
    const granted = await gatewayOf(f).granted(ctx);
    expect(granted.map((t) => t.name)).toEqual([
      "create_channel",
      "offer_connect_ai",
      "offer_connect_app",
      "offer_invites",
      "offer_proxy",
      "propose_agent",
      "propose_remove_agents",
      "propose_settings_change",
      "request_settings_change",
      "workspace_action",
    ]);
    // An agent's own settings and making a department go with the conversation's rarer tools, whatever its setup grant
    // (ADR 0137).
    expect(deferrableGroups(granted).map((g) => [g.key, g.tools.length])).toEqual([
      ["setup", 8],
      ["more", 2],
    ]);
    expect(deferrableGroups(granted)[0]?.label).toBe(
      "Workspace setup (connect an AI, an app or an MCP server, invite people, create channels, propose agents, archive or delete agents; the right hand: approvals, people, any screen)",
    );
    // Not loaded: behind find_tools; loaded: as they are.
    expect(presentTools(granted, undefined, []).map((t) => t.name)).toEqual(["find_tools", "use_tool"]);
    expect(presentTools(granted, undefined, ["setup"]).map((t) => t.name)).toEqual([
      "create_channel",
      "offer_connect_ai",
      "offer_connect_app",
      "offer_invites",
      "offer_proxy",
      "propose_agent",
      "propose_remove_agents",
      "propose_settings_change",
      "find_tools",
      "use_tool",
    ]);
    const kind = (name: string) => toolKind({ name, scope: SETUP_SCOPE, connectionId: null }).kind;
    expect(kind("offer_connect_ai")).toBe("here");
    expect(kind("propose_agent")).toBe("here");
    expect(kind("propose_remove_agents")).toBe("here");
    expect(kind("offer_connect_app")).toBe("here");
    expect(kind("offer_invites")).toBe("here");
    // An agent's own settings, as its permissions: no routine asks for them.
    expect(kind("request_settings_change")).toBe("elsewhere");
    expect(kind("create_channel")).toBe("elsewhere");
  });
});

describe("workspace_action, as every agent has it", () => {
  const departments = (fx: Fixture) =>
    fx.db.select().from(schema.agentGroups).where(eq(schema.agentGroups.orgId, fx.org.id));
  const support = { action: "department", input: { op: "create", name: "Support" }, why: "You asked for it." };

  test("a department for who manages agents, at once with Undo, and the agent moves itself into it; no setup grant needed", async () => {
    f = await setup();
    await setAgentAccess(f.db, f.owner.id, f.org.id, f.agent.id, {
      all: false,
      connectors: {},
      scopes: [],
      tools: { allow: [], deny: [] },
    });
    const ctx = await runFor(f, f.owner.id, "create the Support department and move into it");
    expect((await gatewayOf(f).granted(ctx)).map((t) => t.name)).toEqual([
      "request_settings_change",
      "workspace_action",
    ]);
    const made = await call(f, ctx, "workspace_action", support);
    expect(made.content).toContain("Done at once, with Undo");
    const [group] = await departments(f);
    expect(group?.name).toBe("Support");
    const [receipt] = await f.db.select().from(schema.agentActions).where(eq(schema.agentActions.runId, ctx.runId));
    expect(receipt).toMatchObject({ kind: "workspace.changed", agentId: f.agent.id, requestedByUserId: f.owner.id });

    const again = await call(f, ctx, "workspace_action", support);
    expect(again.content).toContain("There is already a department called Support: use it.");
    await call(f, ctx, "request_settings_change", { group: "Support", reason: "You asked me to move there." });
    const [dev] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(dev?.groupId).toBe(group?.id ?? "");
  });

  test("Undo takes the department away", async () => {
    f = await setup();
    const ctx = await runFor(f, f.owner.id, "create the Support department");
    await call(f, ctx, "workspace_action", support);
    const [receipt] = await f.db.select().from(schema.agentActions).where(eq(schema.agentActions.runId, ctx.runId));
    await undoAgentAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, receipt?.id ?? "");
    expect(await departments(f)).toEqual([]);
  });

  test("a member who may not manage agents makes none: a card for whoever may", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const out = await call(f, await runFor(f, bia.id, "create the Support department"), "workspace_action", support);
    expect(out.content).toContain("They can't make this change");
    expect(await departments(f)).toEqual([]);
    expect((await cards(f)).map((m) => m.meta.actionCard)).toMatchObject([
      { kind: "workspace_action", forUserId: bia.id, params: { action: "department" }, state: "pending" },
    ]);
  });

  test("another department made at the same moment is never taken for this one: not by its lead, its receipt or Undo", async () => {
    f = await setup();
    // Another replica's insert, landing between this call's own reads.
    await f.db.execute(sql`create function other_department() returns trigger language plpgsql as $$ begin
      insert into agent_groups (org_id, name, position) values (new.org_id, 'Sales', 0); return new; end $$`);
    await f.db.execute(sql`create trigger other_department before insert on agent_groups for each row
      when (new.name = 'Support') execute function other_department()`);
    const ctx = await runFor(f, f.owner.id, "create the Support department, I lead it");
    const owner = (await f.db.select().from(schema.users).where(eq(schema.users.id, f.owner.id)))[0]?.name ?? "";
    const made = await call(f, ctx, "workspace_action", { ...support, input: { ...support.input, lead: owner } });
    expect(made.content).toContain(`name: Support, variant: create, lead: ${owner}`);
    const leads = Object.fromEntries((await departments(f)).map((g) => [g.name, g.leadUserId]));
    expect(leads).toEqual({ Sales: null, Support: f.owner.id });
    const [receipt] = await f.db.select().from(schema.agentActions).where(eq(schema.agentActions.runId, ctx.runId));
    expect(receipt?.target).toMatchObject({ title: "Support" });
    await undoAgentAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, receipt?.id ?? "");
    expect((await departments(f)).map((g) => g.name)).toEqual(["Sales"]);
  });

  test("the card keeps the lead, the substitute and the mark it will set, by name", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const input = { ...support.input, lead: "bia", color: "rose" };
    await call(f, await runFor(f, bia.id, "create Support, I lead it"), "workspace_action", { ...support, input });
    const [card] = await cards(f);
    expect(card?.meta.actionCard).toMatchObject({
      params: {
        input: { leadUserId: bia.id, color: "rose" },
        words: { name: "Support", variant: "create", lead: bia.name, color: "rose", icon: "person" },
      },
    });
    expect(card?.body).toContain(`lead: ${bia.name}`);
  });

  test("an agent that always asks: its card is the one question, for who may and who may not", async () => {
    f = await setup();
    await f.db.update(schema.agents).set({ approvalsLevel: "always" }).where(eq(schema.agents.id, f.agent.id));
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    for (const [person, says] of [
      [f.owner.id, "They apply it there."],
      [bia.id, "They can't make this change"],
    ] as const) {
      const out = await call(f, await runFor(f, person, "create Support"), "workspace_action", support);
      expect(out.content).toContain(says);
    }
    expect(await departments(f)).toEqual([]);
    expect(await f.db.select().from(schema.approvals)).toEqual([]);
    const [card] = await cards(f);
    await decideWorkspaceAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, card?.id ?? "", "apply");
    expect((await departments(f)).map((g) => g.name)).toEqual(["Support"]);
  });

  test("nothing else of the catalog runs, even for the owner", async () => {
    f = await setup();
    const ctx = await runFor(f, f.owner.id, "rename the workspace and delete Support");
    await f.db.insert(schema.agentGroups).values({ orgId: f.org.id, name: "Support", position: 0 });
    for (const input of [
      { find: "rename the workspace" },
      { action: "update_workspace", input: { name: "Other" } },
      { action: "delete_channel", input: { op: "create", name: "Sales" } },
      { action: "department", input: { op: "delete", department: "Support" } },
      { action: "department", input: { op: "update", department: "Support", name: "Sales" } },
    ]) {
      const out = await call(f, ctx, "workspace_action", input);
      expect(out.isError).toBe(true);
      expect(out.content).toStartWith("Invalid input:");
    }
    expect((await departments(f)).map((g) => g.name)).toEqual(["Support"]);
    expect(await cards(f)).toEqual([]);
  });
});

describe("offer_connect_app", () => {
  test("an MCP server's address: a card whose button opens connecting by address with it; no address, the dialog asks", async () => {
    f = await setup();
    const ctx = await runFor(f, f.owner.id, "conecta https://mcp.acme.example.com/mcp");
    const events = f.listen(f.general.id);
    const out = await call(f, ctx, "offer_connect_app", {
      url: "https://mcp.acme.example.com/mcp",
      why: "Você pediu o MCP da Acme.",
    });
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain("Posted the card to connect mcp.acme.example.com");
    expect(out.content).not.toContain("can't connect");
    await call(f, ctx, "offer_connect_app", { why: "Me passe o endereço no diálogo." });
    const [mcp, any] = await cards(f);
    expect(mcp?.meta.actionCard).toEqual({
      kind: "connect_app",
      forUserId: f.owner.id,
      params: { url: "https://mcp.acme.example.com/mcp", why: "Você pediu o MCP da Acme." },
    } satisfies ConnectAppCard);
    expect(mcp?.meta).toMatchObject({ bodyCode: CONNECT_APP_CARD, bodyParams: { name: "mcp.acme.example.com" } });
    expect(mcp?.threadId).toBe(replyThreadOf(ctx));
    expect(any?.meta).toMatchObject({
      bodyCode: ADD_MCP_CARD,
      actionCard: { params: { why: "Me passe o endereço no diálogo." } },
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "message.created", messageId: mcp?.id }));
  });

  test("`reason` goes on the card as `why` only when it is the one line the call has", async () => {
    f = await setup();
    const ctx = await runFor(f, f.owner.id, "conecta um mcp");
    const out = await call(f, ctx, "offer_connect_app", { reason: "Para ler as issues." });
    expect(out.isError).toBeUndefined();
    const [card] = await cards(f);
    expect(card?.meta).toMatchObject({ actionCard: { params: { why: "Para ler as issues." } } });

    // Never over a real `why`, an empty one included, and blank text is no reason at all.
    for (const input of [{ why: "Esse.", reason: "Outro." }, { why: "", reason: "Outro." }, { reason: "  " }, {}]) {
      const refused = await call(f, ctx, "offer_connect_app", input);
      expect(refused.isError).toBe(true);
      expect(refused.content).toStartWith("Invalid input:");
    }
    // A provider's arguments can parse to something else than an object: refused the same, never a crash.
    const text = await call(f, ctx, "offer_connect_app", "Outro." as unknown as Record<string, unknown>);
    expect(text.content).toStartWith("Invalid input:");
    expect(await cards(f)).toHaveLength(1);
  });

  test("a service by name, or a one-click server by its address, is the catalog's entry; unknown names and bad addresses are refused", async () => {
    f = await setup();
    const ctx = await runFor(f, f.owner.id, "conecta o linear");
    const preset = MCP_PRESETS.find((p) => !p.composio && !p.soon);
    if (!preset) throw new Error("no preset");
    await call(f, ctx, "offer_connect_app", { app: "Linear", why: "Para ler as issues." });
    await call(f, ctx, "offer_connect_app", { url: preset.serverUrl, why: "Esse." });
    expect((await cards(f)).map((m) => (m.meta.actionCard as ConnectAppCard).params)).toEqual([
      { connector: "linear", why: "Para ler as issues." },
      { connector: preset.id, why: "Esse." },
    ]);
    const unknown = await call(f, ctx, "offer_connect_app", { app: "Acme Interno", why: "x" });
    expect(unknown).toMatchObject({ isError: true });
    expect(unknown.content).toContain("isn't in the catalog");
    for (const url of ["http://mcp.acme.example.com", "https://user:secret@mcp.acme.example.com/mcp", "not a url"]) {
      const out = await call(f, ctx, "offer_connect_app", { url, why: "x" });
      expect(out.isError).toBe(true);
    }
    expect((await cards(f)).length).toBe(2);
  });

  test("a catalog MCP server by name, however it's said; a brand's variant it doesn't have or a typo gets the closest names", async () => {
    f = await setup();
    const ctx = await runFor(f, f.owner.id, "adiciona o MCP do Vercel");
    const out = await call(f, ctx, "offer_connect_app", { app: "MCP do Vercel", why: "Para ver os deploys." });
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain("Posted the card to connect Vercel");
    expect((await cards(f)).map((m) => (m.meta.actionCard as ConnectAppCard).params)).toEqual([
      { connector: "vercel", why: "Para ver os deploys." },
    ]);
    for (const app of ["Vercel MCP", "the Vercel MCP server", "Vercel's official MCP", "o servidor remoto da Vercel"]) {
      expect(catalogConnector(app)?.id).toBe("vercel");
    }
    expect(catalogConnector("Servidor MCP da Mercado Pago")?.id).toBe("mercadopago");
    expect(catalogConnector("Intercom")?.id).toBe("intercom");
    expect(catalogConnector("GitLab")?.id).toBe("gitlab");

    // The brand alone is its whole-account server, not one of its variants.
    expect(catalogConnector("Cloudflare MCP")?.id).toBe("cloudflare");
    const brand = await call(f, ctx, "offer_connect_app", { app: "Datadog US", why: "x" });
    expect(brand.isError).toBe(true);
    expect(brand.content).toContain("Closest: Datadog, Datadog (US3), Datadog (US5), Datadog (EU), Datadog (AP1).");
    const typo = await call(f, ctx, "offer_connect_app", { app: "Supabse", why: "x" });
    expect(typo.content).toContain("Closest: Supabase, Supabase (read-only).");
    expect((await call(f, ctx, "offer_connect_app", { app: "Gmail MCP", why: "x" })).content).toContain(
      "[Loja de apps](/org/",
    );
    const none = await call(f, ctx, "offer_connect_app", { app: "Acme Interno", why: "x" });
    expect(none.content).not.toContain("Closest");
    expect(catalogNear("MCP")).toEqual([]);
    expect((await cards(f)).length).toBe(1);
  });

  test("a member who may not connect for the team gets the card for their own; GitHub, the team's only, needs an admin who can open it", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const here = await runFor(f, bia.id, "conecta https://mcp.acme.example.com/mcp");
    const out = await call(f, here, "offer_connect_app", {
      url: "https://mcp.acme.example.com/mcp",
      why: "Pedido da Bia.",
    });
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain("connects it as their own");
    const hers = await createChannel(f.db, bia.id, f.org.id, { name: "bia-notes", visibility: "private" });
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: hers.id, agentId: f.agent.id });
    const alone = await runFor(f, bia.id, "conecta", hers.id);
    const own = await call(f, alone, "offer_connect_app", { url: "https://mcp.acme.example.com/mcp", why: "x" });
    expect(own.isError).toBeUndefined();
    expect(own.content).toContain("connects it as their own");
    const github = await call(f, alone, "offer_connect_app", { app: "GitHub", why: "x" });
    expect(github).toMatchObject({ isError: true });
    expect(github.content).toContain("offer to ask one");
    expect((await cards(f)).length).toBe(2);
  });
});

test("offer_connect_app: an app already connected and working posts no card and says the way out", async () => {
  f = await setup();
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const connect = async (values: { connector: string; serverUrl: string; ownerUserId?: string }) => {
    const [c] = await f.db
      .insert(schema.connectorConnections)
      .values({
        orgId: f.org.id,
        toolPrefix: values.connector.replace(":", "_"),
        label: values.connector,
        authType: "none",
        ...values,
      })
      .returning();
    if (!c) throw new Error("no connection");
    return c;
  };
  const why = "Para ler as issues.";
  await f.db.delete(schema.agentScopes).where(eq(schema.agentScopes.scope, "*"));
  const linear = await connect({ connector: "linear", serverUrl: "https://linear.example.com/mcp" });
  const ctx = await runFor(f, f.owner.id, "conecta o linear");
  const off = await call(f, ctx, "offer_connect_app", { app: "Linear", why });
  expect(off.isError).toBe(true);
  expect(off.content).toContain(`Linear is already connected. It isn't on for you`);
  expect(off.content).toContain(`request_permission (connector:${linear.id})`);
  expect(off.content).toContain("Another account");
  await f.db
    .insert(schema.agentScopes)
    .values({ orgId: f.org.id, agentId: f.agent.id, connectionId: linear.id, scope: "*" });
  expect((await call(f, ctx, "offer_connect_app", { app: "Linear", why })).content).toContain("use its tools");

  // A server by its address, the slash and case aside.
  await connect({ connector: "custom:crm", serverUrl: "https://mcp.acme.example.com/mcp" });
  const crm = await call(f, ctx, "offer_connect_app", { url: "https://mcp.acme.example.com/MCP/", why });
  expect(crm.content).toContain("mcp.acme.example.com is already connected.");
  expect(await cards(f)).toEqual([]);

  // Someone's own connection is theirs alone: they hear it, anyone else gets the card.
  await connect({ connector: "sentry", serverUrl: "https://sentry.example.com/mcp", ownerUserId: bia.id });
  const hers = await runFor(f, bia.id, "conecta o sentry");
  expect((await call(f, hers, "offer_connect_app", { app: "Sentry", why })).content).toContain(
    "as the person's own. It isn't on for you: the person gives it to you",
  );
  const other = await call(f, ctx, "offer_connect_app", { app: "Sentry", why });
  expect(other.isError).toBeUndefined();
  expect(other.content).not.toContain("already");

  // Its sign-in stopped working: the card signs it in again.
  await f.db
    .update(schema.connectorConnections)
    .set({ status: "needs_reconnect" })
    .where(eq(schema.connectorConnections.id, linear.id));
  expect((await call(f, ctx, "offer_connect_app", { app: "Linear", why })).isError).toBeUndefined();
  expect((await cards(f)).length).toBe(2);
});

test("offer_connect_app: a mailbox or a database says where it's connected; a service this server can't connect posts nothing", async () => {
  f = await setup();
  const server = { oauthApps: {} };
  const gateway = createToolGateway({ sources: [createSetupToolSource({ pubsub: f.pubsub, catalog: server })] });
  const ctx = await runFor(f, f.owner.id, "conecta");
  const run = async (input: Record<string, unknown>) => {
    const res = await gateway.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name: "offer_connect_app", input });
    if (res.type !== "result") throw new Error(res.type);
    return res.output;
  };
  const gmail = await run({ app: "Gmail", why: "x" });
  expect(gmail).toMatchObject({ isError: true });
  expect(gmail.content).toContain("[Loja de apps](/org/");
  expect(gmail.content).toContain("under Email.");
  expect(gmail.content).not.toContain("https address");
  expect((await run({ app: "Postgres", why: "x" })).content).toContain("under Database.");
  const listing = connectorListing(server);
  const soon = listing.find((e) => e.soon);
  const off = listing.find((e) => !e.available && !e.soon);
  if (!soon || !off) throw new Error("no soon or unavailable entry");
  expect((await run({ app: soon.label, why: "x" })).content).toContain("doesn't let agentes.chat connect in one click");
  expect((await run({ app: off.label, why: "x" })).content).toContain("isn't available on this installation");
  expect(await cards(f)).toEqual([]);
});

describe("offer_invites", () => {
  test("a card with the addresses for the invite dialog; bad addresses refused; who can't invite reads who does", async () => {
    f = await setup();
    const ctx = await runFor(f, f.owner.id, "convida a ana e a bia");
    const out = await call(f, ctx, "offer_invites", {
      emails: ["Ana@Example.com", "bia@example.com", "ana@example.com"],
      why: "O time de design.",
    });
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain("nobody is invited until a person sends it");
    const [card] = await cards(f);
    expect(card?.meta).toMatchObject({ bodyCode: INVITE_CARD });
    expect(card?.meta.actionCard).toEqual({
      kind: "invite_people",
      forUserId: f.owner.id,
      params: { emails: ["ana@example.com", "bia@example.com"], why: "O time de design." },
    } satisfies InviteCard);
    expect(await call(f, ctx, "offer_invites", { emails: ["ana"], why: "x" })).toMatchObject({
      isError: true,
      content: "Not an email address: ana.",
    });
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const member = await runFor(f, bia.id, "convida o caio");
    const theirs = await call(f, member, "offer_invites", { emails: ["caio@example.com"], why: "Caio." });
    // Every member may invite by default; the card is theirs.
    expect(theirs.isError).toBeUndefined();
    expect((await cards(f)).length).toBe(2);
  });
});

describe("offer_connect_ai", () => {
  test("a card where the run replies: the step, the agents and the line the app's card shows", async () => {
    f = await setup();
    const lia = await addLia(f, f.owner.id);
    const ctx = await runFor(f, f.owner.id, "quero usar meu plano do Claude na Lia");
    const events = f.listen(f.general.id);
    const out = await call(f, ctx, "offer_connect_ai", {
      what: "claude",
      agents: ["@Lia"],
      why: "Você pediu para a Lia pensar com o seu plano do Claude.",
    });
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain("for Lia");
    const [card] = await cards(f);
    expect(card).toMatchObject({
      authorType: "agent",
      authorAgentId: f.agent.id,
      agentRunId: ctx.runId,
      threadId: replyThreadOf(ctx),
      body: "Connect a Claude plan for Lia: Você pediu para a Lia pensar com o seu plano do Claude.",
    });
    expect(card?.meta.bodyCode).toBe(CONNECT_AI_CARD);
    expect(card?.meta.actionCard).toEqual({
      kind: "connect_ai",
      forUserId: f.owner.id,
      params: { what: "claude", agentIds: [lia.id], why: "Você pediu para a Lia pensar com o seu plano do Claude." },
    } satisfies ActionCard);
    expect(events).toContainEqual(expect.objectContaining({ type: "message.created", messageId: card?.id }));
  });

  test("defaults: a plan for the agent itself; a key for the organization, with its provider", async () => {
    f = await setup();
    const ctx = await runFor(f, f.owner.id, "conecta");
    await call(f, ctx, "offer_connect_ai", { what: "chatgpt", why: "Para usar o seu plano do ChatGPT." });
    await call(f, ctx, "offer_connect_ai", { what: "api_key", provider: "openai", why: "Sua chave da OpenAI." });
    await call(f, ctx, "offer_connect_ai", { why: "Escolha como conectar." });
    expect((await cards(f)).map((m) => (m.meta.actionCard as ActionCard).params)).toEqual([
      { what: "chatgpt", agentIds: [f.agent.id], why: "Para usar o seu plano do ChatGPT." },
      { what: "api_key", provider: "openai", agentIds: [], why: "Sua chave da OpenAI." },
      { agentIds: [], why: "Escolha como conectar." },
    ]);
  });

  test("its input is checked: an unknown step or provider, no line, unknown handles; Gemini only as a key", async () => {
    f = await setup();
    const ctx = await runFor(f, f.owner.id, "conecta o gemini");
    for (const input of [
      { what: "gemini", why: "Conectar." },
      { what: "api_key", provider: "acme", why: "Conectar." },
      { what: "claude" },
      { what: "claude", why: "Conectar.", agents: Array.from({ length: 11 }, (_, i) => `@a${i}`) },
    ]) {
      const out = await call(f, ctx, "offer_connect_ai", input);
      expect(out.isError).toBe(true);
      expect(out.content).toContain("Invalid input");
    }
    const unknown = await call(f, ctx, "offer_connect_ai", { agents: ["@dev", "@nobody"], why: "Conectar." });
    expect(unknown).toMatchObject({ isError: true, content: "No agent @nobody here." });
    expect(await cards(f)).toEqual([]);
    // Google's plans can't be used in other products: Gemini comes as an API key.
    await call(f, ctx, "offer_connect_ai", { what: "api_key", provider: "gemini", why: "Sua chave do Gemini." });
    expect((await cards(f)).map((m) => (m.meta.actionCard as ActionCard).params)).toEqual([
      { what: "api_key", provider: "gemini", agentIds: [], why: "Sua chave do Gemini." },
    ]);
  });

  test(`at most ${MAX_CARDS_PER_RUN} cards per run`, async () => {
    f = await setup();
    const ctx = await runFor(f, f.owner.id, "conecta tudo");
    for (let i = 0; i < MAX_CARDS_PER_RUN; i++) {
      expect((await call(f, ctx, "offer_connect_ai", { why: `Card ${i}` })).isError).toBeUndefined();
    }
    const over = await call(f, ctx, "offer_connect_ai", { why: "One more" });
    expect(over).toMatchObject({
      isError: true,
      content: `You already offered ${MAX_CARDS_PER_RUN} cards in this turn.`,
    });
    expect((await cards(f)).length).toBe(MAX_CARDS_PER_RUN);
    // Another run starts its own count.
    const next = await runFor(f, f.owner.id, "e mais um");
    expect((await call(f, next, "offer_connect_ai", { why: "Next run" })).isError).toBeUndefined();
  });
});

describe("create_channel", () => {
  test("the person's channel with people and agents; a receipt with Undo (archive) and Redo; a message there keeps it", async () => {
    f = await setup();
    const lia = await addLia(f, f.owner.id);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const ctx = await runFor(f, f.owner.id, "cria o #lancamento com a bia e a lia");
    const out = await call(f, ctx, "create_channel", {
      name: "#Lancamento",
      topic: "Lançamento do Q4",
      people: ["bia", f.owner.email],
      agents: ["@lia"],
    });
    expect(out).toMatchObject({ content: "Created #lancamento with bia, @lia." });
    const channel = await channelNamed(f, "lancamento");
    expect(channel).toMatchObject({ topic: "Lançamento do Q4", createdByUserId: f.owner.id, archivedAt: null });
    const members = await f.db
      .select()
      .from(schema.channelMembers)
      .where(eq(schema.channelMembers.channelId, channel?.id ?? ""));
    expect(members.map((m) => m.userId ?? m.agentId).sort()).toEqual([f.owner.id, bia.id, lia.id].sort());

    const reply = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: replyThreadOf(ctx),
      author: { type: "agent", agentId: f.agent.id, runId: ctx.runId, hop: 1 },
      body: "Criei o #lancamento.",
    });
    await linkRunActions(f.db, f.org.id, ctx.runId, reply.id);
    const [action] = (await actionsFor(f.db, f.org.id, [reply.id])).get(reply.id) ?? [];
    expect(action).toMatchObject({
      kind: "channel.created",
      requestedByUserId: f.owner.id,
      target: { type: "channel", id: channel?.id, title: "lancamento" },
      params: { name: "lancamento" },
    });
    const deps = { db: f.db, pubsub: f.pubsub };
    const archived = async () => (await channelNamed(f, "lancamento"))?.archivedAt ?? null;
    await undoAgentAction(deps, f.owner.id, f.org.id, action?.id ?? "");
    expect(await archived()).not.toBeNull();
    await redoAgentAction(deps, f.owner.id, f.org.id, action?.id ?? "");
    expect(await archived()).toBeNull();
    // Someone already wrote there: undoing would hide it.
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: channel?.id ?? "",
      author: { type: "person", userId: bia.id },
      body: "oi!",
    });
    await expect(undoAgentAction(deps, f.owner.id, f.org.id, action?.id ?? "")).rejects.toMatchObject({
      code: "action.changed_since",
    });
    expect(await archived()).toBeNull();
  });

  test("private and with its responsible agent from the start, never made public and closed after", async () => {
    f = await setup();
    const lia = await addLia(f, f.owner.id);
    await addMember(f.db, f.org.id, "member", "bia");
    const ctx = await runFor(f, f.owner.id, "cria um canal privado #diretoria com a bia, a lia cuida dele");
    const out = await call(f, ctx, "create_channel", {
      name: "diretoria",
      private: true,
      people: ["bia"],
      responsible: "@lia",
    });
    expect(out.content).toBe(`Created the private channel #diretoria with bia, @lia, ${lia.name} responsible for it.`);
    const channel = await channelNamed(f, "diretoria");
    expect(channel).toMatchObject({ visibility: "private", leadAgentId: lia.id });
  });

  test("with the rights of the person who asked: a member can't bring an agent they don't own, and nothing is created", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const ctx = await runFor(f, bia.id, "cria o #pesquisa com o dev");
    const refused = await call(f, ctx, "create_channel", { name: "pesquisa", agents: ["@dev"] });
    expect(refused).toMatchObject({
      isError: true,
      content: "Failed: Only an admin or the agent's owner can change where it works",
    });
    expect(await channelNamed(f, "pesquisa")).toBeUndefined();
    expect(await f.db.select().from(schema.agentActions)).toEqual([]);
    // Their own channel, with people, is theirs to make.
    expect(await call(f, ctx, "create_channel", { name: "pesquisa", people: ["ana"] })).toMatchObject({
      content: "Created #pesquisa with ana.",
    });
    expect(await channelNamed(f, "pesquisa")).toMatchObject({ createdByUserId: bia.id });
  });

  test("its input is checked: names, people and agents that aren't there", async () => {
    f = await setup();
    const ctx = await runFor(f, f.owner.id, "cria canais");
    expect(await call(f, ctx, "create_channel", { name: "Lançamento Q4" })).toMatchObject({
      isError: true,
      content: "Failed: channel name: lower-case letters (Latin ones without accents), digits, - or _ (max 80)",
    });
    expect(await call(f, ctx, "create_channel", { name: "general" })).toMatchObject({
      isError: true,
      content: "Failed: #general already exists",
    });
    expect(await call(f, ctx, "create_channel", { name: "x", people: ["zé"] })).toMatchObject({
      isError: true,
      content: 'No one called "zé" in this organization.',
    });
    expect(await call(f, ctx, "create_channel", { name: "x", agents: ["@nobody"] })).toMatchObject({
      isError: true,
      content: "No agent @nobody here.",
    });
    expect((await call(f, ctx, "create_channel", { topic: "sem nome" })).content).toContain("Invalid input");
    expect(await channelNamed(f, "x")).toBeUndefined();
  });

  test(`at most ${MAX_CHANNELS_PER_RUN} channels per run`, async () => {
    f = await setup();
    const ctx = await runFor(f, f.owner.id, "cria seis canais");
    for (let i = 0; i < MAX_CHANNELS_PER_RUN; i++) {
      expect((await call(f, ctx, "create_channel", { name: `canal-${i}` })).isError).toBeUndefined();
    }
    expect(await call(f, ctx, "create_channel", { name: "canal-extra" })).toMatchObject({
      isError: true,
      content: `You already created ${MAX_CHANNELS_PER_RUN} channels in this turn.`,
    });
    expect(await channelNamed(f, "canal-extra")).toBeUndefined();
  });
});

describe("a consulted agent's cards", () => {
  /** @dev answering a note from @lia in their DM; @lia's run answers the person's message in #general. */
  async function consulted(fx: Fixture, userId: string) {
    const lia = await addLia(fx, fx.owner.id);
    const asked = await insertMessage(fx.db, {
      orgId: fx.org.id,
      channelId: fx.general.id,
      author: { type: "person", userId },
      body: "@lia resume o canal de vendas do Slack",
    });
    const [askerRun] = await fx.db
      .insert(schema.agentRuns)
      .values({
        orgId: fx.org.id,
        agentId: lia.id,
        channelId: fx.general.id,
        threadRootId: asked.id,
        triggerMessageId: asked.id,
        trigger: "mention",
        hop: 1,
        status: "running",
      })
      .returning();
    const dm = await openAgentDm(fx.db, fx.org.id, lia.id, fx.agent.id);
    const note = await insertMessage(fx.db, {
      orgId: fx.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: lia.id, runId: askerRun?.id ?? "", hop: 1 },
      body: "Resume o canal de vendas do Slack.",
    });
    const [run] = await fx.db
      .insert(schema.agentRuns)
      .values({
        orgId: fx.org.id,
        agentId: fx.agent.id,
        channelId: dm.id,
        threadRootId: note.id,
        triggerMessageId: note.id,
        trigger: "dm",
        hop: 2,
        status: "running",
      })
      .returning();
    if (!askerRun || !run) throw new Error("no runs");
    const ctx: ToolContext = {
      db: fx.db,
      orgId: fx.org.id,
      agentId: fx.agent.id,
      runId: run.id,
      channelId: dm.id,
      threadRootId: note.id,
      triggerMessageId: note.id,
    };
    const ask = () =>
      fx.db.insert(schema.agentConsultations).values({
        orgId: fx.org.id,
        askerRunId: askerRun.id,
        askerAgentId: lia.id,
        targetAgentId: fx.agent.id,
        channelId: dm.id,
        messageId: note.id,
        targetRunId: run.id,
        waitId: `async:${crypto.randomUUID()}`,
        question: note.body,
        kind: "note",
        chain: [lia.id],
        expiresAt: new Date(Date.now() + 15 * 60_000),
      });
    return { ctx, dm, ask };
  }

  test("go where the person asked, never into the agents' DM; with nobody behind it, nothing is posted", async () => {
    f = await setup();
    const { ctx, dm, ask } = await consulted(f, f.owner.id);
    // A note that isn't a row (nobody to trace it to): the card would reach nobody.
    const lost = await call(f, ctx, "offer_connect_app", { app: "linear", why: "Para ler as tarefas." });
    expect(lost).toMatchObject({
      isError: true,
      content: expect.stringContaining("No person reads this conversation"),
    });
    expect(await cards(f)).toEqual([]);
    await ask();
    for (const [name, input] of [
      ["offer_connect_app", { app: "linear", why: "Para ler as tarefas." }],
      ["offer_connect_ai", { what: "claude", why: "Para pensar com o seu plano." }],
      ["offer_invites", { emails: ["bia@example.com"], why: "Ela cuida das vendas." }],
    ] as const) {
      expect((await call(f, ctx, name, input)).isError).toBeUndefined();
    }
    const posted = await cards(f);
    expect(posted).toHaveLength(3);
    for (const card of posted)
      expect({ channelId: card.channelId, threadId: card.threadId }).toEqual({
        channelId: f.general.id,
        threadId: null,
      });
    expect(posted.some((m) => m.channelId === dm.id)).toBe(false);
  });

  test("who may act is read where the card goes: a member's request in a public channel reaches an admin there", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const { ctx, ask } = await consulted(f, bia.id);
    await ask();
    const out = await call(f, ctx, "offer_connect_app", { app: "linear", why: "Para ler as tarefas." });
    expect(out.isError).toBeUndefined();
    // She may connect her own; the team's is an admin's, from the same card.
    expect(out.content).toContain("connects it as their own");
    expect(out.content).toContain("Connecting it for the whole team is an admin's");
    expect((await cards(f)).map((m) => m.channelId)).toEqual([f.general.id]);
  });
});
