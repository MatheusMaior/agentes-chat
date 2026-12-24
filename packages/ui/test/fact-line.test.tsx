import { describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { render } from "@testing-library/react";
import { FactLine } from "../src";

describe("FactLine", () => {
  test("each fact an icon and its words, in the order given, its tone on itself", () => {
    const { container } = render(
      <FactLine
        facts={[
          { key: "n", text: "#128" },
          { key: "label", text: "bug", tone: "label" },
          { key: "due", icon: "calendar", text: "amanhã", tone: "warn" },
          { key: "crit", icon: "approve", text: "8/8", tone: "ok", title: "8 de 8 critérios" },
        ]}
      />,
    );
    const facts = [...container.querySelectorAll(".ac-factline > .ac-factline__fact")];
    expect(facts.map((f) => f.textContent)).toEqual(["#128", "bug", "amanhã", "8/8"]);
    expect(facts.map((f) => f.getAttribute("data-tone"))).toEqual([null, "label", "warn", "ok"]);
    expect(facts[2]?.querySelector("svg.ac-icon")).toBeTruthy();
    expect(facts[0]?.querySelector("svg")).toBeNull();
    expect(facts[3]?.getAttribute("title")).toBe("8 de 8 critérios");
  });

  test("no facts, no line", () => {
    const { container } = render(<FactLine facts={[]} />);
    expect(container.querySelector(".ac-factline")).toBeNull();
  });
});
