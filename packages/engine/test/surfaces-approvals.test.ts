import { afterEach, expect, test } from "bun:test";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { and, eq, isNull, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  claimLink,
  confirmLink,
  createOrganization,
  decideSurfaceApproval,
  drainOutbox,
  insertMessage,
  listSurfaceDeliveries,
  lodiFor,
  mailDetail,
  mintLinkCode,
  openPersonAgentDm,
  postFromSurface,
  postPersonMessage,
  queueSurfaceDelivery,
  removeMember,
  SANDBOX_SCOPE,
  SURFACE_APPROVAL_LINES,
  SURFACE_APPROVAL_MAX,
  setApprovalWording,
  setSurface,
  surfaceApprovalText,
  switchLinkWorkspace,
  type ToolSource,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

const { approvals, agentRuns, auditLog, messages, surfaceDeliveries, surfaceLinks } = schema;

const SENDER = "sender-4004";
const SURFACE = { id: "example chat", name: "Example Chat", openUrl: "https://chat.example.com/open?text={text}" };

let f: Fixture;
/** Vault items made by `deletion` in this test: each has a name of its own. */
let items = 0;
async function start(options: Parameters<typeof setup>[0] = {}) {
  items = 0;
  f = await setup({ rightHand: true, ...options });
  setSurface({ ...SURFACE, only: null });
}
afterEach(async () => {
  setSurface(null);
  setApprovalWording(null);
  await f.close();
});

async function link(userId = f.owner.id, externalId = SENDER) {
  const { code } = await mintLinkCode(f.db, userId, f.org.id);
  const { link } = await claimLink({ db: f.db }, { externalId, display: "+1 555 0100", profileName: null, code });
  await confirmLink({ db: f.db }, userId, link.id);
  // The "linked" notice is not under test here.
  await f.db.delete(surfaceDeliveries);
  return link.id;
}

const fromSurface = (text: string, inboundId: string) =>
  postFromSurface(
    {
      db: f.db,
      pubsub: f.pubsub,
      judge: f.context.judge,
      artifacts: f.artifactDeps,
      voice: null,
      rateLimiter: createMemoryRateLimiter(),
    },
    { externalId: SENDER, inboundId, text, files: [] },
  );

const deps = () => ({ db: f.db, pubsub: f.pubsub });
/** The answer without the link it was decided through, which only the test of several accounts looks at. */
const decide = (approvalId: string, decision: "approve" | "refuse" = "approve", externalId = SENDER) =>
  decideSurfaceApproval(deps(), { externalId, approvalId, decision }).then(({ link: _, ...answer }) => answer);
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code,
  );

const toolResults = async () =>
  (await f.db.select().from(schema.agentRunSteps))
    .filter((s) => s.kind === "tool_result")
    .map((s) => s.data as { name: string; content: string; isError: boolean });

test("a surface turn messages a teammate at once, as a turn in the app does: nothing to approve", async () => {
  await start({
    chatTools: true,
    reply: (req: ModelRequest) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) return { chunks: ["Mandei."] };
      if (last.includes("manda um oi")) {
        return { chunks: [], toolUses: [{ name: "send_dm", input: { person: "bea", text: "Oi, Bea!" } }] };
      }
      return { chunks: ["ok"] };
    },
  });
  const bea = await addMember(f.db, f.org.id, "member", "bea");
  await link();
  const lodi = await lodiFor(f.db, f.org.id);
  if (!lodi) throw new Error("no right hand");
  const sentTo = async () => {
    const dm = await openPersonAgentDm(f.db, f.org.id, bea.id, lodi.id);
    return (await f.db.select().from(messages).where(eq(messages.channelId, dm.id))).map((m) => m.body);
  };

  // In the app first: what the workspace's rules do with it is the measure.
  const mine = await openPersonAgentDm(f.db, f.org.id, f.owner.id, lodi.id);
  await postPersonMessage(deps(), f.owner.id, f.org.id, mine.id, { body: "manda um oi pra bea" });
  await drainOutbox(f.db, f.handlers);
  expect(await f.db.select().from(approvals)).toEqual([]);
  expect(await sentTo()).toEqual(["Oi, Bea!"]);

  const posted = await fromSurface("manda um oi pra bea de novo", "in-1");
  await drainOutbox(f.db, f.handlers);
  expect(await f.db.select().from(approvals)).toEqual([]);
  expect((await toolResults()).filter((r) => r.name === "send_dm").map((r) => r.isError)).toEqual([false, false]);
  expect(await sentTo()).toEqual(["Oi, Bea!", "Oi, Bea!"]);
  const listed = await listSurfaceDeliveries({ ...deps(), artifacts: f.artifactDeps }, 10);
  expect(listed.map((d) => [d.inReplyTo, d.text, d.card, d.approval])).toEqual([
    [posted.messageId, "Mandei.", null, null],
  ]);
});

/** A connection of the workspace: GitHub's own, or a server connected by address. */
async function connect(connector = "github", toolPrefix = connector, ownerUserId: string | null = null) {
  const [row] = await f.db
    .insert(schema.connectorConnections)
    .values({
      orgId: f.org.id,
      connector,
      toolPrefix,
      label: toolPrefix,
      ownerUserId,
      serverUrl: "https://mcp.example.com/",
      authType: "none",
    })
    .returning();
  if (!row) throw new Error("no connection");
  return row.id;
}

let mergeOn: string;
const merge: ToolSource = {
  name: "fixture",
  tools: async () => [
    {
      name: "github_merge_pull_request",
      description: "Merge a pull request",
      scope: "github:pr.merge",
      connectionId: mergeOn,
      sensitive: true,
      // As GitHub's own schema: nothing in it refuses an argument it doesn't name.
      inputSchema: { type: "object", properties: { pullNumber: { type: "number" } } },
      describe: (input) => ({ title: `Merge pull request #${String(input.pullNumber)}` }),
      execute: async () => ({ content: "merged" }),
    },
  ],
};

