import { afterEach, expect, test } from "bun:test";
import { and, eq, inArray, schema, sql } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  addChannelMember,
  canTalkTo,
  createAgent,
  createChannel,
  deleteMessage,
  drainOutbox,
  getMembership,
  invokeToolForRun,
  listDms,
  openDm,
  postPersonMessage,
  setChannelOverride,
  speakerOf,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const toolResults = async () =>
  (await f.db.select().from(schema.agentRunSteps))
    .filter((s) => s.kind === "tool_result")
    .map((s) => s.data as { name: string; content: string; isError: boolean });

test("post_message: from a DM to #general with the file (as a copy); only channels the person is in", async () => {
  let fileId = "";
  let target = "#general";
  f = await setup({
    artifactTools: true,
    chatTools: true,
    reply: (req: ModelRequest) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) return { chunks: ["Feito."] };
      if (last.includes("monta o carrossel")) {
        return {
          chunks: [],
          toolUses: [
            { name: "create_artifact", input: { title: "Carrossel Miami", kind: "document", markdown: "# 6 slides" } },
          ],
        };
      }
      if (last.includes("manda no canal")) {
        return {
          chunks: [],
          toolUses: [
            {
              name: "post_message",
              input: { channel: target, text: "Carrossel de Miami pronto", artifact_ids: [fileId] },
            },
          ],
        };
      }
      return { chunks: ["ok"] };
    },
  });
  const deps = { db: f.db, pubsub: f.pubsub };
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await postPersonMessage(deps, f.owner.id, f.org.id, dm.id, { body: "monta o carrossel de miami" });
  await drainOutbox(f.db, f.handlers);
  const [original] = await f.db.select().from(schema.artifacts);
  fileId = original?.id ?? "";
  expect(original?.channelId).toBe(dm.id);

  await postPersonMessage(deps, f.owner.id, f.org.id, dm.id, { body: "boa, manda no canal geral" });
  await drainOutbox(f.db, f.handlers);
  expect((await toolResults()).find((r) => r.name === "post_message")).toMatchObject({ isError: false });
  const [posted] = await f.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.channelId, f.general.id), eq(schema.messages.authorAgentId, f.agent.id)));
  expect(posted?.body).toBe("Carrossel de Miami pronto");
  // Who asked, for the apps' "on behalf of …" beside the agent's name.
  expect(posted?.meta.postedFrom).toMatchObject({ fromChannelId: dm.id, byUserId: f.owner.id });
  type FileRef = { id: string; version: number; title: string };
  const files = (posted?.meta as { artifacts?: FileRef[] } | undefined)?.artifacts;
  // The file card's shape (`{ id, version, title }`), so the apps show it and the agent reads it by name.
  expect(files).toEqual([{ id: expect.any(String), version: 1, title: "Carrossel Miami" }]);
  // From the DM: a copy in #general, so the people there can open it; the original stays in the DM.
  const [copy] = await f.db
    .select()
    .from(schema.artifacts)
    .where(eq(schema.artifacts.id, files?.[0]?.id ?? ""));
  expect(copy).toMatchObject({ channelId: f.general.id, title: "Carrossel Miami" });
  expect(copy?.id).not.toBe(fileId);
  const [audit] = await f.db
    .select()
    .from(schema.auditLog)
    .where(eq(schema.auditLog.action, "message.posted_elsewhere"));
  expect(audit?.details).toMatchObject({ fromChannelId: dm.id, toChannelId: f.general.id });

  // A private channel without the agent: refused, saying how to fix it.
  await createChannel(f.db, f.owner.id, f.org.id, { name: "diretoria", visibility: "private" });
  target = "diretoria";
  await postPersonMessage(deps, f.owner.id, f.org.id, dm.id, { body: "manda no canal diretoria" });
  await drainOutbox(f.db, f.handlers);
  expect((await toolResults()).filter((r) => r.name === "post_message").at(-1)).toMatchObject({
    isError: true,
    content: expect.stringContaining("You are not in #diretoria"),
  });

  // A channel the person isn't in: as if it didn't exist.
  const bia = await addMember(f.db, f.org.id, "admin", "bia");
  await createChannel(f.db, bia.id, f.org.id, { name: "segredo", visibility: "private" });
  target = "#segredo";
  await postPersonMessage(deps, f.owner.id, f.org.id, dm.id, { body: "manda no canal segredo" });
  await drainOutbox(f.db, f.handlers);
  expect((await toolResults()).filter((r) => r.name === "post_message").at(-1)).toMatchObject({
    isError: true,
    content: "No channel #segredo that the person who asked can post in.",
  });

  // In #general but its exceptions stop them sending there (ADR 0134): the agent doesn't send it for them.
  const leo = await addMember(f.db, f.org.id, "member", "leo");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: leo.id });
  await setChannelOverride(f.db, f.owner.id, f.org.id, f.general.id, {
    target: { type: "person", id: leo.id },
    allow: [],
    deny: ["post"],
  });
  const leoDm = await openDm(f.db, leo.id, f.org.id, { agentId: f.agent.id });
  target = "#general";
  await postPersonMessage(deps, leo.id, f.org.id, leoDm.id, { body: "boa, manda no canal geral" });
  await drainOutbox(f.db, f.handlers);
  expect((await toolResults()).filter((r) => r.name === "post_message").at(-1)).toMatchObject({
    isError: true,
    content: "No channel #general that the person who asked can post in.",
  });
});

