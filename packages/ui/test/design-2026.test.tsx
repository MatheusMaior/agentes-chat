import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { useState } from "react";
import {
  Avatar,
  Button,
  CommandPalette,
  Composer,
  CountChip,
  FilterToggle,
  filterPalette,
  Kbd,
  type PaletteItem,
  PresenceBadge,
  Reaction,
  SearchField,
  Segmented,
  Toolbar,
} from "../src";
import { contrastRatio, mix } from "../src/sky/math";

afterEach(() => cleanup());
const body = () => within(document.body);

describe("buttons and kbd", () => {
  test("kbd hints after the label; the accessible name stays the label", () => {
    render(
      <Button variant="primary" kbd={["⌘", "↵"]}>
        Enviar para o Theo
      </Button>,
    );
    const b = body().getByRole("button", { name: /Enviar para o Theo/ });
    expect(b.querySelectorAll("kbd.ac-kbd")).toHaveLength(2);
    expect(b.querySelector(".ac-btn__kbd")?.getAttribute("aria-hidden")).toBe("true");
  });

  test("Kbd is a <kbd>", () => {
    const { container } = render(<Kbd>esc</Kbd>);
    expect(container.querySelector("kbd.ac-kbd")?.textContent).toBe("esc");
  });

  test("disabled stays disabled; an enabled button takes focus (the ring is CSS :focus-visible)", () => {
    render(
      <>
        <Button disabled>Salvar</Button>
        <Button>Cancelar</Button>
      </>,
    );
    expect(body().getByRole("button", { name: "Salvar" }).hasAttribute("disabled")).toBe(true);
    const b = body().getByRole("button", { name: "Cancelar" });
    b.focus();
    expect(document.activeElement === b).toBe(true);
  });

  test("off, a main button's words keep 4.5:1 on its faded face in dark, and a menu's shortcut key on its plate in both themes", async () => {
    const styles = (file: string) => Bun.file(new URL(`../src/styles/${file}`, import.meta.url).pathname).text();
    const [css, tokens] = await Promise.all([styles("components.css"), styles("tokens.css")]);
    const theme = (selector: string) => {
      const block =
        [...tokens.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)].find(
          ([, s]) => (s ?? "").trim().replace(/\s+/g, " ") === selector,
        )?.[2] ?? "";
      const vars = new Map([...block.matchAll(/--([\w-]+)\s*:\s*(#[0-9a-f]{6})\s*;/gi)].map(([, n, v]) => [n, v]));
      return (name: string) => vars.get(name) ?? "";
    };
    const off = css.split('\n[data-theme="dark"] .ac-btn--primary:disabled:not(').at(-1)?.split("}")[0] ?? "";
    const fade = Number(/opacity:\s*([\d.]+)/.exec(off)?.[1]);
    const light = theme(':root, [data-theme="light"]');
    const dark = theme('[data-theme="dark"]');
    // The face's stop farthest from its words (`--b1-face`): dark's bottom, 10% toward the page. Light keeps half: its
    // dark face stays legible faded, and an off control is exempt from the contrast minimum.
    for (const { v, face } of [{ v: dark, face: mix(dark("ink"), dark("bg"), 0.1) }]) {
      // On every surface a page puts it on, its face and its words (the page's color) fade toward that surface alike.
      for (const under of ["raised", "pane", "bg", "sunken", "side"].map(v))
        expect(contrastRatio(mix(under, face, fade), mix(under, v("bg"), fade))).toBeGreaterThanOrEqual(4.5);
    }
    for (const v of [light, dark]) {
      // A menu's shortcut key: the muted ink on its own 16% of it, over the menu.
      for (const menu of ["raised", "raised-2"].map(v))
        expect(contrastRatio(v("muted"), mix(menu, v("muted"), 0.16))).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("segmented control", () => {
  function Harness() {
    const [v, setV] = useState<"idle" | "thinking" | "writing">("idle");
    return (
      <Segmented
        label="Estado do agente"
        value={v}
        onValueChange={setV}
        options={[
          { value: "idle", label: "Disponível" },
          { value: "thinking", label: "Pensando" },
          { value: "writing", label: "Escrevendo" },
        ]}
      />
    );
  }
  test("radio semantics; click and arrows move the choice", async () => {
    render(<Harness />);
    const group = body().getByRole("radiogroup", { name: "Estado do agente" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    await act(async () => fireEvent.click(radios[1] as HTMLElement));
    expect(within(group).getByRole("radio", { name: "Pensando" }).getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.keyDown(group, { key: "ArrowRight" }));
    expect(within(group).getByRole("radio", { name: "Escrevendo" }).getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.keyDown(group, { key: "ArrowRight" }));
    expect(within(group).getByRole("radio", { name: "Disponível" }).getAttribute("aria-checked")).toBe("true");
    expect(group.querySelector(".ac-seg__pill")).not.toBeNull();
  });

  test("a value no option has (agents at different levels): nothing chosen, no pill, Tab reaches the first", () => {
    render(
      <Segmented
        label="Nível de todos os agentes"
        value=""
        onValueChange={() => {}}
        options={[
          { value: "read", label: "Ler" },
          { value: "write", label: "Ler e escrever" },
        ]}
      />,
    );
    const group = body().getByRole("radiogroup", { name: "Nível de todos os agentes" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => [r.getAttribute("aria-checked"), r.tabIndex]),
    ).toEqual([
      ["false", 0],
      ["false", -1],
    ]);
    expect(group.querySelector(".ac-seg__pill")).toBeNull();
  });
});

describe("the count chip", () => {
  test("a Segmented count is a quiet number, never a chip; the CountChip's CSS centers it on its box", async () => {
    render(
      <>
        <Segmented
          label="Abas"
          value="a"
          onValueChange={() => {}}
          options={[
            { value: "a", label: "Todas" },
            { value: "m", label: "Missões", count: 1 },
          ]}
        />
        <Segmented
          size="sm"
          label="Pequeno"
          value="a"
          onValueChange={() => {}}
          options={[{ value: "a", label: "Um", count: 12 }]}
        />
        <Segmented
          label="Filtro"
          value="all"
          onValueChange={() => {}}
          options={[{ value: "all", label: "Tudo", hint: 0 }]}
        />
        <CountChip strong>6</CountChip>
      </>,
    );
    const tab = body().getByRole("radio", { name: /^Missões/ });
    expect(tab.querySelector(".ac-countchip")).toBeNull();
    expect(tab.querySelector(".ac-seg__count")?.textContent).toBe("1");
    // The small control's count is the same number, in the control's own size.
    const small = body().getByRole("radio", { name: /^Um/ });
    expect(small.querySelector(".ac-countchip")).toBeNull();
    expect(small.querySelector(".ac-seg__count")?.className).toBe("ac-seg__count ac-num");
    // A hint is the same number, shown as given (0 too).
    expect(body().getByRole("radio", { name: /^Tudo/ }).querySelector(".ac-seg__count")?.textContent).toBe("0");
    expect(body().getByText("6").className).toBe("ac-countchip ac-countchip--strong");
    const css = await Bun.file(new URL("../src/styles/components.css", import.meta.url).pathname).text();
    const rule = /\.ac-countchip \{(\s*--count-h[^}]*)\}/.exec(css)?.[1] ?? "";
    for (const decl of ["align-self: center", "height: var(--count-h)", "min-width: var(--count-h)"]) {
      expect(rule).toContain(decl);
    }
    // Every count pill centres its figures' own box (cap height to baseline) on the pill, not the font's line box.
    const centred = /\.ac-count,\s*\.ac-countchip \{([^}]*)\}/.exec(css)?.[1] ?? "";
    for (const decl of [
      "display: inline-block",
      "align-content: center",
      "text-align: center",
      "line-height: 1",
      "text-box: trim-both cap alphabetic",
    ]) {
      expect(centred).toContain(decl);
    }
    expect(rule).not.toMatch(/display|line-height/);
    // Digits come from the shared count rule: the text face, tabular (Doto is only for special moments).
    const counts = /\.ac-num,[^{]*\.ac-countchip,[^{]*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(counts).toContain("font-family: var(--font-sans)");
    expect(counts).not.toContain("--font-dot");
    expect(counts).toContain("font-variant-numeric: tabular-nums");
  });
});

describe("list toolbars", () => {
  function Harness() {
    const [q, setQ] = useState("");
    const [mine, setMine] = useState(false);
    return (
      <Toolbar
        label="Filtros"
        search={
          <SearchField
            aria-label="Buscar issues"
            placeholder="Buscar"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onClear={() => setQ("")}
            clearLabel="Limpar busca"
            shortcut={<Kbd>/</Kbd>}
          />
        }
        actions={<Button size="sm">Novo</Button>}
      >
        <FilterToggle pressed={mine} onPressedChange={setMine} icon="person" count={2}>
          Minhas
        </FilterToggle>
      </Toolbar>
    );
  }

  test("search (a pill searchbox with × and a key hint), filters as a named group, actions at the end", async () => {
    const { container } = render(<Harness />);
    const box = body().getByRole("searchbox", { name: "Buscar issues" }) as HTMLInputElement;
    expect(box.closest(".ac-searchfield")).toBeTruthy();
    expect(container.querySelector(".ac-toolbar__search .ac-searchfield")).toBeTruthy();
    expect(container.querySelector(".ac-searchfield__hint")?.textContent).toBe("/");
    expect(body().queryByRole("button", { name: "Limpar busca" })).toBeNull();
    await act(async () => fireEvent.change(box, { target: { value: "login" } }));
    expect(container.querySelector(".ac-searchfield__hint")).toBeNull();
    await act(async () => fireEvent.click(body().getByRole("button", { name: "Limpar busca" })));
    expect(box.value).toBe("");
    const group = body().getByRole("group", { name: "Filtros" });
    const mine = within(group).getByRole("button", { name: "Minhas" });
    expect(mine.getAttribute("aria-pressed")).toBe("false");
    expect(mine.querySelector(".ac-countchip")?.textContent).toBe("2");
    await act(async () => fireEvent.click(mine));
    expect(mine.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector(".ac-toolbar__actions")?.textContent).toBe("Novo");
  });
});

describe("the living agent symbol", () => {
  test("states: idle (blinks), thinking and writing (halo); people keep initials", () => {
    const { container } = render(
      <>
        <Avatar kind="agent" name="Theo" />
        <Avatar kind="agent" name="Theo" state="thinking" />
        <Avatar kind="agent" name="Theo" state="writing" />
        <Avatar name="Walter" presence="online" />
      </>,
    );
    const [idle, thinking, writing, person] = Array.from(container.querySelectorAll(".ac-avatar"));
    expect(idle?.getAttribute("data-state")).toBe("idle");
    expect(idle?.className).not.toContain("ac-avatar--running");
    expect(thinking?.className).toContain("ac-avatar--thinking");
    expect(thinking?.className).toContain("ac-avatar--running");
    expect(writing?.className).toContain("ac-avatar--writing");
    expect(writing?.querySelector("canvas.ac-avatar__canvas")).not.toBeNull();
    expect(person?.textContent).toBe("W");
    expect(person?.querySelector(".ac-avatar__badge .ac-presence")?.getAttribute("data-presence")).toBe("online");
    expect(person?.hasAttribute("data-state")).toBe(false);
  });
});

describe("the presence badge (ADR 0084)", () => {
  const badge = (el: Element | null | undefined) => el?.querySelector("svg.ac-presence");
  const tones = (svg: Element | null | undefined) =>
    Array.from(svg?.querySelectorAll("path") ?? []).map((p) => p.getAttribute("class"));

  test("1 px pixels on small faces (11 px with the ring), 1.5 px from the profile cards' up; none when null", () => {
    const { container } = render(
      <>
        <Avatar name="Walter" size="sm" presence="busy" presenceLabel="Ocupado" />
        <Avatar name="Walter" size="lg" presence="away" />
        <Avatar kind="agent" name="Theo" presence="online" />
        <Avatar name="Walter" presence={null} />
      </>,
    );
    const [sm, lg, agent, none] = Array.from(container.querySelectorAll(".ac-avatar"));
    expect([badge(sm)?.getAttribute("width"), badge(lg)?.getAttribute("width")]).toEqual(["11", "16.5"]);
    expect(sm?.querySelector(".ac-avatar__badge")?.getAttribute("title")).toBe("Ocupado");
    expect(badge(agent)?.getAttribute("data-presence")).toBe("online");
    expect(none?.querySelector(".ac-avatar__badge")).toBeNull();
  });

  test("busy and away carry a white mark; offline and hidden are outlines, no mark", () => {
    const { container } = render(
      <>
        <PresenceBadge presence="busy" />
        <PresenceBadge presence="away" />
        <PresenceBadge presence="online" />
        <PresenceBadge presence="offline" />
        <PresenceBadge presence="hidden" ring={false} />
      </>,
    );
    const [busy, away, online, offline, hidden] = Array.from(container.querySelectorAll("svg.ac-presence"));
    expect(tones(busy)).toContain("ac-presence__mark");
    expect(tones(away)).toContain("ac-presence__mark");
    expect(tones(online)).not.toContain("ac-presence__mark");
    expect(tones(online)).toContain("ac-presence__light");
    // An outline is one tone, its base: dithered, its light pixels fell under 3:1 on white.
    expect(tones(offline)).toEqual(["ac-presence__ring", "ac-presence__base"]);
    // Without its ring, 9 pixels of 1 px; the dotted outline leaves its holes empty (no ring to fill them).
    expect(hidden?.getAttribute("viewBox")).toBe("0 0 9 9");
    expect(tones(hidden)).toEqual(["ac-presence__base"]);
  });

  test("a count given as words or a number wears the count badge, in the presence badge's place", () => {
    const { container } = render(
      <>
        <Avatar name="Walter" presence="online" badge="12" />
        <Avatar name="Walter" badge={3} />
      </>,
    );
    const [words, number] = Array.from(container.querySelectorAll(".ac-avatar"));
    expect(words?.querySelector(".ac-avatar__badge--count > .ac-count")?.textContent).toBe("12");
    expect(words?.querySelector(".ac-presence")).toBeNull();
    expect(number?.querySelector(".ac-avatar__badge--count > .ac-count")?.textContent).toBe("3");
  });
});

describe("command palette", () => {
  const picked: string[] = [];
  const items: PaletteItem[] = [
    { key: "c", group: "Ir para", label: "#general", sub: "canal", onSelect: () => picked.push("general") },
    { key: "a", group: "Ir para", label: "Theo", sub: "agente · PM", onSelect: () => picked.push("theo") },
    { key: "s1", group: "Ir para", label: "Conectores", sub: "configurações", onSelect: () => picked.push("conn") },
    { key: "s2", group: "Ir para", label: "Skills", sub: "configurações", onSelect: () => picked.push("skills") },
  ];
  test("filter: every word, accents and case ignored", () => {
    expect(filterPalette(items, "config").map((i) => i.key)).toEqual(["s1", "s2"]);
    expect(filterPalette(items, "CONFIGURACOES skills").map((i) => i.key)).toEqual(["s2"]);
    expect(filterPalette(items, "").length).toBe(4);
    // A search-only item (an agent's tab) stays out of the open palette and shows once typed.
    const tab: PaletteItem = {
      key: "t1",
      group: "Agents",
      label: "Ada · Instructions",
      searchOnly: true,
      onSelect() {},
    };
    expect(filterPalette([...items, tab], "").map((i) => i.key)).not.toContain("t1");
    expect(filterPalette([...items, tab], "ada instr").map((i) => i.key)).toEqual(["t1"]);
    // One of a subject's options: her name alone finds her own row, not each option; a word past it finds the option.
    const page: PaletteItem = {
      key: "p1",
      group: "Agents",
      label: "Ada · Agent page",
      searchOnly: true,
      onSelect() {},
    };
    const model: PaletteItem = { ...tab, key: "t2", label: "Ada · Change AI model", subject: "Ada ada" };
    const options = [...items, page, { ...tab, subject: "Ada ada" }, model];
    expect(filterPalette(options, "ada").map((i) => i.key)).toEqual(["p1"]);
    expect(filterPalette(options, "Ada").map((i) => i.key)).toEqual(["p1"]);
    expect(filterPalette(options, "ada model").map((i) => i.key)).toEqual(["t2"]);
    expect(filterPalette(options, "instructions").map((i) => i.key)).toEqual(["t1"]);
  });
  test("long results grow on scroll, wrap by keyboard and search past the mounted rows", () => {
    const chosen: number[] = [];
    const channels: PaletteItem[] = Array.from({ length: 200 }, (_, i) => ({
      key: String(i),
      label: `Canal ${i}`,
      group: "Canais",
      mark: i === 199 ? <span>#</span> : null,
      onSelect: () => chosen.push(i),
    }));
    render(
      <CommandPalette
        open
        onOpenChange={() => {}}
        items={channels}
        label="Ir para"
        placeholder="Buscar"
        listLabel="Resultados"
        emptyText={() => "Nada"}
      />,
    );
    const input = body().getByRole("combobox");
    const list = body().getByRole("listbox");
    const options = () => list.querySelectorAll('[role="option"]');
    const first = options().length;
    expect(first).toBeGreaterThan(1);
    expect(first).toBeLessThan(channels.length);
    expect(list.hasAttribute("data-has-marks")).toBe(true);
    expect(options()[0]?.getAttribute("aria-setsize")).toBe(String(channels.length));
    Object.defineProperty(list, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(list, "scrollHeight", { configurable: true, value: 1400 });
    fireEvent.scroll(list, { target: { scrollTop: 800 } });
    expect(options().length).toBeGreaterThan(first);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    const active = document.getElementById(input.getAttribute("aria-activedescendant") ?? "");
    expect(active?.getAttribute("aria-posinset")).toBe(String(channels.length));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(chosen).toEqual([199]);
    fireEvent.change(input, { target: { value: "Canal 188" } });
    expect(list.scrollTop).toBe(0);
    expect(options()).toHaveLength(1);
    expect(options()[0]?.textContent).toContain("Canal 188");
    expect(list.hasAttribute("data-has-marks")).toBe(false);
    fireEvent.change(input, { target: { value: "" } });
    expect(options()).toHaveLength(first);
  });

  test("type, arrows, Enter goes; the query-built item comes last; nothing → empty text", async () => {
    picked.length = 0;
    let open = true;
    const { rerender } = render(
      <CommandPalette
        open={open}
        onOpenChange={(o) => {
          open = o;
        }}
        items={items}
        extra={(q) =>
          q.trim()
            ? [
                {
                  key: "ask",
                  group: "Pedir a um agente",
                  label: `Theo, ${q}`,
                  sub: "nova conversa",
                  onSelect: () => picked.push(`ask:${q}`),
                },
              ]
            : []
        }
        label="Ir para, ou pedir a um agente"
        placeholder="Ir para, ou pedir a um agente…"
        listLabel="Resultados"
        emptyText={(q) => `Nada com “${q}”.`}
      />,
    );
    const input = body().getByRole("combobox", { name: "Ir para, ou pedir a um agente" });
    await act(async () => fireEvent.change(input, { target: { value: "config" } }));
    const list = body().getByRole("listbox", { name: "Resultados" });
    expect(
      within(list)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      expect.stringContaining("Conectores"),
      expect.stringContaining("Skills"),
      expect.stringContaining("Theo, config"),
    ]);
    await act(async () => fireEvent.keyDown(input, { key: "ArrowDown" }));
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    expect(picked).toEqual(["skills"]);
    expect(open).toBe(false);
    rerender(
      <CommandPalette
        open
        onOpenChange={() => {}}
        items={items}
        label="Ir para, ou pedir a um agente"
        placeholder="…"
        listLabel="Resultados"
        emptyText={(q) => `Nada com “${q}”.`}
      />,
    );
    await act(async () =>
      fireEvent.change(body().getByRole("combobox", { name: "Ir para, ou pedir a um agente" }), {
        target: { value: "zzz" },
      }),
    );
    expect(document.body.textContent).toContain("Nada com “zzz”.");
  });
});

test("a place's time ends the row, after ↵ on the active one, so every row's time ends on one edge", () => {
  const places: PaletteItem[] = [
    { key: "r1", group: "Onde você esteve", label: "Preços", sub: "Thread em #vendas", trail: "14:05", onSelect() {} },
    { key: "r2", group: "Onde você esteve", label: "Nina", sub: "Mensagem direta", trail: "Ontem", onSelect() {} },
  ];
  render(
    <CommandPalette
      open
      onOpenChange={() => {}}
      items={places}
      label="Ir para"
      placeholder="…"
      listLabel="Lugares"
      emptyText={() => ""}
    />,
  );
  const rows = within(body().getByRole("listbox", { name: "Lugares" })).getAllByRole("option");
  expect(rows.map((r) => [...r.children].map((c) => c.className.split(" ").at(-1)))).toEqual([
    ["ac-palette__mark", "ac-palette__text", "ac-palette__enter", "ac-palette__trail"],
    ["ac-palette__mark", "ac-palette__text", "ac-palette__trail"],
  ]);
  // The name, then the place after it in one run of words: the place gives way first.
  expect([...(rows[0]?.querySelector(".ac-palette__text")?.children ?? [])].map((c) => c.className)).toEqual([
    "ac-palette__label",
    "ac-palette__sub",
  ]);
  expect(rows[1]?.textContent).toContain("Ontem");
});

test("the palette says nothing matches only for a typed query", () => {
  render(
    <CommandPalette
      open
      onOpenChange={() => {}}
      items={[]}
      label="Ir para"
      placeholder="…"
      listLabel="Lugares"
      emptyText={(q) => `Nada com “${q}”.`}
    />,
  );
  expect(body().getByRole("listbox", { name: "Lugares" }).textContent).toBe("");
});

describe("composer", () => {
  function Harness({ onSend, onCommand }: { onSend: (t: string) => void; onCommand: (k: string) => void }) {
    const [v, setV] = useState("");
    return (
      <Composer
        value={v}
        onChange={setV}
        onSend={(t) => {
          onSend(t);
          setV("");
        }}
        label="Mensagem para Theo"
        sendLabel="Enviar"
        sendText="Enviar"
        pills={<span className="ac-composer__pill">Theo</span>}
        commands={{
          listLabel: "Comandos",
          list: [
            {
              key: "report",
              label: "/relatório",
              description: "Theo monta um documento",
              onPick: () => onCommand("report"),
            },
            { key: "pc", label: "/pc", description: "rodar no PC do Theo", onPick: () => onCommand("pc") },
          ],
        }}
      />
    );
  }
  test("'/' opens the command menu; filter; Enter picks; Esc closes", async () => {
    const commands: string[] = [];
    render(<Harness onSend={() => {}} onCommand={(k) => commands.push(k)} />);
    const box = body().getByRole("combobox", { name: "Mensagem para Theo" });
    await act(async () => fireEvent.change(box, { target: { value: "/", selectionStart: 1 } }));
    const menu = body().getByRole("listbox", { name: "Comandos" });
    expect(within(menu).getAllByRole("option")).toHaveLength(2);
    await act(async () => fireEvent.change(box, { target: { value: "/p", selectionStart: 2 } }));
    expect(within(body().getByRole("listbox", { name: "Comandos" })).getAllByRole("option")).toHaveLength(1);
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    expect(commands).toEqual(["pc"]);
    expect((box as HTMLTextAreaElement).value).toBe("/pc ");
    expect(body().queryByRole("listbox", { name: "Comandos" })).toBeNull();
  });

  test("send: the compact primary square, off without text; same accessible name", async () => {
    render(<Harness onSend={() => {}} onCommand={() => {}} />);
    const send = body().getByRole("button", { name: "Enviar" });
    expect(send.className).toContain("ac-btn--primary");
    expect(send.className).toContain("ac-btn--sm");
    expect(send.hasAttribute("data-ready")).toBe(false);
    expect(send.hasAttribute("disabled")).toBe(true);
    expect(send.getAttribute("title")).toBe("Enviar ↵");
    await act(async () =>
      fireEvent.change(body().getByRole("combobox", { name: "Mensagem para Theo" }), { target: { value: "oi" } }),
    );
    const ready = body().getByRole("button", { name: "Enviar" });
    expect(ready.hasAttribute("data-ready")).toBe(true);
    expect(ready.hasAttribute("disabled")).toBe(false);
  });
});

describe("reactions", () => {
  test("a reaction is a toggle button with its count", () => {
    render(<Reaction pressed count={2} label="Útil, 2" />);
    const r = body().getByRole("button", { name: "Útil, 2" });
    expect(r.getAttribute("aria-pressed")).toBe("true");
    expect(r.textContent).toBe("2");
  });
});

describe("reduced motion (2026-10 block)", () => {
  test("aura, mark and tab animations only run without reduced motion (the agent's own motion is the engine's)", async () => {
    const css = await Bun.file(new URL("../src/styles/components.css", import.meta.url).pathname).text();
    const block = css.slice(css.indexOf("Design system 2026-10 (docs/design"));
    const outside = block.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g, "");
    expect(outside).not.toMatch(/\banimation:\s*ac-/);
    expect(block).toContain("ac-aura-lap");
    expect(block).toContain("backdrop-filter");
    // Glass has a solid fallback first.
    expect(block.indexOf("var(--glass-solid)")).toBeLessThan(block.indexOf("backdrop-filter: blur"));
  });
});
