import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentsByAnyHandle } from "@agenteschat/client/lib/directory";
import {
  cardLevelFor,
  handleAfterRename,
  handleProblemText,
  presetChannels,
  ROLE_DEFAULTS,
  ROLE_IDS,
  takenHandles,
} from "@agenteschat/client/lib/new-agent";
import { gradientOf, hsvToHex } from "@agenteschat/ui/agent/engine";
import { hsvRgb, rgbHex, tileOf } from "../../src/features/agents/color-pick";
import {
  type AgentDraft,
  agentChanges,
  editableFields,
  fullLook,
  sameLook,
  shuffleLook,
} from "../../src/features/agents/edit";
import {
  cardHandle,
  cardReady,
  howShown,
  INSTRUCTIONS_LIMIT,
  nameIdeas,
  roleOf,
  starterOf,
} from "../../src/features/agents/new-agent";
import { AGENT_ACCESSORIES, AGENT_COLORS, AGENT_EYES, agentLook } from "../../src/features/shared/logic";
import { translator } from "./fixtures";

describe("an agent's look", () => {
  test("every part is set, unknown values fall back to the default agent", () => {
    expect(fullLook({ color: "rose", eyes: "happy", accessory: "crown" })).toEqual({
      color: "rose",
      eyes: "happy",
      accessory: "crown",
    });
    expect(fullLook({ color: "plaid", eyes: 3 })).toEqual({ color: "sky", eyes: "round", accessory: "none" });
    expect(fullLook(undefined)).toEqual({ color: "sky", eyes: "round", accessory: "none" });
  });

  test("a custom #rrggbb color is kept (lowercased); a malformed one falls back to sky", () => {
    expect(fullLook({ color: "#AABBCC", eyes: "round" }).color).toBe("#aabbcc");
    expect(agentLook({ appearance: { color: "#123abc", eyes: "dots" } }).color).toBe("#123abc");
    expect(fullLook({ color: "#abc", eyes: "round" }).color).toBe("sky");
    expect(agentLook({ appearance: { color: "#12345g" } }).color).toBe("sky");
  });

  test("Sortear always lands on a different look", () => {
    const now = fullLook({ color: "sky", eyes: "round", accessory: "none" });
    // A "random" that would give the same look every time still moves.
    expect(
      sameLook(
        shuffleLook(now, () => 0),
        now,
      ),
    ).toBe(false);
    let seed = 1;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 50; i++) {
      const next = shuffleLook(now, rand);
      expect(sameLook(next, now)).toBe(false);
      expect(AGENT_COLORS).toContain(next.color);
      expect(AGENT_EYES).toContain(next.eyes);
      expect(AGENT_ACCESSORIES).toContain(next.accessory);
    }
  });

  test("every role starts with a look the phone can draw", () => {
    for (const id of ROLE_IDS) {
      const look = ROLE_DEFAULTS[id].look;
      expect(fullLook(look)).toEqual(look);
    }
  });
});

