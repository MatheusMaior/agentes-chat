import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type BrainEffort,
  type BrainTurnRequest,
  type BrainWarmReply,
  type BrainWarmRequest,
  isAccountId,
  isBrainEffort,
  OWN_USAGE_ID,
  type VoiceTurn,
  type WireBrainEvent,
} from "@agenteschat/adapters/machine-protocol";
import { claudeCodeModel, planForTurn, planOf } from "@agenteschat/providers/plans";
import {
  ACCOUNT_MISSING_MESSAGE,
  ACCOUNT_SIGNED_OUT,
  ACCOUNT_TRANSCRIPT_DAYS,
  type AccountSignIn,
  accountEnv,
  accountSettingsEnv,
  accountSignIn,
  withSignIn,
  yieldRoute,
} from "./accounts";
import {
  type BrainManagerOptions,
  type BrainTurnContext,
  brainKey,
  brainProfileLaunch,
  brainTmpDir,
  ClaudeProcess,
  claudeBrainArgs,
  endedError,
  errorEvent,
  neutralizeCliInput,
  RUN_ID,
  redactTokenShapes,
  SESSION_ID,
  TOKEN_REFUSED,
  tokenShapeTail,
  turnModel,
  userMessageLine,
} from "./brain";
import type { SpokenAnswer } from "./brain-codex";
import type { RouteHolder } from "./brain-route";
import { RunnerError } from "./errors";
import { voiceToolsBreach } from "./mcp";
import { runTmpEnv } from "./paths";

/**
 * An agent speaks in a live call on its own Claude Code: one process per agent, call and sign-in stays open between
 * answers, so the first word doesn't wait for a CLI to start. It hears strangers, so it can't act: no tool and no MCP
 * server, ours included (`voiceToolsBreach`), none of the agent's secrets or folders, and nothing of the call kept on
 * the disk. Beside each `BrainManager`, never in it: its processes neither take the agent's own sessions' places nor
 * close for them.
 */

/** Processes at once per agent: its calls, and the next process of one of them. */
export const VOICE_MAX_PROCESSES = 3;
const VOICE_IDLE_MS = 10 * 60_000;
const VOICE_DELTA_MS = 20;
/** Past either, the next answer comes from a new process: old notes and pictures never pile up in one. */
export const VOICE_ANSWERS = 12;
const VOICE_ADDED_TOKENS = 20_000;
/** The messages a new process reads. */
const VOICE_MESSAGES = 40;
/** How long an interrupted answer may take to end before its process is killed. */
const VOICE_INTERRUPT_MS = 500;
/** The same for a process that is still starting: it takes an interrupt only once it read the message. */
const VOICE_START_MS = 5_000;
/** Lines remembered of what a process read: far more than the last ones a new list is matched on. */
const READ_LINES_KEPT = 400;

// ── What the CLI reads ───────────────────────────────────────────────────────

/** One line of the call, as people heard it; `mine`: the agent's own. */
export interface VoiceLine {
  mine: boolean;
  text: string;
}

/** What one process already knows of the call. */
export interface VoiceMemory {
  /** The lines it was given, oldest first. */
  read: VoiceLine[];
  /** What it wrote since the last lines it was given: people may have heard less. `cut`: it was stopped there. */
  written: { text: string; cut: boolean }[];
}

export const newVoiceMemory = (): VoiceMemory => ({ read: [], written: [] });

/**
 * The call line by line: whoever sends the conversation joins one speaker's lines in a row into one message, so the
 * same line sits in another message on the next answer.
 */
const linesOf = (messages: VoiceTurn["messages"]): VoiceLine[] =>
  messages.flatMap((m) =>
    m.content
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((text) => ({ mine: m.role === "assistant", text })),
  );

const sameLine = (a: VoiceLine | undefined, b: VoiceLine | undefined) =>
  a !== undefined && b !== undefined && a.mine === b.mine && a.text === b.text;

/** Where `now` goes on from `read`: after its last lines, three in a row at least; the longest match, then the earliest, so no line is lost. */
function goesOnAt(read: VoiceLine[], now: VoiceLine[]): number | null {
  if (read.length === 0) return 0;
  let best = Math.min(3, read.length) - 1;
  let at: number | null = null;
  for (let end = 1; end <= now.length; end++) {
    let n = 0;
    while (n < read.length && sameLine(read[read.length - 1 - n], now[end - 1 - n])) n++;
    if (n > best) [best, at] = [n, end];
  }
  return at;
}

