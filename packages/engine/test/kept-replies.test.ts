import { afterEach, describe, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { systemText, textOf } from "@agenteschat/providers";
import { heldReplyRead, UNPOSTED_NUDGE } from "../src/continuation";
import { deliverNotice } from "../src/delivery";
import { UNHEARD_NOTE } from "../src/executor";
import { UNPOSTED_ASK } from "../src/hand-off";
import type { Judge } from "../src/judge";
import { closeWorlds, type Turn, type World, world } from "./autonomy/harness";
import { assertInvariants } from "./autonomy/invariants";
import { ALL_GITHUB_SCOPES, fakeGithub } from "./tool-fixtures";

// The turn-end controller (ADR 0097, addendum 2026-11-10) never loses a reply it held back, never makes a person wait
// on an extra turn for a reply it already wrote, and never nudges a promise something already keeps. On the autonomy harness: the real engine, the fake provider, scripted judgments.

afterEach(closeWorlds);

const nudges = async (w: World, kind: string) =>
  (await w.steps((await w.runs()).map((r) => r.id))).filter((s) => s.data.nudged === kind).length;

/** The messages each model call of `handle` read, in order. */
const requestsOf = (w: World, handle: string) =>
  w.f.provider.calls
    .filter((c) => new RegExp(`You are [^\\n]*? \\(@${handle}\\)`).test(systemText(c.request.system)))
    .map((c) => c.request.messages);

/** A first turn that calls a tool: the run tried something before the reply the judge reads. */
const LOOKED = { calls: [{ name: "remember", input: { content: "Vendas são lidas no Stripe.", kind: "fact" } }] };

describe("a reply judged untried in a person's conversation, after a tool call, goes out at once", () => {
  const SALES =
    "Vendas de novembro no Stripe: R$ 48.200 brutos em 312 cobranças, R$ 1.150 em reembolsos, R$ 47.050 líquidos. A API não separa por produto.";
  const NOTHING_TO_ADD = "Sem nada a acrescentar: a consulta já foi respondida acima.";
  /** The complete answer read as a give-up, the false positive this guards against; anything else is done. */
  const salesUntried = (s: Record<string, unknown>) =>
    String(s.reply).startsWith("Vendas de novembro") ? "untried" : "done";

  test("a follow-up's answer, then a pass after the nudge: the answer is posted once", async () => {
    const w = await world({
      agents: ["rui"],
      judge: { followThrough: salesUntried },
      script: {
        rui: [
          {
            calls: [
              {
                name: "follow_up",
                input: { minutes: 3, note: "Mandar os números da consulta de vendas do Stripe.", about: "as vendas" },
              },
            ],
          },
          { text: "A consulta do Stripe ainda está processando; volto em uns 3 minutos." },
          LOOKED,
          { text: SALES },
          { text: NOTHING_TO_ADD, calls: [{ name: "pass", input: { reason: "" } }] },
        ],
      },
    });
    await w.say("@rui quanto vendemos em novembro no Stripe?");
    await w.settle();
    await w.advance(4);
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([
      "A consulta do Stripe ainda está processando; volto em uns 3 minutos.",
      SALES,
    ]);
    expect(await nudges(w, "untried")).toBe(1);
    // The turn after the nudge read its reply as posted, and the person had it before that turn ran.
    const after = requestsOf(w, "rui").at(-1) ?? [];
    expect(textOf(after.at(-2)?.content ?? "")).toBe(SALES);
    expect(textOf(after.at(-1)?.content ?? "")).toContain("Posted: they have read your reply above.");
    const runSteps = await w.steps([(await w.runs("rui"))[1]?.id ?? ""]);
    const posted = runSteps.find((s) => s.kind === "message");
    const nudgedTurn = runSteps.filter((s) => s.kind === "model_call").at(-1);
    expect(posted?.seq ?? Infinity).toBeLessThan(nudgedTurn?.seq ?? 0);
    const back = (await w.runs("rui"))[1];
    expect(back?.status).toBe("done");
    expect((back?.transcript as { held?: string } | undefined)?.held).toBeUndefined();
    await assertInvariants(w);
  });

  test("'nothing to add' after the nudge: only the answer it already posted", async () => {
    const w = await world({
      agents: ["rui"],
      judge: {
        followThrough: salesUntried,
        heldReply: (s) => (String(s.reply).startsWith("Sem nada") ? "held" : "reply"),
      },
      script: { rui: [LOOKED, { text: SALES }, { text: NOTHING_TO_ADD }] },
    });
    await w.say("@rui quanto vendemos em novembro no Stripe?");
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([SALES]);
    const [read] = w.judgedAs("held_reply");
    expect(read?.state).toMatchObject({ held: SALES, reply: NOTHING_TO_ADD });
    // The posted answer was judged already: the turn that added nothing isn't judged again.
    expect(w.judgedAs("follow_through")).toHaveLength(1);
    await assertInvariants(w);
  });

  test("what the next turn adds goes out below the answer, which stays as it was read", async () => {
    const more = "Conferi também: nenhum reembolso pendente.";
    const w = await world({
      agents: ["rui"],
      judge: { followThrough: salesUntried, heldReply: () => "both" },
      script: { rui: [LOOKED, { text: SALES }, { text: more }] },
    });
    await w.say("@rui quanto vendemos em novembro no Stripe?");
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([SALES, more]);
    await assertInvariants(w);
  });
});

describe("a reply judged untried before any tool call is held while the run tries again", () => {
  const GIVE_UP = "Não tenho como consultar o Stripe daqui.";
  const ANSWER = "Vendas de novembro no Stripe: R$ 47.050 líquidos.";
  const giveUpUntried = (s: Record<string, unknown>) => (s.reply === GIVE_UP ? "untried" : "done");

  test("the retry calls a tool and answers: only the answer is posted", async () => {
    const w = await world({
      agents: ["rui"],
      judge: { followThrough: giveUpUntried, heldReply: () => "both" },
      script: { rui: [{ text: GIVE_UP }, LOOKED, { text: ANSWER }] },
    });
    await w.say("@rui quanto vendemos em novembro no Stripe?");
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([ANSWER]);
    expect(await nudges(w, "untried")).toBe(1);
    // The turn after the nudge read its reply as unseen.
    const nudged = requestsOf(w, "rui")[1] ?? [];
    expect(textOf(nudged.at(-1)?.content ?? "")).toContain("Not posted yet: nobody has seen your reply above.");
    await assertInvariants(w);
  });

  test("the retry calls a tool but adds nothing: the held reply is posted, not its 'nothing to add'", async () => {
    const NOTHING = "Nada a acrescentar ao que disse acima.";
    const w = await world({
      agents: ["rui"],
      judge: { followThrough: giveUpUntried, heldReply: (s) => (s.reply === NOTHING ? "held" : "both") },
      script: { rui: [{ text: GIVE_UP }, LOOKED, { text: NOTHING }] },
    });
    await w.say("@rui quanto vendemos em novembro no Stripe?");
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([GIVE_UP]);
    await assertInvariants(w);
  });

  test("the retry does nothing more: the held reply is posted once", async () => {
    const w = await world({
      agents: ["rui"],
      judge: { followThrough: giveUpUntried },
      script: { rui: [{ text: GIVE_UP }, { text: GIVE_UP }] },
    });
    await w.say("@rui quanto vendemos em novembro no Stripe?");
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([GIVE_UP]);
    expect(await nudges(w, "untried")).toBe(1);
    await assertInvariants(w);
  });
});

test("in an agents' DM, where no person waits, a reply judged untried is still held back", async () => {
  const GIVE_UP = "Não consigo ver o changelog.";
  const ANSWER = "Changelog pronto: 3 correções e 1 recurso novo.";
  const w = await world({
    agents: ["chefe", "rita"],
    judge: {
      followThrough: (s) => (s.reply === GIVE_UP ? "untried" : "done"),
      mention: { chefe: { handoff: 0.05, needsNothing: 0.95 }, rita: { handoff: 0.05, needsNothing: 0.95 } },
    },
    script: {
      chefe: ({ n, last }) => {
        const answer = /\[Reply to your question to [^\]]*\]: (.*)/s.exec(last)?.[1];
        if (answer) return { text: `Release: ${answer.trim()}` };
        if (n === 1) return { calls: [{ name: "ask_agent", input: { agent: "@rita", question: "E o changelog?" } }] };
        return n === 2 ? { text: "Pedi a @rita; já volto." } : undefined;
      },
      rita: [{ text: GIVE_UP }, { text: ANSWER }],
    },
  });
  await w.say("@chefe prepara o release");
  await w.settle();
  expect(await nudges(w, "untried")).toBe(1);
  const rita = (await w.posts("rita")).map((p) => p.body);
  expect(rita).toContain(ANSWER);
  expect(rita).not.toContain(GIVE_UP);
  await assertInvariants(w);
});

