import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { domWindow, setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { MessageBody } from "@/chat/MessageBody";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const open = async (state = seedState()) => {
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(5);
  await act(async () => r.sockets.last().open());
  await settle(2);
  const ev = (event: Record<string, unknown>) =>
    act(async () =>
      r.sockets.last().push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }),
    );
  return { ...r, ev, state };
};

describe("a reply shows whole, once", () => {
  test("its blocks are siblings in one wrapper, drawn once", () => {
    const view = render(<MessageBody body={"Primeiro parágrafo.\n\nSegundo parágrafo.\n\nTerceiro."} />);
    const wrappers = view.container.querySelectorAll(".md");
    expect(wrappers).toHaveLength(1);
    const wrapper = wrappers[0] as HTMLElement;
    expect(wrapper.classList.contains("md--message")).toBe(true);
    expect([...wrapper.children].map((c) => c.tagName)).toEqual(["P", "P", "P"]);
  });

  test("while it works nothing of its words shows; its message brings them, once", async () => {
    const { ev } = await open();
    const ids = { threadId: null, runId: "r-live", agentId: ADA_ID };
    const body = "O cache do relatório expirou.\n\nVou refazer a consulta";
    await ev({ type: "agent.run", ...ids, status: "running" });
    await ev({ type: "agent.typing", ...ids });
    await ev({ type: "agent.delta", ...ids, seq: 0, text: body });
    await settle(3);
    expect(document.querySelector('[data-run-id="r-live"]')).toBeNull();
    expect(document.body.textContent).not.toContain("cache do relatório");
    await ev({
      type: "message.created",
      messageId: "m-ada",
      message: {
        id: "m-ada",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ADA_ID },
        body,
        mentionedAgentIds: [],
        agentRunId: "r-live",
        createdAt: new Date().toISOString(),
      },
    });
    await ev({ type: "run.finished", ...ids, status: "done" });
    await settle(3);
    const shown = [...document.querySelectorAll(".ac-msg__text")].filter((t) =>
      t.textContent?.includes("cache do relatório"),
    );
    expect(shown).toHaveLength(1);
    expect(shown[0]?.closest(".ac-msg")?.classList.contains("ac-msg--streaming")).toBe(false);
  });
});

