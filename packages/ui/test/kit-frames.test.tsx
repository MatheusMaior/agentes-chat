import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, renderHook, within } from "@testing-library/react";
import { useState } from "react";
import {
  ApprovalCard,
  BulkBar,
  Button,
  Card,
  CloseButton,
  DetailsDialog,
  Dialog,
  DialogBody,
  DialogSearchList,
  DialogSections,
  Disclosure,
  EventPill,
  Input,
  KitWords,
  MenuItem,
  MoreMenu,
  Section,
  SettingRow,
  SettingRows,
  Switch,
  useSelection,
} from "../src";

afterEach(() => {
  cleanup();
  setSystemTime();
});

const body = () => within(document.body);
const tick = () => act(() => new Promise((r) => setTimeout(r, 0)));
const pressScrim = async () => {
  // A press within a double click's time of opening is its second half (`DetailsDialog`): a later one is a press.
  setSystemTime(new Date(Date.now() + 1000));
  const scrim = document.querySelector(".ac-dialog__scrim") as HTMLElement;
  await act(async () => {
    fireEvent.pointerDown(scrim);
    fireEvent.click(scrim);
    await new Promise((r) => setTimeout(r, 0));
  });
};

describe("dismissing a dialog (G3)", () => {
  for (const kind of ["Dialog", "DetailsDialog"] as const) {
    const at = (unsaved: boolean, onOpenChange: (open: boolean) => void) =>
      kind === "Dialog" ? (
        <Dialog open onOpenChange={onOpenChange} title="Nova tarefa" unsaved={unsaved}>
          <Input aria-label="Título" defaultValue="Fechar a folha" />
        </Dialog>
      ) : (
        <DetailsDialog open onOpenChange={onOpenChange} title="Nova tarefa" unsaved={unsaved}>
          <Input aria-label="Título" defaultValue="Fechar a folha" />
        </DetailsDialog>
      );

    test(`${kind}: clean, a press outside closes it`, async () => {
      let closed = 0;
      render(at(false, () => closed++));
      await tick();
      await pressScrim();
      expect(closed).toBe(1);
    });

    test(`${kind}: with unsaved writing, a press outside or Esc asks first; Keep editing stays, Discard closes`, async () => {
      let closed = 0;
      render(at(true, () => closed++));
      await tick();
      await pressScrim();
      expect(closed).toBe(0);
      expect(body().getByRole("alert").textContent).toContain("Discard changes?");
      await act(async () => fireEvent.click(body().getByRole("button", { name: "Keep editing" })));
      expect(body().queryByRole("alert")).toBeNull();
      await act(async () => fireEvent.keyDown(body().getByRole("textbox", { name: "Título" }), { key: "Escape" }));
      expect(body().getByRole("alert")).toBeTruthy();
      expect(closed).toBe(0);
      await act(async () => fireEvent.click(body().getByRole("button", { name: "Discard" })));
      expect(closed).toBe(1);
    });
  }

  test("the words come from the app (KitWords), in the person's language", async () => {
    render(
      <KitWords
        value={{
          close: "Fechar",
          more: "Mais opções",
          discardChanges: "Descartar as alterações?",
          discard: "Descartar",
          keepEditing: "Continuar editando",
          about: (label) => `Sobre ${label}`,
        }}
      >
        <Dialog open onOpenChange={() => {}} title="Nova tarefa" unsaved>
          <Input aria-label="Título" />
        </Dialog>
      </KitWords>,
    );
    await tick();
    await pressScrim();
    expect(body().getByRole("alert").textContent).toContain("Descartar as alterações?");
    expect(body().getByRole("button", { name: "Fechar" }).classList.contains("ac-close")).toBe(true);
  });
});