test("post_message: none for an agent answering a question; handed work never posts where the agent that asked answers", async () => {
  f = await setup({
    chatTools: true,
    askAgent: true,
    reply: (req: ModelRequest) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) return { chunks: ["Pedi."] };
      if (last.includes("pede pro nino")) {
        return { chunks: [], toolUses: [{ name: "ask_agent", input: { agent: "@nino", question: "Faz as fotos" } }] };
      }
      return { chunks: ["ok"] };
    },
  });
  const deps = { db: f.db, pubsub: f.pubsub };
  const say = async (body: string, channelId: string, threadId?: string) => {
    const message = await postPersonMessage(deps, f.owner.id, f.org.id, channelId, {
      body,
      ...(threadId ? { threadId } : {}),
    });
    await drainOutbox(f.db, f.handlers);
    return message;
  };
  const nino = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Nino", handle: "nino", role: "Fotos", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  const fotos = await createChannel(f.db, f.owner.id, f.org.id, { name: "fotos" });
  await addChannelMember(f.db, f.owner.id, f.org.id, fotos.id, { agentId: f.agent.id });
  const avisos = await createChannel(f.db, f.owner.id, f.org.id, { name: "avisos" });

  // The person asks @dev inside a thread of #general, and @dev asks Nino in the two agents' conversation.
  const root = await say("@dev capas da semana", f.general.id);
  const asked = await say("@dev pede pro nino as fotos", f.general.id, root.id);
  const [asker] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, asked.id));
  expect(asker?.threadRootId).toBe(root.id);
  const [consulted] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, nino.id));
  if (!consulted) throw new Error("the consultation started no run");
  expect(consulted.channelId).not.toBe(f.general.id);
  const post = async (channel: string) =>
    (
      await invokeToolForRun(
        { ...deps, tools: f.tools },
        { orgId: f.org.id, agentId: nino.id, runId: consulted.id, machineId: "" },
        { id: crypto.randomUUID(), name: "post_message", input: { channel, text: "Fotos prontas" } },
      )
    ).result;
  const postsIn = (channelId: string) =>
    f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, channelId), eq(schema.messages.authorAgentId, nino.id)));

  // Answering a question, Nino has no post_message at all: its answer is what goes out, through @dev.
  expect((await post("avisos")).content).toBe("Unknown tool post_message");
  expect(await postsIn(avisos.id)).toHaveLength(0);
  // Handed work (`tell_agent`) keeps it.
  await f.db
    .update(schema.agentConsultations)
    .set({ kind: "note" })
    .where(eq(schema.agentConsultations.orgId, f.org.id));

  // @dev answers in that thread with what Nino gives it: a post of Nino's would land at the channel's top level.
  const refused = await post("general");
  expect(refused.isError).toBe(true);
  expect(refused.content).toContain("#general is where the agent that asked you answers");
  expect(await postsIn(f.general.id)).toHaveLength(0);

  // A second request, from #fotos, as when it joins the run still at work (`startOrJoinRun`): that run answers
  // both, and posts in neither place.
  await say("@dev pede pro nino as fotos", fotos.id);
  const requests = await f.db.select().from(schema.agentConsultations).orderBy(schema.agentConsultations.createdAt);
  expect(requests).toHaveLength(2);
  await f.db
    .update(schema.agentConsultations)
    .set({ targetRunId: consulted.id, kind: "note" })
    .where(eq(schema.agentConsultations.id, requests[1]?.id as string));
  expect((await post("general")).isError).toBe(true);
  expect((await post("fotos")).isError).toBe(true);
  expect(await postsIn(f.general.id)).toHaveLength(0);
  expect(await postsIn(fotos.id)).toHaveLength(0);
  // Any other channel the person is in is still a place to post.
  expect((await post("avisos")).isError).toBeFalsy();
  expect(await postsIn(avisos.id)).toHaveLength(1);

  // News nobody carries back (a heads-up) is no answer for someone else to deliver: the post goes through.
  await f.db
    .update(schema.messages)
    .set({ meta: sql`${schema.messages.meta} || '{"agentNote":{"headsUp":true}}'::jsonb` })
    .where(
      inArray(
        schema.messages.id,
        requests.map((r) => r.messageId),
      ),
    );
  expect((await post("general")).isError).toBeFalsy();
  expect(await postsIn(f.general.id)).toHaveLength(1);
});