describe("editing an agent", () => {
  const saved: AgentDraft = {
    name: "Nina",
    handle: "nina",
    role: "Atendimento",
    instructions: "Responde clientes.",
    look: { color: "teal", eyes: "happy", accessory: "headset" },
    audience: { mode: "people", userIds: ["u-bia"], roleIds: [], consultable: true },
  };

  test("who manages it changes everything, who edits it its role and instructions, its person its look too, others nothing", () => {
    expect([...editableFields({ admin: true, owner: false })].sort()).toEqual([
      "consultable",
      "instructions",
      "look",
      "name",
      "role",
    ]);
    // Someone its "Who can edit" names: how it works, never its name or its look.
    expect([...editableFields({ admin: false, editor: true, owner: false })]).toEqual(["role", "instructions"]);
    // Its owner always edits it (ADR 0085 addendum of 2026-11-17), named an editor or not.
    expect([...editableFields({ admin: false, owner: true })]).toEqual(["role", "instructions", "look", "consultable"]);
    expect([...editableFields({ admin: false, editor: true, owner: true })]).toEqual([
      "role",
      "instructions",
      "look",
      "consultable",
    ]);
    expect(editableFields({ admin: false, owner: false }).size).toBe(0);
    expect(editableFields({ admin: false, editor: false, owner: false }).size).toBe(0);
  });

  test("a save sends only what changed and may change", () => {
    const all = editableFields({ admin: true, owner: false });
    expect(agentChanges(saved, saved, all)).toBeNull();
    expect(
      agentChanges(saved, { ...saved, name: " Nina B ", look: { ...saved.look, accessory: "crown" } }, all),
    ).toEqual({ name: "Nina B", appearance: { color: "teal", eyes: "happy", accessory: "crown" } });
    // Its person's draft can't carry a new name, only how it works.
    const own = editableFields({ admin: false, owner: true });
    expect(agentChanges(saved, { ...saved, name: "Outra", instructions: "x" }, own)).toEqual({ instructions: "x" });
    // Who edits it sends its role and instructions, never a new name or look.
    const editor = editableFields({ admin: false, editor: true, owner: false });
    const renamed = { ...saved, name: "Outra", look: { ...saved.look, accessory: "crown" as const } };
    expect(agentChanges(saved, { ...renamed, role: " Suporte " }, editor)).toEqual({ role: "Suporte" });
    expect(agentChanges(saved, renamed, editor)).toBeNull();
    // An emptied name is never sent.
    expect(agentChanges(saved, { ...saved, name: "  " }, all)).toBeNull();
  });

  test("other agents can consult it (ADR 0085 addendum): its person or an admin switches it, sent with its audience", () => {
    const off = { ...saved, audience: { ...saved.audience, consultable: false } };
    const sent = { audience: { mode: "people", userIds: ["u-bia"], roleIds: [], consultable: false } };
    expect(agentChanges(saved, off, editableFields({ admin: false, owner: true }))).toEqual(sent);
    expect(agentChanges(saved, off, editableFields({ admin: true, owner: false }))).toEqual(sent);
    expect(agentChanges(saved, off, editableFields({ admin: false, owner: false }))).toBeNull();
    // Who talks to it stays with its person and who manages it: editing it doesn't change that.
    expect(agentChanges(saved, off, editableFields({ admin: false, editor: true, owner: false }))).toBeNull();
  });

  test("someone who can't edit reads the instructions drawn as Markdown, as the chat does, never its marks", () => {
    const src = readFileSync(
      join(import.meta.dir, "..", "..", "src", "features", "agents", "AgentEditScreen.tsx"),
      "utf8",
    );
    const readOnly = src.slice(
      src.indexOf('fields.has("instructions") ?'),
      src.indexOf("</GroupedList>", src.indexOf('fields.has("instructions") ?')),
    );
    expect(readOnly).toContain("<MessageText body={agent.instructions} />");
    expect(readOnly).not.toContain("{agent.instructions ||");
  });

  test("Editar hints the role with the role help, not with a one-word example", () => {
    const src = (f: string) => readFileSync(join(import.meta.dir, "..", "..", "src", "features", "agents", f), "utf8");
    expect(src("AgentEditScreen.tsx").match(/<RoleInput[\s\S]*?\/>/)?.[0]).toContain(
      'placeholder={t("agent.roleHelp")}',
    );
    // The new agent's card asks it too, its starting point's to begin with, hinted with a role's example (ADR 0164,
    // addendum of 2026-12-13).
    expect(src("NewAgentScreen.tsx").match(/<RoleInput[\s\S]*?\/>/)?.[0]).toContain(
      'placeholder={t("newAgentCard.rolePlaceholder")}',
    );
  });
});