test("what the workspace's rules ask is asked on the surface: delivered with the approval, decided there, and the answer follows", async () => {
  await start({
    toolSources: [merge],
    reply: (req: ModelRequest) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("merged")) return { chunks: ["Pronto, está no ar."] };
      if (last.includes("tool_result")) return { chunks: ["Tudo bem, não fiz."] };
      if (last.includes("faz o merge")) {
        return {
          chunks: [],
          toolUses: [
            {
              name: "github_merge_pull_request",
              input: {
                owner: "acme",
                repo: "app",
                pullNumber: 42,
                why: "The pull request passed review and every check, so it is ready.",
              },
            },
          ],
        };
      }
      return { chunks: ["ok"] };
    },
  });
  // The apps' own words for the title, handed in by the server process: here a stand-in that shows what it was given.
  setApprovalWording(
    (locale, approval) => `[${locale}] ${approval.tool} ${JSON.stringify(approval.params.pullNumber)}`,
  );
  mergeOn = await connect();
  const lodi = await lodiFor(f.db, f.org.id);
  await f.db
    .insert(schema.agentScopes)
    .values({ orgId: f.org.id, agentId: lodi?.id ?? "", scope: "github:pr.merge", connectionId: mergeOn });
  await link();
  const posted = await fromSurface("faz o merge do PR 42", "in-1");
  await drainOutbox(f.db, f.handlers);

  const [asked] = await f.db.select().from(approvals);
  if (!asked) throw new Error("no approval");
  // As the app would ask it: nobody named because of the surface.
  expect([asked.status, asked.approvers]).toEqual(["pending", null]);
  const list = () => listSurfaceDeliveries({ ...deps(), artifacts: f.artifactDeps }, 10);
  const [card, ...more] = await list();
  expect(more).toEqual([]);
  expect(card).toMatchObject({
    inReplyTo: posted.messageId,
    locale: "pt-BR",
    // What the person reads above the two buttons is the surface's own text, never the card's title.
    approval: {
      id: asked.id,
      title: "Fazer merge de um pull request no GitHub\nPull request: acme/app#42\nMétodo de merge: merge",
    },
    // The line in the person's language, never the stored English one.
    text: "Pedido de aprovação: [pt-BR] github_merge_pull_request 42",
  });
  expect(card?.card?.kind).toBe("approval");
  expect(card?.card?.url).toContain(`/org/${f.org.id}/`);

  expect(await decide(asked.id)).toEqual({ outcome: "approved", orgId: f.org.id });
  const [decided] = await f.db.select().from(approvals);
  expect([decided?.status, decided?.decidedByUserId]).toEqual(["approved", f.owner.id]);
  // Recorded as a decision in the app is, with where it was made.
  const [audit] = await f.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.orgId, f.org.id), eq(auditLog.action, "approval.approved")));
  expect(audit).toMatchObject({ actorId: f.owner.id, targetId: asked.id });
  expect(audit?.details).toMatchObject({ tool: "github_merge_pull_request", surface: "example chat" });
  // A second tap does nothing and says so.
  expect(await decide(asked.id)).toEqual({ outcome: "already_decided", orgId: f.org.id });
  expect(await decide(asked.id, "refuse")).toEqual({ outcome: "already_decided", orgId: f.org.id });

  // The run goes on, and what it says arrives like any answer; the decided card offers nothing anymore.
  await drainOutbox(f.db, f.handlers);
  const after = await list();
  expect(after.map((d) => [d.text, d.approval, d.inReplyTo])).toEqual([
    ["Pedido de aprovação: [pt-BR] github_merge_pull_request 42", null, posted.messageId],
    ["Pronto, está no ar.", null, posted.messageId],
  ]);
});

type Asked = Partial<typeof approvals.$inferInsert>;

const ITEM = "Old test";
const ITEM_TEXT = `Apagar um item do Cofre\nNome: ${ITEM}`;
/** Deleting an item of the owner's from the Vault. */
async function deletion(values: Partial<typeof schema.vaultItems.$inferInsert> = {}) {
  const title = items++ === 0 ? ITEM : `${ITEM} ${items}`;
  const [item] = await f.db
    .insert(schema.vaultItems)
    .values({ orgId: f.org.id, kind: "login", title, ownerUserId: f.owner.id, ...values })
    .returning();
  return { tool: "vault_delete", scope: "vault:write", params: { id: item?.id } };
}

/**
 * A request of the right hand in a person's DM with it (the owner's by default), and its card as a surface turn's run
 * posts it.
 */
async function request(values: Asked = {}, userId = f.owner.id) {
  const lodi = await lodiFor(f.db, f.org.id);
  if (!lodi) throw new Error("no right hand");
  const channel = await openPersonAgentDm(f.db, f.org.id, userId, lodi.id);
  const [row] = await f.db
    .insert(approvals)
    .values({
      orgId: f.org.id,
      agentId: lodi.id,
      channelId: channel.id,
      threadRootId: crypto.randomUUID(),
      toolUseId: `tu_${crypto.randomUUID()}`,
      ...(await deletion()),
      actionHash: crypto.randomUUID(),
      title: "Delete an item",
      expiresAt: new Date(Date.now() + 3_600_000),
      ...values,
    })
    .returning();
  if (!row) throw new Error("no approval");
  return { row, lodi, channel, userId };
}

