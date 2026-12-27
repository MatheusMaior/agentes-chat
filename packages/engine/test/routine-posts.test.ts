import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import {
  addChannelMember,
  createAgent,
  drainOutbox,
  listChannels,
  listMembers,
  messageView,
  openDm,
  runRoutineNow,
} from "../src";
import { runAuthorityById } from "../src/authority";
import { reachNote, reachOf } from "../src/reach";
import { routineCreatorOf } from "../src/requester";
import { addMember, type Fixture, setup } from "./fixtures";
import { channelRoutine, fire, messagesIn, notificationsOf, routineDeps } from "./routine-fixtures";

/** ADR 0053 §4 (amended): a routine's message is the message; hand-off only when the agent must act there. */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const isRoutine = (req: ModelRequest) => (req.tools ?? []).some((t) => t.name === "hand_off");
const seen = (req: ModelRequest) => JSON.stringify(req.messages);
const GREETING = "Bom dia! Que a sua segunda comece leve.";

test("a greeting routine posts exactly one message: the greeting, tagged with the routine, waking nobody", async () => {
  f = await setup({
    handOff: true,
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["A conversation run should not have run."] };
      if (seen(req).includes("Posted.")) return { chunks: ["Bom dia enviado."] };
      return { chunks: [], toolUses: [{ name: "hand_off", input: { message: GREETING } }] };
    },
  });
  const routine = await channelRoutine(f, {
    name: "Bom dia diário",
    prompt: "Me dê um bom dia.",
    target: { type: "dm" },
    trigger: { type: "schedule", phrase: "30 8 * * *" },
  });
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);

  const prompt = systemText(f.provider.calls[0]?.request.system ?? "");
  expect(prompt).toContain("Never talk about this routine or its runs");
  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const [rr] = await f.db.select().from(schema.routineRuns);
  const posted = await messagesIn(f, dm.id);
  expect(posted.map((m) => [m.authorType, m.authorAgentId, m.body])).toEqual([["agent", f.agent.id, GREETING]]);
  expect(posted[0]?.meta).toEqual({
    routine: { id: routine.id, name: "Bom dia diário", runId: rr?.id },
    // A routine run may read outside, so its report relays it (ADR 0117).
    readOutside: true,
  });
  // Only the routine's own run: nothing woke the agent in the DM.
  expect((await f.db.select().from(schema.agentRuns)).map((r) => r.background)).toEqual([true]);
  expect(rr).toMatchObject({ status: "reported", messageId: posted[0]?.id, summary: "Bom dia enviado." });
});

test("a routine that posts again in the same place the same day adds to its first post, counting nothing new", async () => {
  const said = ["Testes de hoje: 41 passaram, 2 falharam.", "Testes de novo: 43 passaram."];
  let n = 0;
  f = await setup({
    handOff: true,
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["A conversation run should not have run."] };
      if (seen(req).includes("Posted.")) return { chunks: ["Feito."] };
      return { chunks: [], toolUses: [{ name: "hand_off", input: { message: said[n++] } }] };
    },
  });
  const routine = await channelRoutine(f, { name: "Testes", prompt: "Rode os testes e diga como foram." });
  await fire(f, routine.id, new Date(), "schedule");
  await drainOutbox(f.db, f.handlers);
  const notified = (await f.db.select().from(schema.notifications)).length;
  await fire(f, routine.id, new Date(), "schedule");
  await drainOutbox(f.db, f.handlers);

  const posted = await messagesIn(f, f.general.id);
  expect(posted.map((m) => m.body)).toEqual([`${said[0]}\n\n${said[1]}`]);
  expect(posted[0]?.editedAt).not.toBeNull();
  // Each addition says when it came and where it starts, so an app can show the day's reports apart.
  expect(posted[0]?.meta.routineAdds).toEqual([
    { at: posted[0]?.editedAt?.toISOString(), from: `${said[0]}\n\n`.length },
  ]);
  const runs = await f.db.select().from(schema.routineRuns);
  expect(runs.map((r) => [r.status, r.messageId])).toEqual([
    ["reported", posted[0]?.id ?? null],
    ["reported", posted[0]?.id ?? null],
  ]);
  expect((await f.db.select().from(schema.notifications)).length).toBe(notified);

  // A sealed post (ADR 0190) keeps its words apart from its body: the next repeat is a message of its own.
  const night = "Testes à noite: 43 passaram.";
  said.push(night);
  await f.db
    .update(schema.messages)
    .set({ meta: { ...posted[0]?.meta, confidential: true } })
    .where(eq(schema.messages.id, posted[0]?.id ?? ""));
  await fire(f, routine.id, new Date(), "schedule");
  await drainOutbox(f.db, f.handlers);
  const all = await messagesIn(f, f.general.id);
  expect(all.map((m) => m.body)).toEqual([`${said[0]}\n\n${said[1]}`, night]);
  // Started by hand: who asked is waiting, so its answer is a message of its own.
  const asked = "Testes agora: 43 passaram.";
  said.push(asked);
  await f.db
    .update(schema.messages)
    .set({ meta: { ...all[1]?.meta, confidential: false } })
    .where(eq(schema.messages.id, all[1]?.id ?? ""));
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);
  expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual([`${said[0]}\n\n${said[1]}`, night, asked]);
  // The apps are told which of them grew after it was posted, and when.
  expect(all.map((m) => messageView(m).editedAt)).toEqual([posted[0]?.editedAt?.toISOString() ?? "", null]);
});