describe("one dialog frame", () => {
  test("its close is the kit's CloseButton, in Dialog and DetailsDialog alike", () => {
    render(
      <Dialog open onOpenChange={() => {}} title="Um" closeLabel="Fechar um">
        <p>a</p>
      </Dialog>,
    );
    expect(body().getByRole("button", { name: "Fechar um" }).className).toContain("ac-close");
    cleanup();
    render(
      <DetailsDialog open onOpenChange={() => {}} title="Dois" closeLabel="Fechar dois">
        <p>b</p>
      </DetailsDialog>,
    );
    expect(body().getByRole("button", { name: "Fechar dois" }).className).toContain("ac-close");
  });

  test("a size names its width", () => {
    render(
      <Dialog open onOpenChange={() => {}} title="Confirmar" size="sm">
        <p>a</p>
      </Dialog>,
    );
    expect(body().getByRole("dialog", { name: "Confirmar" }).classList.contains("ac-dialog--sm")).toBe(true);
  });

  test("a list keeps its floor only under a search: a short list with none ends at its last row", () => {
    render(
      <Dialog open onOpenChange={() => {}} title="Agentes">
        <DialogSearchList
          query=""
          onQueryChange={() => {}}
          searchLabel="Buscar"
          emptyText="Nada"
          isEmpty={false}
          search={false}
        >
          <p>Ada</p>
        </DialogSearchList>
      </Dialog>,
    );
    const list = document.querySelector(".ac-dialog__list") as HTMLElement;
    expect(list.classList.contains("ac-dialog__list--search")).toBe(false);
  });

  test("sections: the pages' list beside the chosen page, which the list switches", async () => {
    function Harness() {
      const [page, setPage] = useState<"app" | "folders">("app");
      return (
        <Dialog
          open
          onOpenChange={() => {}}
          title="Este Mac"
          sectionTitle={page === "app" ? "App" : "Pastas"}
          size="lg"
        >
          <DialogSections
            label="Configurações"
            sections={[
              { value: "app", label: "App" },
              { value: "folders", label: "Pastas" },
            ]}
            value={page}
            onValueChange={setPage}
          >
            <p>{page === "app" ? "Página do app" : "Página das pastas"}</p>
          </DialogSections>
        </Dialog>
      );
    }
    render(<Harness />);
    const nav = body().getByRole("navigation", { name: "Configurações" });
    expect(within(nav).getByRole("button", { name: "App" }).getAttribute("aria-current")).toBe("page");
    await act(async () => fireEvent.click(within(nav).getByRole("button", { name: "Pastas" })));
    expect(body().getByText("Página das pastas")).toBeTruthy();
    expect(body().getByRole("dialog", { name: "Este Mac" })).toBeTruthy();
    expect(body().getByRole("heading", { name: "Pastas" }).getAttribute("aria-live")).toBe("polite");
  });

  test("the CSS: one inset token, one scrim token, parts 16 apart, a body that hosts card-bleed parts", async () => {
    const css = await Bun.file(new URL("../src/styles/components.css", import.meta.url).pathname).text();
    const rule = (selector: string) => css.split(`\n${selector} {`)[1]?.split("}")[0] ?? "";
    expect(rule(".ac-dialog__scrim")).toContain("background: var(--scrim);");
    expect(css).toContain("--dialog-part-end: calc(var(--form-gap) - var(--dialog-ring));");
    expect(rule(".ac-dialog__body")).toContain("--card-pad: var(--dialog-pad);");
    expect(rule(".ac-dialog__head")).toContain("padding: var(--dialog-pad) var(--dialog-pad) var(--dialog-part-end);");
    expect(rule(".ac-dialog__tools > :not(.ac-searchfield, .ac-select, .ac-seg, .ac-filter, .ac-btn)")).toContain(
      "flex: 1 1 100%;",
    );
  });
});