/** The lines of `now` that `read` hasn't, or null when the two can't be matched. */
function newLines(read: VoiceLine[], now: VoiceLine[]): VoiceLine[] | null {
  // A line added only for the last answer (nobody spoke since) isn't in the next list: matched again without it.
  const at = goesOnAt(read, now) ?? (read.at(-1)?.mine === false ? goesOnAt(read.slice(0, -1), now) : null);
  return at === null ? null : now.slice(at);
}

/** What an answer sounds like, to compare what was written with what was heard: its directions and commands aren't said. */
const spoken = (text: string) =>
  text
    .replace(/<<.*?>>|\[[^\]]*\]/gs, " ")
    .replace(/^[A-Z]{3,}:.*$/gm, " ")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase();

/** The text can't close its block or open another. */
const inBlock = (text: string) => text.replace(/<(?=\s*\/?\s*(?:said|now)\b)/gi, "‹");

const VOICE_RULE =
  "Each message brings <said>, the new lines of the call, and <now>, how things stand at this moment. Only the last <now> is true. Every earlier <now> is over.";

export const voiceSystem = (voice: Pick<VoiceTurn, "system">) => `${voice.system}\n\n${VOICE_RULE}`;

/**
 * One answer's message: the lines the process hasn't read, then the notes. Its own lines are what people heard, so an
 * answer cut short corrects what it remembers writing. `lines`: what it has read once it gets this. Null: the
 * conversation can't be matched to what it read, and only a new process can answer.
 */
export function voicePrompt(memory: VoiceMemory, voice: VoiceTurn): { text: string; lines: VoiceLine[] } | null {
  const lines = linesOf(voice.messages.slice(-VOICE_MESSAGES));
  const fresh = newLines(memory.read, lines);
  if (!fresh) return null;
  const written = memory.written.map((w) => ({ ...w, text: spoken(w.text) })).filter((w) => w.text);
  // What was heard so far of the answer a line is of: one of several lines comes as many.
  let heard = "";
  const goesOn = (line: string) => written.some((w) => w.text.startsWith(heard + line));
  const cut = (i: number) => {
    const line = spoken(fresh[i]?.text ?? "");
    if (!line) return false;
    heard = goesOn(line) ? heard + line : line;
    const after = fresh[i + 1]?.mine ? spoken(fresh[i + 1]?.text ?? "") : "";
    if (after && goesOn(after)) return false;
    return written.some((w) => w.text.startsWith(heard) && (w.cut || w.text !== heard));
  };
  const said = fresh.map(({ mine, text }, i) =>
    mine
      ? cut(i)
        ? `You, cut off by people talking, heard only up to: "${inBlock(text)}"`
        : `You: ${inBlock(text)}`
      : inBlock(text),
  );
  if (written.length > 0 && !fresh.some((l) => l.mine)) said.unshift("(People heard nothing of your last answer.)");
  return {
    text: [
      ...(said.length > 0 ? ["<said>", ...said, "</said>"] : []),
      "<now>",
      inBlock(voice.notes.trim()),
      "</now>",
    ].join("\n"),
    lines: [...memory.read, ...fresh].slice(-READ_LINES_KEPT),
  };
}

/** The request's `voice`, or a refusal: a malformed one never reaches a CLI. */
export function voiceOf(req: { voice?: unknown }): VoiceTurn {
  const v = req.voice as Partial<VoiceTurn> | null | undefined;
  const text = (x: unknown): x is string => typeof x === "string";
  const message = (m: Partial<VoiceTurn["messages"][number]> | null) =>
    (m?.role === "user" || m?.role === "assistant") && text(m.content);
  const picture = (p: Partial<NonNullable<VoiceTurn["pictures"]>[number]> | null) =>
    text(p?.name) &&
    (p.mediaType === "image/png" || p.mediaType === "image/jpeg") &&
    text(p.data) &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(p.data);
  if (
    !text(v?.callId) ||
    !text(v.system) ||
    !text(v.notes) ||
    !Array.isArray(v.messages) ||
    !v.messages.every(message) ||
    !(v.pictures === undefined || (Array.isArray(v.pictures) && v.pictures.every(picture)))
  )
    throw new RunnerError("bad_request", "Invalid spoken answer");
  return v as VoiceTurn;
}

// ── One answer ───────────────────────────────────────────────────────────────

interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** A `result` line's `modelUsage`: what the process used since it started, by model. */
function totalsOf(line: string): Map<string, Tokens> {
  const totals = new Map<string, Tokens>();
  let ev: { modelUsage?: Record<string, Record<string, unknown> | null> };
  try {
    ev = JSON.parse(line);
  } catch {
    return totals;
  }
  for (const [model, u] of Object.entries(ev.modelUsage ?? {})) {
    const cacheRead = count(u?.cacheReadInputTokens);
    const cacheWrite = count(u?.cacheCreationInputTokens);
    const input = count(u?.inputTokens) + cacheRead + cacheWrite;
    totals.set(model, { input, output: count(u?.outputTokens), cacheRead, cacheWrite });
  }
  return totals;
}

/**
 * What a cut answer used. Its `result` counts nothing in `usage`, while `modelUsage` counts it on top of every answer
 * before: the difference is this one's.
 */
function usedSince(before: Map<string, Tokens>, now: Map<string, Tokens>): WireBrainEvent | null {
  const sum: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let model: string | undefined;
  for (const [name, t] of now) {
    const b = before.get(name);
    const input = Math.max(0, t.input - (b?.input ?? 0));
    if (input === 0) continue;
    model = name;
    sum.input += input;
    sum.output += Math.max(0, t.output - (b?.output ?? 0));
    sum.cacheRead += Math.max(0, t.cacheRead - (b?.cacheRead ?? 0));
    sum.cacheWrite += Math.max(0, t.cacheWrite - (b?.cacheWrite ?? 0));
  }
  return model ? { type: "usage", ...sum, source: "plan", model } : null;
}

const canceled = () => errorEvent("canceled", "The answer was stopped.", false);

/** An open process that speaks. */
interface Talker extends VoiceMemory {
  proc: ClaudeProcess;
  sig: string;
  /** The last picture it was given of each name, by its hash. */
  pictures: Map<string, string>;
  answers: number;
  /** The size of its conversation, in tokens: after its first answer, and now. */
  firstContext: number;
  context: number;
  totals: Map<string, Tokens>;
}

const worn = (t: Talker) => t.answers >= VOICE_ANSWERS || t.context - t.firstContext >= VOICE_ADDED_TOKENS;

/**
 * One answer on an open process; `gone`: the process is no use after it, and with no `final` it died. An abort
 * interrupts the answer and keeps the process: words stop at once, what it used still goes out. Claude Code takes an
 * interrupt only for a message it has begun (one that comes earlier is acknowledged and lost), and only the `result`
 * says the answer ended.
 */
