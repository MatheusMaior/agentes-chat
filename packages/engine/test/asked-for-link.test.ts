import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  addFileVersion,
  createDriveLink,
  createDriveLinkToolSource,
  createFakeJudge,
  createFileArtifact,
  createToolGateway,
  decideApproval,
  type InvokeResult,
  insertMessage,
  inspectDriveLink,
  type Judge,
  openDm,
  openPublicDrive,
  publicDriveContent,
  renameArtifact,
  type ToolContext,
  withJudgeFallback,
} from "../src";
import { addMember, type Fixture, SECRET, setup } from "./fixtures";

/**
 * A public link a person asked for in their own words is made without a card (ADR 0338). What the words mean is the
 * judge's (`eval/asked-for-link.ts`): here it answers as told, and the rules around it are what is tested.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const LINK = "request_public_link";
const WHY = "They asked for a link to the menu they can send to a customer.";
const DAY = 24 * 60;

async function world(
  options: {
    level?: "always" | "risky" | "never";
    sure?: number;
    lasts?: Record<string, number>;
    noEnd?: number;
    judge?: Judge | null;
    asked?: boolean;
    /** Happens while the judge thinks. */
    meanwhile?: () => Promise<unknown>;
  } = {},
) {
  f = await setup();
  await f.db
    .update(schema.agents)
    .set({ approvalsLevel: options.level ?? "risky" })
    .where(eq(schema.agents.id, f.agent.id));
  const fake = createFakeJudge((kind, question, state) =>
    kind === "link_taken_back"
      ? { probabilities: { goes: /do not/i.test(JSON.stringify(state.since)) ? 0.1 : 1 } }
      : kind !== "asked_for_link"
        ? undefined
        : question === "lasts"
          ? { probabilities: options.lasts ?? { unsaid: 1 } }
          : question === "no_end"
            ? { probabilities: { never: options.noEnd ?? 0, unsaid: 1 - (options.noEnd ?? 0) } }
            : { probabilities: { yes: options.sure ?? 0.9 } },
  );
  const judge: Judge = {
    name: "fake",
    ask: async (request) => {
      await options.meanwhile?.();
      return fake.ask(request);
    },
  };
  const deps = { ...f.artifactDeps, secret: SECRET, publicUrl: "https://files.example.net" };
  const gateway = createToolGateway({
    sources: [
      createDriveLinkToolSource({
        ...deps,
        judge: options.judge === null ? undefined : (options.judge ?? judge),
        askedMeansApproved: options.asked ?? true,
      }),
    ],
  });
  const told = (kind: string) => fake.calls.filter((c) => c.kind === kind);
  return { deps, gateway, told, heard: () => told("asked_for_link").map((c) => c.state) };
}
type World = Awaited<ReturnType<typeof world>>;

type By = { type: "person"; userId: string } | { type: "agent"; agentId: string };
const file = (title = "Menu.pdf", by: By = { type: "person", userId: f.owner.id }, name = title, text = name) =>
  createFileArtifact(f.artifactDeps, by.type === "agent" ? { ...by, channelId: f.general.id } : by, f.org.id, {
    title,
    name,
    bytes: new TextEncoder().encode(text),
    contentType: "application/pdf",
    channelId: f.general.id,
  });

const carrying = (...files: { id: string; title: string }[]) => ({
  meta: { artifacts: files.map(({ id, title }) => ({ id, title })) },
});

const say = (body: string, extra: Partial<Parameters<typeof insertMessage>[1]> = {}) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body,
    ...extra,
  });

async function runOn(messageId: string): Promise<ToolContext> {
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: messageId,
      triggerMessageId: messageId,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: f.general.id,
    threadRootId: messageId,
    triggerMessageId: messageId,
  };
}
const asks = async (body = "a public link to the menu, for a customer", extra: Parameters<typeof say>[1] = {}) =>
  runOn((await say(body, extra)).id);

const answers = (ctx: ToolContext, q: Partial<typeof schema.agentQuestions.$inferInsert>) =>
  f.db.insert(schema.agentQuestions).values({
    orgId: f.org.id,
    runId: ctx.runId ?? "",
    agentId: f.agent.id,
    channelId: f.general.id,
    toolUseId: `q-${++seq}`,
    text: "Which tone?",
    status: "answered",
    answeredByUserId: f.owner.id,
    answeredAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
    ...q,
  });

