import type { CallMediaList, CallTrack, CallView, MediaRequest, MediaResponse, Sdp } from "@agenteschat/client";
import type { RTCPeerConnection } from "@livekit/react-native-webrtc";
import * as Network from "expo-network";
import { serverUrl } from "@/lib/server";
import { ADA_ID, ORG_ID } from "../../web/test/fake-api";
import { current } from "./world";
import { DM_ADA_ID, NORTH_ID } from "./worlds";

/**
 * Calls of the made-up workspace: the server's calls routes and its media server, answered inside the app. The media is
 * a second peer connection here, so the app's own room, timers, sound session and Android service run as in any call.
 *
 * A call's id is its script, words with `_` between: its workspace (`acme`, `north`), its conversation's id, then
 * `ada` and `joao` (who is in it), `rings` (it rings me: its link with `?answer=1` joins it), `slow8` (my seat in it
 * takes 8 s to come), `thinks` (Ada, all the time), `ends20` (it ends 20 s after I came in), `lost20` (from then on
 * every request fails), `hangs20` (from then on none is answered), `records5` (it records) and `adds20` (the app goes
 * on to add an account). Off the network nothing answers either, and as the media server does it lets go of a phone it
 * hasn't heard for `PRESENCE_MS`. Each request is one line of the log:
 * `[call] <what> <ms since I came in> <place it was sent as>`.
 */
const ORGS: Record<string, string> = { acme: ORG_ID, north: NORTH_ID };

interface Live {
  startedAt: string;
  joinedAt: number;
  me: "ringing" | "joining" | "in" | "left";
  over: "ended" | "lost" | "hangs" | null;
  /** When the media server last heard me. */
  heardAt: number;
  /** The media server's end of the call, and the voices I asked for on it. */
  far: RTCPeerConnection | null;
  version: number;
}
const lives = new Map<string, Live>();
const PRESENCE_MS = 30_000;

const wordsOf = (callId: string) => callId.split("_").slice(2);
/** The number after a word (`ends20`), in ms; null without the word. */
const after = (callId: string, word: string) => {
  const said = wordsOf(callId).find((w) => new RegExp(`^${word}\\d+$`).test(w));
  return said ? Number(said.slice(word.length)) * 1000 : null;
};

function liveOf(callId: string): Live {
  let live = lives.get(callId);
  if (!live) {
    const me = wordsOf(callId).includes("rings") ? "ringing" : "left";
    const now = Date.now();
    const startedAt = new Date(now).toISOString();
    live = { startedAt, joinedAt: now, me, over: null, heardAt: now, far: null, version: 0 };
    lives.set(callId, live);
  }
  return live;
}

const others = (callId: string) =>
  wordsOf(callId).flatMap((w) => (w === "ada" ? [`a:${ADA_ID}`] : w === "joao" ? ["u:u-joao"] : []));

function viewOf(callId: string): CallView {
  const live = liveOf(callId);
  const channelId = callId.split("_")[1] ?? "";
  const joinedAt = live.startedAt;
  const records = after(callId, "records");
  const recordsAt = live.joinedAt + (records ?? 0);
  return {
    id: callId,
    channelId,
    kind: channelId === DM_ADA_ID ? "dm" : "channel",
    state: live.over === "ended" ? "ended" : "live",
    startedAt: live.startedAt,
    endedAt: null,
    endReason: null,
    ...(records !== null && live.me === "in" && Date.now() > recordsAt
      ? { recording: { id: "r", state: "recording" as const, startedAt: new Date(recordsAt).toISOString() } }
      : {}),
    participants: [
      ...others(callId).map((who) => ({
        kind: who.startsWith("a:") ? ("agent" as const) : ("person" as const),
        id: who.slice(2),
        state: "in" as const,
        voice: who.startsWith("a:") ? ("on" as const) : null,
        joinedAt,
      })),
      { kind: "person", id: current().user?.id ?? "", state: live.me, voice: null },
    ],
  };
}

/** Told on every live connection of the call's workspace, as the server does: `scope` me, or whoever reads the channel. */
function tell(callId: string, event: { type: string; [key: string]: unknown }, to: { channelId: string } | "me") {
  const org = ORGS[callId.split("_")[0] ?? ""] ?? "";
  for (const socket of current().sockets.sockets)
    if (!socket.closed && socket.url.includes(org))
      socket.push({ type: "event", ...(to === "me" ? { scope: "user" } : to), event });
}

/** Nobody but an agent sends a voice: theirs is a track with nothing on it, and João's microphone is off. */
function listOf(callId: string): CallMediaList {
  const live = liveOf(callId);
  const tracks: CallTrack[] = others(callId).map((identity) => ({
    identity,
    name: "mic",
    gen: 1,
    muted: identity.startsWith("u:"),
    layers: [],
  }));
  return { version: ++live.version, members: others(callId), tracks, marks: {} };
}

/** A description is sent whole: its ways in are all found first. */
async function described(far: RTCPeerConnection, description: unknown): Promise<Sdp> {
  await far.setLocalDescription(description as never);
  for (let i = 0; i < 20 && far.iceGatheringState !== "complete"; i++) await new Promise((r) => setTimeout(r, 100));
  return { type: far.localDescription?.type as Sdp["type"], sdp: far.localDescription?.sdp ?? "" };
}

function letGo(live: Live) {
  live.far?.close();
  live.far = null;
}