describe("renaming an agent on the phone", () => {
  const saved: AgentDraft = {
    name: "Ada",
    handle: "ada",
    role: "Dev",
    instructions: "",
    look: fullLook(undefined),
    audience: { mode: "everyone", userIds: [], roleIds: [], consultable: true },
  };
  const all = editableFields({ admin: true, owner: false });

  test("its @ follows the new name until one is typed in Menções; Salvar sends both", () => {
    const draft = { ...saved, name: "Claudio", handle: handleAfterRename(saved, "Claudio") };
    expect(draft.handle).toBe("claudio");
    expect(agentChanges(saved, draft, all)).toEqual({ name: "Claudio", handle: "claudio" });
    expect(agentChanges(saved, { ...saved, handle: handleAfterRename(saved, "Ada", "dra") }, all)).toEqual({
      handle: "dra",
    });
    expect(handleAfterRename(saved, "Claudio", "clau")).toBe("clau");
    // Neither the agent's own person nor who edits it moves its @: it goes with its name, who manages it renames it.
    expect(agentChanges(saved, draft, editableFields({ admin: false, owner: true }))).toBeNull();
    expect(agentChanges(saved, draft, editableFields({ admin: false, editor: true, owner: false }))).toBeNull();
  });

  test("Menções says why a taken @ can't be used and offers a free one; its own old @ comes back", async () => {
    const t = await translator("pt-BR");
    const agents = [
      { id: "a1", handle: "ada", previousHandles: ["dra"] },
      { id: "a2", handle: "atlas", previousHandles: ["zeus"] },
    ];
    const taken = takenHandles(agents, [{ handle: "walter" }, { handle: null }], "a1");
    expect(handleProblemText(t, "atlas", taken)).toBe("@atlas já é de outro agente ou pessoa. Que tal @atlas-2?");
    expect(handleProblemText(t, "zeus", taken)).toBe("@zeus já é de outro agente ou pessoa. Que tal @zeus-2?");
    expect(handleProblemText(t, "walter", taken)).toBe("@walter já é de outro agente ou pessoa. Que tal @walter-2?");
    expect(handleProblemText(t, "dra", taken)).toBeNull();
    expect(handleProblemText(t, "x", taken)).toBe(
      "Use de 2 a 32 letras minúsculas, números, hífen ou _, começando por letra ou número.",
    );
    expect(t("agent.handleMoves", { handle: "claudio", old: "ada" })).toBe(
      "As menções passam a ser por @claudio. @ada continua funcionando.",
    );
    expect(t("agent.identityHelp")).toBe("É como todo mundo vê o agente. O @ acompanha o nome.");
  });

  test("a notice that names an old @ shows the agent now called by another", () => {
    const byHandle = agentsByAnyHandle([
      { id: "a1", name: "Claudio", handle: "claudio", previousHandles: ["ada"] },
      { id: "a2", name: "Atlas", handle: "atlas" },
    ]);
    expect(byHandle.get("ada")?.name).toBe("Claudio");
    expect(byHandle.get("claudio")?.name).toBe("Claudio");
    expect(byHandle.get("atlas")?.name).toBe("Atlas");
  });
});

