import { describe, expect, test } from "bun:test";
import { applyStyles, kitCss, styleOf } from "../testing";
import { setupDom } from "../testing/dom";

setupDom();

import { act, fireEvent, render, within } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import {
  Checkbox,
  CheckboxPill,
  Chip,
  Field,
  Input,
  Locked,
  Radio,
  RadioCard,
  RadioGroup,
  type RecurrenceLabels,
  RecurrencePicker,
  type RecurrenceRule,
  Segmented,
  Switch,
  TabPanel,
  Tabs,
  useLocked,
} from "../src";

const body = () => within(document.body);

describe("Locked", () => {
  const Reads = () => <output>{useLocked() ? "off" : "on"}</output>;
  const form = (when: boolean) => (
    <Locked when={when}>
      <Input aria-label="Recado" defaultValue="Deixei aberto" />
      <Switch aria-label="Avisar" checked={false} onCheckedChange={() => {}} />
      <Reads />
    </Locked>
  );

  test("turns off native and Radix controls alike, keeps the text and tells what a fieldset can't reach", () => {
    const { container, rerender } = render(form(false));
    const box = container.querySelector("fieldset") as HTMLFieldSetElement;
    expect(box.disabled).toBe(false);
    expect(container.querySelector("output")?.textContent).toBe("on");
    rerender(form(true));
    expect(box.disabled).toBe(true);
    expect(box.querySelector("input")?.value).toBe("Deixei aberto");
    // Radix draws its controls as buttons, which the fieldset reaches with no prop of its own.
    expect(box.querySelector("button.ac-switch")).not.toBeNull();
    expect(container.querySelector("output")?.textContent).toBe("off");
  });

  test("focus goes back to the field it left, so a failed send can be retried from the keyboard", () => {
    const { container, rerender } = render(form(false));
    const input = container.querySelector("input") as HTMLInputElement;
    input.focus();
    rerender(form(true));
    input.blur();
    rerender(form(false));
    expect(document.activeElement === input).toBe(true);
  });

  test("focus comes back from a browser that drops it as the lock commits, before any layout effect, as Chromium does", () => {
    const Drops = ({ when }: { when: boolean }) => {
      useLayoutEffect(() => {
        if (when && document.activeElement instanceof HTMLElement) document.activeElement.blur();
      }, [when]);
      return <Input aria-label="Recado" />;
    };
    const dropping = (when: boolean) => (
      <Locked when={when}>
        <Drops when={when} />
      </Locked>
    );
    const { container, rerender } = render(dropping(false));
    const input = container.querySelector("input") as HTMLInputElement;
    input.focus();
    rerender(dropping(true));
    expect(document.activeElement === input).toBe(false);
    rerender(dropping(false));
    expect(document.activeElement === input).toBe(true);
  });

  test("focus the person moved elsewhere stays there", () => {
    const other = document.createElement("button");
    document.body.append(other);
    const { container, rerender } = render(form(false));
    (container.querySelector("input") as HTMLInputElement).focus();
    rerender(form(true));
    other.focus();
    rerender(form(false));
    expect(document.activeElement === other).toBe(true);
    other.remove();
  });

  test("has no box of its own, and CSS can't miss a control it turned off", async () => {
    const read = (path: string) => Bun.file(new URL(path, import.meta.url).pathname).text();
    const kit = await read("../src/styles/components.css");
    expect(kit).toMatch(/\.ac-locked \{\s*display: contents;/);
    // `[disabled]` only sees the control's own attribute, never a fieldset's.
    expect(kit).not.toContain("[disabled]");
    expect(await read("../../../apps/web/src/layout.css")).not.toContain("[disabled]");
  });
});

describe("Checkbox", () => {
  function Harness({ disabled }: { disabled?: boolean }) {
    const [on, setOn] = useState(false);
    return (
      <>
        <Checkbox id="c1" checked={on} onCheckedChange={setOn} disabled={disabled} />
        <label htmlFor="c1">Ler arquivos</label>
      </>
    );
  }

  test("is our own role=checkbox (no native input look) named by its label", () => {
    const { container } = render(<Harness />);
    expect(container.querySelector('input[type="checkbox"]:not([aria-hidden="true"])')).toBeNull();
    const box = body().getByRole("checkbox", { name: "Ler arquivos" });
    expect(box.className).toContain("ac-check");
    expect(box.getAttribute("aria-checked")).toBe("false");
  });

  test("toggles with click and with the keyboard (Space)", async () => {
    render(<Harness />);
    const box = body().getByRole("checkbox", { name: "Ler arquivos" });
    await act(async () => fireEvent.click(box));
    expect(box.getAttribute("aria-checked")).toBe("true");
    expect(box.getAttribute("data-state")).toBe("checked");
    // Radix checkboxes are buttons: Space/Enter activate them as a click.
    box.focus();
    await act(async () => {
      fireEvent.keyDown(box, { key: " " });
      fireEvent.keyUp(box, { key: " " });
      fireEvent.click(box);
    });
    expect(box.getAttribute("aria-checked")).toBe("false");
  });

  test("clicking the label toggles it", async () => {
    render(<Harness />);
    await act(async () => fireEvent.click(body().getByText("Ler arquivos")));
    expect(body().getByRole("checkbox").getAttribute("aria-checked")).toBe("true");
  });

  test("disabled cannot be toggled", async () => {
    render(<Harness disabled />);
    const box = body().getByRole("checkbox");
    await act(async () => fireEvent.click(box));
    expect(box.getAttribute("aria-checked")).toBe("false");
    expect(box.hasAttribute("disabled")).toBe(true);
  });

  test("pill reflects the checked state for styling", async () => {
    function Pill() {
      const [on, setOn] = useState(true);
      return (
        <CheckboxPill id="tg-eng" checked={on} onCheckedChange={setOn}>
          #eng
        </CheckboxPill>
      );
    }
    const { container } = render(<Pill />);
    const pill = container.querySelector(".ac-pill");
    expect(pill?.getAttribute("data-checked")).toBe("true");
    await act(async () => fireEvent.click(body().getByRole("checkbox", { name: "#eng" })));
    expect(pill?.getAttribute("data-checked")).toBe("false");
  });
});

describe("Radio", () => {
  test("one tab stop, arrow keys select the next option", async () => {
    function Harness() {
      const [v, setV] = useState("platform");
      return (
        <RadioGroup value={v} onValueChange={setV} aria-label="Qual chave o agente usa?">
          <Radio value="platform" aria-label="Chave do agentes" />
          <Radio value="own" aria-label="Chave da Acme" />
        </RadioGroup>
      );
    }
    render(<Harness />);
    const [a, b] = body().getAllByRole("radio");
    expect(a?.getAttribute("aria-checked")).toBe("true");
    expect(b?.getAttribute("tabindex")).toBe("-1");
    await act(async () => fireEvent.click(b as HTMLElement));
    expect(b?.getAttribute("aria-checked")).toBe("true");
    expect(a?.getAttribute("aria-checked")).toBe("false");
  });

  test("the chosen one shows its dot, on a card too, and no card is marked by a ring alone", async () => {
    render(
      <RadioGroup value="own" onValueChange={() => {}} aria-label="Qual chave o agente usa?">
        <Radio value="platform" aria-label="Chave do agentes" />
        <RadioCard value="own" id="own" checked title="Chave da Acme" />
      </RadioGroup>,
    );
    const [plain, card] = body().getAllByRole("radio");
    expect(plain?.querySelector(".ac-radio__dot")).toBeNull();
    expect(card?.querySelector(".ac-radio__dot")).not.toBeNull();
    const css = await Bun.file(new URL("../src/styles/components.css", import.meta.url).pathname).text();
    expect(css.split("\n.ac-radio {")[1]?.split("}")[0]).not.toContain("clip:");
    expect(css).toContain("\n.ac-radio__dot {");
    const chosen = css
      .split('\n.ac-option[data-state="checked"] {')
      .slice(1)
      .map((r) => r.split("}")[0]);
    expect(chosen.some((r) => r?.includes("var(--ink)"))).toBe(false);
  });
});

describe("RadioCard", () => {
  test("its chip rides on the title's line, and the description comes after both, never beside the title", () => {
    render(
      <RadioGroup value="s3" onValueChange={() => {}} aria-label="Onde ficam os arquivos">
        <RadioCard
          value="disk"
          id="disk"
          checked={false}
          title="Este servidor"
          description="Os arquivos ficam no disco dele."
          aside={<Chip icon="check">Em uso</Chip>}
        />
      </RadioGroup>,
    );
    const head = document.querySelector(".ac-option__head");
    expect([...(head?.children ?? [])].map((c) => c.className)).toEqual(["ac-option__title", "ac-option__aside"]);
    expect(head?.nextElementSibling?.className).toBe("ac-option__desc");
  });

  test("an option that can't be picked looks faded, and the chip that says why stays clear", async () => {
    render(
      <RadioGroup value="disk" onValueChange={() => {}} aria-label="Onde ficam os arquivos">
        <RadioCard value="disk" id="disk" checked title="Este servidor" aside={<Chip>Em uso</Chip>} />
        <RadioCard value="s3" id="s3" checked={false} disabled title="Outro lugar" aside={<Chip>Em breve</Chip>} />
      </RadioGroup>,
    );
    const undo = applyStyles(await kitCss());
    try {
      const faded = (part: string) =>
        [...document.querySelectorAll(part)].map((el) => Number(styleOf(el, "opacity") || 1) < 1);
      expect(faded(".ac-option__title")).toEqual([false, true]);
      expect(faded(".ac-option, .ac-option__head, .ac-option__aside, .ac-option__aside > *")).not.toContain(true);
    } finally {
      undo();
    }
  });

  test("a detail is a line of its own under the description, in the same words' style", () => {
    render(
      <RadioGroup value="disk" onValueChange={() => {}} aria-label="Onde ficam os arquivos">
        <RadioCard
          value="disk"
          id="disk"
          checked
          title="Este servidor"
          description="Os arquivos ficam no disco dele."
          detail="2,4 GB de arquivos · 38 GB livres no disco"
        />
      </RadioGroup>,
    );
    const text = document.querySelector(".ac-option__text");
    expect([...(text?.children ?? [])].map((c) => [c.className, c.textContent])).toEqual([
      ["ac-option__head", "Este servidor"],
      ["ac-option__desc", "Os arquivos ficam no disco dele."],
      ["ac-option__desc", "2,4 GB de arquivos · 38 GB livres no disco"],
    ]);
  });
});

describe("Field", () => {
  test("label, example and error are wired to the control", () => {
    render(
      <>
        <Field label="Senha" id="pw" example="Pelo menos 8 caracteres.">
          <Input type="password" />
        </Field>
        <Field label="Orçamento" id="b" error="Use um valor maior que zero.">
          <Input />
        </Field>
      </>,
    );
    const pw = body().getByLabelText("Senha");
    expect(pw.getAttribute("aria-describedby")).toBe("pw-help");
    expect(document.getElementById("pw-help")?.textContent).toBe("Pelo menos 8 caracteres.");
    expect(pw.hasAttribute("aria-invalid")).toBe(false);
    const budget = body().getByLabelText("Orçamento");
    expect(budget.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("b-help")?.className).toBe("ac-field__error");
  });
});

describe("Tabs", () => {
  test("tablist with counts; selecting a tab shows its panel", async () => {
    function Harness() {
      const [tab, setTab] = useState<"pending" | "done">("pending");
      return (
        <Tabs
          value={tab}
          onValueChange={setTab}
          label="Filtro"
          items={[
            { value: "pending", label: "Pendentes", count: 2 },
            { value: "done", label: "Decididas", count: 2 },
          ]}
        >
          <TabPanel value="pending">Lista pendente</TabPanel>
          <TabPanel value="done">Lista decidida</TabPanel>
        </Tabs>
      );
    }
    render(<Harness />);
    const list = body().getByRole("tablist", { name: "Filtro" });
    const tabs = within(list).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Pendentes 2", "Decididas 2"]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(body().getByRole("tabpanel").textContent).toBe("Lista pendente");
    // An inactive panel stays out of the layout: no inline display to beat its `hidden`.
    const inactive = document.querySelector(".ac-tabpanel[hidden]") as HTMLElement;
    expect(inactive.style.display).toBe("");
    await act(async () => {
      fireEvent.mouseDown(tabs[1] as HTMLElement, { button: 0 });
    });
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
    expect(body().getByRole("tabpanel").textContent).toBe("Lista decidida");
  });

  test("a chosen tab goes to the middle of a strip that slides, clear of its fades", async () => {
    // The tests' DOM lays nothing out: a 256px strip whose tabs are 150px each, from the strip's left edge.
    const native = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
      const at = this.getAttribute("role") === "tab" ? [...(this.parentElement?.children ?? [])].indexOf(this) : -1;
      const left = at < 0 ? 0 : at * 150 - (this.parentElement?.scrollLeft ?? 0);
      return { left, right: left + (at < 0 ? 256 : 150), width: at < 0 ? 256 : 150 } as DOMRect;
    };
    try {
      const items = ["a", "b", "c"].map((value) => ({ value, label: value }));
      const strip = (value: string) => (
        <Tabs value={value} onValueChange={() => {}} label="Faixa" items={items}>
          {null}
        </Tabs>
      );
      const view = render(strip("c"));
      const list = body().getByRole("tablist", { name: "Faixa" });
      // c's middle (375) on the strip's (128): its edge against the strip's edge would sit under the end's fade.
      expect(list.scrollLeft).toBe(247);
      // Another tab chosen glides there.
      view.rerender(strip("b"));
      await act(() => new Promise((done) => setTimeout(done, 0)));
      expect(list.scrollLeft).toBe(97);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = native;
    }
  });

  test("with More, the tabs that don't fit go into it, the last first, and the chosen one stays whole", async () => {
    // A 300px strip, tabs 100px wide and More 60: four tabs and More need 460.
    const native = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
      const width = this.getAttribute("role") === "tab" ? 100 : this.textContent?.startsWith("Mais") ? 60 : 300;
      return { left: 0, right: width, width } as DOMRect;
    };
    const room = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 300 });
    try {
      const strip = (value: string, more = [{ value: "x", label: "x" }]) => (
        <Tabs
          value={value}
          onValueChange={() => {}}
          label="Faixa"
          items={["a", "b", "c", "d"].map((v) => ({ value: v, label: v }))}
          more={{ label: "Mais", items: more }}
        >
          {null}
        </Tabs>
      );
      const shown = () =>
        body()
          .getAllByRole("tab")
          .filter((t) => !t.hasAttribute("data-over"))
          .map((t) => t.textContent);
      const held = async () => {
        await act(async () =>
          fireEvent.pointerDown(body().getByRole("button", { name: "Mais" }), { button: 0, ctrlKey: false }),
        );
        const names = within(await body().findByRole("menu", { name: "Mais" }))
          .getAllByRole("menuitem")
          .map((m) => m.textContent);
        await act(async () => fireEvent.keyDown(body().getByRole("menu", { name: "Mais" }), { key: "Escape" }));
        return names;
      };
      const view = render(strip("d"));
      // The chosen one keeps its place after the first tab; b and c wait in the menu, before its own tab.
      expect(shown()).toEqual(["a", "d"]);
      expect(await held()).toEqual(["b", "c", "x"]);
      // The menu's own tab, chosen, comes into the strip after the others.
      view.rerender(strip("x"));
      expect(shown()).toEqual(["a", "x"]);
      expect(await held()).toEqual(["b", "c", "d"]);
      // Room for all and nothing of the menu's own: no More.
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 460 });
      view.rerender(strip("a", []));
      expect(shown()).toEqual(["a", "b", "c", "d"]);
      expect(body().getByRole("button", { name: "Mais", hidden: true }).hasAttribute("data-over")).toBe(true);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = native;
      if (room) Object.defineProperty(HTMLElement.prototype, "clientWidth", room);
    }
  });

  test("with More, the chosen tab giving up its start padding once those before it went into the menu changes nothing", () => {
    // As the stylesheet does: the first tab, and the first one shown after it when it is in the menu, have no start
    // padding (12 otherwise). Tabs are 76 of words and 12 of end padding, More 60, the strip 240: b chosen and More
    // need 160 with b's padding, so a goes into the menu, and b would then leave room for a (88) to come back.
    const start = (el: Element) => {
      const first = el.parentElement?.firstElementChild;
      const firstShown = first?.hasAttribute("data-over") && !el.hasAttribute("data-over");
      return el === first || firstShown ? 0 : 12;
    };
    const native = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
      const width =
        this.getAttribute("role") === "tab" ? 88 + start(this) : this.textContent?.startsWith("Mais") ? 60 : 240;
      return { left: 0, right: width, width } as DOMRect;
    };
    const css = globalThis.getComputedStyle;
    globalThis.getComputedStyle = ((el: Element, pseudo?: string | null) =>
      el.getAttribute("role") === "tab"
        ? ({ paddingInlineStart: `${start(el)}px`, paddingInlineEnd: "12px" } as CSSStyleDeclaration)
        : css(el, pseudo)) as typeof getComputedStyle;
    const room = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 240 });
    try {
      render(
        <Tabs
          value="b"
          onValueChange={() => {}}
          label="Faixa"
          items={["a", "b", "c", "d"].map((v) => ({ value: v, label: v }))}
          more={{ label: "Mais", items: [] }}
        >
          {null}
        </Tabs>,
      );
      expect(
        body()
          .getAllByRole("tab")
          .filter((t) => !t.hasAttribute("data-over"))
          .map((t) => t.textContent),
      ).toEqual(["b"]);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = native;
      globalThis.getComputedStyle = css;
      if (room) Object.defineProperty(HTMLElement.prototype, "clientWidth", room);
    }
  });

  test("with More, tabs that widen with no render (the web font arriving) send one into it, and no end fade stays", () => {
    // A 300px strip whose row is its tabs still in it, More 60 once it holds one, and a ResizeObserver the test calls
    // as the browser does when the tabs resize.
    let wide = 70;
    const native = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
      const width = this.getAttribute("role") === "tab" ? wide : this.textContent?.startsWith("Mais") ? 60 : 300;
      return { left: 0, right: width, width } as DOMRect;
    };
    const callbacks: (() => void)[] = [];
    const observer = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      render(
        <Tabs
          value="d"
          onValueChange={() => {}}
          label="Faixa"
          items={["a", "b", "c", "d"].map((v) => ({ value: v, label: v }))}
          more={{ label: "Mais", items: [] }}
        >
          {null}
        </Tabs>,
      );
      const list = body().getByRole("tablist", { name: "Faixa" });
      Object.defineProperty(list, "clientWidth", { value: 300, configurable: true });
      Object.defineProperty(list, "scrollWidth", {
        configurable: true,
        get: () =>
          [...list.children]
            .filter((c) => !c.hasAttribute("data-over"))
            .reduce((sum, c) => sum + c.getBoundingClientRect().width, 0),
      });
      // At its start: the tests' DOM keeps the centring's scroll to before it, which a browser clamps.
      Object.defineProperty(list, "scrollLeft", { configurable: true, get: () => 0, set: () => {} });
      const resize = () =>
        act(() => {
          for (const callback of [...callbacks]) callback();
        });
      resize();
      expect(list.dataset.fadeEnd).toBe("false");
      // 320px of tabs: the strip overflows until c goes into More, and nothing resizes when it does.
      wide = 80;
      resize();
      expect(
        body()
          .getAllByRole("tab")
          .filter((t) => !t.hasAttribute("data-over"))
          .map((t) => t.textContent),
      ).toEqual(["a", "b", "d"]);
      expect(list.dataset.fadeEnd).toBe("false");
    } finally {
      HTMLElement.prototype.getBoundingClientRect = native;
      globalThis.ResizeObserver = observer;
    }
  });

  test("a strip wider than its box marks the side with more to see, as it slides", () => {
    render(
      <Tabs
        value="a"
        onValueChange={() => {}}
        label="Faixa"
        items={["a", "b", "c"].map((v) => ({ value: v, label: v }))}
      >
        {null}
      </Tabs>,
    );
    const list = body().getByRole("tablist", { name: "Faixa" });
    Object.defineProperty(list, "clientWidth", { value: 200, configurable: true });
    Object.defineProperty(list, "scrollWidth", { value: 450, configurable: true });
    list.dispatchEvent(new Event("scroll"));
    expect([list.dataset.fadeStart, list.dataset.fadeEnd]).toEqual(["false", "true"]);
    list.scrollLeft = 250;
    list.dispatchEvent(new Event("scroll"));
    expect([list.dataset.fadeStart, list.dataset.fadeEnd]).toEqual(["true", "false"]);
  });
});