for (const [rule, verdict, draft] of [
  ["untried", "untried", "Não consegui encontrar as notas de novembro."],
  ["promise", "continue", "Vou conferir as notas de novembro e já te envio o total."],
] as const)
  test(`background work replaces its ${rule} draft without telling the agent it was already posted`, async () => {
    const answer = "Conferi as notas. Em novembro entraram 12 pedidos.";
    const w = await world({
      agents: ["rui"],
      dmWith: "rui",
      setup: { workTools: true },
      judge: { followThrough: (s) => (s.reply === draft ? verdict : "done"), heldReply: () => "both" },
      script: {
        rui: [
          { calls: [{ name: "work_in_background", input: { title: "Os pedidos", say: "Vou conferir as notas." } }] },
          { text: draft },
          { text: answer },
        ],
      },
    });
    await w.say("Quantos pedidos entraram em novembro?");
    await w.settle();
    expect(await nudges(w, rule)).toBe(1);
    const after = requestsOf(w, "rui").at(-1) ?? [];
    const instruction = textOf(after.at(-1)?.content ?? "");
    expect(instruction).toContain("Your draft has not been sent.");
    expect(instruction).not.toContain("Posted: they have read your reply above.");
    const posts = await w.posts("rui");
    expect(posts.map((p) => p.body)).toEqual(["Vou conferir as notas.", answer]);
    expect(posts[1]?.meta.workEnd).toBeDefined();
    expect(posts[1]?.threadId).toBe(posts[0]?.threadId);
    await assertInvariants(w);
  });

