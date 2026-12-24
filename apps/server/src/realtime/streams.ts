import { isTerminalSize, OWN_TERMINAL_GROUP, STREAM_CLOSE, type StreamRequest } from "@agenteschat/adapters";
import type { Config } from "@agenteschat/config";
import type { Database } from "@agenteschat/db";
import {
  ForbiddenError,
  meetingAgentViewer,
  NotFoundError,
  type RunnerLink,
  recorderAgentViewer,
  requireCodeSession,
  SHARED_SEAT,
  type Stream,
  type StreamBroker,
  type StreamInput,
  type StreamSocket,
  surfaceViewSession,
  UnauthorizedError,
} from "@agenteschat/engine";
import type { Auth } from "../auth";
import { allowedOrigins, requestOriginAllowed } from "../routes/app/context";
import { personUpgrade, UUID } from "./ws";

/**
 * Agents' desktops and terminals (ADR 0058 §11), relayed by the engine's
 * stream broker:
 *
 * - `GET /api/desktop?orgId&agentId&mode=watch|control` (raw RFB, binary; an
 *   older app's `keyboard` is ignored; `switch=1`: its mode may change in place,
 *   ADR 0058 §17; `preview=1`: a browser card's view, watch only, never
 *   switched, ADR 0058 §7) and
 *   `GET /api/terminal?orgId&agentId&cols&rows` (the shell's bytes; text
 *   frames: `resize` out, `exit` in; `session`: a code session of that agent,
 *   whose worktree it starts in and whose terminals it counts among, ADR 0215
 *   §4; without it, among the agent's own folder's) and
 *   `GET /api/phone-screen?orgId&phoneId&mode=watch|control` (a phone's screen: its pictures, binary or with
 *   `text=1` base64 text for the phone app; text frames: `ack`, and in control `tap`, `swipe`, `text`, `key`;
 *   `session`: a code session the person reads, whose consent may let them watch the phone, ADR 0215 §18)
 *   are a person's sockets (`seat=shared` on the first two: the right hand's shared place instead of the person's
 *   own, ADR 0175), refused before
 *   the upgrade like `/api/ws` (401 without a session, 403 for a foreign
 *   Origin or a non-member, 400 for bad parameters). After it, a refusal is a
 *   close code the panel turns into a state (`STREAM_CLOSE`).
 *   A page opened from an outside chat (ADR 0187 §12) has no session: it names `agentes.view` as the socket's first
 *   subprotocol and its secret as the second, and gets its own agent's desktop alone, as the linked person.
 *   A call's recording view names `agentes.recorder` and the recording's secret the same way, and gets the desktop of
 *   an agent in that call, watch only, as the person who started the recording.
 * - `GET /api/machines/stream` is the runner's data socket for one stream: a
 *   request with an Origin is refused, so no web page opens one. Its first
 *   frame, `stream.hello`, carries the machine's token and the stream's id.
 *
 * Matched exactly: the desktop app's own downloads live under `/api/desktop/…`.
 */
export const STREAM_PATHS = {
  desktop: "/api/desktop",
  terminal: "/api/terminal",
  phone: "/api/phone-screen",
  data: "/api/machines/stream",
} as const;

/** A person's desktop or terminal socket. */
export interface ViewerSocketData {
  kind: "stream.viewer";
  input: StreamInput & { sessionToken: string };
  /** A page opened from an outside chat: its secret stands where a session would, and is checked the same way. */
  viewSecret?: string;
  /** A call's recording view: the recording's secret, checked again as a session would be. */
  recorderToken?: string;
  stream: Stream | null;
  sessionValidatedAt: number;
  sessionCheckInFlight: Promise<boolean> | null;
  sessionCheckStartedAt: number;
  sessionTimer: ReturnType<typeof setInterval> | null;
}

/** A runner's data socket. */
export interface DataSocketData {
  kind: "stream.data";
  link: RunnerLink | null;
}

export type StreamSocketData = ViewerSocketData | DataSocketData;
type Socket = Bun.ServerWebSocket<StreamSocketData>;

const socketOf = (ws: Socket): StreamSocket => ({
  send: (data) => {
    ws.send(data);
  },
  close: (code, reason) => ws.close(code, reason),
  buffered: () => ws.getBufferedAmount(),
  ping: () => {
    ws.ping();
  },
});

const upgraded = (ok: boolean) => (ok ? undefined : new Response("WebSocket upgrade failed", { status: 400 }));
const SESSION_RECHECK_MS = 15_000;
const SESSION_FRAME_RECHECK_MS = 2_000;

/** The subprotocol a page opened from an outside chat names first; its secret is the second. */
export const VIEW_PROTOCOL = "agentes.view";