describe("following the bottom", () => {
  test("only the last three messages keep their full height after live appends", async () => {
    const { ev } = await open();
    const list = screen().getByRole("region", { name: "Mensagens" });
    const newest = () =>
      Array.from(list.querySelectorAll(":scope > .ac-msg[data-newest]"), (row) => row.getAttribute("data-message-id"));
    for (let i = 0; i < 5; i++) {
      const id = `append-${i}`;
      await ev({
        type: "message.created",
        messageId: id,
        message: {
          id,
          channelId: ENG_ID,
          threadId: null,
          author: { type: "person", id: "u-joao" },
          body: `Linha ${i}`,
          mentionedAgentIds: [],
          agentRunId: null,
          createdAt: new Date(Date.now() + i * 1000).toISOString(),
        },
      });
      await settle(2);
      if (i === 2) expect(newest()).toEqual(["append-0", "append-1", "append-2"]);
    }
    expect(newest()).toEqual(["append-2", "append-3", "append-4"]);
  });

  test("what grew while the list glided down (the activity bar opening) is followed once the glide ends, by a glide", async () => {
    const device = domWindow().happyDOM.settings.device;
    device.prefersReducedMotion = "no-preference";
    const native = globalThis.ResizeObserver;
    const observers: ResizeObserverCallback[] = [];
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        observers.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      await open();
      const log = screen().getByRole("region", { name: "Mensagens" });
      let height = 2000;
      Object.defineProperty(log, "scrollHeight", { configurable: true, get: () => height });
      Object.defineProperty(log, "clientHeight", { configurable: true, value: 500 });
      // A browser's glide ends where it was told to, even when the end moved on the way.
      const glides: (ScrollBehavior | undefined)[] = [];
      log.scrollTo = ((opts: ScrollToOptions) => {
        glides.push(opts.behavior);
        log.scrollTop = opts.top ?? 0;
      }) as typeof log.scrollTo;
      await act(() => new Promise((r) => setTimeout(r, 1600)));
      // The bar opens within the glide's 600ms, whatever a loaded machine takes to send and settle: the clock stands
      // still from the send until it opens.
      setSystemTime(new Date());
      const composer = screen().getByRole("combobox", { name: /Mensagem para/ });
      await act(async () => fireEvent.change(composer, { target: { value: "bom dia" } }));
      await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
      await settle(3);
      expect(log.scrollTop).toBe(2000);
      // The bar above the composer opens mid-glide: the end is 32px further.
      height = 2032;
      await act(async () => {
        for (const cb of observers) cb([], {} as ResizeObserver);
      });
      setSystemTime();
      expect(log.scrollTop).toBe(2000);
      await act(() => new Promise((r) => setTimeout(r, 700)));
      expect(log.scrollTop).toBe(2032);
      // It glides on to the new end: no jump there after the glide (a shift the eye catches after every send).
      expect(glides.at(-1)).toBe("smooth");
      // What grows during that second glide is caught up at once after it, not by a third one.
      const glided = glides.length;
      height = 2060;
      await act(async () => {
        for (const cb of observers) cb([], {} as ResizeObserver);
      });
      await act(() => new Promise((r) => setTimeout(r, 700)));
      expect(log.scrollTop).toBe(2060);
      expect(glides.length).toBe(glided);
    } finally {
      setSystemTime();
      globalThis.ResizeObserver = native;
      device.prefersReducedMotion = "reduce";
    }
  });

  test("rows that only report their first size during the glide start no second one; what grows next is followed at once", async () => {
    const device = domWindow().happyDOM.settings.device;
    device.prefersReducedMotion = "no-preference";
    const native = globalThis.ResizeObserver;
    const observers: ResizeObserverCallback[] = [];
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        observers.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      await open();
      const log = screen().getByRole("region", { name: "Mensagens" });
      let height = 2000;
      Object.defineProperty(log, "scrollHeight", { configurable: true, get: () => height });
      Object.defineProperty(log, "clientHeight", { configurable: true, value: 500 });
      const glides: (ScrollBehavior | undefined)[] = [];
      log.scrollTo = ((opts: ScrollToOptions) => {
        glides.push(opts.behavior);
        log.scrollTop = opts.top ?? 0;
      }) as typeof log.scrollTo;
      await act(() => new Promise((r) => setTimeout(r, 1600)));
      const composer = screen().getByRole("combobox", { name: /Mensagem para/ });
      await act(async () => fireEvent.change(composer, { target: { value: "bom dia" } }));
      await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
      await settle(3);
      const glided = glides.length;
      // The new row's first size, mid-glide: the end is where the glide was going.
      await act(async () => {
        for (const cb of observers) cb([], {} as ResizeObserver);
      });
      await act(() => new Promise((r) => setTimeout(r, 700)));
      expect(glides.length).toBe(glided);
      // The reply's first words right after: followed then, not held for a glide's end.
      height = 2040;
      await act(async () => {
        for (const cb of observers) cb([], {} as ResizeObserver);
      });
      expect(log.scrollTop).toBe(2040);
    } finally {
      globalThis.ResizeObserver = native;
      device.prefersReducedMotion = "reduce";
    }
  });

  test("what stands above the list folding away gives it the room: pinned, the newest stays; read further up, the words do", async () => {
    const native = globalThis.ResizeObserver;
    const observers: ResizeObserverCallback[] = [];
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        observers.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      await open();
      const log = screen().getByRole("region", { name: "Mensagens" });
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 2000 });
      Object.defineProperty(log, "clientHeight", { configurable: true, value: 500 });
      // The list's top edge: under the day's greeting (208px with its room), then where the greeting was.
      let top = 300;
      log.getBoundingClientRect = () => ({ top, left: 0, width: 800, height: 500 }) as DOMRect;
      const resized = () =>
        act(async () => {
          for (const cb of observers) cb([], {} as ResizeObserver);
        });
      await resized();
      // Pinned to the end: the list follows its end, so the newest message stays where it was.
      top = 92;
      await resized();
      expect(log.scrollTop).toBe(2000);
      // Read further up: as the greeting folds, the list scrolls by as much, and what is on screen stays.
      fireEvent.wheel(log, { deltaY: -120 });
      log.scrollTop = 900;
      top = 300;
      await resized();
      expect(log.scrollTop).toBe(900);
      top = 196;
      await resized();
      expect(log.scrollTop).toBe(796);
      top = 92;
      await resized();
      expect(log.scrollTop).toBe(692);
    } finally {
      globalThis.ResizeObserver = native;
    }
  });

  test("the page itself moving (Safari pushing it up for the keyboard) folds nothing: the words read stay", async () => {
    const native = globalThis.ResizeObserver;
    const scrollY = Object.getOwnPropertyDescriptor(window, "scrollY");
    const observers: ResizeObserverCallback[] = [];
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        observers.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      await open();
      const log = screen().getByRole("region", { name: "Mensagens" });
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 2000 });
      Object.defineProperty(log, "clientHeight", { configurable: true, value: 500 });
      let top = 300;
      log.getBoundingClientRect = () => ({ top, left: 0, width: 800, height: 500 }) as DOMRect;
      const resized = () =>
        act(async () => {
          for (const cb of observers) cb([], {} as ResizeObserver);
        });
      fireEvent.wheel(log, { deltaY: -120 });
      log.scrollTop = 900;
      await resized();
      expect(log.scrollTop).toBe(900);
      // The page scrolls up by the keyboard's height and nothing resizes: the list's top moves with the page.
      Object.defineProperty(window, "scrollY", { configurable: true, value: 300 });
      top = 0;
      await resized();
      expect(log.scrollTop).toBe(900);
    } finally {
      globalThis.ResizeObserver = native;
      if (scrollY) Object.defineProperty(window, "scrollY", scrollY);
      else Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
    }
  });
});