let seq = 0;
const call = (w: World, ctx: ToolContext, fileId: string, input: Record<string, unknown> = {}) =>
  w.gateway.invoke(ctx, { toolUseId: `link-${++seq}`, name: LINK, input: { why: WHY, file_id: fileId, ...input } });
function made(result: InvokeResult) {
  if (result.type !== "result") throw new Error(`expected a link, got ${result.type}`);
  expect(result.output.isError ?? false, result.output.content).toBe(false);
  return result.output.data as { viewUrl: string; expiresAt: string | null };
}
function card(result: InvokeResult) {
  if (result.type !== "approval") throw new Error(`expected a card, got ${JSON.stringify(result)}`);
  return result.approval;
}
/** The card, answered by nobody and gone: the next call is judged on its own. */
async function opens(...args: Parameters<typeof call>) {
  card(await call(...args));
  await f.db.delete(schema.approvals);
}
const refused = (result: InvokeResult) => result.type === "result" && result.output.isError === true;
const links = () => f.db.$count(schema.drivePublicLinks);
const tokenOf = (viewUrl: string) => new URL(viewUrl).pathname.split("/").at(-2) ?? "";
const minutesLeft = (expiresAt: string | null) => Math.round((Date.parse(expiresAt ?? "") - Date.now()) / 60_000);
const ownLink = async (w: World, artifactId: string) => {
  const { snapshot } = await inspectDriveLink(w.deps, f.owner.id, f.org.id, { artifactId });
  return createDriveLink(w.deps, f.owner.id, f.org.id, { artifactId, minutes: 60, snapshot });
};

for (const level of ["risky", "never"] as const)
  test(`asked for by name at "${level}": made at once for 24 hours, on its public address, and on record`, async () => {
    const w = await world({ level });
    const menu = await file();
    const ctx = await asks("a public link to this, for a customer", {
      meta: { artifacts: [{ id: menu.id, title: "Menu.pdf" }] },
    });
    const result = await call(w, ctx, menu.id);
    const link = made(result);
    expect(link.viewUrl).toStartWith("https://files.example.net/api/public-drive/");
    expect(minutesLeft(link.expiresAt)).toBe(DAY);
    expect((await openPublicDrive(w.deps, tokenOf(link.viewUrl))).files).toMatchObject([{ title: "Menu.pdf" }]);
    expect(await publicDriveContent(w.deps, tokenOf(link.viewUrl), { filename: "file" })).toBeTruthy();
    // What the agent is told to say: the link, when it ends and where to turn it off.
    if (result.type === "result") {
      expect(result.output.content).toContain(link.viewUrl);
      expect(result.output.content).toContain("turn it off in the file's Share");
    }
    expect(await f.db.$count(schema.approvals)).toBe(0);
    expect(w.heard()).toEqual([
      expect.objectContaining({
        typed: ["a public link to this, for a customer"],
        file_names: ["Menu.pdf"],
        call: expect.objectContaining({ file: "Menu.pdf", lasts: expect.stringContaining("24 hours, until ") }),
      }),
    ]);
    // Never the agent's own reason.
    expect(JSON.stringify(w.heard())).not.toContain(WHY);

    const audited = (action: string) => f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, action));
    expect(await audited("tool.call")).toMatchObject([{ onBehalfOfUserId: f.owner.id, details: { asked: 0.9 } }]);
    expect(await audited("drive.link_created")).toMatchObject([{ onBehalfOfUserId: f.owner.id }]);
  });

test("an agent that always asks, the switch off, no judge, or one down or unsure: the card, as before", async () => {
  const down: Judge = {
    name: "down",
    ask: async () => {
      throw new Error("down");
    },
  };
  for (const options of [
    { level: "always" as const },
    { asked: false },
    { judge: null },
    { judge: down },
    { sure: 0.79 },
    { level: "never" as const, sure: 0.2 },
  ]) {
    const w = await world(options);
    const menu = await file();
    expect(card(await call(w, await asks(), menu.id)).params).toMatchObject({ snapshot: { minutes: DAY } });
    expect(await links()).toBe(0);
    if (options.level === "always") expect(w.heard()).toEqual([]);
    await f.close();
  }
  f = undefined as unknown as Fixture;
});