test("send_dm: the agent writes to a person in its DM with them, they're notified; several matches ask which one", async () => {
  const person = "joao";
  f = await setup({
    chatTools: true,
    reply: (req: ModelRequest) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) return { chunks: ["Feito."] };
      if (last.includes("avisa")) {
        return {
          chunks: [],
          toolUses: [{ name: "send_dm", input: { person, text: "Oi Joao! O Leo pediu para te avisar do e-mail." } }],
        };
      }
      return { chunks: ["ok"] };
    },
  });
  const joao = await addMember(f.db, f.org.id, "member", "João Lima");
  const deps = { db: f.db, pubsub: f.pubsub };
  await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, { body: "@dev avisa o joao desse email na dm" });
  await drainOutbox(f.db, f.handlers);
  expect((await toolResults()).find((r) => r.name === "send_dm")).toMatchObject({ isError: false });

  // The DM between Joao and the agent, with the message from the agent, and a notification for him.
  const dm = (await f.db.select().from(schema.channels)).find((c) => c.kind === "dm");
  const members = await f.db
    .select()
    .from(schema.channelMembers)
    .where(eq(schema.channelMembers.channelId, dm?.id ?? ""));
  expect(members.map((m) => m.userId ?? m.agentId).sort()).toEqual([joao.id, f.agent.id].sort());
  const [sent] = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.channelId, dm?.id ?? ""));
  expect(sent).toMatchObject({
    authorType: "agent",
    authorAgentId: f.agent.id,
    body: "Oi Joao! O Leo pediu para te avisar do e-mail.",
  });
  expect(sent?.meta.agentDm).not.toHaveProperty("requesterUserId");
  // Who asked, for the apps' "on behalf of …": Joao never takes it for the agent's own words to him.
  expect(sent?.meta.agentDm).toMatchObject({ fromChannelId: f.general.id, byUserId: f.owner.id });
  const notes = await f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, joao.id), eq(schema.notifications.kind, "dm")));
  expect(notes).toHaveLength(1);
  // His inbox and push name who it was sent for, too.
  const [owner] = await f.db.select().from(schema.users).where(eq(schema.users.id, f.owner.id));
  expect(notes[0]?.latest).toMatchObject({ onBehalfOf: owner?.name });

  // Two people whose first name is the same: the agent is told to ask which one.
  await addMember(f.db, f.org.id, "member", "Joao Souza");
  await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, { body: "@dev avisa o joao de novo" });
  await drainOutbox(f.db, f.handlers);
  const results = (await toolResults()).filter((r) => r.name === "send_dm");
  expect(results.at(-1)).toMatchObject({ isError: true });
  expect(results.at(-1)?.content).toContain("Several people match");
});