describe("Section, SettingRow and the one fold", () => {
  test("a section: its title, an ⓘ and an action on one line, grouped by space; a divider only when asked", () => {
    render(
      <>
        <Section
          title="Notificações"
          info={{ name: "Sobre notificações", text: "O que chega a você." }}
          action={<Button size="sm">Editar</Button>}
        >
          <p>Conteúdo</p>
        </Section>
        <Section title="Avançado" divider>
          <p>Mais</p>
        </Section>
      </>,
    );
    const [first, second] = [...document.querySelectorAll(".ac-section")] as HTMLElement[];
    expect(first?.getAttribute("aria-labelledby")).toBeTruthy();
    expect(first?.classList.contains("ac-section--divider")).toBe(false);
    expect(second?.classList.contains("ac-section--divider")).toBe(true);
    expect(within(first as HTMLElement).getByRole("button", { name: "Editar" })).toBeTruthy();
  });

  test("a setting row: a face or a logo, a line under the title, and what opens under it at the row's width", () => {
    render(
      <SettingRow title="Conta do Claude" sub="ada@example.com" lead={<span>A</span>} under={<p>Detalhes da conta</p>}>
        <Button size="sm">Entrar de novo</Button>
      </SettingRow>,
    );
    const row = document.querySelector(".ac-setrow") as HTMLElement;
    expect(row.classList.contains("ac-setrow--lead")).toBe(true);
    expect(row.querySelector(".ac-setrow__sub")?.textContent).toBe("ada@example.com");
    expect(row.lastElementChild?.className).toBe("ac-setrow__under");
  });

  test("a setting row with a switch is its label; one that opens is a button with a chevron; a value before the end", () => {
    let on = false;
    render(
      <Card>
        <SettingRows>
          <SettingRow id="beep" title="Sounds" hint="Plays a sound for each new message" status="Off on this computer">
            <Switch checked={on} onCheckedChange={(v) => (on = v)} />
            <Button size="sm">Test</Button>
          </SettingRow>
          <SettingRow title="Email" status="ada@example.com" hint="Never shown on a row that opens" onOpen={() => {}} />
          <SettingRow title="Plan" value="Team" nested>
            <Button size="sm">Change</Button>
          </SettingRow>
        </SettingRows>
      </Card>,
    );
    const [toggle, open, plan] = [...document.querySelectorAll<HTMLElement>(".ac-setrows > .ac-setrow")];
    expect(toggle?.classList.contains("ac-setrow--toggle")).toBe(true);
    const sw = body().getByRole("switch");
    expect(sw.id).toBe("beep-switch");
    expect(sw.getAttribute("aria-describedby")).toBe("beep-help beep-status");
    expect(body().getByRole("button", { name: "About Sounds" })).toBeTruthy();
    fireEvent.click(toggle?.querySelector("label.ac-setrow__hit") as HTMLElement);
    expect(on).toBe(true);
    expect(open?.tagName).toBe("BUTTON");
    expect(open?.querySelector(".ac-setrow__chevron")).toBeTruthy();
    expect(open?.querySelector(".ac-hint")).toBeNull();
    expect(plan?.classList.contains("ac-setrow--nested")).toBe(true);
    expect([...(plan?.querySelector(".ac-setrow__end")?.children ?? [])].map((c) => c.className.split(" ")[0])).toEqual(
      ["ac-setrow__value", "ac-btn"],
    );
  });

  test("the fold is closed by default, with Back to defaults inside it", () => {
    let reset = 0;
    render(
      <Disclosure summary="Avançado" reset={{ label: "Voltar ao padrão", onReset: () => reset++ }}>
        <p>Tarefas longas</p>
      </Disclosure>,
    );
    const details = document.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    const back = details.querySelector(".ac-disclosure__body button") as HTMLButtonElement;
    expect(back.textContent).toBe("Voltar ao padrão");
    fireEvent.click(back);
    expect(reset).toBe(1);
  });

  test("a header fold controls a separate body and leaves the other action independent", () => {
    function Header() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <Disclosure summary="Conversas" controls="recent" open={open} onOpenChange={setOpen} />
          <Button>Ver tudo</Button>
          <div id="recent" hidden={!open}>
            Reunião
          </div>
        </>
      );
    }
    render(<Header />);
    const toggle = body().getByRole("button", { name: "Conversas", expanded: true });
    expect(toggle.getAttribute("aria-controls")).toBe("recent");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById("recent")?.hidden).toBe(true);
    fireEvent.click(body().getByRole("button", { name: "Ver tudo" }));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(document.getElementById("recent")?.hidden).toBe(false);
  });
});

