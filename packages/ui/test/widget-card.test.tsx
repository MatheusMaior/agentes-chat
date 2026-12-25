import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import {
  ditherTile,
  formatWidgetNumber,
  formatWithUnit,
  WidgetBody,
  WidgetCard,
  WidgetGlyph,
  widgetTileVars,
  widgetTones,
} from "../src";
import { chartBlockToWidgetSpec, WIDGET_KINDS, type WidgetSpec } from "../src/widgets/spec";
import { goalFill } from "../src/widgets/tiles";

afterEach(() => cleanup());

/** Runs `fn` with every element `width` points wide (happy-dom lays nothing out), so the charts draw. */
function withWidth<T>(width: number, fn: () => T): T {
  const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => width });
  try {
    return fn();
  } finally {
    if (was) Object.defineProperty(HTMLElement.prototype, "clientWidth", was);
    else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  }
}

const tipOf = (root: ParentNode) => {
  const tip = root.querySelector(".chart-tip");
  return tip?.getAttribute("data-on") === "true" ? tip.textContent : null;
};

/** `width`: the card in a frame that wide, as a board's cell holds it, where the geometry check lays it out. */
const card = (spec: WidgetSpec | null, over: Partial<Parameters<typeof WidgetCard>[0]> = {}, width?: number) =>
  render(
    <WidgetCard
      title="Vendas hoje"
      spec={spec}
      status="ok"
      color="amber"
      size={{ w: 4, h: 2 }}
      locale="pt-BR"
      agent={{ face: <span className="face">T</span>, name: "Theo" }}
      when="há 12 min"
      working={{ building: "montando…", updating: "atualizando…" }}
      words={WORDS}
      {...over}
    />,
    width ? { wrapper: ({ children }) => <div style={{ width }}>{children}</div> } : {},
  );

const WORDS = { went: (pct: string) => `${pct} seguiram`, fewer: "menos", more: "mais" };

describe("the widget's numbers (ADR 0135)", () => {
  test("in the reader's language: grouped, fractions only for small numbers, the unit where the chat puts it", () => {
    expect(formatWidgetNumber(18420, "pt-BR")).toBe("18.420");
    expect(formatWidgetNumber(18420, "en")).toBe("18,420");
    expect(formatWidgetNumber(3.94, "pt-BR")).toBe("3,94");
    expect(formatWidgetNumber(31.26, "en")).toBe("31.3");
    expect(formatWithUnit(41, "R$", "pt-BR")).toBe("R$ 41");
    expect(formatWithUnit(41, "%", "en")).toBe("41%");
    expect(formatWithUnit(120, "ms", "en")).toBe("120 ms");
    expect(formatWithUnit(7, undefined, "en")).toBe("7");
  });
});

