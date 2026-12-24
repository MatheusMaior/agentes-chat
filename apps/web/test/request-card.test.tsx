import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { Button } from "@agenteschat/ui";
import { applyStyles, finger, px, styleOf } from "@agenteschat/ui/testing";
import { cleanup, render } from "@testing-library/react";
import { RequestCard } from "../src/components/RequestCard";
import { appCss } from "./app-css";
import { builtCss, declarations, topLevel } from "./built-css";

afterEach(() => cleanup());

const top = topLevel(await builtCss("src/styles.css", "src/components/request-card.css"));

describe("a request card on the compact rhythm", () => {
  test("under a finger every decision reaches the touch target, on the card's foot and on an item of several", async () => {
    const { container } = render(
      <RequestCard
        id="r0"
        kind="approval"
        agent={undefined}
        label="Pedido de aprovação"
        mine
        actions={
          <>
            <Button variant="primary">Aprovar</Button>
            <Button>Recusar</Button>
          </>
        }
        body={
          <div className="rq__item-acts ac-acts">
            <Button size="sm">Aprovar este</Button>
            <Button size="sm">Recusar este</Button>
          </div>
        }
        what="Rodar comando"
      />,
    );
    const undo = applyStyles(await appCss("components/request-card.css"), { touch: true, width: 390 });
    try {
      const target = px(styleOf(document.documentElement, "--touch-target"));
      const decisions = [...container.querySelectorAll(".ac-btn")].map((b) => [
        b.textContent,
        finger(b).height >= target,
      ]);
      expect(decisions).toEqual([
        ["Aprovar este", true],
        ["Recusar este", true],
        ["Aprovar", true],
        ["Recusar", true],
      ]);
    } finally {
      undo();
    }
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