async function cardOf(asked: Awaited<ReturnType<typeof request>>, linkId: string) {
  const ask = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: asked.channel.id,
    author: { type: "person", userId: asked.userId },
    body: "apaga esse item",
    meta: { via: { kind: "surface", surface: "example chat", linkId } },
  });
  const [run] = await f.db
    .insert(agentRuns)
    .values({
      orgId: f.org.id,
      agentId: asked.lodi.id,
      channelId: asked.channel.id,
      threadRootId: ask.id,
      triggerMessageId: ask.id,
      trigger: "dm",
      hop: 1,
      status: "waiting_approval",
    })
    .returning();
  const card = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: asked.channel.id,
    author: { type: "agent", agentId: asked.lodi.id, runId: run?.id ?? "", hop: 1 },
    body: `Approval request: ${asked.row.title}`,
    meta: { bodyCode: "approval_request", bodyParams: { title: asked.row.title }, approvalId: asked.row.id },
  });
  await f.db.update(approvals).set({ messageId: card.id }).where(eq(approvals.id, asked.row.id));
  expect(await queueSurfaceDelivery(f.db, f.org.id, card.id)).toBe(true);
  return card;
}

/** A request delivered to the link with its card and listed there, as one the person reads on the surface. */
async function shown(linkId: string, values: Asked = {}, userId = f.owner.id) {
  const asked = await request(values, userId);
  await cardOf(asked, linkId);
  await listSurfaceDeliveries(deps(), 50);
  return asked;
}

const someoneElse = async () => {
  const other = await addMember(f.db, f.org.id, "member", "Approver");
  return { userIds: [other.id], label: "Approver", requestedBy: f.owner.id, requesterDecides: false, required: true };
};

test("a request that waits on someone else carries nothing to decide, and its line is still in the person's language", async () => {
  await start();
  const linkId = await link();
  const asked = await request({ approvers: await someoneElse() });
  await cardOf(asked, linkId);
  const [listed] = await listSurfaceDeliveries(deps(), 10);
  expect(listed?.approval).toBeNull();
  expect(listed?.card?.kind).toBe("approval");
  // No wording handed in (the engine alone): the stored title, inside the person's own line.
  expect(listed?.text).toBe("Pedido de aprovação: Delete an item");
  expect(JSON.stringify(listed)).not.toContain("surface-page");
});

const firstListed = async () => (await listSurfaceDeliveries(deps(), 10))[0];

test("the buttons come with a text that fits whole: otherwise the card and its link, and no tap decides it", async () => {
  await start();
  const linkId = await link();
  const asked = await shown(linkId);
  const whole = await firstListed();
  expect(whole?.approval).toEqual({ id: asked.row.id, title: ITEM_TEXT });
  // The card's own line stays the one line it was.
  expect(whole?.text).toBe("Pedido de aprovação: Delete an item");

  // To the character.
  const room = SURFACE_APPROVAL_MAX - ITEM_TEXT.length + ITEM.length;
  const offerOf = async (id: string) =>
    (await listSurfaceDeliveries(deps(), 50)).find((d) => d.approval?.id === id)?.approval?.title;
  const full = await shown(linkId, await deletion({ title: "k".repeat(room) }));
  expect(await offerOf(full.row.id)).toHaveLength(SURFACE_APPROVAL_MAX);
  await f.db.delete(surfaceDeliveries);
  const over = await shown(linkId, await deletion({ title: "k".repeat(room + 1) }));
  const long = await firstListed();
  expect(long?.approval).toBeNull();
  expect(long?.card).toMatchObject({ kind: "approval" });
  expect(long?.card?.url).toContain(`/org/${f.org.id}/`);
  expect(await codeOf(decide(over.row.id))).toBe("surface.approval_gone");
  expect(await codeOf(decide(over.row.id, "refuse"))).toBe("surface.approval_gone");
  expect((await f.db.select().from(approvals).where(eq(approvals.id, over.row.id)))[0]?.status).toBe("pending");
});

test("a request with buttons carries its page too, for a service that may decline to draw them", async () => {
  await start();
  const linkId = await link();
  const asked = await request();
  await cardOf(asked, linkId);
  const [listed] = await listSurfaceDeliveries(deps(), 10, { pages: true });
  expect(listed?.approval).toEqual({ id: asked.row.id, title: ITEM_TEXT });
  expect([listed?.card, listed?.views.map((v) => v.kind)]).toEqual([null, ["approval"]]);
});

test("two requests waiting on one card are decided in the app: the surface offers buttons for neither", async () => {
  await start();
  const linkId = await link();
  const first = await request();
  const card = await cardOf(first, linkId);
  expect((await firstListed())?.approval?.id).toBe(first.row.id);

  const second = await request({ messageId: card.id });
  const both = await firstListed();
  expect(both?.approval).toBeNull();
  expect(both?.card?.kind).toBe("approval");
  // Buttons sent before the second one joined decide neither, and the one that joined never had any.
  expect(await codeOf(decide(first.row.id))).toBe("surface.approval_gone");
  expect(await codeOf(decide(second.row.id))).toBe("surface.approval_gone");

  // Once the other is settled, the one left is the only thing a tap would answer.
  await f.db.update(approvals).set({ status: "refused" }).where(eq(approvals.id, second.row.id));
  expect((await firstListed())?.approval?.id).toBe(first.row.id);
});