describe("MoreMenu", () => {
  test("a 32 ghost ⋯ named in the person's language, its menu at its end", async () => {
    render(
      <MoreMenu>
        <MenuItem onSelect={() => {}}>Renomear</MenuItem>
      </MoreMenu>,
    );
    const trigger = body().getByRole("button", { name: "More options" });
    expect(trigger.className).toContain("ac-btn--sm");
    expect(trigger.className).toContain("ac-more");
  });
});

describe("BulkBar and useSelection", () => {
  test("only ids still listed count; select all is in between until all are picked", () => {
    let ids = ["a", "b", "c"];
    const { result, rerender } = renderHook(() => useSelection(ids));
    act(() => result.current.toggle("a"));
    expect(result.current.all).toBe("indeterminate");
    act(() => result.current.toggleAll());
    expect(result.current.all).toBe(true);
    ids = ["b", "c"];
    rerender();
    expect(result.current.count).toBe(2);
    act(() => result.current.toggleAll());
    expect(result.current.count).toBe(0);
  });

  test("the bar: select all, the count, the actions and Clear, no separators", () => {
    let cleared = 0;
    render(
      <BulkBar
        label="Conversas escolhidas"
        count="2 escolhidas"
        selectAll={{ label: "Escolher todas", checked: "indeterminate", onToggle: () => {} }}
        clear={{ label: "Limpar", onClear: () => cleared++ }}
      >
        <Button size="sm">Fechar conversas</Button>
      </BulkBar>,
    );
    const bar = body().getByRole("toolbar", { name: "Conversas escolhidas" });
    expect(within(bar).getByRole("checkbox", { name: "Escolher todas" }).getAttribute("aria-checked")).toBe("mixed");
    expect(bar.querySelector("[class*='__sep']")).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "Limpar" }));
    expect(cleared).toBe(1);
  });

  test("the last visible toolbar releases the room under the list and toasts", () => {
    const show = () =>
      render(
        <BulkBar label="Conversas" count="1" clear={{ label: "Limpar", onClear: () => {} }}>
          <Button>Fechar</Button>
        </BulkBar>,
      );
    const reserved = () => document.documentElement.hasAttribute("data-bulkbar");
    expect(reserved()).toBe(false);
    const first = show();
    const next = show();
    expect(reserved()).toBe(true);
    first.unmount();
    expect(reserved()).toBe(true);
    next.unmount();
    expect(reserved()).toBe(false);
  });
});

describe("the one automatic line, and the approval's one row", () => {
  test("a line with no mark is its sentence alone (a talk line's faces stand by their names)", () => {
    render(<EventPill>Lodi ⇄ Nina</EventPill>);
    const pill = document.querySelector(".ac-eventpill") as HTMLElement;
    expect(pill.querySelector(".ac-eventpill__mark")).toBeNull();
    expect(pill.querySelector(".ac-eventpill__text")?.textContent).toBe("Lodi ⇄ Nina");
  });

  test("an approval's ⋯ sits in its one row of actions", () => {
    render(
      <ApprovalCard
        status="waiting"
        who="Ada pede aprovação"
        actions={<Button size="sm">Aprovar</Button>}
        more={<CloseButton label="Mais" />}
      />,
    );
    const row = document.querySelector(".ac-approval__actions") as HTMLElement;
    expect(row.querySelectorAll("button").length).toBe(2);
    expect(document.querySelectorAll(".ac-approval__actions").length).toBe(1);
  });
});