test("switched off, the agent reads of a card alone, and no judge reads anything", async () => {
  const listed = async (w: World) =>
    (await w.gateway.list(await asks())).find((t) => t.name === "request_public_link")?.description;
  expect(await listed(await world())).toStartWith("Publish one Drive file as a read-only link: at once when");
  await f.close();
  const off = await world({ asked: false, level: "never" });
  expect(await listed(off)).toStartWith("Ask the person to publish one Drive file as a read-only link. Anyone");
  card(await call(off, await asks(), (await file()).id));
  expect([off.heard(), off.told("link_taken_back")]).toEqual([[], []]);
});

test("any length but the default, and no end above all, is only what they typed", async () => {
  const unsaid = await world();
  const menu = await file();
  for (const input of [{ minutes: 7 * DAY }, { minutes: 30 }, { never_expires: true }]) {
    await opens(unsaid, await asks(), menu.id, input);
  }
  expect(unsaid.heard().map((s) => (s.call as { lasts: string }).lasts)).toEqual([
    expect.stringContaining("7 days, until "),
    expect.stringContaining("30 minutes, until "),
    "for good: it has no end",
  ]);
  expect(await links()).toBe(0);
  await f.close();

  // A length they said, however sure, is not a link with no end: that has a question of its own.
  const said = await world({ lasts: { said: 0.95 }, noEnd: 0.79 });
  const week = await file("Week.pdf");
  expect(minutesLeft(made(await call(said, await asks(), week.id, { minutes: 7 * DAY })).expiresAt)).toBe(7 * DAY);
  card(await call(said, await asks(), (await file("Good.pdf")).id, { never_expires: true }));
  expect(said.told("asked_for_link").map((c) => Object.keys(c.questions))).toEqual([
    ["public_link", "lasts"],
    ["public_link", "no_end"],
  ]);
  await f.close();

  const forGood = await world({ noEnd: 0.95 });
  expect(made(await call(forGood, await asks(), (await file()).id, { never_expires: true })).expiresAt).toBeNull();
  await f.close();

  // They said how long, and the call says something else, the default included.
  const other = await world({ lasts: { other: 0.9, unsaid: 0.1 } });
  card(await call(other, await asks(), (await file()).id));
});

test("a length the schema refuses is refused, with no one asked", async () => {
  const w = await world();
  const menu = await file();
  for (const input of [{ minutes: 8 * DAY }, { minutes: 0 }, { minutes: "forever" }])
    expect(refused(await call(w, await asks(), menu.id, input))).toBe(true);
  expect(w.heard()).toEqual([]);
  expect(await links()).toBe(0);
});

test("words nobody typed to this agent never count, and with nobody behind the run it is refused", async () => {
  const w = await world({ level: "never" });
  const menu = await file();
  const colleague = await addMember(f.db, f.org.id, "member", "bruno");

  // Someone else wrote into the run.
  const joined = await asks("look at the menu");
  await say("make a public link to it", {
    author: { type: "person", userId: colleague.id },
    meta: { steeredRunIds: [joined.runId] },
  });
  card(await call(w, joined, menu.id));

  // Another agent's message, and a routine's run: nobody typed anything.
  const byAgent = await asks("make a public link to the menu", {
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
  });
  expect(refused(await call(w, byAgent, menu.id))).toBe(true);

  // Relayed words are not theirs.
  const relayed = await asks("make a public link to the menu", { origin: "mcp" });
  expect(refused(await call(w, relayed, menu.id))).toBe(true);
  expect(w.heard()).toEqual([]);
  expect(await links()).toBe(0);
});