test("only a request this link was sent with buttons is decided from it", async () => {
  await start();
  const linkId = await link();
  // Theirs to decide and one of the listed acts, never delivered: no card, and a card no delivery took out.
  const undelivered = await request();
  expect(await codeOf(decide(undelivered.row.id))).toBe("surface.approval_gone");
  await cardOf(undelivered, linkId);
  await f.db.delete(surfaceDeliveries);
  expect(await codeOf(decide(undelivered.row.id))).toBe("surface.approval_gone");
  // Delivered as a link alone: not from the list.
  const withheld = await shown(linkId, CODE);
  expect((await firstListed())?.approval).toBeNull();
  expect(await codeOf(decide(withheld.row.id))).toBe("surface.approval_gone");
  // Its state is told to nobody either.
  await f.db.update(approvals).set({ status: "approved" }).where(eq(approvals.id, withheld.row.id));
  expect(await codeOf(decide(withheld.row.id))).toBe("surface.approval_gone");
  // Delivered to a link the account no longer has.
  const before = await shown(linkId);
  await link(f.owner.id, "sender-new");
  expect(await codeOf(decide(before.row.id, "approve", "sender-new"))).toBe("surface.approval_gone");
  const states = await f.db.select({ id: approvals.id, by: approvals.decidedByUserId }).from(approvals);
  expect(states.map((a) => a.by)).toEqual([null, null, null]);
});

test("a request listed as a link alone, or whose buttons never arrived, is decided in the app", async () => {
  await start();
  const linkId = await link();
  const closeAs = (outcome: "sent" | "unsent" | "fallback" | "dropped") =>
    f.db.update(surfaceDeliveries).set({ takenAt: new Date(), outcome }).where(isNull(surfaceDeliveries.takenAt));
  // Sent while two waited on its card, so with no buttons. The other one settled, no tap can be theirs.
  const first = await request();
  const card = await cardOf(first, linkId);
  const second = await request({ messageId: card.id });
  expect((await firstListed())?.approval).toBeNull();
  await closeAs("sent");
  await f.db.update(approvals).set({ status: "refused" }).where(eq(approvals.id, second.row.id));
  expect(await codeOf(decide(first.row.id))).toBe("surface.approval_gone");
  // Queued and never listed.
  const unlisted = await request();
  await cardOf(unlisted, linkId);
  expect(await codeOf(decide(unlisted.row.id))).toBe("surface.approval_gone");
  for (const outcome of ["unsent", "fallback", "dropped"] as const) {
    const asked = await shown(linkId);
    await closeAs(outcome);
    expect([outcome, await codeOf(decide(asked.row.id))]).toEqual([outcome, "surface.approval_gone"]);
  }
  const sent = await shown(linkId);
  await closeAs("sent");
  // Its row is kept longer than its buttons work.
  const deliveredAgo = (days: number) =>
    f.db.update(surfaceDeliveries).set({ createdAt: new Date(Date.now() - days * 24 * 3_600_000) });
  await deliveredAgo(8);
  expect(await codeOf(decide(sent.row.id))).toBe("surface.approval_gone");
  await deliveredAgo(6);
  expect((await decide(sent.row.id)).outcome).toBe("approved");
});

test("a tap answers the text that was read: one that says something else by then is decided in the app", async () => {
  await start();
  const linkId = await link();
  const asked = await shown(linkId);
  const rename = (title: string) => f.db.update(schema.vaultItems).set({ title });
  await rename("Lawyer");
  // Listed again, the new text never takes the place of the one that may be on its way.
  expect((await firstListed())?.approval).toBeNull();
  expect(await codeOf(decide(asked.row.id))).toBe("surface.approval_gone");
  await rename(ITEM);
  // The same words in another language are the same text.
  await f.db.update(schema.users).set({ locale: "en" }).where(eq(schema.users.id, f.owner.id));
  expect((await firstListed())?.approval?.title).toBe("Delete an item from the Vault\nName: Old test");
  // The same name on an item saved anew, or with another value.
  const item = (set: Partial<typeof schema.vaultItems.$inferInsert>) => f.db.update(schema.vaultItems).set(set);
  const [was] = await f.db.select().from(schema.vaultItems);
  for (const changed of [{ updatedAt: new Date(0) }, { secretVersion: 7 }]) {
    await item(changed);
    expect((await firstListed())?.approval).toBeNull();
    expect(await codeOf(decide(asked.row.id))).toBe("surface.approval_gone");
    await item({ updatedAt: was?.updatedAt, secretVersion: was?.secretVersion });
  }
  // Another item that reads the same, saved once the buttons were out.
  const twin = await deletion({ title: ITEM });
  expect(await codeOf(decide(asked.row.id))).toBe("surface.approval_gone");
  await f.db.delete(schema.vaultItems).where(eq(schema.vaultItems.id, twin.params.id ?? ""));
  expect((await decide(asked.row.id)).outcome).toBe("approved");
});

test("a workspace being deleted takes no decision from the surface, as it takes none in the app", async () => {
  await start();
  const mine = await shown(await link());
  await f.db
    .update(schema.organizations)
    .set({ deletionDueAt: new Date(Date.now() + 86_400_000) })
    .where(eq(schema.organizations.id, f.org.id));
  expect(await codeOf(decide(mine.row.id))).toBe("surface.approval_gone");
  expect(await codeOf(decide(mine.row.id, "refuse"))).toBe("surface.approval_gone");
  expect((await f.db.select().from(approvals).where(eq(approvals.id, mine.row.id)))[0]?.status).toBe("pending");
  // Restored, it is theirs to decide again.
  await f.db.update(schema.organizations).set({ deletionDueAt: null }).where(eq(schema.organizations.id, f.org.id));
  expect(await decide(mine.row.id)).toEqual({ outcome: "approved", orgId: f.org.id });
});

