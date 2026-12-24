import { expect, test } from "bun:test";
import type { StreamSocket } from "../../runner/browser";
import {
  type CrashedPage,
  chromeBrands,
  countChromeTraffic,
  emulationCommands,
  headlessIdentity,
} from "../../runner/browser-traffic";
import { waitFor } from "./helpers";

/** Chrome's end of the counter's DevTools socket: what the counter sent, and events pushed to it. */
class FakeCdp implements StreamSocket {
  readonly sent: { id: number; method: string; params: Record<string, unknown>; sessionId?: string }[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
    this.onclose?.();
  }
  event(method: string, params: Record<string, unknown>, sessionId?: string) {
    this.onmessage?.({ data: JSON.stringify({ method, params, ...(sessionId ? { sessionId } : {}) }) });
  }
  reply(id: number, result: Record<string, unknown> = {}) {
    this.onmessage?.({ data: JSON.stringify({ id, result }) });
  }
  attach(sessionId: string, type = "page") {
    this.event("Target.attachedToTarget", {
      sessionId,
      targetInfo: { targetId: `t-${sessionId}`, type, url: "" },
      waitingForDebugger: false,
    });
  }
}

function counter(onCrash?: (page: CrashedPage) => void) {
  let cdp: FakeCdp | undefined;
  const c = countChromeTraffic(
    "ws://127.0.0.1:9222/devtools/browser/abc",
    (url) => {
      cdp = new FakeCdp(url);
      return cdp;
    },
    onCrash,
  );
  if (!cdp) throw new Error("no socket");
  return { c, cdp };
}

/** At the browser's level: told of every target but Chrome's own UI and the tabs' wrappers. */
const DISCOVER = {
  discover: true,
  filter: [{ type: "browser_ui", exclude: true }, { type: "tab", exclude: true }, {}],
};
/** Under a target: never the service and shared workers the browser level already attached (counted once). */
const RELATED = {
  autoAttach: true,
  waitForDebuggerOnStart: false,
  flatten: true,
  filter: [{ type: "service_worker", exclude: true }, { type: "shared_worker", exclude: true }, {}],
};

test("one socket to the browser endpoint: each target attached as Chrome tells of it, never auto-attached there, then network events with no bodies on every session", async () => {
  const { c, cdp } = counter();
  expect(cdp.url).toBe("ws://127.0.0.1:9222/devtools/browser/abc");
  let attached = false;
  void c.attached.then(() => {
    attached = true;
  });
  cdp.onopen?.();
  expect(cdp.sent).toEqual([{ id: 1, method: "Target.setDiscoverTargets", params: DISCOVER }]);
  // The targets Chrome has: a tab and a service worker are attached; a frame and a dedicated worker come under
  // their page, and the browser itself is not a target of ours.
  const created = (targetId: string, type: string) =>
    cdp.event("Target.targetCreated", { targetInfo: { targetId, type, url: "" } });
  created("tab-0", "page");
  created("frame-0", "iframe");
  created("worker-0", "worker");
  created("browser-0", "browser");
  created("sw-0", "service_worker");
  expect(cdp.sent.slice(1)).toEqual([
    { id: 2, method: "Target.attachToTarget", params: { targetId: "tab-0", flatten: true } },
    { id: 3, method: "Target.attachToTarget", params: { targetId: "sw-0", flatten: true } },
  ]);
  // Not attached until Chrome answered for each of them: a first command's bytes are counted.
  cdp.reply(1);
  cdp.reply(2);
  await Bun.sleep(5);
  expect(attached).toBe(false);
  // One that went away meanwhile answers with an error, and isn't waited for.
  cdp.onmessage?.({ data: JSON.stringify({ id: 3, error: { message: "No target with given id found" } }) });
  await c.attached;
  cdp.sent.splice(1, 2);
  // A page, then a frame and a worker inside it: each gets the same, on its own session.
  cdp.attach("page-1");
  cdp.event(
    "Target.attachedToTarget",
    { sessionId: "frame-1", targetInfo: { type: "iframe" }, waitingForDebugger: false },
    "page-1",
  );
  cdp.attach("worker-1", "worker");
  const network = { maxPostDataSize: 1, maxResourceBufferSize: 1, maxTotalBufferSize: 1 };
  // The tab's passkey refusal is its own test's; here, what every session gets.
  expect(
    cdp.sent
      .slice(1)
      .filter((m) => !m.method.startsWith("WebAuthn."))
      .map(({ method, params, sessionId }) => ({ method, params, sessionId })),
  ).toEqual([
    { method: "Network.enable", params: network, sessionId: "page-1" },
    { method: "Target.setAutoAttach", params: RELATED, sessionId: "page-1" },
    { method: "Network.enable", params: network, sessionId: "frame-1" },
    { method: "Target.setAutoAttach", params: RELATED, sessionId: "frame-1" },
    { method: "Network.enable", params: network, sessionId: "worker-1" },
    { method: "Target.setAutoAttach", params: RELATED, sessionId: "worker-1" },
  ]);
  // It never resumes or pauses a target, and asks for nothing else.
  expect(new Set(cdp.sent.map((m) => m.method))).toEqual(
    new Set([
      "Target.setDiscoverTargets",
      "Target.setAutoAttach",
      "Network.enable",
      "WebAuthn.enable",
      "WebAuthn.addVirtualAuthenticator",
    ]),
  );
  // Auto-attach only under a target: at the browser's level it holds the release of a press that opens a window.
  expect(cdp.sent.every((m) => m.method !== "Target.setAutoAttach" || m.sessionId)).toBe(true);
  expect(cdp.sent.every((m) => m.method !== "Network.enable" || m.sessionId)).toBe(true);
});

test("received: each finished response's encoded size; a failed one, what had arrived; never below zero", () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.attach("p");
  cdp.event("Network.responseReceived", { requestId: "r1", response: { status: 200 } }, "p");
  cdp.event("Network.dataReceived", { requestId: "r1", dataLength: 9000, encodedDataLength: 4000 }, "p");
  cdp.event("Network.loadingFinished", { requestId: "r1", encodedDataLength: 4321 }, "p");
  cdp.event("Network.dataReceived", { requestId: "r2", encodedDataLength: 700 }, "p");
  cdp.event("Network.dataReceived", { requestId: "r2", encodedDataLength: 300 }, "p");
  cdp.event("Network.loadingFailed", { requestId: "r2", errorText: "net::ERR_ABORTED" }, "p");
  // A component extension's worker says -1.
  cdp.event("Network.loadingFinished", { requestId: "r3", encodedDataLength: -1 }, "p");
  cdp.event("Network.dataReceived", { requestId: "r4", encodedDataLength: -50 }, "p");
  cdp.event("Network.loadingFailed", { requestId: "r4" }, "p");
  expect(c.take()).toEqual({ up: 0, down: 5321 });
  // Taken: the next take starts from zero.
  expect(c.take()).toEqual({ up: 0, down: 0 });
});