test("send_dm to the person who asked names no one: nobody else asked", async () => {
  f = await setup({
    chatTools: true,
    reply: (req: ModelRequest) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) return { chunks: ["Feito."] };
      if (last.includes("me manda")) {
        return { chunks: [], toolUses: [{ name: "send_dm", input: { person: "ana", text: "O resumo." } }] };
      }
      return { chunks: ["ok"] };
    },
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev me manda o resumo na dm",
  });
  await drainOutbox(f.db, f.handlers);
  expect((await toolResults()).find((r) => r.name === "send_dm")).toMatchObject({ isError: false });
  const [sent] = (await f.db.select().from(schema.messages)).filter((m) => m.meta.agentDm);
  expect(sent?.meta.agentDm).toMatchObject({ fromChannelId: f.general.id });
  expect(sent?.meta.agentDm).not.toHaveProperty("byUserId");
});

test("send_dm from a private agent: the person's DM list holds it, unread, though the agent won't answer them", async () => {
  f = await setup({
    chatTools: true,
    reply: (req: ModelRequest) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) return { chunks: ["Feito."] };
      if (last.includes("manda")) {
        return {
          chunks: [],
          toolUses: [{ name: "send_dm", input: { person: "joao", text: "Oi! O resumo da reunião." } }],
        };
      }
      return { chunks: ["ok"] };
    },
  });
  // Only its owner (Ana) talks to it.
  await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, f.agent.id));
  const joao = await addMember(f.db, f.org.id, "member", "João Lima");
  const deps = { db: f.db, pubsub: f.pubsub };
  const own = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await postPersonMessage(deps, f.owner.id, f.org.id, own.id, { body: "manda o resumo pro joao" });
  await drainOutbox(f.db, f.handlers);
  expect((await toolResults()).find((r) => r.name === "send_dm")).toMatchObject({ isError: false });

  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  const membership = await getMembership(f.db, joao.id, f.org.id);
  expect(canTalkTo(agent as NonNullable<typeof agent>, joao.id, speakerOf(membership))).toBe(false);
  const listed = await listDms(f.db, joao.id, f.org.id);
  expect(listed).toHaveLength(1);
  expect(listed[0]).toMatchObject({
    with: { type: "agent", id: f.agent.id },
    lastMessage: { body: "Oi! O resumo da reunião.", authorType: "agent", mine: false },
    unread: 1,
  });
  // Ana's own conversation with it stays hers.
  expect(listed[0]?.channelId).not.toBe(own.id);
  // And the DM opens for him to read (not to write to the agent).
  expect((await openDm(f.db, joao.id, f.org.id, { agentId: f.agent.id })).id).toBe(listed[0]?.channelId ?? "");
});

test("send_dm to a blocked account or one waiting for its deletion: nobody by that name, nothing sent", async () => {
  f = await setup({
    chatTools: true,
    reply: (req: ModelRequest) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) return { chunks: ["Feito."] };
      if (last.includes("avisa"))
        return { chunks: [], toolUses: [{ name: "send_dm", input: { person: "joao", text: "Oi!" } }] };
      return { chunks: ["ok"] };
    },
  });
  const joao = await addMember(f.db, f.org.id, "member", "João Lima");
  const deps = { db: f.db, pubsub: f.pubsub };
  for (const closed of [
    { blockedAt: new Date() },
    { blockedAt: null, deletionDueAt: new Date(Date.now() + 86_400_000) },
  ]) {
    await f.db.update(schema.users).set(closed).where(eq(schema.users.id, joao.id));
    await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, { body: "@dev avisa o joao na dm" });
    await drainOutbox(f.db, f.handlers);
    expect((await toolResults()).filter((r) => r.name === "send_dm").at(-1)).toMatchObject({
      isError: true,
      content: 'No one called "joao" in this organization.',
    });
  }
  expect((await f.db.select().from(schema.channels)).some((c) => c.kind === "dm")).toBe(false);
});