function answerOn(
  t: Talker,
  content: string | Record<string, unknown>[],
  o: {
    emit: (e: WireBrainEvent) => void;
    signal?: AbortSignal;
    deltaMs: number;
    redact: (text: string) => string;
    /** A sign-in that never refreshes: refused once is refused, and Claude Code would retry for minutes. */
    refused?: string;
    onRateLimit?: (info: unknown) => void;
  },
): Promise<{ final?: WireBrainEvent; spoke: boolean; gone?: true }> {
  const { proc } = t;
  proc.parser.beginTurn();
  return new Promise((resolve) => {
    let wrote = "";
    let buf = "";
    let began = false;
    let cut = false;
    let settled = false;
    let counted = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let late: ReturnType<typeof setTimeout> | undefined;
    const flush = (whole: boolean) => {
      clearTimeout(timer);
      timer = undefined;
      const at = whole ? buf.length : tokenShapeTail(buf);
      const text = buf.slice(0, at);
      buf = buf.slice(at);
      if (text) o.emit({ type: "text_delta", text: o.redact(text) });
    };
    const finish = (final?: WireBrainEvent, gone = false) => {
      if (settled) return;
      settled = true;
      if (!cut) flush(true);
      clearTimeout(timer);
      clearTimeout(late);
      proc.onLine(null);
      offExit();
      o.signal?.removeEventListener("abort", onAbort);
      if (wrote) t.written.push({ text: wrote, cut });
      t.answers++;
      const end = cut ? canceled() : final;
      resolve({ ...(end ? { final: end } : {}), spoke: wrote !== "", ...(gone ? { gone } : {}) });
    };
    const orKill = (ms: number) => {
      clearTimeout(late);
      late = setTimeout(() => {
        proc.kill();
        finish(undefined, true);
      }, ms);
    };
    const interrupt = () => {
      void proc.control({ subtype: "interrupt" }, VOICE_INTERRUPT_MS);
      orKill(VOICE_INTERRUPT_MS);
    };
    function onAbort() {
      cut = true;
      buf = "";
      if (began) interrupt();
      else orKill(proc.initSeen ? VOICE_INTERRUPT_MS : VOICE_START_MS);
    }
    const offExit = proc.onExit(() => finish(undefined, true));
    proc.onLine((line) => {
      const parsed = proc.parser.push(line);
      if (parsed.authRetry && o.refused) {
        proc.kill();
        return finish(errorEvent("not_logged_in", o.refused, true), true);
      }
      if (!began && (parsed.turnStart || parsed.events.length > 0)) {
        began = true;
        if (cut) interrupt();
      }
      if (parsed.rateLimit) o.onRateLimit?.(parsed.rateLimit);
      const used = (e: Extract<WireBrainEvent, { type: "usage" }>) => {
        counted = true;
        t.context = e.lastContext ?? e.input;
        t.firstContext ||= t.context;
        o.emit(e);
      };
      for (const e of parsed.events) {
        if (e.type === "usage") used(e);
        else if (e.type === "text_delta") {
          wrote += e.text;
          if (cut) continue;
          buf += e.text;
          timer ??= setTimeout(() => flush(false), o.deltaMs);
        } else if (e.type === "limit" && !cut) o.emit(e);
      }
      if (!parsed.final) return;
      const totals = totalsOf(line);
      const rest = counted ? null : usedSince(t.totals, totals);
      if (rest?.type === "usage") used(rest);
      t.totals = totals;
      const { final } = parsed;
      finish(
        final.type === "done"
          ? { ...final, text: o.redact(final.text) }
          : final.type === "error"
            ? { ...final, message: o.redact(final.message) }
            : final,
      );
    });
    o.signal?.addEventListener("abort", onAbort, { once: true });
    proc.write(userMessageLine(content));
  });
}

// ── The processes ────────────────────────────────────────────────────────────

/** An agent's place in one call on one sign-in. */
interface Seat {
  key: string;
  agentId: string;
  account: string | null;
  cur: Talker | null;
  /** Takes over from `cur` at the next answer (`worn`). */
  next: Talker | null;
  /** What waits its turn here, the running one included. */
  queued: number;
  last: Promise<unknown>;
  lastUsed: number;
  idle?: ReturnType<typeof setTimeout>;
  /** `VoiceTurn.yields`, as last asked. */
  yields?: boolean;
  /** Its agent left the call: what still waits here opens nothing, unless it is an answer or its coming back. */
  ended?: boolean;
}

/** What a process starts with; another `sig` needs another process. */
interface Launch {
  sig: string;
  system: string;
  signIn: Partial<AccountSignIn>;
  model?: string;
  effort?: BrainEffort;
  ctx: BrainTurnContext;
  redact: (text: string) => string;
}

export type VoiceBrainsOptions = Pick<
  BrainManagerOptions,
  "root" | "claudeCommand" | "accounts" | "spawn" | "idleMs" | "deltaMs" | "log"
>;

const noRoom = () => new RunnerError("no_slot", "This agent already speaks in as many calls as it can at once");
const alive = (t: Talker | null): t is Talker => t !== null && !t.proc.exited;

export class VoiceBrains implements RouteHolder {
  private readonly seats = new Map<string, Seat>();
  /** The accounts each agent thinks with, as root last said (`keepAccount`); `""`: every agent's here. */
  private readonly keeps = new Map<string, ReadonlySet<string>>();
  private closed = false;

  constructor(private readonly o: VoiceBrainsOptions) {
    // A runner that crashed left its processes' files: the agents' instructions, for calls long over.
    rmSync(o.root, { recursive: true, force: true });
  }

  /**
   * One answer; resolves with its final event, emitted too unless it was canceled: whoever stopped it only waits for
   * what it used. Answers of one seat queue, so one asked right after a cancel waits for the interrupt.
   */
  async turn(req: BrainTurnRequest, ctx: BrainTurnContext): Promise<WireBrainEvent> {
    const final = await this.answer(req, ctx).catch((err: unknown) =>
      err instanceof RunnerError
        ? errorEvent(err.code, err.message, false)
        : errorEvent("internal", err instanceof Error ? err.message : String(err), false),
    );
    if (!(final.type === "error" && final.code === "canceled")) ctx.emit(final);
    return final;
  }