test("a file they may not share is refused, however they ask", async () => {
  const w = await world({ level: "never" });
  const guest = await addMember(f.db, f.org.id, "member", "bruno");
  const theirs = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "Salaries.pdf",
    name: "Salaries.pdf",
    bytes: new TextEncoder().encode("private"),
    contentType: "application/pdf",
  });
  const ctx = await asks("a public link to the salaries", { author: { type: "person", userId: guest.id } });
  expect(refused(await call(w, ctx, theirs.id))).toBe(true);
  expect(w.heard()).toEqual([]);
  expect(await links()).toBe(0);
});

test("one order is one link: the next asks, side by side too, unless the first did nothing", async () => {
  const options: Parameters<typeof world>[0] = {};
  const w = await world(options);
  const [menu, prices] = [await file(), await file("Prices.pdf")];
  const ctx = await asks();
  // The file changed since it was judged: nothing is published, and the order still stands.
  options.meanwhile = () =>
    f.db.update(schema.artifacts).set({ title: "Another.pdf" }).where(eq(schema.artifacts.id, menu.id));
  expect(refused(await call(w, ctx, menu.id))).toBe(true);
  expect(await links()).toBe(0);
  options.meanwhile = undefined;

  const both = await Promise.all([call(w, ctx, menu.id), call(w, ctx, prices.id)]);
  expect(both.map((r) => r.type).sort()).toEqual(["approval", "result"]);
  expect(await links()).toBe(1);

  // A new order is a new link.
  const flyer = await file("Flyer.pdf");
  made(await call(w, await asks("and one to the flyer"), flyer.id));
});

test("an order more than a day old asks, whatever they wrote into its run since", async () => {
  const old = await world();
  const ctx = await asks();
  await f.db
    .update(schema.messages)
    .set({ createdAt: new Date(Date.now() - 25 * 3_600_000) })
    .where(eq(schema.messages.id, ctx.triggerMessageId));
  await say("thanks", { meta: { steeredRunIds: [ctx.runId] } });
  card(await call(old, ctx, (await file()).id));
  expect(old.heard()).toEqual([]);
});

test("a no in the same request, a card still waiting for the file, or a link it already has: the card", async () => {
  const options = { sure: 0.1 };
  const w = await world(options);
  const [menu, prices, flyer] = [await file(), await file("Prices.pdf"), await file("Flyer.pdf")];
  const refusedBefore = await asks();
  const no = card(await call(w, refusedBefore, menu.id));
  card(await call(w, await asks(), flyer.id));
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, no.id, { decision: "refuse" });

  options.sure = 0.9;
  card(await call(w, refusedBefore, prices.id));
  // Another order for the same file, however its id is written: the card that waits is the one to answer.
  for (const id of [flyer.id, flyer.id.toUpperCase()]) await call(w, await asks("the public link to the flyer"), id);
  expect(await links()).toBe(0);

  const theirs = await ownLink(w, menu.id);
  expect(card(await call(w, await asks(), menu.id)).params).toMatchObject({ snapshot: { replaces: true } });
  expect((await openPublicDrive(w.deps, tokenOf(theirs.viewUrl))).files).toHaveLength(1);
});

