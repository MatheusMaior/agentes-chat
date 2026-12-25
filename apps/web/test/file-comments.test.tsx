import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Actor, ApiClient, LiveSelection, Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { fileSaver } from "@/components/artifacts/ArtifactViewer";
import { objectUrls } from "@/lib/object-urls";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, fakeLiveOf, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * Comments on a picture (ADR 0208), in the viewer: "Comentários" with its count in its header and its open comments pinned on the
 * picture with who wrote them (their words on hover, the resolved ones hidden until asked for); the button opens the
 * file's conversation (ADR 0199) as the viewer's right column, and with it open a click marks a point and a drag an
 * area, which go in the composer as "Sobre o ponto N da imagem" and ride on the message; Resolver on a pinned comment
 * and who resolved it under it; a link to a comment and the line under a picture posted in a chat open the viewer
 * there. Videos and PDFs share all of this but their stages (a PDF's draws with pdf.js, kept out of these tests). A
 * live file a comment points to opens as the side panel over the viewer, and the viewer closes when the page changes
 * under it (ADR 0208 addendum of 2026-12-05).
 */

/** The zoom's stage: a size, as a browser lays it out (happy-dom doesn't). A 1200×800 picture fits it at 1000×666⅔. */
const STAGE = { w: 1000, h: 700 };
/** Where the fitted picture's box starts on the stage (centered: (700 − 666⅔) / 2). */
const TOP = 50 / 3;
const BOX_H = 2000 / 3;
/** A spot on the fitted picture, in fractions of it, as screen coordinates. */
const on = (x: number, y: number) => ({ clientX: x * STAGE.w, clientY: TOP + y * BOX_H });
const sized = (el: Element) => el.classList?.contains("izoom__stage");
const realRect = Element.prototype.getBoundingClientRect;
const realSize = ["clientWidth", "clientHeight"].map(
  (k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)] as const,
);
const realSave = fileSaver.save;
const realCreate = objectUrls.create;
const realRevoke = objectUrls.revoke;
let urls = 0;
beforeAll(() => {
  fileSaver.save = () => {};
  objectUrls.create = () => `blob:picture-${++urls}`;
  objectUrls.revoke = () => {};
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (!sized(this)) return realRect.call(this);
    const rect = { left: 0, top: 0, width: STAGE.w, height: STAGE.h, right: STAGE.w, bottom: STAGE.h, x: 0, y: 0 };
    return { ...rect, toJSON: () => rect } as DOMRect;
  };
  for (const [k, d] of realSize) {
    const size = k === "clientWidth" ? STAGE.w : STAGE.h;
    Object.defineProperty(HTMLElement.prototype, k, {
      configurable: true,
      get(this: HTMLElement) {
        return sized(this) ? size : (d?.get?.call(this) ?? 0);
      },
    });
  }
});
afterAll(() => {
  fileSaver.save = realSave;
  objectUrls.create = realCreate;
  objectUrls.revoke = realRevoke;
  Element.prototype.getBoundingClientRect = realRect;
  for (const [k, d] of realSize) if (d) Object.defineProperty(HTMLElement.prototype, k, d);
});
afterEach(() => {
  cleanup();
  // The conversation's width is kept in the browser: each test starts fresh.
  window.localStorage.clear();
});

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const panel = () => document.querySelector("aside.viewer-talk") as HTMLElement | null;
const pins = () => [...document.querySelectorAll<HTMLElement>(".izoom__overlay .mf-pins .mf-pin")];
const pinNames = () => pins().map((p) => p.getAttribute("aria-label"));
const png = (name: string) =>
  new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])], name, { type: "image/png" });

/** A comment in the picture's conversation: who wrote it, its words, where it points, and its `meta.resolved`. */
interface Comment {
  id: string;
  by: Actor;
  body: string;
  selection?: LiveSelection;
  resolved?: { by: Actor; at: string };
}

/**
 * A picture uploaded in #eng whose conversation the fake server already made (its root stands for the file), with
 * `comments` in it; the file says how many (`count`) and who wrote there, as the server's would.
 */