test("sent: each request's headers as lines, plus the body its Content-Length says", () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.attach("p");
  cdp.event(
    "Network.requestWillBeSentExtraInfo",
    {
      requestId: "r1",
      headers: { ":method": "POST", "content-type": "application/octet-stream", "Content-Length": "2000000" },
    },
    "p",
  );
  cdp.event("Network.requestWillBeSentExtraInfo", { requestId: "r2", headers: { accept: "*/*" } }, "p");
  const lines = (h: Record<string, string>) =>
    Object.entries(h).reduce((n, [k, v]) => n + Buffer.byteLength(k) + Buffer.byteLength(v) + 4, 0);
  expect(c.take()).toEqual({
    up:
      lines({ ":method": "POST", "content-type": "application/octet-stream", "Content-Length": "2000000" }) +
      2_000_000 +
      lines({ accept: "*/*" }),
    down: 0,
  });
});

test("a response a service worker served counts nothing: the worker's own fetch is counted on its target", () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.attach("page");
  cdp.attach("sw", "service_worker");
  // The worker fetches from the network…
  cdp.event("Network.responseReceived", { requestId: "w1", response: { fromServiceWorker: false } }, "sw");
  cdp.event("Network.loadingFinished", { requestId: "w1", encodedDataLength: 10_000 }, "sw");
  // …and answers the page from it.
  cdp.event("Network.responseReceived", { requestId: "p1", response: { fromServiceWorker: true } }, "page");
  cdp.event("Network.dataReceived", { requestId: "p1", encodedDataLength: 10_000 }, "page");
  cdp.event("Network.loadingFinished", { requestId: "p1", encodedDataLength: 10_200 }, "page");
  cdp.event("Network.responseReceived", { requestId: "p2", response: { fromServiceWorker: true } }, "page");
  cdp.event("Network.dataReceived", { requestId: "p2", encodedDataLength: 800 }, "page");
  cdp.event("Network.loadingFailed", { requestId: "p2" }, "page");
  expect(c.take()).toEqual({ up: 0, down: 10_000 });
});

test("WebSocket frames: their payload, text as UTF-8 and binary as decoded bytes", () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.attach("p");
  const frame = (opcode: number, payloadData: string) => ({
    requestId: "ws",
    response: { opcode, mask: false, payloadData },
  });
  cdp.event("Network.webSocketFrameSent", frame(1, "olá"), "p");
  cdp.event("Network.webSocketFrameReceived", frame(1, "ação ✓"), "p");
  cdp.event("Network.webSocketFrameReceived", frame(2, Buffer.alloc(10, 7).toString("base64")), "p");
  cdp.event("Network.webSocketFrameSent", frame(2, Buffer.alloc(3).toString("base64")), "p");
  // A close or a ping isn't payload.
  cdp.event("Network.webSocketFrameReceived", frame(8, "AAA="), "p");
  expect(c.take()).toEqual({ up: Buffer.byteLength("olá") + 3, down: Buffer.byteLength("ação ✓") + 10 });
});

test("a detached session drops what it had in flight; garbage and unknown events are ignored", () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.attach("p");
  cdp.event("Network.dataReceived", { requestId: "r1", encodedDataLength: 500 }, "p");
  cdp.event("Target.detachedFromTarget", { sessionId: "p", targetId: "t-p" });
  // Whatever still came for it finds nothing kept.
  cdp.event("Network.loadingFailed", { requestId: "r1" }, "p");
  for (const data of ["not json", "[1,2]", "null", JSON.stringify({ method: "Network.loadingFinished" }), 42]) {
    cdp.onmessage?.({ data });
  }
  cdp.event("Network.loadingFinished", { requestId: 5, encodedDataLength: "lots" }, "p");
  cdp.event("Network.requestWillBeSentExtraInfo", { requestId: "x", headers: "accept: */*" }, "p");
  cdp.event("Page.frameNavigated", { frame: { url: "https://example.com" } }, "p");
  expect(c.take()).toEqual({ up: 0, down: 0 });
});

test("a tab whose page died: said once per crash, opened again at its address by a fresh visit, or shown another page", () => {
  const crashes: CrashedPage[] = [];
  const { cdp } = counter((page) => crashes.push(page));
  cdp.onopen?.();
  cdp.reply(1);
  cdp.attach("tab");
  // A frame inside it, and a worker: their renderers dying isn't the tab's page dying.
  cdp.event("Target.attachedToTarget", { sessionId: "frame", targetInfo: { targetId: "f", type: "iframe" } }, "tab");
  cdp.attach("worker", "worker");
  cdp.event("Inspector.targetCrashed", {}, "frame");
  cdp.event("Inspector.targetCrashed", {}, "worker");
  cdp.event("Inspector.targetCrashed", {});
  expect(crashes).toEqual([]);
  cdp.event("Inspector.targetCrashed", {}, "tab");
  expect(crashes.map((p) => p.targetId)).toEqual(["t-tab"]);
  const asked = () => cdp.sent.filter((m) => m.method.startsWith("Page."));

  // Opened again at the address it was on, found in its history: a form's answer is fetched, never posted again.
  crashes[0]?.reopen();
  const history = asked().at(-1);
  expect(history).toMatchObject({ method: "Page.getNavigationHistory", params: {}, sessionId: "tab" });
  const entries = [
    { id: 1, url: "https://shop.example/cart", title: "Cart" },
    { id: 2, url: "https://shop.example/order", title: "Order" },
  ];
  cdp.reply(history?.id ?? 0, { currentIndex: 1, entries });
  expect(asked().at(-1)).toMatchObject({
    method: "Page.navigate",
    params: { url: "https://shop.example/order" },
    sessionId: "tab",
  });
  // A history it can't read opens nothing.
  crashes[0]?.reopen();
  cdp.reply(asked().at(-1)?.id ?? 0, { currentIndex: 5, entries });
  expect(asked().at(-1)?.method).toBe("Page.getNavigationHistory");

  crashes[0]?.show("data:text/html,notice");
  expect(asked().at(-1)).toMatchObject({
    method: "Page.navigate",
    params: { url: "data:text/html,notice" },
    sessionId: "tab",
  });
  // Gone: its crash isn't anyone's anymore.
  cdp.event("Target.detachedFromTarget", { sessionId: "tab", targetId: "t-tab" });
  cdp.event("Inspector.targetCrashed", {}, "tab");
  expect(crashes).toHaveLength(1);
});

test("a socket that fails or closes settles the attach and keeps what was counted", async () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.attach("p");
  cdp.event("Network.loadingFinished", { requestId: "r", encodedDataLength: 77 }, "p");
  cdp.onerror?.();
  await c.attached;
  c.close();
  expect(cdp.closed).toBe(true);
  expect(c.take()).toEqual({ up: 0, down: 77 });
  // A socket that can't even be made counts nothing and doesn't hold anyone up.
  const broken = countChromeTraffic("ws://127.0.0.1:1/devtools/browser/x", () => {
    throw new Error("no sockets here");
  });
  await broken.attached;
  expect(broken.take()).toEqual({ up: 0, down: 0 });
  broken.close();
});