test("work asked out loud in a call: a reply judged untried is held back, and only the answer goes out", async () => {
  const GIVE_UP = "Não tenho como ver o relatório de vendas daqui.";
  const ANSWER = "Achei o relatório: novembro fechou em alta de 4%.";
  const w = await world({
    agents: ["rui"],
    judge: { followThrough: (s) => (s.reply === GIVE_UP ? "untried" : "done") },
    script: { rui: [{ text: GIVE_UP }, { text: ANSWER }] },
  });
  await askInCall(w);
  await w.settle();
  expect(await nudges(w, "untried")).toBe(1);
  // The call hears one answer: a first try said in the chat before it would be one more line there.
  expect((await w.posts("rui")).map((p) => p.body)).toEqual([ANSWER]);
  await assertInvariants(w);
});

test("work asked out loud in a call: a line promising the work is held back, and only the answer goes out", async () => {
  const PROMISE = "Vou abrir o relatório de vendas agora.";
  const ANSWER = "Achei o relatório: novembro fechou em alta de 4%.";
  const w = await world({
    agents: ["rui"],
    judge: { followThrough: (s) => (s.reply === PROMISE ? "continue" : "done"), heldReply: () => "reply" },
    script: { rui: [{ text: PROMISE }, { text: ANSWER }] },
  });
  await askInCall(w);
  await w.settle();
  expect(await nudges(w, "promise")).toBe(1);
  expect((await w.posts("rui")).map((p) => p.body)).toEqual([ANSWER]);
  await assertInvariants(w);
});