async function pictureWithTalk({
  comments = [],
  count = comments.length,
}: {
  comments?: Comment[];
  count?: number;
} = {}) {
  const state = seedState();
  const api = createFakeApi(state);
  const file = await api.artifacts.upload(ORG_ID, png("banner.png"), { channelId: ENG_ID });
  const channelId = `file-conversation-${file.id}`;
  const rootId = `file-root-${file.id}`;
  const at = (minutes: number) => new Date(Date.now() - (60 - minutes) * 60_000).toISOString();
  state.messages.push({
    id: rootId,
    channelId,
    threadId: null,
    author: { type: "person", id: "u-walter" },
    body: "banner.png",
    mentionedAgentIds: [],
    agentRunId: null,
    clientId: null,
    meta: { fileConversation: { artifactId: file.id, kind: "image", title: "banner.png" } },
    createdAt: at(0),
  });
  for (const [i, c] of comments.entries()) {
    const meta: Record<string, unknown> = {};
    if (c.selection) meta.liveRef = { artifactId: file.id, kind: "image", title: "banner.png", selection: c.selection };
    if (c.resolved) meta.resolved = c.resolved;
    state.messages.push({
      id: c.id,
      channelId,
      threadId: rootId,
      author: c.by,
      body: c.body,
      mentionedAgentIds: [],
      agentRunId: null,
      clientId: null,
      meta,
      createdAt: at(i + 1),
    } as Message);
  }
  // The file as the server sends it: its size read on upload, and its conversation once it has messages.
  const get = api.artifacts.get;
  api.artifacts.get = async (...args) => {
    const detail = await get(...args);
    if (detail.id !== file.id || detail.content.kind !== "file") return detail;
    return {
      ...detail,
      content: { ...detail.content, width: 1200, height: 800 },
      conversation:
        count > 0
          ? {
              channelId,
              rootId,
              count,
              lastAt: at(comments.length),
              participants: [
                ...new Map<string, Actor>(comments.map((c) => [`${c.by.type}:${c.by.id}`, c.by])).values(),
              ],
              working: false,
            }
          : null,
    };
  };
  return { api, state, file, channelId, rootId };
}

const point = (n: number, x: number, y: number): LiveSelection => ({ label: String(n), mark: { x, y }, version: 1 });
const area = (n: number, x: number, y: number, w: number, h: number): LiveSelection => ({
  label: String(n),
  mark: { x, y, w, h },
  version: 1,
});
const joao: Actor = { type: "person", id: "u-joao" };
const ada: Actor = { type: "agent", id: ADA_ID };
/** Two open comments and one Ada resolved. */
const THREE: Comment[] = [
  { id: "c-1", by: joao, body: "O título está cortado aqui.", selection: point(1, 0.2, 0.3) },
  { id: "c-2", by: ada, body: "Aumentei a margem do logo.", selection: area(2, 0.5, 0.1, 0.25, 0.2) },
  {
    id: "c-3",
    by: joao,
    body: "Cor do botão mais escura.",
    selection: point(3, 0.8, 0.8),
    resolved: { by: ada, at: new Date().toISOString() },
  },
];

/** The viewer's picture has loaded at its size: fitted, its box placed, the pins with it. */
async function load(dialog: HTMLElement) {
  const img = await waitFor(() => {
    const found = dialog.querySelector<HTMLImageElement>(".izoom__img");
    if (!found) throw new Error("no picture in the viewer yet");
    return found;
  });
  Object.defineProperty(img, "naturalWidth", { value: 1200 });
  Object.defineProperty(img, "naturalHeight", { value: 800 });
  await act(async () => fireEvent.load(img));
  await settle(2);
}

/** The Drive's link to the picture (`?artifact=`, and `&m=` at a comment): the viewer, its picture loaded. */
async function openViewer(api: ApiClient, fileId: string, search = "") {
  const app = await renderApp(`/org/${ORG_ID}/drive?artifact=${fileId}${search}`, { api });
  await settle(8);
  const dialog = screen().getByRole("dialog", { name: "banner.png" });
  await load(dialog);
  return { app, dialog };
}
const comments = (dialog: HTMLElement) =>
  within(dialog.querySelector(".ac-details__actions") as HTMLElement).getByRole("button", { name: /^Comentários/ });
const openComments = async (dialog: HTMLElement) => {
  // A picture opens with its comments already beside it (a wide window).
  if (comments(dialog).getAttribute("aria-pressed") !== "true") await click(comments(dialog));
  await settle(8);
  return await waitFor(() => {
    const open = panel();
    if (!open) throw new Error("the comments aren't open yet");
    return open;
  });
};
/** Comentários pressed again: the picture alone. */
const closeComments = async (dialog: HTMLElement) => {
  await waitFor(() => expect(comments(dialog).getAttribute("aria-pressed")).toBe("true"));
  await click(comments(dialog));
  await settle(4);
  expect(panel()).toBeNull();
};
const press = async (from: { clientX: number; clientY: number }, to = from) => {
  const stage = document.querySelector(".izoom__stage") as HTMLElement;
  const base = { pointerId: 1, pointerType: "mouse", button: 0, buttons: 1 };
  await act(async () => fireEvent.pointerDown(stage, { ...base, ...from }));
  if (to !== from) await act(async () => fireEvent.pointerMove(stage, { ...base, ...to }));
  await act(async () => fireEvent.pointerUp(stage, { ...base, ...to, buttons: 0 }));
  await settle(8);
};

