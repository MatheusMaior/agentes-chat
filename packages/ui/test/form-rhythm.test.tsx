import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applyStyles, px, styleOf } from "../testing";
import { setupDom } from "../testing/dom";

setupDom();

import { cleanup, render, screen } from "@testing-library/react";
import { Dialog, DialogBody, DialogFooter } from "../src/components/Dialog";
import { AffixInput, Field, FormActions, FormStack, Input, Locked } from "../src/components/Field";
import { Segmented } from "../src/components/Segmented";

afterEach(() => cleanup());

const ROOT = new URL("../../../", import.meta.url).pathname;
const kit = readFileSync(join(ROOT, "packages/ui/src/styles/components.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the rule for exactly `selector`, wherever it stands in a selector list. */
const rule = (selector: string) =>
  [...kit.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => (m[1] ?? "").split(",").some((s) => s.trim() === selector))
    .map((m) => m[2])
    .join("\n");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith(".tsx") ? [join(dir, e.name)] : [],
  );
}

describe("a form's rhythm", () => {
  test("a Segmented straight in a form's column fills it too, and `block` does it anywhere", () => {
    for (const box of [".ac-form > .ac-seg", ".ac-dialog__body > .ac-seg:not(.ac-tabs--seg)", ".ac-seg--block"])
      expect(rule(box)).toContain("display: flex;");
    for (const box of [".ac-field > .ac-seg", ".ac-form > .ac-seg", ".ac-dialog__body > .ac-seg:not(.ac-tabs--seg)"])
      expect(rule(box)).toContain("width: auto;");
    render(<Segmented block label="Vista" value="a" onValueChange={() => {}} options={[{ value: "a", label: "A" }]} />);
    expect(screen.getByRole("radiogroup", { name: "Vista" }).className).toContain("ac-seg--block");
  });

  test('nothing stacks on a class with no rule: `className="stack"` once left a form with no gaps at all', () => {
    const uses = ["apps/web/src", "packages/ui/src"]
      .flatMap((d) => sources(join(ROOT, d)))
      .filter((f) => /className="stack"/.test(readFileSync(f, "utf8")));
    expect(uses).toEqual([]);
  });

  test("a dialog's long form scrolls in its body, and nothing between the dialog and the body stops it shrinking", () => {
    render(
      <Dialog open onOpenChange={() => {}} title="Novo projeto" closeLabel="Fechar">
        <form>
          <Locked when={false}>
            <DialogBody>
              <Input aria-label="Nome" />
            </DialogBody>
          </Locked>
          <DialogFooter>
            <button type="submit">Salvar</button>
          </DialogFooter>
        </form>
      </Dialog>,
    );
    const undo = applyStyles(kit);
    try {
      const body = document.querySelector(".ac-dialog__body") as HTMLElement;
      expect(body.contains(screen.getByRole("button", { name: "Salvar" }))).toBe(false);
      expect([styleOf(body, "overflow-y"), px(styleOf(body, "min-height"))]).toEqual(["auto", 0]);
      // A wrapper with a box of its own is as tall as its content, and pushes the footer out of a short window.
      for (let el = body.parentElement; el && !el.matches(".ac-dialog"); el = el.parentElement) {
        const shrinks = styleOf(el, "display") === "contents" || px(styleOf(el, "min-height")) === 0;
        expect([el.tagName, shrinks]).toEqual([el.tagName, true]);
      }
    } finally {
      undo();
    }
  });

  test("Cancelar looks the same in every footer: the plain button, never a ghost", () => {
    const ghosts = sources(join(ROOT, "apps/web/src")).flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/<DialogFooter\b[\s\S]*?<\/DialogFooter>/g)].flatMap((foot) =>
        [...foot[0].matchAll(/<Button\b[^>]*variant="ghost"[^>]*>\s*\{t\("[\w.]*[cC]ancel"\)\}/g)].map(() => f),
      ),
    );
    expect(ghosts).toEqual([]);
  });
});

describe("the pieces", () => {
  test("a group field names its Segmented by the visible label and describes it by the example", () => {
    render(
      <Field label="Formato" example="Como o servidor fala" group>
        <Segmented
          label="Formato do servidor"
          value="a"
          onValueChange={() => {}}
          options={[
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ]}
        />
      </Field>,
    );
    const radios = screen.getByRole("radiogroup", { name: "Formato" });
    expect(radios.hasAttribute("aria-label")).toBe(false);
    expect(document.getElementById(radios.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Como o servidor fala",
    );
    expect(document.querySelector("label")).toBeNull();
  });

  test("a Segmented outside a field keeps its own name", () => {
    render(<Segmented label="Vista" value="a" onValueChange={() => {}} options={[{ value: "a", label: "A" }]} />);
    expect(screen.getByRole("radiogroup", { name: "Vista" }).hasAttribute("aria-labelledby")).toBe(false);
  });

  test("an AffixInput takes an action inside its end, without a prefix too, and shows it's invalid", () => {
    render(
      <Field label="Modelo">
        <AffixInput invalid action={<button type="button">Adicionar</button>} />
      </Field>,
    );
    const input = screen.getByLabelText("Modelo");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.parentElement?.querySelector(".ac-input-affix__prefix")).toBeNull();
    expect(input.nextElementSibling?.className).toBe("ac-input-affix__action");
    expect(rule('.ac-input-affix:has(input[aria-invalid="true"])')).toContain("border-color: var(--danger);");
  });

  test("Locked inside a FormStack leaves its fields the stack's; FormActions' note comes before its buttons", () => {
    render(
      <FormStack>
        <Locked when>
          <Field label="Nome">
            <Input />
          </Field>
        </Locked>
        <FormActions note="Testando">
          <button type="button">Salvar</button>
        </FormActions>
      </FormStack>,
    );
    expect(document.querySelector(".ac-form > .ac-locked > .ac-field")).not.toBeNull();
    expect(document.querySelector(".ac-form__actions")?.firstElementChild?.textContent).toBe("Testando");
  });
});
