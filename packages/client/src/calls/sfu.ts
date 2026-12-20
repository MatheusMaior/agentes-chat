import type { CallIceServer, CallMediaList, Layer, MediaRequest, MediaResponse, Sdp, TrackName } from "./types";

/**
 * One device's media in a call through a selective forwarding unit (ADR 0297): one peer connection, one session,
 * every signaling step through core's `…/calls/{id}/media` route. Shared by the web and the phone, so nothing here
 * touches the DOM: the peer connection comes from `createPeer`, typed by the little of it this file uses.
 *
 * Rules the forwarding unit sets: one offer/answer at a time per session (a second one in flight is refused), and a
 * lost answer can't be replayed. So every step runs in one queue, and any step that fails rebuilds the whole session
 * (new peer connection, my tracks again, my subscriptions again) instead of retrying.
 */

export type IceServers = CallIceServer[];
export type LayerSpec = { rid: Layer; scaleResolutionDownBy: number; maxBitrate?: number };

export interface SfuTrack {
  readonly kind: string;
  enabled: boolean;
}

export interface SfuTransceiver<T> {
  readonly mid: string | null;
  readonly receiver: { readonly track: T };
  readonly sender: { replaceTrack(track: T): Promise<void> };
  stop(): void;
  setCodecPreferences?(codecs: { mimeType: string }[]): void;
}

/** The part of `RTCPeerConnection` used here (the browser's and the phone's both fit). */
export interface SfuPeer<T> {
  readonly localDescription: { type: string; sdp: string } | null;
  readonly iceGatheringState: string;
  readonly connectionState: string;
  addTransceiver(track: T, init: { direction: "sendonly"; sendEncodings?: LayerSpec[] }): SfuTransceiver<T>;
  getTransceivers(): SfuTransceiver<T>[];
  createOffer(): Promise<{ type: string; sdp?: string }>;
  createAnswer(): Promise<{ type: string; sdp?: string }>;
  setLocalDescription(description: { type: string; sdp?: string }): Promise<void>;
  setRemoteDescription(description: Sdp): Promise<void>;
  setConfiguration?(configuration: { iceServers: IceServers }): void;
  addEventListener(type: "connectionstatechange" | "icegatheringstatechange", listener: () => void): void;
  removeEventListener(type: "connectionstatechange" | "icegatheringstatechange", listener: () => void): void;
  close(): void;
}

export interface SfuDeps<T extends SfuTrack> {
  /** `POST …/calls/{callId}/media`. */
  media(request: MediaRequest): Promise<MediaResponse>;
  createPeer(iceServers: IceServers): SfuPeer<T>;
  iceServers: IceServers;
  /** When `iceServers`' credentials expire (ISO time); they are asked again through `refresh` before then. */
  expiresAt?: string;
  /** A new join's ICE servers (`POST …/calls/{callId}/token`): before the old ones expire, and when the voice service lost the session. */
  refresh?(): Promise<{ iceServers: IceServers; expiresAt: string }>;
  /** My identity (`u:<userId>`): my own tracks are never subscribed back. */
  identity: string;
  /** How long to gather ICE candidates before sending a description (the route takes no trickled ones). */
  gatherMs?: number;
}

/** `moved`: the same person's newer device took the call, so this one stopped. */
export type SfuStatus = "connected" | "reconnecting" | "ended" | "moved";

export type SfuState = { mic: boolean; camera: boolean; screen: boolean; hand?: number | null };

export interface SfuSession<T extends SfuTrack> {
  readonly sessionId: string;
  /** The newest media list. */
  readonly list: CallMediaList;
  publish(name: TrackName, track: T, layers?: LayerSpec[]): Promise<void>;
  unpublish(name: TrackName): Promise<void>;
  /** Sends `track` in a published one's place (a camera's background on or off), with no new offer. */
  replace(name: TrackName, track: T): Promise<void>;
  /** What others see of me (my hand among it); also sent every 10 s as my heartbeat. */
  setState(state: SfuState): void;
  /** Shows a camera or screen at a layer, or stops it (null). Every other person's and agent's mic plays on its own. */
  want(identity: string, name: TrackName, layer: Layer | null): void;
  /** A newer media list (from `call.media`); older ones are ignored. */
  apply(list: CallMediaList): void;
  onTrack(cb: (identity: string, name: TrackName, track: T | null) => void): () => void;
  onList(cb: (list: CallMediaList) => void): () => void;
  onStatus(cb: (status: SfuStatus) => void): () => void;
  close(): Promise<void>;
}