describe("a picture's comments in the viewer", () => {
  test("Comentários with its count in its header and its open comments pinned with who wrote them, their words on hover", async () => {
    const { api, file } = await pictureWithTalk({ comments: THREE });
    const { dialog } = await openViewer(api, file.id);
    const actions = within(dialog.querySelector(".ac-details__actions") as HTMLElement);
    // One button for them, its icon and the count (its name is its label): no Comentar and Conversa beside it.
    expect(comments(dialog).getAttribute("aria-label")).toBe("Comentários");
    expect(comments(dialog).textContent).toBe("3");
    expect(actions.queryByRole("button", { name: "Comentar" })).toBeNull();
    expect(actions.queryByRole("button", { name: /^Conversa/ })).toBeNull();
    // It has comments: they open beside it; Comentários closes them.
    await waitFor(() => expect(panel()).toBeTruthy());
    await closeComments(dialog);
    expect(comments(dialog).getAttribute("aria-pressed")).toBe("false");
    // Its open comments, numbered oldest first with who wrote them; the resolved one is gone.
    await waitFor(() => expect(pinNames()).toEqual(["Comentário 1 de João", "Comentário 2 de Ada"]));
    expect(pins().map((p) => p.querySelector(".mf-pin__n")?.textContent)).toEqual(["1", "2"]);
    // A point's pin stands on it; an area's on its top right corner.
    expect([pins()[0]?.style.left, pins()[0]?.style.top]).toEqual(["20%", "30%"]);
    expect([pins()[1]?.style.left, pins()[1]?.style.top]).toEqual(["75%", "10%"]);
    // Closed, the words show on hover, with where a click goes.
    const first = pins()[0] as HTMLElement;
    expect(first.getAttribute("title")).toBeNull();
    await act(async () => fireEvent.pointerEnter(first));
    const peek = dialog.querySelector(".mf-peek")?.textContent;
    expect(peek).toContain("O título está cortado aqui.");
    expect(peek).toContain("Clique para abrir na conversa");
  });

  test("Comentários opens the conversation beside it; a click marks a point and the message carries it", async () => {
    const { api, state, file } = await pictureWithTalk({ comments: THREE });
    const { dialog } = await openViewer(api, file.id);
    const talk = await openComments(dialog);
    expect(comments(dialog).getAttribute("aria-pressed")).toBe("true");
    expect(dialog.querySelector(".artifact-viewer--talk")).toBeTruthy();
    // Its own header is the viewer's: none inside the column. Its left edge sizes it.
    expect(talk.querySelector(".thread-head")).toBeNull();
    expect(within(dialog).getByRole("separator", { name: "Largura da conversa" })).toBeTruthy();
    // The bar says what a click does now.
    expect(dialog.querySelector(".izoom__hint")?.textContent).toBe(
      "Clique para marcar um ponto ou arraste para marcar uma área",
    );
    // A press and its release a quarter of the way into the picture.
    await press(on(0.25, 0.25));
    // The draft's pin takes the next number, with my face.
    const draft = document.querySelector<HTMLElement>(".mf-pin--draft");
    expect(draft?.querySelector(".mf-pin__n")?.textContent).toBe("4");
    expect([draft?.style.left, draft?.style.top]).toEqual(["25%", "25%"]);
    const quote = await waitFor(() => talk.querySelector(".lf-quote") as HTMLElement);
    expect(quote.textContent).toBe("Sobre o ponto 4 da imagem");
    const composer = within(talk).getByRole("combobox", {
      name: "Escrever sobre a imagem · use @ para chamar um agente",
    });
    await type(composer, "Esse ícone está borrado");
    await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
    await settle(8);
    const post = await waitFor(() => {
      const found = state.calls.filter((c) => c.method === "chat.post").at(-1);
      if (!found) throw new Error("not posted yet");
      return found;
    });
    expect((post.args[2] as { liveRef?: unknown }).liveRef).toEqual({
      artifactId: file.id,
      selection: { label: "4", mark: { x: 0.25, y: 0.25 }, version: 1 },
    });
    // Sent: the quote and the draft's pin go.
    expect(document.querySelector(".lf-quote")).toBeNull();
    expect(document.querySelector(".mf-pin--draft")).toBeNull();
  });

  test("a drag marks an area; × on the quote drops it, and closing the comments too", async () => {
    const { api, file } = await pictureWithTalk({ comments: THREE });
    const { dialog } = await openViewer(api, file.id);
    const talk = await openComments(dialog);
    await press(on(0.1, 0.1), on(0.6, 0.4));
    const quote = await waitFor(() => talk.querySelector(".lf-quote") as HTMLElement);
    expect(quote.textContent).toBe("Sobre a área 4 da imagem");
    expect(document.querySelector<HTMLElement>(".mf-area--draft")?.style.width).toBe("50%");
    await click(within(talk).getByRole("button", { name: "Não mandar a seleção" }));
    await settle(2);
    expect(document.querySelector(".lf-quote")).toBeNull();
    expect(document.querySelector(".mf-area--draft")).toBeNull();
    // Another, then Comentários closes them: it goes with them, and a click zooms again.
    await press(on(0.5, 0.5));
    await waitFor(() => expect(document.querySelector(".mf-pin--draft")).toBeTruthy());
    await click(comments(dialog));
    await settle(4);
    expect(panel()).toBeNull();
    expect(document.querySelector(".mf-pin--draft")).toBeNull();
    expect(dialog.querySelector(".izoom__hint")?.textContent).not.toContain("marcar");
  });

  test("Marcar off: a click no longer marks with the comments open; on again, it does", async () => {
    const { api, file } = await pictureWithTalk({ comments: THREE });
    const { dialog } = await openViewer(api, file.id);
    await openComments(dialog);
    const mark = within(dialog).getByRole("button", { name: "Marcar" });
    expect(mark.getAttribute("aria-pressed")).toBe("true");
    await click(mark);
    expect(within(dialog).getByRole("button", { name: "Marcar" }).getAttribute("aria-pressed")).toBe("false");
    expect(dialog.querySelector(".izoom__hint")?.textContent).not.toContain("marcar");
    await press(on(0.25, 0.25));
    expect(document.querySelector(".mf-pin--draft")).toBeNull();
    expect(document.querySelector(".lf-quote")).toBeNull();
    expect(panel()).toBeTruthy();
    await click(within(dialog).getByRole("button", { name: "Marcar" }));
    await press(on(0.5, 0.5));
    await waitFor(() => expect(document.querySelector(".mf-pin--draft")).toBeTruthy());
  });

  test("the resolved ones come back faded with 1 resolvido, and go again", async () => {
    const { api, file } = await pictureWithTalk({ comments: THREE });
    const { dialog } = await openViewer(api, file.id);
    await closeComments(dialog);
    await waitFor(() => expect(pins()).toHaveLength(2));
    const show = within(dialog).getByRole("button", { name: "1 resolvido" });
    expect(show.getAttribute("aria-pressed")).toBe("false");
    expect(show.getAttribute("title")).toBe("Mostrar os resolvidos");
    await click(show);
    await settle(2);
    expect(pinNames()).toEqual(["Comentário 1 de João", "Comentário 2 de Ada", "Comentário 3 de João"]);
    expect(pins().map((p) => p.classList.contains("mf-pin--faded"))).toEqual([false, false, true]);
    await click(show);
    await settle(2);
    expect(pins()).toHaveLength(2);
  });

  test("a pin opens the comments at its message, its area outlined", async () => {
    const { api, file } = await pictureWithTalk({ comments: THREE });
    const { dialog } = await openViewer(api, file.id);
    await closeComments(dialog);
    await waitFor(() => expect(pins()).toHaveLength(2));
    await click(pins()[1] as HTMLElement);
    await settle(8);
    await waitFor(() => expect(panel()).toBeTruthy());
    expect(comments(dialog).getAttribute("aria-pressed")).toBe("true");
    expect(pins()[1]?.classList.contains("mf-pin--on")).toBe(true);
    expect(document.querySelector<HTMLElement>(".mf-pins .mf-area")?.style.width).toBe("25%");
  });

  test("a link to a comment opens the viewer there, the old page's address too", async () => {
    const { api, file } = await pictureWithTalk({ comments: THREE });
    const { app, dialog } = await openViewer(api, file.id, "&m=c-2");
    await waitFor(() => expect(panel()).toBeTruthy());
    expect(comments(dialog).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(pins()[1]?.classList.contains("mf-pin--on")).toBe(true));
    app.unmount();
    cleanup();
    // The file's own page was a picture's page: its address goes to the Drive's viewer, at the comment.
    const again = await renderApp(`/org/${ORG_ID}/drive/${file.id}?m=c-1`, { api });
    await settle(10);
    await waitFor(() => expect(again.router.state.location.pathname).toBe(`/org/${ORG_ID}/drive`));
    expect(again.router.state.location.search).toMatchObject({ artifact: file.id, m: "c-1" });
    await waitFor(() => expect(screen().getByRole("dialog", { name: "banner.png" })).toBeTruthy());
    await waitFor(() => expect(panel()).toBeTruthy());
  });

  test("one with no comments opens with them too: who can be called, and a field that starts its conversation", async () => {
    const { api, state, file } = await pictureWithTalk({ comments: [] });
    const { dialog } = await openViewer(api, file.id);
    expect(comments(dialog).getAttribute("aria-pressed")).toBe("true");
    expect(comments(dialog).textContent).toBe("");
    const talk = await waitFor(() => {
      const open = panel();
      if (!open) throw new Error("the comments aren't open yet");
      return open;
    });
    expect(talk.querySelector(".viewer-talk__none-title")?.textContent).toBe("Nenhum comentário ainda");
    // The agents' faces are the line's picture (hidden from screen readers); the line names them.
    expect(talk.querySelector(".viewer-talk__faces")?.getAttribute("aria-hidden")).toBe("true");
    const faces = [...talk.querySelectorAll(".viewer-talk__face-name")].map((n) => n.textContent ?? "");
    expect(faces.length).toBeGreaterThan(0);
    const line = talk.querySelector(".viewer-talk__none-text")?.textContent ?? "";
    expect(line).toMatch(/^Comente na imagem ou chame .+ com @ para revisar\.$/);
    for (const name of faces.slice(0, 2)) expect(line).toContain(name);
    // Nothing is made until the first comment: the field looks like the composer, and a press makes the conversation
    // and puts the cursor in its real one.
    expect(state.calls.some((c) => c.method === "artifacts.conversation")).toBe(false);
    await click(within(talk).getByRole("button", { name: "Escrever sobre a imagem…" }));
    await settle(8);
    expect(state.calls.some((c) => c.method === "artifacts.conversation")).toBe(true);
    await waitFor(() =>
      expect(
        within(talk).getByRole("combobox", { name: "Escrever sobre a imagem · use @ para chamar um agente" }),
      ).toBeTruthy(),
    );
    expect(talk.querySelector(".viewer-talk__none")).toBeNull();
  });

  test("a file that isn't a picture, a video or a PDF has no Comentários", async () => {
    const api = createFakeApi(seedState());
    const zip = await api.artifacts.upload(ORG_ID, new File([new Uint8Array([80, 75, 3, 4])], "notas.zip"));
    await renderApp(`/org/${ORG_ID}/drive?artifact=${zip.id}`, { api });
    await settle(8);
    const dialog = within(screen().getByRole("dialog", { name: "notas.zip" }));
    expect(dialog.queryByRole("button", { name: /^Comentários/ })).toBeNull();
    expect(dialog.queryByRole("button", { name: "Comentar" })).toBeNull();
  });
});

