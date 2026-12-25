import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { systemText, textOf } from "@agenteschat/providers";
import type { ContextBlock } from "../src/context";
import {
  advance,
  decideTurnEnd,
  languageHold,
  languageNudge,
  NUDGE_LANGUAGE_LINE,
  otherScriptNudge,
  type TurnEnd,
  withLanguageLine,
} from "../src/continuation";
import { writtenLanguage } from "../src/format";
import { closeWorlds, type World, world } from "./autonomy/harness";

/**
 * Agents keep writing in the people's language after reading English (ADR 0147, addendum of 2026-12-20): every nudge
 * ends with the language line its turn's prompt works out, and a reply that slipped into English where people write
 * another language is written again once, unposted.
 */

afterEach(closeWorlds);

const ENGLISH =
  "I checked the deploy logs: the migration timed out because the database was busy. I'll run it again now and tell you here when it is done.";
const PORTUGUESE =
  "Olhei os logs do deploy: a migração estourou o tempo porque o banco estava ocupado. Vou rodar de novo agora e te aviso aqui quando terminar.";
const ASK =
  "@rui o deploy de ontem falhou de novo, você pode ver o que aconteceu e me dizer se já dá pra rodar outra vez?";
const CHINESE = "我查看了部署日志：迁移超时了，因为数据库很忙。我现在重新运行，完成后会在这里告诉你。";
const RUSSIAN =
  "Я посмотрел логи: миграция не успела, база была занята. Запускаю ещё раз и напишу здесь, когда закончу.";
/** The line a turn a person started works out for the fixture's people (app language pt-BR). */
const PERSON_LINE = "The person's app language: pt-BR, Portuguese (Brazil).";

describe("the language a text is written in", () => {
  test("read from its commonest words, in six languages", () => {
    expect(writtenLanguage(ENGLISH)).toBe("en");
    expect(writtenLanguage(PORTUGUESE)).toBe("pt");
    expect(
      writtenLanguage(
        "Ya revisé los registros y el error viene de la migración. Ahora mismo la vuelvo a correr; cuando termine te aviso, gracias por la paciencia.",
      ),
    ).toBe("es");
    expect(
      writtenLanguage(
        "J'ai vérifié les journaux : la migration a pris trop de temps. Je la relance maintenant et je vous préviens dès que c'est fini, merci pour votre patience.",
      ),
    ).toBe("fr");
    expect(
      writtenLanguage(
        "Ich habe die Logs geprüft: die Migration hat zu lange gedauert. Ich starte sie jetzt neu und sage dir Bescheid, sobald sie fertig ist.",
      ),
    ).toBe("de");
    expect(
      writtenLanguage(
        "Ho controllato i log: la migrazione è andata in timeout perché il database era occupato. Adesso la rilancio e ti avviso appena è finita, grazie della pazienza.",
      ),
    ).toBe("it");
  });

  test("code, quotes, addresses, mentions and names never count; a short or mixed text is unclear", () => {
    const quoted = [
      PORTUGUESE,
      "`the tests pass and it is ready` https://example.com/the/and/you github.com/acme/the-and-you @the #and max_the_and",
      "```\nthe and you that this with have it is\n```",
      "> the and you that this with have it is",
    ].join("\n");
    expect(writtenLanguage(quoted)).toBe("pt");
    expect(writtenLanguage("```\nthe and you that this with have\n```\nok")).toBeNull();
    for (const text of [
      "ok",
      "Done!",
      "e aí?",
      "The tests pass and it is ready. Olhei os logs e vou rodar de novo agora, te aviso aqui.",
    ])
      expect({ text, language: writtenLanguage(text) }).toEqual({ text, language: null });
  });
});

describe("every nudge", () => {
  test("ends with the turn's own language line, or the rule itself when the turn works out none", () => {
    const system: ContextBlock[] = [{ text: "# Rules" }, { turn: true, language: true, text: PERSON_LINE }];
    expect(withLanguageLine("Go on.", system)).toBe(`Go on.\n\n${PERSON_LINE}`);
    expect(withLanguageLine("Go on.", [{ text: "# Rules" }])).toBe(`Go on.\n\n${NUDGE_LANGUAGE_LINE}`);
  });
});