test("send_dm with a file: the person gets the file itself (a copy from the asker's DM), not only its name; a file the asker can't see is refused", async () => {
  let fileId = "";
  f = await setup({
    artifactTools: true,
    chatTools: true,
    reply: (req: ModelRequest) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) return { chunks: ["Feito."] };
      if (last.includes("monta o roteiro")) {
        return {
          chunks: [],
          toolUses: [
            { name: "create_artifact", input: { title: "Roteiro do video", kind: "document", markdown: "# Cena 1" } },
          ],
        };
      }
      if (last.includes("manda pra bia")) {
        // Files only: the text is optional when there are files.
        return { chunks: [], toolUses: [{ name: "send_dm", input: { person: "bia", artifact_ids: [fileId] } }] };
      }
      return { chunks: ["ok"] };
    },
  });
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const deps = { db: f.db, pubsub: f.pubsub };
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  await postPersonMessage(deps, f.owner.id, f.org.id, dm.id, { body: "monta o roteiro do video" });
  await drainOutbox(f.db, f.handlers);
  const [original] = await f.db.select().from(schema.artifacts);
  fileId = original?.id ?? "";
  expect(original?.channelId).toBe(dm.id);

  await postPersonMessage(deps, f.owner.id, f.org.id, dm.id, { body: "manda pra bia na dm" });
  await drainOutbox(f.db, f.handlers);
  expect((await toolResults()).find((r) => r.name === "send_dm")).toMatchObject({
    isError: false,
    content: expect.stringContaining("with 1 file(s)"),
  });
  const sentDms = async () =>
    (await f.db.select().from(schema.messages)).filter((m) => (m.meta as { agentDm?: unknown }).agentDm);
  const [sent] = await sentDms();
  const biaDm = sent?.channelId ?? "";
  const members = await f.db.select().from(schema.channelMembers).where(eq(schema.channelMembers.channelId, biaDm));
  expect(members.map((m) => m.userId ?? m.agentId).sort()).toEqual([bia.id, f.agent.id].sort());
  expect(sent).toMatchObject({ authorType: "agent", authorAgentId: f.agent.id });
  // `meta.artifacts` holds ids, or entries with an id: read either.
  const files = (sent?.meta as { artifacts?: unknown[] } | undefined)?.artifacts ?? [];
  expect(files).toHaveLength(1);
  const first = files[0];
  const copyId = typeof first === "string" ? first : (first as { id: string }).id;
  // From the asker's DM: a copy in Bia's DM with the agent, so she can open it; the original stays where it was.
  const [copy] = await f.db.select().from(schema.artifacts).where(eq(schema.artifacts.id, copyId));
  expect(copy).toMatchObject({ channelId: biaDm, title: "Roteiro do video" });
  expect(copy?.id).not.toBe(fileId);
  const [audit] = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "message.sent_dm"));
  expect(audit?.details).toMatchObject({ toUserId: bia.id, fromChannelId: dm.id, artifactIds: [copyId] });
  const notes = await f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, bia.id), eq(schema.notifications.kind, "dm")));
  expect(notes).toHaveLength(1);

  // A file from a DM the asker isn't in: as if it didn't exist, and nothing is sent.
  const leo = await addMember(f.db, f.org.id, "member", "leo");
  const leoDm = await openDm(f.db, leo.id, f.org.id, { agentId: f.agent.id });
  await postPersonMessage(deps, leo.id, f.org.id, leoDm.id, { body: "monta o roteiro do video" });
  await drainOutbox(f.db, f.handlers);
  const [leoFile] = await f.db.select().from(schema.artifacts).where(eq(schema.artifacts.channelId, leoDm.id));
  fileId = leoFile?.id ?? "";
  expect(fileId).not.toBe("");
  await postPersonMessage(deps, f.owner.id, f.org.id, dm.id, { body: "manda pra bia na dm esse outro" });
  await drainOutbox(f.db, f.handlers);
  expect((await toolResults()).filter((r) => r.name === "send_dm").at(-1)).toMatchObject({
    isError: true,
    content: expect.stringContaining("not found"),
  });
  expect(await sentDms()).toHaveLength(1);
});