test("a watch routine with news that needs the agent hands off once: one notice, one run that tells the people", async () => {
  f = await setup({
    handOff: true,
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["O checkout voltou a falhar; vou reverter a 2.14 se vocês aprovarem."] };
      if (seen(req).includes("Handed off")) return { chunks: ["Checado: 12 erros no checkout, repassados."] };
      return {
        chunks: [],
        toolUses: [{ name: "hand_off", input: { message: "12 erros novos no checkout desde as 9h.", wake_me: true } }],
      };
    },
  });
  const routine = await channelRoutine(f, { prompt: "Vigie os erros do checkout e resolva o que aparecer." });
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);

  const general = await messagesIn(f, f.general.id);
  expect(general.map((m) => (m.meta.notice as { kind?: string } | undefined)?.kind ?? "reply")).toEqual([
    "routine_handoff",
    "reply",
  ]);
  const runs = await f.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
  expect(runs.map((r) => [r.background, r.triggerMessageId === general[0]?.id])).toEqual([
    [true, false],
    [false, true],
  ]);
});

/** A routine in #general hands off `messages`, one a run, with Bia (@bia) and Érica (@erica) reading there. */
async function handsOff(messages: string[], wake: boolean) {
  let n = 0;
  f = await setup({
    handOff: true,
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["Vou ver isso."] };
      if (/Posted\.|Handed off/.test(seen(req))) return { chunks: ["Feito."] };
      return { chunks: [], toolUses: [{ name: "hand_off", input: { message: messages[n++], wake_me: wake } }] };
    },
  });
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const erica = await addMember(f.db, f.org.id, "member", "Érica Lima");
  await listMembers(f.db, f.org.id); // assigns handles
  for (const p of [bia, erica]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: p.id });
  await Bun.sleep(2); // PGlite counts whole milliseconds: the routine's message lands after they joined.
  const routine = await channelRoutine(f, { prompt: "Vigie os erros." });
  for (const _ of messages) {
    await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
    await drainOutbox(f.db, f.handlers);
  }
  return { bia, erica };
}

test("a routine's note to its own agent rings nobody it names, and still wakes the agent with the handles", async () => {
  const text = "3 new errors, ask @bia whether to roll back";
  const { bia } = await handsOff([text], true);
  const [note] = await messagesIn(f, f.general.id);
  expect(note?.body).toBe("3 new errors, ask bia whether to roll back");
  expect(note?.meta.notice).toMatchObject({ text });
  expect(note?.mentionedUserIds).toEqual([]);
  expect(await notificationsOf(f, "mention")).toEqual([]);
  const general = (await listChannels(f.db, bia.id, f.org.id)).find((c) => c.id === f.general.id);
  expect(general?.mentionCount).toBe(0);
  expect(general?.unreadCount).toBeGreaterThan(0);
  const runs = await f.db.select().from(schema.agentRuns);
  expect(runs.filter((r) => r.triggerMessageId === note?.id)).toHaveLength(1);
});

