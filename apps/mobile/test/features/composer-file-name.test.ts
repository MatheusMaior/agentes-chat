import { describe, expect, test } from "bun:test";
import { cutShape, nameShape } from "@agenteschat/ui/file-name";
import { cutSearch, measuredCut, nameText, nextCut } from "../../src/features/files/logic";

/** The break and the join the eye doesn't see, the space and the hyphen that never part, as `nameText` writes them. */
const BREAK = "\u200b";
const JOIN = "\u2060";
const NBSP = "\u00a0";
const NB_HYPHEN = "\u2011";

describe("a waiting file's name, as the field's card draws it", () => {
  test("whole: its head may part after a _ or a ., its last word never leaves the extension", () => {
    expect(nameText(nameShape("A era dos agentes de IA começou_1080p_leve.mp4"))).toBe(
      `A era dos agentes de IA começou_${BREAK}1080p_${BREAK}leve.mp4`,
    );
    expect(nameText(nameShape("relatório final-v2.pdf"))).toBe(`relatório final-${BREAK}v2.pdf`);
    expect(nameText(nameShape("v1.2.zip"))).toBe("v1.2.zip");
    expect(nameText(nameShape("notas.txt"))).toBe("notas.txt");
  });

  test("cut: its start may part, its end with the extension stays in one piece, its spaces and hyphens included", () => {
    // A line may part after a "…" by itself: the end keeps it, so it never closes the first line.
    expect(nameText(cutShape("Proposta comercial final draft.pdf", 20))).toBe(
      `Proposta come${BREAK}…${JOIN}l${NBSP}draft.pdf`,
    );
    expect(nameText(cutShape("contrato-de-prestacao-de-servicos.pdf", 28))).toBe(
      `contrato-de-presta${BREAK}…${JOIN}e${NB_HYPHEN}servicos.pdf`,
    );
    // Only the "…" and the extension left.
    expect(nameText(cutShape("Proposta.pdf", 0))).toBe(`…${JOIN}.pdf`);
  });

  test("the cut shown is the longest that fits, found by halving as the web's card does", () => {
    const name = "Relatório trimestral de resultados da operação Brasil e América Latina - versão final revisada.docx";
    // Measures cuts as the card does, one at a time, at a width that holds cuts of up to `most` letters.
    const longest = (most: number) => {
      const asked: number[] = [];
      let search = cutSearch(name);
      for (let keep = nextCut(search); keep !== null; keep = nextCut(search)) {
        asked.push(keep);
        search = measuredCut(search, keep, keep <= most);
      }
      return { keep: search.fit, asked };
    };
    const room =
      Array.from("Relatório trimestral de resultados da operação Brasil e América Latina - versão final revisada")
        .length - 1;
    expect(cutSearch(name)).toEqual({ fit: 0, over: room + 1 });
    for (const fits of [0, 1, 22, 31, room - 1, room]) {
      const { keep, asked } = longest(fits);
      expect(keep).toBe(fits);
      // Never more passes than halving the name takes: seven for its 94 letters.
      expect(asked.length).toBeLessThanOrEqual(Math.ceil(Math.log2(room + 2)));
      expect(new Set(asked).size).toBe(asked.length);
    }
    // A name of one letter: the "…" and the extension, with nothing to measure.
    expect(nextCut(cutSearch("a.pdf"))).toBeNull();
  });
});