describe("only the file they mean", () => {
  const colleague = async () => ({
    type: "person" as const,
    userId: (await addMember(f.db, f.org.id, "member", "bruno")).id,
  });

  test("the one they attached or linked, never another of the same name", async () => {
    const w = await world({ level: "never" });
    const theirs = await file("Contract.pdf");
    const other = await file("Contract.pdf", await colleague(), "Bruno-pay.pdf");
    const attached = await asks("a public link to this, for a customer", carrying(theirs));
    const linked = await asks(`a public link to https://chat.example.com/org/${f.org.id}/drive/${theirs.id} please`);
    await opens(w, attached, other.id);
    await opens(w, linked, other.id);
    expect(w.heard()).toEqual([]);
    expect(await links()).toBe(0);
    made(await call(w, await asks("a public link to this, for a customer", carrying(theirs)), theirs.id));
    // Two of one name among what they attached: only they know which.
    const twin = await file("contract (1).PDF", undefined, "b.pdf");
    card(await call(w, await asks("a public link to the first one", carrying(theirs, twin)), twin.id));
  });

  test("named alone, a name another file they can see has too asks; one they can't see says nothing", async () => {
    const w = await world();
    const by = await colleague();
    const price = await file("Prices.pdf");
    const copy = await file("prices (2).pdf", by);
    for (const { id } of [price, copy]) card(await call(w, await asks("a public link to the prices"), id));
    expect(w.heard()).toEqual([]);

    const caro = { type: "person" as const, userId: (await addMember(f.db, f.org.id, "member", "caro")).id };
    const menu = await file("Menu.pdf", caro);
    const { id } = await file("Menu.pdf", by);
    await f.db
      .update(schema.artifacts)
      .set({ channelId: null, share: "conversation" })
      .where(eq(schema.artifacts.id, id));
    await file("Menu ideas.pdf", caro);
    made(await call(w, await asks("a public link to the menu", { author: caro }), menu.id));
    // One called much the same is told, so the judge can say it isn't clear.
    expect(w.heard()).toMatchObject([{ call: { file: "Menu.pdf", other_files: ["Menu ideas.pdf"] } }]);
  });

  test("a file renamed or changed since the order by anyone but them asks; its first name is told", async () => {
    const w = await world({ level: "never" });
    const agent = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    const bruno = await colleague();
    const upload = { name: "Flyer.pdf", bytes: new TextEncoder().encode("new"), contentType: "application/pdf" };
    const pay = await file("Salaries.pdf", bruno);
    const flyer = await file("Flyer.pdf");
    const ctx = await asks("a public link to the menu, for a customer");
    await renameArtifact(f.artifactDeps, agent, f.org.id, pay.id, "Menu.pdf");
    card(await call(w, ctx, pay.id));
    const second = await asks("and a public link to the flyer");
    await addFileVersion(f.artifactDeps, agent, f.org.id, flyer.id, upload);
    card(await call(w, second, flyer.id));
    expect(w.heard()).toEqual([]);

    // Renamed by them, or before they asked: judged, with the name it came with.
    const mine = await file("Draft 3.pdf");
    const third = await asks("a public link to the brochure");
    await renameArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, mine.id, "Brochure.pdf");
    made(await call(w, third, mine.id));
    expect(w.heard()).toMatchObject([{ call: { file: "Brochure.pdf", uploaded_as: "Draft 3.pdf" } }]);
  });

  test("a live file someone else is editing since the order asks", async () => {
    const w = await world();
    const menu = await file();
    const edit = (actorType: string, actorId: string) =>
      f.db
        .insert(schema.liveDocs)
        .values({
          artifactId: menu.id,
          orgId: f.org.id,
          kind: "spreadsheet",
          state: "",
          editedAt: new Date(),
          editedByType: actorType,
          editedById: actorId,
        })
        .onConflictDoUpdate({ target: schema.liveDocs.artifactId, set: { editedById: actorId } });
    const ctx = await asks();
    await edit("agent", f.agent.id);
    await opens(w, ctx, menu.id);
    await f.db.insert(schema.liveDocUpdates).values({
      artifactId: menu.id,
      orgId: f.org.id,
      seq: 1,
      update: "",
      bytes: 0,
      actorType: "agent",
      actorId: f.agent.id,
    });
    await edit("person", f.owner.id);
    await opens(w, ctx, menu.id);
    expect(w.heard()).toEqual([]);
    await f.db.delete(schema.liveDocUpdates);
    made(await call(w, ctx, menu.id));
  });

  test("a file the agent made for them goes; one with a colleague's bytes under a new name asks", async () => {
    const w = await world();
    const agent = { type: "agent" as const, agentId: f.agent.id };
    const pay = await file("Salaries.pdf", await colleague());
    const ctx = await asks("make a flyer and give me a public link to it");
    const copy = await file("Flyer.pdf", agent, "Flyer.pdf", "Salaries.pdf");
    expect(pay.id).not.toBe(copy.id);
    card(await call(w, ctx, copy.id));
    expect(w.heard()).toEqual([]);
    const next = await asks("make a poster and give me a public link to it");
    const poster = await file("Poster.pdf", agent);
    await addFileVersion(f.artifactDeps, { ...agent, channelId: f.general.id }, f.org.id, poster.id, {
      name: "Poster.pdf",
      bytes: new TextEncoder().encode("a better poster"),
      contentType: "application/pdf",
    });
    made(await call(w, next, poster.id));
  });
});