async function media(callId: string, req: MediaRequest): Promise<MediaResponse> {
  const live = liveOf(callId);
  const answer = async (offer: Sdp) => {
    await live.far?.setRemoteDescription(offer);
    return live.far ? described(live.far, await live.far.createAnswer()) : offer;
  };
  switch (req.op) {
    case "open": {
      // Required here: it registers the native module as it loads, which only a call does.
      const webrtc = require("@livekit/react-native-webrtc") as typeof import("@livekit/react-native-webrtc");
      letGo(live);
      live.far = new webrtc.RTCPeerConnection({});
      live.me = "in";
      const ends = after(callId, "ends");
      const adds = after(callId, "adds");
      if (adds !== null)
        setTimeout(() => {
          const { addAccount } = require("@/features/server") as typeof import("@/features/server");
          void addAccount(serverUrl());
        }, adds);
      if (ends !== null)
        setTimeout(() => {
          live.over = "ended";
          letGo(live);
          const call = viewOf(callId);
          tell(callId, { type: "call.ended", call }, "me");
          tell(callId, { type: "call.ended", call }, { channelId: call.channelId });
        }, ends);
      for (const over of ["lost", "hangs"] as const) {
        const ms = after(callId, over);
        if (ms !== null)
          setTimeout(() => {
            live.over = over;
            letGo(live);
          }, ms);
      }
      const sdp = req.offer ? await answer(req.offer) : null;
      return { op: "open", sessionId: `s-${Date.now()}`, answer: sdp, ...listOf(callId) };
    }
    case "publish":
    case "unpublish":
      return { op: req.op, answer: await answer(req.offer) };
    case "subscribe": {
      const far = live.far;
      if (!far) return { op: "subscribe", offer: null, tracks: [] };
      const made = req.tracks.map((t) => ({ ...t, line: far.addTransceiver("audio", { direction: "sendonly" }) }));
      const offer = await described(far, await far.createOffer({}));
      return {
        op: "subscribe",
        offer,
        tracks: made.map(({ identity, name, line }) => ({ identity, name, mid: line.mid })),
      };
    }
    case "answer":
      await live.far?.setRemoteDescription(req.answer);
      return { op: "answer" };
    case "state":
      console.log(`[call] mic ${req.mic ? "on" : "off"}`);
      if (wordsOf(callId).includes("thinks")) {
        const events = [{ from: `a:${ADA_ID}`, kind: "activity", activity: "thinking" }];
        tell(callId, { type: "call.room", callId, events }, "me");
      }
      return { op: "state", ...listOf(callId) };
    case "close":
      letGo(live);
      return { op: "close" };
    default:
      return { op: req.op };
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = (status: number, code: string) => json({ error: { code, message: code } }, status);
const join = () => ({ kind: "sfu", iceServers: [], expiresAt: new Date(Date.now() + 3_600_000).toISOString() });

/** The server's answer to one of the calls' requests, or null for any other address. */
export async function callAnswer(input: string, init: RequestInit = {}, place = ""): Promise<Response | null> {
  const path = input.replace(/^https?:\/\/[^/]+/, "").split("?")[0] ?? "";
  if (path === "/api/app/calls/ringing") return json({ rings: [], over: null });
  const [, org = "", rest = ""] = /^\/api\/app\/organizations\/([^/]+)\/(.+)$/.exec(path) ?? [];
  const starts = /^channels\/([^/]+)\/call$/.exec(rest)?.[1];
  if (starts) {
    const id = `${org === NORTH_ID ? "north" : "acme"}_${starts}_${starts === DM_ADA_ID ? "ada" : "ada_joao"}`;
    lives.delete(id);
    liveOf(id).me = "joining";
    return json({ call: viewOf(id), join: join() });
  }
  if (rest === "calls/available") return json({ available: true, guests: true });
  if (rest === "calls/live" || rest === "calls/presence") return json([]);
  const [, name = "", step = "get"] = /^calls\/([^/]+)(?:\/(.+))?$/.exec(rest) ?? [];
  if (!name) return null;
  const callId = decodeURIComponent(name);
  const live = liveOf(callId);
  const req = step === "media/steps" ? (JSON.parse(String(init.body)) as MediaRequest) : null;
  if (req?.op === "open" || step === "token") live.joinedAt = Date.now();
  console.log(`[call] ${req?.op ?? step} ${Date.now() - live.joinedAt} ${place}`);
  // Another workspace has no such call: asked there, the log says so too.
  if (ORGS[callId.split("_")[0] ?? ""] !== org) {
    console.log(`[call] astray ${step}`);
    return refuse(404, "call.not_found");
  }
  const offline = (await Network.getNetworkStateAsync()).isConnected === false;
  if (live.over === "hangs") return new Promise(() => undefined);
  if (live.over === "lost" || offline) throw new TypeError("Network request failed");
  if (step === "get") return json(viewOf(callId));
  if (live.over) return refuse(409, "call.ended");
  if (req) {
    // Unheard for as long as the media server waits, I am out of the call until I join anew. The media is still up here.
    if (Date.now() - live.heardAt > PRESENCE_MS) return refuse(409, "call.media_gone");
    if (live.me === "left") return refuse(403, "call.not_in");
    live.heardAt = Date.now();
    return json(await media(callId, req));
  }
  if (step === "token") {
    const slow = after(callId, "slow");
    if (slow !== null) await new Promise((r) => setTimeout(r, slow));
    live.me = "joining";
    live.heardAt = Date.now();
    return json(join());
  }
  if (step === "leave") {
    live.me = "left";
    letGo(live);
  }
  return new Response(null, { status: 204 });
}