test("post_message: to its own conversation's top level it is the reply, posted once; elsewhere unchanged", async () => {
  let target = "#general";
  let closing = "Deploy das 18h confirmado";
  f = await setup({
    chatTools: true,
    reply: (req: ModelRequest) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) return { chunks: [closing] };
      return {
        chunks: [],
        toolUses: [{ name: "post_message", input: { channel: target, text: "Deploy das 18h confirmado" } }],
      };
    },
  });
  const deps = { db: f.db, pubsub: f.pubsub };
  const agentLines = async (channelId: string) =>
    (
      await f.db
        .select({ body: schema.messages.body })
        .from(schema.messages)
        .where(and(eq(schema.messages.channelId, channelId), eq(schema.messages.authorAgentId, f.agent.id)))
    ).map((m) => m.body);

  await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, { body: "@dev posta em #general o deploy" });
  await drainOutbox(f.db, f.handlers);
  expect((await toolResults()).find((r) => r.name === "post_message")).toMatchObject({
    isError: false,
    content: expect.stringContaining("Posted here as your reply."),
  });
  // Its closing words only repeat the post: nothing more goes out.
  expect(await agentLines(f.general.id)).toEqual(["Deploy das 18h confirmado"]);
  const [posted] = await f.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.channelId, f.general.id), eq(schema.messages.authorAgentId, f.agent.id)));
  expect(posted?.meta.postedFrom).toBeUndefined();

  // Another channel: posted there, and the run still replies where it was asked.
  await createChannel(f.db, f.owner.id, f.org.id, { name: "avisos", visibility: "public" });
  const [avisos] = await f.db.select().from(schema.channels).where(eq(schema.channels.name, "avisos"));
  target = "#avisos";
  closing = "Postei em #avisos.";
  await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, { body: "@dev posta em #avisos o deploy" });
  await drainOutbox(f.db, f.handlers);
  expect((await toolResults()).filter((r) => r.name === "post_message").at(-1)).toMatchObject({
    isError: false,
    content: expect.stringContaining("Posted in #avisos"),
  });
  expect(await agentLines(avisos?.id ?? "")).toEqual(["Deploy das 18h confirmado"]);
  expect(await agentLines(f.general.id)).toEqual(["Deploy das 18h confirmado", "Postei em #avisos."]);
});

test("post_message with reply_to: in that message's thread, only for a live message of that channel", async () => {
  let input: Record<string, unknown> = {};
  f = await setup({
    chatTools: true,
    reply: (req: ModelRequest) =>
      JSON.stringify(req.messages.at(-1)?.content).includes("tool_result")
        ? { chunks: ["Pronto."] }
        : { chunks: [], toolUses: [{ name: "post_message", input }] },
  });
  const deps = { db: f.db, pubsub: f.pubsub };
  const say = (channelId: string, body: string, threadId?: string) =>
    postPersonMessage(deps, f.owner.id, f.org.id, channelId, { body, threadId });
  const use = async (channelId: string, next: Record<string, unknown>, threadId?: string) => {
    input = next;
    await say(channelId, "@dev responde lá", threadId);
    await drainOutbox(f.db, f.handlers);
    return (await toolResults()).at(-1);
  };
  const inThread = async (rootId: string) =>
    (
      await f.db
        .select({ body: schema.messages.body })
        .from(schema.messages)
        .where(and(eq(schema.messages.threadId, rootId), eq(schema.messages.authorAgentId, f.agent.id)))
    ).map((m) => m.body);

  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const root = await say(f.general.id, "relatório da semana");
  const later = await say(f.general.id, "falta o gráfico", root.id);
  const secret = await say(dm.id, "só aqui");

  // A reply's thread is its root's.
  expect(await use(dm.id, { channel: "general", text: "Gráfico pronto", reply_to: later.id })).toMatchObject({
    isError: false,
    content: expect.stringContaining("Posted in that thread of #general"),
  });
  expect(await inThread(root.id)).toEqual(["Gráfico pronto"]);

  // A message of another conversation reads as none.
  expect(await use(dm.id, { channel: "general", text: "Oi", reply_to: secret.id })).toMatchObject({
    isError: true,
    content: "`reply_to`: no such message in #general.",
  });
  expect(await use(dm.id, { channel: "general", text: "Oi", reply_to: root.id, move_here: true })).toMatchObject({
    isError: true,
  });

  // Its own thread: the post is its reply, said once.
  expect(await use(f.general.id, { channel: "general", text: "Pronto.", reply_to: root.id }, root.id)).toMatchObject({
    isError: false,
    content: expect.stringContaining("Posted here as your reply."),
  });
  expect(await inThread(root.id)).toEqual(["Gráfico pronto", "Pronto."]);

  // Its first message deleted, the thread goes on and takes the post.
  await deleteMessage(deps, f.owner.id, f.org.id, root.id);
  expect(await use(dm.id, { channel: "general", text: "Mais um", reply_to: root.id })).toMatchObject({
    isError: false,
  });
  expect(await inThread(root.id)).toEqual(["Gráfico pronto", "Pronto.", "Mais um"]);
});