describe("Segmented", () => {
  test("a track too narrow for its choices brings the chosen one to its middle", () => {
    const box = HTMLElement.prototype.getBoundingClientRect;
    const scroll = HTMLElement.prototype.scrollTo;
    const moves: number[] = [];
    // The track is 200 wide from 0; the chosen choice sits at 400, 80 wide, past its end.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const at = this.matches(".ac-seg")
        ? { left: 0, width: 200 }
        : this.getAttribute("aria-checked") === "true"
          ? { left: 400, width: 80 }
          : { left: 0, width: 0 };
      return { ...at, top: 0, height: 32, right: at.left + at.width, bottom: 32, x: at.left, y: 0 } as DOMRect;
    };
    HTMLElement.prototype.scrollTo = function (this: HTMLElement, to?: ScrollToOptions | number) {
      if (this.matches(".ac-seg") && typeof to === "object") moves.push(to.left ?? 0);
    } as typeof HTMLElement.prototype.scrollTo;
    try {
      render(
        <Segmented
          label="Repete"
          value="custom"
          onValueChange={() => {}}
          options={["once", "daily", "weekly", "monthly", "yearly", "custom"].map((v) => ({ value: v, label: v }))}
        />,
      );
      // Its middle (440) on the track's middle (100).
      expect(moves.at(-1)).toBe(340);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = box;
      HTMLElement.prototype.scrollTo = scroll;
    }
  });
  test("one option that can't be chosen fades alone, and the arrow keys pass over it", async () => {
    const Pick = () => {
      const [value, setValue] = useState("a");
      return (
        <Segmented
          label="Para quem"
          value={value}
          onValueChange={setValue}
          options={[
            { value: "a", label: "Pessoal" },
            { value: "b", label: "Equipe", disabled: true },
            { value: "c", label: "Outro" },
          ]}
        />
      );
    };
    render(<Pick />);
    const group = body().getByRole("radiogroup", { name: "Para quem" });
    const radio = (name: string) => within(group).getByRole("radio", { name }) as HTMLButtonElement;
    expect(group.hasAttribute("aria-disabled")).toBe(false);
    expect([radio("Pessoal").disabled, radio("Equipe").disabled, radio("Outro").disabled]).toEqual([
      false,
      true,
      false,
    ]);
    await act(async () => fireEvent.keyDown(group, { key: "ArrowRight" }));
    expect(radio("Outro").getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.keyDown(group, { key: "ArrowLeft" }));
    expect(radio("Pessoal").getAttribute("aria-checked")).toBe("true");
  });
});

