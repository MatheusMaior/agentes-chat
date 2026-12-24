import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { flatten } from "../packages/i18n/test/check-locale";
import { outdatedKeys, SURFACES } from "./i18n";

/**
 * These speak of writing to us and send nobody to a support channel: a sent report shows the code to quote when
 * writing about it. And Contact us, which opens the support chat itself, where a server has one, with an agent's offer
 * of it. By surface and key.
 */
const WRITTEN_TO: Record<string, string[]> = {
  app: [
    "problemReport.sentText",
    "problemReport.sentTextReply",
    "supportChat.open",
    "supportChat.offer",
    "limits.members.fullTeam",
    "chat.work.step.offeringContact",
    "chat.activity.offeringContact",
  ],
  desktop: ["report.sentText", "report.sentTextReply", "menu.contactUs"],
};

describe("what the apps say", () => {
  test("only the support chat's words send people to write in", () => {
    const writeIn =
      /\bsend us\b|contact us|write to us|let us know|reach out|our support|support team|pra gente|fale com a gente|nos avise|entre em contato|contate o suporte/i;
    const said = Object.entries(SURFACES).flatMap(([surface, s]) =>
      [...flatten(s.en), ...flatten(s.ptBR)].map(([key, text]) => ({ surface, key, text })),
    );
    expect(said.filter((s) => writeIn.test(s.text) && !WRITTEN_TO[s.surface]?.includes(s.key))).toEqual([]);
  });
});

/**
 * "…" says something is under way ("Loading…", "Signing in…") or invites typing (a placeholder). A label that does
 * something ("Add a channel", "Use for") ends without it, in every language. A key is a state by its English: a
 * gerund in it, or a key named for a state or a placeholder. Composer placeholders not named so are listed here.
 */
const PLACEHOLDERS = ["files.comments.write."];
const NOT_GERUND = /\b(some|any|every|no)thing\b|\b(string|bring|king|ring|sing|spring|morning|evening|wing|thing)\b/gi;
function isState(key: string, en: string) {
  const last = (key.split(".").at(-1) ?? "").replace(/_(zero|one|two|few|many|other|female)$/g, "");
  if (/(ing|busy|pending)$/i.test(last) || /placeholder/i.test(key)) return true;
  if (PLACEHOLDERS.some((p) => key.startsWith(p))) return true;
  return /\balmost\b/i.test(en) || /\b\w{2,}ing\b/i.test(en.replace(NOT_GERUND, ""));
}

describe("labels end without an ellipsis (G10)", () => {
  test("a string ending in … is a state or a placeholder, in English, pt-BR and every locale", () => {
    const wrong: string[] = [];
    for (const [surface, s] of Object.entries(SURFACES)) {
      const en = new Map(flatten(s.en));
      const english = (key: string) => en.get(key) ?? en.get(key.replace(/_female(?=_|$)/, "")) ?? "";
      const check = (where: string, pairs: [string, string][]) => {
        for (const [key, text] of pairs)
          if (/(…|\.\.\.)$/.test(text) && !isState(key, english(key)))
            wrong.push(`${surface} ${where} ${key}: ${text}`);
      };
      check("en", [...en]);
      check("pt-BR", flatten(s.ptBR));
      const dir = join(import.meta.dir, "..", s.target("x").replace(/x\.json$/, ""));
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".json") && !f.endsWith(".source.json")))
        check(file, flatten(JSON.parse(readFileSync(join(dir, file), "utf8"))));
    }
    expect(wrong).toEqual([]);
  });

  test("the rule tells a label from a state", () => {
    expect(isState("invites.addChannel", "Add a channel…")).toBe(false);
    expect(isState("common.loading", "Loading…")).toBe(true);
    expect(isState("machines.pair.found", "Found a phone. Pairing…")).toBe(true);
    expect(isState("search.placeholder", "Search…")).toBe(true);
    expect(isState("x.more", "Something more…")).toBe(false);
  });
});

describe("translation tools", () => {
  test("a translated key whose English changed since is outdated, with the English it was translated from", () => {
    const en = { approve: "Approve and run", files_one: "One file", files_other: "{{count}} files", cancel: "Cancel" };
    const es = { approve: "Aprobar", files_one: "Un archivo", files_other: "{{count}} archivos", cancel: "Cancelar" };
    const sources = {
      approve: { value: "Approve" },
      files: { value: { one: "One file", other: "{{count}} files" } },
    };
    expect([...outdatedKeys(en, es, sources)]).toEqual([
      ["approve", { value: "Approve" }],
      // Translated before the English was kept: nobody knows what from.
      ["cancel", undefined],
    ]);
  });
});