test("the GET guard (ADR 0144): only while armed, every session's requests pause; one carrying the value fails", async () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.reply(1);
  await c.attached;
  cdp.attach("page-1");
  const sent = (method: string) => cdp.sent.filter((m) => m.method === method);
  // Not armed: nothing pauses.
  expect(sent("Fetch.enable")).toEqual([]);
  let blocked = 0;
  c.guard(["hunter2-guarded value"], 60, () => {
    blocked++;
  });
  expect(sent("Fetch.enable").map((m) => m.sessionId)).toEqual(["page-1"]);
  // A frame that opens meanwhile is guarded too.
  cdp.event("Target.attachedToTarget", { sessionId: "frame-1", targetInfo: { type: "iframe" } }, "page-1");
  expect(sent("Fetch.enable").map((m) => m.sessionId)).toEqual(["page-1", "frame-1"]);
  const pause = (requestId: string, url: string, sessionId = "page-1") =>
    cdp.event("Fetch.requestPaused", { requestId, request: { url } }, sessionId);
  pause("a", `https://shop.example/?${new URLSearchParams({ pw: "hunter2-guarded value" })}`);
  pause("b", `https://evil.example/c?d=${encodeURIComponent("hunter2-guarded value")}`, "frame-1");
  pause("c", "https://shop.example/app.js");
  expect(sent("Fetch.failRequest")).toEqual([
    expect.objectContaining({ sessionId: "page-1", params: { requestId: "a", errorReason: "BlockedByClient" } }),
    expect.objectContaining({ sessionId: "frame-1", params: { requestId: "b", errorReason: "BlockedByClient" } }),
  ]);
  expect(sent("Fetch.continueRequest")).toEqual([
    expect.objectContaining({ sessionId: "page-1", params: { requestId: "c" } }),
  ]);
  expect(blocked).toBe(2);
  // Its time over: every session lets go, and a request paused just then still goes on.
  await Bun.sleep(100);
  expect(sent("Fetch.disable").map((m) => m.sessionId)).toEqual(["page-1", "frame-1"]);
  pause("d", `https://shop.example/?pw=${encodeURIComponent("hunter2-guarded value")}`);
  expect(sent("Fetch.continueRequest").map((m) => (m.params as { requestId: string }).requestId)).toEqual(["c", "d"]);
  expect(blocked).toBe(2);
  // A value too short to tell apart from ordinary addresses arms nothing.
  c.guard(["123"], 60, () => {});
  expect(sent("Fetch.enable")).toHaveLength(2);
  c.close();
});

test("the GET guard is ready only once Chrome answered Fetch.enable on every session; released, it lets go", async () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.reply(1);
  await c.attached;
  cdp.attach("page-1");
  cdp.event("Target.attachedToTarget", { sessionId: "frame-1", targetInfo: { type: "iframe" } }, "page-1");
  cdp.event("Target.attachedToTarget", { sessionId: "worker-1", targetInfo: { type: "shared_worker" } }, "page-1");
  const sent = (method: string) => cdp.sent.filter((m) => m.method === method);
  let ready: boolean | null = null;
  const first = c.guard(["hunter2-first value"], 60_000, () => {});
  void first.ready.then((ok) => {
    ready = ok;
  });
  const [page, frame, worker] = sent("Fetch.enable");
  expect([page?.sessionId, frame?.sessionId, worker?.sessionId]).toEqual(["page-1", "frame-1", "worker-1"]);
  cdp.reply(page?.id ?? 0);
  // A session that went away answers with an error: nothing is left there to pause.
  cdp.event("Target.detachedFromTarget", { sessionId: "worker-1" });
  cdp.onmessage?.({ data: JSON.stringify({ id: worker?.id, error: { code: -32001, message: "Session not found" } }) });
  await Bun.sleep(5);
  // One session still paused nothing: not ready, so nothing may be typed yet.
  expect(ready).toBeNull();
  cdp.reply(frame?.id ?? 0);
  expect(await first.ready).toBe(true);
  // Armed again meanwhile: ready at once, nothing asked of Chrome again.
  const second = c.guard(["hunter2-second value"], 60_000, () => {});
  expect(await second.ready).toBe(true);
  expect(sent("Fetch.enable")).toHaveLength(3);
  // A fill that was refused takes its value back out; the other stays guarded.
  second.release();
  const pause = (requestId: string, value: string) =>
    cdp.event("Fetch.requestPaused", { requestId, request: { url: `https://shop.example/?pw=${value}` } }, "page-1");
  pause("a", encodeURIComponent("hunter2-second value"));
  pause("b", encodeURIComponent("hunter2-first value"));
  const ids = (method: string) => sent(method).map((m) => (m.params as { requestId: string }).requestId);
  expect(ids("Fetch.continueRequest")).toEqual(["a"]);
  expect(ids("Fetch.failRequest")).toEqual(["b"]);
  expect(sent("Fetch.disable")).toEqual([]);
  // The last one released: every session lets go at once.
  first.release();
  expect(sent("Fetch.disable").map((m) => m.sessionId)).toEqual(["page-1", "frame-1"]);
  c.close();
});

test("a guard Chrome doesn't confirm in time isn't ready; the next one asks again", async () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.reply(1);
  await c.attached;
  cdp.attach("page-1");
  const enables = () => cdp.sent.filter((m) => m.method === "Fetch.enable");
  const slow = c.guard(["hunter2-slow chrome"], 60_000, () => {}, 20);
  expect(await slow.ready).toBe(false);
  expect(slow.failure()).toEqual({ why: "slow" });
  const again = c.guard(["hunter2-slow chrome"], 60_000, () => {}, 1_000);
  expect(enables()).toHaveLength(2);
  cdp.reply(enables()[1]?.id ?? 0);
  expect(await again.ready).toBe(true);
  c.close();
});

/** A counter whose every connection is kept: Chrome's end of each, in order. */
function reconnecting(opts: { refuse?: () => boolean } = {}) {
  const sockets: FakeCdp[] = [];
  const reconnects: (number | null)[] = [];
  const pages: string[] = [];
  const closedPages: string[] = [];
  const c = countChromeTraffic(
    "ws://127.0.0.1:9222/devtools/browser/abc",
    (url) => {
      if (opts.refuse?.()) throw new Error("connection refused");
      const s = new FakeCdp(url);
      sockets.push(s);
      return s;
    },
    undefined,
    (targetId) => pages.push(targetId),
    (targetId) => closedPages.push(targetId),
    undefined,
    (code) => reconnects.push(code),
  );
  /**
   * The newest connection opens and Chrome tells of `tabs` (session `<tab>`, target `t-<tab>`) as it does: each
   * target, the answer to the discovery, then each attached and its answer; then the frames under the first tab.
   */
  const open = (tabs: string[], frames: string[] = []) => {
    const cdp = sockets.at(-1) as FakeCdp;
    cdp.onopen?.();
    for (const tab of tabs) {
      cdp.event("Target.targetCreated", { targetInfo: { targetId: `t-${tab}`, type: "page", url: "" } });
    }
    cdp.reply(cdp.sent[0]?.id ?? 0);
    const asked = cdp.sent.filter((m) => m.method === "Target.attachToTarget");
    for (const [i, tab] of tabs.entries()) {
      cdp.attach(tab);
      cdp.reply(asked[i]?.id ?? 0);
    }
    for (const frame of frames) {
      cdp.event("Target.attachedToTarget", { sessionId: frame, targetInfo: { type: "iframe" } }, tabs[0]);
    }
    return cdp;
  };
  /** Chrome acknowledges every `Fetch.enable` asked on `cdp` so far. */
  const acknowledge = (cdp: FakeCdp) => {
    for (const m of cdp.sent.filter((x) => x.method === "Fetch.enable")) cdp.reply(m.id);
  };
  return { c, sockets, reconnects, pages, closedPages, open, acknowledge };
}

