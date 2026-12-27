import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import type { Proposal } from "../src/api/types";
import {
  accessLines,
  addedWords,
  appLabel,
  cardHead,
  cardProposalIds,
  changedLines,
  changeSentence,
  changeState,
  memoryLine,
  messageProposalCards,
  namesInternals,
  pendingOnAgent,
  proposalSections,
  proposalTarget,
  proposalTitle,
  proposalWhy,
  proposerOf,
  removalOf,
  reviewWords,
  settingLineText,
} from "../src/lib/proposals";

const t = ((key: string, o?: Record<string, unknown>) =>
  o && "defaultValue" in o
    ? `${key}=${o.defaultValue}`
    : o
      ? `${key} ${JSON.stringify(o)}`
      : key) as unknown as TFunction;

const row = (id: string, patch: Partial<Proposal> = {}): Proposal => ({
  id,
  agentId: `agent-${id}`,
  proposedByAgentId: "theo",
  target: { type: "agent_instructions", agentId: `agent-${id}` },
  title: "",
  why: "",
  evidence: [],
  before: "Seja breve.",
  after: "Seja breve.\n\n## Learned\n- Responder em português.",
  status: "pending",
  stale: false,
  canDecide: true,
  decider: { type: "admins" },
  createdAt: "2026-10-31T12:00:00.000Z",
  decidedBy: null,
  decidedByAgent: null,
  review: null,
  reviewed: false,
  undoable: false,
  undoneBy: null,
  undoneAt: null,
  decidedAt: null,
  ...patch,
});
const role = (id: string, patch: Partial<Proposal> = {}) =>
  row(id, { target: { type: "agent_role", agentId: `agent-${id}` }, before: "Dev", after: "Revisora", ...patch });
const access = (id: string, patch: Partial<Proposal> = {}) =>
  row(id, {
    target: { type: "agent_access", agentId: `agent-${id}` },
    before: "",
    after: "",
    access: [{ id: "browser:use", label: "Use a browser", on: false }],
    ...patch,
  });

describe("what waits on an agent's page", () => {
  test("its instructions and the skills it asked to change, nothing decided or another agent's", () => {
    const skill = row("a", {
      agentId: "ada",
      target: { type: "skill", agentId: "ada", skillId: "s", name: "relatorios" },
    });
    const list = [
      row("b", { agentId: "ada", target: { type: "agent_instructions", agentId: "ada" } }),
      skill,
      row("c", { agentId: "ada", target: { type: "agent_role", agentId: "ada" } }),
      row("d", { agentId: "theo", target: { type: "agent_instructions", agentId: "theo" } }),
      { ...skill, id: "e", status: "accepted" as const },
      // Applied and then put back (ADR 0219): nothing for the review to weigh.
      { ...skill, id: "f", status: "undone" as const },
    ];
    expect(pendingOnAgent(list, "ada").map((p) => p.id)).toEqual(["b", "a"]);
  });
});

describe("a skill on a card", () => {
  test("reads as a text change, so the phone's card shows its lines", () => {
    const skill = row("a", {
      target: { type: "skill", agentId: "agent-a", skillId: "s", name: "relatorios" },
      before: "# Passos",
      after: "# Passos\n1. Conferir os totais.",
    });
    expect(proposalSections([skill])).toMatchObject([
      { kind: "text", lines: [{ kind: "add", text: "1. Conferir os totais." }], rows: [{ id: "a" }] },
    ]);
  });
});

