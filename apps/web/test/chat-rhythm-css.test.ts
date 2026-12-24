import { expect, test } from "bun:test";
import { CHAT_RHYTHM } from "@agenteschat/client/lib/chat-look";
import { builtCss, declarations, rules } from "./built-css";

const SHEETS = [
  "src/styles.css",
  "src/components/agent-actions.css",
  "src/components/artifacts/attachment-tiles.css",
  "src/components/background-work.css",
  "src/components/blocks/blocks.css",
  "src/components/browser/browser.css",
  "src/components/chat-notices.css",
  "src/components/computer-queue.css",
  "src/components/issue-work.css",
  "src/components/missions/missions.css",
  "src/components/request-card.css",
  "src/components/threads/threads.css",
];
const css = await builtCss(...SHEETS);
const last = (selector: string, property: string) =>
  declarations(css, selector)
    .filter(([p]) => p === property)
    .at(-1)?.[1];
const VERTICAL = new Set(["margin", "margin-top", "margin-bottom", "margin-block", "margin-block-start"]);
const setsVertical = ([p]: readonly [string, string]) => VERTICAL.has(p);

/** Everything that stacks in a message's body or in the list, as its own rule names it. */
const PARTS = [
  "ac-msg__text",
  "ac-msg__error",
  "ac-msg__error-row",
  "ac-msg__activity",
  "ac-msg__own-time",
  "ac-receipt",
  "ac-reacts",
  "ac-tools",
  "artifact-cards",
  "thread-line",
  "thread-stub",
  "thread-closed",
  "choice-reply",
  "cn-line",
  "cn-report",
  "correction-ask",
  "cq__acts",
  "iw-card",
  "iw-line",
  "mi-created",
  "mi-evt",
  "mi-linkrow",
  "mi-suggest",
  "mi-tag",
  "rq-done",
  "rq-open",
  "cn-pill",
  "ac-eventpill",
  "consult-pair",
  "channel__unread",
];
const subject = (selector: string) =>
  selector
    .trim()
    .split(/[\s>+~]+/)
    .at(-1) ?? "";
const named = (selector: string, cls: string) => new RegExp(`\\.${cls}(?![\\w-])`).test(subject(selector));

test("one token pair per look, the same numbers the phone reads", () => {
  const { comfortable, bubbles, compact } = CHAT_RHYTHM;
  expect(CHAT_RHYTHM.left).toEqual(comfortable);
  for (const [selector, r] of [
    [":root", comfortable],
    ['[data-look="bubbles"]', bubbles],
    ['[data-look="compact"]', compact],
  ] as const) {
    expect(last(selector, "--msg-part-gap")).toBe(`${r.part}px`);
    expect(last(selector, "--msg-turn-gap")).toBe(`${r.turn}px`);
    expect(last(selector, "--msg-block")).toBe(`${r.block}px`);
  }
});

test("a card under a message stands the card gap off it, in its row or in one of its own, in every look", () => {
  expect(CHAT_RHYTHM.bubbles.card).toBe(CHAT_RHYTHM.bubbles.part);
  for (const style of ["left", "comfortable", "compact"] as const)
    expect(`${CHAT_RHYTHM[style].card}px`).toBe(last(":root", "--msg-card-gap") as string);
  const gapped = (s: string, p: string, v: string) =>
    rules(css).some(
      (r) => r.selectors.some((x) => x.includes(s)) && r.declarations.some(([k, w]) => k === p && w === v),
    );
  expect(gapped(".ac-msg__text,.ac-msg-media)~:is(.rq,", "margin-top", "var(--msg-card-gap)")).toBe(true);
  expect(gapped(".ac-msg--grouped[data-bare]:has(.rq,", "--row-gap", "var(--msg-card-gap)")).toBe(true);
  // The agent's own long work under its "Vou cuidar disso" is one of them.
  expect(
    gapped(
      ".ac-msg__text,.ac-msg-media)~:is(.rq,.rq-open,.mi-card,.iw-card,.brw-ac,.work-slot)",
      "margin-top",
      "var(--msg-card-gap)",
    ),
  ).toBe(true);
});

test("the list spends the two gaps: no flex gap, and a row gives its plate's room back, its end's too", () => {
  expect(last(".channel__messages", "gap")).toBeUndefined();
  const row = ".channel__messages > :not(.channel__empty)";
  expect(last(row, "margin-block")).toBe("var(--row-gap) 0");
  expect(last(row, "--row-gap")).toBe("var(--msg-turn-gap)");
  expect(last(".channel__messages > .ac-msg + .ac-msg--grouped", "--row-gap")).toBe("var(--msg-part-gap)");
  expect(last(".channel__messages > .ac-msg", "margin-block")).toBe(
    "calc(var(--row-gap) - var(--msg-block)) calc(-1 * var(--msg-block-end,var(--msg-block)))",
  );
  expect(last(".ac-msg", "padding")).toBe("var(--msg-block) var(--msg-inline) var(--msg-block-end,var(--msg-block))");
  // Nothing else sets a row's room: not a look, a run of my rows, or what a row holds.
  const rowRoom = rules(css)
    .filter((r) =>
      r.declarations.some(([p]) =>
        /^(padding-block|padding-top|padding-bottom|margin|margin-top|margin-bottom)$/.test(p),
      ),
    )
    .flatMap((r) =>
      r.selectors.filter((s) => /^\.ac-msg(?![\w-])[^ >+~]*$/.test(s) || /^\.ac-msg--(own|grouped)[^ >+~]*$/.test(s)),
    );
  expect(rowRoom.filter((s) => s !== ".ac-msg")).toEqual([]);
});

