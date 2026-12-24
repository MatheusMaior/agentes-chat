import { afterEach, describe, expect, test } from "bun:test";
import { CHROME_DOWNLOAD_URL } from "@agenteschat/adapters/machine-protocol";
import { ApiError, type VaultImportResult } from "@agenteschat/client";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { AddressBar } from "../src/components/browser/AddressBar";
import { ImageCropDialog } from "../src/components/ProfilePhoto";
import { RequestCard } from "../src/components/RequestCard";
import { VaultImportDialog } from "../src/components/vault/VaultImportDialog";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, renderPage, screen, settle } from "./render";

afterEach(() => cleanup());

/** happy-dom's `:disabled` doesn't see a fieldset's. */
const off = (el: Element) => (el as HTMLButtonElement).disabled || el.closest("fieldset[disabled]") !== null;

describe("a form whose action is on its way", () => {
  const drop = (on: Element, file: File) =>
    act(async () => {
      fireEvent.drop(on, { dataTransfer: { types: ["Files"], files: [file], items: [] } });
      await Bun.sleep(1);
    });

  test("a passwords file dropped while another is being read starts no second import", async () => {
    const api = createFakeApi();
    const read = Promise.withResolvers<VaultImportResult>();
    const sent: string[] = [];
    api.vault = {
      importCsv: async (_orgId: string, input: { csv: string }) => {
        sent.push(input.csv);
        return read.promise;
      },
    } as unknown as NonNullable<typeof api.vault>;
    await renderPage(<VaultImportDialog canManageTeam scope="team" onClose={() => {}} />, { api, org: true });
    const area = document.querySelector(".vlt-drop__area") as HTMLElement;
    await drop(area, new File(["first"], "a.csv", { type: "text/csv" }));
    await drop(area, new File(["second"], "b.csv", { type: "text/csv" }));
    expect(sent).toEqual(["first"]);
    await act(async () => read.resolve({ added: 2, updated: 0, skipped: [], format: "chrome" }));
    await settle(2);
    expect(document.querySelector(".vlt-import__file")?.textContent).toContain("a.csv");
  });

  /** The photo's dialog, its saving and removing on their way until the test ends. */
  const photo = async () => {
    const never = () => new Promise<never>(() => {});
    await renderPage(
      <ImageCropDialog
        open
        onClose={() => {}}
        title="Foto"
        help=""
        placeholder={null}
        hasImage
        removeLabel="Remover foto"
        save={never}
        remove={never}
        onSaved={() => {}}
        onRemoved={() => {}}
      />,
      { api: createFakeApi() },
    );
  };
  const picture = new File(["png"], "eu.png", { type: "image/png" });

  test("a photo dropped while the old one is being removed isn't taken", async () => {
    await photo();
    const area = () => document.querySelector(".photo-drop") as HTMLElement;
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Remover foto" })));
    await settle(2);
    await drop(area(), picture);
    expect(screen().queryByRole("img", { name: "Prévia da foto" })).toBeNull();
  });

  test("the crop being saved stays as it was sent: a drag moves it before, not during", async () => {
    await photo();
    await drop(document.querySelector(".photo-drop") as HTMLElement, picture);
    const frame = screen().getByRole("img", { name: "Prévia da foto" });
    const img = frame.querySelector("img") as HTMLImageElement;
    for (const [side, px] of [
      ["naturalWidth", 1000],
      ["naturalHeight", 500],
    ] as const)
      Object.defineProperty(img, side, { configurable: true, value: px });
    await act(async () => fireEvent.load(img));
    const drag = async (by: number) => {
      const before = img.style.transform;
      await act(async () => {
        fireEvent.pointerDown(frame, { pointerId: 1, clientX: 100, clientY: 100 });
        fireEvent.pointerMove(frame, { pointerId: 1, clientX: 100 + by, clientY: 100 });
        fireEvent.pointerUp(frame, { pointerId: 1 });
      });
      return img.style.transform !== before;
    };
    expect(await drag(-30)).toBe(true);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Salvar" })));
    await settle(2);
    expect(await drag(-30)).toBe(false);
  });

  const card = (locked: boolean) => (
    <RequestCard
      id="r1"
      kind="question"
      agent={undefined}
      label="Pedido"
      mine
      lead="Qual?"
      object={{ logo: null, title: "Objeto", more: "Ver" }}
      details={<input aria-label="detalhe" defaultValue="d" />}
      body={<input aria-label="campo" defaultValue="escrito" />}
      actions={<button type="button">Enviar</button>}
      end={<button type="button">Pular</button>}
      what="Pedido"
      locked={locked}
    />
  );

  test("a request card turns off what it holds and keeps it, while Ver still opens", () => {
    const { rerender } = render(card(false));
    fireEvent.click(screen().getByRole("button", { name: "Ver" }));
    rerender(card(true));
    const field = screen().getByLabelText("campo") as HTMLInputElement;
    for (const el of [field, screen().getByLabelText("detalhe")]) expect(off(el)).toBe(true);
    for (const name of ["Enviar", "Pular"]) expect(off(screen().getByRole("button", { name }))).toBe(true);
    expect(field.value).toBe("escrito");
    expect(off(screen().getByRole("button", { name: "Ver" }))).toBe(false);
    rerender(card(false));
    expect(off(field)).toBe(false);
  });

  test("one button deciding a request turns off the others on it, whichever mutation each runs", async () => {
    // Three requests on one card, waiting on me in the inbox, where they are decided (ADR 0218).
    const state = seedState({
      notifications: [
        notification({
          id: "n-merge",
          kind: "approval",
          waiting: true,
          actors: [{ type: "agent", id: ADA_ID }],
          source: { approvalId: "ap-merge", channelId: ENG_ID },
        }),
      ],
    });
    const merge = state.approvals.find((a) => a.id === "ap-merge");
    if (!merge) throw new Error("the seed's merge request");
    const other = (id: string, tool: string, title: string, minutes: number) => ({
      ...merge,
      id,
      tool,
      title,
      detail: tool,
      createdAt: new Date(Date.parse(merge.createdAt) + minutes * 60_000).toISOString(),
    });
    state.approvals = [
      merge,
      other("ap-issue", "create_issue", "Create issue", 1),
      other("ap-comment", "add_issue_comment", "Add issue comment", 2),
    ];
    const api = createFakeApi(state);
    let finish = () => {};
    const approve = api.approvals.approve;
    api.approvals.approve = async (...args) => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return approve(...args);
    };
    await renderApp(`/org/${ORG_ID}/notifications?approval=ap-merge`, { api });
    await settle(4);
    const card = document.querySelector(".ib-read .rq") as HTMLElement;
    // Each request's own decision is in its details.
    for (const open of within(card).getAllByRole("button", { name: "Ver detalhes" })) {
      await act(async () => fireEvent.click(open));
      await settle(2);
    }
    // One request's own button approves it alone; "Approve all" over the card is another mutation.
    const all = () => within(card).getByRole("button", { name: "Aprovar tudo" });
    const others = () => [...card.querySelectorAll<HTMLElement>('.rq__item[data-status="pending"] [data-approve]')];
    expect(others()).toHaveLength(3);
    expect(off(all())).toBe(false);
    await act(async () => fireEvent.click(card.querySelector('[data-approve="ap-merge"]') as HTMLElement));
    await settle(2);
    expect(others().map((b) => b.getAttribute("data-approve"))).toEqual(["ap-issue", "ap-comment"]);
    expect(off(all())).toBe(true);
    for (const button of others()) expect(off(button)).toBe(true);
    await act(async () => finish());
    await settle(4);
    expect(off(all())).toBe(false);
  });

  const failing = (open: () => Promise<void>) => (
    <AddressBar url="https://a.test" host="a.test" grammar={{ name: "Lia" } as never} computer="Studio" onOpen={open} />
  );
  const typeAndSend = async (input: HTMLInputElement) => {
    input.focus();
    fireEvent.change(input, { target: { value: "b.test" } });
    await act(async () => fireEvent.submit(input.closest("form") as HTMLFormElement));
  };

  test("the address bar: refused, it opens up with the words typed and the focus back; opened, the bar lets go", async () => {
    let settleOpen: (fail: boolean) => void = () => {};
    const open = () =>
      new Promise<void>((resolve, reject) => {
        settleOpen = (fail) => (fail ? reject(new Error("no")) : resolve());
      });
    const { container } = render(failing(open));
    const input = container.querySelector("input") as HTMLInputElement;
    await typeAndSend(input);
    expect(off(input)).toBe(true);
    input.blur();
    await act(async () => settleOpen(true));
    await settle(1);
    expect(off(input)).toBe(false);
    expect(input.value).toBe("b.test");
    expect(document.activeElement === input).toBe(true);
    await act(async () => fireEvent.submit(input.closest("form") as HTMLFormElement));
    input.blur();
    await act(async () => settleOpen(false));
    await settle(1);
    expect(document.activeElement === input).toBe(false);
    expect(input.value).toBe("a.test");
  });

  test("the address bar: a computer without Google Chrome is named, with the link to get it", async () => {
    const { container } = render(
      failing(() => Promise.reject(new ApiError(409, "browser.chrome_missing", "Google Chrome isn't installed"))),
    );
    await typeAndSend(container.querySelector("input") as HTMLInputElement);
    await settle(1);
    const alert = container.querySelector("[role=alert]") as HTMLElement;
    expect(alert.textContent).not.toContain("actionFailed");
    expect(alert.querySelector("a")?.getAttribute("href")).toBe(CHROME_DOWNLOAD_URL);
  });
});