test("a connection that closed while Chrome runs is made again for a guard, which waits for every tab there", async () => {
  const r = reconnecting();
  const first = r.open(["page-1", "page-2"], ["frame-1"]);
  r.c.emulate([{ method: "Emulation.setDeviceMetricsOverride", params: { width: 390 } }]);
  // Chrome closed the socket (a sleep, a socket error) but still runs.
  first.close();
  expect(r.sockets).toHaveLength(1);
  const guard = r.c.guard(["hunter2-after a drop"], 60_000, () => {}, 2_000);
  // Made again at once: never refused just because the last one was gone.
  expect(r.sockets).toHaveLength(2);
  const second = r.open(["page-1", "page-2"], ["frame-1"]);
  await Bun.sleep(5);
  const enables = () => second.sent.filter((m) => m.method === "Fetch.enable").map((m) => m.sessionId);
  expect(enables()).toEqual(["page-1", "page-2", "frame-1"]);
  r.acknowledge(second);
  expect(await guard.ready).toBe(true);
  expect(guard.failure()).toBeNull();
  // The new one is what the old one was: the page size and the passkey refusal on every tab, the tabs told once.
  for (const tab of ["page-1", "page-2"]) {
    const on = second.sent.filter((m) => m.sessionId === tab).map((m) => m.method);
    expect(on).toContain("Emulation.setDeviceMetricsOverride");
    expect(on).toContain("WebAuthn.addVirtualAuthenticator");
  }
  expect(r.pages).toEqual(["t-page-1", "t-page-2"]);
  // Said once, with the close code (none from a fake).
  expect(r.reconnects).toEqual([null]);
  // Still counted.
  second.event("Network.loadingFinished", { requestId: "r", encodedDataLength: 10 }, "page-1");
  expect(r.c.take()).toEqual({ up: 0, down: 10 });
  r.c.close();
  expect(r.sockets).toHaveLength(2);
});

test("a guard armed when the connection drops stays armed on the next one, and a tab closed meanwhile is said", async () => {
  const r = reconnecting();
  const first = r.open(["page-1", "page-2"]);
  const guard = r.c.guard(["hunter2-armed across a drop"], 60_000, () => {});
  r.acknowledge(first);
  expect(await guard.ready).toBe(true);
  first.close();
  await Bun.sleep(150);
  expect(r.sockets).toHaveLength(2);
  const second = r.open(["page-1"]);
  // Paused again without being asked: a request carrying it still fails.
  expect(second.sent.filter((m) => m.method === "Fetch.enable").map((m) => m.sessionId)).toEqual(["page-1"]);
  second.event(
    "Fetch.requestPaused",
    { requestId: "a", request: { url: `https://x.example/?p=${encodeURIComponent("hunter2-armed across a drop")}` } },
    "page-1",
  );
  expect(second.sent.filter((m) => m.method === "Fetch.failRequest")).toHaveLength(1);
  expect(r.closedPages).toEqual(["t-page-2"]);
  guard.release();
  expect(second.sent.filter((m) => m.method === "Fetch.disable").map((m) => m.sessionId)).toEqual(["page-1"]);
  r.c.close();
});

test("two guards at once over a connection that closed: one new connection, both ready together", async () => {
  const r = reconnecting();
  r.open(["page-1"]).close();
  const a = r.c.guard(["hunter2-first at once"], 60_000, () => {}, 2_000);
  const b = r.c.guard(["hunter2-second at once"], 60_000, () => {}, 2_000);
  expect(r.sockets).toHaveLength(2);
  const second = r.open(["page-1"]);
  await Bun.sleep(5);
  r.acknowledge(second);
  expect(await Promise.all([a.ready, b.ready])).toEqual([true, true]);
  expect(second.sent.filter((m) => m.method === "Fetch.enable")).toHaveLength(1);
  r.c.close();
});

test("a Chrome that can't be reached again: the guard isn't ready and says why; a closed counter never connects", async () => {
  let refuse = false;
  const r = reconnecting({ refuse: () => refuse });
  r.open(["page-1"]);
  refuse = true;
  (r.sockets[0] as FakeCdp).close();
  const guard = r.c.guard(["hunter2-chrome gone"], 60_000, () => {}, 300);
  expect(await guard.ready).toBe(false);
  expect(guard.failure()).toEqual({ why: "down" });
  r.c.close();
  refuse = false;
  expect(await r.c.guard(["hunter2-after close"], 60_000, () => {}, 300).ready).toBe(false);
  expect(r.sockets).toHaveLength(1);
});

test("a connection that opened where Chrome is slow to tell of its tabs is slow, not down: Chrome isn't restarted for it", async () => {
  const r = reconnecting();
  const cdp = r.sockets[0] as FakeCdp;
  cdp.onopen?.();
  const unanswered = r.c.guard(["hunter2-busy chrome"], 60_000, () => {}, 100);
  expect(await unanswered.ready).toBe(false);
  expect(unanswered.failure()).toEqual({ why: "slow" });
  // Told of a tab, whose attach Chrome doesn't answer in time: the same.
  cdp.event("Target.targetCreated", { targetInfo: { targetId: "t-page-1", type: "page", url: "" } });
  cdp.reply(cdp.sent[0]?.id ?? 0);
  const attaching = r.c.guard(["hunter2-busy chrome"], 60_000, () => {}, 100);
  expect(await attaching.ready).toBe(false);
  expect(attaching.failure()).toEqual({ why: "slow" });
  r.c.close();
});

test("a socket that opens but where Chrome tells of no tab isn't a guard: nothing would be paused", async () => {
  const r = reconnecting();
  r.open([]);
  const guard = r.c.guard(["hunter2-no tab"], 60_000, () => {}, 300);
  expect(await guard.ready).toBe(false);
  expect(guard.failure()).toEqual({ why: "down" });
  r.c.close();
});