test("the same words posted to the people ring who they name", async () => {
  const { bia } = await handsOff(["3 new errors, ask @bia whether to roll back"], false);
  expect((await notificationsOf(f, "mention")).map((n) => n.userId)).toEqual([bia.id]);
});

test("a repeat that calls someone by an accented @Name is a message of its own, which rings them", async () => {
  const { erica } = await handsOff(["Tudo certo.", "@Érica, decide se volta a versão?"], false);
  expect((await messagesIn(f, f.general.id)).map((m) => m.body)).toEqual([
    "Tudo certo.",
    "@erica, decide se volta a versão?",
  ]);
  expect((await notificationsOf(f, "mention")).map((n) => n.userId)).toEqual([erica.id]);
});

test("a when-new routine that found nothing posts nothing", async () => {
  f = await setup({ handOff: true, reply: () => ({ chunks: ["Nada novo: 0 erros desde ontem."] }) });
  const routine = await channelRoutine(f);
  await fire(f, routine.id, new Date(), "schedule");
  await drainOutbox(f.db, f.handlers);

  // Its final text is its record, and the routine is told that record is never posted.
  expect(systemText(f.provider.calls[0]?.request.system ?? "")).toContain("(it is never posted)");
  expect(await messagesIn(f, f.general.id)).toEqual([]);
  expect((await f.db.select().from(schema.agentRuns)).map((r) => r.background)).toEqual([true]);
  expect((await f.db.select().from(schema.routineRuns))[0]).toMatchObject({ status: "silent" });
});

async function opsInGeneral(handle = "ops") {
  const ops = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: handle, handle, role: "Operations", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ops.id });
  return ops;
}

test("a routine set to act wakes the agent its message mentions, once, for the routine's creator", async () => {
  const order = "@ops o checkout caiu esta noite, investiga e corrige.";
  f = await setup({
    handOff: true,
    judge: (kind) => (kind === "mention_needs_nothing" ? 0 : undefined),
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["Investigando o checkout."] };
      if (seen(req).includes("Posted.")) return { chunks: ["Chamei o ops."] };
      return { chunks: [], toolUses: [{ name: "hand_off", input: { message: order } }] };
    },
  });
  const ops = await opsInGeneral();
  const routine = await channelRoutine(f, { prompt: "Revise os chamados da noite.", access: "act" });
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);

  const [posted] = await messagesIn(f, f.general.id);
  expect(posted?.body).toBe(order);
  expect(reachOf(posted?.meta)).toEqual([]);
  const opsRuns = (await f.db.select().from(schema.agentRuns)).filter((r) => r.agentId === ops.id);
  expect(opsRuns.map((r) => [r.triggerMessageId, r.trigger])).toEqual([[posted?.id as string, "mention"]]);
  // It works within the routine's bounds, with its creator's reach.
  expect(routineCreatorOf(await runAuthorityById(f.db, f.org.id, opsRuns[0]?.id as string))).toBe(f.owner.id);
  expect(systemText(f.provider.calls[0]?.request.system ?? "")).toContain(
    "An @mention in your hand_off message also wakes an agent of",
  );
});