describe("the right-click menu over the viewer", () => {
  test("Copiar link da mensagem on a comment copies it and leaves the viewer open", async () => {
    const copied: string[] = [];
    const clipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (s: string) => void copied.push(s) },
    });
    try {
      const { api, file } = await pictureWithTalk({ comments: THREE });
      const { dialog } = await openViewer(api, file.id);
      const talk = await openComments(dialog);
      const comment = await waitFor(() => {
        const found = within(talk)
          .getAllByRole("article")
          .find((a) => a.textContent?.includes("O título está cortado aqui."));
        if (!found) throw new Error("no comment yet");
        return found;
      });
      await act(async () => fireEvent.contextMenu(comment, { clientX: 40, clientY: 60 }));
      await settle(2);
      const item = within(screen().getByRole("menu", { name: "Ações" })).getByRole("menuitem", {
        name: "Copiar link da mensagem",
      });
      // Radix closes a modal on the press, before the click: the menu is drawn outside the dialog's tree.
      await act(async () => fireEvent.pointerDown(item, { button: 0, pointerType: "mouse" }));
      await click(item);
      await settle(4);
      expect(copied).toHaveLength(1);
      expect(screen().getByRole("dialog", { name: "banner.png" })).toBeTruthy();
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
    }
  });
});

describe("Resolver in a picture's comments", () => {
  test("a pinned comment has Resolver; resolved, it says who and when, and Reabrir puts it back", async () => {
    const list: Comment[] = [
      ...THREE,
      // About the picture, with no place in it: nothing to resolve.
      { id: "c-plain", by: joao, body: "Ficou ótima.", selection: { label: "banner.png" } },
    ];
    const { api, state, file } = await pictureWithTalk({ comments: list });
    const { dialog } = await openViewer(api, file.id);
    const talk = await openComments(dialog);
    const row = async (id: string) =>
      within(
        await waitFor(() => {
          const el = talk.querySelector<HTMLElement>(`article[data-message-id="${id}"]`);
          if (!el) throw new Error(`no message ${id} yet`);
          return el;
        }),
      );
    const first = await row("c-1");
    const resolve = first.getByRole("button", { name: "Resolver" });
    expect(resolve.getAttribute("aria-pressed")).toBe("false");
    expect(first.queryByText(/^Resolvido por/)).toBeNull();
    // The comment that was resolved says by whom; Ada's own comment has Resolver on her bar too.
    expect((await row("c-3")).getByText(/^Resolvido por Ada · \d{1,2}:\d{2}/)).toBeTruthy();
    expect((await row("c-3")).getByRole("button", { name: "Reabrir" }).getAttribute("aria-pressed")).toBe("true");
    expect((await row("c-2")).getByRole("button", { name: "Resolver" })).toBeTruthy();
    expect((await row("c-plain")).queryByRole("button", { name: "Resolver" })).toBeNull();

    await click(resolve);
    await settle(6);
    expect(state.calls.find((c) => c.method === "live.resolveComment")?.args).toEqual([ORG_ID, "c-1", true]);
    await waitFor(() => expect(first.getByText(/^Resolvido por Walter · \d{1,2}:\d{2}/)).toBeTruthy());
    expect(first.getByRole("button", { name: "Reabrir" }).getAttribute("aria-pressed")).toBe("true");
    // Its pin leaves the picture.
    await waitFor(() => expect(pinNames()).toEqual(["Comentário 2 de Ada"]));

    await click(first.getByRole("button", { name: "Reabrir" }));
    await settle(6);
    expect(state.calls.filter((c) => c.method === "live.resolveComment").at(-1)?.args).toEqual([ORG_ID, "c-1", false]);
    await waitFor(() => expect(first.queryByText(/^Resolvido por/)).toBeNull());
    expect(pinNames()).toEqual(["Comentário 1 de João", "Comentário 2 de Ada"]);
  });

  test("a message about part of the picture has its line; a click opens its pin", async () => {
    const { api, file } = await pictureWithTalk({ comments: THREE });
    const { dialog } = await openViewer(api, file.id);
    const talk = await openComments(dialog);
    const line = await waitFor(() =>
      within(talk).getByRole("button", { name: "Mostrar Área 2 (na imagem) no arquivo" }),
    );
    expect(line.querySelector(".msg-quote__who")?.textContent).toBe("Área 2");
    await click(line);
    await settle(2);
    expect(pins()[1]?.classList.contains("mf-pin--on")).toBe(true);
  });
});

