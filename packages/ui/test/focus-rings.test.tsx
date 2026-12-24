import { afterEach, describe, expect, test } from "bun:test";
import { applyStyles, kitCss, styleOf } from "../testing";
import { setupDom } from "../testing/dom";

setupDom();

import { cleanup, fireEvent, render } from "@testing-library/react";
import { Button, Checkbox, movesByKeys, Segmented, Select, Switch, trackInput } from "../src";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("focus rings only for the keys", () => {
  test("a key that moves the focus turns them on, one that moves nothing doesn't; a press turns them off", () => {
    trackInput();
    const html = document.documentElement;
    // Other test files in the same process may have pressed keys: start from a press, as a page load with the mouse would.
    fireEvent.pointerDown(document.body, { pointerType: "mouse" });
    document.body.innerHTML =
      '<button type="button">Ver perfil</button><textarea></textarea><input type="radio" name="r"><input type="radio" name="r">';
    const [button, box, radio, radio2] = [...document.querySelectorAll<HTMLElement>("button, textarea, input")];
    if (!button || !box || !radio || !radio2) throw new Error("no controls");
    const mode = () => [html.hasAttribute("data-pointer") ? "pointer" : "keys", movesByKeys()];
    /** A key, and where the focus goes while it is down: the browser's move, or a script's a moment later. */
    const press = (
      on: HTMLElement,
      key: string,
      to?: HTMLElement,
      held: { metaKey?: boolean; altKey?: boolean } = {},
    ) => {
      fireEvent.keyDown(on, { key, ...held });
      to?.focus();
      fireEvent.keyUp(on, { key, ...held });
    };
    expect(mode()).toEqual(["pointer", false]);
    box.focus();
    // Typing, the caret, sending, closing, Tab that picks a mention, an arrow that scrolls: the focus stays.
    for (const key of ["a", "ArrowDown", "Home", "Enter", "Escape", "Tab", "PageDown"]) press(box, key);
    // Shortcuts, also one that focuses something (⌘K, the palette's field).
    press(box, "k", button, { metaKey: true });
    press(button, "ArrowDown", box, { metaKey: true });
    // What a script focuses once the key is up: a card that opens under the pointer right after that Tab.
    press(box, "Tab");
    button.focus();
    expect(mode()).toEqual(["pointer", false]);
    press(button, "Tab", box);
    expect(mode()).toEqual(["keys", true]);
    fireEvent.pointerDown(button, { pointerType: "touch" });
    expect(mode()).toEqual(["pointer", false]);
    // Arrows between radios move the focus; ⌥Tab is how Safari reaches a button.
    press(radio, "ArrowRight", radio2);
    expect(mode()).toEqual(["keys", true]);
    fireEvent.pointerDown(button, { pointerType: "mouse" });
    press(radio2, "Tab", button, { altKey: true });
    expect(mode()).toEqual(["keys", true]);
  });

  test("every control the keys reach draws a ring; while the pointer leads, not even the browser's own", async () => {
    const { container } = render(
      <>
        <div style={{ display: "grid", justifyItems: "start", gap: 8 }}>
          {(["default", "primary", "agent", "danger", "ghost", "quiet", "well", "link", "bare"] as const).map(
            (variant) => (
              <Button key={variant} variant={variant}>
                Salvar
              </Button>
            ),
          )}
        </div>
        <Button size="sm" icon="edit" aria-label="Editar" />
        <Select aria-label="Cor" value="a" onValueChange={() => {}} options={[{ value: "a", label: "Azul" }]} />
        <Checkbox aria-label="Avisar" checked={false} />
        <Switch aria-label="Ligar" checked onCheckedChange={() => {}} />
        <Segmented label="Vista" value="a" onValueChange={() => {}} options={[{ value: "a", label: "Lista" }]} />
      </>,
    );
    const undo = applyStyles(await kitCss());
    const html = document.documentElement;
    /** What the control draws around itself. */
    const drawnRing = (el: HTMLElement) => {
      const [outline, boxShadow] = [styleOf(el, "outline"), styleOf(el, "box-shadow")];
      return { outline: /^(none|$)/.test(outline) ? "" : outline, shadow: boxShadow === "none" ? "" : boxShadow };
    };
    try {
      for (const el of container.querySelectorAll<HTMLElement>("button")) {
        const what = el.className;
        for (const pointer of [false, true]) {
          html.toggleAttribute("data-pointer", pointer);
          el.blur();
          const rest = drawnRing(el);
          el.focus();
          const focused = drawnRing(el);
          const ring = focused.outline !== "" || (focused.shadow !== "" && focused.shadow !== rest.shadow);
          expect({ what, pointer, ring }).toEqual({ what, pointer, ring: !pointer });
          // A browser draws its own ring unless a rule says none; happy-dom draws none and leaves this empty.
          if (pointer) expect([what, styleOf(el, "outline-style")]).toEqual([what, "none"]);
        }
      }
    } finally {
      html.removeAttribute("data-pointer");
      undo();
    }
  });
});