test("an audio or paint worklet has no Fetch of its own: it isn't asked and doesn't hold the guard back", async () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.reply(1);
  await c.attached;
  cdp.attach("page-1");
  cdp.event("Target.attachedToTarget", { sessionId: "worklet-1", targetInfo: { type: "worklet" } }, "page-1");
  const guard = c.guard(["hunter2-page with a worklet"], 60_000, () => {}, 300);
  const enables = cdp.sent.filter((m) => m.method === "Fetch.enable");
  expect(enables.map((m) => m.sessionId)).toEqual(["page-1"]);
  cdp.reply(enables[0]?.id ?? 0);
  expect(await guard.ready).toBe(true);
  c.close();
});

test("a tab Chrome forgot without a detach is attached again; the guard waits for it", async () => {
  const r = reconnecting();
  const cdp = r.open(["page-1"]);
  cdp.event("Target.attachedToTarget", { sessionId: "page-2", targetInfo: { targetId: "t-2", type: "page" } });
  const guard = r.c.guard(["hunter2-forgotten tab"], 60_000, () => {}, 1_000);
  const [one, two] = cdp.sent.filter((m) => m.method === "Fetch.enable");
  cdp.reply(one?.id ?? 0);
  cdp.onmessage?.({
    data: JSON.stringify({ id: two?.id, error: { code: -32001, message: "Session with given id not found." } }),
  });
  const again = cdp.sent.filter((m) => m.method === "Target.attachToTarget").at(-1);
  expect(again?.params).toEqual({ targetId: "t-2", flatten: true });
  cdp.event("Target.attachedToTarget", { sessionId: "page-3", targetInfo: { targetId: "t-2", type: "page" } });
  cdp.reply(again?.id ?? 0);
  await Bun.sleep(5);
  cdp.reply(cdp.sent.filter((m) => m.method === "Fetch.enable").at(-1)?.id ?? 0);
  expect(await guard.ready).toBe(true);
  // Told once: it is the same tab.
  expect(r.pages).toEqual(["t-page-1", "t-2"]);
  r.c.close();
});

test("a session that answers Fetch.enable with an error isn't paused: the guard isn't ready, and the next one asks it again", async () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.reply(1);
  await c.attached;
  cdp.attach("page-1");
  cdp.event("Target.attachedToTarget", { sessionId: "frame-1", targetInfo: { type: "iframe" } }, "page-1");
  const enables = () => cdp.sent.filter((m) => m.method === "Fetch.enable");
  const first = c.guard(["hunter2-refused fetch"], 60_000, () => {});
  const [page, frame] = enables();
  cdp.reply(page?.id ?? 0);
  // Still attached, so its requests would leave unchecked: nothing may be typed (the runner says `unguarded`).
  cdp.onmessage?.({ data: JSON.stringify({ id: frame?.id, error: { code: -32000, message: "Fetch unavailable" } }) });
  expect(await first.ready).toBe(false);
  // For the log: the target's type and Chrome's words.
  expect(first.failure()).toEqual({ why: "refused", detail: "iframe: Fetch unavailable" });
  // The next guard asks that session again (the page stays paused, not asked twice).
  const again = c.guard(["hunter2-refused fetch"], 60_000, () => {});
  expect(enables().map((m) => m.sessionId)).toEqual(["page-1", "frame-1", "frame-1"]);
  cdp.reply(enables()[2]?.id ?? 0);
  expect(await again.ready).toBe(true);
  c.close();
});

test("a session Chrome dropped without a detach (frames of a reloaded page) doesn't hold the guard back", async () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.reply(1);
  await c.attached;
  cdp.attach("page-1");
  // reCAPTCHA's frame, which runs its own workers: after a reload Chrome forgets it but never says so.
  cdp.event("Target.attachedToTarget", { sessionId: "frame-gone", targetInfo: { type: "iframe" } }, "page-1");
  const enables = () => cdp.sent.filter((m) => m.method === "Fetch.enable");
  const guard = c.guard(["hunter2-reloaded sign-in"], 60_000, () => {});
  for (const m of enables()) {
    cdp.onmessage?.({
      data: JSON.stringify(
        m.sessionId === "frame-gone"
          ? { id: m.id, error: { code: -32001, message: "Session with given id not found." } }
          : { id: m.id, result: {} },
      ),
    });
  }
  expect(await guard.ready).toBe(true);
  // Forgotten: the next guard doesn't ask it again.
  c.guard(["hunter2-reloaded sign-in"], 60_000, () => {});
  expect(enables().map((m) => m.sessionId)).toEqual(["page-1", "frame-gone"]);
  c.close();
});

test("a dedicated worker has no Fetch of its own and doesn't hold the guard back: its requests pause on its page", async () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.reply(1);
  await c.attached;
  cdp.attach("page-1");
  cdp.event("Target.attachedToTarget", { sessionId: "worker-1", targetInfo: { type: "worker" } }, "page-1");
  const enables = () => cdp.sent.filter((m) => m.method === "Fetch.enable");
  const guard = c.guard(["hunter2-page with a worker"], 60_000, () => {});
  for (const m of enables()) {
    const noFetch = m.sessionId === "worker-1";
    cdp.onmessage?.({
      data: JSON.stringify(
        noFetch
          ? { id: m.id, error: { code: -32601, message: "'Fetch.enable' wasn't found" } }
          : { id: m.id, result: {} },
      ),
    });
  }
  expect(await guard.ready).toBe(true);
  // One that opens while the guard is armed isn't asked either.
  cdp.event("Target.attachedToTarget", { sessionId: "worker-2", targetInfo: { type: "worker" } }, "page-1");
  expect(enables().map((m) => m.sessionId)).toEqual(["page-1"]);
  c.close();
});

test("a session attached after a guard was ready: the next guard waits for its Fetch.enable too", async () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.reply(1);
  await c.attached;
  cdp.attach("page-1");
  const enables = () => cdp.sent.filter((m) => m.method === "Fetch.enable");
  const first = c.guard(["hunter2-first fill"], 60_000, () => {});
  cdp.reply(enables()[0]?.id ?? 0);
  expect(await first.ready).toBe(true);
  // A frame opens while the guard is armed: paused like the rest, but Chrome hasn't said so yet.
  cdp.event("Target.attachedToTarget", { sessionId: "frame-1", targetInfo: { type: "iframe" } }, "page-1");
  expect(enables().map((m) => m.sessionId)).toEqual(["page-1", "frame-1"]);
  let ready: boolean | null = null;
  const second = c.guard(["hunter2-second fill"], 60_000, () => {});
  void second.ready.then((ok) => {
    ready = ok;
  });
  await Bun.sleep(5);
  expect(ready).toBeNull();
  // Nothing asked twice: the frame's own acknowledgement is what it waits for.
  expect(enables()).toHaveLength(2);
  cdp.reply(enables()[1]?.id ?? 0);
  expect(await second.ready).toBe(true);
  c.close();
});