describe("work asked out loud in a call, asked for more as its answer is written: the run's next words are all it hears", () => {
  const MARCH = "Março teve doze pedidos.";
  /** Rui, asked `then` while he writes `MARCH`. The judge would join any two replies. */
  const asked = async (then: string, next: string | Turn) => {
    let second: Promise<unknown>;
    const w: World = await world({
      agents: ["rui"],
      setup: { toolSources: [fakeGithub().source] },
      judge: { heldReply: () => "both" },
      script: {
        rui: ({ n }) => {
          if (n > 1) return typeof next === "string" ? { text: next } : next;
          second = askInCall(w, then);
          return { text: MARCH, hold: second };
        },
      },
    });
    await w.grant(
      "rui",
      ALL_GITHUB_SCOPES.map((s) => s.scope),
    );
    await askInCall(w, "Quantos pedidos teve março?");
    await w.settle();
    expect(await w.runs("rui")).toHaveLength(1);
    const read = textOf(requestsOf(w, "rui")[1]?.at(-1)?.content ?? "");
    expect(read.indexOf(UNHEARD_NOTE)).toBeGreaterThanOrEqual(0);
    expect(read.indexOf(then)).toBeGreaterThan(read.indexOf(UNHEARD_NOTE));
    await assertInvariants(w);
    return (await w.posts("rui")).map((p) => p.body);
  };

  test("a correction: the first answer is never told", async () => {
    const APRIL = "Abril teve vinte pedidos.";
    expect(await asked("Eu disse abril, não março.", APRIL)).toEqual([APRIL]);
  });

  test("another request: the one reply answers both, once", async () => {
    const BOTH = "Março teve doze pedidos, e a reunião é às três.";
    expect(await asked("E que horas é a reunião?", BOTH)).toEqual([BOTH]);
  });

  test("nothing to add: the first answer goes out as it was", async () => {
    expect(await asked("Isso, só isso mesmo.", "")).toEqual([MARCH]);
  });

  test("another request that stops for an approval: what it writes there goes before the card, however short", async () => {
    const input = { repo: "acme/app", pr: 42, why: "The tests passed and Ana asked for the merge in the call." };
    const [said, card, ...rest] = await asked("E faz o merge do 42.", {
      text: MARCH,
      calls: [{ name: "github_merge_pr", input }],
    });
    expect(said).toBe(MARCH);
    expect(card).toBeDefined();
    expect(rest).toEqual([]);
  });
});

/** Rui asked out loud in a call, as the voice service hands it over (`voiceHandoff`). */
const askInCall = (w: World, words = "Como fechou novembro?") =>
  w.db.transaction((tx) =>
    deliverNotice(tx, {
      orgId: w.org.id,
      agentId: w.agents.rui?.id as string,
      channelId: w.channelId,
      threadId: null,
      hop: 0,
      stretchId: null,
      notice: {
        kind: "call_ask",
        from: "Ana",
        text: `Ana asked you this out loud just now: "${words}"`,
        refs: { personId: w.owner.id, callId: crypto.randomUUID(), words },
      },
    }),
  );

