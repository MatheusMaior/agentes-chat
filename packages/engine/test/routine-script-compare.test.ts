import { expect, test } from "bun:test";
import { createFakeJudge, type Judge } from "../src/judge";
import { compareReports, numbersIn, sameReport } from "../src/routine-scripts/compare";

/**
 * ADR 0317 §3: a routine script's report must say what its agent posted on the same firing. Code agrees on the same
 * words, or the same sentence around the same numbers however they are written; the judge weighs the rest.
 */

test("a written number reads every way it may be meant, signs and groups included", () => {
  expect(numbersIn("Assinaturas: 1.234 (+5), receita R$ 12.345,67 e 0,5% de queda.").values).toEqual([
    [1234, 1.234],
    [5],
    [12345.67],
    [0.5],
  ]);
  expect(numbersIn("1,234.5 · 1 234,5 · −3 · -2 · 10-12 · 100.000").values).toEqual([
    [1234.5],
    [1234.5],
    [-3],
    [-2],
    [10],
    [12],
    [100000, 100],
  ]);
  // A date with dots, a version or a time of day: its digit runs, one by one; no number inside a word.
  expect(numbersIn("16.12.2026 às 14:05, v2 e R2D2").values).toEqual([[16], [12], [2026], [14], [5]]);
  expect(numbersIn("O plano Pro custa R$ 1.234,50.").skeleton).toBe("o plano pro custa r$ #");
});

test("code says two reports are the same only for the same sentence around the same numbers", () => {
  expect(sameReport("Há 12 chamados  abertos.", "há 12 chamados abertos")).toBe(true);
  expect(sameReport("Há 1.234.567 assinaturas.", "Há 1,234,567 assinaturas")).toBe(true);
  expect(sameReport("Há 1.234 assinaturas.", "Há 1234 assinaturas")).toBe(true);
  expect(sameReport("Taxa de 12,46% hoje", "Taxa de 12,5% hoje")).toBe(true);
  expect(sameReport("Há 1.234 assinaturas", "Há 1.250 assinaturas")).toBe(false);
  // The same numbers on other labels, in another order or with another sign aren't the same report.
  expect(sameReport("Cancelamentos: 5, novas: 3", "Novas: 5, cancelamentos: 3")).toBe(false);
  expect(sameReport("Subiu de 118 para 120", "Subiu de 120 para 118")).toBe(false);
  expect(sameReport("Variação: -5%", "Variação: +5%")).toBe(false);
  // Other words, no numbers: code can't tell.
  expect(sameReport("Novo chamado: impressora", "Chegou um chamado da impressora")).toBe(false);
  // A whole number may name something: another pull request, year or version is never near enough for code alone,
  // nor is a count that moved (the judge weighs that one).
  expect(sameReport("PR #4521 foi aprovado", "PR #4530 foi aprovado")).toBe(false);
  expect(sameReport("Resumo do release 2025", "Resumo do release 2026")).toBe(false);
  expect(sameReport("Saiu a versão 1.10.250", "Saiu a versão 1.10.251")).toBe(false);
  expect(sameReport("Há 3.412 visitantes", "Há 3.415 visitantes")).toBe(false);
  expect(sameReport("PR #4521 foi aprovado", "PR #4521 foi aprovado.")).toBe(true);
});

const tags = { orgId: "org", agentId: "agent", runId: "run" };

test("the judge weighs what code can't tell: sure alike agrees, likely not disagrees, unsure proves nothing", async () => {
  let same = 0;
  const judge = createFakeJudge((kind, id) => (kind === "routine_script_report" && id === "same" ? same : undefined));
  const ask = (firstRun?: boolean) =>
    compareReports(judge, {
      ...tags,
      script: "O plano Pro agora custa R$ 120,00.",
      agent: "Novo preço do Pro: R$ 120,00 por mês.",
      firstRun,
    });

  expect(await compareReports(judge, { ...tags, script: "Há 12 abertos.", agent: "há 12 abertos" })).toBe("agreed");
  expect(judge.calls).toHaveLength(0);

  same = 0.9;
  expect(await ask(true)).toBe("agreed");
  expect(judge.calls[0]).toMatchObject({
    ...tags,
    kind: "routine_script_report",
    state: {
      agent: "Novo preço do Pro: R$ 120,00 por mês.",
      script: "O plano Pro agora custa R$ 120,00.",
      first_run: true,
    },
  });
  same = 0.6;
  expect(await ask()).toBeNull();
  expect(judge.calls[1]?.state.first_run).toBe(false);
  same = 0.2;
  expect(await ask()).toBe("disagreed");

  // No judge, one that fails (a confidential run's refusal is a throw) or nothing to compare: nothing.
  const down: Judge = {
    name: "down",
    ask: async () => {
      throw new Error("judge: routine_script_report is not asked in a confidential thread");
    },
  };
  expect(await compareReports(undefined, { ...tags, script: "a", agent: "b" })).toBeNull();
  expect(await compareReports(down, { ...tags, script: "a", agent: "b" })).toBeNull();
  expect(await compareReports(judge, { ...tags, script: "  ", agent: "b" })).toBeNull();
});

test("distinct release versions are not equivalent decimal quantities", () => {
  expect(sameReport("Saiu v1.2.1", "Saiu v1.2.10")).toBe(false);
  expect(sameReport("Saiu v2.10.10", "Saiu v2.10.11")).toBe(false);
  expect(sameReport("Saiu v1.2.1-rc.1", "Saiu v1.2.1-rc.10")).toBe(false);
  expect(sameReport("V1.2.1 ocupa 12,46 MB", "v1.2.1 ocupa 12,5 MB")).toBe(true);
});

test("two distinct order ids must survive number rounding", () => {
  expect(sameReport("Pedido 1290474163125931148", "Pedido 1290474163125931149")).toBe(false);
  expect(sameReport("Pedido 00012", "Pedido 12")).toBe(false);
  expect(sameReport("Pedido 1290474163125931148 com 2 itens", "Pedido 1290474163125931148 com 2 itens.")).toBe(true);
});

test("the judge cannot overrule a different release version or order id", async () => {
  const judge = createFakeJudge(() => 1);
  for (const [agent, script] of [
    ["Saiu v1.2.1", "Saiu v1.2.10"],
    ["Saiu 1.2.1", "Saiu 1.2.10"],
    ["Saiu v1.2.1-rc.1", "Saiu v1.2.1-rc.10"],
    ["De v1.2.1 para v1.2.10", "De v1.2.10 para v1.2.1"],
    ["Pedido 1290474163125931148", "Pedido 1290474163125931149"],
  ] as const) {
    expect(await compareReports(judge, { ...tags, script, agent })).toBe("disagreed");
  }
  expect(judge.calls).toHaveLength(0);
});