describe("a reply that slipped into English", () => {
  test("names the language to write it again in, and lets a reply they asked for in English stand", () => {
    expect(languageNudge("pt", "people")).toStartWith(
      "Not posted yet: nobody has seen your reply above. It is in English, but people here write in Portuguese: write it again whole in Portuguese",
    );
    expect(languageNudge("pt", "people")).toContain(
      "If they asked for English, or your instructions say to write in it, end your turn without any text",
    );
    expect(languageNudge("de", "instructions")).toContain(
      "but nobody wrote here yet and your instructions are in German: write it again whole in German",
    );
  });

  test("is read against the person's own message, else their latest messages here, else the agent's instructions", async () => {
    const w = await world({ agents: ["rui"], people: ["bia"] });
    const hold = (over: Partial<Parameters<typeof languageHold>[2]> = {}) =>
      languageHold(
        w.db,
        { orgId: w.org.id, channelId: w.channelId },
        { reply: ENGLISH, request: "", person: null, instructions: "Answer briefly.", ...over },
      );
    const ana = (text: string) => ({ id: w.owner.id, text });
    expect(await hold({ person: ana(ASK) })).toBe(languageNudge("pt", "people"));
    expect(await hold({ person: ana("@rui can you check why the deploy failed and what we should do now?") })).toBe("");
    // Nobody wrote here yet: the instructions' language, when they read as one.
    expect(await hold()).toBe("");
    expect(
      await hold({
        instructions:
          "Você cuida do suporte da Acme. Responda sempre em português, com calma, e só mande o link quando a pessoa pedir isso.",
      }),
    ).toBe(languageNudge("pt", "instructions"));
    // A reply in their language, or one asked for in English, is never held.
    expect(await hold({ reply: PORTUGUESE, person: ana(ASK) })).toBe("");
    expect(await hold({ person: ana(ASK), request: "escreve em inglês um aviso curto pros clientes" })).toBe("");

    await w.past("bia", "Can you also check the staging logs? I think it is the same problem we had last week.", 5);
    // Another person's English, the only message here: a turn no person started writes in it.
    expect(await hold()).toBe("");
    await w.past("ana", ASK, 3);
    await w.past("ana", "não esquece de me avisar aqui quando você tiver o resultado, tá?", 2);
    // A message too short to tell: their latest messages here do, never another person's.
    expect(await hold({ person: ana("e aí?") })).toBe(languageNudge("pt", "people"));
    expect(await hold({ person: { id: w.people.bia?.id ?? "", text: "and?" } })).toBe("");
  });

  test("in a script the person doesn't write in is held; asked for, quoted, or theirs in any way, it never is", async () => {
    const w = await world({ agents: ["rui"], people: ["bia"] });
    const hold = (reply: string, text = ASK, over: Partial<Parameters<typeof languageHold>[2]> = {}) =>
      languageHold(
        w.db,
        { orgId: w.org.id, channelId: w.channelId },
        { reply, request: text, person: { id: w.owner.id, text }, instructions: "Answer briefly.", ...over },
      );
    expect(await hold(CHINESE)).toBe(otherScriptNudge("pt"));
    expect(await hold(RUSSIAN)).toBe(otherScriptNudge("pt"));
    expect(await hold(CHINESE, "tudo certo?")).toBe(otherScriptNudge(null));
    // Said in Portuguese, whatever it quotes or shows.
    expect(await hold(`O aviso na tela diz "${CHINESE}".`)).toBe("");
    expect(await hold(`Segue o texto:\n\`\`\`\n${CHINESE}\n\`\`\``)).toBe("");
    expect(await hold(`O fornecedor é a 深圳市示例科技有限公司.`)).toBe("");
    // Asked for: a translation, the language or its people by name, a text of theirs in it.
    for (const asked of [
      "traduz esse aviso pros nossos fornecedores",
      "write the same note for the Chinese team",
      "escribe un saludo en ruso para Olga",
      "übersetze das bitte",
      "o que quer dizer 迁移超时?",
    ])
      expect({ asked, held: await hold(asked.includes("ruso") ? RUSSIAN : CHINESE, asked) }).toEqual({
        asked,
        held: "",
      });
    // The agent writes in it by its instructions; nobody wrote words to tell by.
    expect(await hold(CHINESE, ASK, { instructions: "You answer our customers in Mandarin." })).toBe("");
    expect(await hold(CHINESE, "👍")).toBe("");
    expect(await hold(CHINESE, ASK, { person: null })).toBe("");
    // The person's app in that script: their short word in Latin letters says nothing.
    await w.db.update(schema.users).set({ locale: "zh-Hans" }).where(eq(schema.users.id, w.owner.id));
    expect(await hold(CHINESE, "ok")).toBe("");
    await w.db.update(schema.users).set({ locale: "pt-BR" }).where(eq(schema.users.id, w.owner.id));
    expect(await hold(CHINESE)).not.toBe("");
    // Someone here writes in it: the reply may be for them.
    await w.past("bia", "你好，部署好了吗？", 5);
    expect(await hold(CHINESE)).toBe("");
  });

  const turn = (over: Partial<TurnEnd> = {}): TurnEnd => ({
    state: { count: 0 },
    kind: "conversation",
    executed: 0,
    bound: null,
    quiet: false,
    decided: null,
    unanswered: false,
    unreached: "",
    judged: ENGLISH,
    mission: false,
    language: languageNudge("pt", "people"),
    wakesLater: async () => false,
    verdict: async () => "done",
    ...over,
  });

  test("is held once, after the judgment and the other wording rules, never between agents", async () => {
    const d = await decideTurnEnd(turn());
    expect(d).toEqual({ outcome: "continue", rule: "language", nudge: languageNudge("pt", "people") });
    const next = advance({ count: 0 }, d, 0);
    expect(next).toEqual({ count: 0, languageNudged: true });
    expect(advance({ count: 0, askNudged: true, askPending: true }, d, 0)).toMatchObject({ askPending: true });
    expect(await decideTurnEnd(turn({ state: next }))).toMatchObject({ outcome: "done", rule: "judged" });
    expect(await decideTurnEnd(turn({ state: { count: 2 } }))).toMatchObject({ rule: "language" });
    expect(await decideTurnEnd(turn({ kind: "agents_dm" }))).toMatchObject({ outcome: "done", rule: "judged" });
    expect(await decideTurnEnd(turn({ verdict: async () => "unbacked" }))).toMatchObject({ rule: "unbacked" });
    expect(await decideTurnEnd(turn({ namedTools: ["upload_file"] }))).toMatchObject({ rule: "tool_names" });
    expect(await decideTurnEnd(turn({ bound: "stuck" }))).toMatchObject({ outcome: "done", rule: "stuck" });
  });
});

