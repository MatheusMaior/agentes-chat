import { randomBytes } from "node:crypto";
import {
  type AgentScope,
  type DesktopMode,
  type MachineRequest,
  OWN_TERMINAL_GROUP,
  type PhoneTarget,
  parseStreamControl,
  parseStreamHello,
  STREAM_CLOSE,
  STREAM_LIMITS,
  type StreamControl,
  type StreamHello,
  type StreamRequest,
  TERMINAL_FULL_CODES,
  TERMINALS_MACHINE_FULL,
  TERMINALS_OWN_FULL,
  TERMINALS_SESSION_FULL,
} from "@agenteschat/adapters";
import type { Database } from "@agenteschat/db";
import { type MachineHub, MachineRequestError } from "./machine-hub";
import { authenticateMachine, MachineOfflineError, MachinePausedError } from "./machines";
import { AgentHeldError, OrgPausedError } from "./standing";

/** A WebSocket as the broker sees it: the server adapts Bun's, tests use in-memory ones. */
export interface StreamSocket {
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  /** Bytes still queued to go out. */
  buffered(): number;
  ping?(): void;
}

/** Who opens a stream, of which agent, and what it shows. */
export interface StreamInput {
  userId: string;
  orgId: string;
  /** The agent whose desktop or terminal it is; empty for a phone's screen (`request.phoneId`). */
  agentId: string;
  request: StreamRequest;
  /** The person's session behind the viewer socket (its token): the recheck ends the stream once it is gone. */
  sessionToken?: string;
  /** Its viewer takes a desktop's mode changing in place (ADR 0058 §17): `{"type":"mode"}` frames, a new session. */
  switches?: boolean;
  /** A browser card's view (ADR 0058 §7): watch only, never starts the desktop, yields to full viewers. */
  preview?: boolean;
  /** A phone's screen for the phone app: its pictures go as base64 text frames (React Native draws them so). */
  text?: boolean;
  /** The right hand's shared seat (ADR 0175) is asked for, not the person's own; it means nothing for another agent. */
  shared?: boolean;
  /**
   * A phone watched in a code session (ADR 0215 §18, the socket's `session=`): the session's consent may let its
   * people watch, read again at every recheck. Kept on this server: never in the `StreamRequest` a computer gets.
   */
  codeSessionId?: string;
  /**
   * Opened by a hidden view as the person who started it: the id of the call it records, or of the outside meeting it
   * is shown in.
   */
  recording?: string;
}

/**
 * Where a stream that may open goes, or why it can't (the viewer's close code and a short reason). `held`:
 * the agent or its workspace is held, so a desktop that runs may be watched but none is started for it.
 */
export type StreamTarget =
  | {
      machineId: string;
      agent?: AgentScope;
      held?: boolean;
      switches?: boolean;
      phone?: PhoneTarget;
      /** The right hand's seat for this person isn't made yet (a screen's state was asked, nothing opened). */
      unmade?: boolean;
      /** A terminal: the computer starts it in the folder the request asks for (`TERMINAL_CWD_PROTOCOL`, ADR 0215). */
      takesCwd?: boolean;
      /** A terminal: the computer keeps its shell for whoever comes back to it (`TERMINAL_KEEP_PROTOCOL`). */
      keeps?: boolean;
      /**
       * A terminal: the computer counts terminals by group, a code session's or the agent's own folder's
       * (`TERMINAL_GROUP_PROTOCOL`, ADR 0215 §4), so the request carries its group and the caps here count by it.
       */
      groups?: boolean;
      /** A desktop: the computer says when an open starts it (`DESKTOP_STARTING_PROTOCOL`). */
      saysStarting?: boolean;
      /** A desktop shown to the people of a live call: its browser hides the other tabs (`StreamOpenRequest`). */
      inCall?: boolean;
      /** A desktop in control: the live call that control was taken from. */
      callId?: string;
      /** A desktop this person watches only while it is shared in this live call they are in (`watchesInCall`). */
      viaCall?: string;
    }
  | { refused: number; reason: string };

export interface Stream extends StreamInput {
  /** 32 random bytes, base64url: the runner's data socket names the stream with it. */
  readonly id: string;
  readonly viewer: StreamSocket;
  /** The computer, once `authorize` let it open. */
  machineId: string | null;
  /** Who the computer takes its agent for, once it opened: the agent, or a seat of the right hand (ADR 0175). */
  scope?: AgentScope;
  /** A desktop in control from a live call: that call, whose people see this person's pointer. */
  callId?: string;
  /** Open only while the agent shares its screen in this call (`StreamTarget.viaCall`): asked every `callRecheckMs`. */
  viaCall?: string;
  /** The runner's data socket, once its hello named this stream. */
  runner: StreamSocket | null;
  /** Bytes from the person (keys, pointer, a resize) and to them (the screen, the shell's output). */
  bytesIn: number;
  bytesOut: number;
  openedAt: number;
  readyAt: number | null;
  closed: boolean;
}

