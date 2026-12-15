import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup, render } from "@testing-library/react";
import { RequestCard } from "../src/components/RequestCard";
import { atRule, builtCss, declarations, topLevel } from "./built-css";

afterEach(() => cleanup());

const shipped = await builtCss("src/styles.css", "src/components/request-card.css");
const top = topLevel(shipped);
const last = (sheet: string, selector: string, property: string) =>
  declarations(sheet, selector)
    .filter(([p]) => p === property)
    .at(-1)?.[1];

describe("a request card on the compact rhythm", () => {
  test("the agent's words 8 under the first line, the decision on the card's own padding (no band), its buttons 32 tall and 8 apart, their targets 44 on touch", () => {
    expect(last(top, ".rq__lead", "margin")).toBe("var(--space-2) 0 0");
    expect(last(top, ".rq__foot", "margin")).toBe("14px 0 0");
    expect(last(top, ".rq__foot", "padding")).toBeUndefined();
    expect(last(top, ".rq__foot", "min-height")).toBeUndefined();
    expect(last(top, ".rq:not(.rq--ask) .rq__foot > .ac-btn:not(.ac-btn--wrap)", "height")).toBe("32px");
    expect(last(top, ".rq__foot", "column-gap")).toBe("var(--space-2)");
    // An item's buttons are a kit `.ac-acts`: its gap and its plated pair's margin set them 8 apart, never the app.
    expect(last(top, ".rq__item-acts", "column-gap")).toBeUndefined();
    // A request's ⋯ beside the decision is never one of its halves; those two share what is left.
    expect(last(top, ".rq--ask .rq__foot > .ap-more", "flex")).toBe("none");
    expect(last(top, ".rq--ask .rq__foot:has(> .ap-more) > :not(.ap-more)", "flex-basis")).toBe("0");
    // A ghost keeps its own padding: no reach into the gap, so its plate never meets the button before it.
    expect(declarations(top, ".rq__foot > .ac-btn--ghost")).toEqual([]);
    const touch = atRule(shipped, "@media (pointer: coarse)");
    const target = last(touch, ":is(.rq__foot,.rq__item-acts) > .ac-btn::after", "inset")?.replace(/\s+/g, "");
    expect(target).toBe("calc((var(--control-h-sm)-var(--touch-target))/2)0");
  });

  test("the well: Ver … under the words on their edge; in a narrow card the words take the well's width under the mark's line", () => {
    // The build folds align-self and justify-self into place-self.
    const more = Object.fromEntries(declarations(top, ".rq__wt > .rq__more"));
    expect(more["place-self"] ?? more["align-self"]).toMatch(/^flex-start/);
    // Its words, past its 8 of padding, start where the words above do.
    expect(more.margin).toBe("2px 0 0 -8px");
    // The well is no band across the card: its mark and words on the card's own edge.
    expect(last(top, ".rq__well", "padding")).toBeUndefined();
    const narrow = atRule(shipped, "@container (max-width: 479px)");
    expect(last(narrow, ".rq__well", "display")).toBe("grid");
    expect(last(narrow, ".rq__well > .rq__wt", "display")).toBe("contents");
    expect(last(narrow, ".rq__wt > :not(b)", "grid-column")).toBe("1/-1");
    // A grouped item's decision, or how it ended, starts at the card's edge too, under the mark.
    expect(last(narrow, ".rq__item > :is(.rq__item-acts, .rq__item-outcome)", "margin-inline-start")).toBe("0");
    // Several requests: the decision for all, and its link, start on the items' column (one column of buttons), back
    // at the card's edge in a narrow card; an item's buttons end it 12 above the next hairline.
    expect(last(top, ".rq__items ~ .rq__foot", "padding-inline-start")).toBe("var(--rq-words)");
    // The same column where the result's mark stands under a face or a mark: its words, its why and Undo.
    expect(last(top, ".rq:has(> .rq__head > .rq__face,> .rq__well > .rq__logo,.proposal-row)", "--rq-end")).toBe(
      "var(--rq-mark)",
    );
    expect(last(narrow, ".rq__items ~ .rq__foot", "padding-inline-start")).toBe("0");
    expect(last(top, ".rq__item:has(> .rq__item-acts)", "padding-bottom")).toBe("var(--space-3)");
    // The old column beside the words, and the grouped card's own narrow rule, are gone.
    expect(shipped).not.toContain("@container (max-width:520px)");
    expect(shipped).not.toContain(".rq__well>.rq__more");
  });

  test("the agent's words on a card are a message's words", () => {
    for (const p of ["font-size", "line-height"]) expect(last(top, ".rq__lead", p)).toBe(last(top, ".ac-msg__text", p));
  });

  test("in a message every request is one width in the one frame: its own, and in Bolhas never past the widest bubble, on a narrow window too", () => {
    // Its corners, face, edge and width are the frame's (`.ac-msgcard`), never its own.
    for (const p of ["background", "border-radius", "box-shadow", "width"]) expect(last(top, ".rq", p)).toBeUndefined();
    // In Bolhas a request's own width (the addendum's second round), never past the bubbles' widest (chat/looks.css).
    const look = '.ac-msg[data-look="bubbles"]';
    const request = `:where(${look} .ac-msg__body) > .rq`;
    const width = last(top, request, "width") ?? "";
    expect(["--bubble-w", "--msg-ask-bubble-w"].every((v) => width.includes(v))).toBe(true);
    expect(last(top, `${look}:not(.ac-msg--own) .ac-msg__text`, "max-width")?.includes("--bubble-w")).toBe(true);
    expect(last(top, request, "--bubble-w")).toBe(last(top, `${look} .ac-msg__text`, "--bubble-w"));
    const narrow = atRule(shipped, "@media (max-width: 600px)");
    expect(last(narrow, request, "--bubble-w")).toBe(last(narrow, `${look} .ac-msg__text`, "--bubble-w"));
    // No request is as wide as its own words: an ask and a note under it ended on two edges.
    expect(declarations(top, ".ac-msg__body > :is(.rq--ask, .rq--note:has(> .rq__lead))")).toEqual([]);
  });

  test("a grouped request is an action line: its decision beside its words while they fit on one line, else under them", () => {
    expect(declarations(top, ".rq__item").map(([p]) => p)).not.toContain("display");
    // `1 1 100%`, which the build writes as `100%`.
    expect(["1 1 100%", "100%"]).toContain(last(top, ".rq__item > :not(.rq__well,.rq__item-acts)", "flex") ?? "");
  });

  test("Ver … sits in the words' column, and the agent's words show code between backticks as code", () => {
    const { container } = render(
      <RequestCard
        id="r1"
        kind="approval"
        agent={undefined}
        label="Pedido de aprovação"
        mine
        lead="Posso rodar `bun test` no `main` agora?"
        object={{ logo: null, title: "Rodar comando", detail: "em `apps/web`", more: "Ver detalhes" }}
        details={<p>Tudo</p>}
        actions={<button type="button">Aprovar</button>}
        what="Rodar comando"
      />,
    );
    const well = container.querySelector(".rq__well") as HTMLElement;
    expect(well.classList.contains("ac-actrow")).toBe(false);
    expect(well.querySelector(".rq__wt > .rq__more")?.textContent).toContain("Ver detalhes");
    expect(well.querySelector(":scope > .rq__more")).toBeNull();
    expect([...container.querySelectorAll(".rq__lead > code.ac-inlinecode")].map((c) => c.textContent)).toEqual([
      "bun test",
      "main",
    ]);
    expect(well.querySelector(".rq__wt small > code.ac-inlinecode")?.textContent).toBe("apps/web");
  });

  test("the footer's end ends the buttons' line, or wraps to start its own at their edge, never floating at the end", () => {
    const { container } = render(
      <RequestCard
        id="r2"
        kind="approval"
        agent={undefined}
        label="Pedido de aprovação"
        mine
        actions={<button type="button">Aprovar</button>}
        end={<button type="button">Pular</button>}
        what="Rodar comando"
      />,
    );
    const foot = container.querySelector(".rq__foot") as HTMLElement;
    expect(foot.classList.contains("ac-tailrow")).toBe(true);
    expect(foot.querySelector(":scope > .rq__end")?.classList.contains("ac-tail")).toBe(true);
    // No auto margin pushes it: the kit's spring before it takes the first line's room.
    expect(declarations(top, ".rq__end").map(([p]) => p)).not.toContain("margin-left");
  });
});
