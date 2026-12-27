import { RECONNECT_LIMIT_MS } from "../lib/call-reconnect";
import type { CallIceServer, CallMediaList, Layer, MediaRequest, MediaResponse, Sdp, TrackName } from "./types";

/**
 * One device's media in a call through a selective forwarding unit (ADR 0297): one peer connection, one session,
 * every signaling step through core's `…/calls/{id}/media` route. Shared by the web and the phone, so nothing here
 * touches the DOM: the peer connection comes from `createPeer`, typed by the little of it this file uses.
 *
 * Rules the forwarding unit sets: one offer/answer at a time per session (a second one in flight is refused), and a
 * lost answer can't be replayed. So every step runs in one queue. A subscription step that fails before an offer is
 * applied changed nothing here, so it is tried again (others coming and going race with it); a step that fails with an
 * exchange half done rebuilds the whole session (new peer connection, my tracks again, my subscriptions again). A
 * rebuild keeps the old connection playing until the new one has everyone's voices again.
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

type SfuPeerEvent = "connectionstatechange" | "icecandidate" | "icegatheringstatechange";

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
  addEventListener(type: SfuPeerEvent, listener: () => void): void;
  removeEventListener(type: SfuPeerEvent, listener: () => void): void;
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
  /** The longest to wait for a route from outside (`ROUTE`) before sending a description. */
  gatherMs?: number;
}

/**
 * `moved`: the same person's newer device took the call, so this one stopped. `removed`: the call goes on without me
 * (`call.not_in`, never its end). `away`: let go after a pause longer than a reconnect goes on for (the device slept),
 * so I come back only if asked: nobody expects a microphone to open by itself long after.
 */
export type SfuStatus = "connected" | "reconnecting" | "ended" | "moved" | "removed" | "away";

export type SfuState = { mic: boolean; camera: boolean; screen: boolean; hand?: number | null; weak?: boolean };

export interface SfuSession<T extends SfuTrack> {
  readonly sessionId: string;
  /** The newest media list. */
  readonly list: CallMediaList;
  /**
   * A state that turns my microphone on or off is on its way: until its answer, a list may still show it as it was
   * (muted just after I turned it back on), so a mute in it says nothing of what someone else changed. Heartbeats and
   * states that change only the hand or video don't count: an owner's mute landing during one is still told.
   */
  readonly micPending: boolean;
  publish(name: TrackName, track: T, layers?: LayerSpec[]): Promise<void>;
  unpublish(name: TrackName): Promise<void>;
  /** Sends `track` in a published one's place (a camera's background on or off), with no new offer. */
  replace(name: TrackName, track: T): Promise<void>;
  /** What others see of me (my hand and my weak connection among it); also sent every 10 s as my heartbeat. */
  setState(state: SfuState): void;
  /** Shows a camera or screen at a layer, or stops it (null). Every other person's and agent's mic plays on its own. */
  want(identity: string, name: TrackName, layer: Layer | null): void;
  /** Subscribes to a track again (it stopped bringing frames though its owner still sends it). */
  resubscribe(identity: string, name: TrackName): void;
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
const ENDED = new Set(["call.ended", "call.not_found", "call.media_full"]);
/** Out of the call: I left it, or someone took me out. */
const NOT_IN = "call.not_in";
/** The voice service lost my session, or let me go after hearing nothing of me for a while: I join again. */
const GONE = "call.media_gone";
const REPLACED = "call.media_replaced";
/** New ICE credentials this long before the old ones expire. */
const ICE_EARLY_MS = 10 * 60_000;
/** A subscription the media server failed (a track it doesn't know yet) is asked again after this, doubling. */
const SUB_RETRY_MS = 500;
/** Subscription steps that fail in a row before the session is rebuilt anyway. */
const SYNC_TRIES = 4;

/**
 * An ICE candidate the media server can reach, by STUN or through a relay. One is enough to send a description: the
 * server has a public address, so routes found later reach it from here and it learns them from their first packet.
 * Waiting for all of them takes seconds wherever one TURN address doesn't answer.
 */
const ROUTE = /^a=candidate:.* typ (srflx|relay)\b/m;

const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;
/** Out for its silence alone, longer than a reconnect goes on for. */
const droppedOf = (error: unknown) => (error as { params?: { dropped?: unknown } } | null)?.params?.dropped === true;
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
  let syncFails = 0;
  /** A subscription's offer is applied here but the media server hasn't taken my answer yet. */
  let halfDone = false;
  /** When I sent the last step that kept me in the call: none goes while the device sleeps or pauses this code. */
  let heardAt = Date.now();
  /** Keys to unsubscribe and subscribe again (`resubscribe`). */
  const stale = new Set<string>();
  /** While a rebuild opens the new session, the old connection and what it received, still playing. */
  let held: { pc: SfuPeer<T> | null; subs: Map<string, Sub> } | null = null;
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
      const ready = () => peer.iceGatheringState === "complete" || ROUTE.test(peer.localDescription?.sdp ?? "");
      if (ready()) return resolve();
      const done = () => {
        clearTimeout(timer);
        peer.removeEventListener("icecandidate", check);
        peer.removeEventListener("icegatheringstatechange", check);
        resolve();
      };
      const check = () => {
        if (ready()) done();
      };
      const timer = setTimeout(done, gatherMs);
      peer.addEventListener("icecandidate", check);
      peer.addEventListener("icegatheringstatechange", check);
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