/** Whose screen or shell a stream is, as its computer knows it: the agent, or the seat of the right hand it opened. */
export const screenOf = (s: Pick<Stream, "agentId" | "scope">) => s.scope?.id ?? s.agentId;

/**
 * A data socket that serves something else than a person's stream: an agent browser's live view (ADR 0040 §7.1),
 * claimed by its id through `claim`. It hears what the runner sends, and its socket's end.
 */
export interface ClaimedStream {
  data(data: string | Uint8Array): void;
  /** Its socket ended; `code` as the runner closed it (`STREAM_CLOSE`), absent when the server ended it. */
  closed(code?: number): void;
  /** Its taker sends `stream.ready` itself, once what the socket serves is there (a lent connection, ADR 0237). */
  readyLater?: boolean;
}

/** A data socket the runner opened: its stream once its hello named one. */
export interface RunnerLink {
  readonly socket: StreamSocket;
  stream: Stream | null;
  /** Claimed by another part of the server (`claim`), not a person's stream. */
  claimed?: ClaimedStream;
  /** Its hello is being checked. */
  authing: boolean;
  closed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

type Limits = {
  [K in keyof typeof STREAM_LIMITS]: (typeof STREAM_LIMITS)[K] extends number ? number : (typeof STREAM_LIMITS)[K];
};

export interface StreamBrokerDeps {
  db: Database;
  hub: Pick<MachineHub, "call">;
  /** Whether the person may open it and on which computer; `refused` is the viewer's close code. */
  authorize(input: StreamInput): Promise<StreamTarget>;
  /**
   * Every `accessRecheckMs` while it is open: whether the person may still have it (null), else its close. `soon`: asked
   * in between, every `callRecheckMs`, of a stream open only through a call (`viaCall`).
   */
  recheck?(stream: Stream, soon: boolean): Promise<{ refused: number; reason: string } | null>;
  /** Whether a desktop stream may go on in `mode` (`switchWhere`): its close, or the call its control is from, if any. */
  reauthorize?(
    stream: Stream,
    mode: DesktopMode,
  ): Promise<{ refused: number; reason: string } | { callId: string } | null>;
  /** The person in control from a live call moved their pointer or clicked, at most every `personPointerMs` each. */
  onPointer?(stream: Stream, pointer: PersonPointer): unknown;
  /**
   * A hello naming no stream of the broker's: another part of the server may take that data socket (an agent
   * browser's live view, ADR 0040 §7.1) once its machine is known. Null leaves it unknown.
   */
  claim?(streamId: string, machineId: string, socket: StreamSocket, hello: StreamHello): ClaimedStream | null;
  /** A stream got its data socket (session screening starts), once. */
  onReady?(stream: Stream): unknown;
  /** A stream that got its data socket ended (the audit). */
  onClosed?(stream: Stream): unknown;
  /** Tests: shorter timeouts, smaller caps. */
  limits?: Partial<Limits>;
  log?: { warn(message: string, data?: Record<string, unknown>): void };
}

/** Where the person in control of a desktop points, at fractions (0 to 1) of it. */
export type PersonPointer = Omit<Extract<StreamControl, { type: "pointer" }>, "type">;

interface OpenStream extends Stream {
  /** A desktop whose viewer and computer both take its mode changing in place (ADR 0058 §17). */
  switches: boolean;
  /** The mode it is to have; `switchWhere` sets it, and a switch under way goes on until the stream has it. */
  wanted: DesktopMode | null;
  switching: boolean;
  /** A switch sent to the computer: the viewer's bytes are its old session's until it says it took this mode. */
  discarding: DesktopMode | null;
  /** The person's frames before the data socket is ready, sent once it is. */
  queue: (string | Uint8Array)[];
  queued: number;
  /** Bytes the person sent in the current second. */
  second: { start: number; bytes: number };
  /** When their pointer last went to the others, a move and a click each. */
  pointed: Partial<Record<PersonPointer["act"], number>>;
  /** A terminal's folder its computer is too old for (`takesCwd`): the person hears so once it is ready. */
  cwdIgnored?: boolean;
  timer?: ReturnType<typeof setTimeout>;
  pinger?: ReturnType<typeof setInterval>;
  checker?: ReturnType<typeof setInterval>;
}

/**
 * A viewer that took a browser card's place waits this long before asking the computer again: the computer counts
 * the card's stream until its data socket has closed.
 */
const PREVIEW_YIELD_RETRY_MS = 500;
/** A stream open only through a call closes once a check of it has taken this long. */
const CALL_CHECK_MAX_MS = 10_000;

/**
 * Desktop and terminal streams on this server (ADR 0058 §2): a person's viewer
 * socket paired with the one data socket the runner dials for it, bytes
 * relayed as they come, never parsed or kept. `open` asks `authorize` (who,
 * which computer), checks the caps, then sends `stream.open` with a fresh
 * 32-byte id; the data socket's `stream.hello` names that id and carries its
 * machine's token. Either side closing closes both; a stream that got its data
 * socket goes to `onReady`, and to `onClosed` once it ends.
 */
export function createStreamBroker(deps: StreamBrokerDeps) {
  const limits: Limits = { ...STREAM_LIMITS, ...deps.limits };
  const streams = new Map<string, OpenStream>();
  /** Data sockets that haven't named their stream yet. */
  const waiting = new Set<RunnerLink>();
  /** Data sockets another part of the server took (`claim`). */
  const claimed = new Set<RunnerLink>();

  const quietly = (fn: () => void) => {
    try {
      fn();
    } catch {
      // A socket that broke is cleaned up by its close.
    }
  };

  /** A hook, after the broker's own step and never in its way. */
  const later = (hook: ((s: Stream) => unknown) | undefined, s: Stream, failed: string) => {
    if (!hook) return;
    void Promise.resolve()
      .then(() => hook(s))
      .catch((error) => deps.log?.warn(failed, { agentId: s.agentId, error: String(error) }));
  };

  /** The stream ends as late unless its data socket comes within `ms` of its open. */
  function deadline(s: OpenStream, ms: number) {
    clearTimeout(s.timer);
    s.timer = setTimeout(
      () => {
        if (!s.runner) close(s, STREAM_CLOSE.late, "timeout");
      },
      Math.max(0, s.openedAt + ms - Date.now()),
    );
  }

  function close(stream: Stream, code: number = STREAM_CLOSE.normal, reason = "") {
    const s = streams.get(stream.id);
    if (!s) return;
    streams.delete(s.id);
    s.closed = true;
    clearTimeout(s.timer);
    clearInterval(s.pinger);
    clearInterval(s.checker);
    quietly(() => s.viewer.close(code, reason));
    const runner = s.runner;
    if (runner) quietly(() => runner.close(code, reason));
    if (s.readyAt !== null) later(deps.onClosed, s, "stream audit failed");
  }

  /** Ends a data socket that has no stream (yet). */
  function endLink(link: RunnerLink, code: number, reason: string) {
    link.closed = true;
    if (link.timer) clearTimeout(link.timer);
    link.timer = null;
    waiting.delete(link);
    quietly(() => link.socket.close(code, reason));
  }

  /** One frame to a side; a side that keeps more than `max` bytes queued doesn't keep up, and the stream ends. */
  function relay(s: OpenStream, to: StreamSocket, frame: string | Uint8Array, max: number) {
    quietly(() => to.send(frame));
    if (to.buffered() > max) close(s, STREAM_CLOSE.tooSlow, "too slow");
  }

  /**
   * Why the caps leave no room, as the viewer's close reason, or null: viewers per desktop and per phone; terminals per
   * agent and per computer. Where the computer counts terminals by group (`groups`, ADR 0215 §4), a terminal counts
   * among its own group's (`terminalsPerSession` in a code session's, `terminalsPerAgent` in the agent's own folder's)
   * and says which cap it met, as the computer would. A browser card's view (`preview`) leaves one viewer's room free,
   * so a person opening the screen itself always finds one.
   */
  function fullReason(s: OpenStream, target: { machineId: string; groups?: boolean }): string | null {
    const asked = s.request;
    // Its group, where the computer counts by one: only the same group's terminals of its screen count against it.
    const group = asked.kind === "terminal" && target.groups === true ? (asked.group ?? null) : null;
    let screen = 0;
    let machine = 0;
    for (const o of streams.values()) {
      if (o === s || o.machineId === null || o.request.kind !== asked.kind) continue;
      if (asked.kind === "phone") {
        if (o.request.kind === "phone" && o.request.phoneId === asked.phoneId) screen++;
        continue;
      }
      if (o.machineId === target.machineId) machine++;
      if (screenOf(o) !== screenOf(s)) continue;
      if (group === null || (o.request.kind === "terminal" && o.request.group === group)) screen++;
    }
    if (asked.kind !== "terminal") {
      const room = asked.kind === "phone" ? limits.viewersPerPhone : limits.viewersPerDesktop - (s.preview ? 1 : 0);
      return screen >= room ? "too_many_streams" : null;
    }
    if (group === null) {
      return screen >= limits.terminalsPerAgent || machine >= limits.terminalsPerMachine ? "too_many_streams" : null;
    }
    // The group's cap first, then the computer's, as the computer checks them.
    const own = group === OWN_TERMINAL_GROUP;
    if (screen >= (own ? limits.terminalsPerAgent : limits.terminalsPerSession)) {
      return own ? TERMINALS_OWN_FULL : TERMINALS_SESSION_FULL;
    }
    return machine >= limits.terminalsPerMachine ? TERMINALS_MACHINE_FULL : null;
  }

  /** Watches through a call alone (`viaCall`), as one of its people: the film of the call is everyone's there. */
  const throughCall = (s: OpenStream) => s.viaCall !== undefined && !s.recording;

  /**
   * Whose view of the agent's desktop, sent to its computer, gives its room to `s`: the oldest of someone who watches
   * only through a call, else, to a full viewer, the oldest browser card's. A film stays while anything else can go.
   */
  function yieldsTo(s: OpenStream) {
    if (s.request.kind !== "desktop" || throughCall(s)) return null;
    const shown = [...streams.values()].filter(
      (o) =>
        o !== s && o.preview && o.machineId !== null && o.request.kind === "desktop" && screenOf(o) === screenOf(s),
    );
    const cards = s.preview ? [] : shown;
    return shown.find(throughCall) ?? cards.find((o) => !o.recording) ?? cards[0] ?? null;
  }

  /** Why the computer didn't open it, as the viewer's close code and reason. */
  function refusal(error: unknown): [number, string] {
    if (error instanceof MachineOfflineError) return [STREAM_CLOSE.unreachable, "offline"];
    if (error instanceof MachinePausedError) return [STREAM_CLOSE.refused, "machine_paused"];
    // The hub's own check, for what starts something (control; a start on an older runner).
    if (error instanceof AgentHeldError || error instanceof OrgPausedError) return [STREAM_CLOSE.refused, "held"];
    if (error instanceof MachineRequestError) {
      if (error.code === "timeout") return [STREAM_CLOSE.late, "timeout"];
      // A cap the computer met; for a terminal counted by group, which one (ADR 0215 §4), for the apps to say.
      if (error.code === "too_many_streams" || (TERMINAL_FULL_CODES as readonly string[]).includes(error.code)) {
        return [STREAM_CLOSE.tooMany, error.code];
      }
      return [STREAM_CLOSE.refused, error.code === "paused" ? "machine_paused" : error.code];
    }
    return [STREAM_CLOSE.refused, "internal"];
  }

  async function start(s: OpenStream) {
    let target: StreamTarget;
    try {
      target = await deps.authorize(s);
    } catch (error) {
      deps.log?.warn("stream check failed", { agentId: s.agentId, error: String(error) });
      return close(s, STREAM_CLOSE.internal, "internal");
    }
    if (s.closed) return;
    if ("refused" in target) return close(s, target.refused, target.reason);
    // Before the caps: each seat of the right hand is another screen, counted by itself.
    if (target.agent) s.scope = target.agent;
    if (target.callId) s.callId = target.callId;
    if (target.viaCall) {
      s.viaCall = target.viaCall;
      // As a card watches: it starts no screen, takes nobody's room and never turns into control.
      s.preview = true;
    }
    // A person opening the screen itself takes a browser card's room (ADR 0058 §7): the card shows frames again. Anyone
    // with a right to that computer, and a call's film, takes the room of someone who watches only through the call.
    const yields = fullReason(s, target) ? yieldsTo(s) : null;
    if (yields) close(yields, STREAM_CLOSE.tooMany, "preview_yield");
    const yielded = yields !== null;
    const full = fullReason(s, target);
    if (full) return close(s, STREAM_CLOSE.tooMany, full);
    s.machineId = target.machineId;
    // A card's view only watches: it never turns into control (no control audit, no screening).
    s.switches = s.request.kind === "desktop" && s.switches && target.switches === true && !s.preview;
    const { machineId, agent } = target;
    const held = target.held === true;
    // A card's view never starts a stopped screen: only someone opening it does.
    // A phone's control starts its driver first (an iPhone's test helper: a build and a launch, a minute or more the
    // first time), so it gets a start's wait on both sides: `start` tells the computer to wait as long.
    const phoneControl = s.request.kind === "phone" && s.request.mode === "control";
    const starts = (s.request.kind === "desktop" && !held && !s.preview) || phoneControl ? { start: true } : {};
    // A computer that can't say when it starts the desktop (`stream.starting`) gets a start's wait for every such open.
    if (starts.start && !target.saysStarting) deadline(s, limits.startTimeoutMs);
    // A code session's terminal starts in its worktree (ADR 0215) on a computer that takes a folder; an older one
    // opens it in the agent's folder, and the person hears so once it is ready.
    const asked = s.request;
    s.cwdIgnored = asked.kind === "terminal" && asked.cwd !== undefined && target.takesCwd !== true;
    // A name for the shell goes only to a computer that keeps shells: an older one opens a new shell each time. Its
    // group only to one that counts terminals by group (ADR 0215 §4): an older one counts the agent's all together.
    const sent: StreamRequest =
      asked.kind === "terminal"
        ? {
            kind: "terminal",
            cols: asked.cols,
            rows: asked.rows,
            ...(asked.cwd !== undefined && !s.cwdIgnored ? { cwd: asked.cwd } : {}),
            ...(asked.keep !== undefined && target.keeps === true ? { keep: asked.keep } : {}),
            ...(asked.group !== undefined && target.groups === true ? { group: asked.group } : {}),
          }
        : asked;
    const request = {
      op: "stream.open",
      streamId: s.id,
      ...sent,
      ...(agent ? { agent } : {}),
      ...(target.phone ? { phone: target.phone } : {}),
      ...(target.inCall ? { inCall: true } : {}),
      ...starts,
    } as Extract<MachineRequest, { op: "stream.open" }>;
    // The stream's own deadline decides how long it waits: a start's runs past `openTimeoutMs` (`starting`).
    const open = () =>
      deps.hub.call(machineId, request, {
        timeoutMs: starts.start ? limits.startTimeoutMs : limits.openTimeoutMs,
      });
    const first = async () => {
      try {
        await open();
      } catch (error) {
        if (s.closed || !(error instanceof MachineRequestError && error.code === "too_many_streams")) throw error;
        // An older computer takes fewer viewers than this server's cap: the card's view yields to its word too.
        const preview = yielded ? null : yieldsTo(s);
        if (!yielded && !preview) throw error;
        if (preview) close(preview, STREAM_CLOSE.tooMany, "preview_yield");
        // The card's view it took the place of holds the computer's room until its data socket closes.
        await new Promise((resolve) => setTimeout(resolve, PREVIEW_YIELD_RETRY_MS));
        if (!s.closed) await open();
      }
    };
    try {
      try {
        await first();
      } catch (error) {
        if (!(error instanceof MachineRequestError && error.code === "desktop_off") || s.closed) throw error;
        if (held) return close(s, STREAM_CLOSE.refused, "held");
        if (s.preview) return close(s, STREAM_CLOSE.refused, "desktop_off");
        // A runner from before desktops stayed on ignores `start`: it starts, then opens.
        deadline(s, limits.startTimeoutMs);
        await deps.hub.call(machineId, { op: "desktop.session.start", agent }, { timeoutMs: limits.startTimeoutMs });
        if (!s.closed) await open();
      }
      // The runner answers only once its data socket got `stream.ready`: without one by now, none is coming.
      if (!s.runner) close(s, STREAM_CLOSE.late, "no data socket");
    } catch (error) {
      // Once ready the bytes flow on their own socket: a reply lost with the machine's socket ends nothing.
      if (!s.runner) close(s, ...refusal(error));
    }
  }

  async function attach(link: RunnerLink, hello: StreamHello) {
    let machine: Awaited<ReturnType<typeof authenticateMachine>>;
    try {
      machine = await authenticateMachine(deps.db, hello.token);
    } catch {
      return endLink(link, STREAM_CLOSE.internal, "internal");
    }
    if (link.closed) return;
    if (!machine) return endLink(link, STREAM_CLOSE.badToken, "bad token");
    const s = streams.get(hello.streamId);
    if (!s) {
      const taker = deps.claim?.(hello.streamId, machine.id, link.socket, hello) ?? null;
      if (taker && !link.closed) {
        waiting.delete(link);
        link.claimed = taker;
        claimed.add(link);
        if (!taker.readyLater) quietly(() => link.socket.send(JSON.stringify({ type: "stream.ready" })));
        return;
      }
      taker?.closed();
    }
    // Ended, served by another data socket, or never sent to a computer.
    if (!s || s.runner || !s.machineId) return endLink(link, STREAM_CLOSE.notFound, "unknown stream");
    if (s.machineId !== machine.id) return endLink(link, STREAM_CLOSE.badToken, "another computer's stream");
    waiting.delete(link);
    link.stream = s;
    s.runner = link.socket;
    s.readyAt = Date.now();
    clearTimeout(s.timer);
    s.pinger = setInterval(() => {
      quietly(() => s.viewer.ping?.());
      quietly(() => link.socket.ping?.());
    }, limits.pingMs);
    const recheck = deps.recheck;
    if (recheck) {
      // Access can end while it's open (removed from the org, someone else took control…).
      let checking = 0;
      const every = Math.min(limits.callRecheckMs, limits.accessRecheckMs);
      const whole = Math.round(limits.accessRecheckMs / every);
      let tick = 0;
      s.checker = setInterval(() => {
        if (s.closed) return;
        if (checking) {
          // An unresponsive store cannot leave a private stream open indefinitely; one slow answer ends nobody's.
          const patience = s.viaCall ? Math.min(CALL_CHECK_MAX_MS, limits.accessRecheckMs) : limits.accessRecheckMs;
          if (Date.now() - checking >= patience) close(s, STREAM_CLOSE.internal, "access unavailable");
          return;
        }
        const soon = ++tick % whole !== 0;
        if (soon && !s.viaCall) return;
        checking = Date.now();
        void Promise.resolve()
          .then(() => recheck(s, soon))
          .then(
            (lost) => {
              if (lost) close(s, lost.refused, lost.reason);
            },
            (error) => {
              deps.log?.warn("stream recheck failed", { agentId: s.agentId, error: String(error) });
              close(s, STREAM_CLOSE.internal, "access unavailable");
            },
          )
          .finally(() => {
            checking = 0;
          });
      }, every);
    }
    quietly(() => link.socket.send(JSON.stringify({ type: "stream.ready" })));
    // Before any of the computer's bytes: the viewer keeps this socket when the mode changes.
    const request = s.request;
    if (s.switches && request.kind === "desktop") {
      quietly(() => s.viewer.send(JSON.stringify({ type: "mode", mode: request.mode })));
    }
    // A terminal its computer opened in the agent's folder, too old for the one asked (ADR 0215).
    if (s.cwdIgnored) quietly(() => s.viewer.send(JSON.stringify({ type: "cwd_ignored" } satisfies StreamControl)));
    const queue = s.queue;
    s.queue = [];
    s.queued = 0;
    for (const frame of queue) if (!s.closed) relay(s, link.socket, frame, limits.runnerBufferedMax);
    if (!s.closed) later(deps.onReady, s, "stream start hook failed");
    // Its handoff changed while it opened (taken right after the screen opened).
    if (s.switches && s.wanted && request.kind === "desktop" && s.wanted !== request.mode) void switchMode(s);
  }

  /**
   * A desktop stream goes on in `s.wanted` on the same sockets (ADR 0058 §17), once `reauthorize` lets it: what ran
   * so far ends for the hooks (its audit; a control session's screening and grace) and the new mode starts for them,
   * the computer logs in again, and the viewer's bytes are dropped until it took the switch (`discarding`).
   * Switches asked meanwhile wait for this one; the last one asked wins. Control refused leaves it watching (the
   * recheck closes it if the person may not even watch now); watching refused closes it.
   */
  async function switchMode(s: OpenStream) {
    if (s.switching) return;
    s.switching = true;
    try {
      while (!s.closed && s.runner && s.request.kind === "desktop" && s.wanted && s.wanted !== s.request.mode) {
        const mode = s.wanted;
        let lost: { refused: number; reason: string } | null = null;
        let callId: string | undefined;
        try {
          const answer = await deps.reauthorize?.(s, mode);
          if (answer && "refused" in answer) lost = answer;
          else callId = answer?.callId;
        } catch (error) {
          deps.log?.warn("stream switch check failed", { agentId: s.agentId, error: String(error) });
          lost = { refused: STREAM_CLOSE.internal, reason: "access unavailable" };
        }
        if (s.closed || !s.runner) return;
        if (lost && mode === "control") {
          if (s.wanted === mode) s.wanted = null;
          continue;
        }
        if (lost) return close(s, lost.refused, lost.reason);
        if (s.wanted !== mode) continue;
        if (s.readyAt !== null) later(deps.onClosed, { ...s }, "stream audit failed");
        s.request = { kind: "desktop", mode };
        s.callId = callId;
        s.readyAt = Date.now();
        s.bytesIn = 0;
        s.bytesOut = 0;
        s.discarding = mode;
        relay(s, s.runner, JSON.stringify({ type: "mode", mode }), limits.runnerBufferedMax);
        if (!s.closed) later(deps.onReady, s, "stream start hook failed");
      }
    } finally {
      s.switching = false;
    }
  }

  return {
    /**
     * A person's viewer socket opened. The stream exists at once (frames the
     * person sends wait for the data socket); the checks, the caps and
     * `stream.open` follow, and a refusal closes the viewer with its code.
     */
    open(viewer: StreamSocket, input: StreamInput): Stream {
      const s: OpenStream = {
        userId: input.userId,
        orgId: input.orgId,
        agentId: input.agentId,
        request: input.request,
        sessionToken: input.sessionToken,
        ...(input.text ? { text: true } : {}),
        switches: input.switches === true && input.preview !== true,
        ...(input.preview ? { preview: true } : {}),
        ...(input.shared ? { shared: true } : {}),
        ...(input.codeSessionId ? { codeSessionId: input.codeSessionId } : {}),
        ...(input.recording ? { recording: input.recording } : {}),
        wanted: null,
        switching: false,
        discarding: null,
        id: randomBytes(32).toString("base64url"),
        viewer,
        machineId: null,
        runner: null,
        bytesIn: 0,
        bytesOut: 0,
        openedAt: Date.now(),
        readyAt: null,
        closed: false,
        queue: [],
        queued: 0,
        second: { start: 0, bytes: 0 },
        pointed: {},
      };
      streams.set(s.id, s);
      deadline(s, limits.openTimeoutMs);
      void start(s);
      return s;
    },

    /** A frame from the person: binary is the stream's bytes; text only a terminal's `resize`. */
    fromViewer(stream: Stream, data: string | Uint8Array) {
      const s = streams.get(stream.id);
      if (!s) return;
      const size = typeof data === "string" ? data.length : data.byteLength;
      const now = Date.now();
      if (now - s.second.start >= 1000) s.second = { start: now, bytes: 0 };
      s.second.bytes += size;
      if (size > limits.clientFrameMax || s.second.bytes > limits.clientBytesPerSecond) {
        return close(s, STREAM_CLOSE.badRequest, "too much input");
      }
      let frame = data;
      if (s.request.kind === "desktop" && typeof data === "string") {
        const control = parseStreamControl(data);
        if (control?.type === "pointer") {
          // One sent as control was ending or before it began shows nobody anything, and isn't a bad frame.
          if (s.request.mode !== "control" || !s.callId || !s.runner) return;
          if (now - (s.pointed[control.act] ?? 0) < limits.personPointerMs) return;
          s.pointed[control.act] = now;
          deps.onPointer?.(s, { x: control.x, y: control.y, act: control.act });
          return;
        }
      }
      if (s.request.kind === "phone") {
        // A phone's viewer acknowledges pictures and, in control, sends its input: text frames only.
        const control = typeof data === "string" ? parseStreamControl(data) : null;
        const type = control?.type;
        const input = type === "tap" || type === "swipe" || type === "text" || type === "key";
        if (type !== "ack" && !(input && s.request.mode === "control"))
          return close(s, STREAM_CLOSE.badRequest, "bad frame");
        frame = JSON.stringify(control);
      } else if (typeof data === "string") {
        const control = s.request.kind === "terminal" || s.switches ? parseStreamControl(data) : null;
        // The viewer took the switch: what it sends from here is the new session's.
        if (s.switches && control?.type === "mode") {
          if (s.discarding === control.mode) s.discarding = null;
          return;
        }
        if (s.request.kind !== "terminal" || (control?.type !== "resize" && control?.type !== "end")) {
          return close(s, STREAM_CLOSE.badRequest, "bad frame");
        }
        frame = JSON.stringify(control);
      }
      if (s.discarding) return;
      s.bytesIn += size;
      if (s.runner) return relay(s, s.runner, frame, limits.runnerBufferedMax);
      s.queued += size;
      if (s.queued > limits.clientFrameMax) return close(s, STREAM_CLOSE.badRequest, "too much input");
      s.queue.push(frame);
    },

    /** The computer starts the desktop for this stream first (`stream.starting`): it waits a start's time. */
    starting(machineId: string, streamId: string) {
      const s = streams.get(streamId);
      if (s && !s.runner && s.machineId === machineId && s.request.kind === "desktop") {
        deadline(s, limits.startTimeoutMs);
      }
    },

    /** A data socket opened: it has `helloTimeoutMs` to send `stream.hello`. */
    accept(socket: StreamSocket): RunnerLink {
      const link: RunnerLink = { socket, stream: null, authing: false, closed: false, timer: null };
      link.timer = setTimeout(() => endLink(link, STREAM_CLOSE.late, "no stream.hello"), limits.helloTimeoutMs);
      waiting.add(link);
      return link;
    },

    /** A frame from the runner: first its `stream.hello`, then the bytes (and a terminal's `exit`). */
    async fromRunner(link: RunnerLink, data: string | Uint8Array) {
      if (link.closed) return;
      if (link.claimed) return link.claimed.data(data);
      if (link.stream) {
        const s = streams.get(link.stream.id);
        if (!s) return;
        if (typeof data === "string") {
          const control = parseStreamControl(data);
          if ((control?.type === "exit" || control?.type === "moved") && s.request.kind === "terminal") {
            quietly(() => s.viewer.send(JSON.stringify(control)));
          }
          // Where the computer's old session ends: the viewer starts noVNC again on the bytes after it.
          if (control?.type === "mode" && s.switches) quietly(() => s.viewer.send(JSON.stringify(control)));
          return;
        }
        s.bytesOut += data.byteLength;
        const out = s.text ? Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64") : data;
        return relay(s, s.viewer, out, limits.viewerBufferedMax);
      }
      const hello = typeof data === "string" && !link.authing ? parseStreamHello(data) : null;
      if (!hello) return endLink(link, STREAM_CLOSE.badRequest, "send stream.hello, then wait for stream.ready");
      link.authing = true;
      // In time: checking its token is the server's own wait.
      if (link.timer) clearTimeout(link.timer);
      link.timer = null;
      await attach(link, hello);
    },

    /** A data socket closed: its stream ends; the viewer retries unless the runner ended it on purpose. */
    runnerClosed(link: RunnerLink, code: number) {
      if (link.closed) return;
      link.closed = true;
      if (link.timer) clearTimeout(link.timer);
      link.timer = null;
      waiting.delete(link);
      if (link.claimed) {
        claimed.delete(link);
        link.claimed.closed(code);
        return;
      }
      if (link.stream) {
        // Control ended on the computer (a phone taken back): the viewer opens again as a watcher.
        const ended =
          code === STREAM_CLOSE.normal || code === STREAM_CLOSE.controlEnded ? code : STREAM_CLOSE.unreachable;
        close(link.stream, ended, "the computer closed the stream");
      }
    },

    /** Ends a stream, both sides with `code` (the viewer leaving: normal). */
    close,

    /**
     * Turns every desktop stream `match` picks whose viewer takes it to `mode` in place (`switchMode`): one that is
     * ready at once, one still opening once it is (where its computer can). The others are left as they are.
     */
    switchWhere(match: (stream: Stream) => boolean, mode: DesktopMode) {
      for (const s of streams.values()) {
        if (!s.switches || s.request.kind !== "desktop" || !match(s)) continue;
        s.wanted = mode;
        if (s.runner) void switchMode(s);
      }
    },

    /** Whether a stream is ready and changes mode in place (its viewer and its computer both can). */
    switches(stream: Stream) {
      const s = streams.get(stream.id);
      return s?.switches === true && s.runner !== null;
    },

    /** Ends every stream `match` picks (someone took control: the others' views go). */
    closeWhere(match: (stream: Stream) => boolean, code: number, reason = "") {
      let n = 0;
      for (const s of [...streams.values()]) {
        if (!match(s)) continue;
        close(s, code, reason);
        n++;
      }
      return n;
    },

    /** Whether a stream `match` picks is open here (still being checked, opening or ready). */
    some(match: (stream: Stream) => boolean) {
      for (const s of streams.values()) if (match(s)) return true;
      return false;
    },

    /**
     * The streams of a kind sent to a computer for one screen (ready or still opening): an agent's, by its id, or one
     * seat's of the right hand, by the seat's.
     */
    count(screenId: string, kind: StreamRequest["kind"]) {
      let n = 0;
      for (const s of streams.values()) if (screenOf(s) === screenId && s.request.kind === kind && s.machineId) n++;
      return n;
    },

    /**
     * Who has a screen open from that computer now (an agent's, by its id, or one seat's of the right hand, by the
     * seat's), each person once per agent they opened it as: the agent's pointer goes to them under that agent's id.
     * A call's hidden recording view is a viewer of its own, not the person who started it.
     */
    desktopViewers(screenId: string, machineId: string) {
      const seen = new Map<
        string,
        { orgId: string; userId: string; agentId: string; shared?: true; recording?: string }
      >();
      for (const s of streams.values()) {
        if (screenOf(s) !== screenId || s.machineId !== machineId || s.request.kind !== "desktop") continue;
        const { orgId, userId, agentId, recording } = s;
        seen.set(`${orgId}:${userId}:${agentId}:${recording ?? ""}`, {
          orgId,
          userId,
          agentId,
          ...(s.shared ? { shared: true } : {}),
          ...(recording ? { recording } : {}),
        });
      }
      return [...seen.values()];
    },

    /** Ends every stream and data socket (the server restarts: viewers open again on the next one). */
    stop() {
      for (const s of [...streams.values()]) close(s, STREAM_CLOSE.restarting, "server restarting");
      for (const link of [...waiting]) endLink(link, STREAM_CLOSE.restarting, "server restarting");
      for (const link of [...claimed]) {
        claimed.delete(link);
        quietly(() => link.socket.close(STREAM_CLOSE.restarting, "server restarting"));
        link.claimed?.closed();
      }
    },
  };
}

export type StreamBroker = ReturnType<typeof createStreamBroker>;
