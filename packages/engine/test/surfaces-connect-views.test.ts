import { afterEach, describe, expect, test } from "bun:test";
import { ACCOUNTS_PROTOCOL, createMemoryRateLimiter } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  addChannelMember,
  addViewSignIn,
  approvalViewLinks,
  claimLink,
  confirmLink,
  connectAiViewLinks,
  createRole,
  createSetupToolSource,
  createSurfaceViewToolSource,
  decideViewApproval,
  drainOutbox,
  finishConnectView,
  getApproval,
  insertMessage,
  listSurfaceDeliveries,
  lodiFor,
  mintLinkCode,
  notifyApproval,
  openPersonAgentDm,
  openSurfaceView,
  pickViewHave,
  postFromSurface,
  queueSurfaceDelivery,
  setMemberRoles,
  setSurface,
  settleViewKey,
  surfaceViewSession,
  viewApprovalPage,
  viewConnectAiPage,
  viewConnectPage,
  viewHave,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

const { approvals, agentRuns, agentRunSteps, surfaceDeliveries, notifications } = schema;

const SENDER = "sender-6006";
const SURFACE = { id: "example chat", name: "Example Chat", openUrl: "https://chat.example.com/open?text={text}" };

let f: Fixture;
afterEach(async () => {
  setSurface(null);
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** What the model does for each thing the person writes. */
const reply = (req: ModelRequest) => {
  const last = JSON.stringify(req.messages.at(-1)?.content);
  if (last.includes("tool_result")) return { chunks: ["Toque no botão."] };
  if (last.includes("conecta um plano pro dev")) {
    const input = { what: "claude", agents: ["dev"], why: "Para pensar." };
    return { chunks: [], toolUses: [{ name: "offer_connect_ai", input }] };
  }
  if (last.includes("conecta uma ia")) {
    return { chunks: [], toolUses: [{ name: "offer_connect_ai", input: { what: "claude", why: "Para pensar." } }] };
  }
  if (last.includes("conecta o linear")) {
    return { chunks: [], toolUses: [{ name: "offer_connect_app", input: { app: "Linear", why: "Para as tarefas." } }] };
  }
  if (last.includes("conecta o telegram")) {
    return { chunks: [], toolUses: [{ name: "offer_connect_app", input: { app: "Telegram", why: "Para avisar." } }] };
  }
  if (last.includes("conecta o banco")) {
    return { chunks: [], toolUses: [{ name: "offer_connect_app", input: { app: "postgres", why: "Para ler." } }] };
  }
  return { chunks: ["ok"] };
};

async function start() {
  f = await setup({
    rightHand: true,
    toolSources: [createSetupToolSource({}), createSurfaceViewToolSource()],
    reply,
  });
  setSurface({ ...SURFACE, only: null });
}

async function link(userId = f.owner.id, externalId = SENDER) {
  const { code } = await mintLinkCode(f.db, userId, f.org.id);
  const claimed = await claimLink({ db: f.db }, { externalId, display: "+1 555 0100", profileName: null, code });
  await confirmLink({ db: f.db }, userId, claimed.link.id);
  await f.db.delete(surfaceDeliveries);
  return claimed.link.id;
}

const fromSurface = async (text: string, inboundId: string, externalId = SENDER) => {
  const posted = await postFromSurface(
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
  await drainOutbox(f.db, f.handlers);
  return posted;
};

const list = (options: { pages?: boolean; nudges?: boolean } = { pages: true }) =>
  listSurfaceDeliveries({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps }, 10, options);
const tokenOf = (url: string) => url.split("#t=")[1] ?? "";
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code ?? "error",
  );
const results = async (name: string) =>
  (await f.db.select().from(agentRunSteps))
    .filter((s) => s.kind === "tool_result" && s.data.name === name)
    .map((s) => s.data as { content: string; isError: boolean });

/** Opens a view's link as its page would: its session's secret and the session read back. */
async function open(url: string) {
  const { session } = await openSurfaceView(f.db, tokenOf(url));
  return { secret: session, view: await surfaceViewSession(f.db, session) };
}

describe("connect pages asked on a surface turn", () => {
  test("offer_connect_ai sends a connect_ai page instead of being refused, and posts no card", async () => {
    await start();
    await link();
    await fromSurface("conecta uma ia", "in-1");
    const [result] = await results("offer_connect_ai");
    expect(result?.isError).toBe(false);
    expect(result?.content).toContain("Never ask for a key");
    expect(result?.content).not.toContain("http");
    // No card in the conversation: the page stands for it.
    const cards = (await f.db.select().from(schema.messages)).filter((m) => m.meta.actionCard);
    expect(cards).toEqual([]);

    // An older service, which asks for no pages, gets none.
    expect((await list({}))[0]?.views).toEqual([]);
    const [delivery] = await list();
    expect(delivery?.views.map((v) => [v.kind, v.title])).toEqual([["connect_ai", "Conectar uma IA"]]);
    const { view } = await open(delivery?.views[0]?.url ?? "");
    const lodi = await lodiFor(f.db, f.org.id);
    expect(view.ai).toEqual({ what: "claude", provider: null, agentIds: [lodi?.id ?? ""] });
    expect(await viewConnectAiPage(f.db, view)).toMatchObject({
      what: "claude",
      canKey: true,
      surface: "Example Chat",
      backUrl: "https://chat.example.com/open?text=",
    });
  });

  test("a connect_ai page keeps every sign-in it began, two begun at once included, the last five", async () => {
    await start();
    await link();
    await fromSurface("conecta uma ia", "in-1");
    const [delivery] = await list();
    const { secret } = await open(delivery?.views[0]?.url ?? "");
    const machineId = crypto.randomUUID();
    const ids = Array.from({ length: 7 }, () => crypto.randomUUID());
    await Promise.all(ids.slice(0, 2).map((loginId) => addViewSignIn(f.db, secret, { machineId, loginId })));
    const both = (await surfaceViewSession(f.db, secret)).signIns?.map((s) => s.loginId);
    expect([...(both ?? [])].sort()).toEqual(ids.slice(0, 2).sort());
    for (const loginId of ids.slice(2)) await addViewSignIn(f.db, secret, { machineId, loginId });
    expect((await surfaceViewSession(f.db, secret)).signIns?.map((s) => s.loginId)).toHaveLength(5);
  });

  test("offer_connect_app sends a connect page: the team's for an admin, a member's own otherwise", async () => {
    await start();
    await link();
    await fromSurface("conecta o linear", "in-1");
    const [delivery] = await list();
    expect(delivery?.views.map((v) => v.kind)).toEqual(["connect"]);
    const { view } = await open(delivery?.views[0]?.url ?? "");
    // With its mark, as the connectors store shows it: the page names it by its logo too.
    expect(viewConnectPage(view)).toMatchObject({
      connector: "linear",
      label: "Linear",
      iconUrl: "/connectors/linear.svg",
      brandColor: "#5E6AD2",
      personal: false,
      way: "oauth",
    });

    const bea = await addMember(f.db, f.org.id, "member", "bea");
    await link(bea.id, "sender-bea");
    await fromSurface("conecta o linear", "in-2", "sender-bea");
    const mine = (await list()).find((d) => d.externalId === "sender-bea");
    const page = await open(mine?.views[0]?.url ?? "");
    expect(page.view.app).toMatchObject({ connector: "linear", personal: true });
  });

  test("an app that connects with a key alone gets no page it can't finish: the reply says where it is typed", async () => {
    await start();
    await link();
    await fromSurface("conecta o telegram", "in-1");
    const [result] = await results("offer_connect_app");
    expect(result?.isError).toBe(true);
    expect(result?.content).toContain("Telegram connects with a key");
    const cards = (await f.db.select().from(schema.messages)).filter((m) => m.meta.actionCard);
    expect(cards).toEqual([]);
    expect((await list()).flatMap((d) => d.views)).toEqual([]);
  });

  test("a database takes its connection string on a connect page, the team's: refused for a member", async () => {
    await start();
    await link();
    await fromSurface("conecta o banco", "in-1");
    const [delivery] = await list();
    const { view } = await open(delivery?.views[0]?.url ?? "");
    expect(viewConnectPage(view)).toMatchObject({ connector: "database", personal: false, way: "database" });

    const bea = await addMember(f.db, f.org.id, "member", "bea");
    await link(bea.id, "sender-bea");
    await fromSurface("conecta o banco", "in-2", "sender-bea");
    const refused = (await results("offer_connect_app")).at(-1);
    expect(refused?.isError).toBe(true);
    expect(refused?.content).toContain("for admins");
  });

  test("finishing a page ends it and says so in the chat, once", async () => {
    await start();
    await link();
    await fromSurface("conecta uma ia", "in-1");
    const [delivery] = await list();
    const url = delivery?.views[0]?.url ?? "";
    expect(url).toMatch(/\/v\/connect-ai#t=/);
    // Opened on a phone, reloaded, and again on a computer: each a page of its own.
    const page = await open(url);
    const reloaded = await open(url);
    const other = await open(url);
    await f.db.delete(surfaceDeliveries);
    await finishConnectView({ db: f.db, pubsub: f.pubsub }, page.secret, page.view, "Claude");
    // Done on one, every page of the link ends, and the link says it was done.
    for (const p of [page, reloaded, other]) expect(await codeOf(surfaceViewSession(f.db, p.secret))).toBe("view.gone");
    expect(await codeOf(openSurfaceView(f.db, tokenOf(url)))).toBe("view.done");
    expect(await codeOf(finishConnectView({ db: f.db }, other.secret, other.view, "Claude"))).toBe("view.gone");
    await drainOutbox(f.db, f.handlers);
    const told = await list();
    expect(told.map((d) => d.text)).toEqual([
      "Claude está conectado. Nada do que você digitou lá passou por esta conversa.",
    ]);
  });

  test("two pages of one link finishing at once: only one does", async () => {
    await start();
    await link();
    await fromSurface("conecta uma ia", "in-1");
    const [delivery] = await list();
    const url = delivery?.views[0]?.url ?? "";
    const a = await open(url);
    const b = await open(url);
    const ends = await Promise.all(
      [a, b].map((p) => codeOf(finishConnectView({ db: f.db }, p.secret, p.view, "Claude"))),
    );
    expect(ends.sort()).toEqual(["ok", "view.gone"]);
  });
});

describe("approval pages", () => {
  /**
   * A request of the right hand's the surface has no buttons for, waiting on the owner, with its card delivered to
   * their link and its notification, as a surface turn leaves one.
   */
  async function waiting() {
    await start();
    const linkId = await link();
    const lodi = await lodiFor(f.db, f.org.id);
    if (!lodi) throw new Error("no right hand");
    const channel = await openPersonAgentDm(f.db, f.org.id, f.owner.id, lodi.id);
    const [asked] = await f.db
      .insert(approvals)
      .values({
        orgId: f.org.id,
        agentId: lodi.id,
        channelId: channel.id,
        threadRootId: crypto.randomUUID(),
        toolUseId: `tu_${crypto.randomUUID()}`,
        tool: "fixture_deploy",
        scope: "",
        params: { target: "prod" },
        actionHash: crypto.randomUUID(),
        title: "Deploy to prod",
        expiresAt: new Date(Date.now() + 3_600_000),
      })
      .returning();
    if (!asked) throw new Error("no approval");
    const ask = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: channel.id,
      author: { type: "person", userId: f.owner.id },
      body: "publica",
      meta: { via: { kind: "surface", surface: "example chat", linkId } },
    });
    const [run] = await f.db
      .insert(agentRuns)
      .values({
        orgId: f.org.id,
        agentId: lodi.id,
        channelId: channel.id,
        threadRootId: ask.id,
        triggerMessageId: ask.id,
        trigger: "dm",
        hop: 1,
        status: "waiting_approval",
      })
      .returning();
    const card = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: channel.id,
      author: { type: "agent", agentId: lodi.id, runId: run?.id ?? "", hop: 1 },
      body: `Approval request: ${asked.title}`,
      meta: { bodyCode: "approval_request", bodyParams: { title: asked.title }, approvalId: asked.id },
    });
    await f.db.update(approvals).set({ messageId: card.id }).where(eq(approvals.id, asked.id));
    expect(await queueSurfaceDelivery(f.db, f.org.id, card.id)).toBe(true);
    await notifyApproval({ db: f.db, pubsub: f.pubsub }, { ...asked, messageId: card.id }, [f.owner.id]);
    return { linkId, asked };
  }

  test("an approval with no buttons goes out as its page, in place of the app's link", async () => {
    const { asked } = await waiting();
    // An older service gets the card's link to the app, as before.
    const [before] = await list({});
    expect([before?.approval, before?.card?.kind, before?.views]).toEqual([null, "approval", []]);
    const [delivery] = await list();
    expect([delivery?.approval, delivery?.card]).toEqual([null, null]);
    expect(delivery?.views.map((v) => v.kind)).toEqual(["approval"]);

    const page = await open(delivery?.views[0]?.url ?? "");
    const shown = await viewApprovalPage(f.db, page.view);
    expect([shown.approval.id, shown.approval.canDecide, shown.agent, shown.surface]).toEqual([
      asked.id,
      true,
      "Lodi",
      "Example Chat",
    ]);

    const decide = (decision: "approve" | "refuse") =>
      decideViewApproval({ db: f.db, pubsub: f.pubsub }, page.secret, page.view, { decision });
    // An email's files are in the page's title, so one with files is decided here too.
    const email = { tool: "mail_own_send", params: { file_ids: [crypto.randomUUID()] } };
    await f.db.update(approvals).set(email).where(eq(approvals.id, asked.id));
    expect(await decide("approve")).toEqual({ status: "approved" });
    const [decided] = await f.db.select().from(approvals).where(eq(approvals.id, asked.id));
    expect([decided?.status, decided?.decidedByUserId]).toEqual(["approved", f.owner.id]);
    // The page takes one decision.
    expect(await codeOf(surfaceViewSession(f.db, page.secret))).toBe("view.gone");
  });

  test("only someone who may decide it gets its page, and a decided one gets none", async () => {
    const { asked } = await waiting();
    const [delivery] = await list();
    const page = await open(delivery?.views[0]?.url ?? "");
    // Bea reads the channel it was asked in, and may not decide it.
    const bea = await addMember(f.db, f.org.id, "member", "bea");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bea.id });
    await f.db.update(approvals).set({ channelId: f.general.id }).where(eq(approvals.id, asked.id));
    const beaLink = await link(bea.id, "sender-bea");
    expect(await getApproval(f.db, bea.id, f.org.id, asked.id)).toMatchObject({ status: "pending", canDecide: false });
    expect(await approvalViewLinks(f.db, f.org.id, { id: beaLink, userId: bea.id }, asked.id, "en")).toEqual([]);
    await f.db.update(approvals).set({ status: "refused" }).where(eq(approvals.id, asked.id));
    expect(await codeOf(surfaceViewSession(f.db, page.secret))).toBe("view.gone");
    expect(
      await approvalViewLinks(f.db, f.org.id, { id: page.view.linkId, userId: f.owner.id }, asked.id, "en"),
    ).toEqual([]);
  });

  test("a command that takes a certificate has no page: the app shows the command whole", async () => {
    const { linkId, asked } = await waiting();
    const link = { id: linkId, userId: f.owner.id };
    await f.db.update(approvals).set({ tool: "run_code", title: "Run bash code" }).where(eq(approvals.id, asked.id));
    expect(await approvalViewLinks(f.db, f.org.id, link, asked.id, "en")).toHaveLength(1);
    const title = "Use the certificate ACME_SIGNING";
    await f.db.update(approvals).set({ title }).where(eq(approvals.id, asked.id));
    expect(await approvalViewLinks(f.db, f.org.id, link, asked.id, "en")).toEqual([]);
  });

  test("a nudge carries a page for each request that waits on the person", async () => {
    const { linkId, asked } = await waiting();
    await f.db.delete(surfaceDeliveries);
    const [waits] = await f.db.select().from(notifications).where(eq(notifications.kind, "approval"));
    expect(waits?.waiting).toBe(true);
    await f.db.update(notifications).set({ createdAt: new Date(Date.now() - 3_600_000) });
    await f.db
      .insert(surfaceDeliveries)
      .values({ orgId: f.org.id, linkId, kind: "nudge", messageId: null, messageCreatedAt: null });
    const [nudge] = await list({ pages: true, nudges: true });
    expect(nudge?.kind).toBe("nudge");
    expect(nudge?.views.map((v) => v.kind)).toEqual(["approval"]);
    const page = await open(nudge?.views[0]?.url ?? "");
    expect(page.view.targetId).toBe(asked.id);
    // Without pages, the nudge is as before.
    await f.db
      .insert(surfaceDeliveries)
      .values({ orgId: f.org.id, linkId, kind: "nudge", messageId: null, messageCreatedAt: null });
    const plain = (await list({ nudges: true })).filter((d) => d.kind === "nudge");
    expect(plain.every((d) => d.views.length === 0)).toBe(true);
  });

  test("a request asked in a confidential thread goes on a nudge with no word of its title", async () => {
    const { linkId } = await waiting();
    await f.db.delete(surfaceDeliveries);
    // As `notifyApproval` keeps one from a confidential thread (ADR 0190).
    await f.db
      .update(notifications)
      .set({ latest: { title: "", text: "" }, createdAt: new Date(Date.now() - 3_600_000) });
    await f.db
      .insert(surfaceDeliveries)
      .values({ orgId: f.org.id, linkId, kind: "nudge", messageId: null, messageCreatedAt: null });
    const [nudge] = await list({ pages: true, nudges: true });
    expect(nudge?.views.map((v) => [v.kind, v.title])).toEqual([["approval", "Aprovar ou recusar um pedido"]]);
    expect(JSON.stringify(nudge)).not.toContain("Deploy to prod");
  });
});