describe("a message's attachments", () => {
  const withFiles = async (
    files: [name: string, type: string][],
    hold = false,
    size?: { width: number; height: number },
  ) => {
    const state = seedState();
    const api = createFakeApi(state);
    const refs = [];
    for (const [name, type] of files) {
      const file = await api.artifacts.upload(ORG_ID, new File([new Uint8Array([1, 2, 3])], name, { type }));
      refs.push({ id: file.id, version: 1, title: name, ...size });
    }
    const base = state.messages[0] as (typeof state.messages)[number];
    state.messages.push({
      ...base,
      id: "m-files",
      threadId: null,
      body: "Os arquivos:",
      mentionedAgentIds: [],
      meta: { artifacts: refs },
      createdAt: new Date().toISOString(),
    });
    // The files' details never arrive: what the tiles are before them.
    if (hold) api.artifacts.get = () => new Promise(() => {});
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(10);
    return [...document.querySelectorAll<HTMLElement>(".artifact-cards > *")];
  };
  /** What decides a tile's box: its classes and kind, and whether it has a cover, a name under it, a player. */
  const shape = (tile: HTMLElement) => ({
    tile: tile.classList.contains("artifact-tile"),
    media: tile.dataset.media ?? null,
    kind: tile.dataset.kind === "video" ? "video" : null,
    cover: [...tile.children].some((c) => c.classList.contains("artifact-tile__cover")),
    name: tile.querySelector(".artifact-tile__foot .artifact-tile__title")?.textContent ?? null,
    player: tile.querySelector(".ac-video--tile .ac-video__media") !== null,
  });
  const FILES: [string, string][] = [
    ["motor.zip", "application/zip"],
    ["tela.png", "image/png"],
    ["clipe.mp4", "video/mp4"],
    ["notas.pdf", "application/pdf"],
  ];

  test("an album reserves the two media cells and two compact document rows before their details load", async () => {
    const [picture, video, zip, pdf] = (await withFiles(FILES, true)).map(shape);
    expect(picture).toEqual({ tile: true, media: "true", kind: null, cover: true, name: null, player: false });
    expect(video).toEqual(picture);
    expect(zip).toEqual({ tile: true, media: null, kind: null, cover: false, name: "motor.zip", player: false });
    expect(pdf).toEqual({ tile: true, media: null, kind: null, cover: false, name: "notas.pdf", player: false });
    for (const tile of document.querySelectorAll(".artifact-cards > *")) {
      expect(tile.classList.contains("artifact-tile--loading")).toBe(true);
      expect(tile.getAttribute("aria-busy")).toBe("true");
    }
  });

  test("outside an album each document keeps its cover and a lone video reserves the player's space", async () => {
    const files: [string, string][] = [
      ["motor.zip", "application/zip"],
      ["clipe.mp4", "video/mp4"],
      ["notas.pdf", "application/pdf"],
    ];
    const before = (await withFiles(files, true)).map(shape);
    expect(before).toEqual([
      { tile: true, media: null, kind: null, cover: true, name: "motor.zip", player: false },
      { tile: true, media: null, kind: "video", cover: false, name: null, player: true },
      { tile: true, media: null, kind: null, cover: true, name: "notas.pdf", player: false },
    ]);
    cleanup();
    const loaded = await withFiles(files);
    expect(loaded.map(shape)).toEqual(before);
    expect(loaded[1]?.querySelector(".ac-video")?.hasAttribute("data-ready")).toBe(false);
  });

  test("a tall screenshot reserves its box immediately and opens the same file from its preview", async () => {
    const files: [string, string][] = [["report.png", "image/png"]];
    const screenshot = { width: 360, height: 2880 };
    const [before] = await withFiles(files, true, screenshot);
    expect(before?.hasAttribute("data-ratio")).toBe(true);
    cleanup();
    const [ready] = await withFiles(files, false, screenshot);
    expect(ready?.style.getPropertyValue("--ratio")).toBe(before?.style.getPropertyValue("--ratio"));
    const open = screen().getByRole("button", { name: "Abrir report.png" });
    await act(async () => fireEvent.click(open));
    await settle(6);
    expect(screen().getByRole("dialog", { name: /report\.png/ })).toBeTruthy();
  });

  test("a video whose size the server read has its shape before and after its details load, an upright one upright", async () => {
    const ratio = (tile: HTMLElement | undefined) => {
      const player = tile?.querySelector<HTMLElement>(".ac-video--tile");
      return player?.hasAttribute("data-ratio") ? player.style.getPropertyValue("--ratio") : null;
    };
    const upright = { width: 1080, height: 1920 };
    const [loading] = await withFiles([["clipe.mp4", "video/mp4"]], true, upright);
    expect(ratio(loading)).toBe(String(1080 / 1920));
    cleanup();
    const [loaded] = await withFiles([["clipe.mp4", "video/mp4"]], false, upright);
    expect(loaded?.querySelector("video")).not.toBeNull();
    expect(ratio(loaded)).toBe(String(1080 / 1920));
    cleanup();
    // Not read (an older file): the 16:9 box, as before.
    const [unknown] = await withFiles([["clipe.mp4", "video/mp4"]]);
    expect(ratio(unknown)).toBeNull();
  });

  test("an audio file plays right in the message, in the voice-message player, its name under it", async () => {
    const box = (el: HTMLElement | undefined) => ({
      audio: el?.classList.contains("artifact-audio") ?? false,
      name: el?.querySelector(".artifact-audio__title")?.textContent ?? null,
    });
    const [loading] = await withFiles([["entrevista.m4a", "audio/mp4"]], true);
    expect(box(loading)).toEqual({ audio: true, name: "entrevista.m4a" });
    expect(loading?.getAttribute("aria-busy")).toBe("true");
    cleanup();
    const [loaded] = await withFiles([["entrevista.m4a", "audio/mp4"]]);
    expect(box(loaded)).toEqual({ audio: true, name: "entrevista.m4a" });
    expect(loaded?.querySelector(".ac-voice [role=slider]")).not.toBeNull();
    expect(loaded?.querySelector(".ac-voice__speed")).not.toBeNull();
    expect(loaded?.querySelector("audio")).toBeNull();
    expect(loaded?.querySelector("button[aria-label='Baixar']")).not.toBeNull();
  });

  test("audio files with no wave yet are measured one at a time, decoded at a low rate, and their wave kept", async () => {
    const rates: number[] = [];
    let busy = 0;
    let most = 0;
    const g = globalThis as { OfflineAudioContext?: unknown };
    const native = g.OfflineAudioContext;
    g.OfflineAudioContext = class {
      constructor(_channels: number, _length: number, rate: number) {
        rates.push(rate);
      }
      async decodeAudioData() {
        most = Math.max(most, ++busy);
        await new Promise((r) => setTimeout(r, 5));
        busy--;
        return { duration: 2, getChannelData: () => new Float32Array([0, 0.5, 1, 0.5]) };
      }
    };
    try {
      const state = seedState();
      const api = createFakeApi(state);
      const kept: string[] = [];
      const setWave = api.artifacts.setWave;
      api.artifacts.setWave = (orgId, id, version, wave) => {
        kept.push(id);
        return setWave(orgId, id, version, wave);
      };
      const refs = [];
      for (const name of ["um.mp3", "dois.mp3", "tres.mp3"]) {
        const file = await api.artifacts.upload(
          ORG_ID,
          new File([new Uint8Array([1, 2, 3])], name, { type: "audio/mpeg" }),
        );
        refs.push({ id: file.id, version: 1, title: name });
      }
      const base = state.messages[0] as (typeof state.messages)[number];
      state.messages.push({
        ...base,
        id: "m-sounds",
        threadId: null,
        body: "Os áudios:",
        mentionedAgentIds: [],
        meta: { artifacts: refs },
        createdAt: new Date().toISOString(),
      });
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
      await settle(10);
      await act(() => new Promise((r) => setTimeout(r, 60)));
      expect(kept.sort()).toEqual(refs.map((r) => r.id).sort());
      expect(most).toBe(1);
      expect(rates.every((r) => r <= 8000)).toBe(true);
    } finally {
      g.OfflineAudioContext = native;
    }
  });

  test("and keeps that box once they do, and once the picture is in: no tile changes shape", async () => {
    const before = (await withFiles(FILES, true)).map(shape);
    cleanup();
    const tiles = await withFiles(FILES);
    expect(tiles.map(shape)).toEqual(before);
    expect(document.querySelector(".artifact-tile--loading")).toBeNull();
    const picture = tiles[0]?.querySelector(".artifact-tile__picture") as HTMLElement;
    const img = picture.querySelector("img") as HTMLImageElement;
    // The server's small copy, never the whole file.
    expect(img.getAttribute("src")).toEndWith("/thumb?version=1&w=480");
    // No attribute, class or size of its own marks the picture as loading or loaded: the tile's box is its box.
    const marks = () => [picture.className, picture.getAttribute("style"), img.getAttribute("style"), img.className];
    const loading = marks();
    await act(async () => fireEvent.load(img));
    expect(marks()).toEqual(loading);
    expect(picture.dataset.loading).toBeUndefined();
    expect(tiles[1]?.querySelector(".artifact-tile__video")).toBeTruthy();
    expect(document.querySelector(".ac-video")).toBeNull();
  });

  test("a file whose name doesn't say what it is keeps a file's box, its name wrapping as it will", async () => {
    const [tile] = await withFiles([["Relatório do trimestre (versão final para a diretoria)", "image/png"]], true);
    expect(shape(tile as HTMLElement).name).toBe("Relatório do trimestre (versão final para a diretoria)");
    expect(shape(tile as HTMLElement).media).toBeNull();
  });
});