  /** A published track as a publishing step names it. */
  const named = ([name, p]: [TrackName, Published<T>]) => ({
    mid: p.transceiver?.mid ?? "",
    name,
    ...(p.layers ? { layers: p.layers.map((l) => l.rid) } : {}),
  });

  const openSession = async () => {
    const next = deps.createPeer(ice.iceServers);
    next.addEventListener("connectionstatechange", onConnection);
    pc = next;
    const mine = [...published];
    for (const [, p] of mine) addTo(next, p);
    // A rebuild names the session it replaces: if my other device took the call meanwhile, it says so.
    const replaces = sessionId ? { sessionId } : {};
    let request: MediaRequest = { op: "open", ...replaces };
    if (mine.length) request = { op: "open", ...replaces, offer: await offerOf(next), tracks: mine.map(named) };
    const sentAt = Date.now();
    const res = (await deps.media(request)) as Extract<MediaResponse, { op: "open" }>;
    heardAt = sentAt;
    sessionId = res.sessionId;
    if (res.answer) await next.setRemoteDescription(res.answer);
    takeList(res);
    return res;
  };

  /**
   * After a rebuild's open, mine that the media list doesn't show (others would never get them, though this device
   * sends them) are published again on the new connection.
   */
  const republishMissing = async (opened: CallMediaList) => {
    const listed = new Set(opened.tracks.filter((t) => t.identity === deps.identity).map((t) => t.name));
    const missing = [...published].filter(([name, p]) => !listed.has(name) && p.transceiver?.mid);
    if (!missing.length) return;
    const p = peer();
    const offer = await offerOf(p);
    const res = (await deps.media({ op: "publish", sessionId, offer, tracks: missing.map(named) })) as { answer: Sdp };
    await p.setRemoteDescription(res.answer);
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
    const drop = [...subs].filter(([key, s]) => want.get(key)?.gen !== s.gen || stale.has(key));
    stale.clear();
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
    halfDone = true;
    await p.setRemoteDescription(res.offer);
    await p.setLocalDescription(await p.createAnswer());
    await gathered(p);
    await deps.media({ op: "answer", sessionId, answer: local(p) });
    halfDone = false;
    const byMid = new Map(p.getTransceivers().map((t) => [t.mid, t]));
    for (const s of fresh) {
      const t = byMid.get(s.mid);
      if (t) tracks.emit(s.identity, s.name, t.receiver.track);
    }
  };

  const end = (why: "ended" | "moved" | "removed" | "away" = "ended") => {
    if (closed) return;
    closed = true;
    stopTimers();
    pc?.close();
    held?.pc?.close();
    status = why;
    statuses.emit(why);
  };

  /**
   * Ends the session when `error` says the call is over for this device; false when it doesn't. Let go for not being
   * heard (the network was down, or the device slept or paused this code), a new join (`refresh`) brings me back. Only
   * core tells that from a Leave or a removal: how long I was silent says nothing of either.
   */
  const over = (error: unknown) => {
    const code = String(codeOf(error));
    if (code === GONE && deps.refresh) {
      if (Date.now() - heardAt <= RECONNECT_LIMIT_MS) return false;
      end("away");
    } else if (code === REPLACED) end("moved");
    else if (code === NOT_IN) end(droppedOf(error) ? "away" : "removed");
    else if (ENDED.has(code)) end();
    else return false;
    return true;
  };

  /** A step that failed left the session in an unknown state: the call ended, or the session is built again. */
  const failed = (error: unknown) => {
    if (closed || over(error)) return;
    rebuild(needsJoin(error));
  };
  /** A new join comes before the new session. */
  const needsJoin = (error: unknown) => codeOf(error) === GONE;