describe("a promise something already keeps", () => {
  const printPromise = (s: Record<string, unknown>) =>
    /mando o print|volto/.test(String(s.reply)) ? "continue" : "done";

  test("a follow-up set earlier: no nudge and no second status", async () => {
    const w = await world({
      agents: ["otto"],
      judge: { followThrough: printPromise },
      script: {
        otto: [
          { calls: [{ name: "follow_up", input: { minutes: 15, note: "Mandar o print do app.", about: "o print" } }] },
          { text: "O app ainda está abrindo; volto às 22:05 com o print." },
          { text: "Assim que o app abrir, mando o print aqui." },
          { text: "Ainda na fila: por volta das 22:06 eu volto." },
        ],
      },
    });
    await w.say("@otto manda um print do app");
    await w.settle();
    await w.say("@otto e o print?");
    await w.settle();
    expect(await nudges(w, "promise")).toBe(0);
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([
      "O app ainda está abrindo; volto às 22:05 com o print.",
      "Assim que o app abrir, mando o print aqui.",
    ]);
    const second = (await w.runs("otto"))[1];
    expect((second?.transcript as { followThroughVerdict?: string } | undefined)?.followThroughVerdict).toBe("waiting");
    await assertInvariants(w);
  });

  test("its long work running in that thread: no nudge and no second status", async () => {
    const w = await world({
      agents: ["otto"],
      judge: { followThrough: printPromise },
      script: {
        otto: [{ text: "Assim que o app abrir, mando o print aqui." }, { text: "Ainda na fila: volto já." }],
      },
    });
    const anchor = await w.past("@otto", "Vou cuidar do print do app em segundo plano.", 5);
    await w.db.insert(schema.agentWorks).values({
      orgId: w.org.id,
      agentId: w.agents.otto?.id ?? "",
      channelId: w.channelId,
      anchorMessageId: anchor.id,
      title: "Print do app",
      ownThread: true,
      how: "agent",
      lastUpdateAt: new Date(),
      status: "live",
    });
    await w.say("@otto e o print?", { threadId: anchor.id });
    await w.settle();
    expect(await nudges(w, "promise")).toBe(0);
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([
      "Vou cuidar do print do app em segundo plano.",
      "Assim que o app abrir, mando o print aqui.",
    ]);
    await assertInvariants(w);
  });
});

describe("a final answer beside a follow-up of its own", () => {
  const ANSWER = "Fiz o relatório Norte. A exportação do Sul ainda está rodando; volto quando terminar.";
  const followUp = {
    name: "follow_up",
    input: { minutes: 15, note: "Montar o relatório Sul quando a exportação terminar.", about: "o Sul" },
  };

  test("the extra turn's 'nothing changed' is never posted: the answer goes out once", async () => {
    const w = await world({
      agents: ["otto"],
      judge: {
        followThrough: () => "done",
        meanwhile: (s) => (s.reply === ANSWER ? 0.9 : 0),
        heldReply: (s) => (String(s.reply).startsWith("Nada mudou") ? "held" : "reply"),
      },
      script: {
        otto: [
          { calls: [{ name: "create_issue", input: { title: "Relatório Norte" } }, followUp] },
          { text: ANSWER },
          { text: "Nada mudou desde a última mensagem: sigo esperando a exportação." },
        ],
      },
    });
    await w.grant("otto", ["issues:write"]);
    await w.say("@otto faz os relatórios Norte e Sul");
    await w.settle();
    expect(await nudges(w, "meanwhile")).toBe(1);
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([ANSWER]);
    // The nudged turn read its reply as unseen: nothing went out before it.
    const after = requestsOf(w, "otto").at(-1) ?? [];
    expect(textOf(after.at(-1)?.content ?? "")).toContain("Not posted yet: nobody has seen your reply above.");
    const [run] = await w.runs("otto");
    expect((run?.transcript as { held?: string } | undefined)?.held).toBeUndefined();
    await assertInvariants(w);
  });

  test("a near copy of the answer after the nudge adds nothing: the answer goes out once, never twice", async () => {
    const COPY = "Relatório Norte feito. A exportação do Sul segue rodando; volto quando terminar.";
    const w = await world({
      agents: ["otto"],
      judge: {
        followThrough: () => "done",
        meanwhile: (s) => (s.reply === ANSWER ? 0.9 : 0),
        heldReply: (s) => (s.reply === COPY ? "held" : "reply"),
      },
      script: { otto: [{ calls: [followUp] }, { text: ANSWER }, { text: COPY }] },
    });
    await w.say("@otto faz os relatórios Norte e Sul");
    await w.settle();
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([ANSWER]);
    await assertInvariants(w);
  });

  test("what the extra turn adds about another item goes out with the answer it held, as one message", async () => {
    const MORE = "Revisei também o relatório Leste: aprovado.";
    const w = await world({
      agents: ["otto"],
      judge: {
        followThrough: () => "done",
        meanwhile: (s) => (s.reply === ANSWER ? 0.9 : 0),
        // Read as standing on its own, it still never replaces the answer held beside the return.
        heldReply: () => "reply",
      },
      script: { otto: [{ calls: [followUp] }, { text: ANSWER }, { text: MORE }] },
    });
    await w.say("@otto faz os relatórios Norte, Sul e Leste");
    await w.settle();
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([`${ANSWER}\n\n${MORE}`]);
    // Its own return pending, what goes out is still judged.
    expect(w.judgedAs("follow_through").at(-1)?.state).toMatchObject({ reply: `${ANSWER}\n\n${MORE}` });
    await assertInvariants(w);
  });

  test("a result no call produced is never posted beside its own return either", async () => {
    const CLAIMED = "Mandei o relatório Norte por email. A exportação do Sul segue rodando; volto quando terminar.";
    const HONEST = "Não mandei o relatório Norte: não tenho email aqui. A exportação do Sul segue rodando.";
    const w = await world({
      agents: ["otto"],
      judge: { followThrough: (s) => (s.reply === CLAIMED ? "unbacked" : "done") },
      script: { otto: [{ calls: [followUp] }, { text: CLAIMED }, { text: HONEST }] },
    });
    await w.say("@otto manda o relatório Norte e faz o Sul");
    await w.settle();
    expect(await nudges(w, "unbacked")).toBe(1);
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([HONEST]);
    await assertInvariants(w);
  });
});