  private async answer(req: BrainTurnRequest, ctx: BrainTurnContext) {
    if (typeof req.runId !== "string" || !RUN_ID.test(req.runId))
      throw new RunnerError("bad_request", "Invalid run id");
    const voice = voiceOf(req);
    const seat = this.seat(req, ctx);
    return this.queue(seat, async () => {
      seat.ended = false;
      seat.yields = voice.yields === true;
      const before = seat.cur;
      const final = await this.speak(seat, voice, req, ctx);
      // Behind this answer, so the one after it finds a process open: this one is worn, or didn't stop when asked.
      const stuck = before !== null && final.type === "error" && final.code === "canceled";
      if (seat.cur ? worn(seat.cur) : stuck)
        void this.queue(seat, () => this.startNext(seat, voice, req, ctx)).catch(() => undefined);
      return final;
    });
  }

  private async speak(
    seat: Seat,
    voice: VoiceTurn,
    req: BrainTurnRequest,
    ctx: BrainTurnContext,
  ): Promise<WireBrainEvent> {
    if (ctx.signal?.aborted) return canceled();
    const startedAt = Date.now();
    let firstEventMs: number | undefined;
    const emit = (e: WireBrainEvent) => {
      firstEventMs ??= Date.now() - startedAt;
      ctx.emit(e);
    };
    const launch = await this.launch(voice.system, req, ctx);
    if ("type" in launch) {
      this.drop(seat);
      return launch;
    }
    let talker = this.open(seat, launch.sig);
    let warm = talker !== null;
    let prompt = talker && voicePrompt(talker, voice);
    for (let again = false; ; again = true) {
      if (!talker || !prompt) {
        warm = false;
        this.drop(seat);
        talker = await this.start(seat, launch);
        seat.cur = talker;
        prompt = voicePrompt(talker, voice);
      }
      if (ctx.signal?.aborted) return canceled();
      if (!prompt) throw new RunnerError("bad_request", "Invalid spoken answer");
      talker.read = prompt.lines;
      talker.written = [];
      const out = await answerOn(talker, contentOf(prompt.text, voice, talker.pictures), {
        emit,
        signal: ctx.signal,
        deltaMs: this.o.deltaMs ?? VOICE_DELTA_MS,
        redact: launch.redact,
        ...(launch.signIn.planKey || launch.signIn.token ? { refused: TOKEN_REFUSED } : {}),
        onRateLimit: (info) => this.o.accounts?.noteRateLimit?.(seat.account ?? OWN_USAGE_ID.claude_code, info),
      });
      const { breach } = talker.proc;
      if (out.gone || breach || (out.final?.type === "error" && out.final.code === "not_logged_in")) this.drop(seat);
      if (breach) {
        this.log(`[${ctx.agent.handle}] a spoken answer stopped: ${breach}`);
        return errorEvent("tools_not_locked", breach, false);
      }
      if (out.final) {
        const { final } = out;
        if (final.type !== "done" && final.type !== "error") return final;
        return { ...final, timings: { warm, ...(firstEventMs !== undefined ? { firstEventMs } : {}) } };
      }
      // Dead before a word: a new process answers, once. After one, people heard the start of an answer that is over.
      if (this.seats.get(seat.key) === seat && (out.spoke || again))
        return endedError(talker.proc, { secrets: { env: {}, redact: launch.redact, hold: 0 } });
      talker = this.open(seat, launch.sig);
      prompt = talker && voicePrompt(talker, voice);
    }
  }

  /** The seat's open process for this launch: its next one once the current is worn, gone or started otherwise. */
  private open(seat: Seat, sig: string): Talker | null {
    const usable = (t: Talker | null) => alive(t) && t.sig === sig && !worn(t);
    if (!usable(seat.cur)) {
      this.drop(seat);
      seat.cur = seat.next;
      seat.next = null;
    }
    if (!usable(seat.cur)) this.drop(seat);
    return seat.cur;
  }

  private async startNext(seat: Seat, voice: VoiceTurn, req: BrainTurnRequest, ctx: BrainTurnContext) {
    if (seat.ended || seat.next || this.left(seat) || this.count(seat.agentId) >= VOICE_MAX_PROCESSES) return;
    const launch = await this.launch(voice.system, req, ctx);
    if (!("type" in launch)) seat.next = await this.start(seat, launch);
  }