const HEARTBEAT_MS = 10_000;
/** A connection that dropped gets this long to come back by itself before the session is rebuilt. */
const DROP_GRACE_MS = 5_000;
const ENDED = new Set(["call.ended", "call.not_found", "call.not_in", "call.media_full"]);
const GONE = "call.media_gone";
const REPLACED = "call.media_replaced";
/** New ICE credentials this long before the old ones expire. */
const ICE_EARLY_MS = 10 * 60_000;
/** A subscription the media server failed (a track it doesn't know yet) is asked again after this, doubling. */
const SUB_RETRY_MS = 500;

const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;
const keyOf = (identity: string, name: TrackName) => `${identity}\n${name}`;

type Published<T> = { track: T; layers?: LayerSpec[]; transceiver: SfuTransceiver<T> | null };
type Sub = { identity: string; name: TrackName; gen: number; layer: Layer | null; mid: string };
type Want = Omit<Sub, "mid">;

function listeners<A extends unknown[]>() {
  const set = new Set<(...args: A) => void>();
  return {
    add(cb: (...args: A) => void) {
      set.add(cb);
      return () => void set.delete(cb);
    },
    emit: (...args: A) => {
      for (const cb of set) {
        try {
          cb(...args);
        } catch (error) {
          // A screen's bug is not the session's: report it without rebuilding the connection.
          queueMicrotask(() => {
            throw error;
          });
        }
      }
    },
  };
}