describe("a live file a comment points to", () => {
  test("it opens as the side panel over the viewer, the address kept; Esc shows the picture again", async () => {
    const made = await pictureWithTalk({ comments: THREE.slice(0, 1) });
    const live = fakeLiveOf.get(made.api);
    if (!live) throw new Error("the fake API has no live fake");
    const doc = await live.addFile(ORG_ID, { kind: "document", title: "Plano", channelId: ENG_ID });
    made.state.messages.push({
      id: "c-doc",
      channelId: made.channelId,
      threadId: made.rootId,
      author: ada,
      body: "O roteiro novo está no plano.",
      mentionedAgentIds: [],
      agentRunId: null,
      clientId: null,
      meta: { artifacts: [{ id: doc.id, version: 1 }] },
      createdAt: new Date().toISOString(),
    } as Message);
    const { app, dialog } = await openViewer(made.api, made.file.id);
    const talk = await openComments(dialog);
    await click(await waitFor(() => within(talk).getByRole("button", { name: "Abrir Plano" })));
    await live.server.settle();
    await settle(8);
    // Inside the viewer's dialog (its focus and clicks), never a page of its own under it: the address stays.
    const sheet = await waitFor(() => {
      const found = dialog.querySelector<HTMLElement>(".thread-panel:not([data-leaving])");
      if (!found?.querySelector(".lf-top")) throw new Error("the file isn't open over the viewer yet");
      return found;
    });
    expect(app.router.state.location.pathname).toBe(`/org/${ORG_ID}/drive`);
    expect(app.router.state.location.search).not.toHaveProperty("file");
    expect(screen().getByRole("dialog", { name: "banner.png" })).toBe(dialog);
    // Esc closes the file alone: the picture and its comments are there as they were.
    await act(async () => fireEvent.keyDown(sheet, { key: "Escape" }));
    await settle(4);
    expect(dialog.querySelector(".thread-panel:not([data-leaving])")).toBeNull();
    expect(screen().getByRole("dialog", { name: "banner.png" })).toBe(dialog);
    expect(panel()).toBeTruthy();
  });
});