describe("a widget's body, by kind", () => {
  test("a number: its prefix, the value in the app's bold tabular style, how it moved on its own line, the trend; the note in the agent's balloon", () => {
    const { container } = card({
      kind: "kpi",
      value: 18420,
      prefix: "R$",
      delta: { text: "+12%", up: true },
      note: "vs. ontem até agora",
      spark: [2, 3, 5, 4, 7],
    });
    const num = container.querySelector(".wk-num");
    expect(num?.textContent).toBe("R$18.420");
    expect(num?.querySelector(".wk-num__pre")?.textContent).toBe("R$");
    expect(container.querySelector(".wk-up")?.textContent).toBe("+12%");
    expect(container.querySelector(".wk-delta")?.textContent).toBe("+12%");
    expect(container.querySelector(".wg__body")?.textContent).not.toContain("vs. ontem");
    expect(container.querySelector(".wg__line")?.textContent).toBe("vs. ontem até agora");
    expect(container.querySelector(".wk-spark")).toBeTruthy();
    // Down is the attention tone, whatever the sign says.
    cleanup();
    const down = card({ kind: "kpi", value: 4, suffix: "abertos", delta: { text: "+2", up: false } });
    expect(down.container.querySelector(".wk-down")?.textContent).toBe("+2");
    expect(down.container.querySelector(".wk-num__suf")?.textContent).toBe("abertos");
    expect(down.container.querySelector(".wk-num__mark")).toBeNull();
    // A unit that is a mark is raised to the digits' middle; a word, a currency or a percent stays on the baseline.
    cleanup();
    const stars = card({ kind: "kpi", value: 1349, suffix: "★" });
    expect(stars.container.querySelector(".wk-num__suf")?.className).toBe("wk-num__suf wk-num__mark");
    cleanup();
    expect(card({ kind: "kpi", value: 5, prefix: "$" }).container.querySelector(".wk-num__mark")).toBeNull();
  });

  test("a number's trend takes the card's free height; its dither is cut on the curve; its last point ringed", () => {
    const { container } = withWidth(300, () => card({ kind: "kpi", value: 7, spark: [1, 3, 2, 5] }));
    const spark = container.querySelector(".wg__bleed .wk-spark") as HTMLElement;
    // As tall as its room (the card's free height), 40 at least: no height of its own.
    expect(spark.style.minHeight).toBe("40px");
    expect(spark.style.height).toBe("");
    // The dither starts in the line's own cell and its canvas is cut on the curve, level out to the card's sides.
    const clip = spark.querySelector(".ac-dline__area")?.getAttribute("style") ?? "";
    expect(clip).toContain("clip-path");
    expect(clip).toContain("path(");
    expect(clip).toContain("M0,");
    expect(clip).toContain("L300,40 L0,40 Z");
    // The last point's square stands out of the line in a ring of the card's color.
    expect(spark.querySelector("svg rect.ac-dline__on")).toBeTruthy();
  });

  test("a number's trend runs edge to edge under what the agent says, down to the card's end", () => {
    const { container } = card({ kind: "kpi", value: 7, spark: [1, 3, 2, 5], note: "Subiu." });
    const article = container.querySelector("article") as HTMLElement;
    expect(article.getAttribute("data-kind")).toBe("kpi");
    // Not in the padded body: its own strip after the agent's balloon, the card's last.
    expect(article.querySelector(".wg__body .wk-spark")).toBeNull();
    const bleed = article.querySelector(".wg__bleed");
    expect(bleed?.querySelector(".wk-spark")).toBeTruthy();
    expect(bleed?.previousElementSibling?.classList.contains("wg__say")).toBe(true);
    expect(article.lastElementChild).toBe(bleed);
    // With nothing to say, the agent's face and name after it.
    cleanup();
    const quiet = card({ kind: "kpi", value: 7, spark: [1, 3, 2, 5] }).container.querySelector("article");
    expect(quiet?.querySelector(".wg__bleed")?.nextElementSibling?.classList.contains("wg__rest")).toBe(true);
    // Alone (the chat's own renderers), the body still draws it.
    cleanup();
    const alone = render(
      <WidgetBody
        spec={{ kind: "kpi", value: 7, spark: [1, 3, 2, 5] }}
        status="ok"
        color="sky"
        size={{ w: 2, h: 2 }}
        locale="en"
      />,
    );
    expect(alone.container.querySelector(".wk-spark")).toBeTruthy();
    // A number without a trend has no strip.
    cleanup();
    expect(card({ kind: "kpi", value: 7 }).container.querySelector(".wg__bleed")).toBeNull();
  });

  test("bars read only their numbers; the unit is one quiet word above them and the note in the agent's foot", () => {
    const { container } = card({
      kind: "bars",
      labels: ["Theo", "Atlas", "Ada"],
      values: [48, 1240, 0],
      unit: "rodadas por dia",
      note: "Ada não tem rotina, mas carrega 35 issues abertas.",
    });
    expect(container.querySelector(".wk-cap")?.textContent).toBe("rodadas por dia");
    expect([...container.querySelectorAll(".wk-bar__v")].map((v) => v.textContent)).toEqual(["48", "1.240", "0"]);
    expect(container.querySelector(".wk-note")).toBeNull();
    const line = container.querySelector(".wg__line");
    expect(line?.textContent).toBe("Ada não tem rotina, mas carrega 35 issues abertas.");
    // Ended in "…" when the card is too narrow: the whole sentence on hover.
    expect(container.querySelector(".wg__saybub")?.getAttribute("title")).toBe(
      "Ada não tem rotina, mas carrega 35 issues abertas.",
    );
    // A preview (the body alone) keeps it as a caption under the chart.
    cleanup();
    const alone = render(
      <WidgetBody
        spec={{ kind: "bars", labels: ["A"], values: [1], note: "Só um." }}
        status="ok"
        color="sky"
        size={{ w: 4, h: 2 }}
        locale="pt-BR"
      />,
    );
    expect(alone.container.querySelector(".wk-note")?.textContent).toBe("Só um.");
    // The unit still reads in each bar's tip.
    cleanup();
    const tipped = withWidth(300, () =>
      card({ kind: "bars", labels: ["Theo", "Atlas"], values: [48, 1240], unit: "rodadas por dia" }),
    );
    fireEvent.pointerMove(tipped.container.querySelector(".wk-bars") as HTMLElement, { clientX: 10 });
    expect(tipOf(tipped.container)).toBe("Theo: 48 rodadas por dia");
  });

  test("the head: the title and when its data was read; the balloon: the agent's face and what it says", () => {
    const { container } = card({ kind: "kpi", value: 1, note: "Estável desde as 13h." });
    const head = container.querySelector(".wg__head");
    expect(head?.querySelector(".wg__title")?.textContent).toBe("Vendas hoje");
    expect(head?.querySelector(".wg__time")?.textContent).toBe("há 12 min");
    expect(head?.querySelector(".face")).toBeNull();
    const say = container.querySelector(".wg__say");
    expect(say?.querySelector(".wg__saybub > .wg__sayface .face")?.textContent).toBe("T");
    expect(say?.querySelector(".wg__line")?.textContent).toBe("Estável desde as 13h.");
    // Its name to a screen reader, before its words: the face shows who on the card.
    expect(say?.querySelector(".ac-visually-hidden")?.textContent).toBe("Theo: ");
    // Right after the number: no foot under it.
    expect(container.querySelector(".wg__body")?.nextElementSibling).toBe(say);
    expect(container.querySelector(".wg__foot")).toBeNull();
    // Without a note its face and its name close the card.
    cleanup();
    const quiet = card({ kind: "kpi", value: 1 }).container;
    expect(quiet.querySelector(".wg__say")).toBeNull();
    expect(quiet.querySelector(".wg__rest .wg__sayface .face")?.textContent).toBe("T");
    expect(quiet.querySelector(".wg__rest .wg__name")?.textContent).toBe("Theo");
    expect(quiet.querySelector("article")?.lastElementChild?.classList.contains("wg__rest")).toBe(true);
  });

  test("a goal: its share, the track filled that far, its line; its note in the foot", () => {
    const { container } = card({ kind: "goal", pct: 62, line: "R$ 248 mil de R$ 400 mil", note: "Bate no dia 27." });
    expect(container.querySelector(".wk-num")?.textContent).toBe("62%");
    expect((container.querySelector(".wk-goal__fill") as HTMLElement).style.getPropertyValue("--wk-pct")).toBe("62%");
    expect(container.querySelector(".wk-sub")?.textContent).toBe("R$ 248 mil de R$ 400 mil");
    expect(container.querySelector(".wg__line")?.textContent).toBe("Bate no dia 27.");
  });

  test("bars: one per label with its value, the alert's bar called out, the tallest full height", () => {
    const { container } = card({
      kind: "bars",
      labels: ["Novos", "Separando", "Enviados", "Atrasados"],
      values: [14, 9, 31, 2],
      alertIndex: 3,
    });
    const bars = [...container.querySelectorAll(".wk-bar")];
    expect(bars.map((b) => b.querySelector(".wk-bar__v")?.textContent)).toEqual(["14", "9", "31", "2"]);
    expect(bars[3]?.hasAttribute("data-alert")).toBe(true);
    expect((bars[2]?.querySelector(".wk-bar__b") as HTMLElement | null)?.style.height).toBe("100%");
    expect([...container.querySelectorAll(".wk-axis span")].map((s) => s.textContent)).toEqual([
      "Novos",
      "Separando",
      "Enviados",
      "Atrasados",
    ]);
  });

  test("a line: the dither line and its labels; its note in the foot", () => {
    const { container } = card({
      kind: "line",
      labels: ["qua", "qui", "sex", "sáb", "dom", "seg", "ter"],
      values: [6.1, 5.8, 6.4, 4.9, 4.2, 4.4, 3.9],
      note: "3,9 min no último · −36%",
    });
    expect(container.querySelector(".wk-line")).toBeTruthy();
    expect(container.querySelectorAll(".wk-axis span")).toHaveLength(7);
    expect(container.querySelector(".wg__line")?.textContent).toBe("3,9 min no último · −36%");
  });

  test("a list: each row with its word, in its tone; a summary: its sentences", () => {
    const list = card({
      kind: "list",
      rows: [
        { text: "PR #212 · frete", meta: "falhou", tone: "warn" },
        { text: "PR #210 · login", meta: "aprovado", tone: "ok" },
        { text: "PR #208 · busca" },
      ],
    });
    const rows = [...list.container.querySelectorAll(".wk-list li")];
    expect(rows.map((r) => r.querySelector(".wk-list__t")?.textContent)).toEqual([
      "PR #212 · frete",
      "PR #210 · login",
      "PR #208 · busca",
    ]);
    expect(rows[0]?.querySelector(".wk-list__s")?.getAttribute("data-tone")).toBe("warn");
    expect(rows[2]?.querySelector(".wk-list__s")).toBeNull();
    cleanup();
    const text = card({ kind: "text", items: ["A Loja Norte baixou o frete.", "Nenhuma mudança de preço."] });
    expect([...text.container.querySelectorAll(".wk-text li")].map((li) => li.textContent)).toEqual([
      "A Loja Norte baixou o frete.",
      "Nenhuma mudança de preço.",
    ]);
  });

  test("a pinned chat chart reads the same as the widget it became", () => {
    const read = chartBlockToWidgetSpec(
      JSON.stringify({
        type: "bar",
        title: "Pedidos por canal",
        labels: ["Site", "App"],
        series: [{ values: [41, 26] }],
      }),
    );
    if (!read) throw new Error("not a chart");
    const { container } = render(
      <WidgetBody spec={read.spec} status="ok" color="sky" size={{ w: 4, h: 2 }} locale="pt-BR" />,
    );
    expect([...container.querySelectorAll(".wk-bar__v")].map((v) => v.textContent)).toEqual(["41", "26"]);
  });
});