test("a held reply's judgment that gives no choice keeps both", async () => {
  const judge: Judge = { name: "fake", ask: async () => ({}) };
  expect(await heldReplyRead(judge, { orgId: "o", agentId: "a", runId: "r", held: "A", reply: "B" })).toBe("both");
});

describe("a promise it is sent to keep", () => {
  const PROMISE = "Vou rodar a exportação do Sul e te mando o resultado.";
  const RESTATED = "A exportação do Sul está rodando; te mando o resultado quando terminar.";

  test("a nudged turn that only sets a follow-up and restates the promise posts nothing more", async () => {
    const w = await world({
      agents: ["otto"],
      judge: {
        followThrough: (s) => (s.reply === PROMISE ? "continue" : "done"),
        heldReply: (s) => (s.reply === RESTATED ? "held" : "reply"),
      },
      script: {
        otto: [
          { text: PROMISE },
          { calls: [{ name: "follow_up", input: { minutes: 15, note: "Ver a exportação do Sul.", about: "o Sul" } }] },
          { text: RESTATED },
        ],
      },
    });
    await w.say("@otto roda a exportação do Sul");
    await w.settle();
    expect(await nudges(w, "promise")).toBe(1);
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([PROMISE]);
    // The nudged turn read its reply as already posted.
    const after = requestsOf(w, "otto").at(-2) ?? [];
    expect(textOf(after.at(-1)?.content ?? "")).toContain("Posted: they have read your reply above.");
    await assertInvariants(w);
  });
});