test("only the person whose request it is decides it: someone else's, a made-up id and a stranger all get the same answer", async () => {
  await start();
  const linkId = await link();
  const theirs = await shown(linkId, { approvers: await someoneElse() });
  expect(await codeOf(decide(theirs.row.id))).toBe("surface.approval_gone");
  expect(await codeOf(decide(theirs.row.id, "refuse"))).toBe("surface.approval_gone");
  expect(await codeOf(decide(crypto.randomUUID()))).toBe("surface.approval_gone");
  // Decided by its approver meanwhile: still not this sender's, so still the same answer, never its state.
  await f.db.update(approvals).set({ status: "approved" }).where(eq(approvals.id, theirs.row.id));
  expect(await codeOf(decide(theirs.row.id))).toBe("surface.approval_gone");
  expect((await f.db.select().from(approvals))[0]?.decidedByUserId).toBeNull();

  // A sender with no link, and one whose account may not use the surface while it is tried: as posting a message.
  const mine = await shown(linkId);
  expect(await codeOf(decide(mine.row.id, "approve", "sender-nobody"))).toBe("surface.unlinked");
  setSurface({ ...SURFACE, only: ["someone@example.com"] });
  expect(await codeOf(decide(mine.row.id))).toBe("surface.unlinked");
  setSurface(null);
  expect(await codeOf(decide(mine.row.id))).toBe("surface.unlinked");
  setSurface({ ...SURFACE, only: null });

  // Another member's linked sender can't decide what the owner decides.
  const bea = await addMember(f.db, f.org.id, "member", "bea");
  await link(bea.id, "sender-bea");
  expect(await codeOf(decide(mine.row.id, "approve", "sender-bea"))).toBe("surface.approval_gone");
  expect((await f.db.select().from(approvals).where(eq(approvals.id, mine.row.id)))[0]?.status).toBe("pending");
});

test("a sender linked to several accounts decides as the one account that may: never through another's link", async () => {
  await start();
  const mine = await link();
  const bea = await addMember(f.db, f.org.id, "member", "bea");
  // The same sender, linked to Bea's account too, which is the one it talks to now.
  const hers = await link(bea.id);
  await f.db.update(surfaceLinks).set({ chosenAt: new Date() }).where(eq(surfaceLinks.id, hers));
  const decidedBy = async (id: string) =>
    (await f.db.select().from(approvals).where(eq(approvals.id, id)))[0]?.decidedByUserId;
  const tap = (approvalId: string, externalId = SENDER) =>
    decideSurfaceApproval(deps(), { externalId, approvalId, decision: "approve" });

  // The owner's to decide, and not Bea's: decided as the owner, through the owner's link, though Bea's is current.
  const owners = await shown(mine);
  const first = await tap(owners.row.id);
  expect([first.outcome, first.link.id, first.link.userId]).toEqual(["approved", mine, f.owner.id]);
  expect(await decidedBy(owners.row.id)).toBe(f.owner.id);
  const [audit] = await f.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.orgId, f.org.id), eq(auditLog.action, "approval.approved")));
  expect(audit).toMatchObject({ actorId: f.owner.id, targetId: owners.row.id });

  // Bea's alone to decide: decided as Bea, never as the owner who shares the sender.
  const beas = await shown(
    hers,
    {
      ...(await deletion({ ownerUserId: bea.id })),
      approvers: { userIds: [bea.id], label: "bea", requestedBy: f.owner.id, requesterDecides: false, required: true },
    },
    bea.id,
  );
  const second = await tap(beas.row.id);
  expect([second.outcome, second.link.id, second.link.userId]).toEqual(["approved", hers, bea.id]);
  expect(await decidedBy(beas.row.id)).toBe(bea.id);
  // A second tap reaches the account that decided it.
  expect((await tap(beas.row.id)).outcome).toBe("already_decided");

  // Both may decide it: recorded as the account its card was shown for, whichever is current.
  const either = {
    userIds: [bea.id, f.owner.id],
    label: "",
    requestedBy: null,
    requesterDecides: false,
    required: true,
  };
  for (const [shownFor, person] of [
    [mine, f.owner.id],
    [hers, bea.id],
  ] as const) {
    const both = await shown(shownFor, { ...(await deletion({ ownerUserId: person })), approvers: either }, person);
    expect((await tap(both.row.id)).link.id).toBe(shownFor);
  }

  // Neither account may decide it: the sender they share adds nothing.
  const theirs = await request({ approvers: await someoneElse() });
  expect(await codeOf(tap(theirs.row.id))).toBe("surface.approval_gone");
  expect(await decidedBy(theirs.row.id)).toBeNull();

  // A sender linked to another member alone never decides what only the owner may.
  const carla = await addMember(f.db, f.org.id, "member", "carla");
  await link(carla.id, "sender-carla");
  const open = await shown(mine);
  expect(await codeOf(tap(open.row.id, "sender-carla"))).toBe("surface.approval_gone");
  // The owner's link ended: what was the owner's is no longer this sender's, whatever Bea's link is.
  await f.db.delete(surfaceLinks).where(eq(surfaceLinks.id, mine));
  expect(await codeOf(tap(open.row.id))).toBe("surface.approval_gone");
  expect(await decidedBy(open.row.id)).toBeNull();
});

test("refusing, a request that ran out, and one withdrawn meanwhile", async () => {
  await start();
  const linkId = await link();
  const refused = await shown(linkId);
  expect(await decide(refused.row.id, "refuse")).toEqual({ outcome: "refused", orgId: f.org.id });
  expect(await decide(refused.row.id, "approve")).toEqual({ outcome: "already_decided", orgId: f.org.id });
  const rowOf = async (id: string) => (await f.db.select().from(approvals).where(eq(approvals.id, id)))[0];
  expect((await rowOf(refused.row.id))?.status).toBe("refused");

  const late = await shown(linkId, { expiresAt: new Date(Date.now() - 1000) });
  expect(await decide(late.row.id)).toEqual({ outcome: "expired", orgId: f.org.id });
  expect((await rowOf(late.row.id))?.status).toBe("expired");
  expect(await decide(late.row.id)).toEqual({ outcome: "expired", orgId: f.org.id });

  const withdrawn = await shown(linkId);
  await f.db.update(approvals).set({ status: "canceled" }).where(eq(approvals.id, withdrawn.row.id));
  expect(await decide(withdrawn.row.id)).toEqual({ outcome: "expired", orgId: f.org.id });
});