  /**
   * One answer by a CLI that starts for each: its locked `chat` turn, given the whole call every time. The folder is
   * the caller's to delete; a runner that died before that clears it with the rest.
   */
  oneTurn(req: BrainTurnRequest): { req: BrainTurnRequest; spoken: SpokenAnswer } {
    const voice = voiceOf(req);
    const dir = path.join(this.o.root, randomUUID());
    const cwd = path.join(dir, "empty");
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const shown = voice.pictures ?? [];
    // Codex alone takes an image file; another CLI's agent says it can't see rather than make up what is shown.
    const sees = req.kind === "codex";
    const pictures = (sees ? shown : []).map((p, i) => {
      const file = path.join(dir, `${i + 1}.${p.mediaType === "image/png" ? "png" : "jpg"}`);
      writeFileSync(file, Buffer.from(p.data, "base64"), { mode: 0o600 });
      return file;
    });
    const named = shown.map((p, i) => (sees ? `Picture ${i + 1}: ${p.name}.` : p.name));
    const seen = sees ? named.join("\n") : `You can't see pictures here: ${named.join(", ")}.`;
    return {
      req: {
        ...req,
        session: { id: req.session.id, resume: false },
        cwd: "",
        system: voiceSystem(voice),
        prompt: [...(shown.length > 0 ? [seen] : []), voicePrompt(newVoiceMemory(), voice)?.text].join("\n\n"),
        mcp: { token: "" },
        permissions: { mode: "chat" },
      },
      spoken: { dir, cwd, pictures },
    };
  }

  /** `brain.warm`: opens the seat's process, so the first answer finds it; `end` closes it. */
  async prewarm(req: BrainWarmRequest, ctx: BrainTurnContext): Promise<BrainWarmReply> {
    const { voice } = req;
    if (typeof voice?.system !== "string") throw new RunnerError("bad_request", "Invalid spoken answer");
    const none: BrainWarmReply = { open: false, started: false };
    const seat = this.seat(req, ctx);
    return this.queue(seat, async () => {
      seat.ended = voice.end === true;
      if (voice.end) {
        this.shut(seat);
        return none;
      }
      seat.yields = voice.yields === true;
      const launch = await this.launch(voice.system, req, ctx);
      if ("type" in launch) return none;
      if (this.open(seat, launch.sig)) return { open: true, started: false };
      seat.cur = await this.start(seat, launch);
      return { open: true, started: true };
    }).catch(() => none);
  }

  private seat(req: Pick<BrainTurnRequest, "session" | "account">, ctx: BrainTurnContext): Seat {
    if (this.closed) throw new RunnerError("dropped", "The runner is stopping.");
    const session = req.session?.id;
    if (typeof session !== "string" || !SESSION_ID.test(session))
      throw new RunnerError("bad_request", "The session must be a UUID");
    const key = brainKey(ctx.agent.id, session);
    const known = this.seats.get(key);
    if (known) return known;
    const seat: Seat = {
      key,
      agentId: ctx.agent.id,
      account: typeof req.account === "string" && req.account ? req.account : null,
      cur: null,
      next: null,
      queued: 0,
      last: Promise.resolve(),
      lastUsed: Date.now(),
    };
    this.seats.set(key, seat);
    return seat;
  }

  private queue<T>(seat: Seat, next: () => Promise<T>): Promise<T> {
    clearTimeout(seat.idle);
    seat.queued++;
    const run = seat.last.then(next).finally(() => {
      seat.lastUsed = Date.now();
      if (--seat.queued > 0) return;
      // Its agent left that sign-in meanwhile, or nothing is open: the seat goes.
      if (this.left(seat) || (!alive(seat.cur) && !alive(seat.next))) return this.leave(seat);
      seat.idle = setTimeout(() => this.leave(seat), this.o.idleMs ?? VOICE_IDLE_MS);
      seat.idle.unref?.();
    });
    seat.last = run.catch(() => undefined);
    return run;
  }