const nudges = async (w: World, kind: string) =>
  (await w.steps((await w.runs()).map((r) => r.id))).filter((s) => s.data.nudged === kind).length;

/** The last message each model call of `handle` read, in order (a person's message, a tool result, a nudge). */
const lastReadBy = (w: World, handle: string) =>
  w.f.provider.calls
    .filter((c) => new RegExp(`You are [^\\n]*? \\(@${handle}\\)`).test(systemText(c.request.system)))
    .map((c) => {
      const last = c.request.messages.at(-1);
      return last ? textOf(last.content) : "";
    });

describe("a run", () => {
  test("whose reply slipped into English writes it again in the person's language: only that one is posted", async () => {
    const w = await world({ agents: ["rui"], script: { rui: [{ text: ENGLISH }, { text: PORTUGUESE }] } });
    await w.say(ASK);
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([PORTUGUESE]);
    const told = lastReadBy(w, "rui").at(-1) ?? "";
    expect(told).toStartWith(languageNudge("pt", "people"));
    expect(told).toContain(`\n\n${PERSON_LINE}`);
    expect(await nudges(w, "language")).toBe(1);
  });

  test("whose reply came in another script writes it again: only that one is posted", async () => {
    const w = await world({ agents: ["rui"], script: { rui: [{ text: CHINESE }, { text: PORTUGUESE }] } });
    await w.say(ASK);
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([PORTUGUESE]);
    expect(await nudges(w, "language")).toBe(1);
  });

  test("that writes nothing after being told posts its reply as it was; a second English reply is posted too", async () => {
    const quiet = await world({ agents: ["rui"], script: { rui: [{ text: ENGLISH }, {}] } });
    await quiet.say(ASK);
    await quiet.settle();
    expect((await quiet.posts("rui")).map((p) => p.body)).toEqual([ENGLISH]);

    const again = await world({ agents: ["rui"], script: { rui: [{ text: ENGLISH }, { text: `${ENGLISH} Sorry.` }] } });
    await again.say(ASK);
    await again.settle();
    expect((await again.posts("rui")).map((p) => p.body)).toEqual([`${ENGLISH} Sorry.`]);
    expect(await nudges(again, "language")).toBe(1);
  });

  test("asked for English, or by someone writing English, posts its English reply as it is", async () => {
    const asked = await world({ agents: ["rui"], script: { rui: [{ text: ENGLISH }] } });
    await asked.say("@rui escreve em inglês um aviso curto de manutenção pros clientes, que eu vou mandar por e-mail");
    await asked.settle();
    expect((await asked.posts("rui")).map((p) => p.body)).toEqual([ENGLISH]);

    const english = await world({ agents: ["rui"], script: { rui: [{ text: ENGLISH }] } });
    await english.say("@rui can you check why the deploy failed and tell me what we should do about it?");
    await english.settle();
    expect((await english.posts("rui")).map((p) => p.body)).toEqual([ENGLISH]);
    expect((await nudges(asked, "language")) + (await nudges(english, "language"))).toBe(0);
  });

  test("a give-up held before any call, then a reply in English: it is written again and goes out alone; the nudge ends with the language line", async () => {
    const gaveUp = "Não consegui abrir o painel de deploy agora: o login pediu um código.";
    const w = await world({
      agents: ["rui"],
      judge: { followThrough: (s) => (String(s.reply) === gaveUp ? "untried" : "done") },
      script: { rui: [{ text: gaveUp }, { text: ENGLISH }, { text: PORTUGUESE }] },
    });
    await w.say(ASK);
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([PORTUGUESE]);
    const [, kept, rewrite] = lastReadBy(w, "rui");
    expect(kept).toStartWith("Not posted yet: nobody has seen your reply above. You ended saying you couldn't");
    expect(kept).toContain(`\n\n${PERSON_LINE}`);
    expect(rewrite).toStartWith(languageNudge("pt", "people"));
    expect(await nudges(w, "untried")).toBe(1);
    expect(await nudges(w, "language")).toBe(1);
  });

  test("woken by its own note, writes in the language people write in here, not the note's", async () => {
    const w = await world({
      agents: ["rui"],
      script: {
        rui: [
          {
            calls: [
              {
                name: "follow_up",
                input: { minutes: 3, note: "Check the deploy again and send the result.", about: "o deploy" },
              },
            ],
          },
          { text: "O deploy ainda está rodando; volto em uns 3 minutos." },
          { text: ENGLISH },
          { text: PORTUGUESE },
        ],
      },
    });
    await w.say(ASK);
    await w.settle();
    await w.advance(4);
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([
      "O deploy ainda está rodando; volto em uns 3 minutos.",
      PORTUGUESE,
    ]);
    const told = lastReadBy(w, "rui").at(-1) ?? "";
    expect(told).toStartWith(languageNudge("pt", "people"));
    // A turn its own note started: the line for that turn, never the person's own.
    expect(told).toContain("\n\nAnother agent, a notice or your own note started this turn");
  });
});
