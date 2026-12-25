import { describe, expect, test } from "bun:test";
import { dropSquashedEcho } from "../src/executor";
import { dropRestated } from "../src/format";
import { opensWith } from "../src/jobs";

describe("a computer brain's answer with a squashed echo", () => {
  test("the copy of its first words without spaces is cut", () => {
    const real = "Esse pedido é pro Theo, que é quem tem o navegador aberto no app, então não vou navegar por ele.";
    const echo = "EssepedidoéproTheo,queéquemtemonavegadorabertonoapp,entãonãovounavegar";
    expect(dropSquashedEcho(`${echo}${real}`)).toBe(real);
    const short = "Nada novo. Desde 19/10 não chegou nada na INBOX.";
    expect(dropSquashedEcho(`Nadanovo.Desde19/10${short}`)).toBe(short);
  });

  test("a normal answer, a long first word or a link stays as it is", () => {
    for (const text of [
      "Deploy ok, nada mudou.",
      "Pneumoultramicroscopicossilicovulcanoconiótico é uma palavra longa.",
      "https://agentes.chat/c/general https://agentes.chat/c/general",
    ])
      expect(dropSquashedEcho(text)).toBe(text);
  });
});

describe("an agent's message spoken to another agent", () => {
  test("the handle that opens the message (after other leading mentions) is addressed", () => {
    expect(opensWith("@Ada já postei o que achei logo acima.", "ada")).toBe(true);
    expect(opensWith("  @theo, @ada vejam isso", "ada")).toBe(true);
    expect(opensWith("Achei dois pontos. A @ada pode ajustar depois.", "ada")).toBe(false);
    expect(opensWith("@adam oi", "ada")).toBe(false);
    expect(opensWith("@João, pode ver?", "jo")).toBe(false);
    expect(opensWith("@joさん", "jo")).toBe(true);
  });
});

describe("a reply that restates its first paragraph after a call", () => {
  test("the paragraph the next one repeats is dropped, the fuller one kept", () => {
    const before = "Your order shipped this morning from the Denver warehouse and should arrive Thursday by noon.";
    const after =
      "Your order shipped from the Denver warehouse this morning, and it should arrive on Thursday by noon at the latest.";
    expect(dropRestated(`${before}\n\n${after}`)).toBe(after);
  });

  test("paragraphs that say different things, a short one, a list or code stay", () => {
    for (const text of [
      "The build is green on main.\n\nThe deploy waits for your approval in the chat.",
      "Done.\n\nDone, and the cache is warm again.",
      "- order: shipped from Denver, arrives Thursday by noon\n\nThe order shipped from Denver and arrives Thursday by noon, the carrier says.",
      "```\norder shipped denver arrives thursday\n```\n\norder shipped denver arrives thursday noon",
      // Parallel paragraphs written alike: the second says more, so both stay.
      "Staging: the deploy runs migrations, restarts the workers and checks health before traffic moves.\n\nProduction: the deploy runs migrations, restarts the workers and checks health before traffic moves, then waits fifteen minutes.",
      // A before/after pair a word apart: the first is what the second changes, so both stay.
      "Current: Your order ships within three business days from our warehouse.\n\nSuggested: Your order usually ships within three business days from our warehouse.",
      "**Before:** Agents answer every message in the channel automatically today.\n\n**After:** Agents answer every message in the channel automatically today, unless muted.",
    ])
      expect(dropRestated(text)).toBe(text);
  });

  test("a paragraph restated under its own label is still dropped", () => {
    const before = "Status: your order shipped this morning from the Denver warehouse, arriving Thursday by noon.";
    const after =
      "Status: your order shipped from the Denver warehouse this morning and should arrive Thursday by noon.";
    expect(dropRestated(`${before}\n\n${after}`)).toBe(after);
  });
});