describe("the newer kinds (ADR 0135 §21)", () => {
  test("stats: each number with its name, its prefix, its move and its trend", () => {
    const { container } = card({
      kind: "stats",
      items: [
        { label: "Visitantes", value: 5295, delta: { text: "−50,5%", up: false }, spark: [9, 7, 5] },
        { label: "Receita", value: 1800, prefix: "R$", delta: { text: "+3%", up: true } },
      ],
      note: "A campanha acabou dia 22.",
    });
    const stats = [...container.querySelectorAll(".wk-stat")];
    expect(stats.map((x) => x.querySelector(".wk-stat__l")?.textContent)).toEqual(["Visitantes", "Receita"]);
    expect(stats.map((x) => x.querySelector(".wk-stat__v")?.textContent)).toEqual(["5.295", "R$1.800"]);
    expect(stats[0]?.querySelector(".wk-down")?.textContent).toBe("−50,5%");
    expect(stats[1]?.querySelector(".wk-up")?.textContent).toBe("+3%");
    expect(stats[0]?.querySelector(".wk-stat__spark")).toBeTruthy();
    expect(stats[1]?.querySelector(".wk-stat__spark")).toBeNull();
    expect((container.querySelector(".wk-stats") as HTMLElement).style.getPropertyValue("--n")).toBe("2");
    expect(container.querySelector(".wg__line")?.textContent).toBe("A campanha acabou dia 22.");
  });

  test("rank: name, bar, move and number in their columns; the biggest bar full, the unit once", () => {
    const { container } = card({
      kind: "rank",
      rows: [
        { label: "Direto", value: 7867 },
        { label: "YouTube", value: 506, delta: { text: "+18%", up: true } },
        { label: "Instagram", value: 0 },
      ],
      unit: "sessões",
    });
    expect(container.querySelector(".wk-rank__unit")?.textContent).toBe("sessões");
    const rows = [...container.querySelectorAll(".wk-rank li")];
    expect(rows.map((r) => r.querySelector(".wk-rank__v")?.textContent)).toEqual(["7.867", "506", "0"]);
    expect(rows.map((r) => r.children.length)).toEqual([4, 4, 4]);
    const width = (i: number) => (rows[i]?.querySelector(".wk-rank__bar > span") as HTMLElement | null)?.style.width;
    expect(width(0)).toBe("100%");
    // A row that has nothing still shows a sliver, never nothing.
    expect(width(2)).toBe("1.2%");
    expect(rows[1]?.querySelector(".wk-rank__d .wk-up")?.textContent).toBe("+18%");
  });

  test("rank, worst case: a long name and wide figures on a whole-width card of a 320 phone, the name whole", () => {
    // 288px: the card on a 320 phone's page. There the bar goes under the name and the move goes (a container query),
    // or the figures squeeze the name to a few letters a line: the geometry check lays this out.
    const name = "/um_caminho_sem_nenhuma_quebra_bem_mais_largo_que_o_cartão";
    const { container } = card(
      {
        kind: "rank",
        rows: [
          { label: name, value: 98765432, delta: { text: "−1.000%", up: false } },
          { label: "Loja online, região Nordeste", value: 1234567, delta: { text: "+12%", up: true } },
        ],
        unit: "sessões por dia no site inteiro",
      },
      {},
      288,
    );
    const rows = [...container.querySelectorAll(".wk-rank li")];
    expect(rows.map((r) => r.querySelector(".wk-rank__l")?.textContent)).toEqual([
      name,
      "Loja online, região Nordeste",
    ]);
    expect(rows.map((r) => r.querySelector(".wk-rank__v")?.textContent)).toEqual(["98.765.432", "1.234.567"]);
  });

  test("days: a column per week from Monday, a cell per day, the last one outlined, months and the key in words", () => {
    // Wednesday 2026-12-02 and the 9 days before it: Monday 23 Nov to Wednesday 2 Dec.
    const { container } = card({
      kind: "days",
      end: "2026-12-02",
      values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    });
    const cells = [...container.querySelectorAll(".wk-days__c")];
    // Monday first: no empty cell before the first day, two weeks.
    expect(cells).toHaveLength(10);
    expect((container.querySelector(".wk-days") as HTMLElement).style.getPropertyValue("--weeks")).toBe("2");
    expect(cells[0]?.getAttribute("data-l")).toBe("-1");
    expect(cells[9]?.getAttribute("data-l")).toBe("0");
    expect(cells[9]?.hasAttribute("data-today")).toBe(true);
    // A month is named over its first week (its Monday in its first seven days) and over the first column.
    expect([...container.querySelectorAll(".wk-days__months span")].map((m) => m.textContent)).toEqual(["nov"]);
    expect(container.querySelectorAll(".wk-days__wd")).toHaveLength(4);
    expect(container.querySelector(".wk-days__key")?.textContent).toBe("menosmais");
  });

  test("status: a row per service, its checks as ticks, its state in words; one grid for all rows", () => {
    const { container } = card({
      kind: "status",
      rows: [
        { label: "API", state: "ok", value: "99,98%", checks: [1, 1, 1] },
        { label: "Fila de e-mails", state: "warn", value: "lenta há 40 min", checks: [1, 0.5, 0] },
      ],
    });
    const rows = [...container.querySelectorAll(".wk-status li")];
    expect(rows.map((r) => r.getAttribute("data-state"))).toEqual(["ok", "warn"]);
    expect(rows.map((r) => r.querySelector(".wk-status__v")?.textContent)).toEqual(["99,98%", "lenta há 40 min"]);
    expect([...(rows[1]?.querySelectorAll(".wk-status__ticks i") ?? [])].map((i) => i.getAttribute("data-c"))).toEqual([
      "ok",
      "slow",
      "down",
    ]);
  });

  test("funnel: each bar the first step's width, the kept part and the part this step lost; the share that went on", () => {
    const { container } = card({
      kind: "funnel",
      steps: [
        { label: "Visitaram", value: 1000 },
        { label: "Criaram conta", value: 120 },
        { label: "Assinaram", value: 60 },
      ],
    });
    const rows = [...container.querySelectorAll(".wk-funnel li")];
    expect(rows.map((r) => r.querySelector(".wk-funnel__v")?.textContent)).toEqual(["1.000", "120", "60"]);
    expect(rows[0]?.querySelector(".wk-funnel__p")).toBeNull();
    expect(rows[1]?.querySelector(".wk-funnel__p")?.textContent).toBe("12% seguiram");
    expect(rows[2]?.querySelector(".wk-funnel__p")?.textContent).toBe("50% seguiram");
    const kept = (i: number) => (rows[i]?.querySelector(".wk-funnel__kept") as HTMLElement | null)?.style.width;
    const lost = (i: number) => (rows[i]?.querySelector(".wk-funnel__lost") as HTMLElement | null)?.style.width;
    expect(kept(0)).toBe("100%");
    expect(lost(0)).toBeUndefined();
    expect(kept(1)).toBe("12%");
    expect(lost(1)).toBe("88%");
    expect(lost(2)).toBe("6%");
  });

  test("share: the bar cut in the parts' sizes, densest first, and each part's share", () => {
    const { container } = card({
      kind: "share",
      parts: [
        { label: "Time", value: 41 },
        { label: "Pessoal", value: 33 },
        { label: "Grátis", value: 26 },
      ],
    });
    const segs = [...container.querySelectorAll(".wk-share__seg")] as HTMLElement[];
    expect(segs.map((x) => x.style.flexGrow)).toEqual(["41", "33", "26"]);
    expect(segs[0]?.style.background).not.toBe(segs[1]?.style.background);
    expect([...container.querySelectorAll(".wk-share__legend b")].map((b) => b.textContent)).toEqual([
      "41%",
      "33%",
      "26%",
    ]);
  });
});