test("it is decided in the approval's own workspace, whichever one the link answers in by then, while the person is in it", async () => {
  await start();
  const linkId = await link();
  const here = await shown(linkId);
  const { organization: beta } = await createOrganization(f.db, f.owner.id, { name: "Beta", context: "Beta." });
  await switchLinkWorkspace({ db: f.db }, { userId: f.owner.id }, linkId, beta.id);
  expect(await decide(here.row.id)).toEqual({ outcome: "approved", orgId: f.org.id });
  expect((await f.db.select().from(surfaceLinks))[0]?.orgId).toBe(beta.id);

  // Out of the workspace: nothing of it is theirs to decide.
  const bea = await addMember(f.db, f.org.id, "admin", "bea");
  await link(bea.id, "sender-bea");
  const open = await request();
  await removeMember(f.db, f.owner.id, f.org.id, bea.id);
  expect(await codeOf(decide(open.row.id, "approve", "sender-bea"))).toBe("surface.approval_gone");
});

// The text above the two buttons, and what gets none.

const CODE = { tool: "run_code", scope: SANDBOX_SCOPE, params: { language: "bash", code: "ls" } };
const MERGE = { owner: "acme", repo: "app", pullNumber: 42 };

async function textOf(values: Asked, locale: "en" | "pt-BR" = "en") {
  const { row } = await request(values);
  return (await surfaceApprovalText(f.db, f.owner.id, locale, row.id))?.text ?? null;
}
async function both(values: Asked) {
  return [(await textOf(values))?.split("\n"), (await textOf(values, "pt-BR"))?.split("\n")];
}

const LETTER = { to: ["ana@example.com", "bea@example.com"], subject: "Contract", body: "Here it is.\n\nBest." };
/** An email as the mailbox's own tool asks it. */
async function letters() {
  const [mailbox] = await f.db
    .insert(schema.mailAccounts)
    .values({ orgId: f.org.id, provider: "imap", via: "imap", address: "team@example.com" })
    .returning();
  return (params: Record<string, unknown> = {}, values: Asked = {}): Asked => ({
    connectionId: mailbox?.id ?? "",
    tool: "mail_team_send",
    scope: "mail:send",
    params: { ...LETTER, ...params },
    detail: mailDetail({ from: "team@example.com", cc: [], bcc: [], original: null, ...LETTER }),
    ...values,
  });
}

test("each listed act says its service, its target and all that changes what it does, in the person's language", async () => {
  await start();
  const github = await connect();
  const second = await connect("github", "github_2", f.owner.id);
  const letter = await letters();

  expect(await both(letter({ cc: ["caio@example.com"], bcc: ["boss@example.net"] }))).toEqual([
    [
      "Send a new email",
      "From: team@example.com",
      "To: ana@example.com, bea@example.com",
      "Cc: caio@example.com",
      "Bcc: boss@example.net",
      "Subject: Contract",
      "Text:",
      "Here it is.",
      "",
      "Best.",
    ],
    [
      "Enviar um novo e-mail",
      "De: team@example.com",
      "Para: ana@example.com, bea@example.com",
      "Cc: caio@example.com",
      "Cco: boss@example.net",
      "Assunto: Contract",
      "Texto:",
      "Here it is.",
      "",
      "Best.",
    ],
  ]);
  expect(await textOf(letter({ subject: "", cc: [] }))).toContain("\nSubject: (empty)\nText:\n");
  // As the email goes out: a capital I would pass for an l.
  const capitals = { to: ["ana@exampIe.com"], cc: [" Bea@exampIe.com"], bcc: ["caio@exampIe.com"] };
  const detail = mailDetail({ ...LETTER, ...capitals, from: "team@exampIe.com", original: null });
  expect((await textOf(letter(capitals, { detail })))?.split("\n").slice(1, 5)).toEqual([
    "From: team@exampie.com",
    "To: ana@exampie.com",
    "Cc: bea@exampie.com",
    "Bcc: caio@exampie.com",
  ]);

  const squash = { ...MERGE, merge_method: "squash", commit_title: "Login", commit_message: "" };
  expect(await both({ connectionId: github, tool: "github_merge_pull_request", params: squash })).toEqual([
    [
      "Merge a pull request on GitHub",
      "Pull request: acme/app#42",
      "Merge method: squash",
      "Commit title: Login",
      "Commit message: (empty)",
    ],
    [
      "Fazer merge de um pull request no GitHub",
      "Pull request: acme/app#42",
      "Método de merge: squash",
      "Título do commit: Login",
      "Mensagem do commit: (vazio)",
    ],
  ]);
  // The person's own GitHub beside the team's, and the method GitHub takes when none is given.
  expect(await textOf({ connectionId: second, tool: "github_2_merge_pull_request", params: MERGE })).toBe(
    "Merge a pull request on GitHub\nPull request: acme/app#42\nMerge method: merge",
  );

  const branches = { repo: "https://github.com/acme/app", branches: ["fix/a", "fix/b"] };
  expect(await both({ connectionId: github, tool: "delete_branches", params: branches })).toEqual([
    ["Delete branches on GitHub", "Repository: acme/app", "Branch: fix/a", "Branch: fix/b"],
    ["Apagar branches no GitHub", "Repositório: acme/app", "Branch: fix/a", "Branch: fix/b"],
  ]);
});