describe("a run its own follow-up woke", () => {
  const STARTED = "Comecei a exportação do Sul; volto quando terminar.";
  const STILL = "A exportação do Sul ainda está rodando; volto a olhar daqui a pouco.";
  const NEWS = "A exportação do Sul terminou: 1.240 linhas, e a planilha já está no Drive.";
  const followUp = { name: "follow_up", input: { minutes: 15, note: "Ver a exportação do Sul.", about: "o Sul" } };
  const run = (back: string, noNews: "news" | "same_wait") =>
    world({
      agents: ["otto"],
      judge: { followThrough: () => "done", noNews: (s) => (s.reply === back ? noNews : "news") },
      script: { otto: [{ calls: [followUp] }, { text: STARTED }, { calls: [followUp] }, { text: back }] },
    });

  test("only setting another follow-up and saying it is still running posts nothing", async () => {
    const w = await run(STILL, "same_wait");
    await w.say("@otto roda a exportação do Sul");
    await w.settle();
    await w.advance(16);
    expect((await w.runs("otto")).length).toBe(2);
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([STARTED]);
    // Read against what people already have: the reply of the run that set the follow-up.
    expect(w.judgedAs("no_news").at(-1)?.state).toMatchObject({ last: STARTED, reply: STILL });
    await assertInvariants(w);
  });

  test("with real news it still posts, even beside another follow-up", async () => {
    const w = await run(NEWS, "news");
    await w.say("@otto roda a exportação do Sul");
    await w.settle();
    await w.advance(16);
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([STARTED, NEWS]);
    await assertInvariants(w);
  });

  test("read against its own chain's last reply: never a reply about something else posted in between", async () => {
    const OTHER = "O relatório Norte já está no Drive.";
    const w = await world({
      agents: ["otto"],
      judge: {
        followThrough: () => "done",
        noNews: (s) => (s.last === STARTED && s.reply === STILL ? "same_wait" : "news"),
      },
      script: {
        otto: [
          { calls: [followUp] },
          { text: STARTED },
          { text: OTHER },
          { calls: [followUp] },
          { text: STILL },
          { calls: [followUp] },
          { text: STILL },
        ],
      },
    });
    await w.say("@otto roda a exportação do Sul");
    await w.settle();
    await w.say("@otto e o relatório Norte?");
    await w.settle();
    // Two wakes: the second walks back past the first, which posted nothing.
    await w.advance(16);
    await w.advance(16);
    expect((await w.runs("otto")).length).toBe(4);
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([STARTED, OTHER]);
    expect(w.judgedAs("no_news").map((j) => j.state.last)).toEqual([STARTED, STARTED]);
    await assertInvariants(w);
  });
});

describe("asking people to approve what they can't see", () => {
  const WHY = "O plano da campanha precisa do seu ok antes de qualquer envio aos clientes.";
  const PLAN =
    "Plano da campanha: semana 1, e-mail aos clientes ativos; semana 2, post no blog e nas redes; semana 3, desconto de 10% para quem não abriu. Aprova?";

  test("a reply that only points to its own notes is held, and the plan goes out whole in its place", async () => {
    const w = await world({
      agents: ["ada"],
      judge: { followThrough: (s) => (String(s.reply).startsWith("Plano da") ? "done" : "unposted") },
      script: { ada: [{ text: "Montei o plano da campanha nas minhas notas: aprova?" }, { text: PLAN }] },
    });
    await w.say("@ada monta o plano da campanha de dezembro e me traz pra aprovar");
    await w.settle();
    expect((await w.posts("ada")).map((p) => p.body)).toEqual([PLAN]);
    expect(await nudges(w, "unposted")).toBe(1);
    const nudged = requestsOf(w, "ada").at(-1) ?? [];
    expect(textOf(nudged.at(-1)?.content ?? "")).toContain(UNPOSTED_NUDGE);
    await assertInvariants(w);
  });

  test("a question card that only names the plan is asked once more, after the plan is posted", async () => {
    const w = await world({
      agents: ["ada"],
      judge: { ask: (s) => (String(s.reply ?? "").includes("semana 1") ? "person" : "unposted") },
      script: {
        ada: [
          { calls: [{ name: "ask_user", input: { question: "Aprova o plano da campanha que montei?", why: WHY } }] },
          { text: PLAN, calls: [{ name: "ask_user", input: { question: "Posso seguir com esse plano?", why: WHY } }] },
        ],
      },
    });
    await w.say("@ada monta o plano da campanha de dezembro e me traz pra aprovar");
    await w.settle();
    const results = (await w.steps((await w.runs("ada")).map((r) => r.id))).filter((s) => s.kind === "tool_result");
    expect(results.some((s) => String(s.data.content).includes(UNPOSTED_ASK))).toBe(true);
    const questions = await w.f.db.select().from(schema.agentQuestions);
    expect(questions.map((q) => q.text)).toEqual(["Posso seguir com esse plano?"]);
    await assertInvariants(w);
  });
});