test("a page size holds on every tab, new ones too, on the counter's own sessions; null ends it on each", async () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.reply(1);
  await c.attached;
  cdp.attach("page-1");
  const phone = emulationCommands({ device: "phone", width: 390, height: 844 }, "156.0.8078.79");
  const before = cdp.sent.length;
  c.emulate(phone);
  const on = (sessionId: string, from: number) =>
    cdp.sent
      .slice(from)
      .filter((m) => m.sessionId === sessionId && m.method.startsWith("Emulation."))
      .map((m) => ({ method: m.method, params: m.params }));
  expect(on("page-1", before)).toEqual(phone);
  // A frame inside the page takes its page's size: nothing of its own.
  const frameAt = cdp.sent.length;
  cdp.event(
    "Target.attachedToTarget",
    { sessionId: "frame-1", targetInfo: { type: "iframe" }, waitingForDebugger: false },
    "page-1",
  );
  expect(on("frame-1", frameAt)).toEqual([]);
  // A tab that opens later gets it as it attaches.
  const tabAt = cdp.sent.length;
  cdp.attach("page-2");
  expect(on("page-2", tabAt)).toEqual(phone);
  const clearAt = cdp.sent.length;
  c.emulate(null);
  const cleared = [
    { method: "Emulation.clearDeviceMetricsOverride", params: {} },
    { method: "Emulation.setTouchEmulationEnabled", params: { enabled: false } },
    { method: "Emulation.setUserAgentOverride", params: { userAgent: "" } },
  ];
  expect(on("page-1", clearAt)).toEqual(cleared);
  expect(on("page-2", clearAt)).toEqual(cleared);
  const laterAt = cdp.sent.length;
  cdp.attach("page-3");
  expect(on("page-3", laterAt)).toEqual([]);
});

test("full screen: each window with tabs once, those that open later too, never a sign-in window; off, each is as it was", async () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.reply(1);
  await c.attached;
  /** Chrome's windows: which one a tab is in, and how each shows. */
  const windowOf: Record<string, number> = { "t-a": 1, "t-b": 1 };
  const state: Record<number, string> = { 1: "maximized" };
  let read = cdp.sent.length;
  const chrome = () => {
    const set: string[] = [];
    for (; read < cdp.sent.length; read++) {
      const m = cdp.sent[read] as (typeof cdp.sent)[number];
      if (m.method === "Browser.getWindowForTarget") {
        const windowId = windowOf[String(m.params.targetId)] as number;
        cdp.reply(m.id, { windowId, bounds: { windowState: state[windowId] } });
      } else if (m.method === "Browser.setWindowBounds") {
        const { windowId, bounds } = m.params as { windowId: number; bounds: { windowState: string } };
        state[windowId] = bounds.windowState;
        set.push(`${windowId} ${bounds.windowState}`);
        cdp.reply(m.id);
      }
    }
    return set;
  };
  cdp.attach("a");
  cdp.attach("b");
  expect(chrome()).toEqual([]);
  c.fullScreen(true);
  expect(chrome()).toEqual(["1 fullscreen"]);
  c.fullScreen(true);
  expect(chrome()).toEqual([]);

  // A window opened later, and one a page opened to sign in (no tabs in it).
  windowOf["t-c"] = 2;
  state[2] = "normal";
  cdp.attach("c");
  windowOf["t-d"] = 3;
  state[3] = "normal";
  cdp.event("Target.attachedToTarget", {
    sessionId: "d",
    targetInfo: { targetId: "t-d", type: "page", url: "", openerId: "t-a", canAccessOpener: true },
    waitingForDebugger: false,
  });
  expect(chrome()).toEqual(["2 fullscreen"]);
  // One that opened at its own size after it was asked is asked once more.
  state[2] = "normal";
  await waitFor(() => chrome().includes("2 fullscreen"));

  c.fullScreen(false);
  expect(chrome()).toEqual(["1 normal", "2 normal", "1 maximized"]);
  expect(state).toEqual({ 1: "maximized", 2: "normal", 3: "normal" });
  await waitFor(() => cdp.sent.slice(read).filter((m) => m.method === "Browser.getWindowForTarget").length >= 4);
  expect(chrome()).toEqual([]);
  cdp.attach("e");
  expect(chrome()).toEqual([]);
});

test("full screen that ended while Chrome was slow to change, or while the connection was down, still ends", async () => {
  const cdps: FakeCdp[] = [];
  const c = countChromeTraffic("ws://127.0.0.1:9222/devtools/browser/abc", () => {
    const cdp = new FakeCdp("");
    cdps.push(cdp);
    return cdp;
  });
  const open = () => {
    const cdp = cdps.at(-1) as FakeCdp;
    cdp.onopen?.();
    cdp.reply(1);
    cdp.attach("a");
    return cdp;
  };
  /** Answers what was asked of the window with `state`; the states it was given. */
  const answer = (cdp: FakeCdp, state: string) => {
    const set: unknown[] = [];
    for (const m of cdp.sent.splice(0)) {
      if (m.method === "Browser.getWindowForTarget") cdp.reply(m.id, { windowId: 1, bounds: { windowState: state } });
      if (m.method === "Browser.setWindowBounds") set.push((m.params.bounds as { windowState: unknown }).windowState);
    }
    return set;
  };
  const first = open();
  c.fullScreen(true);
  answer(first, "maximized");
  c.fullScreen(false);
  // It still says how it was before the window manager changed it: looked at again.
  answer(first, "maximized");
  expect(answer(first, "maximized")).toEqual([]);
  await waitFor(() => first.sent.some((m) => m.method === "Browser.getWindowForTarget"));
  answer(first, "fullscreen");
  expect(answer(first, "fullscreen")).toContain("normal");

  c.fullScreen(true);
  answer(first, "maximized");
  first.onclose?.();
  c.fullScreen(false);
  await waitFor(() => cdps.length === 2);
  const second = open();
  answer(second, "fullscreen");
  expect(answer(second, "fullscreen")).toEqual(["normal"]);
  c.close();
});

test("a phone is mobile with touch and Chrome on Android of the same version; a desktop size changes the size alone", () => {
  const [metrics, touch, agent] = emulationCommands({ device: "phone", width: 390, height: 844 }, "156.0.8078.79");
  expect(metrics).toEqual({
    method: "Emulation.setDeviceMetricsOverride",
    params: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenWidth: 390, screenHeight: 844 },
  });
  expect(touch).toEqual({ method: "Emulation.setTouchEmulationEnabled", params: { enabled: true, maxTouchPoints: 5 } });
  expect(agent?.params.userAgent).toBe(
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36",
  );
  expect(agent?.params.userAgentMetadata).toMatchObject({ platform: "Android", mobile: true });
  // A tablet: Android without "Mobile", its own pixel ratio.
  const tablet = emulationCommands({ device: "tablet", width: 820, height: 1180 }, "156.0.8078.79");
  expect(tablet[0]?.params).toMatchObject({ deviceScaleFactor: 2, mobile: true });
  expect(String(tablet[2]?.params.userAgent)).not.toContain("Mobile");
  expect(tablet[2]?.params.userAgentMetadata).toMatchObject({ mobile: false });
  // A desktop size: the screen's own pixel ratio, no touch, the user agent Chrome started with.
  expect(emulationCommands({ device: "desktop", width: 1440, height: 900 }, "156.0.8078.79")).toEqual([
    {
      method: "Emulation.setDeviceMetricsOverride",
      params: { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false, screenWidth: 1440, screenHeight: 900 },
    },
    { method: "Emulation.setTouchEmulationEnabled", params: { enabled: false } },
    { method: "Emulation.setUserAgentOverride", params: { userAgent: "" } },
  ]);
  // Chrome's version unknown: the size and touch, never a made-up version.
  const unknown = emulationCommands({ device: "phone", width: 390, height: 844 }, null);
  expect(unknown[2]).toEqual({ method: "Emulation.setUserAgentOverride", params: { userAgent: "" } });
});