export async function openSfu<T extends SfuTrack>(deps: SfuDeps<T>, first: { mic: T | null }): Promise<SfuSession<T>> {
  const gatherMs = deps.gatherMs ?? 1500;
  const tracks = listeners<[string, TrackName, T | null]>();
  const lists = listeners<[CallMediaList]>();
  const statuses = listeners<[SfuStatus]>();
  const published = new Map<TrackName, Published<T>>();
  const subs = new Map<string, Sub>();
  const wanted = new Map<string, Layer>();
  let pc = null as SfuPeer<T> | null;
  let sessionId = "";
  let list: CallMediaList = { version: -1, members: [], tracks: [] };
  let state: SfuState = { mic: first.mic !== null, camera: false, screen: false };
  let status: SfuStatus = "connected";
  let closed = false;
  let rebuilding = false;
  let syncQueued = false;
  let dropTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let iceTimer: ReturnType<typeof setTimeout> | undefined;
  let subTimer: ReturnType<typeof setTimeout> | undefined;
  let subTries = 0;
  let ice = { iceServers: deps.iceServers, expiresAt: deps.expiresAt ? Date.parse(deps.expiresAt) : Number.NaN };
  if (first.mic) published.set("mic", { track: first.mic, transceiver: null });

  let chain: Promise<unknown> = Promise.resolve();
  const run = <R>(step: () => Promise<R>): Promise<R> => {
    const next = chain.then(step);
    chain = next.catch(() => {});
    return next;
  };

  const setStatus = (next: SfuStatus) => {
    if (status === next || status === "ended") return;
    status = next;
    statuses.emit(next);
  };

  const gathered = (peer: SfuPeer<T>) =>
    new Promise<void>((resolve) => {
      if (peer.iceGatheringState === "complete") return resolve();
      const done = () => {
        if (peer.iceGatheringState !== "complete" && !timedOut) return;
        clearTimeout(timer);
        peer.removeEventListener("icegatheringstatechange", done);
        resolve();
      };
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        done();
      }, gatherMs);
      peer.addEventListener("icegatheringstatechange", done);
    });

  const local = (peer: SfuPeer<T>): Sdp => {
    const d = peer.localDescription;
    if (!d) throw new Error("no local description");
    return { type: d.type === "offer" ? "offer" : "answer", sdp: d.sdp };
  };

  const offerOf = async (peer: SfuPeer<T>) => {
    await peer.setLocalDescription(await peer.createOffer());
    await gathered(peer);
    return local(peer);
  };

  const addTo = (peer: SfuPeer<T>, p: Published<T>) => {
    p.transceiver = peer.addTransceiver(p.track, {
      direction: "sendonly",
      ...(p.layers ? { sendEncodings: p.layers } : {}),
    });
    if (p.track.kind === "video") preferVp8(p.transceiver);
    return p.transceiver;
  };

  const peer = () => {
    if (!pc) throw new Error("no peer connection");
    return pc;
  };

  const takeList = (next: CallMediaList) => {
    if (next.version < list.version) return;
    list = { version: next.version, members: next.members, tracks: next.tracks, marks: next.marks ?? {} };
    lists.emit(list);
    scheduleSync();
  };

  const dropSubs = () => {
    for (const s of subs.values()) tracks.emit(s.identity, s.name, null);
    subs.clear();
  };

  const onConnection = () => {
    const p = pc;
    if (!p || closed) return;
    if (p.connectionState === "connected") {
      clearTimeout(dropTimer);
      dropTimer = undefined;
      if (!rebuilding) setStatus("connected");
    } else if (p.connectionState === "disconnected") {
      setStatus("reconnecting");
      dropTimer ??= setTimeout(rebuild, DROP_GRACE_MS);
    } else if (p.connectionState === "failed") {
      rebuild();
    }
  };

  const openSession = async () => {
    const next = deps.createPeer(ice.iceServers);
    next.addEventListener("connectionstatechange", onConnection);
    pc = next;
    const mine = [...published];
    for (const [, p] of mine) addTo(next, p);
    // A rebuild names the session it replaces: if my other device took the call meanwhile, it says so.
    const replaces = sessionId ? { sessionId } : {};
    let request: MediaRequest = { op: "open", ...replaces };
    if (mine.length) {
      const offer = await offerOf(next);
      request = {
        op: "open",
        ...replaces,
        offer,
        tracks: mine.map(([name, p]) => ({
          mid: p.transceiver?.mid ?? "",
          name,
          ...(p.layers ? { layers: p.layers.map((l) => l.rid) } : {}),
        })),
      };
    }
    const res = (await deps.media(request)) as Extract<MediaResponse, { op: "open" }>;
    sessionId = res.sessionId;
    if (res.answer) await next.setRemoteDescription(res.answer);
    takeList(res);
  };

  const wants = () => {
    const out = new Map<string, Want>();
    for (const t of list.tracks) {
      if (t.identity === deps.identity) continue;
      const key = keyOf(t.identity, t.name);
      if (t.name === "mic") {
        out.set(key, { identity: t.identity, name: t.name, gen: t.gen, layer: null });
        continue;
      }
      const layer = wanted.get(key);
      if (!layer) continue;
      const fit = t.layers.length === 0 ? null : t.layers.includes(layer) ? layer : (t.layers[0] ?? null);
      out.set(key, { identity: t.identity, name: t.name, gen: t.gen, layer: fit });
    }
    return out;
  };

  const sync = async () => {
    const want = wants();
    const drop = [...subs].filter(([key, s]) => want.get(key)?.gen !== s.gen);
    if (drop.length) {
      await deps.media({ op: "unsubscribe", sessionId, mids: drop.map(([, s]) => s.mid) });
      for (const [key, s] of drop) {
        subs.delete(key);
        tracks.emit(s.identity, s.name, null);
      }
    }
    for (const [key, w] of want) {
      const s = subs.get(key);
      if (!s || !w.layer || s.layer === w.layer) continue;
      await deps.media({ op: "layer", sessionId, mid: s.mid, layer: w.layer });
      s.layer = w.layer;
    }
    const add = [...want].filter(([key]) => !subs.has(key)).map(([, w]) => w);
    if (!add.length) return;
    const res = (await deps.media({
      op: "subscribe",
      sessionId,
      tracks: add.map((w) => ({ identity: w.identity, name: w.name, ...(w.layer ? { layer: w.layer } : {}) })),
    })) as Extract<MediaResponse, { op: "subscribe" }>;
    const fresh: Sub[] = [];
    // A track the media server doesn't know yet (an agent's, just announced) is asked again shortly, not at the next list.
    if (res.tracks.some((t) => !t.mid && t.error !== "not_found")) {
      clearTimeout(subTimer);
      subTimer = setTimeout(scheduleSync, Math.min(SUB_RETRY_MS * 2 ** subTries++, 10_000));
    } else subTries = 0;
    for (const t of res.tracks) {
      const w = want.get(keyOf(t.identity, t.name));
      if (!t.mid || !w) continue;
      const s = { ...w, mid: t.mid };
      subs.set(keyOf(t.identity, t.name), s);
      fresh.push(s);
    }
    if (!res.offer) return;
    const p = peer();
    await p.setRemoteDescription(res.offer);
    await p.setLocalDescription(await p.createAnswer());
    await gathered(p);
    await deps.media({ op: "answer", sessionId, answer: local(p) });
    const byMid = new Map(p.getTransceivers().map((t) => [t.mid, t]));
    for (const s of fresh) {
      const t = byMid.get(s.mid);
      if (t) tracks.emit(s.identity, s.name, t.receiver.track);
    }
  };

  const end = (why: "ended" | "moved" = "ended") => {
    if (closed) return;
    closed = true;
    stopTimers();
    pc?.close();
    status = why;
    statuses.emit(why);
  };

  /** Ends the session when `error` says the call is over for this device; false when it doesn't. */
  const over = (error: unknown) => {
    const code = String(codeOf(error));
    if (code === REPLACED) end("moved");
    else if (ENDED.has(code)) end();
    else return false;
    return true;
  };

  /** A step that failed left the session in an unknown state: the call ended, or the session is built again. */
  const failed = (error: unknown) => {
    if (closed || over(error)) return;
    rebuild(codeOf(error) === GONE);
  };

  /** New ICE servers from a new join; the live connection takes them too, so a long call keeps its relay. */
  const refreshIce = async () => {
    if (!deps.refresh) return;
    const next = await deps.refresh();
    ice = { iceServers: next.iceServers, expiresAt: Date.parse(next.expiresAt) };
    try {
      pc?.setConfiguration?.({ iceServers: ice.iceServers });
    } catch {
      // A connection that refuses new servers keeps the old ones; the next rebuild uses the new.
    }
    planIce();
  };
  function planIce() {
    clearTimeout(iceTimer);
    if (!deps.refresh || !Number.isFinite(ice.expiresAt) || closed) return;
    iceTimer = setTimeout(
      () =>
        void refreshIce().catch((error) => {
          if (!over(error)) iceTimer = setTimeout(planIce, 60_000);
        }),
      Math.max(0, ice.expiresAt - ICE_EARLY_MS - Date.now()),
    );
  }

  const scheduleSync = () => {
    if (syncQueued || closed) return;
    syncQueued = true;
    run(async () => {
      syncQueued = false;
      if (!closed && !rebuilding) await sync();
    }).catch(failed);
  };

  /** `fresh`: the voice service lost my session (it restarted), so a new join comes first. */
  function rebuild(fresh = false) {
    if (closed || rebuilding) return;
    rebuilding = true;
    clearTimeout(dropTimer);
    dropTimer = undefined;
    setStatus("reconnecting");
    const attempt = (n: number) => {
      run(async () => {
        if (closed) return;
        pc?.close();
        pc = null;
        dropSubs();
        if (fresh || ice.expiresAt - Date.now() < ICE_EARLY_MS) {
          // A failed join keeps the servers we have, unless it says the call is over for me.
          await refreshIce().catch((error) => {
            if (ENDED.has(String(codeOf(error))) || codeOf(error) === REPLACED) throw error;
          });
        }
        await openSession();
      }).then(
        () => {
          rebuilding = false;
          if (closed) return;
          setStatus("connected");
          scheduleSync();
        },
        (error) => {
          if (closed || over(error)) return;
          fresh ||= codeOf(error) === GONE;
          retryTimer = setTimeout(() => attempt(n + 1), Math.min(1000 * 2 ** n, 10_000));
        },
      );
    };
    attempt(0);
  }

  const sendState = () => {
    if (closed) return;
    run(async () => {
      if (rebuilding) return;
      const res = (await deps.media({ op: "state", sessionId, ...state })) as Extract<MediaResponse, { op: "state" }>;
      takeList(res);
    }).catch((error) => {
      // A heartbeat that didn't arrive is sent again in 10 s; only a lost or taken session, or an ended call, matter.
      const code = String(codeOf(error));
      if (ENDED.has(code) || code === GONE || code === REPLACED) failed(error);
    });
  };
  const heartbeat = setInterval(sendState, HEARTBEAT_MS);
  const stopTimers = () => {
    clearInterval(heartbeat);
    clearTimeout(dropTimer);
    clearTimeout(retryTimer);
    clearTimeout(iceTimer);
    clearTimeout(subTimer);
  };

  try {
    await run(openSession);
  } catch (error) {
    stopTimers();
    closed = true;
    pc?.close();
    throw error;
  }
  planIce();

  /** Publish and unpublish change the offer: one that fails leaves the connection mid-negotiation, so rebuild. */
  const negotiate = (step: () => Promise<void>) =>
    run(async () => {
      if (closed) throw new Error("closed");
      await step();
    }).catch((error) => {
      failed(error);
      throw error;
    });

  return {
    get sessionId() {
      return sessionId;
    },
    get list() {
      return list;
    },
    publish: (name, track, layers) =>
      negotiate(async () => {
        const p: Published<T> = { track, ...(layers ? { layers } : {}), transceiver: null };
        published.set(name, p);
        const pcNow = peer();
        const t = addTo(pcNow, p);
        try {
          const offer = await offerOf(pcNow);
          const res = (await deps.media({
            op: "publish",
            sessionId,
            offer,
            tracks: [{ mid: t.mid ?? "", name, ...(layers ? { layers: layers.map((l) => l.rid) } : {}) }],
          })) as { answer: Sdp };
          await pcNow.setRemoteDescription(res.answer);
        } catch (error) {
          published.delete(name);
          throw error;
        }
      }),
    unpublish: (name) =>
      negotiate(async () => {
        const p = published.get(name);
        published.delete(name);
        const mid = p?.transceiver?.mid;
        if (!p?.transceiver || !mid) return;
        p.transceiver.stop();
        const pcNow = peer();
        const offer = await offerOf(pcNow);
        const res = (await deps.media({ op: "unpublish", sessionId, offer, mids: [mid] })) as { answer: Sdp };
        await pcNow.setRemoteDescription(res.answer);
      }),
    replace: (name, track) =>
      run(async () => {
        const p = published.get(name);
        if (!p) return;
        // A rebuild adds `p.track` to its new connection, so the old connection's sender may refuse meanwhile.
        p.track = track;
        await p.transceiver?.sender.replaceTrack(track).catch((error) => {
          if (!rebuilding) throw error;
        });
      }),
    setState(next) {
      state = { ...next };
      sendState();
    },
    want(identity, name, layer) {
      if (name === "mic") return;
      const key = keyOf(identity, name);
      if (layer) wanted.set(key, layer);
      else wanted.delete(key);
      scheduleSync();
    },
    apply: takeList,
    onTrack: tracks.add,
    onList: lists.add,
    onStatus: statuses.add,
    async close() {
      if (closed) return;
      closed = true;
      stopTimers();
      const sid = sessionId;
      pc?.close();
      await deps.media({ op: "close", sessionId: sid }).catch(() => {});
    },
  };
}

type CodecLike = { mimeType: string };

/** VP8 first in a camera's or screen's offer: every browser and the phones encode it, and simulcast works with it. */
function preferVp8<T>(transceiver: SfuTransceiver<T>) {
  const receiver = (
    globalThis as { RTCRtpReceiver?: { getCapabilities?(kind: string): { codecs: CodecLike[] } | null } }
  ).RTCRtpReceiver;
  const codecs = receiver?.getCapabilities?.("video")?.codecs;
  if (!codecs?.length || !transceiver.setCodecPreferences) return;
  const vp8 = (c: CodecLike) => c.mimeType.toLowerCase() === "video/vp8";
  try {
    transceiver.setCodecPreferences([...codecs.filter(vp8), ...codecs.filter((c) => !vp8(c))]);
  } catch {
    // Kept as the browser offers it.
  }
}

const LAYER_ORDER: Record<Layer, number> = { q: 0, h: 1, f: 2 };

/** The largest of the layers the views of one camera ask for (null: no view left, so stop it). */
export const bestLayer = (layers: Iterable<Layer>): Layer | null =>
  [...layers].reduce<Layer | null>((top, l) => (top && LAYER_ORDER[top] >= LAYER_ORDER[l] ? top : l), null);