/** The secret of a view page's socket, from its subprotocols (a browser's socket sends no header of its own). */
export function viewSocketSecret(headers: Headers): string | null {
  const [first, secret] = (headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim());
  return first === VIEW_PROTOCOL && secret && /^[A-Za-z0-9_-]{20,200}$/.test(secret) ? secret : null;
}

/** The subprotocol a call's recording view names first; the recording's secret is the second. */
export const RECORDER_PROTOCOL = "agentes.recorder";

/** The recording's secret of a recording view's socket, from its subprotocols. */
export function recorderSocketToken(headers: Headers): string | null {
  const [first, token] = (headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim());
  return first === RECORDER_PROTOCOL && token && /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{20,200}$/i.test(token) ? token : null;
}

/** What a viewer's address asks for; null when it is malformed. */
function viewerRequest(path: string, q: URLSearchParams): StreamRequest | null {
  const mode = q.get("mode");
  if (path === STREAM_PATHS.desktop) return mode === "watch" || mode === "control" ? { kind: "desktop", mode } : null;
  if (path === STREAM_PATHS.phone) {
    const phoneId = q.get("phoneId") ?? "";
    return UUID.test(phoneId) && (mode === "watch" || mode === "control") ? { kind: "phone", mode, phoneId } : null;
  }
  const cols = Number(q.get("cols"));
  const rows = Number(q.get("rows"));
  return isTerminalSize(cols, rows) ? { kind: "terminal", cols, rows } : null;
}

/**
 * The code session an address names (`session=`), for whoever reads its conversation; or why not, before the upgrade
 * like the rest of the address.
 */
async function readCodeSession(db: Database, userId: string, orgId: string, sessionId: string) {
  if (!UUID.test(sessionId)) return new Response("session is a code session's id", { status: 400 });
  try {
    return await requireCodeSession(db, userId, orgId, sessionId);
  } catch (error) {
    if (error instanceof NotFoundError) return new Response("No such code session", { status: 404 });
    if (error instanceof ForbiddenError) return new Response("You can't read this code session", { status: 403 });
    throw error;
  }
}

/**
 * A code session's terminal (ADR 0215, `session=`): the session, whose terminals it counts among (its group, ADR 0215
 * §4), and the folder it starts in, the session's worktree relative to the agent's folder, for whoever reads the
 * session, of that agent, once its worktree is ready; or why not, before the upgrade like the rest of the address. Who
 * may open the terminal at all is the stream's own check after it.
 */
async function sessionFolder(db: Database, userId: string, orgId: string, agentId: string, sessionId: string) {
  const row = await readCodeSession(db, userId, orgId, sessionId);
  if (row instanceof Response) return row;
  if (row.agentId !== agentId) return new Response("The code session is another agent's", { status: 400 });
  if (row.worktreeState !== "ready" || !row.worktreePath) {
    return new Response("The code session's worktree isn't ready", { status: 409 });
  }
  return { sessionId: row.id, cwd: row.worktreePath };
}

