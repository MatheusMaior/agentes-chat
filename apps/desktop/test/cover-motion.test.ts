import { expect, spyOn, test } from "bun:test";
import * as agent from "@agenteschat/ui/agent/engine";
import * as sky from "@agenteschat/ui/sky/engine";
import { canvasPage, setupDom } from "@agenteschat/ui/testing";

setupDom();

test("the cover only draws and checks the server while shown, with one set of loops across reloads", async () => {
  const page = canvasPage({ width: 1240, height: 800 });
  page.host.className = "cover";
  page.canvas.className = "cover__sky";
  const face = page.host.appendChild(document.createElement("canvas"));
  face.className = "cover__agent";
  face.getContext = (() => ({ clearRect() {} })) as unknown as typeof face.getContext;
  const stack = page.host.appendChild(document.createElement("div"));
  stack.className = "cover__in";
  const title = stack.appendChild(document.createElement("h1"));
  title.className = "cover__title";
  const faces = spyOn(agent, "drawAgent").mockImplementation(() => {});
  const skies = new Set<() => sky.SkyOptions>();
  const backdrop = spyOn(sky, "startSky").mockImplementation((_, options) => {
    skies.add(options);
    return () => skies.delete(options);
  });
  const timers = new Map<number, () => void>();
  let next = 0;
  const start = spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void) => {
    timers.set(++next, fn);
    return next;
  }) as unknown as typeof setInterval);
  const stop = spyOn(globalThis, "clearInterval").mockImplementation((id) => void timers.delete(Number(id)));
  const w = window as { __coverShown?: () => void; __coverFade?: () => void; __TAURI_INTERNALS__?: unknown };
  w.__TAURI_INTERNALS__ = { invoke: async (cmd: string) => (cmd === "cover_server" ? "https://example.com" : null) };
  let fail!: (error: Error) => void;
  const health = new Promise<Response>((_, reject) => {
    fail = reject;
  });
  const fetch = spyOn(globalThis, "fetch")
    .mockReturnValueOnce(health)
    .mockResolvedValue(new Response(null, { status: 503 }));
  const hide = (hidden: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const active = () => [skies.size, timers.size, page.pending()];
  try {
    await import("../src/cover/main");
    expect(active()).toEqual([1, 2, 1]);
    // The sky samples every pixel of the same frame at the same time, even when drawing takes a while.
    const frame = [...skies][0]?.();
    const before = frame?.base(0.1, 0.4, 1);
    page.frames(100);
    expect(frame?.base(0.1, 0.4, 1)).toBe(before);
    expect([...skies][0]?.().base(0.1, 0.4, 1)).not.toBe(before);
    expect(faces.mock.calls.length).toBeGreaterThan(1);
    // Its white words on the sky's deep tones, however far it filled, and its agents never behind a letter.
    expect(frame?.under?.()).toBe(stack);
    expect(frame?.behind?.()).toContain(title);

    hide(true);
    expect(active()).toEqual([0, 0, 0]);
    // Made hidden at login and opened much later: the page gets its whole wait before anything asks why it isn't there.
    page.frames(60_000);
    hide(false);
    expect(active()).toEqual([1, 2, 1]);
    for (const run of timers.values()) run();
    await Bun.sleep(0);
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith("/api/health"))).toEqual([]);
    // A health check in progress when the site paints cannot change what a later opening shows.
    page.frames(3100);
    for (const run of timers.values()) run();
    await Bun.sleep(0);
    const signal = fetch.mock.calls.find(([url]) => String(url).endsWith("/api/health"))?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    w.__coverFade?.();
    w.__coverFade?.();
    expect(signal?.aborted).toBe(true);
    hide(true);
    hide(false);
    expect(page.host.hasAttribute("data-fading")).toBe(true);
    expect(active()).toEqual([0, 0, 0]);
    w.__coverShown?.();
    w.__coverShown?.();
    fail(new Error("offline"));
    await Bun.sleep(0);
    page.frames(100);
    expect(page.host.hasAttribute("data-fading")).toBe(false);
    expect(page.host.dataset.showing).toBe("loading");
    expect(active()).toEqual([1, 2, 1]);

    w.__coverFade?.();
    page.motion(true);
    faces.mockClear();
    w.__coverShown?.();
    page.frames(100);
    expect(faces).toHaveBeenCalledTimes(1);
    expect(active()).toEqual([1, 2, 0]);
    w.__coverFade?.();
    expect(active()).toEqual([0, 0, 0]);
    await Bun.sleep(0);
  } finally {
    w.__coverFade?.();
    Reflect.deleteProperty(document, "hidden");
    delete w.__coverShown;
    delete w.__coverFade;
    delete w.__TAURI_INTERNALS__;
    fetch.mockRestore();
    stop.mockRestore();
    start.mockRestore();
    backdrop.mockRestore();
    faces.mockRestore();
    page.close();
  }
});