describe("a picture posted in a chat", () => {
  async function postedIn(
    list: Comment[],
    count = list.length,
    options: { by?: Actor; also?: boolean; thread?: boolean } = {},
  ) {
    const made = await pictureWithTalk({ comments: list, count });
    const other = options.also
      ? await made.api.artifacts.upload(ORG_ID, new File(["x"], "notas.zip", { type: "application/zip" }), {
          channelId: ENG_ID,
        })
      : null;
    const by = options.by ?? { type: "agent", id: ATLAS_ID };
    made.state.messages.push({
      id: "m-picture",
      channelId: ENG_ID,
      threadId: null,
      author: by,
      body: "A arte nova do banner.",
      mentionedAgentIds: [],
      agentRunId: by.type === "agent" ? "r-picture" : null,
      meta: {
        artifacts: [{ id: made.file.id, version: 1 }, ...(other ? [{ id: other.id, version: 1 }] : [])],
      },
      createdAt: new Date(Date.now() - 120_000).toISOString(),
    });
    if (options.thread) {
      // An older thread under it, opened with "Responder" before its talk moved to the comments.
      made.state.messages.push({
        id: "m-picture-reply",
        channelId: ENG_ID,
        threadId: "m-picture",
        author: joao,
        body: "Ficou ótimo.",
        mentionedAgentIds: [],
        agentRunId: null,
        meta: {},
        createdAt: new Date(Date.now() - 60_000).toISOString(),
      } as Message);
      await made.state.openThread?.(ORG_ID, "m-picture", new Date(Date.now() - 60_000).toISOString());
    }
    const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: made.api });
    await settle(10);
    return { ...made, app };
  }
  const row = () => document.querySelector(`article[data-message-id="m-picture"]`) as HTMLElement;

  test("once it has comments: who commented and 3 comentários na imagem; a press opens them in the viewer", async () => {
    const { app } = await postedIn(THREE);
    const line = await waitFor(() => row().querySelector(".mf-chatline") as HTMLElement);
    expect(line.querySelector("b")?.textContent).toBe("3 comentários na imagem");
    expect(line.classList.contains("thread-line")).toBe(true);
    await click(line);
    await settle(8);
    // The chat stays; the viewer opens over it with the comments open.
    expect(app.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    expect(screen().getByRole("dialog", { name: "banner.png" })).toBeTruthy();
    await waitFor(() => expect(panel()).toBeTruthy());
  });

  test("its comments are its one talk: the line of a thread under it doesn't show", async () => {
    await postedIn(THREE, 3, { thread: true });
    await waitFor(() => expect(row().querySelector(".mf-chatline")).toBeTruthy());
    expect(row().querySelectorAll(".thread-line")).toHaveLength(1);
    cleanup();
    // With another file beside it the message has its own thread, and its line.
    await postedIn(THREE, 3, { thread: true, also: true });
    await waitFor(() => expect(row().querySelector(".thread-line:not(.mf-chatline)")).toBeTruthy());
  });

  test("Responder opens the picture with its comments, not a thread", async () => {
    const { app, state } = await postedIn([], 0, { by: joao });
    await act(async () => fireEvent.mouseEnter(row()));
    await click(within(within(row()).getByRole("toolbar")).getByRole("button", { name: "Responder" }));
    await settle(8);
    expect(app.router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    expect(screen().getByRole("dialog", { name: "banner.png" })).toBeTruthy();
    await waitFor(() => expect(panel()).toBeTruthy());
    expect(screen().queryByRole("complementary", { name: "Thread" })).toBeNull();
    expect(state.messages.some((m) => m.threadId === "m-picture")).toBe(false);
  });

  test("the viewer closes when the page changes under it", async () => {
    const { app } = await postedIn(THREE);
    await click(await waitFor(() => row().querySelector(".mf-chatline") as HTMLElement));
    await settle(8);
    expect(screen().getByRole("dialog", { name: "banner.png" })).toBeTruthy();
    await act(async () => {
      await app.router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: GENERAL_ID } });
    });
    await settle(8);
    expect(screen().queryByRole("dialog", { name: "banner.png" })).toBeNull();
  });

  test("one comment is said in the singular; none, no line", async () => {
    await postedIn(THREE.slice(0, 1));
    const line = await waitFor(() => row().querySelector(".mf-chatline") as HTMLElement);
    expect(line.querySelector("b")?.textContent).toBe("1 comentário na imagem");
    cleanup();
    await postedIn([]);
    await waitFor(() => expect(row()).toBeTruthy());
    expect(row().querySelector(".mf-chatline")).toBeNull();
  });
});