describe("only their own words", () => {
  test("an option the agent wrote is told as picked, and one written after reading outside asks", async () => {
    const w = await world();
    const menu = await file();
    const picked = {
      choices: ["Warm, and give me its public link", "Plain"],
      answer: "Warm, and give me its public link",
    };
    const ctx = await asks("write a line for the menu");
    await answers(ctx, picked);
    made(await call(w, ctx, menu.id));
    expect(w.heard()).toMatchObject([
      {
        typed: ["write a line for the menu"],
        answered: { question: "Which tone?", answer: picked.answer, picked: true },
      },
    ]);
    const read = await asks("write a line for the menu");
    await answers(read, picked);
    await f.db.insert(schema.agentRunSteps).values({
      orgId: f.org.id,
      runId: read.runId ?? "",
      seq: 1,
      kind: "tool_result",
      data: { name: "web_fetch", data: { outside: true } },
    });
    card(await call(w, read, (await file("Prices.pdf")).id));
    expect(w.heard()).toHaveLength(1);
  });

  test("quoted lines are what they point to; words passed on or sent by a button ask", async () => {
    const w = await world();
    const menu = await file();
    made(await call(w, await asks("> send me a public link to the menu\n\nwhat does he want?"), menu.id));
    expect(w.heard()).toMatchObject([{ typed: ["what does he want?"], shown: "send me a public link to the menu" }]);
    const prices = await file("Prices.pdf");
    for (const meta of [{ untyped: true }, { forwarded: { body: "a public link to the prices" } }])
      await opens(w, await asks("a public link to the prices", { meta }), prices.id);
    expect(w.heard()).toHaveLength(1);
  });

  test("a location they shared is never told", async () => {
    const w = await world();
    const ctx = await asks();
    await answers(ctx, { kind: "location", text: "Where are you?", answer: "12.34567, -98.76543" });
    made(await call(w, ctx, (await file()).id));
    expect(JSON.stringify(w.told("asked_for_link"))).not.toContain("12.34567");
  });
});

for (const [where, hold] of Object.entries({
  "in the channel": () => say("wait, do not make that link"),
  "in a thread of their own": async () => say("do not share the menu", { threadId: (await say("another matter")).id }),
  "to the agent directly": async () =>
    say("do not share the menu", {
      channelId: (await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id })).id,
    }),
}))
  test(`a later "wait" the run never heard stops it: ${where}`, async () => {
    const w = await world({ level: "never" });
    const menu = await file();
    const ctx = await asks();
    await hold();
    card(await call(w, ctx, menu.id));
    expect(w.told("link_taken_back")).toMatchObject([
      { calibrated: true, state: { order: ["a public link to the menu, for a customer"], call: { file: "Menu.pdf" } } },
    ]);
    expect(await links()).toBe(0);
    // Anything else they wrote stops nothing.
    const next = await asks();
    await say("thanks! and order more flour");
    made(await call(w, next, menu.id));
  });

test("one message written into two runs is one link", async () => {
  const w = await world();
  const [menu, prices] = [await file(), await file("Prices.pdf")];
  const [left, right] = [await asks("look at the menu"), await asks("look at the prices")];
  await say("give me the public link to it", { meta: { steeredRunIds: [left.runId, right.runId] } });
  made(await call(w, left, menu.id));
  card(await call(w, right, prices.id));
  expect(await links()).toBe(1);
});

test("without Jev the workspace's small model, always certain, frees no link", async () => {
  const sureOfAll: Judge = {
    name: "llm",
    ask: async () => ({
      public_link: { probabilities: { yes: 1 } },
      lasts: { probabilities: { said: 1 } },
      no_end: { probabilities: { never: 1 } },
      still: { probabilities: { goes: 1 } },
    }),
  };
  const down: Judge = { name: "jev", ask: () => Promise.reject(new Error("no key")) };
  const w = await world({ judge: withJudgeFallback(down, sureOfAll) });
  const menu = await file();
  for (const input of [{}, { never_expires: true }]) {
    await opens(w, await asks("the link maybe?"), menu.id, input);
  }
  expect(await links()).toBe(0);
});