describe("a name and a look on a settings card", () => {
  const names = { model: (id: string) => id, person: () => undefined, channel: () => undefined, role: () => undefined };
  test("a name reads as itself, a look in words, a custom color as its code", () => {
    expect(settingLineText(t, "pt-BR", { field: "name", from: "Dev", to: "Ada" }, names)).toEqual({
      field: "rightHand.field.name",
      from: "Dev",
      to: "Ada",
    });
    const line = settingLineText(
      t,
      "pt-BR",
      { field: "look", from: null, to: { color: "#123456", eyes: "happy", accessory: "crown" } },
      names,
    );
    expect(line.from).toBe("rightHand.value.lookDefault");
    expect(line.to).toBe("#123456 · look.eyesNames.happy · look.accessories.crown");
  });
  test("an effort reads as its level; none as the model's own, auto as Automático", () => {
    expect(settingLineText(t, "pt-BR", { field: "effort", from: null, to: "xhigh" }, names)).toEqual({
      field: "rightHand.field.effort",
      from: "agentPage.work.brain.efforts.none",
      to: "agentPage.work.brain.efforts.xhigh",
    });
    expect(settingLineText(t, "pt-BR", { field: "effort", from: "auto", to: "low" }, names).from).toBe(
      "agentPage.work.brain.efforts.auto",
    );
  });
  test("Responde a reads the agents' names the server gave, or none", () => {
    expect(
      settingLineText(
        t,
        "pt-BR",
        { field: "reports_to", from: "a-nina", to: "a-bea", label: { from: "Nina", to: "Bea" } },
        names,
      ),
    ).toEqual({ field: "rightHand.field.reports_to", from: "Nina", to: "Bea" });
    expect(settingLineText(t, "pt-BR", { field: "reports_to", from: null, to: "a-bea" }, names)).toEqual({
      field: "rightHand.field.reports_to",
      from: "rightHand.value.none",
      to: "rightHand.value.anAgent",
    });
  });
  test("a department reads by its name, or none", () => {
    expect(settingLineText(t, "pt-BR", { field: "group", from: "Operações", to: "Vendas" }, names)).toEqual({
      field: "rightHand.field.group",
      from: "Operações",
      to: "Vendas",
    });
    expect(settingLineText(t, "pt-BR", { field: "group", from: "Vendas", to: null }, names)).toEqual({
      field: "rightHand.field.group",
      from: "Vendas",
      to: "rightHand.value.none",
    });
  });
});

describe("a skill line on a settings card", () => {
  const names = { model: (id: string) => id, person: () => undefined, channel: () => undefined, role: () => undefined };
  test("reads as the skill by its name, off to on", () => {
    expect(
      settingLineText(
        t,
        "pt-BR",
        { field: "skill", skillId: "s-excel", from: false, to: true, label: { to: "excel" } },
        names,
      ),
    ).toEqual({
      field: 'rightHand.field.skill {"name":"excel"}',
      from: "rightHand.value.skillOff",
      to: "rightHand.value.skillOn",
    });
  });
});

