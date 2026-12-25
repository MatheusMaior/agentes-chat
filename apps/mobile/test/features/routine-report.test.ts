import { describe, expect, test } from "bun:test";
import { forgetKeptSizes, keptOpen } from "../../src/features/chat/kept-sizes";
import {
  keepReading,
  readReport,
  reportedAt,
  reportLine,
  reportLineKey,
  reportPartsOf,
} from "../../src/features/chat/routine-report";

// ADR 0259, addendum of 2026-12-22 on routines' reports: what a routine found reads at a glance on a page. Every way
// an agent opens a report is read here, and nothing it wrote is lost.

const LONG =
  "Foi às 20:01, em Campinas, no plano Time pela loja do celular. É a primeira compra e veio da página de preços, aberta quando a pessoa chegou ao limite do plano grátis. Com ela, hoje são quatro por essa página e três pela outra.";
const LATER = "Ela abriu o app pela primeira vez às 19:53, então assinou em uns nove minutos.";

describe("what a report says first", () => {
  test("a short line of its own is the title, the next one is said whole under it, and the rest folds", () => {
    const report = readReport(
      `Total de hoje: 7 assinaturas\n\nEntrou mais 1 assinatura no app 🎉\n\n${LONG}\n\n${LATER}`,
    );
    expect(report).toEqual({
      title: "Total de hoje: 7 assinaturas",
      lines: ["Entrou mais 1 assinatura no app 🎉"],
      facts: [],
      rest: `${LONG}\n\n${LATER}`,
      start: { kind: "words", text: LONG },
    });
  });

  test("the same lines with no blank one between them read the same", () => {
    const report = readReport(`Total de hoje: 7 assinaturas\nEntrou mais 1 assinatura no app 🎉\n${LONG}\n${LATER}`);
    expect(report?.title).toBe("Total de hoje: 7 assinaturas");
    expect(report?.lines).toEqual(["Entrou mais 1 assinatura no app 🎉"]);
    expect(report?.rest).toBe(`${LONG}\n${LATER}`);
  });

  test("an opening sentence in bold is the title, without its period, and its paragraph goes on under it", () => {
    const report = readReport(`**O deploy das 14:02 derrubou o login.** ${LONG}\n\n**Já voltou.** ${LATER}`);
    expect(report?.title).toBe("O deploy das 14:02 derrubou o login");
    expect(report?.lines).toEqual([]);
    expect(report?.rest).toBe(`${LONG}\n\n**Já voltou.** ${LATER}`);
    // The period may stand outside the marks, and anything else that ends the sentence stays with it.
    expect(readReport(`**Tudo no ar**. ${LONG}`)).toMatchObject({ title: "Tudo no ar", rest: LONG });
    expect(readReport(`**O que mudou**? ${LONG}`)).toMatchObject({ title: "O que mudou?", rest: LONG });
    // An emoji before or after it stays with it.
    expect(readReport(`🎉 **Mais uma assinatura!** ${LONG}`)?.title).toBe("🎉 Mais uma assinatura!");
    // One it ends on wraps with its last word, never alone on a line of its own.
    expect(readReport(`**Mais uma assinatura** 🎉\n\n${LONG}`)?.title).toBe("Mais uma assinatura\u00a0🎉");
    expect(readReport(`**Subiu 41%** 🎉🎉\n\n${LONG}`)?.title).toBe("Subiu 41%\u00a0🎉🎉");
  });

  test("a heading is the title", () => {
    expect(readReport(`## Resumo da semana\n\n${LONG}`)?.title).toBe("Resumo da semana");
    expect(readReport(`## **Novidades** do C#\n\n${LONG}`)?.title).toBe("Novidades do C#");
  });

  test("what code says stays as it was written", () => {
    expect(readReport(`**Troquei \`x ** 2\` por \`x * x\`.** ${LONG}`)).toMatchObject({
      title: "Troquei `x ** 2` por `x * x`",
      rest: LONG,
    });
    const facts = "- Fórmula: `x ** 2`\n- **Ganho:** **12%**";
    expect(readReport(`Conta mais rápida\n\n${facts}`)?.facts).toEqual([
      { label: "Fórmula", value: "`x ** 2`" },
      { label: "Ganho", value: "12%" },
    ]);
  });

  test("prose, a label, a name in bold and a lone line are no title: the words are drawn as any message's", () => {
    for (const body of [LONG, "Nada de novo.", `**Impacto:** ${LONG}`, `**Ana** mandou o contrato. ${LONG}`, ""])
      expect([body, readReport(body)]).toEqual([body, null]);
  });
});

describe("what follows the title", () => {
  const FACTS = "- **Receita:** + R$ 149 por mês\n- **De onde**: Busca do Google\n- Plano: Time, anual";

  test("pairs of a label and a value stand in two columns, whichever way they are marked", () => {
    const report = readReport(`**Mais uma assinatura: já são 8 no mês** 🎉\n\n${FACTS}\n\n${LONG}`);
    expect(report?.facts).toEqual([
      { label: "Receita", value: "+ R$ 149 por mês" },
      { label: "De onde", value: "Busca do Google" },
      { label: "Plano", value: "Time, anual" },
    ]);
    expect(report?.rest).toBe(LONG);
  });

  test("a list that is only partly pairs, or whose values are sentences, stays the list it was", () => {
    const mixed = "- Receita: R$ 149\n- Ninguém cancelou";
    expect(readReport(`Resumo de hoje\n\n${mixed}`)).toMatchObject({ facts: [], rest: mixed, start: null });
    const wordy = `- Receita: ${LONG}\n- Plano: ${LATER}`;
    expect(readReport(`Resumo de hoje\n\n${wordy}`)).toMatchObject({ facts: [], rest: wordy });
  });

  test("a line that opens a list stays with it", () => {
    const body = "Bom dia!\n\nTrês coisas hoje:\n- Enviar a proposta\n- Ligar para a Lia";
    expect(readReport(body)).toMatchObject({
      title: "Bom dia!",
      lines: [],
      rest: "Três coisas hoje:\n- Enviar a proposta\n- Ligar para a Lia",
    });
  });

  test("a time of day is no pair", () => {
    expect(readReport("Agenda de hoje\n\n- 09:30 Reunião\n- 14:00 Entrega")?.facts).toEqual([]);
  });
});