test("a routine set to act that already told the agent wakes it no second time by mentioning it", async () => {
  const order = "@ops o checkout caiu esta noite, já te passei os detalhes.";
  f = await setup({
    handOff: true,
    askAgent: true,
    judge: (kind) => (kind === "mention_needs_nothing" ? 0 : undefined),
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["Investigando o checkout."] };
      if (seen(req).includes("Posted.")) return { chunks: ["Chamei o ops."] };
      if (seen(req).includes("tell_agent"))
        return { chunks: [], toolUses: [{ name: "hand_off", input: { message: order } }] };
      return {
        chunks: [],
        toolUses: [{ name: "tell_agent", input: { agent: "@ops", message: "O checkout caiu às 3h, veja os logs." } }],
      };
    },
  });
  const ops = await opsInGeneral();
  const routine = await channelRoutine(f, { prompt: "Revise os chamados da noite.", access: "act" });
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);

  const [posted] = await messagesIn(f, f.general.id);
  expect(posted?.body).toBe(order);
  const opsRuns = (await f.db.select().from(schema.agentRuns)).filter((r) => r.agentId === ops.id);
  expect((await f.db.select().from(schema.agentConsultations)).map((c) => c.targetAgentId)).toEqual([ops.id]);
  expect(opsRuns).toHaveLength(1);
  expect(opsRuns[0]?.triggerMessageId).not.toBe(posted?.id);
});

test("a routine's @ of an agent outside reaches nobody and its result says so; a member its creator can't reach shows why", async () => {
  const order = "@ops e @gil, o checkout caiu esta noite: investiguem.";
  f = await setup({
    handOff: true,
    askAgent: true,
    judge: (kind) => (kind === "mention_needs_nothing" ? 0 : undefined),
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["Investigando o checkout."] };
      if (seen(req).includes("Posted.")) return { chunks: ["Chamei o ops e o gil."] };
      return { chunks: [], toolUses: [{ name: "hand_off", input: { message: order } }] };
    },
  });
  const ops = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ops", handle: "ops", role: "Operations", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  const gil = await opsInGeneral("gil");
  const bob = await addMember(f.db, f.org.id, "member", "bob");
  await f.db
    .update(schema.agents)
    .set({ ownerUserId: bob.id, audienceMode: "owner", consultable: false })
    .where(eq(schema.agents.id, gil.id));
  const routine = await channelRoutine(f, { prompt: "Revise os chamados da noite.", access: "act" });
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);

  const [posted] = await messagesIn(f, f.general.id);
  expect(await f.db.select().from(schema.agentConsultations)).toEqual([]);
  expect((await f.db.select().from(schema.agentRuns)).filter((r) => r.agentId === ops.id)).toEqual([]);
  const reach = reachOf(posted?.meta);
  expect(reach.map((e) => [e.handle, e.reason, !!e.consultationId])).toEqual([["gil", "routine_creator_reach", false]]);
  const results = (await f.db.select().from(schema.agentRunSteps)).filter((s) => s.kind === "tool_result");
  expect(JSON.stringify(results.map((s) => s.data))).toContain("@ops wasn't in that conversation");
  expect((await f.db.select().from(schema.agentRuns)).filter((r) => r.agentId === gil.id)).toEqual([]);
  const [told] = await notificationsOf(f, "agent_unreached");
  expect(told?.userId).toBe(bob.id);
});

test("a routine set to act wakes the agent it mentions even when the mention judge reads it as needing nothing", async () => {
  const order = "Chamado #812 (checkout), responsável: @ops";
  f = await setup({
    handOff: true,
    judge: (kind) => (kind === "mention_needs_nothing" ? 1 : undefined),
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["Vendo o #812."] };
      if (seen(req).includes("Posted.")) return { chunks: ["Chamei o ops."] };
      return { chunks: [], toolUses: [{ name: "hand_off", input: { message: order } }] };
    },
  });
  const ops = await opsInGeneral();
  const routine = await channelRoutine(f, { prompt: "Revise os chamados da noite.", access: "act" });
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);

  const [posted] = await messagesIn(f, f.general.id);
  const opsRuns = (await f.db.select().from(schema.agentRuns)).filter((r) => r.agentId === ops.id);
  expect(opsRuns.map((r) => r.triggerMessageId)).toEqual([posted?.id as string]);
});