describe("a card of proposals", () => {
  test("its rows: every id, else the one an older server sent; its proposer, else the agent it changes", () => {
    expect(cardProposalIds({ proposalId: "a", proposalIds: ["a", "b"] })).toEqual(["a", "b"]);
    expect(cardProposalIds({ proposalId: "a" })).toEqual(["a"]);
    expect(cardProposalIds({ proposalIds: [] })).toEqual([]);
    expect(
      messageProposalCards({
        memoryUpdates: [
          { action: "remembered", itemId: "m", text: "x" },
          { action: "proposed", itemId: "a", text: "x", proposalId: "a", proposalIds: ["a", "b"] },
        ],
      }),
    ).toEqual([["a", "b"]]);
    expect(messageProposalCards({ proposalId: "old" })).toEqual([["old"]]);
    expect(messageProposalCards(null)).toEqual([]);
    expect(proposerOf(row("1"))).toBe("theo");
    expect(proposerOf(row("1", { proposedByAgentId: undefined }))).toBe("agent-1");
  });

  test("each change shows once: agents changed alike share it, roles and apps come after", () => {
    const swap = row("3", { before: "- Preços em $.", after: "- Preços em R$." });
    const sections = proposalSections([row("1"), access("4"), swap, role("5"), row("2")]);
    expect(sections.map((s) => [s.kind, s.rows.map((r) => r.id)])).toEqual([
      ["text", ["1", "2"]],
      ["text", ["3"]],
      ["role", ["5"]],
      ["access", ["4"]],
    ]);
    expect(changedLines(row("1"))).toEqual([
      { kind: "add", text: "## Learned" },
      { kind: "add", text: "- Responder em português." },
    ]);
    expect(changedLines(swap)).toEqual([
      { kind: "del", text: "- Preços em $." },
      { kind: "add", text: "- Preços em R$." },
    ]);
  });

  test("apps in the person's language: a built-in scope translated, a connection by its own name", () => {
    expect(appLabel(t, { id: "browser:use", label: "Use a browser", on: true })).toBe(
      "scopes.browser_use.label=Use a browser",
    );
    expect(appLabel(t, { id: "connector:c1", label: "Linear", on: true })).toBe("Linear");
    expect(appLabel(t, { id: "connector:c1", label: "Linear", on: true, level: "read" })).toBe(
      "Linear · access.level.read",
    );
    // Tools one by one: each its own line, on or off, never only that there is a choice of them.
    const stripe = {
      id: "connector:c2",
      label: "Stripe",
      on: true,
      tools: [
        { name: "zap_frob", on: true },
        { name: "zap_quux", on: false },
      ],
    };
    const lines = accessLines([{ id: "browser:use", label: "Use a browser", on: true }, stripe]);
    expect(lines.map((l) => [l.on, appLabel(t, l)])).toEqual([
      [true, "scopes.browser_use.label=Use a browser"],
      [true, "Stripe · Zap frob"],
      [false, "Stripe · Zap quux"],
    ]);
    expect(new Set(lines.map((l) => l.id)).size).toBe(3);
  });

  test("the head: what one row changes, how many agents several change, or one agent's changes", () => {
    const name = (id: string) => (id === "agent-1" ? "Ada" : "Theo");
    expect(cardHead(t, [role("1")], "Theo", name, "Acme")).toEqual({
      key: "proposals.proposes",
      values: { agent: "Theo", target: expect.stringContaining("proposals.targetRole") },
    });
    expect(cardHead(t, [row("1"), row("2")], "Theo", name, "Acme")).toEqual({
      key: "proposals.proposesMany",
      values: { agent: "Theo", count: 2 },
    });
    expect(cardHead(t, [row("1"), role("2")], "Theo", name, "Acme").key).toBe("proposals.proposesManyChanges");
    const one = cardHead(t, [row("1"), role("1"), access("1")], "Theo", name, "Acme");
    expect(one.key).toBe("proposals.proposes");
    expect(String(one.values.target)).toContain('proposals.targetChanges {"name":"Ada"');
  });

  test("the context: the workspace's by its name, a personal workspace's as what its agents know (ADR 0159)", () => {
    const name = () => "Ada";
    const context = row("1", { target: { type: "org_context" }, title: "Update the context" });
    // By name only, as before; a team's workspace reads the same.
    expect(proposalTarget(t, context, name, "Acme")).toBe('proposals.targetContext {"org":"Acme"}');
    expect(proposalTarget(t, context, name, { name: "Acme", mode: "team" })).toBe(
      'proposals.targetContext {"org":"Acme"}',
    );
    expect(proposalTitle(t, context, "Acme", name)).toBe("proposals.titleContext=Update the context");
    // A personal workspace's never reads "Personal context".
    const personal = { name: "Personal", mode: "personal" as const };
    expect(proposalTarget(t, context, name, personal)).toBe('proposals.targetContextPersonal {"org":"Personal"}');
    expect(proposalTitle(t, context, personal, name)).toBe("proposals.titleContextPersonal=Update the context");
    expect(cardHead(t, [context], "Theo", name, personal).values.target).toBe(
      'proposals.targetContextPersonal {"org":"Personal"}',
    );
    // An agent's own changes read the same in either mode.
    expect(proposalTarget(t, role("1"), name, personal)).toContain("proposals.targetRole");
  });
});

describe("the server's reasons", () => {
  test("a code reads in the person's language, an agent's words as they are", () => {
    expect(proposalWhy(t, { why: "Fica mais claro.", whyCode: null })).toBe("Fica mais claro.");
    expect(proposalWhy(t, { why: "Fica mais claro." })).toBe("Fica mais claro.");
    expect(proposalWhy(t, { why: "Remover", whyCode: "refused" })).toBe('proposals.whyCode.refused {"text":"Remover"}');
    expect(proposalWhy(t, { why: "", whyCode: "seen" })).toBe("proposals.whyCode.seen");
    expect(proposalWhy(t, { why: "", whyCode: "no_channel" })).toBe("proposals.whyCode.noChannel");
  });
  test("a lesson from a refusal says so", () => {
    expect(memoryLine(t, { text: "Remover", how: "refused" })).toBe('memory.fromRefusal {"text":"Remover"}');
    expect(memoryLine(t, { text: "Prefere curto." })).toBe("Prefere curto.");
  });
});

