import { expect, test } from "bun:test";
import { builtCss, declarations } from "./built-css";

const css = await builtCss(
  "src/styles.css",
  "src/components/agent-actions.css",
  "src/components/artifacts/attachment-tiles.css",
  "src/components/background-work.css",
  "src/chat/agent-talk.css",
  "src/components/issue-work.css",
  "src/components/missions/missions.css",
  "src/components/browser/browser.css",
  "src/components/request-card.css",
  "src/components/change-in-chat.css",
);
const value = (selector: string, property: string) =>
  declarations(css, selector).findLast(([p]) => p === property)?.[1];

test("a message's words use the whole column; a code block or a table scrolls in its own box", () => {
  for (const selector of [".ac-msg__text", ".shell__main--chat .ac-msg__text"])
    expect(value(selector, "max-width")).toBeUndefined();
  expect(value(".ac-msg__text pre", "overflow")).toBe("auto hidden");
  expect(value(".md__table", "overflow")).toBe("auto");
  // Outside a message (a wiki page) as wide as its columns, up to the page's.
  expect(value(".md__table", "width")).toBe("fit-content");
  expect(value(".md__table", "max-width")).toBe("100%");
  // In a message every table is the message's width, so tables one under another line up; a wide one scrolls
  // inside its box, which fades on the side with more columns.
  expect(value(".md--message .md__table", "width")).toBe("100%");
  expect(value(".md__table-scroll", "overflow-x")).toBe("auto");
  expect(value('.md__table[data-more="end"] > .md__table-scroll', "mask-image")).toContain("linear-gradient");
  expect(value('.md__table[data-more="start"] > .md__table-scroll', "mask-image")).toContain("linear-gradient");
  expect(value('.md__table[data-more="both"] > .md__table-scroll', "mask-image")).toContain("linear-gradient");
  expect(value(".code-card__code", "overflow-x")).toBe("auto");
});

test("the cards in a message share one width: the tools, a lone call's line, the receipts and the other cards", () => {
  expect(value(":root", "--msg-card-w")).toBe("640px");
  // The one frame of a message's cards (a request, an approval, what it changed, the redo-or-explain ask, an issue's
  // work, a mission, the browser, the tools opened) gives the width: the cards set none of their own.
  expect(value(".ac-msgcard", "width")).toBe("100%");
  expect(value(".ac-msgcard", "max-width")).toBe("var(--msg-card-w)");
  for (const selector of [".ag-chg", ".correction-ask", ".iw-card", ".brw-ac", ".rq", ".mi-card"])
    expect([selector, value(selector, "max-width")]).toEqual([selector, undefined]);
  for (const selector of [
    ".ac-tools",
    ".ag-rc",
    ".ag-rcg",
    ".consult-pair__detail",
    // Files, a chart.
    ".artifact-cards",
    ".chart-card",
    // A request still waiting as a pill: connect an AI, a stretch, waiting for its computer.
    ".rq-open",
    // A mission's link and its command to approve.
    ".mi-linkcard",
    ".mi-cmd",
    // A decided request's line, and the browser's trail.
    ".rq-done",
    ".brw-ac.brw-trail.is-open",
    ".brw-ac.brw-trail.brw-mf-end",
    // The live browser in its frame of the agent's color: its own frame, the cards' width. Without it the page filled
    // a wide window's column.
    ".brw-ac.brw-mf",
  ])
    expect([selector, value(selector, "max-width")]).toEqual([selector, "var(--msg-card-w)"]);
});

test("nothing in a message wears the hover plate's own gray: cards a step up, wells a tint that darkens with it", () => {
  // The row's hover is the soft plate; what sits on it never is.
  expect(value(".ac-msg:hover", "background")).toBe("var(--plate-soft)");
  expect(declarations(css, ".ac-msg>*")).toEqual(
    expect.arrayContaining([
      ["--raised", "var(--raised-2)"],
      ["--surface-raised", "var(--raised-2)"],
      ["--sunken", "var(--msg-well)"],
      ["--surface-sunken", "var(--msg-well)"],
      // The pressed-in wells too (a request's choices).
      ["--card-well", "var(--msg-well)"],
    ]),
  );
  // Light: a well is the plate's tint over the row (darker hovered or not); dark: its own darker ground.
  expect(declarations(css, '[data-theme="light"]')).toContainEqual(["--msg-well", "var(--plate-soft)"]);
  expect(declarations(css, '[data-theme="dark"]')).toContainEqual(["--msg-well", "var(--sunken)"]);
  // Every card in a message has the one frame's face and hairline (`.ac-msgcard`), never the sunken gray nor the
  // bubble's: a receipt, "redo or explain?", the tools opened, a request.
  expect(value(".ac-msgcard", "background")).toBe("var(--msg-card-face)");
  expect(value(".ac-msgcard", "box-shadow")).toBe("var(--msg-card-edge)");
  for (const selector of [".ag-rc", ".ag-rcg", ".ac-tools", ".correction-ask", ".rq"]) {
    expect([selector, value(selector, "background")]).toEqual([selector, undefined]);
    expect([selector, value(selector, "box-shadow")]).toEqual([selector, undefined]);
  }
  // No card in a message sits on the well: the well is the hover plate's tint.
  for (const selector of [".ag-rc", ".ag-rcg", ".ac-tools", ".correction-ask", ".ac-approval", ".rq"])
    expect(`${selector} ${value(selector, "background")}`).not.toMatch(/sunken|msg-well|plate/);
  // What waits for a click (connect an AI, a stretch, waiting for its computer) is a pill: a hairline, no fill.
  for (const selector of [".rq-open", ".rq-done"])
    expect([selector, value(selector, "background")]).toEqual([selector, undefined]);
});

