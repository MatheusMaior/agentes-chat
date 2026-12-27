import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  type AgentStatusLine,
  addChannelMember,
  createAgent,
  notify,
  openDm,
  postPersonMessage,
  watchChatOf,
  watchSnapshotOf,
  watchStatusLine,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/** What the Apple Watch app shows (ADR 0279): the Live Activity's list, worded, with looks, approvals and the team. */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const { agentRuns, agents, approvals } = schema;

/** Ana asks @dev in #general; its run is at work, long enough to show. */
async function anaAsksDev() {
  const asked = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev olha os bugs",
  });
  const [run] = await f.db.select().from(agentRuns).where(eq(agentRuns.triggerMessageId, asked.id));
  if (!run) throw new Error("no run");
  const now = new Date();
  await f.db
    .update(agentRuns)
    .set({ status: "running", startedAt: new Date(now.getTime() - 2 * 60_000), heartbeatAt: now })
    .where(eq(agentRuns.id, run.id));
  return { asked, run };
}

describe("watchSnapshotOf", () => {
  test("the work a person is behind, worded in their language, with the agent's look", async () => {
    f = await setup();
    const { asked, run } = await anaAsksDev();
    await f.db
      .update(agents)
      .set({
        statusSource: "auto",
        statusKind: "browsing",
        statusRunId: run.id,
        appearance: { color: "violet", eyes: "wide", accessory: "crown" },
      })
      .where(eq(agents.id, f.agent.id));

    const snapshot = await watchSnapshotOf(f.db, f.owner.id, "pt-BR");
    expect(snapshot.v).toBe(1);
    expect(snapshot.now).toEqual([
      {
        kind: "working",
        agentId: f.agent.id,
        agentName: "Dev",
        orgId: f.org.id,
        where: "#general",
        channelId: f.general.id,
        threadId: null,
        messageId: asked.id,
        since: expect.any(Number),
        resumesAt: null,
        line: "Navegando na web",
        look: { color: "violet", eyes: "wide", accessory: "crown" },
        approval: null,
      },
    ]);
    // English for an English watch.
    expect((await watchSnapshotOf(f.db, f.owner.id, "en")).now[0]?.line).toBe("Browsing the web");
    expect(snapshot.orgs).toEqual([{ id: f.org.id, name: f.org.name, logo: null, accent: null }]);
  });

  test("an approval waiting on the person comes with what to decide", async () => {
    f = await setup();
    const [approval] = await f.db
      .insert(approvals)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: crypto.randomUUID(),
        toolUseId: "tool-1",
        tool: "github_merge",
        scope: "github:pr.merge",
        params: { pr: 42 },
        actionHash: "hash",
        title: "Merge PR #42 into main",
        why: "Os testes passaram e o PR foi revisado.",
        ownerUserId: f.owner.id,
        expiresAt: new Date(Date.now() + 3600_000),
      })
      .returning();
    if (!approval) throw new Error("no approval");
    await notify(
      { db: f.db, pubsub: f.pubsub },
      {
        orgId: f.org.id,
        userIds: [f.owner.id],
        kind: "approval",
        groupKey: `approval:${approval.id}`,
        waiting: true,
        actor: { type: "agent", id: f.agent.id },
        source: { channelId: f.general.id, label: "general", approvalId: approval.id },
        latest: { text: approval.why, title: approval.title },
      },
    );

    const [item] = (await watchSnapshotOf(f.db, f.owner.id, "pt-BR")).now;
    expect(item?.kind).toBe("approval");
    expect(item?.line).toBe("Os testes passaram e o PR foi revisado.");
    expect(item?.approval).toEqual({
      id: approval.id,
      title: "Merge PR #42 into main",
      why: "Os testes passaram e o PR foi revisado.",
      expiresAt: approval.expiresAt.getTime(),
    });

    // One to read first can't be read whole there: nothing to decide on the wrist, and its line still says what it is.
    const origin = { kind: "unattended", stranger: true, inside: true } as const;
    await f.db.update(approvals).set({ origin }).where(eq(approvals.id, approval.id));
    const [toRead] = (await watchSnapshotOf(f.db, f.owner.id, "en")).now;
    expect(toRead?.kind).toBe("approval");
    expect(toRead?.approval).toBeNull();
    expect(toRead?.line).toBe(approval.title);

    // Nor a command that takes a certificate: the wrist shows its name and the agent's reason, never the command.
    const title = "Use the certificate ACME_SIGNING";
    await f.db.update(approvals).set({ origin: null, tool: "run_code", title }).where(eq(approvals.id, approval.id));
    const [signs] = (await watchSnapshotOf(f.db, f.owner.id, "en")).now;
    expect(signs?.kind).toBe("approval");
    expect(signs?.approval).toBeNull();

    // Nor an email with files, whose names may not fit: each has to be seen before a yes.
    const files = { tool: "mail_own_send", params: { file_ids: [crypto.randomUUID()] }, origin: null };
    await f.db.update(approvals).set(files).where(eq(approvals.id, approval.id));
    const [withFiles] = (await watchSnapshotOf(f.db, f.owner.id, "en")).now;
    expect(withFiles).toMatchObject({ kind: "approval", approval: null });
    // The ones a forward takes from the original are named by its card alone.
    const detail = "From: ana@example.com\nTo: bia@example.com\nSubject: Fwd: Plan\nFile: - - 3 plan.pdf\n\nHere it is";
    await f.db
      .update(approvals)
      .set({ tool: "mail_box_forward", params: {}, detail })
      .where(eq(approvals.id, approval.id));
    const [forwarded] = (await watchSnapshotOf(f.db, f.owner.id, "en")).now;
    expect(forwarded).toMatchObject({ kind: "approval", approval: null });

    // Decided elsewhere: nothing left to decide on the wrist.
    await f.db.update(approvals).set({ status: "approved" }).where(eq(approvals.id, approval.id));
    const after = (await watchSnapshotOf(f.db, f.owner.id, "pt-BR")).now[0];
    expect(after?.approval ?? null).toBeNull();
  });

  test("the team: the agents the person can talk to, at work first; an archived one never", async () => {
    f = await setup();
    const make = async (name: string) => {
      const agent = await createAgent(
        f.db,
        f.owner.id,
        f.org.id,
        { name, handle: name.toLowerCase(), role: "Helper", instructions: "Help.", credentialId: f.credential.id },
        { model: "claude-sonnet-5-5" },
      );
      await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: agent.id });
      return agent;
    };
    await make("Iris");
    const gone = await make("Zed");
    await f.db.update(agents).set({ archivedAt: new Date() }).where(eq(agents.id, gone.id));
    await anaAsksDev();

    const { team } = await watchSnapshotOf(f.db, f.owner.id, "pt-BR");
    expect(team[0]).toEqual(expect.objectContaining({ id: f.agent.id, name: "Dev", working: true, orgId: f.org.id }));
    expect(typeof team[0]?.role).toBe("string");
    expect(team.map((a) => a.name)).toContain("Iris");
    expect(team.map((a) => a.name)).not.toContain("Zed");
    for (const a of team)
      expect(a.look).toEqual({ color: expect.any(String), eyes: expect.any(String), accessory: expect.any(String) });
  });

  test("people: who wrote the person and isn't read yet first, then who is here; never the person", async () => {
    f = await setup();
    const lia = await addMember(f.db, f.org.id, "member", "Lia");
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    const dm = await openDm(f.db, lia.id, f.org.id, { userId: f.owner.id });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, lia.id, f.org.id, dm.id, {
      body: "Pode revisar o **post**?",
    });

    const { people } = await watchSnapshotOf(f.db, f.owner.id, "pt-BR", { online: async () => [bia.id] });
    const names = people.map((p) => p.name);
    expect(names.slice(0, 2)).toEqual(["Lia", "Bia"]);
    expect(people.map((p) => p.id)).not.toContain(f.owner.id);
    expect(people[0]).toEqual({
      id: lia.id,
      orgId: f.org.id,
      name: "Lia",
      photo: null,
      presence: "offline",
      status: null,
      dmId: dm.id,
      unread: 1,
      line: "Pode revisar o post?",
      lastAt: expect.any(Number),
    });
    expect(people[1]).toEqual(expect.objectContaining({ presence: "online", dmId: null, unread: 0, line: null }));
  });

  test("conversations: unread first, a DM with who it is with; then the channels the person is in", async () => {
    f = await setup();
    const lia = await addMember(f.db, f.org.id, "member", "Lia");
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "bom dia" });
    const dm = await openDm(f.db, lia.id, f.org.id, { userId: f.owner.id });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, lia.id, f.org.id, dm.id, { body: "Pode revisar?" });

    const { chats } = await watchSnapshotOf(f.db, f.owner.id, "pt-BR");
    expect(chats[0]).toEqual({
      id: dm.id,
      orgId: f.org.id,
      kind: "dm",
      name: "Lia",
      with: { type: "person", id: lia.id, look: null, photo: null },
      unread: 1,
      mentions: 1,
      muted: false,
      last: { author: "Lia", mine: false, text: "Pode revisar?", media: null, at: expect.any(Number) },
    });
    const general = chats.find((c) => c.id === f.general.id);
    expect(general).toEqual(
      expect.objectContaining({
        kind: "channel",
        name: "#general",
        with: null,
        last: expect.objectContaining({ author: "", mine: true, text: "bom dia" }),
      }),
    );
  });

  test("one conversation as the wrist reads it: oldest first, who wrote each; only for who reads it", async () => {
    f = await setup();
    const lia = await addMember(f.db, f.org.id, "member", "Lia");
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    const dm = await openDm(f.db, lia.id, f.org.id, { userId: f.owner.id });
    const post = (userId: string, body: string, clientId?: string) =>
      postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, dm.id, { body, clientId });
    await post(lia.id, "Pode revisar o **post**?", "lia-1");
    await post(f.owner.id, "Claro", "wrist-1");

    const chat = await watchChatOf(f.db, f.owner.id, f.org.id, dm.id);
    expect(chat).toEqual(expect.objectContaining({ id: dm.id, orgId: f.org.id, kind: "dm", name: "Lia" }));
    // Only your own message says the id it went with: a voice message sent from the wrist is found by it.
    expect(chat.messages.map((m) => [m.author.name, m.mine, m.text, m.clientId])).toEqual([
      ["Lia", false, "Pode revisar o **post**?", null],
      [f.owner.name, true, "Claro", "wrist-1"],
    ]);
    expect(chat.messages[0]?.author).toEqual({ type: "person", id: lia.id, name: "Lia", look: null, photo: null });
    await expect(watchChatOf(f.db, bia.id, f.org.id, dm.id)).rejects.toThrow();
  });

  test("a status line in the person's language; its own words as written; nothing when it says nothing", () => {
    const status = (line: Partial<AgentStatusLine>): AgentStatusLine => ({
      by: "auto",
      text: null,
      kind: null,
      subject: null,
      emoji: null,
      until: null,
      ...line,
    });
    expect(watchStatusLine("pt-BR", status({ kind: "coding" }))).toBe("Programando");
    expect(watchStatusLine("en", status({ kind: "connector", subject: "Stripe" }))).toBe("Using Stripe");
    expect(watchStatusLine("pt-BR", status({ by: "self", text: "Fechando o mês" }))).toBe("Fechando o mês");
    expect(watchStatusLine("pt-BR", null)).toBeNull();
  });
});