describe("RecurrencePicker", () => {
  const day = (short: string, long: string) => ({ short, long });
  const labels: RecurrenceLabels = {
    frequency: "Repeats",
    modes: { once: "Once", daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Yearly", custom: "Custom" },
    every: "Every",
    units: { hourly: "hours", daily: "days", weekly: "weeks", monthly: "months", yearly: "years" },
    interval: "Interval",
    unit: "Unit",
    businessDays: "Business days",
    weekdaysLabel: "Days of the week",
    weekdays: {
      MO: day("Mon", "Monday"),
      TU: day("Tue", "Tuesday"),
      WE: day("Wed", "Wednesday"),
      TH: day("Thu", "Thursday"),
      FR: day("Fri", "Friday"),
      SA: day("Sat", "Saturday"),
      SU: day("Sun", "Sunday"),
    },
    onDay: "On day",
    onThe: "On the",
    nth: (n) => String(n),
    lastBusinessDay: "Last business day",
    yearlyOn: "Every year",
    times: "Times",
    addTime: "Add a time",
    removeTime: "Remove time",
    from: "Starting at",
    period: "Period",
    starts: "Starts",
    ends: "Ends",
    endsNever: "Never",
    endsOn: "On a date",
    endsAfter: "After",
    occurrences: "times",
    timezone: "Time zone",
    upcoming: "Next",
    date: { previousMonth: "Previous month", nextMonth: "Next month", choose: "Choose a date", clear: "Clear" },
  };
  const rule: RecurrenceRule = {
    freq: "weekly",
    interval: 1,
    byWeekday: ["WE"],
    times: ["09:00"],
    timezone: "UTC",
    start: "2026-10-14",
  };
  /** The frequencies' strip needs 360; the picker has `room` for it. */
  const laidOut = (room: number) => {
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.matches(".ac-recur__modes") ? 360 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.matches(".ac-recur") ? room : 0;
      },
    });
  };
  const unlaid = () => {
    delete (HTMLElement.prototype as { scrollWidth?: number }).scrollWidth;
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  };
  const picker = () =>
    render(<RecurrencePicker value={rule} onChange={() => {}} labels={labels} locale="en" hideTimes hideTimezone />);

  test("frequencies wider than the picker are a select: no frequency is cut at a strip's edge", () => {
    laidOut(300);
    try {
      picker();
      expect(body().queryByRole("radiogroup", { name: "Repeats" })).toBeNull();
      expect(body().getByRole("combobox", { name: "Repeats" }).textContent).toContain("Weekly");
    } finally {
      unlaid();
    }
  });
  test("frequencies that fit stay one strip", () => {
    laidOut(400);
    try {
      picker();
      expect(body().getByRole("radiogroup", { name: "Repeats" })).toBeTruthy();
      expect(body().queryByRole("combobox", { name: "Repeats" })).toBeNull();
    } finally {
      unlaid();
    }
  });
});