test("a row's sentence and a tool's line wrap, whole; what an agent changed too, on the cards' width", () => {
  for (const selector of [
    ".ag-rc__sentence",
    ".ag-rc__by",
    ".ac-tools__label",
    ".ac-tools__label b",
    ".ac-tools__label small",
  ]) {
    expect(value(selector, "text-overflow")).toBeUndefined();
    expect(value(selector, "white-space")).toBeUndefined();
  }
  for (const selector of [".ag-rc__sentence", ".ag-rc__by"]) expect(value(selector, "overflow-wrap")).toBe("anywhere");
  // A tool's words wrap as text around its time, which ends their first line: no wrapping row strands it on a line alone.
  expect(value(".ac-tools__label", "display")).toBeUndefined();
  expect(value(".ac-tools__label", "overflow-wrap")).toBe("anywhere");
  expect(value(".ac-tools__meta", "float")).toBe("right");
  // Nothing cuts a change's words with "…" any more.
  expect(css).not.toContain(".ag-rc__line");
  // A receipt is the width of every other card in a message (its tools, a request), never past the column.
  for (const selector of [".ag-rc", ".ag-rcg"]) {
    expect([selector, value(selector, "width")]).toEqual([selector, "100%"]);
    expect([selector, value(selector, "max-width")]).toEqual([selector, "var(--msg-card-w)"]);
    expect([selector, value(selector, "box-sizing")]).toEqual([selector, "border-box"]);
  }
  // The report offer is the cards' width from the start, as a request is: its report opening inside never widens it,
  // so Enviar and Agora não stay where they were.
  expect(value(".ag-rc.ag-fb", "width")).toBe("auto");
  expect(value(".ag-rc.ag-fb", "max-width")).toBe("var(--msg-card-w)");
});

test("a card's rows start under its title: a row's hover never covers it", () => {
  expect(value(".ac-setrows", "margin")).toBe("calc(-1 * var(--card-py,var(--card-pad))) calc(-1 * var(--card-pad))");
  expect(value(".ac-card__head+.ac-setrows", "margin-top")).toBe("0");
});

test("one agent asking another is one centred line: no hairlines, no cut words, its press area the whole line", () => {
  // The kit's talk line (EventPill): centred, no frame, no rule on either side.
  expect(value(".ac-eventpill", "align-items")).toBe("center");
  expect(value(".ac-eventpill__frame", "border")).toBeUndefined();
  expect(css).not.toContain(".consult-pair::before");
  expect(css).not.toContain(".consult-pair__row");
  expect(css).not.toContain(".handed-line");
  // Its words wrap whole; the button's press area covers the faces and the arrows too.
  expect(value(".ac-eventpill__text", "text-overflow")).toBeUndefined();
  expect(value(".talk-line__open::after", "inset")).toBe("0");
  expect(value(".talk-line--opens .ac-eventpill__frame", "position")).toBe("relative");
  // At work the arrows pulse only where motion is welcome, by opacity and scale alone.
  expect(value(".talk-line__arrows--working", "animation")).toContain("talk-line-pulse");
  expect(css).toMatch(/prefers-reduced-motion:\s*no-preference\)\s*\{\s*\.talk-line__arrows--working/);
  const pulse = css.slice(css.indexOf("@keyframes talk-line-pulse"));
  expect(pulse.slice(0, pulse.indexOf("}}") + 2)).not.toMatch(/width|height|margin|padding/);
});

test("a select's list keeps room under its last row once scrolled to the bottom", () => {
  expect(value(".ac-menu--select [data-radix-select-viewport]", "padding-block")).toBe("var(--menu-pad)");
});