  /** The sign-in and settings a process starts with, or the event that says why it can't. */
  private async launch(
    system: string,
    req: Pick<BrainTurnRequest, "account" | "model" | "effort">,
    ctx: BrainTurnContext,
  ): Promise<Launch | WireBrainEvent> {
    let signIn: Launch["signIn"] = {};
    if (ctx.delegated) signIn = { home: ctx.delegated.configDir };
    else if (req.account) {
      if (!isAccountId(req.account)) throw new RunnerError("bad_request", "Invalid account id");
      const found = await accountSignIn(this.o.accounts, "claude_code", req.account, ctx.grant);
      if (found === "signed_out") return errorEvent("not_logged_in", ACCOUNT_SIGNED_OUT, true);
      if (found === "missing") return errorEvent("account_missing", ACCOUNT_MISSING_MESSAGE.claude_code, false);
      signIn = found;
    }
    const model = turnModel(req);
    const effort = isBrainEffort(req.effort) ? req.effort : undefined;
    const secret = signIn.planKey?.key ?? signIn.token;
    const known = signIn.home ? withSignIn(null, signIn as AccountSignIn)?.redact : undefined;
    return {
      sig: createHash("sha256")
        .update(JSON.stringify([system, model, effort, req.account, secret]))
        .digest("hex"),
      system,
      signIn,
      model,
      effort,
      ctx,
      redact: (text) => redactTokenShapes(known ? known(text) : text),
    };
  }

  private count(agentId: string) {
    let n = 0;
    for (const s of this.seats.values()) if (s.agentId === agentId) n += Number(alive(s.cur)) + Number(alive(s.next));
    return n;
  }

  /**
   * Room for one more process of the agent's: one that `yields`, in the middle of a decision too, else the call that spoke
   * least recently, gives its own up.
   */
  private makeRoom(seat: Seat) {
    while (this.count(seat.agentId) >= VOICE_MAX_PROCESSES) {
      const [idle] = [...this.seats.values()]
        .filter((s) => s !== seat && s.agentId === seat.agentId && (s.queued === 0 || s.yields) && !seat.yields)
        .sort((a, b) => Number(b.yields ?? false) - Number(a.yields ?? false) || a.lastUsed - b.lastUsed);
      if (!idle) throw noRoom();
      this.leave(idle);
    }
  }

  private async start(seat: Seat, launch: Launch): Promise<Talker> {
    this.makeRoom(seat);
    const { ctx, signIn } = launch;
    const { delegated } = ctx;
    // Two processes on one sign-in race on its refresh token.
    await yieldRoute("claude_code", signIn.home);
    const id = randomUUID();
    const dir = path.join(delegated?.room ?? this.o.root, id);
    try {
      // Delegated: root's, read by the sign-in's user through the default ACL on its room, which these modes unmask.
      mkdirSync(dir, { recursive: true, mode: delegated ? 0o750 : 0o700 });
      const mode = delegated ? 0o640 : 0o600;
      const systemFile = path.join(dir, "system.txt");
      const settingsFile = path.join(dir, "settings.json");
      const cwd = path.join(dir, "empty");
      const launched = delegated ? await delegated.launch((await delegated.where()).cwd) : null;
      if (!launched) mkdirSync(cwd, { mode: 0o700 });
      const keyPlan = signIn.planKey ? planOf(signIn.planKey.provider) : undefined;
      const plan = keyPlan && planForTurn(keyPlan, launch.model);
      const model = plan ? claudeCodeModel(plan, launch.model) : launch.model;
      const settings = {
        disableAllHooks: true,
        ...(signIn.home ? { cleanupPeriodDays: ACCOUNT_TRANSCRIPT_DAYS } : {}),
        env: signIn.home ? accountSettingsEnv(plan, model) : accountSettingsEnv(undefined, model, process.env, true),
      };
      const env: NodeJS.ProcessEnv = {
        ...(launched
          ? launched.env
          : { ...(signIn.home ? accountEnv("claude_code", signIn.home) : process.env), ...runTmpEnv(brainTmpDir(id)) }),
        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
        // `@path` in what a person says or writes would have the CLI read that file into the call.
        CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
        ...(plan && signIn.planKey ? { [plan.claudeCode.tokenEnv]: signIn.planKey.key } : {}),
      };
      writeFileSync(systemFile, voiceSystem(launch), { mode });
      writeFileSync(settingsFile, JSON.stringify(settings), { mode });
      if (this.closed) throw new RunnerError("dropped", "The runner is stopping.");
      // It gave its place up (`makeRoom`) with work still waiting: nobody would find what opens here to close it.
      if (this.seats.get(seat.key) !== seat) throw noRoom();
      const proc = new ClaudeProcess(
        launched?.command ?? this.o.claudeCommand ?? ["claude"],
        claudeBrainArgs({
          ...brainProfileLaunch("chat", false),
          voice: true,
          session: randomUUID(),
          resume: false,
          systemFile,
          settingsFile,
          ...(model ? { model } : {}),
          ...(launch.effort ? { effort: launch.effort } : {}),
          ...(plan ? { noFallback: true } : {}),
        }),
        launched?.cwd ?? cwd,
        env,
        this.o.spawn,
        signIn.token,
        settings.env,
      );
      proc.lock = voiceToolsBreach;
      // Read as it started: what was said before the call is in it.
      proc.onInit = () => rmSync(systemFile, { force: true });
      proc.parser.planKey = Boolean(plan);
      // Nobody answers for a CLI that hears strangers.
      proc.onControl = (subtype) => this.log(`[${ctx.agent.handle}] refused the CLI's control_request ${subtype}`);
      proc.onExit(() => this.clean(dir, id));
      this.log(`[${ctx.agent.handle}] a process to speak in a call`);
      return {
        ...newVoiceMemory(),
        proc,
        sig: launch.sig,
        pictures: new Map(),
        answers: 0,
        firstContext: 0,
        context: 0,
        totals: new Map(),
      };
    } catch (err) {
      this.clean(dir, id);
      throw err;
    }
  }