describe("removalOf", () => {
  const line = (field: "archive" | "delete" | "model") => ({ settings: [{ field, from: false, to: true }] });
  test("a card whose every row archives (or deletes) one agent, else none", () => {
    expect(removalOf([line("archive"), line("archive")])).toBe("archive");
    expect(removalOf([line("delete")])).toBe("delete");
    expect(removalOf([line("archive"), line("delete")])).toBeNull();
    expect(removalOf([line("archive"), line("model")])).toBeNull();
    expect(removalOf([{ settings: [...line("archive").settings, ...line("model").settings] }])).toBeNull();
    expect(removalOf([])).toBeNull();
  });
});

describe("the review's line as people read it (ADR 0219)", () => {
  const settings = { target: { type: "agent_settings" as const, agentId: "bia" } };
  const instructions = { target: { type: "agent_instructions" as const, agentId: "bia" } };

  test("a line the review wrote for people shows as it is, in any change", () => {
    const why = "Ninguém pediu para colocar a Bia no #general, então fica para quem cuida dela.";
    expect(reviewWords(t, { ...settings, review: why, reviewLocale: "pt-BR" })).toBe(why);
    expect(reviewWords(t, { ...settings, review: null, reviewLocale: "pt-BR" })).toBeNull();
    expect(reviewWords(t, { ...settings, review: "  ", reviewLocale: "pt-BR" })).toBeNull();
  });

  test("never a line naming a setting or a tool by its id, a field, an id or JSON, however it came", () => {
    const named = [
      "Turning on channel_add for Bia is a settings change no person asked for, so it is left out.",
      "Raise MONTHLY_BUDGET for Bia.",
      "Its channelId is not set.",
      "Moved to 0198a3f2-6c1e-7a4b-9f00-12ab34cd56ef.",
      'Sets {"mode":"owner"} on Bia.',
      "Run `update_agent` again.",
    ];
    for (const review of named) {
      expect({ review, internal: namesInternals(review) }).toEqual({ review, internal: true });
      for (const p of [settings, instructions])
        expect({ review, shown: reviewWords(t, { ...p, review, reviewLocale: "pt-BR" }) }).toEqual({
          review,
          shown: null,
        });
    }
    // People's words, with a channel and a model's name in them, are words.
    for (const words of ["Coloca a Bia no #general.", "Haiku → Sonnet custa menos.", "Responde pelo iPhone."])
      expect({ words, internal: namesInternals(words) }).toEqual({ words, internal: false });
  });

  test("from before the review wrote for people: shown only on a text change, whose language it took", () => {
    const old = "Turning on the seat in #general is a settings change nobody asked for.";
    // A setting's line was written in English for the agent: the row says only how it ended.
    expect(reviewWords(t, { ...settings, review: old })).toBeNull();
    expect(reviewWords(t, { ...settings, review: old, reviewLocale: null })).toBeNull();
    // A change to instructions took their language.
    expect(reviewWords(t, { ...instructions, review: "Já está nas instruções." })).toBe("Já está nas instruções.");
  });

  test("a kept line that told people to add an API key is never shown, in any language", () => {
    for (const review of [
      "Not applied: no AI account here could review it. Add one with an API key in Settings\u00a0›\u00a0AI and usage, or make the change yourself.",
      "Não aplicado: nenhuma conta de IA daqui pôde revisar. Adicione uma com chave de API em Configurações\u00a0›\u00a0IA e uso, ou faça a mudança por conta própria.",
      "適用されていません。設定 › AIと使用量でAPIキー付きのアカウントを追加するか、ご自身で変更してください。",
    ])
      for (const p of [settings, instructions]) expect(reviewWords(t, { ...p, review, reviewLocale: "en" })).toBeNull();
  });

  test("the server's own lines from before read in the reader's language, on any change", () => {
    const lines: [string, string][] = [
      ["It couldn't be reviewed now, so it wasn't applied.", "proposals.reviewLine.noReviewLegacy"],
      ["The review gave no answer.", "proposals.reviewLine.noAnswer"],
      ["Left out after review.", "proposals.reviewLine.leftOut"],
      ["The rule it made was refused by the content checks.", "proposals.reviewLine.ruleRefused"],
      ["The lesson didn't make a rule that fits the current text.", "proposals.reviewLine.noRule"],
      ["Nobody in the workspace may make this change.", "proposals.reviewLine.nobodyMay"],
    ];
    for (const [review, key] of lines) {
      expect(reviewWords(t, { ...settings, review })).toBe(key);
      expect(reviewWords(t, { ...instructions, review })).toBe(key);
    }
    // Written for people already: as it is.
    expect(reviewWords(t, { ...settings, review: "Left out after review.", reviewLocale: "en" })).toBe(
      "Left out after review.",
    );
  });
});