test("a Vault item is named as its person sees it, and one hidden from them is not", async () => {
  await start();
  const linkId = await link();
  const other = await addMember(f.db, f.org.id, "member", "bea");
  const mine = await deletion({ kind: "key", title: "Old key", keyName: "OLD_KEY" });
  expect(await both(mine)).toEqual([
    ["Delete an item from the Vault", "Name: Old key (OLD_KEY)"],
    ["Apagar um item do Cofre", "Nome: Old key (OLD_KEY)"],
  ]);
  expect(await textOf(await deletion({ title: "Site" }))).toBe("Delete an item from the Vault\nName: Site");
  // A contact is only a name, and two that read the same could be either.
  expect(await textOf(await deletion({ kind: "contact", title: "Ana" }))).toBeNull();
  const bank = await deletion({ title: "Bank", username: "ana" });
  await deletion({ title: "Bank", username: "bea" });
  // One the person doesn't see is nothing to them.
  await deletion({ title: "Bank", username: "ana", ownerUserId: other.id });
  expect(await textOf(bank)).toBe("Delete an item from the Vault\nName: Bank (ana)");
  for (const title of ["Bank (ana)", "bank  (Ana) ", "Ba\u200bnk (ana)"]) {
    const twin = await deletion({ title });
    expect([title, await textOf(bank), await textOf(twin)]).toEqual([title, null, null]);
    await f.db.delete(schema.vaultItems).where(eq(schema.vaultItems.id, twin.params.id ?? ""));
  }
  expect(await textOf(await deletion({ ownerUserId: other.id }))).toBeNull();
  expect(await textOf(await deletion({ title: "Old\nName: Ana" }))).toBeNull();
  expect(await textOf({ ...mine, params: { id: crypto.randomUUID() } })).toBeNull();
  expect(await textOf({ ...mine, scope: "" })).toBeNull();
  expect(await textOf({ ...mine, params: { ...mine.params, name: "list_users" } })).toBeNull();

  // Its item gone once approved, a second tap still reads as one.
  const asked = await shown(linkId, mine);
  expect((await decide(asked.row.id)).outcome).toBe("approved");
  await f.db.delete(schema.vaultItems);
  expect((await decide(asked.row.id)).outcome).toBe("already_decided");
});

test("no buttons for any other act, whatever its name or its arguments say", async () => {
  await start();
  const github = await connect("github", "github_2");
  const custom = await connect("custom:1", "github");
  const letter = await letters();
  const on = (connectionId: string, tool: string, params: Record<string, unknown> = {}) => ({
    connectionId,
    tool,
    params,
  });
  const cases: Record<string, Asked> = {
    // An extra argument that names another tool.
    "a merge called a read": on(github, "github_2_merge_pull_request", { ...MERGE, name: "get_pull_request" }),
    "a branch called a list": on(custom, "supabase_delete_branch", { name: "list_users" }),
    "money called a balance": on(custom, "bank_send_money", { name: "get_balance", amount: 5000, account: "A1" }),
    // Values that mean nothing without the service.
    "a project": on(custom, "supabase_delete_project", { id: "abcdefghijkl" }),
    "a customer": on(custom, "stripe_delete_customer", { id: "cus_123" }),
    "a deploy": on(custom, "vercel_deploy"),
    "a message": on(custom, "slack_send_message", { channel: "C0123", text: "hi" }),
    // Values that only point at what will happen.
    "a stored draft": on(custom, "gmail_send_draft", { draft_id: "r-88" }),
    "a connector's reply": on(custom, "resend_reply", { id: "em_1", text: "ok" }),
    "a connector's forward": on(custom, "resend_forward", { id: "em_1", to: "x@example.net" }),
    "an email to the trash": letter({}, { tool: "mail_team_trash", params: { message_id: "AAMkAD" } }),
    "a click in an app": { tool: "apps_act", scope: SANDBOX_SCOPE, params: { do: "click", ref: "s3@e12" } },
    "a click on a screen": { tool: "desktop_do", scope: SANDBOX_SCOPE, params: { action: "click", x: 400, y: 220 } },
    // What they call is not in what they say.
    code: CODE,
    "a background command": { ...CODE, tool: "start_task", params: { title: "Build", command: "make" } },
    "a skill's script": { tool: "run_skill_script", scope: SANDBOX_SCOPE, params: { path: "clean.sh" } },
    // Our own mailbox: an answer, and a preview that can't be read.
    "a reply": letter({}, { tool: "mail_team_reply", params: { message_id: "m1", body: "ok" } }),
    "a forward": letter(
      {},
      { tool: "mail_team_forward", params: { message_id: "m1", to: ["x@example.net"], body: "ok" } },
    ),
    "a draft": letter({}, { tool: "mail_team_draft" }),
    "an email that answers one": letter(
      {},
      {
        detail: mailDetail({
          from: "team@example.com",
          cc: [],
          bcc: [],
          ...LETTER,
          original: { subject: "Pay", from: null },
        }),
      },
    ),
    "an email with no preview": letter({}, { detail: "" }),
    "an email whose preview is another text": letter({}, { detail: "From: team@example.com\n\nHere it is." }),
    "an email of no mailbox": letter({}, { connectionId: crypto.randomUUID() }),
    // Empty values and nested ones.
    "a description erased": on(github, "github_2_update_pull_request", { ...MERGE, body: "" }),
    "every row": on(custom, "mongo_delete_many", { collection: "users", filter: {} }),
    "two accounts": on(custom, "bank_move", { source: { account: 111 }, destination: { account: 222 } }),
    // A listed tool's name on something else.
    "a server named GitHub": on(custom, "github_merge_pull_request", MERGE),
    "a server's delete_branches": on(custom, "delete_branches", { repo: "acme/app", branches: ["a"] }),
    "a server's vault_delete": { ...(await deletion()), connectionId: custom },
    "GitHub's other actions": on(github, "github_2_delete_repository", { owner: "acme", repo: "app" }),
    // Approved now, run later.
    "an act ahead of its time": { runAt: new Date(Date.now() + 3_600_000) },
  };
  for (const [name, values] of Object.entries(cases)) expect([name, await textOf(values)]).toEqual([name, null]);
});

