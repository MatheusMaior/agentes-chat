import { describe, expect, test } from "bun:test";
import { hitText } from "@agenteschat/client/lib/media";
import { markTerms, searchTerms } from "@agenteschat/client/lib/search-filters";
import { resultPage, searchPreview } from "../../src/features/search/logic";
import { translator } from "./fixtures";

describe("search result previews", () => {
  test("short messages and the words for media stay whole", async () => {
    const t = await translator("pt-BR");
    expect(searchPreview(hitText(t, { snippet: "**Revisão**\namanhã." }), ["revisao"]).text).toBe("Revisão amanhã.");
    expect(searchPreview(hitText(t, { snippet: "", mediaKind: "voice" }), []).text).toBe("Mensagem de voz");
    expect(searchPreview("", ["audio"]).text).toBe("");
  });

  test("the excerpt keeps a late match, its accents and the words beside it", () => {
    const terms = searchTerms('"revisao" orcamento');
    const body = `${"Já conferi o relatório. ".repeat(6)}Falta só a REVISÃO do orçamento de março.`;
    const { text: preview, marks } = searchPreview(body, terms);
    expect(preview).toBe("Falta só a REVISÃO do orçamento de março.");
    expect(preview.indexOf("REVISÃO")).toBeLessThan(24);
    expect(
      markTerms(preview, marks)
        .filter((part) => part.mark)
        .map((part) => part.text),
    ).toEqual(["REVISÃO", "orçamento"]);
  });

  test("a repeated short word cannot crowd a full phrase out of the preview", () => {
    const text = `${"Notas de ontem sobre compras. ".repeat(5)}Aguardo a aprovação de compras para enviar o pedido.`;
    const preview = searchPreview(text, searchTerms('"aprovacao de compras"'));
    expect(preview.text).toContain("aprovação de compras");
    expect(markTerms(preview.text, preview.marks).filter((part) => part.mark)).toEqual([
      { text: "aprovação de compras", mark: true },
    ]);
  });

  test("with words apart, a longer matching word takes priority over an early preposition", () => {
    const text = `${"Notas de ontem. ".repeat(8)}Aprovação pendente.`;
    expect(searchPreview(text, ["aprovacao", "de"]).text).toEndWith("Aprovação pendente.");
  });

  test("a phrase longer than the preview still lights up the words that fit", () => {
    const phrase = "Resultados das vendas dos últimos três ciclos trimestrais da loja portuguesa de material escolar";
    const preview = searchPreview(`Já conferi. ${phrase}.`, searchTerms(phrase));
    expect(preview.text).not.toContain(phrase);
    expect(markTerms(preview.text, preview.marks)).toContainEqual({ text: "Resultados", mark: true });
  });

  test("both cuts prefer whole words and never add an ellipsis after a full stop", () => {
    const opening = "Um parágrafo comprido antes do que interessa. ";
    const sentence = "Falta só a revisão do orçamento de março para liberar o envio à equipe.";
    const preview = searchPreview(`${opening}${sentence} Podemos fechar isso amanhã?`, ["revisao"]);
    expect(preview.text).toBe(sentence);
  });

  test("a cut within a sentence still signals missing words", () => {
    const preview = searchPreview("Vou levar ao encontro da equipe a última revisão para conferir.", ["revisao"]);
    expect(preview.text).toBe("… equipe a última revisão para conferir.");
  });

  test("filter-only and non-literal hits keep a short beginning", () => {
    const text = "Algumas notícias sobre o que está em andamento na equipe de atendimento. ".repeat(4);
    for (const terms of [[], ["novidades"], ["noticias"]]) {
      const preview = searchPreview(text, terms).text;
      expect(preview).toStartWith("Algumas notícias");
      expect(preview.length).toBeLessThanOrEqual(80);
    }
  });

  test("long unbroken text can be cut on both sides without breaking a surrogate pair", () => {
    const text = `${"📋".repeat(60)}Ac\u0327a\u0303o${"📋".repeat(80)}`;
    const preview = searchPreview(text, ["acao"]).text;
    expect(preview).toContain("Ac\u0327a\u0303o");
    expect(preview).toStartWith("… ");
    expect(preview).toEndWith("…");
    expect([...preview].length).toBeLessThanOrEqual(80);
    expect(preview.isWellFormed()).toBe(true);
  });
});

describe("search result sections", () => {
  test("no disclosure when the section already fits", () => {
    for (const rows of [[], [1], [1, 2, 3]]) expect(resultPage(rows, false)).toEqual({ shown: rows, folds: false });
  });

  test("opening and closing keeps the result count, order and destinations", () => {
    const hits = ["m3", "m1", "m4", "m2"].map((messageId) => ({ messageId }));
    const page = resultPage(hits, false);
    expect(page).toEqual({ shown: hits.slice(0, 3), folds: true });
    const full = resultPage(hits, true);
    expect(full.shown).toBe(hits);
    expect(full.folds).toBe(true);
    expect(full.shown[3]?.messageId).toBe("m2");
    expect(resultPage(hits, false)).toEqual(page);
  });
});