  private clean(dir: string, id: string) {
    rmSync(dir, { recursive: true, force: true });
    rmSync(brainTmpDir(id), { recursive: true, force: true });
  }

  private drop(seat: Seat) {
    seat.cur?.proc.close();
    seat.cur = null;
  }

  private shut(seat: Seat) {
    this.drop(seat);
    seat.next?.proc.close();
    seat.next = null;
  }

  /** The seat is over: its processes close. */
  private leave(seat: Seat) {
    clearTimeout(seat.idle);
    this.shut(seat);
    if (this.seats.get(seat.key) === seat) this.seats.delete(seat.key);
  }

  /** Whether the session `key` (`brainKey`) has an open process: its next answer starts none. */
  warm(key: string) {
    const seat = this.seats.get(key);
    return seat !== undefined && (alive(seat.cur) || alive(seat.next));
  }

  /** An agent speaks in a call here, or is between two answers of one. */
  inCall() {
    return [...this.seats.values()].some((s) => !s.ended);
  }

  /** Whether a process of that sign-in is open (`null`: the computer's own): nothing else may start on it meanwhile. */
  holds(account: string | null) {
    return [...this.seats.values()].some((s) => s.account === account && (alive(s.cur) || alive(s.next)));
  }

  /** As `BrainManager.keepAccount`: a process on a sign-in its agent left closes, a busy one once it said its answer. */
  keepAccount(account: string | null, also: readonly string[] = [], agentId = "") {
    this.keeps.set(agentId, new Set([...(account ? [account] : []), ...also]));
    for (const s of [...this.seats.values()]) if (s.queued === 0 && this.left(s)) this.leave(s);
  }

  private left(s: Seat) {
    const keep = this.keeps.get(s.agentId) ?? this.keeps.get("");
    return keep !== undefined && s.account !== null && !keep.has(s.account);
  }

  private log(line: string) {
    this.o.log?.(line);
  }

  close() {
    this.closed = true;
    for (const s of [...this.seats.values()]) this.leave(s);
  }
}

/** The message with the pictures its process hasn't seen, each named. */
function contentOf(text: string, voice: VoiceTurn, seen: Map<string, string>) {
  const input = neutralizeCliInput(text);
  const pictures = (voice.pictures ?? []).filter((p) => {
    const hash = createHash("sha256").update(p.data).digest("hex");
    if (seen.get(p.name) === hash) return false;
    seen.set(p.name, hash);
    return true;
  });
  if (pictures.length === 0) return input;
  return [
    ...pictures.flatMap((p) => [
      { type: "text", text: neutralizeCliInput(`${p.name}:`) },
      { type: "image", source: { type: "base64", media_type: p.mediaType, data: p.data } },
    ]),
    { type: "text", text: input },
  ];
}

/** Who holds a sign-in, its calls included: a call's process is never closed for a route (`brain.route`). */
export const withVoice = (brains: RouteHolder | undefined, voice: RouteHolder | undefined): RouteHolder | undefined =>
  voice && {
    holds: (account) => voice.holds(account) || Boolean(brains?.holds(account)),
    yieldIdle: async (account) =>
      voice.holds(account) || Boolean(await (brains?.yieldIdle ? brains.yieldIdle(account) : brains?.holds(account))),
  };