  /** A subscription step failed: tried again shortly while nothing was half done, else (or past a few) rebuilt. */
  const syncFailed = (error: unknown) => {
    if (closed || over(error)) return;
    if (halfDone || needsJoin(error) || ++syncFails > SYNC_TRIES) {
      halfDone = false;
      syncFails = 0;
      return rebuild(needsJoin(error));
    }
    clearTimeout(subTimer);
    subTimer = setTimeout(scheduleSync, Math.min(SUB_RETRY_MS * 2 ** syncFails, 10_000));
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
    }).then(() => {
      syncFails = 0;
    }, syncFailed);
  };

  /** `fresh`: the voice service lost my session (it restarted), so a new join comes first. */
  function rebuild(fresh = false) {
    if (closed || rebuilding) return;
    rebuilding = true;
    clearTimeout(dropTimer);
    dropTimer = undefined;
    // My own connection still up and its session kept (a step failed, not the network): no Reconnecting. The voice
    // service drops the old session once the new one opens, so voices pause for the new connection's setup.
    if (fresh || pc?.connectionState !== "connected") setStatus("reconnecting");
    const attempt = (n: number) => {
      run(async () => {
        if (closed) return;
        if (!held) {
          held = { pc, subs: new Map(subs) };
          pc?.removeEventListener("connectionstatechange", onConnection);
        } else if (pc && pc !== held.pc) pc.close();
        pc = null;
        subs.clear();
        halfDone = false;
        if (fresh || ice.expiresAt - Date.now() < ICE_EARLY_MS) {
          // A failed join keeps the servers we have, unless it says the call is over for me.
          await refreshIce().catch((error) => {
            const code = String(codeOf(error));
            if (ENDED.has(code) || code === NOT_IN || code === REPLACED) throw error;
          });
          if (closed) return;
        }
        await republishMissing(await openSession());
        await sync();
        const old = held;
        held = null;
        old?.pc?.close();
        // A track the new session receives replaced the old one in place already; one it doesn't goes now.
        for (const [key, s] of old?.subs ?? []) if (!subs.has(key)) tracks.emit(s.identity, s.name, null);
      }).then(
        () => {
          rebuilding = false;
          syncFails = 0;
          if (closed) return;
          setStatus("connected");
          // A new session is listed as sending sound: a microphone that is off says so now, not with the next heartbeat.
          if (!state.mic) sendState();
          scheduleSync();
        },
        (error) => {
          if (closed || over(error)) return;
          setStatus("reconnecting");
          fresh ||= needsJoin(error);
          retryTimer = setTimeout(() => attempt(n + 1), Math.min(1000 * 2 ** n, 10_000));
        },
      );
    };
    attempt(0);
  }

  let micTurns = 0;
  const sendState = (micTurned = false) => {
    if (closed) return;
    if (micTurned) micTurns++;
    run(async () => {
      if (rebuilding) return;
      const sentAt = Date.now();
      const res = (await deps.media({ op: "state", sessionId, ...state })) as Extract<MediaResponse, { op: "state" }>;
      heardAt = sentAt;
      takeList(res);
    })
      .catch((error) => {
        // A heartbeat that didn't arrive is sent again in 10 s; only a lost or taken session, or an ended call, matter.
        const code = String(codeOf(error));
        if (ENDED.has(code) || code === NOT_IN || code === GONE || code === REPLACED) failed(error);
      })
      .finally(() => {
        if (micTurned) micTurns--;
      });
  };
  const heartbeat = setInterval(() => sendState(), HEARTBEAT_MS);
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
    get micPending() {
      return micTurns > 0;
    },
    publish: (name, track, layers) =>
      negotiate(async () => {
        const p: Published<T> = { track, ...(layers ? { layers } : {}), transceiver: null };
        published.set(name, p);
        const pcNow = peer();
        addTo(pcNow, p);
        try {
          const offer = await offerOf(pcNow);
          const res = (await deps.media({
            op: "publish",
            sessionId,
            offer,
            tracks: [named([name, p])],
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
      const micTurned = next.mic !== state.mic;
      state = { ...next };
      sendState(micTurned);
    },
    want(identity, name, layer) {
      if (name === "mic") return;
      const key = keyOf(identity, name);
      if (layer) wanted.set(key, layer);
      else wanted.delete(key);
      scheduleSync();
    },
    resubscribe(identity, name) {
      const key = keyOf(identity, name);
      if (!subs.has(key)) return;
      stale.add(key);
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
      held?.pc?.close();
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