describe("a widget's charts answer the pointer, a tap and the keys, as the chat's do", () => {
  test("a number's trend: the point under the pointer, its date and the value with the number's unit", () => {
    const { container } = withWidth(300, () =>
      card({
        kind: "kpi",
        value: 18420,
        prefix: "R$",
        spark: [1200, 1800, 1500, 2100],
        sparkLabels: ["1 nov", "8 nov", "15 nov", "22 nov"],
      }),
    );
    const trend = container.querySelector(".wg__bleed .ac-dline") as HTMLElement;
    expect(trend.getAttribute("aria-label")).toBe("Vendas hoje");
    expect(tipOf(container)).toBeNull();
    fireEvent.pointerMove(trend, { clientX: 105, pointerType: "mouse" });
    expect(tipOf(container)).toBe("8 nov: R$ 1.800");
    // The crosshair and the point's square mark where the reader is.
    expect(trend.querySelector(".chart-line__cursor")?.getAttribute("x1")).toBe("100");
    expect(trend.querySelector(".ac-dline__on")).toBeTruthy();
    fireEvent.pointerLeave(trend, { pointerType: "mouse" });
    expect(tipOf(container)).toBeNull();
    // A tap keeps its point until the chart loses focus.
    fireEvent.pointerDown(trend, { clientX: 290, pointerType: "touch" });
    fireEvent.pointerLeave(trend, { pointerType: "touch" });
    expect(tipOf(container)).toBe("22 nov: R$ 2.100");
    fireEvent.blur(trend);
    expect(tipOf(container)).toBeNull();
  });

  test("with the keyboard: focus shows the last point, the arrows walk the line, Escape hides it", () => {
    const { container } = withWidth(300, () =>
      card({ kind: "kpi", value: 7, suffix: "%", spark: [3, 5, 7], sparkLabels: ["seg", "ter", "qua"] }),
    );
    const trend = container.querySelector(".wg__bleed .ac-dline") as HTMLElement;
    expect(trend.tabIndex).toBe(0);
    fireEvent.focus(trend);
    expect(tipOf(container)).toBe("qua: 7%");
    fireEvent.keyDown(trend, { key: "ArrowLeft" });
    expect(tipOf(container)).toBe("ter: 5%");
    fireEvent.keyDown(trend, { key: "Home" });
    fireEvent.keyDown(trend, { key: "ArrowLeft" });
    expect(tipOf(container)).toBe("seg: 3%");
    // What it says reaches a screen reader too.
    expect(trend.querySelector("[aria-live]")?.textContent).toBe("seg: 3%");
    fireEvent.keyDown(trend, { key: "Escape" });
    expect(tipOf(container)).toBeNull();
    // A trend with no labels says the value alone.
    cleanup();
    const bare = withWidth(300, () => card({ kind: "kpi", value: 7, spark: [3, 5] }));
    fireEvent.focus(bare.container.querySelector(".wg__bleed .ac-dline") as HTMLElement);
    expect(tipOf(bare.container)).toBe("5");
    // A prefix and a suffix both read: a value in thousands never loses its "k".
    cleanup();
    const both = withWidth(300, () =>
      card({ kind: "kpi", value: 45.3, prefix: "$", suffix: "k", spark: [41.5, 45.3] }),
    );
    fireEvent.focus(both.container.querySelector(".wg__bleed .ac-dline") as HTMLElement);
    expect(tipOf(both.container)).toBe("$ 45,3 k");
  });

  test("a line: the label and the value with its unit", () => {
    const { container } = withWidth(300, () =>
      card({ kind: "line", labels: ["qua", "qui", "sex"], values: [6.1, 5.8, 6.4], unit: "min" }),
    );
    const line = container.querySelector(".wk-line") as HTMLElement;
    fireEvent.pointerMove(line, { clientX: 150, pointerType: "mouse" });
    expect(tipOf(container)).toBe("qui: 5,8 min");
  });

  test("bars: the one under the pointer stays, the others dim; the arrows walk them", () => {
    const { container } = withWidth(300, () =>
      card({ kind: "bars", labels: ["Novos", "Separando", "Enviados"], values: [14, 9, 31] }),
    );
    const bars = container.querySelector(".wk-bars") as HTMLElement;
    fireEvent.pointerMove(bars, { clientX: 250, pointerType: "mouse" });
    expect(tipOf(container)).toBe("Enviados: 31");
    expect([...container.querySelectorAll(".wk-bar")].map((b) => b.hasAttribute("data-dim"))).toEqual([
      true,
      true,
      false,
    ]);
    fireEvent.keyDown(bars, { key: "ArrowLeft" });
    expect(tipOf(container)).toBe("Separando: 9");
  });
});