describe("a change in a conversation, in the agent's words", () => {
  const lang = (lng: string) => {
    const instance = i18next.createInstance();
    void instance.init({ lng, fallbackLng: "en", resources, initAsync: false, interpolation: { escapeValue: false } });
    return instance.t;
  };
  const pt = lang("pt-BR");
  const en = lang("en");
  const names: Record<string, string> = { "agent-a": "Ada", "agent-b": "Atlas", "agent-c": "Theo" };
  const name = (id: string) => names[id] ?? id;
  const skill = row("s", { target: { type: "skill", agentId: "agent-a", skillId: "sk-1", name: "relatorios" } });

  test("where each row stands", () => {
    expect(changeState(row("a", { applicable: true, status: "refused" }))).toBe("ask");
    expect(changeState(row("a", { stale: true, status: "accepted" }))).toBe("stale");
    expect(changeState(row("a", { status: "accepted" }))).toBe("made");
    expect(changeState(row("a", { status: "undone" }))).toBe("undone");
    expect(changeState(row("a", { status: "refused" }))).toBe("leftOut");
    expect(changeState(row("a"))).toBe("waiting");
  });

  test("made, proposed or asked, a sentence per kind of change", () => {
    expect(changeSentence(pt, "pt-BR", [skill], name, "made")).toBe("Corrigi a skill <b>relatorios</b>");
    expect(changeSentence(pt, "pt-BR", [skill], name, "proposed")).toBe("Propus corrigir a skill <b>relatorios</b>");
    expect(changeSentence(pt, "pt-BR", [skill], name, "ask")).toBe("Corrijo a skill <b>relatorios</b>?");
    expect(changeSentence(pt, "pt-BR", [role("a")], name, "proposed")).toBe("Propus mudar a função de <b>Ada</b>");
    expect(changeSentence(en, "en", [access("a")], name, "ask")).toBe("Should I change the apps of <b>Ada</b>?");
    const context = row("x", { target: { type: "org_context" } });
    expect(changeSentence(pt, "pt-BR", [context], name, "proposed")).toBe(
      "Propus mudar o que <b>todos os agentes</b> sabem",
    );
  });

  test("several agents are said once, each name bold on its own", () => {
    const rows = [row("a"), row("b"), row("c")];
    expect(changeSentence(pt, "pt-BR", rows.slice(0, 2), name, "proposed")).toBe(
      "Propus mudar as instruções de <b>Ada</b> e <b>Atlas</b>",
    );
    expect(changeSentence(en, "en", rows, name, "made")).toBe(
      "Changed the instructions of <b>Ada</b>, <b>Atlas</b>, and <b>Theo</b>",
    );
  });

  test("changes of different kinds say what they are for; deleting asks once, for good", () => {
    expect(changeSentence(pt, "pt-BR", [row("a"), role("a")], name, "proposed")).toBe(
      "Propus mudanças para <b>Ada</b>",
    );
    const del = (id: string) =>
      row(id, {
        target: { type: "agent_settings", agentId: `agent-${id}` },
        settings: [{ field: "delete", from: false, to: true }],
      });
    expect(changeSentence(pt, "pt-BR", [del("a"), del("b")], name, "ask")).toBe(
      "Apago <b>Ada</b> e <b>Atlas</b> para sempre?",
    );
    expect(changeSentence(pt, "pt-BR", [del("a")], name, "made")).toBe("Mudei as configurações de <b>Ada</b>");
  });

  test("the new words of a text change, past headings and list marks, or the words it takes out", () => {
    expect(addedWords(changedLines(row("a")))).toEqual({ text: "Responder em português.", gone: false });
    expect(
      addedWords(
        changedLines({ before: "# Regras\n- Seja breve.\n- Cite a fonte.", after: "# Regras\n- Seja breve." }),
      ),
    ).toEqual({ text: "Cite a fonte.", gone: true });
    expect(addedWords(changedLines({ before: "Igual.", after: "Igual." }))).toBeNull();
  });
});
