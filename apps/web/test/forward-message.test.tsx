import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, type FakeState, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const row = (id: string) => document.querySelector(`article[data-message-id="${id}"]`) as HTMLElement;

/** The forward dialog of João's message in #eng, from its right click. */
async function openForward(api: ReturnType<typeof createFakeApi>, id = "m-1") {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  await act(async () => fireEvent.contextMenu(row(id), { clientX: 40, clientY: 60 }));
  await settle(2);
  await click(screen().getByRole("menuitem", { name: "Encaminhar" }));
  await settle(4);
  return screen().getByRole("dialog", { name: "Encaminhar mensagem" });
}
const pick = async (dialog: HTMLElement, name: RegExp) => click(within(dialog).getByRole("checkbox", { name }));
const send = async (dialog: HTMLElement) => {
  await click(within(dialog).getByRole("button", { name: "Encaminhar" }));
  await settle(6);
};
const posts = (state: FakeState) =>
  state.calls.filter((c) => c.method === "chat.post").map((c) => c.args as [string, string, Record<string, unknown>]);

const message = (id: string, fields: Partial<Message>): Message =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "person", id: "u-walter" },
    body: "",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    ...fields,
  }) as Message;
const forwarded = (body: string) => ({
  messageId: "m-away",
  author: { type: "agent", id: ADA_ID },
  authorName: "Ada",
  body,
  createdAt: new Date(NOW.getTime() - 3_600_000).toISOString(),
});

describe("forwarding a message", () => {
  test("goes to every conversation picked, with the comment, never offering the one it is in", async () => {
    const state = seedState();
    const dialog = await openForward(createFakeApi(state));
    expect(within(dialog).queryByRole("checkbox", { name: /^eng$/ })).toBeNull();
    expect((within(dialog).getByRole("button", { name: "Encaminhar" }) as HTMLButtonElement).disabled).toBe(true);
    await pick(dialog, /^general/);
    await pick(dialog, /^Ada/);
    await act(async () =>
      fireEvent.change(within(dialog).getByRole("textbox", { name: "Escreva um comentário" }), {
        target: { value: "Olha isso" },
      }),
    );
    await send(dialog);
    expect(posts(state).map(([, , input]) => [input.forward, input.body])).toEqual([
      ["m-1", "Olha isso"],
      ["m-1", "Olha isso"],
    ]);
    expect(new Set(posts(state).map(([, channel]) => channel)).size).toBe(2);
    expect(screen().queryByRole("dialog", { name: "Encaminhar mensagem" })).toBeNull();
    expect(document.body.textContent).toContain("Encaminhada para #general e Ada");
  });

  test("the ones it couldn't reach stay checked, and trying again sends to them alone", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const post = api.chat.post;
    let closed: string | null = null;
    api.chat.post = async (org, channel, input) => {
      if (closed === null) closed = channel;
      if (closed === channel) throw new ApiError(403, "forbidden", "No");
      return post(org, channel, input);
    };
    const dialog = await openForward(api);
    await pick(dialog, /^general/);
    await pick(dialog, /^Ada/);
    await send(dialog);
    expect(document.body.textContent).toContain("Não foi para #general.");
    expect(
      within(dialog)
        .getByRole("checkbox", { name: /^general/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(dialog).getByRole("checkbox", { name: /^Ada/ }).getAttribute("aria-checked")).toBe("false");
    closed = "";
    await send(dialog);
    const sent = posts(state).map(([, channel]) => channel);
    expect(sent.length).toBe(2);
    expect(new Set(sent).size).toBe(2);
    expect(screen().queryByRole("dialog", { name: "Encaminhar mensagem" })).toBeNull();
  });

  test("a confidential message isn't offered to forward", async () => {
    const state = seedState();
    state.messages.push(message("m-secret", { body: "O salário novo", meta: { confidential: true } }));
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await act(async () => fireEvent.contextMenu(row("m-secret"), { clientX: 40, clientY: 60 }));
    await settle(2);
    expect(screen().getByRole("menuitem", { name: "Responder" })).toBeTruthy();
    expect(screen().queryByRole("menuitem", { name: "Encaminhar" })).toBeNull();
  });
});

describe("a forwarded message in the conversation", () => {
  test("shows whose words they are under the sender's own, once", async () => {
    const state = seedState();
    state.messages.push(
      message("m-with", { body: "Olha o que a Ada achou", meta: { forwarded: forwarded("O 401 é do relógio.") } }),
      message("m-alone", { meta: { forwarded: forwarded("O deploy das 9h está parado.") } }),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const text = row("m-with").textContent ?? "";
    expect(text.indexOf("Olha o que a Ada achou")).toBeLessThan(text.indexOf("Encaminhada de"));
    expect(text.indexOf("Encaminhada de")).toBeLessThan(text.indexOf("O 401 é do relógio."));
    const alone = row("m-alone").textContent ?? "";
    expect(alone).toContain("Encaminhada de Ada");
    expect(alone.split("O deploy das 9h está parado.").length).toBe(2);
  });

  test("a file with no words still says whose it was", async () => {
    const state = seedState();
    state.messages.push(
      message("m-file", {
        meta: {
          forwarded: forwarded(""),
          artifacts: [{ id: "a-file", version: 1, name: "brief.pdf", contentType: "application/pdf", size: 1 }],
        },
      }),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    expect(row("m-file").textContent).toContain("Encaminhada de Ada");
  });
});