test("client hint brands as Google Chrome makes them: its GREASE brand and order for each major version", () => {
  // As Chrome 120, 124 and 131 send them (Sec-CH-UA).
  expect(chromeBrands("120.0.6099.71")).toEqual([
    { brand: "Not_A Brand", version: "8" },
    { brand: "Chromium", version: "120" },
    { brand: "Google Chrome", version: "120" },
  ]);
  expect(chromeBrands("124.0.6367.60").map((b) => b.brand)).toEqual(["Chromium", "Google Chrome", "Not-A.Brand"]);
  expect(chromeBrands("131.0.6778.85")).toEqual([
    { brand: "Google Chrome", version: "131" },
    { brand: "Chromium", version: "131" },
    { brand: "Not_A Brand", version: "24" },
  ]);
  expect(chromeBrands("131.0.6778.85", true)[2]).toEqual({ brand: "Not_A Brand", version: "24.0.0.0" });
  // A phone's emulation names the same brands, never "HeadlessChrome".
  const phone = emulationCommands({ device: "phone", width: 390, height: 844 }, "131.0.6778.85");
  expect(phone[2]?.params.userAgentMetadata).toMatchObject({ brands: chromeBrands("131.0.6778.85") });
});

test("a headless Chrome's client hints match the user agent it starts with, on every tab, frame and worker", () => {
  const ua = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
  const identity = headlessIdentity(ua, "159.0.8154.113", "linux", "x64", "6.12.48-1-amd64", "America/New_York");
  expect(identity?.map((c) => c.method)).toEqual([
    "Emulation.setUserAgentOverride",
    "Emulation.setTimezoneOverride",
    "Network.setUserAgentOverride",
  ]);
  expect(identity?.[0]?.params).toMatchObject({
    userAgent: ua,
    platform: "Linux x86_64",
    userAgentMetadata: {
      brands: chromeBrands("159.0.8154.113"),
      fullVersion: "159.0.8154.113",
      platform: "Linux",
      platformVersion: "6.12.48",
      architecture: "x86",
      mobile: false,
    },
  });
  expect(identity?.[1]?.params).toEqual({ timezoneId: "America/New_York" });
  const mac = headlessIdentity(ua, "159.0.8154.113", "darwin", "arm64", "25.6.0", "UTC");
  expect(mac?.[0]?.params).toMatchObject({
    platform: "MacIntel",
    userAgentMetadata: { platform: "macOS", platformVersion: "26.6.0", architecture: "arm" },
  });
  expect(headlessIdentity(ua, "159.0.8154.113", "darwin", "x64", "24.6.0", "UTC")?.[0]?.params).toMatchObject({
    userAgentMetadata: { platformVersion: "15.6.0" },
  });
  expect(headlessIdentity(null, "159.0.8154.113")).toBeNull();
  expect(headlessIdentity(ua, null)).toBeNull();

  let cdp: FakeCdp | undefined;
  const c = countChromeTraffic(
    "ws://127.0.0.1:9222/devtools/browser/abc",
    (url) => {
      cdp = new FakeCdp(url);
      return cdp;
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    identity,
  );
  if (!cdp) throw new Error("no socket");
  const fake = cdp;
  fake.onopen?.();
  const on = (sessionId: string) =>
    fake.sent.filter((m) => m.sessionId === sessionId && /UserAgent|Timezone/.test(m.method)).map((m) => m.method);
  fake.attach("page-1");
  // First on a tab, before anything else of ours.
  expect(fake.sent.find((m) => m.sessionId === "page-1")?.method).toBe("Emulation.setUserAgentOverride");
  expect(on("page-1")).toEqual(["Emulation.setUserAgentOverride", "Emulation.setTimezoneOverride"]);
  fake.event("Target.attachedToTarget", { sessionId: "frame-1", targetInfo: { type: "iframe" } }, "page-1");
  fake.attach("worker-1", "service_worker");
  expect(on("frame-1")).toEqual(["Network.setUserAgentOverride"]);
  expect(on("worker-1")).toEqual(["Network.setUserAgentOverride"]);
  // A desktop size, or the end of a phone's, goes back to this identity, not to what headless Chrome says.
  const at = fake.sent.length;
  c.emulate(null);
  const back = fake.sent.slice(at).find((m) => m.method === "Emulation.setUserAgentOverride");
  expect(back?.params).toEqual(identity?.[0]?.params);
});

test("every tab refuses passkeys at once: a virtual authenticator that never consents, before anything else; frames and workers get none", () => {
  const { cdp } = counter();
  cdp.onopen?.();
  const webAuthn = (sessionId: string) =>
    cdp.sent
      .filter((m) => m.sessionId === sessionId && m.method.startsWith("WebAuthn."))
      .map(({ method, params }) => ({ method, params }));
  cdp.attach("page-1");
  expect(cdp.sent.find((m) => m.sessionId === "page-1")?.method).toBe("WebAuthn.enable");
  expect(webAuthn("page-1")).toEqual([
    { method: "WebAuthn.enable", params: { enableUI: false } },
    {
      method: "WebAuthn.addVirtualAuthenticator",
      params: {
        options: {
          protocol: "ctap2",
          ctap2Version: "ctap2_1",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: false,
          isUserConsenting: false,
        },
      },
    },
  ]);
  cdp.event("Target.attachedToTarget", { sessionId: "frame-1", targetInfo: { type: "iframe" } }, "page-1");
  cdp.attach("worker-1", "service_worker");
  expect(webAuthn("frame-1")).toEqual([]);
  expect(webAuthn("worker-1")).toEqual([]);
});

test("each frame of each tab runs an expression in an isolated world: a tab's frames on its session, another site's on its own", async () => {
  const { c, cdp } = counter();
  cdp.onopen?.();
  cdp.attach("page-1");
  cdp.attach("frame-x", "iframe");
  cdp.attach("worker-1", "worker");
  const asked = c.eachFrame("probe()", 1_000);
  const trees: string[] = [];
  const answer = async () => {
    for (let i = 0; i < 20; i++) {
      await Bun.sleep(1);
      for (const m of cdp.sent.splice(0)) {
        if (m.method === "Page.getFrameTree") {
          trees.push(String(m.sessionId));
          const frameTree =
            m.sessionId === "page-1"
              ? { frame: { id: "top" }, childFrames: [{ frame: { id: "same-site" } }] }
              : { frame: { id: "other-site" } };
          cdp.reply(m.id, { frameTree });
        } else if (m.method === "Page.createIsolatedWorld") {
          const ids: Record<string, number> = { top: 1, "same-site": 2, "other-site": 3 };
          expect(m.params.worldName).toBe("agentes-frames");
          cdp.reply(m.id, { executionContextId: ids[String(m.params.frameId)] ?? 0 });
        } else if (m.method === "Runtime.evaluate") {
          expect(m.params).toMatchObject({ expression: "probe()", returnByValue: true });
          // Only the other site's frame holds a field; one that throws says nothing (its details may quote the value).
          if (m.params.contextId === 2) {
            cdp.onmessage?.({
              data: JSON.stringify({ id: m.id, result: { result: {}, exceptionDetails: { text: "x" } } }),
            });
          } else cdp.reply(m.id, { result: { value: m.params.contextId === 3 ? { focus: true } : null } });
        }
      }
    }
  };
  await answer();
  const found = await asked;
  expect(found).toEqual([{ at: { sessionId: "frame-x", contextId: 3 }, value: { focus: true } }]);
  // A worker has no frames: never asked.
  expect(trees.sort()).toEqual(["frame-x", "page-1"]);
  const typed = c.inFrame({ sessionId: "frame-x", contextId: 3 }, "fill()", 1_000);
  await Bun.sleep(1);
  const call = cdp.sent.find((m) => m.method === "Runtime.evaluate");
  expect(call).toMatchObject({ sessionId: "frame-x", params: { contextId: 3, expression: "fill()" } });
  cdp.reply(call?.id ?? 0, { result: { value: { typed: true } } });
  expect(await typed).toEqual({ typed: true });
  // An error or no answer: null.
  const failed = c.inFrame({ sessionId: "frame-x", contextId: 9 }, "fill()", 20);
  expect(await failed).toBeNull();
});

const START = "writes the start page";

/** A counter whose blank tabs get `START` (null: no start page), connected, Chrome's targets then told of. */
function startPageCounter(before: () => void = () => {}, startPage: string | null = START) {
  let cdp: FakeCdp | undefined;
  countChromeTraffic(
    "ws://127.0.0.1:9222/devtools/browser/abc",
    (url) => {
      cdp = new FakeCdp(url);
      return cdp;
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => startPage,
  );
  if (!cdp) throw new Error("no socket");
  const chrome = cdp;
  chrome.onopen?.();
  before.call(chrome);
  chrome.reply(1);
  const opened = (targetId: string, url: string) =>
    chrome.event("Target.targetCreated", { targetInfo: { targetId, type: "page", url } });
  const attached = (targetId: string, url: string) =>
    chrome.event("Target.attachedToTarget", {
      sessionId: `s-${targetId}`,
      targetInfo: { targetId, type: "page", url },
      waitingForDebugger: false,
    });
  const moved = (targetId: string, url: string) =>
    chrome.event("Target.targetInfoChanged", { targetInfo: { targetId, type: "page", url } });
  const page = (targetId: string) =>
    chrome.sent.filter((m) => m.sessionId === `s-${targetId}` && /^(Page|Runtime)\./.test(m.method));
  const history = (targetId: string, url: string) => {
    const asked = page(targetId).find((m) => m.method === "Page.getNavigationHistory");
    if (!asked) throw new Error("history not asked");
    chrome.reply(asked.id, { currentIndex: 0, entries: [{ id: 1, url, title: "" }] });
    const went = page(targetId).at(-1);
    if (went?.method === "Page.navigate") chrome.reply(went.id, { frameId: "main" });
  };
  /** The last two things asked of it: a blank page, then the start page written there. */
  const written = (targetId: string) =>
    page(targetId)
      .slice(-2)
      .map((m) => m.params);
  return { cdp: chrome, opened, attached, moved, page, history, written };
}

test("a new tab a person opens goes to the agent's start page, once, on its own session", () => {
  const t = startPageCounter();
  t.opened("plus", "chrome://newtab/");
  // Asked only once attached.
  expect(t.page("plus")).toEqual([]);
  t.attached("plus", "chrome://newtab/");
  expect(t.page("plus").map((m) => m.method)).toEqual(["Page.getNavigationHistory"]);
  t.history("plus", "chrome://new-tab-page/");
  expect(t.written("plus")).toEqual([{ url: "about:blank", transitionType: "auto_toplevel" }, { expression: START }]);
  // Its address changing after isn't a new tab again.
  t.moved("plus", "chrome://newtab/");
  expect(t.page("plus")).toHaveLength(3);

  // A tab Chrome names only once attached (blank first, then the new tab page).
  t.opened("later", "");
  t.attached("later", "about:blank");
  t.moved("later", "chrome://new-tab-page/");
  t.history("later", "about:blank");
  expect(t.written("later").at(-1)).toEqual({ expression: START });
});

test("the blank tab Chrome starts on gets the start page once, and no other blank tab does", () => {
  const t = startPageCounter();
  t.attached("first", "about:blank");
  expect(t.page("first").map((m) => [m.method, m.params])).toEqual([["Runtime.evaluate", { expression: START }]]);
  t.opened("popup", "about:blank");
  t.attached("popup", "about:blank");
  expect(t.page("popup")).toEqual([]);
  // Chrome started on a page to open again.
  const site = startPageCounter();
  site.attached("first", "https://shop.example/");
  expect(site.page("first")).toEqual([]);
});

test("a tab is left alone when it is already on a site, opened on one, open before the connection, or without a start page", () => {
  // Open before the counter connected: Chrome tells of it before it answers.
  const t = startPageCounter(function (this: FakeCdp) {
    this.event("Target.targetCreated", { targetInfo: { targetId: "old", type: "page", url: "chrome://newtab/" } });
  });
  t.attached("old", "chrome://newtab/");
  expect(t.page("old")).toEqual([]);

  // The person already moved on (typed an address) by the time Chrome answers.
  t.opened("typed", "chrome://newtab/");
  t.attached("typed", "chrome://newtab/");
  t.history("typed", "https://shop.example/");
  expect(t.page("typed").map((m) => m.method)).toEqual(["Page.getNavigationHistory"]);

  // Its first address is a site (a link's tab, the agent's own): never touched, even on Chrome's new tab later.
  t.opened("site", "about:blank");
  t.attached("site", "about:blank");
  t.moved("site", "https://shop.example/");
  t.moved("site", "chrome://newtab/");
  expect(t.page("site")).toEqual([]);

  // A Chrome that started without a start page keeps Chrome's new tab.
  const none = startPageCounter(undefined, null);
  none.opened("plus", "chrome://newtab/");
  none.attached("plus", "chrome://newtab/");
  expect(none.page("plus")).toEqual([]);
});
