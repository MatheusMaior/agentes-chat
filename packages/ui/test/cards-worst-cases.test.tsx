import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import {
  Avatar,
  Button,
  Card,
  CardHeader,
  CountChip,
  DetailsDialog,
  Dialog,
  DialogBody,
  DialogFooter,
  Menu,
  MenuGroup,
  MenuHeading,
  MenuItem,
  MenuSeparator,
  MenuSub,
} from "../src";

afterEach(cleanup);

const body = () => within(document.body);

describe("worst cases: words and their actions", () => {
  test("a document's 82-character title with Baixar, Editar and the ⋯", () => {
    render(
      <DetailsDialog
        open
        onOpenChange={() => {}}
        closeLabel="Fechar"
        title="Plano de migração do banco de dados de produção para a nova região com janela de manutenção"
        subtitle="Documento · Ada · #infra"
        actions={
          <>
            <Button variant="ghost" size="sm" iconOnly icon="download" aria-label="Baixar" />
            <Button variant="ghost" size="sm" iconOnly icon="edit" aria-label="Editar" />
          </>
        }
        more={<Button variant="ghost" size="sm" iconOnly icon="more" aria-label="Mais ações" />}
      >
        <p>Texto</p>
      </DetailsDialog>,
    );
    expect(body().getByRole("dialog").querySelectorAll(".ac-details__actions > .ac-btn")).toHaveLength(2);
  });

  test("a dialog's head: a long name and its line, a German action, the face and the ×", () => {
    render(
      <Dialog
        open
        onOpenChange={() => {}}
        title="Computador da Ada Lovelace Albuquerque"
        subtitle="Ao vivo · Assistiert gerade bei der Einrichtung"
        leading={<span className="ac-avatar">A</span>}
        actions={<Button size="sm">Steuerung übernehmen</Button>}
        closeLabel="Schließen"
      >
        <DialogBody>
          <p>Tela</p>
        </DialogBody>
      </Dialog>,
    );
    const head = body().getByRole("dialog").querySelector(".ac-dialog__head") as HTMLElement;
    expect(head.lastElementChild?.className).toBe("ac-dialog__close ac-acts");
  });

  test("a dialog's footer in German: a long note over three buttons that keep one group, a short note beside two", () => {
    render(
      <Dialog open onOpenChange={() => {}} title="MCP-Server verbinden" closeLabel="Schließen">
        <DialogBody>
          <p>Adresse</p>
        </DialogBody>
        <DialogFooter
          bar
          note="Beim Verbinden können alle Agenten ihn nutzen. Das änderst du in Schritt 3, bevor etwas geteilt wird."
        >
          <Button>Abbrechen</Button>
          <Button>Mit API-Schlüssel verbinden</Button>
          <Button variant="primary">Verbinden</Button>
        </DialogFooter>
        <DialogFooter note="Schritt 1 von 3">
          <Button>Abbrechen</Button>
          <Button variant="primary">Weiter</Button>
        </DialogFooter>
      </Dialog>,
    );
    const feet = [...body().getByRole("dialog").querySelectorAll(".ac-dialog__foot")];
    expect(feet.map((f) => f.querySelectorAll(":scope > .ac-dialog__foot-acts > .ac-btn").length)).toEqual([3, 2]);
  });

  test("a card's head: a long title with its key and an action, Japanese beside it", () => {
    const { container } = render(
      <>
        <Card>
          <CardHeader
            icon="computer"
            title="Outros computadores conectados a este espaço de trabalho"
            action={<Button size="sm">Baixar o app para macOS</Button>}
          />
        </Card>
        <Card>
          <CardHeader
            title="接続されている他のコンピューター"
            subtitle="この作業スペース"
            action={<Button size="sm">ダウンロード</Button>}
          />
        </Card>
      </>,
    );
    expect(container.querySelectorAll(".ac-card__head.ac-actline > .ac-card__action")).toHaveLength(2);
  });
});

describe("worst cases: the workspace menu", () => {
  const menu = async (w: {
    group: string;
    account: string;
    place: string;
    other: string;
    about: string;
    add: string;
  }) => {
    render(
      <Menu trigger={<Button>Acme</Button>} label="Acme">
        <MenuGroup heading={w.group}>
          <MenuHeading plain icon="globe">
            {w.account}
          </MenuHeading>
          <MenuItem mark={<Avatar name="Acme" size="xs" />} current description={w.about} onSelect={() => {}}>
            {w.place}
          </MenuItem>
          <MenuItem
            mark={<Avatar name="Acme Labs" size="xs" />}
            hint={<CountChip>{1280}</CountChip>}
            onSelect={() => {}}
          >
            {w.other}
          </MenuItem>
        </MenuGroup>
        <MenuSeparator />
        <MenuSub icon="plus" label={w.add}>
          <MenuItem icon="plus" description={w.account} onSelect={() => {}}>
            {w.add}
          </MenuItem>
        </MenuSub>
      </Menu>,
    );
    const trigger = body().getByRole("button", { name: "Acme" });
    trigger.focus();
    await act(async () => fireEvent.keyDown(trigger, { key: "Enter" }));
    return body().getByRole("menu");
  };

  test("long names and a long address, in English: the place you're in checked, another's count at its end", async () => {
    const open = await menu({
      group: "Your workspaces",
      account: "walter.the-longest-name-of-the-whole-team@customer-success.example.com",
      place: "Acme Labs for the whole southern region and its partners",
      other: "The Acme Corporation Customer Success and Support Workspace for Every Region",
      about: "Deleted on December 24, then gone for good with everything in it",
      add: "Add workspace",
    });
    const group = within(open).getByRole("group", { name: "Your workspaces" });
    const [here, other] = within(group).getAllByRole("menuitem");
    expect(here?.getAttribute("aria-current")).toBe("true");
    expect(here?.lastElementChild?.getAttribute("class")).toBe("ac-menu__check");
    expect(other?.getAttribute("aria-current")).toBeNull();
    expect(other?.lastElementChild?.getAttribute("class")).toBe("ac-menu__hint");
    // A face as a mark leads like an icon: the menu keeps its rows (no face list's, whose names end in "…").
    expect([here, other].map((r) => r?.firstElementChild?.getAttribute("class"))).toEqual([
      "ac-menu__mark",
      "ac-menu__mark",
    ]);
    expect(open.querySelector(".ac-menu__leading > .ac-avatar")).toBeNull();
  });

  test("a German name of two long words and German words", async () => {
    const was = document.documentElement.lang;
    document.documentElement.lang = "de";
    try {
      const open = await menu({
        group: "Deine Workspaces",
        account: "kundenservice-nordamerika@beispielunternehmen.example.com",
        place: "Kundenservice Nordamerika",
        other: "Geschäftsführungsunterstützung Südwestdeutschland",
        about: "Wird am 24. Dezember endgültig gelöscht",
        add: "Workspace hinzufügen",
      });
      expect(within(open).getByRole("menuitem", { name: "Workspace hinzufügen" })).toBeTruthy();
      // Same elements as the English one: saved here, while the page says German.
      (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
    } finally {
      document.documentElement.lang = was;
    }
  });
});