test("two tinted rows of a turn meet and never overlap", () => {
  for (const { part, block } of Object.values(CHAT_RHYTHM)) expect(2 * block).toBeLessThanOrEqual(part);
});

test("a message's body sets what stands between its parts, and no part sets it for itself", () => {
  expect(last(".ac-msg .ac-msg__body>*", "margin-block")).toBe("0");
  const gap = rules(css).find((r) => r.selectors.some((s) => s.includes(".ac-msg__body>:not(") && s.includes("~")));
  expect(gap?.declarations).toContainEqual(["margin-top", "var(--msg-part-gap)"]);
  const own = rules(css)
    .filter((r) => r.declarations.some(setsVertical))
    .flatMap((r) => r.selectors.filter((s) => PARTS.some((cls) => named(s, cls))))
    // A part's insides and its place in a card or a page are its own business; the body's rule, a look's too.
    .filter(
      (s) =>
        !/^\.(ac-msg__(error-row|unsent)\s*>|issue|mi-delivery|ac-msg\s\.ac-msg__body|ac-msg\.ac-msg(\[data-look=[^\]]+\])?\s\.ac-msg__body)/.test(
          s,
        ),
    );
  expect(own).toEqual([]);
  // Nor by what stands above it.
  const byNeighbour = rules(css)
    .filter((r) => r.declarations.some(setsVertical))
    .flatMap((r) => r.selectors.filter((s) => /^\.ac-msg(__text|-media|__head)[^ ]*[+~]/.test(s)));
  expect(byNeighbour).toEqual([]);
});

/** A length the sheet wrote (`32px`, `0`, `calc((var(--msg-line) - 32px)/2)`), in px, at the tokens' values. */
const px = (value: string | undefined): number => {
  const text = (value ?? "").replace(/var\((--[\w-]+)\)/g, (_m, token: string) => last(":root", token) ?? "").trim();
  const half = /^calc\(\(\s*(-?[\d.]+)px\s*-\s*(-?[\d.]+)px\s*\)\s*\/\s*2\s*\)$/.exec(text);
  if (half) return (Number(half[1]) - Number(half[2])) / 2;
  const plain = /^(-?[\d.]+)(?:px)?$/.exec(text);
  if (plain) return Number(plain[1]);
  throw new Error(`not a length: ${value}`);
};

test("a line first under the name (a stopped reply with no words) puts its sentence where the words would start", () => {
  /** A `calc()` the sheet wrote, in px, with these tokens' values. */
  const calc = (value: string | undefined, tokens: Record<string, number>) => {
    const text = (value ?? "").replace(/var\((--[\w-]+)\)/g, (_m, token: string) => {
      if (!(token in tokens)) throw new Error(`no value for ${token}`);
      return String(tokens[token]);
    });
    const math = text.replace(/^calc/, "").replace(/px/g, "");
    if (!/^[\d.\s+\-*/()]+$/.test(math)) throw new Error(`not a length: ${value}`);
    return Number(new Function(`return ${math}`)());
  };
  const rule = (match: (s: string) => boolean) =>
    rules(css)
      .find((r) => r.selectors.some(match))
      ?.declarations.find(([p]) => p === "margin-top")?.[1];
  // A line with a button keeps its room, a waiting request its own place, and Compacta draws them on its own grid.
  const plain = ":not(:has(.ac-btn),.rq-open";
  const underName = rule((s) => s.includes(`>.ac-msg__head:not(.ac-msg__bubble-head)+.ac-eventpill${plain}`));
  const grouped = rule((s) => s.includes(`>.ac-visually-hidden:first-child+.ac-eventpill${plain}`));
  const byline = rule((s) => s.includes(`>.ac-msg__bubble-head+.ac-eventpill${plain}`));
  // The same past a closed work fold on the name's line, as the words are.
  const away = "+.ac-tools--away:not([data-open])+.ac-eventpill";
  expect(rule((s) => s.includes(`>.ac-msg__head:not(.ac-msg__bubble-head)+.ac-tools--away`) && s.includes(away))).toBe(
    underName,
  );
  expect(rule((s) => s.includes(`>.ac-msg__bubble-head+.ac-tools--away`) && s.includes(away))).toBe(byline);
  // The sentence's line is the frame's, its room over it the main's padding: the 32px frame is for the actions' plates.
  const pillLine = px(last(".ac-eventpill", "--pill-line"));
  const room = px(last(".ac-eventpill__main", "padding-block"));
  const small = px(last(":root", "--control-h-sm"));
  const frame = (property: string) =>
    calc(last(".ac-eventpill__frame", property), { "--pill-line": pillLine, "--control-h-sm": small });
  expect(frame("line-height")).toBe(pillLine);
  expect(room).toBe((frame("min-height") - pillLine) / 2);
  // Comfortable and Left, at every text size: its line centred where the words' first line is, 2px under the name.
  for (const line of [20, 22, 24, 27, 31]) {
    const tokens = { "--msg-line": line, "--control-h-sm": small, "--pill-line": pillLine };
    expect(calc(underName, tokens) + room + pillLine / 2).toBe(2 + line / 2);
    expect(calc(grouped, tokens) + room + pillLine / 2).toBe(line / 2);
  }
  // Bolhas: its sentence starts where a bubble's edge would, whatever the gap between parts.
  for (const gap of [4, 8]) {
    const tokens = { "--msg-part-gap": gap, "--control-h-sm": small, "--pill-line": pillLine };
    expect(calc(byline, tokens) + room).toBe(gap);
  }
});