test("a dialog body's parts fill it: a select in a form's column is the column's width", async () => {
  const css = await Bun.file(new URL("../src/styles/components.css", import.meta.url).pathname).text();
  expect(css).toContain(
    ":is(.ac-field, .ac-form, .ac-dialog__body, .ac-details__body, .ac-section, .ac-disclosure__body) > .ac-select {\n  width: 100%;",
  );
  render(
    <Dialog open onOpenChange={() => {}} title="Mudar a IA">
      <DialogBody>
        <p>Campos</p>
      </DialogBody>
    </Dialog>,
  );
  expect(document.querySelector(".ac-dialog__body")).toBeTruthy();
});

/*
 * Worst cases through the new frames: CI's geometry check lays these screens out at 1280, 320 and 390 (the capture
 * preload saves them), so a long German word, a 40-character name or a count in the thousands that breaks a frame
 * fails there.
 */
describe("worst cases", () => {
  const snap = () => (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();

  test("a dialog with sections, a section's long title and action, rows with a face, a sub line and what opens under them", async () => {
    render(
      <KitWords
        value={{
          close: "Schließen",
          more: "Weitere Optionen",
          discardChanges: "Änderungen verwerfen?",
          discard: "Verwerfen",
          keepEditing: "Weiter bearbeiten",
          about: (label) => `Über ${label}`,
        }}
      >
        <Dialog
          open
          onOpenChange={() => {}}
          title="Einstellungen für diesen Mac und alle Arbeitsbereiche"
          size="lg"
          unsaved
        >
          <DialogSections
            label="Bereiche"
            sections={[
              { value: "a", label: "Ordner und Werkzeuge der Agenten" },
              { value: "b", label: "Benachrichtigungseinstellungen" },
              { value: "c", label: "Aktivität" },
            ]}
            value="a"
            onValueChange={() => {}}
          >
            <Section
              title="Programme, die auf diesem Mac nicht installiert sind"
              info={{ name: "Über Programme", text: "Was die Agenten hier benutzen können." }}
              action={<Button size="sm">Erneut prüfen</Button>}
            >
              <SettingRow
                title="Maximilian-Alexander Wolfeschlegelsteinhausen"
                sub="maximilian.wolfeschlegelsteinhausen@beispiel.example.com"
                lead={<span style={{ display: "inline-block", width: 24, height: 24 }} />}
                under={<p>Wird von 12.480 Agenten in 1.204 Arbeitsbereichen benutzt</p>}
              >
                <Button size="sm">Erneut anmelden</Button>
              </SettingRow>
            </Section>
            <Section title="Erweitert" divider>
              <Disclosure
                summary="Erweiterte Einstellungen für lange Aufgaben"
                reset={{ label: "Auf Standard zurücksetzen", onReset: () => {} }}
              >
                <p>Lange Aufgaben</p>
              </Disclosure>
            </Section>
          </DialogSections>
        </Dialog>
      </KitWords>,
    );
    await tick();
    await pressScrim();
    snap();
    expect(body().getByRole("alert").textContent).toContain("Änderungen verwerfen?");
  });

  test("a bulk bar with a long count and long actions, and a talk line with long names", () => {
    render(
      <>
        <EventPill>Maximilian-Alexander ⇄ Wolfeschlegelsteinhausen-Bergmann</EventPill>
        <BulkBar
          label="Ausgewählte Unterhaltungen"
          count="12.480 ausgewählt"
          selectAll={{ label: "Alle 12.480 auswählen", checked: "indeterminate", onToggle: () => {} }}
          clear={{ label: "Auswahl aufheben", onClear: () => {} }}
        >
          <Button size="sm">Unterhaltungen schließen</Button>
          <Button size="sm">Archivieren</Button>
        </BulkBar>
      </>,
    );
    snap();
    expect(body().getByRole("toolbar")).toBeTruthy();
  });
});