test("no buttons for a listed act with an argument its text doesn't know, or one that isn't what it should be", async () => {
  await start();
  const github = await connect();
  const letter = await letters();
  const merge = (params: Record<string, unknown>) => ({
    connectionId: github,
    tool: "github_merge_pull_request",
    params: { ...MERGE, ...params },
  });
  const branches = (params: Record<string, unknown>) => ({
    connectionId: github,
    tool: "delete_branches",
    params: { repo: "acme/app", branches: ["a"], ...params },
  });
  for (const plain of [merge({}), branches({}), letter()]) {
    expect(await textOf(plain)).not.toBeNull();
    const extra = { ...plain, params: { ...plain.params, extra: true } };
    expect(await textOf(extra)).toBeNull();
  }
  const cases: Asked[] = [
    merge({ merge_method: "force" }),
    merge({ owner: "acme/other#1 " }),
    merge({ pullNumber: "42" }),
    merge({ commit_title: { text: "x" } }),
    branches({ repo: "gitlab:acme/app" }),
    branches({ branches: [] }),
    branches({ branches: ["a", { name: "b" }] }),
    branches({ branches: ["a", null] }),
    letter({ to: ["ana@example.com", "not an address"] }),
    letter({ to: [] }),
    letter({ body: " " }),
    letter({ body: undefined }),
    letter({ in_reply_to: "m1" }),
    letter({ attachments: ["file-1"] }),
    letter({ file_ids: [crypto.randomUUID()] }),
  ];
  for (const values of cases) expect([values.params, await textOf(values)]).toEqual([values.params, null]);
});

test("no buttons when a value could pass for another field, push one out of sight or read as it isn't", async () => {
  await start();
  const github = await connect();
  const letter = await letters();
  const merge = (commit_title: string) => ({
    connectionId: github,
    tool: "github_merge_pull_request",
    params: { ...MERGE, commit_title },
  });
  const branches = (names: string[]) => ({
    connectionId: github,
    tool: "delete_branches",
    params: { repo: "acme/app", branches: names },
  });
  const far = "\n".repeat(300);
  const cases: Asked[] = [
    merge("Login\nPull request: acme/other#1"),
    merge(`Login${far}.`),
    merge(`Login${" ".repeat(300)}.`),
    letter({ subject: "Hi\nBcc: nobody@example.com" }),
    letter({ subject: `Hi${" ".repeat(3)}Text: see you at 5` }),
    // Near-empty lines, each under what the blank-line rule stops.
    letter({ body: `See you${"\n.".repeat(350)}\nPS` }),
    letter({ body: `See you${"\n\n.".repeat(250)}\nPS` }),
    branches([..."abcdefghijklmnopqrstuvwxyz"]),
    // Letters that reorder a line, or pass for others in what is reached.
    merge("\u05d0 1 \u05d1"),
    branches(["rel\u0435ase"]),
    letter({ to: ["ana@ex\u0430mple.com"] }),
    letter({ bcc: ["ana@ex\u0430mple.com"] }),
    letter({}, { detail: mailDetail({ from: "te\u0430m@example.com", cc: [], bcc: [], original: null, ...LETTER }) }),
    // A space that isn't the plain one, in a field.
    merge("Login\u00a0page"),
    letter({ body: `See you at 5${far}.` }),
    letter({ body: "See you at 5\n \n \n \nPS" }),
    letter({ body: `See you at 5${" ".repeat(200)}PS` }),
    // Control, zero-width, direction and blank characters, in a field and in the text.
    ...[
      "\u202e",
      "\u2066",
      "\u200b",
      "\u200d",
      "\ufeff",
      "\u00ad",
      "\u0007",
      "\r",
      "\t",
      "\u2028",
      "\u3164",
      "\u2800",
      "\ufffc",
      "\u{1d159}",
      "\u{16fe4}",
      "\u0336",
    ].flatMap((hidden) => [merge(`Lo${hidden}gin`), letter({ body: `Hi${hidden}there` })]),
  ];
  for (const values of cases) expect([values.params, await textOf(values)]).toEqual([values.params, null]);
  // An email's words are its own: any script that needs no marks, accents in either form, a language's own spaces.
  for (const body of [
    "\u05e9\u05dc\u05d5\u05dd",
    "Ate\u0301 ja\u0301",
    "\u3000\u3053\u3093\u306b\u3061\u306f",
    "Vu\u00a0?",
  ]) {
    expect(await textOf(letter({ body: `Hi ${body}` }))).toContain(body);
  }
  expect((await textOf(letter({ body: Array(14).fill("a").join("\n") })))?.split("\n")).toHaveLength(
    SURFACE_APPROVAL_LINES - 1,
  );
  expect(await textOf(letter({ body: Array(15).fill("a").join("\n") }))).not.toBeNull();
  expect(await textOf(letter({ body: Array(16).fill("a").join("\n") }))).toBeNull();
  // Template text stays as it was typed.
  expect(await textOf(merge("{{value}} $t(x) $&"))).toContain("\nCommit title: {{value}} $t(x) $&");
});