describe("a page's comments in the viewer", () => {
  const SOURCE = '<main><section id="planos"><h2>Planos</h2><p>Ouro: R$ 90</p></section></main>';

  /** An HTML file uploaded in #eng with its conversation made, `comments` in it, as `pictureWithTalk` does. */
  async function pageWithTalk(comments: Comment[]) {
    const state = seedState();
    const api = createFakeApi(state);
    const file = await api.artifacts.upload(ORG_ID, new File([SOURCE], "planos.html", { type: "text/html" }), {
      channelId: ENG_ID,
    });
    const channelId = `file-conversation-${file.id}`;
    const rootId = `file-root-${file.id}`;
    const at = (minutes: number) => new Date(Date.now() - (60 - minutes) * 60_000).toISOString();
    state.messages.push({
      id: rootId,
      channelId,
      threadId: null,
      author: { type: "person", id: "u-walter" },
      body: "planos.html",
      mentionedAgentIds: [],
      agentRunId: null,
      clientId: null,
      meta: { fileConversation: { artifactId: file.id, kind: "page", title: "planos.html" } },
      createdAt: at(0),
    });
    for (const [i, c] of comments.entries()) {
      state.messages.push({
        id: c.id,
        channelId,
        threadId: rootId,
        author: c.by,
        body: c.body,
        mentionedAgentIds: [],
        agentRunId: null,
        clientId: null,
        meta: c.selection
          ? { liveRef: { artifactId: file.id, kind: "page", title: "planos.html", selection: c.selection } }
          : {},
        createdAt: at(i + 1),
      } as Message);
    }
    const get = api.artifacts.get;
    api.artifacts.get = async (...args) => {
      const detail = await get(...args);
      if (detail.id !== file.id) return detail;
      return {
        ...detail,
        conversation: comments.length
          ? {
              channelId,
              rootId,
              count: comments.length,
              lastAt: at(comments.length),
              participants: [comments[0]?.by ?? joao],
              working: false,
            }
          : null,
      };
    };
    return { api, state, file };
  }

  /** The page's frame says something, as its script does over `postMessage`. */
  const fromPage = (frame: HTMLIFrameElement, data: Record<string, unknown>) =>
    act(async () => {
      window.dispatchEvent(new MessageEvent("message", { data, source: frame.contentWindow }));
    });

  async function openPage(api: ApiClient, fileId: string) {
    await renderApp(`/org/${ORG_ID}/drive?artifact=${fileId}`, { api });
    await settle(8);
    const dialog = screen().getByRole("dialog", { name: "planos.html" });
    const frame = await waitFor(() => {
      const found = dialog.querySelector<HTMLIFrameElement>(".mf-pagebox iframe.artifact-html");
      if (!found) throw new Error("no page in the viewer yet");
      return found;
    });
    return { dialog, frame };
  }

  test("a comment's pin stands on its element's box, as the page says where it is", async () => {
    const { api, file } = await pageWithTalk([
      {
        id: "c-1",
        by: joao,
        body: "Esse preço mudou.",
        selection: { label: "1", element: "#planos > p", text: "Ouro: R$ 90", version: 1 },
      },
    ]);
    const { dialog, frame } = await openPage(api, file.id);
    // Still isolated: never allow-same-origin, never inlined.
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(document.getElementById("planos")).toBeNull();
    expect(comments(dialog).textContent).toBe("1");
    // What the viewer tells the page: the elements to follow once it is ready, and one to scroll to.
    const told: Record<string, unknown>[] = [];
    // The test's DOM loads no page in a frame: a window of its own stands for the page's.
    Object.defineProperty(frame, "contentWindow", {
      configurable: true,
      value: { postMessage: (m: Record<string, unknown>) => told.push(m) },
    });
    // Where the element is in the frame's view (1000 × 700): the pin on its box's top right corner.
    await fromPage(frame, { agentesHtml: "ready" });
    await settle(2);
    expect(told).toContainEqual({ agentesMark: "track", list: [{ id: "c-1", element: "#planos > p" }] });
    await fromPage(frame, { agentesHtml: "rects", rects: { "c-1": [100, 70, 300, 40] }, hover: null, w: 1000, h: 700 });
    await settle(4);
    const pin = await waitFor(() => {
      const found = dialog.querySelector<HTMLElement>(".mf-pagebox .mf-pin");
      if (!found) throw new Error("no pin yet");
      return found;
    });
    expect(pin.getAttribute("aria-label")).toBe("Comentário 1 de João");
    expect([pin.style.left, pin.style.top]).toEqual(["40%", "10%"]);
    // Pressed, the page scrolls to its element.
    await click(pin);
    await settle(2);
    expect(told).toContainEqual({ agentesMark: "reveal", element: "#planos > p" });
    // Scrolled out of sight, or gone from the page: no pin.
    await fromPage(frame, {
      agentesHtml: "rects",
      rects: { "c-1": [100, -90, 300, 40] },
      hover: null,
      w: 1000,
      h: 700,
    });
    await settle(2);
    expect(dialog.querySelector(".mf-pagebox .mf-pin")).toBeNull();
    // Whatever else the page sends is not ours to read.
    await fromPage(frame, { agentesHtml: "rects", rects: { "c-1": ["x", 1, 2, 3] }, w: 1000, h: 700 });
    expect(dialog.querySelector(".mf-pagebox .mf-pin")).toBeNull();
  });

  test("a reply in its comments that carries the page draws no card of it: the page is open beside them", async () => {
    const { api, state, file } = await pageWithTalk([{ id: "c-version", by: ada, body: "Mudei o preço do Ouro." }]);
    const reply0 = state.messages.find((m) => m.id === "c-version");
    if (reply0) reply0.meta = { artifacts: [{ id: file.id, version: 1 }] };
    const { dialog } = await openPage(api, file.id);
    const talk = await openComments(dialog);
    const reply = await waitFor(() => {
      const found = within(talk)
        .getAllByRole("article")
        .find((a) => a.textContent?.includes("Mudei o preço do Ouro."));
      if (!found) throw new Error("no reply yet");
      return found;
    });
    expect(reply.querySelector(".artifact-cards, .mf-chatline")).toBeNull();
  });

  test("with the comments open a click on the page marks its element, and the message carries it", async () => {
    const { api, state, file } = await pageWithTalk([]);
    const { dialog, frame } = await openPage(api, file.id);
    const talk = await openComments(dialog);
    // No standing hint over the page: Marcar's tip says what a click does.
    expect(dialog.querySelector(".izoom__hint")).toBeNull();
    await fromPage(frame, { agentesHtml: "ready" });
    await fromPage(frame, {
      agentesHtml: "marked",
      element: "#planos > h2",
      text: "Planos",
      snippet: "<h2>Planos</h2>",
    });
    await settle(8);
    const quote = await waitFor(() => talk.querySelector(".lf-quote") as HTMLElement);
    expect(quote.textContent).toBe("Sobre o elemento 1 da página");
    // The draft's pin follows its element too.
    await fromPage(frame, { agentesHtml: "rects", rects: { draft: [0, 140, 500, 70] }, hover: null, w: 1000, h: 700 });
    await settle(2);
    const draft = dialog.querySelector<HTMLElement>(".mf-pin--draft");
    expect([draft?.style.left, draft?.style.top]).toEqual(["50%", "20%"]);
    const composer = within(talk).getByRole("combobox", {
      name: "Escrever sobre a página · use @ para chamar um agente",
    });
    await type(composer, "Título maior aqui");
    await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
    await settle(8);
    const post = await waitFor(() => {
      const found = state.calls.filter((c) => c.method === "chat.post").at(-1);
      if (!found) throw new Error("not posted yet");
      return found;
    });
    expect((post.args[2] as { liveRef?: unknown }).liveRef).toEqual({
      artifactId: file.id,
      selection: { label: "1", element: "#planos > h2", text: "Planos", snippet: "<h2>Planos</h2>", version: 1 },
    });
  });
});
