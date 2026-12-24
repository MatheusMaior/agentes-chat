import { sseData } from "@agenteschat/providers/sse";
import { enc, type FetchLike, parseResponse } from "../api/http";
import type { SocketLike } from "../realtime/connection";
import type { MeetingAgent, MeetingSession, RecorderSession } from "./types";

/**
 * A hidden view's one way to the server (a call's recording, an outside meeting's page): its own prefix with its own
 * token, never the app's cookie, and nothing else. Every other request the app's code might make there is refused
 * here, before the network.
 */
export const RECORDER_API = "/api/recorder/v1/";
export const MEETING_API = "/api/meeting/v1/";

/** `window.__agentesRecorder`: the token the recorder put there before the page loaded, and what the page tells it. */
export interface RecorderHandle {
  token: string;
  /** Media is connected and the first members are drawn: capture may start. */
  ready?: boolean;
  /** The call ended or the recording was stopped: capture may stop. */
  ended?: boolean;
}

/** `window.__agentesMeeting`: what the meeting's guest put there before the page loaded, and what the page tells it. */
export interface MeetingHandle {
  token: string;
  /** What the stage's document must be called: the guest shares the window by it. */
  title: string;
  /** The camera's page: its media is connected and its picture drawn, so the guest may ask to be let in. */
  ready?: boolean;
  /** The meeting is over: the guest leaves. */
  ended?: boolean;
  /** The camera's page: the agent talks or is about to, so the guest's microphone is open there; closed otherwise. */
  talking?: boolean;
  /** The camera's page: someone asked for the agent's camera, so the guest turns its own on; off otherwise. */
  camera?: boolean;
  /** The stage's page: something is drawn for the meeting to see. */
  showing?: boolean;
}

export interface HiddenViewClient<Session> {
  session(): Promise<Session>;
  /** Signaling for an `sfu` join, the same body and answer as a person's `…/calls/{callId}/media`. */
  media<R>(request: object): Promise<R>;
  /**
   * The call's events: each server-sent event's data is the same JSON a person in the call gets (`call.updated`,
   * `call.media`, `call.room`), or one of the view's own (`recorder.stop`, `meeting.changed`). Reconnects until
   * `signal` aborts, or until the server refuses the token (`VIEW_REFUSED`, then nothing more).
   */
  events(listener: (event: { type: string }) => void, signal: AbortSignal): Promise<void>;
  /** A `fetch` for the app's own API client: the view's routes with its token, everything else refused. */
  fetch: FetchLike;
  /** The socket of what the call shows, watch only, opened with the token: an agent's computer or its live file. */
  socket(url: string): SocketLike;
  /** The address of a picture or a font of the live file the call shows (`LiveApi.assetUrl`). */
  assetUrl(orgId: string, fileId: string, assetId: string): string;
}

export type RecorderClient = HiddenViewClient<RecorderSession>;

export const RECORDER_STOP = "recorder.stop";
/** The meeting changed (`{ meeting }`), or is over for its page. */
export const MEETING_CHANGED = "meeting.changed";
export const MEETING_ENDED = "ended";
/** The view's token opens nothing any more. */
export const VIEW_REFUSED = "view.refused";
/** The sockets' subprotocol for a hidden view; the token is the second. */
export const RECORDER_SOCKET_PROTOCOL = "agentes.recorder";
/** An agent's desktop state as the app asks it, answered by the view's own route. */
const DESKTOP_STATUS = /^\/api\/app\/organizations\/[^/]+\/agents\/([^/]+)\/desktop$/;
/** A live file as the app asks it (itself, its state, its fonts), answered for the one the view shows. */
const FILE = /^\/api\/app\/organizations\/[^/]+\/artifacts\/([^/]+(?:\/(?:live|fonts))?)$/;
const SOCKETS = new Set(["/api/desktop", "/api/live"]);
/** How long the events wait before connecting again after a drop (ms). */
export const RECORDER_EVENTS_RETRY_MS = 2000;

export class RecorderRefused extends Error {
  constructor(readonly path: string) {
    super(`not a route of this view: ${path}`);
  }
}

const pathOf = (input: string) => {
  try {
    return new URL(input, "http://recorder.invalid").pathname;
  } catch {
    return input;
  }
};

const browserFetch: FetchLike = (input, init) => fetch(input, init);

export const createRecorderClient = (token: string, send = browserFetch): RecorderClient =>
  hiddenViewClient<RecorderSession>(RECORDER_API, token, send);

export type MeetingClient = ReturnType<typeof createMeetingClient>;

export function createMeetingClient(token: string, send = browserFetch) {
  const client = hiddenViewClient<MeetingSession>(MEETING_API, token, send);
  return {
    ...client,
    /** An agent at work in what the meeting is shown: its name and look. */
    agent: async (id: string) => parseResponse<MeetingAgent>(await client.fetch(`${MEETING_API}agents/${enc(id)}`, {})),
  };
}

function hiddenViewClient<Session>(prefix: string, token: string, send: FetchLike): HiddenViewClient<Session> {
  const guarded: FetchLike = (asked, init) => {
    const desktop = DESKTOP_STATUS.exec(pathOf(asked))?.[1];
    const file = FILE.exec(pathOf(asked))?.[1];
    const input = desktop ? `${prefix}desktop/${desktop}` : file ? `${prefix}files/${file}` : asked;
    if (!pathOf(input).startsWith(prefix)) return Promise.reject(new RecorderRefused(input));
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    // The file's answer sets the cookie its pictures and fonts are loaded with.
    return send(input, { ...init, headers, credentials: file ? "same-origin" : "omit" });
  };
  const json = async <T>(path: string, init: RequestInit = {}) =>
    parseResponse<T>(await guarded(`${prefix}${path}`, init));
  return {
    fetch: guarded,
    socket(url) {
      if (!SOCKETS.has(pathOf(url))) throw new RecorderRefused(url);
      return new WebSocket(url, [RECORDER_SOCKET_PROTOCOL, token]) as unknown as SocketLike;
    },
    assetUrl: (_orgId, fileId, assetId) => `${prefix}files/${enc(fileId)}/assets/${enc(assetId)}`,
    session: () => json<Session>("session"),
    media: <R>(request: object) =>
      json<R>("media", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      }),
    async events(listener, signal) {
      while (!signal.aborted) {
        try {
          const res = await guarded(`${prefix}events`, { signal, headers: { accept: "text/event-stream" } });
          if (res.status === 401) return listener({ type: VIEW_REFUSED });
          if (!res.ok || !res.body) throw new Error(`events: ${res.status}`);
          for await (const data of sseData(res.body)) {
            try {
              const event = JSON.parse(data) as { type?: unknown };
              if (event && typeof event.type === "string") listener(event as { type: string });
            } catch {
              // A line this build can't read: the next one still counts.
            }
          }
        } catch {
          if (signal.aborted) return;
        }
        if (signal.aborted) return;
        await new Promise((ok) => setTimeout(ok, RECORDER_EVENTS_RETRY_MS));
      }
    },
  };
}