describe("a widget's states", () => {
  test("being built: the agent's dither wave alone; its balloon says it, with the face it was given (in its aura)", () => {
    const { container, getByRole } = card(null, { status: "building" });
    expect(container.querySelector(".wk-build > .wk-build__dither:only-child")).toBeTruthy();
    expect(container.querySelector(".wk-build p")).toBeNull();
    const article = getByRole("article", { name: "Vendas hoje" });
    expect(article.getAttribute("data-state")).toBe("building");
    expect(article.getAttribute("aria-busy")).toBe("true");
    const foot = getByRole("status");
    expect(foot.querySelector(".wg__line")?.textContent).toBe("montando…");
    expect(foot.querySelector(".wg__sayface > .face")).toBeTruthy();
    // The step opens the balloon with a capital (its words are written to follow a name).
    expect(foot.getAttribute("data-busy")).toBe("true");
    // No time yet, and what the agent is doing when it is known.
    expect(container.querySelector(".wg__time")).toBeNull();
    cleanup();
    const step = card(null, { status: "building", step: "lendo o Stripe" }).getByRole("status");
    expect(step.querySelector(".wg__line")?.textContent).toBe("lendo o Stripe");
  });

  test("updating keeps the last data readable; failed keeps it, greyed; new data flashes once", async () => {
    const spec: WidgetSpec = { kind: "kpi", value: 100, note: "Estável." };
    const view = card(spec, { status: "updating", step: "lendo o GitHub" });
    const article = view.getByRole("article", { name: "Vendas hoje" });
    expect(article.getAttribute("data-state")).toBe("updating");
    expect(article.querySelector(".wg__sweep")).toBeNull();
    expect(article.querySelector(".wk-num")?.textContent).toBe("100");
    expect(view.getByRole("status").querySelector(".wg__line")?.textContent).toBe("lendo o GitHub");
    view.rerender(
      <WidgetCard
        title="Vendas hoje"
        spec={{ kind: "kpi", value: 140 }}
        status="ok"
        color="amber"
        size={{ w: 4, h: 2 }}
        locale="pt-BR"
        agent={{ face: <span>T</span>, name: "Theo" }}
      />,
    );
    await act(async () => {});
    expect(article.querySelector(".wg__body")?.classList.contains("wg__flash")).toBe(true);
    expect(article.querySelector(".wk-num")?.getAttribute("data-value")).toBe("140");
    view.rerender(
      <WidgetCard
        title="Vendas hoje"
        spec={{ kind: "kpi", value: 140 }}
        status="failed"
        color="amber"
        size={{ w: 4, h: 2 }}
        locale="pt-BR"
        agent={{ face: <span>T</span>, name: "Theo" }}
        failure={{ line: "Não consegui atualizar" }}
      />,
    );
    expect(article.getAttribute("data-state")).toBe("failed");
    expect(article.querySelector(".wk-num")).toBeTruthy();
    // Its agent says it in its balloon (ADR 0135 §22), in place of its note; no foot.
    expect(article.querySelector(".wg__say .wg__line")?.textContent).toBe("Não consegui atualizar");
    expect(article.querySelector(".wg__foot--note")).toBeNull();
    expect(article.querySelector(".wg__rest")).toBeNull();
  });

  test("a failure: one short line in the agent's balloon, the reason behind its ⓘ, the way out beside it", () => {
    const reason =
      "O Stripe continua sem acesso para mim: precisa ser reconectado e um admin precisa ativar as ferramentas.";
    let resolved = 0;
    const view = card(
      { kind: "kpi", value: 55203, note: "Estável." },
      {
        status: "failed",
        failure: {
          line: "Não consegui atualizar",
          detail: reason,
          action: (
            <button type="button" onClick={() => resolved++}>
              Resolver
            </button>
          ),
        },
      },
    );
    const say = view.getByRole("status");
    expect(say.classList.contains("wg__say")).toBe(true);
    // The short line, never the reason's paragraph; the whole reason behind its ⓘ, which touch and the keyboard open.
    expect(say.querySelector(".wg__line")?.textContent).toBe("Não consegui atualizar");
    expect(view.queryByRole("tooltip")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Não consegui atualizar" }));
    expect(view.getByRole("tooltip").textContent).toBe(reason);
    // The note it had gives way; the way out sits beside the balloon.
    expect(view.container.textContent).not.toContain("Estável.");
    fireEvent.click(view.getByRole("button", { name: "Resolver" }));
    expect(resolved).toBe(1);
    expect(view.getByRole("button", { name: "Resolver" }).closest(".wg__sayact")).toBeTruthy();
    expect(view.container.querySelector(".wg__foot")).toBeNull();
  });

  test("a failure with no detail: its line alone; a wait's foot wins over it", () => {
    const view = card({ kind: "kpi", value: 1 }, { status: "failed", failure: { line: "Não consegui atualizar" } });
    expect(view.container.querySelector(".wg__line")?.textContent).toBe("Não consegui atualizar");
    expect(view.container.querySelector(".wg__say .ac-hint, .wg__sayact")).toBeNull();
    view.rerender(
      <WidgetCard
        title="Vendas hoje"
        spec={{ kind: "kpi", value: 1 }}
        status="failed"
        color="amber"
        size={{ w: 4, h: 2 }}
        locale="pt-BR"
        agent={{ face: <span>T</span>, name: "Theo" }}
        failure={{ line: "Não consegui atualizar" }}
        footer={<span>Esperando o plano do Theo voltar às 13:00</span>}
      />,
    );
    expect(view.container.querySelector(".wg__say")).toBeNull();
    expect(view.container.querySelector(".wg__foot--note")?.textContent).toBe(
      "Esperando o plano do Theo voltar às 13:00",
    );
  });

  test("under a mouse the agent peeks over the card's top edge (drawn from the first time, then risen)", async () => {
    const { container } = card({ kind: "kpi", value: 1 });
    const article = container.querySelector("article") as HTMLElement;
    expect(container.querySelector(".wg__peek")).toBeNull();
    fireEvent.pointerEnter(article, { pointerType: "touch" });
    expect(container.querySelector(".wg__peek")).toBeNull();
    fireEvent.pointerEnter(article, { pointerType: "mouse" });
    expect(container.querySelector(".wg__peek .face")).toBeTruthy();
    await act(() => new Promise((r) => setTimeout(r, 40)));
    expect(article.hasAttribute("data-peek")).toBe(true);
  });

  test("its title opens it; its actions sit in the head", () => {
    let opened = 0;
    const view = card(
      { kind: "kpi", value: 1 },
      { onOpen: () => opened++, actions: <button type="button">Mais</button> },
    );
    fireEvent.click(view.getByRole("button", { name: "Vendas hoje" }));
    expect(opened).toBe(1);
    expect(view.container.querySelector(".wg__acts")?.textContent).toBe("Mais");
  });
});

describe("Organize on a widget", () => {
  test("the size menu, remove and the grip take the actions' place; the grip's arrows move it", () => {
    const calls: string[] = [];
    const view = card(
      { kind: "kpi", value: 1 },
      {
        actions: <button type="button">Mais</button>,
        organize: {
          sizeLabel: "Tamanho",
          size: "4x2",
          sizeText: "4 × 2",
          sizes: [
            { value: "4x2", label: "4 × 2", w: 4, h: 2 },
            { value: "4x3", label: "4 × 3", w: 4, h: 3 },
          ],
          removeLabel: "Tirar do Início",
          dragLabel: "Arraste para mover",
          onSize: (size) => calls.push(`size ${size}`),
          onRemove: () => calls.push("remove"),
          onMove: (d) => calls.push(`move ${d}`),
        },
      },
    );
    expect(view.queryByRole("button", { name: "Mais" })).toBeNull();
    // The size opens its menu (ADR 0135 §23): each size drawn on the board, the one it has checked.
    const size = view.getByRole("button", { name: "Tamanho: 4 × 2" });
    size.focus();
    fireEvent.keyDown(size, { key: "Enter" });
    fireEvent.keyUp(size, { key: "Enter" });
    const menu = view.getByRole("menu");
    expect(menu.querySelectorAll(".ac-wglyph--size")).toHaveLength(2);
    expect(view.getByRole("menuitemradio", { name: "4 × 2" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(view.getByRole("menuitemradio", { name: "4 × 3" }));
    fireEvent.click(view.getByRole("button", { name: "Tirar do Início" }));
    const grip = view.getByRole("button", { name: "Arraste para mover" });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    fireEvent.keyDown(grip, { key: "ArrowUp" });
    fireEvent.keyDown(grip, { key: "a" });
    expect(calls).toEqual(["size 4x3", "remove", "move 1", "move -1"]);
    // The title doesn't open while organizing.
    expect(view.queryByRole("button", { name: "Vendas hoje" })).toBeNull();
  });
});

describe("the agent's tones", () => {
  test("the stroke deep on a light page and light on a dark one; the fill a fine 1px Bayer tile, half its cells (ADR 0135 §22)", () => {
    const light = widgetTones("amber", false);
    const dark = widgetTones("amber", true);
    expect(light.stroke).not.toBe(dark.stroke);
    const vars = widgetTileVars("amber", false) as unknown as Record<string, string>;
    expect(vars["--wg-s"]).toBe(light.stroke);
    expect(vars["--wg-f"]).toBe(light.fill);
    expect(vars["--wg-tile"]).toBe(ditherTile(light.fill));
    const svg = decodeURIComponent(vars["--wg-tile"] ?? "");
    expect(svg).toContain('width="8" height="8"');
    expect(svg).toContain('width="1" height="1"');
    expect(svg).not.toContain('width="2" height="2"');
    expect(svg.match(/<rect /g)).toHaveLength(32);
    // Cached: the same string for the same tone.
    expect(ditherTile(light.fill)).toBe(vars["--wg-tile"] as string);
  });

  test("each format has its glyph, decorative", () => {
    for (const kind of ["auto", ...WIDGET_KINDS] as const) {
      const { container } = render(<WidgetGlyph kind={kind} size={28} />);
      const svg = container.querySelector("svg");
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      expect(svg?.children.length).toBeGreaterThan(0);
      cleanup();
    }
  });
});

describe("a widget's look (ADR 0324 §1)", () => {
  const SUN = { ground: "sun", voice: "display", texture: "plain" } as const;
  const DAYS: WidgetSpec = {
    kind: "custom",
    parts: [
      { type: "number", key: "days", unit: "dias" },
      { type: "caption", text: "Recorde: 41 dias" },
      { type: "tape" },
    ],
    buttons: [{ label: "Zerar", action: { set: { days: 0 } } }],
    data: { days: 12 },
    note: "Sem incidentes desde o deploy.",
  };

  test("its agent's face takes the head's corner: no time, no name at its foot, its name kept for screen readers", () => {
    const { container } = card({ kind: "kpi", value: 1284 }, { look: SUN });
    const article = container.querySelector("article");
    expect(article?.getAttribute("data-look")).toBe("sun");
    expect(container.querySelector(".wg__head > .wg__by .face")?.textContent).toBe("T");
    expect(container.querySelector(".wg__head > .wg__by .ac-visually-hidden")?.textContent).toBe("Theo");
    expect(container.querySelector(".wg__time")).toBeNull();
    expect(container.querySelector(".wg__rest")).toBeNull();
    // The standard card keeps its time and its foot.
    cleanup();
    const plain = card({ kind: "kpi", value: 1284 });
    expect(plain.container.querySelector(".wg__by")).toBeNull();
    expect(plain.container.querySelector(".wg__time")?.textContent).toBe("há 12 min");
    expect(plain.container.querySelector(".wg__rest .wg__name")?.textContent).toBe("Theo");
  });

  test("focus, selection and hover keep the board quiet and the agent only appears once", () => {
    const { container } = card(
      { kind: "kpi", value: 24, note: "Best day this week." },
      {
        look: SUN,
        boardMode: "clean",
        on: true,
        onOpen: () => {},
      },
    );
    const tile = container.querySelector("article") as HTMLElement;
    fireEvent.pointerEnter(tile, { pointerType: "mouse" });
    fireEvent.focus(tile.querySelector("button") as HTMLElement);
    expect(tile.hasAttribute("data-lit")).toBe(false);
    expect(tile.hasAttribute("data-voice")).toBe(false);
    expect(tile.hasAttribute("data-reading")).toBe(false);
    expect(tile.querySelector(".wg__peek")).toBeNull();
    expect(tile.querySelectorAll(".face")).toHaveLength(1);
    expect(tile.querySelector(".wg__head .wg__face .face")).toBeTruthy();
    expect(tile.querySelector(".wg__head + .wg__say .wg__sayface")).toBeNull();
    expect(tile.querySelector(".wg__line")?.textContent).toBe("Best day this week.");
  });

  test("in its panel a simple reading pairs a single note and portrait with no duplicate title", () => {
    const { container } = card(
      { kind: "kpi", value: 24, note: "Best day this week." },
      {
        look: SUN,
        inPanel: true,
        agent: { name: "Theo", face: "tile", portrait: () => <span className="speaker">T</span> },
      },
    );
    const tile = container.querySelector("article") as HTMLElement;
    expect(tile.getAttribute("data-voice")).toBe("display");
    expect(tile.getAttribute("aria-label")).toBe("Vendas hoje");
    expect(tile.querySelector(".wg__head")).toBeNull();
    expect(tile.getAttribute("data-reading")).toBe("agent");
    expect(tile.querySelector(".wg__portrait .speaker")).toBeTruthy();
    expect(tile.querySelectorAll(".wg__line")).toHaveLength(1);
    expect(tile.querySelector(".wg__speaker .wg__line")?.textContent).toBe("Best day this week.");
  });

  test("a longer reply has its own row and leaves the full reading intact", () => {
    const note = "Já conferi os pedidos de ontem. Faltam só os de hoje.";
    const { container } = card(
      { kind: "kpi", value: 128430, prefix: "R$", note },
      { look: SUN, agent: { name: "Ada", face: null, portrait: () => <span /> }, inPanel: true },
    );
    expect(container.querySelector("[data-wide-note] .wg__line")?.textContent).toBe(note);
    expect(container.querySelector(".wk-num")?.textContent).toBe("R$128.430");
  });

  test("a scoreboard leaves the agent's note in the compact balloon and the reading accessible", () => {
    const { container } = card(
      { kind: "kpi", value: 128, note: "Done" },
      {
        look: { ...SUN, layout: "score" },
        inPanel: true,
      },
    );
    const tile = container.querySelector("article") as HTMLElement;
    expect(tile.getAttribute("data-reading")).toBe("score");
    expect(tile.querySelector(".wg__portrait")).toBeNull();
    expect(tile.querySelector(".wg__say .wg__line")?.textContent).toBe("Done");
    expect(tile.querySelector(".wk-num")?.textContent).toBe("128");
    expect(tile.querySelectorAll(".wk-wheel")).toHaveLength(3);
    expect(tile.querySelector(".wk-wheels")?.getAttribute("aria-label")).toBe("128");
  });

  test("the scoreboard keeps a change next to a note and never splits a unit off its reading", () => {
    const spec = {
      kind: "kpi" as const,
      value: 128,
      note: "Desde ontem",
      delta: { text: "+12%", up: true },
      prefix: "R$",
    };
    const { container } = card(spec, { look: { ...SUN, layout: "score" }, inPanel: true });
    expect(container.querySelector(".wk-wheels")).toBeNull();
    expect(container.querySelector(".wk-num")?.textContent).toBe("R$128");
    expect(container.querySelectorAll(".wk-up")).toHaveLength(1);
    expect(container.querySelector(".wg__say .wk-up")?.textContent).toBe("+12%");
  });

  test("a paired scoreboard keeps its labels, units and values, and uses plain numbers when the widget is clean", () => {
    const spec = {
      kind: "stats" as const,
      items: [
        { label: "Resolved", value: 28 },
        { label: "Open", value: 4, suffix: "left" },
      ],
    };
    const look = { ...SUN, layout: "score" } as const;
    const { container } = card(spec, { look, inPanel: true });
    const tile = container.querySelector("article") as HTMLElement;
    expect(tile.getAttribute("data-reading")).toBe("score");
    expect([...tile.querySelectorAll(".wk-stat")].map((it) => it.textContent)).toEqual(["Resolved28", "Open4left"]);
    expect(tile.querySelector(".wg__portrait")).toBeNull();
    const board = card(spec, { look, boardMode: "clean" });
    expect(board.container.querySelector("[data-reading]")).toBeNull();
    expect(board.container.querySelector("[data-board-reading=pair]")).not.toBeNull();
    expect(board.container.querySelector("[data-score]")).toBeNull();
    const colored = card(spec, { look, boardMode: "colorful" });
    expect(colored.container.querySelector("[data-board-reading=pair][data-lit]")).not.toBeNull();
    expect(colored.container.querySelector("[data-score]")).toBeNull();
    expect([...colored.container.querySelectorAll(".wk-stat")].map((it) => it.textContent)).toEqual([
      "Resolved28",
      "Open4left",
    ]);
    expect(tile.hasAttribute("data-board-reading")).toBe(false);
    const pair = card(
      {
        kind: "stats",
        items: [
          { label: "Resolved", value: 1280 },
          { label: "Open", value: 12 },
        ],
      },
      { look, boardMode: "colorful" },
    );
    expect(pair.container.querySelector("[data-board-reading=pair][data-score][data-lit]")).not.toBeNull();
  });

  test("a colorful score keeps its change in the body and the speaker by the title", () => {
    const spec = { kind: "kpi", value: 128, delta: { text: "+12%", up: true }, note: "Record" } as const;
    const { container } = card(spec, { look: { ...SUN, layout: "score" }, boardMode: "colorful" });
    expect(container.querySelector(".wg__head .wg__face")).not.toBeNull();
    expect(container.querySelector(".wg__say .wg__line")?.textContent).toBe("Record");
    expect(container.querySelectorAll(".wk-wheel")).toHaveLength(3);
    expect(container.querySelector(".wg__body .wk-delta")?.textContent).toBe("+12%");
    expect(container.querySelector(".wg__sayface, .wg__portrait")).toBeNull();
  });

  test("the board gives a standard widget the same space without changing its data or giving it a look", () => {
    const spec = { kind: "kpi", value: 128, delta: { text: "+12%", up: true } } as const;
    const { container } = card(spec, { look: null, boardMode: "clean" });
    expect(container.querySelector("[data-board-reading=number] .wk-num")?.textContent).toBe("128");
    expect(container.querySelector(".wk-delta")?.textContent).toBe("+12%");
    expect(container.querySelector("[data-look], [data-reading]")).toBeNull();
    const trend = card({ ...spec, spark: [89, 128] }, { boardMode: "clean" });
    expect(trend.container.querySelector("[data-board-reading]")).toBeNull();
    const loading = card(spec, { boardMode: "clean", status: "building" });
    expect(loading.container.querySelector("[data-board-reading]")).toBeNull();
  });

  test("the reading opens the panel, local controls act without also opening it", () => {
    let opens = 0;
    let presses = 0;
    const { container } = card(DAYS, {
      boardMode: "clean",
      look: SUN,
      onOpen: () => {
        opens++;
      },
      custom: {
        press: () => {
          presses++;
        },
      },
    });
    const click = (s: string) => fireEvent.click(container.querySelector(s) as HTMLElement);
    click(".wk-num > span");
    expect(opens).toBe(1);
    click(".wg__title");
    expect(opens).toBe(2);
    click(".wc-btn");
    expect(presses).toBe(1);
    expect(opens).toBe(2);
  });

  test("a short custom reply expands from the title or the reading, with no control over its digits", () => {
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("wg__body") ? 140 : 0;
      },
    });
    try {
      let opens = 0;
      const { container } = card(DAYS, {
        className: "wg--reply",
        look: SUN,
        board: { seeMore: "Ver mais", hidden: (n) => `mais ${n}` },
        onOpen: () => {
          opens++;
        },
      });
      const title = container.querySelector(".wg__title") as HTMLButtonElement;
      expect(title.getAttribute("aria-description")).toBe("Ver mais");
      expect(title.querySelector(".ac-icon--inline")).not.toBeNull();
      expect(container.querySelector(".ac-card-more")).toBeNull();
      fireEvent.click(title);
      fireEvent.click(container.querySelector(".wk-num") as HTMLElement);
      expect(opens).toBe(2);
    } finally {
      if (was) Object.defineProperty(HTMLElement.prototype, "scrollHeight", was);
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
    }
  });

  test("a custom widget's buttons close it after what its agent says, its tape along the card's own foot", () => {
    const { container } = card(DAYS, { look: SUN });
    const article = container.querySelector("article") as HTMLElement;
    const order = [...article.children].map((el) => el.className.split(" ")[0]);
    expect(order.indexOf("wg__say")).toBeLessThan(order.indexOf("wc-acts"));
    expect(order.indexOf("wg__body")).toBeLessThan(order.indexOf("wg__say"));
    expect(article.querySelector(":scope > .wc-tape")).toBeTruthy();
    expect(article.querySelector(".wg__body .wc-tape")).toBeNull();
    expect(article.querySelector(".wg__body .wc-acts")).toBeNull();
  });

  test("a button that asks an agent wears its face in place of its icon", () => {
    const spec: WidgetSpec = {
      kind: "custom",
      parts: [{ type: "word", text: "Release 2.4" }],
      buttons: [
        { label: "Pedir as notas", action: { ask: "@atlas", text: "Escreva as notas" } },
        { label: "Abrir", action: { open: "https://example.com" } },
      ],
    };
    const { container } = card(spec, {
      look: SUN,
      custom: { go: () => {}, face: (action) => ("ask" in action ? <span className="atlas">A</span> : null) },
    });
    const [ask, open] = [...container.querySelectorAll(".wc-btn")];
    expect(ask?.querySelector(".wc-btn__face .atlas")).toBeTruthy();
    expect(ask?.querySelector(".ac-icon")).toBeNull();
    expect(open?.querySelector(".wc-btn__face")).toBeNull();
    expect(open?.querySelector(".ac-icon")).toBeTruthy();
  });

  test("a countdown labels all three groups both above and below a day, including for screen readers", () => {
    const words = {
      ...WORDS,
      custom: {
        units: { d: "dias", h: "horas", m: "min", s: "seg" },
        leftDone: "Agora",
        stars: (v: string) => v,
        checked: (done: number, total: number) => `${done}/${total}`,
      },
    };
    const soon = new Date(Date.now() + 90 * 60_000 + 30_000).toISOString();
    const { container } = card({ kind: "custom", parts: [{ type: "countdown", to: soon }] }, { look: SUN, words });
    const count = container.querySelector(".wc-count") as HTMLElement;
    expect(count.hasAttribute("data-clock")).toBe(true);
    expect(count.querySelector(".ac-visually-hidden")?.textContent).toMatch(/^horas: 1, min: 30, seg: \d+$/);
    expect([...count.querySelectorAll("small")].map((s) => s.textContent)).toEqual(["horas", "min", "seg"]);
    expect(count.querySelector(".wc-group")?.firstChild?.textContent).toBe("01");
    cleanup();
    const later = new Date(Date.now() + 3 * 86_400_000 + 4 * 3_600_000 + 60_000).toISOString();
    const far = card({ kind: "custom", parts: [{ type: "countdown", to: later }] }, { look: SUN, words });
    const farCount = far.container.querySelector(".wc-count") as HTMLElement;
    expect(farCount.hasAttribute("data-clock")).toBe(true);
    expect(farCount.querySelector(".ac-visually-hidden")?.textContent).toMatch(/^dias: 3, horas: 4, min: [01]$/);
    expect([...farCount.querySelectorAll("small")].map((s) => s.textContent)).toEqual(["dias", "horas", "min"]);
  });

  test("a goal's ten cells: how many it reaches, the last one in part", () => {
    const fill = (pct: number) => {
      const { style, part } = goalFill(pct);
      const vars = style as Record<string, unknown>;
      return [vars["--wk-pct"], vars["--wk-cells"], part];
    };
    expect(fill(33)).toEqual(["33%", 4, true]);
    expect(fill(30)).toEqual(["30%", 3, false]);
    expect(fill(0)).toEqual(["0%", 0, false]);
  });

  test("a large number's separators stand apart, so the dots voice can draw its own", () => {
    const { container } = card({ kind: "kpi", value: 1284 }, { look: { ...SUN, voice: "dots" } });
    const figure = container.querySelector(".wk-num > span") as HTMLElement;
    expect(figure.textContent).toBe("1.284");
    expect([...figure.querySelectorAll(".wk-sep")].map((s) => s.textContent)).toEqual(["."]);
  });
});