test("a routine set to act whose creator is gone says it couldn't call the agent, not that it only looks", async () => {
  const order = "@ops investiga o checkout.";
  f = await setup({
    handOff: true,
    judge: (kind) => (kind === "mention_needs_nothing" ? 0 : undefined),
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["Nobody should have run."] };
      if (seen(req).includes("Posted.")) return { chunks: ["Chamei o ops."] };
      return { chunks: [], toolUses: [{ name: "hand_off", input: { message: order } }] };
    },
  });
  const ops = await opsInGeneral();
  const routine = await channelRoutine(f, { prompt: "Revise os chamados da noite.", access: "act" });
  // The creator's account goes away between the routine's post and its handling: the brief keeps no creator.
  const posted = f.handlers["message.posted"];
  if (!posted) throw new Error("no message.posted handler");
  const handlers = {
    ...f.handlers,
    "message.posted": async (...args: Parameters<typeof posted>) => {
      for (const m of await f.db.select().from(schema.messages)) {
        const brief = m.meta.routineBrief as Record<string, unknown> | undefined;
        if (brief?.creatorUserId)
          await f.db
            .update(schema.messages)
            .set({ meta: { ...m.meta, routineBrief: { ...brief, creatorUserId: null } } })
            .where(eq(schema.messages.id, m.id));
      }
      return posted(...args);
    },
  };
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, handlers);

  const general = await messagesIn(f, f.general.id);
  expect((await f.db.select().from(schema.agentRuns)).filter((r) => r.agentId === ops.id)).toEqual([]);
  const reach = reachOf(general[0]?.meta);
  expect(reach.map((e) => [e.handle, e.reason, e.routinePost ?? false, e.routine?.access])).toEqual([
    ["ops", "routine_creator_reach", false, "act"],
  ]);
  expect(reachNote(reach)).not.toContain("only look and tell");
});

test("an always routine that ends without hand_off never posts its record as-is: the agent tells the people", async () => {
  const record = "Checado: primeira rodada, nada para comparar com execuções anteriores.";
  f = await setup({
    handOff: true,
    reply: (req) => (isRoutine(req) ? { chunks: [record] } : { chunks: ["Bom dia! Que a sua segunda comece leve."] }),
  });
  const routine = await channelRoutine(f, { prompt: "Me dê um bom dia.", report: "always" });
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);

  const general = await messagesIn(f, f.general.id);
  expect(general.filter((m) => !m.meta.notice).map((m) => m.body)).toEqual(["Bom dia! Que a sua segunda comece leve."]);
});

test("a scheduled run whose read fails tells the people in their language, not with the tool's English error", async () => {
  const missing = "00000000-0000-7000-8000-000000000042";
  const RAW = "Failed: File not found from here";
  const SAID = "Não consegui abrir a planilha do estoque: ela é privada. Quem a vê pode compartilhá-la comigo.";
  const tried: string[] = [];
  f = await setup({
    handOff: true,
    artifactTools: true,
    reply: (req) => {
      if (!isRoutine(req)) return { chunks: ["A conversation run should not have run."] };
      const s = seen(req);
      if (s.includes("Posted.")) return { chunks: ["Planilha privada: avisei."] };
      if (s.includes("word for word")) {
        tried.push("rewrote");
        return { chunks: [], toolUses: [{ name: "hand_off", input: { message: SAID } }] };
      }
      const error = /File not found from here[^"]*/.exec(s)?.[0];
      if (error) return { chunks: [], toolUses: [{ name: "hand_off", input: { message: `Failed: ${error}` } }] };
      return { chunks: [], toolUses: [{ name: "read_artifact", input: { artifact_id: missing } }] };
    },
  });
  const routine = await channelRoutine(f, {
    name: "Estoque",
    prompt: "Leia a planilha do estoque e diga o que está acabando.",
    target: { type: "dm" },
    trigger: { type: "schedule", phrase: "0 7 * * *" },
  });
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
  await drainOutbox(f.db, f.handlers);

  const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
  const posted = await messagesIn(f, dm.id);
  expect(tried).toEqual(["rewrote"]);
  expect(posted.map((m) => m.body)).toEqual([SAID]);
  expect(posted.some((m) => m.body.includes(RAW) || m.body.includes("Nobody is behind"))).toBe(false);
});