describe("what is folded", () => {
  test("a short rest shows whole", () => {
    expect(readReport(`Tudo certo hoje\n\n${LATER}`)?.start).toBeNull();
  });

  test("a long list folds to its first items, its heading with them, and its last ones are never hidden for nothing", () => {
    const items = [
      "Enviar a proposta",
      "Ligar para a Lia",
      "Fechar a nota de dezembro",
      "Rever o site",
      "Pagar o frete",
    ];
    const list = items.map((x) => `- ${x}`).join("\n");
    expect(readReport(`Bom dia!\n\n${list}`)?.start).toEqual({
      kind: "items",
      text: "- Enviar a proposta\n- Ligar para a Lia\n- Fechar a nota de dezembro",
    });
    expect(readReport(`Bom dia!\n\n## Hoje\n${list}\n\n${LONG}`)?.start).toEqual({
      kind: "items",
      text: "## Hoje\n- Enviar a proposta\n- Ligar para a Lia\n- Fechar a nota de dezembro",
    });
    const three = `- ${LONG}\n- ${LATER}\n- ${LATER}`;
    expect(readReport(`Bom dia!\n\n${three}`)?.start).toBeNull();
  });

  test("a table, a chart or code is never folded away", () => {
    for (const block of ["| Dia | Vendas |\n|---|---|\n| Seg | 12 |", '```chart\n{"type":"bar"}\n```'])
      expect(readReport(`Vendas da semana\n\n${LONG}\n\n${block}`)?.start).toBeNull();
  });
});

test("on one line a report is its title, or its first words", () => {
  expect(reportLine(`**O deploy das 14:02 derrubou o \`login\`.** ${LONG}`)).toBe(
    "O deploy das 14:02 derrubou o login",
  );
  expect(reportLine(LONG)).toStartWith("Foi às 20:01, em Campinas");
});

describe("a post that grew during the day", () => {
  const first = `Total de hoje: 6 assinaturas\n\n${LONG}`;
  const second = `Total de hoje: 7 assinaturas\n\n${LATER}`;
  const post = (meta: Record<string, unknown>, body = `${first}\n\n${second}`) => ({
    id: "m1",
    author: { type: "agent", id: "a1" },
    createdAt: "2026-12-21T11:12:00.000Z",
    editedAt: "2026-12-21T13:45:00.000Z",
    body,
    meta,
  });
  const added = { at: "2026-12-21T13:45:00.000Z", from: first.length + 2 };

  test("is each of its reports, at the time it came", () => {
    expect(reportPartsOf(post({ routineAdds: [added] }))).toEqual([
      { at: "2026-12-21T11:12:00.000Z", body: first },
      { at: "2026-12-21T13:45:00.000Z", body: second },
    ]);
  });

  test("one that doesn't say where, or whose words changed since, is never cut in the wrong place", () => {
    expect(reportPartsOf(post({}))).toBeNull();
    expect(reportPartsOf(post({ routineAdds: [added] }, `Corrigido.\n\n${first}\n\n${second}`))).toBeNull();
    expect(reportPartsOf(post({ routineAdds: [{ at: 1, from: "x" }] }))).toBeNull();
    // Said once: one report.
    expect(reportPartsOf({ ...post({}, first), editedAt: null })).toEqual([
      { at: "2026-12-21T11:12:00.000Z", body: first },
    ]);
    // An older server doesn't say whether it grew: its words as any message's.
    expect(reportPartsOf({ ...post({}), editedAt: undefined })).toBeNull();
  });

  test("last said something when its newest words came, whether it says where they start or not", () => {
    expect(reportedAt(post({ routineAdds: [added] }))).toBe("2026-12-21T13:45:00.000Z");
    expect(reportedAt(post({}))).toBe("2026-12-21T13:45:00.000Z");
    expect(reportedAt({ ...post({}, first), editedAt: null })).toBe("2026-12-21T11:12:00.000Z");
    expect(reportedAt({ ...post({}, first), editedAt: undefined })).toBe("2026-12-21T11:12:00.000Z");
  });

  test("the report being read stays open as the routine says more under it, and only that one", () => {
    // Two lines and the latest open; the routine says a fourth thing: the third is a line now.
    keepReading("m1", 2, 3);
    expect([0, 1, 2, 3].map((place) => keptOpen(reportLineKey("m1", place)))).toEqual([false, false, true, false]);
    // Drawn again with as many lines as before: nothing opens by itself.
    keepReading("m2", 3, 3);
    expect(keptOpen(reportLineKey("m2", 2))).toBe(false);
    forgetKeptSizes();
  });
});