export function createStreamSockets(deps: { db: Database; auth: Auth; config: Config; broker: StreamBroker }) {
  const origins = allowedOrigins(deps.config);
  const { broker } = deps;

  const closeViewer = (ws: Socket, code: number, reason: string) => {
    if (ws.data.kind !== "stream.viewer" || ws.readyState !== 1) return;
    if (ws.data.stream) broker.close(ws.data.stream, code, reason);
    if (ws.readyState === 1) ws.close(code, reason);
  };

  /**
   * The person behind a view page's secret, for a socket to the screen that page shows and nothing else: that
   * agent's desktop, watched, or controlled once the person took control on the page. Null for anything else.
   */
  async function viewPerson(secret: string, orgId: string, agentId: string, request: StreamRequest | null) {
    const view = await surfaceViewSession(deps.db, secret).catch(() => null);
    if (view?.kind !== "screen" || view.orgId !== orgId || view.targetId !== agentId) return null;
    if (request?.kind !== "desktop" || (request.mode === "control" && !view.control)) return null;
    return { id: view.userId, control: view.control === true };
  }

  /** The person a hidden view (a recording's, an outside meeting's page) watches an agent's desktop as; null for anything else. */
  async function hiddenViewer(token: string, orgId: string, agentId: string, request: StreamRequest | null) {
    if (request?.kind !== "desktop" || request.mode !== "watch") return null;
    const refusedIsNull = (error: unknown) => {
      if ([UnauthorizedError, ForbiddenError, NotFoundError].some((refusal) => error instanceof refusal)) return null;
      throw error;
    };
    const viewer =
      (await recorderAgentViewer({ db: deps.db }, token, agentId).catch(refusedIsNull)) ??
      (await meetingAgentViewer({ db: deps.db }, token, agentId).catch(refusedIsNull));
    return viewer?.orgId === orgId && !viewer.busy ? viewer : null;
  }

  async function liveViewerSession(ws: Socket, force = false): Promise<boolean> {
    const data = ws.data;
    if (data.kind !== "stream.viewer" || ws.readyState !== 1) return false;
    if (!force && Date.now() - data.sessionValidatedAt < SESSION_FRAME_RECHECK_MS) return true;
    if (data.sessionCheckInFlight) {
      if (force && Date.now() - data.sessionCheckStartedAt >= SESSION_RECHECK_MS) {
        closeViewer(ws, STREAM_CLOSE.internal, "session unavailable");
        return false;
      }
      return data.sessionCheckInFlight;
    }
    data.sessionCheckStartedAt = Date.now();
    const check = (async () => {
      try {
        if (data.recorderToken) {
          const { orgId, agentId, request } = data.input;
          if (!(await hiddenViewer(data.recorderToken, orgId, agentId, request))) {
            closeViewer(ws, STREAM_CLOSE.forbidden, "not_shown");
            return false;
          }
          data.sessionValidatedAt = Date.now();
          return true;
        }
        if (data.viewSecret) {
          const { orgId, agentId, request } = data.input;
          if (!(await viewPerson(data.viewSecret, orgId, agentId, request))) {
            closeViewer(ws, STREAM_CLOSE.forbidden, "view closed");
            return false;
          }
          data.sessionValidatedAt = Date.now();
          return true;
        }
        const { internalAdapter } = await deps.auth.$context;
        const found = await internalAdapter.findSession(data.input.sessionToken);
        if (!found || found.session.userId !== data.input.userId || found.session.expiresAt <= new Date()) {
          closeViewer(ws, STREAM_CLOSE.forbidden, "session revoked");
          return false;
        }
        data.sessionValidatedAt = Date.now();
        return true;
      } catch {
        closeViewer(ws, STREAM_CLOSE.internal, "session unavailable");
        return false;
      }
    })();
    data.sessionCheckInFlight = check;
    try {
      return await check;
    } finally {
      data.sessionCheckInFlight = null;
      data.sessionCheckStartedAt = 0;
    }
  }

  return {
    paths: new Set<string>(Object.values(STREAM_PATHS)),

    async upgrade(req: Request, server: Bun.Server<StreamSocketData>): Promise<Response | undefined> {
      const url = new URL(req.url);
      if (url.pathname === STREAM_PATHS.data) {
        if (req.headers.get("origin")) return new Response("Browsers can't connect here", { status: 403 });
        return upgraded(server.upgrade(req, { data: { kind: "stream.data", link: null } }));
      }
      const q = url.searchParams;
      const orgId = q.get("orgId") ?? "";
      const recorderToken = recorderSocketToken(req.headers);
      if (recorderToken) {
        if (!(await requestOriginAllowed(deps.db, origins, req.headers))) {
          return new Response("Cross-origin WebSocket refused", { status: 403 });
        }
        const agentId = q.get("agentId") ?? "";
        const request = viewerRequest(url.pathname, q);
        const viewer = await hiddenViewer(recorderToken, orgId, agentId, request).catch(() => undefined);
        if (viewer === undefined) return new Response("Try again in a moment", { status: 503 });
        if (!viewer || !request) return new Response("This view can't open that", { status: 403 });
        const data: ViewerSocketData = {
          kind: "stream.viewer",
          input: {
            userId: viewer.userId,
            orgId,
            agentId,
            request,
            sessionToken: "",
            preview: true,
            recording: viewer.recording,
            ...(viewer.shared ? { shared: true } : {}),
          },
          recorderToken,
          stream: null,
          sessionValidatedAt: 0,
          sessionCheckInFlight: null,
          sessionCheckStartedAt: 0,
          sessionTimer: null,
        };
        return upgraded(server.upgrade(req, { data, headers: { "Sec-WebSocket-Protocol": RECORDER_PROTOCOL } }));
      }
      const viewSecret = viewSocketSecret(req.headers);
      if (viewSecret) {
        if (!(await requestOriginAllowed(deps.db, origins, req.headers))) {
          return new Response("Cross-origin WebSocket refused", { status: 403 });
        }
        const agentId = q.get("agentId") ?? "";
        const request = viewerRequest(url.pathname, q);
        const person = await viewPerson(viewSecret, orgId, agentId, request);
        if (!person || !request) return new Response("This page can't open that", { status: 403 });
        const data: ViewerSocketData = {
          kind: "stream.viewer",
          // Watching, the stream never changes mode in place: control is a socket the page opens once it took it.
          input: {
            userId: person.id,
            orgId,
            agentId,
            request,
            sessionToken: "",
            ...(person.control ? { switches: true } : {}),
          },
          viewSecret,
          stream: null,
          sessionValidatedAt: 0,
          sessionCheckInFlight: null,
          sessionCheckStartedAt: 0,
          sessionTimer: null,
        };
        // A browser drops a socket whose server picked none of the subprotocols it named.
        return upgraded(server.upgrade(req, { data, headers: { "Sec-WebSocket-Protocol": VIEW_PROTOCOL } }));
      }
      const user = await personUpgrade(deps, origins, req, orgId);
      if (user instanceof Response) return user;
      const request = viewerRequest(url.pathname, q);
      // A phone's screen is no agent's.
      const agentId = request?.kind === "phone" ? "" : (q.get("agentId") ?? "");
      if (!request || (request.kind !== "phone" && !UUID.test(agentId))) {
        return new Response("agentId and a mode (or a terminal's cols and rows, or a phoneId) are required", {
          status: 400,
        });
      }
      // A code session's terminal starts in the session's worktree (ADR 0215) and counts among the session's terminals;
      // any other among the agent's own folder's (ADR 0215 §4). The group is the session's id as stored, not as the
      // address spelled it: the computer matches groups exactly.
      const session = q.get("session");
      if (request.kind === "terminal") {
        const folder = session === null ? null : await sessionFolder(deps.db, user.id, orgId, agentId, session);
        if (folder instanceof Response) return folder;
        if (folder) request.cwd = folder.cwd;
        request.group = folder?.sessionId ?? OWN_TERMINAL_GROUP;
      }
      // A phone's screen watched in a code session (ADR 0215 §18): only someone who reads the session names it, with
      // no agent or worktree condition. Whether the session's consent lets them watch is the stream's own check, made
      // again at every recheck.
      let codeSessionId: string | null = null;
      if (request.kind === "phone" && session !== null) {
        const row = await readCodeSession(deps.db, user.id, orgId, session);
        if (row instanceof Response) return row;
        codeSessionId = row.id;
      }
      // A terminal the app named keeps its shell (`TERMINAL_KEEP_PROTOCOL`): the person's id in front, so a name
      // reaches only that person's own.
      const keep = q.get("keep");
      if (request.kind === "terminal" && keep !== null) {
        if (!/^[A-Za-z0-9_-]{8,64}$/.test(keep)) return new Response("keep is a terminal's name", { status: 400 });
        request.keep = `${user.id}.${keep}`;
      }
      // A browser card's view of the screen (ADR 0058 §7) only watches, so it never takes a mode change either.
      const preview = request.kind === "desktop" && q.get("preview") === "1";
      if (preview && request.mode !== "watch") return new Response("A preview only watches", { status: 400 });
      const switches = !preview && request.kind === "desktop" && q.get("switch") === "1";
      const data: ViewerSocketData = {
        kind: "stream.viewer",
        input: {
          userId: user.id,
          orgId,
          agentId,
          request,
          sessionToken: user.sessionToken,
          ...(switches ? { switches } : {}),
          ...(preview ? { preview } : {}),
          ...(request.kind === "phone" && q.get("text") === "1" ? { text: true } : {}),
          ...(request.kind !== "phone" && q.get("seat") === SHARED_SEAT ? { shared: true } : {}),
          ...(codeSessionId ? { codeSessionId } : {}),
        },
        stream: null,
        sessionValidatedAt: 0,
        sessionCheckInFlight: null,
        sessionCheckStartedAt: 0,
        sessionTimer: null,
      };
      return upgraded(server.upgrade(req, { data }));
    },

    async open(ws: Socket) {
      if (ws.data.kind === "stream.data") ws.data.link = broker.accept(socketOf(ws));
      else {
        if (!(await liveViewerSession(ws, true))) return;
        if (ws.readyState !== 1) return;
        ws.data.stream = broker.open(socketOf(ws), ws.data.input);
        // A hidden view is silent while pictures reach it, and shows them to more people: always the short wait.
        const every = ws.data.recorderToken ? SESSION_FRAME_RECHECK_MS : SESSION_RECHECK_MS;
        ws.data.sessionTimer = setInterval(() => void liveViewerSession(ws, true), every);
      }
    },

    async message(ws: Socket, raw: string | Buffer) {
      if (ws.data.kind === "stream.viewer") {
        if (ws.data.stream && (await liveViewerSession(ws))) broker.fromViewer(ws.data.stream, raw);
      } else if (ws.data.link) await broker.fromRunner(ws.data.link, raw);
    },

    close(ws: Socket, code: number) {
      if (ws.data.kind === "stream.viewer") {
        if (ws.data.sessionTimer) clearInterval(ws.data.sessionTimer);
        ws.data.sessionTimer = null;
        if (ws.data.stream) broker.close(ws.data.stream, STREAM_CLOSE.normal, "the viewer left");
      } else if (ws.data.link) broker.runnerClosed(ws.data.link, code);
    },
  };
}

export type StreamSockets = ReturnType<typeof createStreamSockets>;