describe("a connect_ai page offers what the app's Connect an AI does", () => {
  const ACCOUNT = "0193dddd-0000-4000-8000-0000000000a1";

  /**
   * A page a no-AI card offers for Dev, opened, with a second key in the workspace (OpenAI's). `as`: the person it is
   * offered to (on a chat of their own), given the roles it names first; Ana, the owner, by default.
   */
  async function forDev(as?: { name: string; permissions: string[] }) {
    await start();
    let userId = f.owner.id;
    if (as) {
      const role = await createRole(f.db, f.owner.id, f.org.id, {
        name: `${as.name} role`,
        permissions: as.permissions,
      });
      const user = await addMember(f.db, f.org.id, "member", as.name);
      await setMemberRoles(f.db, f.owner.id, f.org.id, user.id, [role.id]);
      userId = user.id;
    }
    const linkId = await link(userId, as ? `sender-${as.name}` : SENDER);
    const card = { id: crypto.randomUUID(), agentId: f.agent.id };
    const [minted] = await connectAiViewLinks(f.db, f.org.id, { id: linkId, userId }, card, "en");
    const [row] = await f.db
      .select()
      .from(schema.providerCredentials)
      .where(eq(schema.providerCredentials.id, f.credential.id));
    if (!row || !minted) throw new Error("fixture");
    const [openai] = await f.db
      .insert(schema.providerCredentials)
      .values({ ...row, id: crypto.randomUUID(), provider: "openai", label: "Team OpenAI" })
      .returning();
    if (!openai) throw new Error("no key");
    return { page: await open(minted.url), openai };
  }
  const held = (key: { id: string; label: string }) => ({ id: key.id, provider: "openai" as const, label: key.label });
  const agentRow = async (id = f.agent.id) =>
    (await f.db.select().from(schema.agents).where(eq(schema.agents.id, id)))[0];

  test("a key saved there goes on the agent it was offered for, with a model the key runs", async () => {
    const { page, openai } = await forDev();
    await settleViewKey({ db: f.db }, page.view, {
      id: openai.id,
      provider: "openai",
      label: "Team OpenAI",
    });
    expect(await agentRow()).toMatchObject({ brain: "model", credentialId: openai.id, model: "auto" });
  });

  test("offered by the right hand, a key saved there is the workspace's AI", async () => {
    await start();
    await link();
    await fromSurface("conecta uma ia", "in-1");
    const [delivery] = await list();
    const { view } = await open(delivery?.views[0]?.url ?? "");
    const lodi = await lodiFor(f.db, f.org.id);
    await f.db
      .update(schema.agents)
      .set({ credentialId: null })
      .where(eq(schema.agents.id, lodi?.id ?? ""));
    await settleViewKey({ db: f.db }, view, f.credential);
    expect((await agentRow(lodi?.id))?.credentialId).toBe(f.credential.id);
  });

  /** Dev on a paired computer with Ana's Claude plan signed in there, as an account. */
  async function withAccount() {
    const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "mac",
      protocol: ACCOUNTS_PROTOCOL,
      exec: true,
    });
    await f.db
      .update(schema.machines)
      .set({ executors: { claude: { version: "2.1.304", loggedIn: true }, detectedAt: new Date().toISOString() } })
      .where(eq(schema.machines.id, paired.machineId));
    await f.db.update(schema.agents).set({ machineId: paired.machineId }).where(eq(schema.agents.id, f.agent.id));
    await f.db.insert(schema.machineAccounts).values({
      id: ACCOUNT,
      orgId: f.org.id,
      machineId: paired.machineId,
      kind: "claude_code",
      label: "Work Claude",
      status: "active",
      createdBy: f.owner.id,
    });
    return paired.machineId;
  }

  test("the agent's accounts and the workspace's keys are listed, and one tap uses an account, then the page ends", async () => {
    const { page } = await forDev();
    await withAccount();
    const have = await viewHave({ db: f.db }, page.view);
    expect(have?.accounts.map((a) => a.id)).toEqual([ACCOUNT]);
    expect(have?.keys.map((k) => k.label).sort()).toEqual(["Team OpenAI", "main"]);

    // Only what the page lists: someone else's key id is refused.
    const deps = { db: f.db, pubsub: f.pubsub };
    expect(await codeOf(pickViewHave(deps, page.secret, page.view, { credentialId: crypto.randomUUID() }))).toBe(
      "view.not_allowed",
    );
    expect(await pickViewHave(deps, page.secret, page.view, { account: ACCOUNT })).toEqual({ label: "Work Claude" });
    expect(await agentRow()).toMatchObject({ brain: "claude_code", brainAccountId: ACCOUNT });
    expect(await codeOf(surfaceViewSession(f.db, page.secret))).toBe("view.gone");
  });

  test("a workspace key the person already has goes on the agent, and the page ends", async () => {
    const { page, openai } = await forDev();
    const used = await pickViewHave({ db: f.db, pubsub: f.pubsub }, page.secret, page.view, {
      credentialId: openai.id,
    });
    expect(used).toEqual({ label: "Team OpenAI" });
    expect(await agentRow()).toMatchObject({ credentialId: openai.id, model: "auto" });
    expect(await codeOf(surfaceViewSession(f.db, page.secret))).toBe("view.gone");
  });

  test("a key saved by someone who may add keys but not set up the agent stays the workspace's, and the chat hears it", async () => {
    const { page, openai } = await forDev({ name: "kim", permissions: ["manage_credentials"] });
    const deps = { db: f.db, pubsub: f.pubsub };
    await f.db.delete(surfaceDeliveries);
    expect(
      await codeOf(
        finishConnectView(deps, page.secret, page.view, "Team OpenAI", (db) =>
          settleViewKey({ db }, page.view, held(openai)),
        ),
      ),
    ).toBe("ok");
    // Dev keeps the key it had, as the app's refusal leaves it; the page has ended and the chat says so.
    expect((await agentRow())?.credentialId).toBe(f.credential.id);
    expect(await codeOf(surfaceViewSession(f.db, page.secret))).toBe("view.gone");
    await drainOutbox(f.db, f.handlers);
    expect((await list()).map((d) => d.text).join(" ")).toContain("Team OpenAI");
  });

  test("a deleted agent's page settles a key saved there as for every agent", async () => {
    const { page, openai } = await forDev();
    await f.db.update(schema.agents).set({ deletedAt: new Date() }).where(eq(schema.agents.id, f.agent.id));
    const deps = { db: f.db, pubsub: f.pubsub };
    expect(
      await codeOf(
        finishConnectView(deps, page.secret, page.view, "Team OpenAI", (db) =>
          settleViewKey({ db }, page.view, held(openai)),
        ),
      ),
    ).toBe("ok");
    expect((await agentRow())?.credentialId).toBe(f.credential.id);
  });

  test("a step the app refuses leaves the page open to say why: an account another agent thinks with, not taken", async () => {
    const { page } = await forDev();
    await withAccount();
    const [dev] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    if (!dev) throw new Error("fixture");
    await f.db.insert(schema.agents).values({
      ...dev,
      id: crypto.randomUUID(),
      handle: "qa",
      name: "QA",
      brain: "claude_code",
      brainAccountId: ACCOUNT,
    });
    const deps = { db: f.db, pubsub: f.pubsub };
    expect(await codeOf(pickViewHave(deps, page.secret, page.view, { account: ACCOUNT }))).toBe("account.in_use");
    expect((await surfaceViewSession(f.db, page.secret)).kind).toBe("connect_ai");
    expect(await agentRow()).toMatchObject({ brain: "model", brainAccountId: null });
    // Taken from QA, as the app's "move" does: now it ends.
    expect(await pickViewHave(deps, page.secret, page.view, { account: ACCOUNT, move: true })).toEqual({
      label: "Work Claude",
    });
    expect(await codeOf(surfaceViewSession(f.db, page.secret))).toBe("view.gone");
  });

  test("someone who may not add keys is listed none and may use none", async () => {
    await start();
    const role = await createRole(f.db, f.owner.id, f.org.id, { name: "Leads", permissions: ["manage_agents"] });
    const lu = await addMember(f.db, f.org.id, "member", "lu");
    await setMemberRoles(f.db, f.owner.id, f.org.id, lu.id, [role.id]);
    await link(lu.id, "sender-lu");
    await fromSurface("conecta um plano pro dev", "in-1", "sender-lu");
    const [delivery] = await list();
    const page = await open(delivery?.views[0]?.url ?? "");
    expect(page.view.kind === "connect_ai" && page.view.ai?.agentIds).toEqual([f.agent.id]);
    const have = await viewHave({ db: f.db }, page.view);
    expect(have?.keys).toEqual([]);
    expect(
      await codeOf(
        pickViewHave({ db: f.db, pubsub: f.pubsub }, page.secret, page.view, { credentialId: f.credential.id }),
      ),
    ).toBe("view.not_allowed");
    expect((await surfaceViewSession(f.db, page.secret)).kind).toBe("connect_ai");
  });

  test("offered for several agents: only accounts shared across them, and no key", async () => {
    const { page } = await forDev();
    await withAccount();
    const lodi = await lodiFor(f.db, f.org.id);
    const view = { ...page.view, ai: { ...page.view.ai, agentIds: [f.agent.id, lodi?.id ?? ""] } };
    const have = await viewHave({ db: f.db }, view as typeof page.view);
    expect(have?.keys).toEqual([]);
    // Ana's plan thinks for Dev alone: offered with Dev only, it is listed (above).
    expect(have?.accounts.map((a) => a.id)).not.toContain(ACCOUNT);
  });

  test("offered by the right hand, a key the person already has becomes the workspace's AI", async () => {
    await start();
    await link();
    await fromSurface("conecta uma ia", "in-1");
    const [delivery] = await list();
    const page = await open(delivery?.views[0]?.url ?? "");
    const lodi = await lodiFor(f.db, f.org.id);
    await f.db
      .update(schema.agents)
      .set({ credentialId: null })
      .where(eq(schema.agents.id, lodi?.id ?? ""));
    const used = await pickViewHave({ db: f.db, pubsub: f.pubsub }, page.secret, page.view, {
      credentialId: f.credential.id,
    });
    expect(used.label).toBe(f.credential.label);
    expect((await agentRow(lodi?.id))?.credentialId).toBe(f.credential.id);
  });
});