describe("creating an agent on the phone", () => {
  const taken = new Set(["ada", "walt"]);

  test("its @ comes from the name, the next free one when that is taken; a proposal keeps the @ it named", () => {
    expect(cardHandle("Lu", taken)).toEqual({ handle: "lu", isTaken: false });
    expect(cardHandle("Ada", taken)).toEqual({ handle: "ada-2", isTaken: true });
    expect(cardHandle("  ", taken)).toEqual({ handle: "", isTaken: false });
    expect(cardHandle("Lia", taken, { name: "Lia", handle: "lia-bot" })).toEqual({ handle: "lia-bot", isTaken: false });
    // Renamed on the card, the proposal's @ goes and the new name's comes.
    expect(cardHandle("Lina", taken, { name: "Lia", handle: "lia-bot" }).handle).toBe("lina");
  });

  test("Create waits for a name and, from scratch, for what it will do; instructions past the limit hold it", () => {
    const card = { pick: "clara" as const, name: "Clara", handle: "clara", what: "", instructions: "" };
    expect(cardReady(card)).toBe(true);
    expect(cardReady({ ...card, name: " ", handle: "" })).toBe(false);
    expect(cardReady({ ...card, pick: "zero" })).toBe(false);
    expect(cardReady({ ...card, pick: "zero", what: "Cuida da minha agenda" })).toBe(true);
    expect(cardReady({ ...card, instructions: "x".repeat(INSTRUCTIONS_LIMIT.max + 1) })).toBe(false);
  });

  test("how it works: a button on the card's step until asked for, the field on a proposal and while past the limit", () => {
    const card = { part: "card" as const, asked: false, instructions: "Confere a agenda toda manhã." };
    // What it does, in the bubble, says the job: the instructions wait behind their button (ADR 0164).
    expect(howShown(card)).toBe(false);
    expect(howShown({ ...card, asked: true })).toBe(true);
    // A proposal's one card shows all of it.
    expect(howShown({ ...card, part: "all" })).toBe(true);
    // Words past the limit hold Create back: in sight, so the field says why.
    expect(howShown({ ...card, instructions: "x".repeat(INSTRUCTIONS_LIMIT.max + 1) })).toBe(true);
  });

  test("a starting point is a personal starter, a team's role, from scratch or a proposal", () => {
    expect(roleOf("dev")).toBe("dev");
    expect(roleOf("clara")).toBeNull();
    expect(roleOf("zero")).toBeNull();
    expect(roleOf("proposal")).toBeNull();
    expect(starterOf("clara")?.name).toBe("Clara");
    expect(starterOf("dev")).toBeNull();
  });

  test("name ideas fit what it will do, never a name already taken here", async () => {
    const t = await translator("pt-BR");
    const words = (key: string) => t(key);
    expect(nameIdeas(words, "Cuida da minha agenda", new Set())).toEqual(["Lia", "Hora", "Teca"]);
    expect(nameIdeas(words, "Cuida da minha agenda", new Set(["lia"]))).toEqual(["Hora", "Teca", "Dora"]);
    // Nothing that matches a theme: the usual pool, turned by a roll.
    expect(nameIdeas(words, "", new Set())).toEqual(["Sol", "Lia", "Teo"]);
    expect(nameIdeas(words, "", new Set(), 1)).toEqual(["Bia", "Nino", "Iara"]);
  });

  test("an app comes onto the card at its level: write for a person's own agent, a team's at its role's", () => {
    // A role's own level, read for an app it doesn't list.
    expect(cardLevelFor(false, "dev", "github")).toBe("write");
    expect(cardLevelFor(false, "dev", "stripe")).toBe("read");
    expect(cardLevelFor(false, "finance", "stripe")).toBe("read");
    expect(cardLevelFor(false, null, "github")).toBe("read");
    // One person's agents start with everything (ADR 0159 §3a).
    expect(cardLevelFor(true, "dev", "stripe")).toBe("write");
    const channels = [
      { id: "1", name: "Engenharia" },
      { id: "2", name: "geral" },
    ];
    expect(presetChannels("dev", channels)).toEqual(["1"]);
    expect(presetChannels("assistant", channels)).toEqual(["2"]);
  });

  test("Criar agente is a list and a card: rows that open it, its bubble and look, a level picked from a list", async () => {
    // The screens are components the tests can't render: what they wire in, as text.
    const read = (f: string) => Bun.file(new URL(`../../src/features/agents/${f}`, import.meta.url).pathname).text();
    const [screen, look] = await Promise.all([read("NewAgentScreen.tsx"), read("LookPicker.tsx")]);
    // The bar says "Criar agente" alone, never a step count; no row to bring agents from another app.
    expect(screen).toContain('<PushedHeader title={t("newAgent.title")} solid={false} grouped />');
    expect(screen).not.toContain("newAgent.stepOf");
    expect(screen).not.toContain("mobile.choices.step");
    expect(screen).not.toContain("newAgent.importCard");
    // A row opens its card, filled in by it: a chevron, never a check.
    expect(screen).toContain("pickNewAgent(pick, pickWords(t, pick));");
    expect(screen).not.toContain("checked={");
    // The card: the agent in its sky under a clear bar, its bubble, three name ideas as tags.
    expect(screen).toMatch(/<PushedHeader[^>]*\bplate\b/s);
    expect(screen).toContain("<Chip label={idea} />");
    expect(screen).toContain("hitSlop={IDEA_SLOP}");
    // Levels come from the app's picker of the three, never cycled by taps; "Nenhum" takes an app off the card.
    expect(screen).not.toContain("nextLevel");
    expect(screen).toContain("const chooseLevel = (title: string, current: string, choose: (level: Level) => void) =>");
    expect(screen).toContain('chooseLevel(app, level, (l) => setApp(i.id, l === "none" && !proposed ? null : l))');
    // The look in the list: swatches checked inside, the eyes and the accessory each on a pushed screen (ADR 0135:
    // screens, never sheets) of one large choice at a time, from the one it wears, never a list of checked rows.
    expect(screen).toContain("<LookList look={look} onChange={(value: FullLook) => changeCard({ look: value })} />");
    expect(look).toContain("<PictureCarousel");
    expect(look).toContain("all.findIndex((o) => o.key === value)");
    expect(look).toContain('label={shown.key === value ? t("look.inUse") : t("look.use")}');
    expect(look).not.toContain("checked={o.key === value}");
    expect(look).toContain('router.push("/agent-look");');
    expect(look).not.toContain("<Sheet");
  });

  test("the custom color sheet: starts from the current color, applies it on done, keeps the drag from the scroll", async () => {
    // The sheet is a component the tests can't render: what it wires in, as text.
    const sheet = await Bun.file(new URL("../../src/features/agents/ColorSheet.tsx", import.meta.url).pathname).text();
    expect(sheet).toContain("hexToHsv(pickerStart(value))");
    expect(sheet).toMatch(
      /const done = \(\) => \{\s*\(onDone \?\? onChange\)\(hex as `#\$\{string\}`\);\s*onClose\(\);/,
    );
    expect(sheet).toContain('label={doneLabel ?? t("look.useColor")} onPress={done}');
    expect(sheet).toContain("onSubmitEditing={done}");
  });

  test("a drag on the color sheet runs on the UI thread and tells the form once, when the finger lets go", async () => {
    const sheet = await Bun.file(new URL("../../src/features/agents/ColorSheet.tsx", import.meta.url).pathname).text();
    // A pan from the first touch, never the JS responder: the sheet's scroll can't take the drag over mid-way.
    expect(sheet).not.toMatch(/onResponder(Grant|Move)/);
    expect(sheet.match(/usePanGesture\(\{\s*minDistance: 0,/g)).toHaveLength(2);
    // Each move writes shared values only; the form hears the color on release, never per move.
    expect(
      sheet.match(
        /onFinalize: \(\) => \{\s*"worklet";\s*scheduleOnRN\(commit, hue\.get\(\), sat\.get\(\), val\.get\(\)\);/g,
      ),
    ).toHaveLength(2);
    expect(sheet).not.toMatch(/onUpdate: \(e\) => \{[^}]*(setHsv|onChange|scheduleOnRN)/);
    // The thumbs move by transform, the tile is drawn from the color on the UI thread.
    expect(sheet).toContain("{ translateX: sat.get() * areaW.get() - THUMB / 2 }");
    expect(sheet).toContain("const tile = useDerivedValue(() => tileOf(hue.get(), sat.get(), val.get()));");
  });

  test("the color sheet's UI-thread tile is the engine's own, over the whole picker", () => {
    const steps = Array.from({ length: 21 }, (_, i) => i / 20);
    const hues = [...Array.from({ length: 52 }, (_, i) => i * 7), 359, 359.5];
    for (const h of hues)
      for (const s of steps)
        for (const v of steps) {
          const hex = hsvToHex(h, s, v);
          expect(rgbHex(hsvRgb(h, s, v))).toBe(hex);
          expect(tileOf(h, s, v)).toEqual(gradientOf(hex));
        }
  });
});
