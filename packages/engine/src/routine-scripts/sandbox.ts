import { createRequire } from "node:module";
import variant from "@jitl/quickjs-wasmfile-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";

/**
 * The interpreter a routine's script runs in (ADR 0317 §1): QuickJS compiled to WebAssembly, inside this process, an
 * interpreter of its own per firing (`newInterpreter`). The script sees nothing but what `runScript` hands it: one
 * function per tool it may call, its state, a fixed choice from the judge, a log and the firing's times. No network,
 * file system, timer or host object; every way out is a call the host decides. CPU time (in all and at a stretch),
 * memory, stack, wall time, calls, answer size and state size are all bounded, and breaking a bound ends the firing as
 * a failure, never as "nothing new".
 *
 * The script is untrusted: whatever it does inside the interpreter changes only its own outcome, which the host
 * checks again. The host keeps three rules so it can't do more: every entry into the interpreter is timed against
 * the CPU budget (the interrupt handler stops anything that runs outside a timed entry), the host never hands an
 * error object in (answers are JSON the prelude reads), and every handle still open when a firing ends is freed.
 */

export const SCRIPT_LIMITS = {
  /** The script's source. */
  codeChars: 16_000,
  /** What it does, in its agent's words. */
  summaryChars: 400,
  /** Interpreter time across the firing, tool calls not counted. */
  cpuMs: 1_000,
  /**
   * Interpreter time without a break. It runs on the thread that serves every request of this process, which waits
   * on it meanwhile: never longer than the 100 ms at which the server counts its loop late. A heavy script (six pages
   * of a 50,000-character answer, filtered, sorted and compared) works about 25 ms at a stretch at most.
   */
  sliceMs: 100,
  /** The whole firing, tool calls included. */
  wallMs: 120_000,
  /** What the interpreter's memory may grow past its start (`START_BYTES`): it can't grow further. */
  memoryBytes: 32 * 1024 * 1024,
  /** Well inside the WebAssembly module's own 5 MiB stack, so QuickJS stops first. */
  stackBytes: 512 * 1024,
  /** Tool calls in one firing, and at once. */
  calls: 30,
  callsAtOnce: 4,
  /** One call's arguments, as JSON. */
  inputChars: 32_000,
  /** `ai.choose` questions in one firing. */
  choices: 5,
  /** Its state between firings, as JSON. */
  stateChars: 64_000,
  /**
   * What a report posts (hand_off's own limit, `MAX_HAND_OFF`, held equal by the sandbox's test: this module imports
   * nothing of the engine, so that nothing it pulls in can reach it before it loads), a silent note, an escalation's
   * reason and facts.
   */
  reportChars: 8_000,
  noteChars: 4_000,
  reasonChars: 300,
  factsChars: 8_000,
  /** A widget's new data, as JSON (its own limits, `WIDGET_LIMITS`, keep it far smaller). */
  dataChars: 16_000,
  /** An update's line for the widget's history: `update_widget`'s own limit (`WIDGET_SUMMARY_MAX`, held by the test). */
  updateSummaryChars: 280,
  /** `console.log` lines kept, and each line's length. */
  logLines: 50,
  logChars: 300,
} as const;

/** What another caller may set for itself: a browser script makes many more, far smaller, calls (ADR 0332). */
export type ScriptLimits = { [K in "calls" | "reportChars"]: number };

/** How a firing of the script ended (ADR 0317 §1; a widget's, its addendum). */
export type ScriptEnding =
  /** The message the agent would hand off, posted as-is. */
  | { kind: "report"; message: string }
  /** Nothing new: the note is the run's record. */
  | { kind: "silent"; note: string }
  /** A widget's new data, as the agent would give `update_widget`, and its history line. */
  | { kind: "update"; data: Record<string, unknown>; summary: string }
  /** This firing needs the agent: the same run goes on with the model, with these. */
  | { kind: "escalate"; reason: string; facts: unknown };

/** Why a script failed, a code the app translates. */
export type ScriptErrorCode =
  /** It doesn't parse, or has no default export function. */
  | "script.invalid"
  /** It threw, or a promise it awaited rejected. */
  | "script.threw"
  /** A tool it called answered with an error. */
  | "script.tool"
  /** It broke a limit: time, memory, stack, calls, sizes. */
  | "script.limit"
  /** It returned something other than its endings (`report()`, `silent()`, `escalate()`, a widget's `update()`). */
  | "script.ending"
  /** A widget's data it gave aren't valid for its widget (checked by the host, as `update_widget` checks). */
  | "script.data"
  /** Its state isn't plain JSON, or is too big. */
  | "script.state"
  /** The run was stopped while it worked. */
  | "script.stopped";

export class ScriptError extends Error {
  /** The host saw a read fail. A ToolError string from the script itself proves nothing. */
  readFailed = false;
  /** The tools it called before it failed, in order, and what it logged: for its agent to see what went wrong. */
  calls: string[] = [];
  logs: string[] = [];
  constructor(
    readonly code: ScriptErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ScriptError";
  }
}

/** A tool's answer as the script reads it. */
export interface ScriptAnswer {
  text: string;
  data?: Record<string, unknown> | null;
  isError: boolean;
}

/** What the host gives one firing. */
export interface ScriptHost {
  /** The tools the script may call, by name: anything else isn't there. */
  tools: readonly string[];
  /** One tool call, through the Tool Gateway. */
  call(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<ScriptAnswer>;
  /** One fixed choice from the workspace's judge; absent: `ai.choose` throws. */
  choose?(question: string, choices: string[], facts: unknown): Promise<string>;
  /** The run's own stop. */
  signal?: AbortSignal;
}

/** The firing's times, ISO strings. */
export interface ScriptTimes {
  now: string;
  dueAt: string;
  lastRunAt: string | null;
}

/**
 * A widget's script (ADR 0317, widgets): it ends in `update(data, summary)` or `escalate(reason, facts)`, never a report
 * or a silence, and reads what the widget showed before the firing (`shown`, null when it had nothing).
 */
export interface ScriptWidgetInput {
  shown: Record<string, unknown> | null;
}

export interface ScriptRun {
  ending: ScriptEnding;
  /** Before returning, the script actually inspected at least one successful answer. */
  readSource: boolean;
  /** A failed call or unreadable answer invalidates both the result and its time cursor. */
  readFailed?: true;
  /** Its state after the firing, to save when the firing ends well. */
  state: Record<string, unknown>;
  /** The tools it called, in order. */
  calls: string[];
  /** What it logged. */
  logs: string[];
  /** Wall time of the firing (ms). */
  ms: number;
}

/** A WebAssembly page. */
const PAGE = 65_536;
/** The memory the interpreter's build starts with (Emscripten's 16 MiB, its 5 MiB stack included). */
const START_BYTES = 16 * 1024 * 1024;

let compiled: Promise<WebAssembly.Module> | null = null;
/**
 * The interpreter's WebAssembly, compiled once per process on first use, its file read in its package (which the
 * native build keeps beside its bundle, as resvg's).
 */
const compiledQuickJs = () => {
  compiled ??= Bun.file(createRequire(import.meta.url).resolve("@jitl/quickjs-wasmfile-release-sync/wasm"))
    .arrayBuffer()
    .then((bytes) => WebAssembly.compile(bytes))
    .catch((error) => {
      compiled = null;
      throw error;
    });
  return compiled;
};

/**
 * An interpreter of its own for one firing or one check: an instance of the compiled module in a memory that can't
 * grow past `memoryBytes` beyond its start, dropped with everything in it once the firing ends (about 1.5 ms to make,
 * 0.4 MB while it lives). QuickJS's own memory limit can't be the bound: this build can't read a block's size
 * (`malloc_usable_size` is missing under Emscripten), so it counts allocations, not bytes, and a script making long
 * strings once grew a module all firings shared past 300 MiB under a 32 MiB limit, memory WebAssembly never gives
 * back. Its own instance also keeps what one firing breaks (an abort, a runtime QuickJS won't free) from all others.
 */
function newInterpreter(): Promise<QuickJSWASMModule> {
  const wasmMemory = new WebAssembly.Memory({
    initial: START_BYTES / PAGE,
    maximum: (START_BYTES + SCRIPT_LIMITS.memoryBytes) / PAGE,
  });
  return newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmModule: compiledQuickJs, wasmMemory }));
}

/**
 * Runs inside the interpreter before the script: takes the host's functions off the global object, keeps its own
 * copies of what it relies on, and builds what the script's default export receives. Written here, never by an agent.
 * Every host answer comes in as JSON, `{"value": …}` or `{"error": "…"}`.
 */
const PRELUDE = `"use strict";
(() => {
  const call = globalThis.__hostCall;
  const choose = globalThis.__hostChoose;
  const log = globalThis.__hostLog;
  const refuse = globalThis.__hostRefuse;
  delete globalThis.__hostCall;
  delete globalThis.__hostChoose;
  delete globalThis.__hostLog;
  delete globalThis.__hostRefuse;
  const { parse, stringify } = JSON;
  const { freeze, create, assign, defineProperty } = Object;
  const isArray = Array.isArray;
  const apply = Reflect.apply;
  const P = Proxy;
  const then = Promise.prototype.then;
  const S = String;
  const TRUNCATED = "\\n[truncated]";
  class ToolError extends Error {
    constructor(tool, text) {
      super(tool + " failed: " + text);
      this.name = "ToolError";
      this.tool = tool;
    }
  }
  const settle = (raw) => {
    const r = parse(raw);
    if (r.error !== undefined) throw new Error(r.error);
    return r.value;
  };
  // Per interpreter, hence per firing. Awaiting a tool and discarding its reply is no evidence.
  let inspected = false;
  const answerOf = (tool, a) => {
    if (a.isError) throw new ToolError(tool, a.text);
    const text = a.text;
    const data = a.data ?? null;
    const cut = a.cut === true;
    return freeze({
      get text() { inspected = true; return text; },
      get data() { inspected = true; return data; },
      json() {
        inspected = true;
        try {
          return parse(text);
        } catch {}
        if (data !== null && typeof data === "object") return data;
        refuse(tool);
        if (cut || text.endsWith(TRUNCATED))
          throw new TypeError(tool + "'s answer was cut before its end: ask it for fewer items");
        throw new TypeError(tool + "'s answer is not JSON: read .text");
      },
    });
  };
  const shown = (v) => {
    if (typeof v === "string") return v;
    try {
      const j = stringify(v);
      return j === undefined ? S(v) : j;
    } catch {
      return S(v);
    }
  };
  const line = (...args) => {
    log(args.map(shown).join(" "));
  };
  defineProperty(globalThis, "console", {
    value: freeze({ log: line, info: line, warn: line, error: line, debug: line }),
    writable: false,
    configurable: false,
  });
  const ending = (e) => freeze(assign(create(null), e, { __ending: true }));
  /** An error as words: name, message and its first place. */
  const describe = (e) => {
    try {
      if (e !== null && typeof e === "object") {
        const name = typeof e.name === "string" ? e.name : "";
        const message = typeof e.message === "string" ? e.message : "";
        const stack = typeof e.stack === "string" ? e.stack : "";
        const where = stack.split("\\n").find((l) => l.trim().startsWith("at ")) ?? "";
        const head = name && message ? name + ": " + message : name || message || S(e);
        return where ? head + " (" + where.trim() + ")" : head;
      }
      return S(e);
    } catch {
      return "An error that could not be read";
    }
  };
  const not = (what) => () => {
    throw new TypeError(what);
  };
  const run = async (main, names, state, times, widget) => {
    const tools = create(null);
    for (const name of names) {
      tools[name] = async (input) => {
        if (input !== undefined && (input === null || typeof input !== "object" || isArray(input))) {
          refuse(name);
          throw new TypeError(name + " takes one object of arguments");
        }
        return answerOf(name, settle(await call(name, stringify(input ?? {}))));
      };
    }
    // A widget's script redoes its widget; a routine's reports or stays silent. The other's endings say so.
    const endings = widget
      ? {
          update: (data, summary) =>
            ending({ kind: "update", data, summary: summary === undefined ? "" : S(summary) }),
          report: not("A widget's script ends in update(data, summary) or escalate(reason, facts), never report()"),
          silent: not("A widget's script ends in update(data, summary) or escalate(reason, facts), never silent()"),
          shown: widget.shown,
        }
      : {
          report: (message) => ending({ kind: "report", message: S(message ?? "") }),
          silent: (note) => ending({ kind: "silent", note: note === undefined ? "" : S(note) }),
          update: not("update() is a widget's: a routine's script ends in report(), silent() or escalate()"),
        };
    const sdk = freeze({
      // A name its code didn't list, or one this run may no longer use, says so instead of "not a function", and is a
      // read that failed: caught, the script's silence proves nothing.
      tools: new P(freeze(tools), {
        get(target, key) {
          if (typeof key !== "string" || key in target || key === "then" || key === "toJSON") return target[key];
          refuse(key);
          throw new TypeError(
            "There is no tool " + key + " here: a script calls only the reads its code names, that its agent may use",
          );
        },
      }),
      state,
      ...endings,
      escalate: (reason, facts) =>
        ending({ kind: "escalate", reason: S(reason ?? ""), facts: facts === undefined ? null : facts }),
      ai: freeze({
        choose: async (question, choices, facts) => {
          if (!isArray(choices)) {
            refuse("ai.choose");
            throw new TypeError("ai.choose takes a question, a list of choices and facts");
          }
          return settle(await choose(S(question ?? ""), stringify(choices.map(S)), stringify(facts ?? null) ?? "null"));
        },
      }),
      now: times.now,
      dueAt: times.dueAt,
      lastRunAt: times.lastRunAt,
    });
    const e = await main(sdk);
    // Serializing state or an ending can itself call getters after the decision was made.
    const readSource = inspected;
    if (!e || e.__ending !== true) return stringify({ noEnding: true });
    let facts;
    try {
      facts = stringify(e.facts ?? null) ?? "null";
    } catch {
      return stringify({ endingError: "escalate()'s facts must be plain JSON." });
    }
    let data;
    if (e.kind === "update") {
      try {
        data = stringify(e.data);
      } catch {}
      if (typeof data !== "string") return stringify({ endingError: "update()'s data must be plain JSON." });
    }
    let kept;
    try {
      kept = stringify(state);
    } catch {}
    if (typeof kept !== "string") return stringify({ stateError: "Its state must be plain JSON." });
    return stringify({
      readSource,
      kind: e.kind,
      message: e.message,
      note: e.note,
      reason: e.reason,
      facts,
      data,
      summary: e.summary,
      state: kept,
    });
  };
  const runScript = (main, names, state, times, widget, done, fail) => {
    apply(then, run(main, names, state, times, widget), [(raw) => done(raw), (e) => fail(describe(e))]);
  };
  defineProperty(globalThis, "__runScript", { value: runScript, writable: false, configurable: false });
})();
`;

/** An error's words from inside the interpreter: its name, message and first place, cut. */
function errorText(ctx: QuickJSContext, handle: QuickJSHandle): string {
  const dumped = ctx.dump(handle) as unknown;
  if (dumped && typeof dumped === "object") {
    const e = dumped as { name?: unknown; message?: unknown; stack?: unknown };
    const where = typeof e.stack === "string" ? e.stack.split("\n").find((l) => l.trim().startsWith("at ")) : "";
    const head = [e.name, e.message].filter((p) => typeof p === "string" && p).join(": ");
    return cut(`${head || String(dumped)}${where ? ` (${where.trim()})` : ""}`, 500);
  }
  return cut(String(dumped), 500);
}

/** A thrown error's code: a tool's failure, the interpreter's own limits, or the script's own throw. */
function failureCode(text: string): ScriptErrorCode {
  if (/^ToolError\b/.test(text)) return "script.tool";
  if (/^InternalError: (out of memory|stack overflow|interrupted)/.test(text)) return "script.limit";
  return "script.threw";
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** A plain JSON object, or null. */
function plainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The slice limit in force: `SCRIPT_LIMITS.sliceMs` unless a test relaxed it. */
let sliceMs: number = SCRIPT_LIMITS.sliceMs;

/**
 * Tests only. The slice is wall time, so a loaded test runner's pause (its garbage collector, other jobs on its CPUs)
 * trips it in a script that does almost nothing: tests that aren't about the slice relax it. No argument restores it.
 */
export function setScriptSliceMs(ms: number = SCRIPT_LIMITS.sliceMs) {
  sliceMs = ms;
}

/** Checks a script parses as a module with a default export function. Its top level runs, with no tools. */
export async function checkScript(code: string): Promise<void> {
  if (!code.trim()) throw new ScriptError("script.invalid", "The script is empty.");
  if (code.length > SCRIPT_LIMITS.codeChars)
    throw new ScriptError("script.invalid", `The script is longer than ${SCRIPT_LIMITS.codeChars} characters.`);
  const qjs = await newInterpreter();
  const rt = qjs.newRuntime();
  try {
    rt.setMaxStackSize(SCRIPT_LIMITS.stackBytes);
    const deadline = performance.now() + sliceMs;
    rt.setInterruptHandler(() => performance.now() > deadline);
    const ctx = rt.newContext();
    try {
      moduleMain(ctx, code).dispose();
    } finally {
      ctx.dispose();
    }
  } finally {
    rt.dispose();
  }
}

/** Evaluates the script as a module and returns its default export function (the caller disposes it). */
function moduleMain(ctx: QuickJSContext, code: string): QuickJSHandle {
  const evaluated = ctx.evalCode(code, "routine.js", { type: "module" });
  if (evaluated.error) {
    const why = errorText(ctx, evaluated.error);
    evaluated.error.dispose();
    throw new ScriptError("script.invalid", why);
  }
  // The module's exports, or a promise of them: a module without top-level await has settled already.
  let exportsHandle = evaluated.value;
  const state = ctx.getPromiseState(evaluated.value);
  if (state.type === "rejected") {
    const why = errorText(ctx, state.error);
    state.error.dispose();
    evaluated.value.dispose();
    throw new ScriptError("script.invalid", why);
  }
  if (state.type === "pending") {
    evaluated.value.dispose();
    throw new ScriptError("script.invalid", "The script's module must not wait at its top level.");
  }
  if (state.value !== evaluated.value) {
    exportsHandle = state.value;
    evaluated.value.dispose();
  }
  const main = ctx.getProp(exportsHandle, "default");
  exportsHandle.dispose();
  if (ctx.typeof(main) !== "function") {
    main.dispose();
    throw new ScriptError("script.invalid", "The script must `export default async function ({ tools, state, … })`.");
  }
  return main;
}

/** A value handed into the interpreter as JSON (the caller disposes it). */
function vmJson(ctx: QuickJSContext, value: unknown): QuickJSHandle {
  const json = ctx.getProp(ctx.global, "JSON");
  const parse = ctx.getProp(json, "parse");
  const source = ctx.newString(JSON.stringify(value));
  try {
    return ctx.unwrapResult(ctx.callFunction(parse, json, source));
  } finally {
    source.dispose();
    parse.dispose();
    json.dispose();
  }
}

/** A tool's answer as handed in: its text held to the limit (`cut` when it wasn't whole), data when it fits too. */
function handedAnswer(answer: ScriptAnswer, limit: number) {
  const whole = typeof answer.text === "string" ? answer.text : "";
  const kept = whole.length > limit ? whole.slice(0, limit) : whole;
  let data = plainObject(answer.data);
  if (data) {
    try {
      if (JSON.stringify(data).length + kept.length > limit) data = null;
    } catch {
      data = null;
    }
  }
  return { text: kept, data, isError: answer.isError === true, ...(kept.length < whole.length ? { cut: true } : {}) };
}

/** A tool's answer, at most, as handed into the interpreter (the gateway caps text at 50,000 characters already). */
const ANSWER_CHARS = 256_000;

/** The failed reads a firing names in why it went to its agent: one is enough to send it, a script may make up more. */
const REFUSED_NAMED = 8;

/**
 * Runtimes QuickJS refused to free since the process started (a handle left open): their interpreter goes with them,
 * but it means something here is wrong. Always 0; tests hold it.
 */
export const sandboxHealth = { disposeFailures: 0 };

type Outcome = { raw: string } | { thrown: string };

/**
 * Runs one firing of a script (a widget's with `widget`). Resolves with how it ended and its state; throws
 * `ScriptError` when it fails (the firing then goes to the agent). Disposes everything it made, whatever happens.
 */
export async function runScript(
  code: string,
  input: {
    state: Record<string, unknown>;
    times: ScriptTimes;
    host: ScriptHost;
    widget?: ScriptWidgetInput;
    limits?: ScriptLimits;
  },
): Promise<ScriptRun> {
  const started = Date.now();
  const limits: ScriptLimits = input.limits ?? SCRIPT_LIMITS;
  const { host } = input;
  const calls: string[] = [];
  let failedCall = false;
  /** The reads that failed, however they failed (the script may have caught it): a few names, each cut. */
  const refused = new Set<string>();
  const refuse = (read: string) => {
    if (refused.size < REFUSED_NAMED) refused.add(cut(read, 80));
  };
  const logs: string[] = [];
  const failed = (error: ScriptError) => {
    error.readFailed = failedCall;
    error.calls = [...calls];
    error.logs = [...logs];
    return error;
  };
  if (host.signal?.aborted) throw failed(new ScriptError("script.stopped", "The run was stopped."));
  const qjs = await newInterpreter();
  if (host.signal?.aborted) throw failed(new ScriptError("script.stopped", "The run was stopped."));
  const rt = qjs.newRuntime();
  const reads = new AbortController();
  let choices = 0;
  let cpuUsed = 0;
  let sliceStart = 0;
  let depth = 0;
  let disposed = false;
  let running = 0;
  /** Host promises handed in and not settled yet: none, no job left and no ending means it waits on nothing. */
  let outstanding = 0;
  const waiting: (() => void)[] = [];
  /** Every host promise handed in, freed when the firing ends (QuickJS won't free a runtime with one open). */
  const open = new Set<QuickJSDeferredPromise>();
  /** How the script's own promise settled, as words: no handle leaves the interpreter on this path. */
  let outcome: Outcome | null = null;
  let finish: (value: Outcome) => void = () => {};
  const finished = new Promise<Outcome>((resolve) => {
    finish = resolve;
  });
  /** Why the host ended it (a limit, a stop): set once, and the firing's wait ends with it. */
  let broke: ScriptError | null = null;
  let endWith: (error: ScriptError) => void = () => {};
  const ended = new Promise<never>((_, reject) => {
    endWith = reject;
  });
  void ended.catch(() => {});
  const breakWith = (error: ScriptError) => {
    broke ??= error;
    endWith(broke);
    return broke;
  };
  rt.setMaxStackSize(SCRIPT_LIMITS.stackBytes);
  rt.setInterruptHandler(() => {
    // Nothing of the script may run outside a timed entry, nor after the firing was ended.
    if (broke || depth === 0) return true;
    const slice = performance.now() - sliceStart;
    if (slice > sliceMs) {
      breakWith(
        new ScriptError(
          "script.limit",
          `The script worked over ${sliceMs} ms without a break, which the server can't wait for: do less between its calls.`,
        ),
      );
      return true;
    }
    if (cpuUsed + slice > SCRIPT_LIMITS.cpuMs) {
      breakWith(new ScriptError("script.limit", `The script ran past ${SCRIPT_LIMITS.cpuMs} ms of its own time.`));
      return true;
    }
    return false;
  });
  /** Every entry into the interpreter: its time counts against the CPU budget. */
  const inVm = <T>(fn: () => T): T => {
    if (depth++ === 0) sliceStart = performance.now();
    try {
      return fn();
    } finally {
      if (--depth === 0) cpuUsed += performance.now() - sliceStart;
    }
  };
  const ctx = rt.newContext();
  const pump = () => {
    if (disposed) return;
    const jobs = inVm(() => rt.executePendingJobs());
    if (jobs.error) {
      const why = inVm(() => errorText(ctx, jobs.error));
      jobs.error.dispose();
      breakWith(new ScriptError(failureCode(why), why));
      return;
    }
    if (!outcome && outstanding === 0 && !rt.hasPendingJob())
      breakWith(
        new ScriptError(
          "script.ending",
          "The script stopped without an ending: it waited on something that never comes.",
        ),
      );
  };
  /** A host promise handed in, always resolved with JSON: the prelude throws an `error` inside. */
  const promised = (work: () => Promise<unknown>): QuickJSHandle => {
    const deferred = ctx.newPromise();
    open.add(deferred);
    outstanding++;
    void work()
      .then(
        (value) => ({ value }),
        (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
      )
      .then((answer) => {
        outstanding--;
        if (disposed) return;
        const json = ctx.newString(JSON.stringify(answer));
        try {
          inVm(() => deferred.resolve(json));
        } catch {
          // The interpreter refused (it is being stopped): the firing's end frees what is left.
        } finally {
          json.dispose();
        }
        pump();
      })
      .catch(() => {});
    return deferred.handle;
  };
  /** At most `callsAtOnce` calls out: a freed slot goes straight to the next call waiting. */
  const slot = () => {
    if (running < SCRIPT_LIMITS.callsAtOnce) {
      running++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => waiting.push(resolve));
  };
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running--;
  };
  const onAbort = () => breakWith(new ScriptError("script.stopped", "The run was stopped."));
  host.signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(
    () => breakWith(new ScriptError("script.limit", `The script took longer than ${SCRIPT_LIMITS.wallMs / 1000} s.`)),
    SCRIPT_LIMITS.wallMs,
  );
  /** Handles the setup holds, freed as soon as the script has started. */
  const held: QuickJSHandle[] = [];
  const hold = (handle: QuickJSHandle) => {
    held.push(handle);
    return handle;
  };
  try {
    inVm(() => {
      try {
        const fns = {
          __hostCall: hold(
            ctx.newFunction("__hostCall", (nameHandle, inputHandle) => {
              const name = ctx.getString(nameHandle);
              const inputText = ctx.getString(inputHandle);
              return promised(async () => {
                if (calls.length >= limits.calls)
                  throw breakWith(
                    new ScriptError("script.limit", `The script called more than ${limits.calls} tools.`),
                  );
                // A read that failed however it failed (no such tool here, arguments refused, the call itself
                // thrown, an error answer): the script may catch it, but its silence can't say nothing is new then.
                try {
                  if (!host.tools.includes(name)) throw new Error(`There is no tool ${cut(name, 80)} here.`);
                  if (inputText.length > SCRIPT_LIMITS.inputChars)
                    throw new Error(`${name}'s arguments take at most ${SCRIPT_LIMITS.inputChars} characters as JSON.`);
                  const args = plainObject(JSON.parse(inputText));
                  if (!args) throw new Error(`${name} takes one object of arguments.`);
                  calls.push(name);
                  await slot();
                  try {
                    if (broke) throw broke;
                    const answer = await host.call(name, args, reads.signal);
                    if (answer.isError) {
                      failedCall = true;
                      refuse(name);
                    }
                    return handedAnswer(answer, ANSWER_CHARS);
                  } catch (error) {
                    failedCall = true;
                    throw error;
                  } finally {
                    release();
                  }
                } catch (error) {
                  refuse(name);
                  throw error;
                }
              });
            }),
          ),
          __hostChoose: hold(
            ctx.newFunction("__hostChoose", (questionHandle, choicesHandle, factsHandle) => {
              const question = ctx.getString(questionHandle);
              const choicesText = ctx.getString(choicesHandle);
              const factsText = ctx.getString(factsHandle);
              return promised(async () => {
                if (++choices > SCRIPT_LIMITS.choices)
                  throw breakWith(
                    new ScriptError(
                      "script.limit",
                      `The script asked ai.choose more than ${SCRIPT_LIMITS.choices} times.`,
                    ),
                  );
                // A choice that failed is a read that failed: the script may catch it, its silence proves nothing.
                try {
                  if (!host.choose) throw new Error("ai.choose is not available on this server.");
                  const listed = JSON.parse(choicesText) as unknown;
                  const options = Array.isArray(listed) ? listed.filter((o): o is string => typeof o === "string") : [];
                  const unique = [...new Set(options.map((o) => o.trim()).filter(Boolean))];
                  if (unique.length < 2 || unique.length > 8 || unique.some((o) => o.length > 80))
                    throw new Error("ai.choose takes 2 to 8 distinct choices of at most 80 characters.");
                  if (!question.trim() || question.length > 500)
                    throw new Error("ai.choose's question takes 1 to 500 characters.");
                  if (factsText.length > SCRIPT_LIMITS.factsChars)
                    throw new Error(`ai.choose's facts take at most ${SCRIPT_LIMITS.factsChars} characters as JSON.`);
                  const picked = await host.choose(question, unique, JSON.parse(factsText));
                  if (!unique.includes(picked)) throw new Error("ai.choose got no clear answer.");
                  return picked;
                } catch (error) {
                  refuse("ai.choose");
                  throw error;
                }
              });
            }),
          ),
          __hostLog: hold(
            ctx.newFunction("__hostLog", (lineHandle) => {
              if (logs.length < SCRIPT_LIMITS.logLines)
                logs.push(cut(ctx.getString(lineHandle), SCRIPT_LIMITS.logChars));
            }),
          ),
          // A read the prelude refused before it went out (no such tool here, arguments that aren't one object, a
          // choice asked without a list): failed like one the host refused.
          __hostRefuse: hold(
            ctx.newFunction("__hostRefuse", (nameHandle) => {
              refuse(ctx.getString(nameHandle));
            }),
          ),
        };
        for (const [name, fn] of Object.entries(fns)) ctx.setProp(ctx.global, name, fn);
        ctx.unwrapResult(ctx.evalCode(PRELUDE, "prelude.js", { type: "global" })).dispose();
        // Read before the module runs: its top level can't change what runs it or how values are handed in.
        const runFn = hold(ctx.getProp(ctx.global, "__runScript"));
        const names = hold(vmJson(ctx, [...host.tools]));
        const state = hold(vmJson(ctx, input.state));
        const times = hold(vmJson(ctx, input.times));
        const widget = hold(vmJson(ctx, input.widget ? { shown: input.widget.shown } : null));
        const done = hold(
          ctx.newFunction("done", (raw) => {
            // Detect forgotten awaits at the moment of return. Even a successful late reply did not inform this result.
            if (outstanding > 0) {
              breakWith(
                new ScriptError(
                  "script.ending",
                  "The script returned before all its reads finished. Await each tool call and choice before returning.",
                ),
              );
              return;
            }
            outcome ??= { raw: ctx.getString(raw) };
            finish(outcome);
          }),
        );
        const fail = hold(
          ctx.newFunction("fail", (why) => {
            outcome ??= { thrown: cut(ctx.getString(why), 500) };
            finish(outcome);
          }),
        );
        let main: QuickJSHandle;
        try {
          main = hold(moduleMain(ctx, code));
        } catch (error) {
          throw broke ?? error;
        }
        const called = ctx.callFunction(runFn, ctx.undefined, main, names, state, times, widget, done, fail);
        if (called.error) {
          const why = errorText(ctx, called.error);
          called.error.dispose();
          throw broke ?? new ScriptError(failureCode(why), why);
        }
        called.value.dispose();
      } finally {
        for (const handle of held.splice(0)) if (handle.alive) handle.dispose();
      }
    });
    pump();
    const settled = await Promise.race([finished, ended]);
    if (broke) throw broke;
    if ("thrown" in settled) throw new ScriptError(failureCode(settled.thrown), settled.thrown);
    const { ending, state, readSource } = endingOf(settled.raw, Boolean(input.widget), limits.reportChars);
    const failedRead = refused.size > 0;
    return {
      // Its state stays as it came in: what it kept after a failed read may be what it never read.
      ending: failedRead && ending.kind !== "escalate" ? afterFailure(ending, refused) : ending,
      readSource: readSource && calls.length > 0 && !failedRead,
      ...(failedRead ? { readFailed: true } : {}),
      state: failedRead ? input.state : state,
      calls: [...calls],
      logs: [...logs],
      ms: Date.now() - started,
    };
  } catch (error) {
    if (error instanceof ScriptError) throw failed(error);
    if (broke) throw failed(broke);
    // The interpreter's own failure (out of memory, a stack overflow while starting).
    throw failed(new ScriptError("script.limit", cut(error instanceof Error ? error.message : String(error), 500)));
  } finally {
    clearTimeout(timer);
    host.signal?.removeEventListener("abort", onAbort);
    broke ??= new ScriptError("script.stopped", "The firing ended.");
    // Stop pending reads and discard late replies from hosts that cannot cancel them.
    disposed = true;
    if (outstanding > 0) reads.abort();
    try {
      for (const deferred of open) deferred.dispose();
      ctx.dispose();
      rt.dispose();
    } catch {
      sandboxHealth.disposeFailures++;
    }
  }
}

/**
 * Silence says nothing is new, which a read that failed can't tell (ADR 0317 §1), nor can a widget's data be whole
 * after one: that firing goes to the agent, and a script that hides its failures never agrees its way into a routine.
 */
function afterFailure(ending: ScriptEnding, refused: ReadonlySet<string>): ScriptEnding {
  const reads = [...refused].join(", ");
  const why =
    ending.kind === "silent"
      ? `A read failed (${reads}) and the script stayed silent${ending.note ? `: ${ending.note}` : ""}`
      : ending.kind === "report"
        ? `A read failed (${reads}) and the script tried to report anyway`
        : `A read failed (${reads}) and the script updated the widget all the same`;
  return { kind: "escalate", reason: cut(why, SCRIPT_LIMITS.reasonChars), facts: null };
}

/** What a script must end with, said when it ended otherwise. */
const ENDINGS = {
  routine: "The script must return report(message), silent(note) or escalate(reason, facts).",
  widget: "A widget's script must return update(data, summary) or escalate(reason, facts).",
};

/** The script's ending, read and checked against its limits (a widget's: `update` or `escalate`). */
function endingOf(
  raw: string,
  widget: boolean,
  reportChars: number,
): Pick<ScriptRun, "ending" | "state" | "readSource"> {
  let parsed: Record<string, unknown>;
  try {
    parsed = plainObject(JSON.parse(raw)) ?? {};
  } catch {
    throw new ScriptError("script.ending", "The script's ending could not be read.");
  }
  const readSource = parsed.readSource === true;
  const must = widget ? ENDINGS.widget : ENDINGS.routine;
  if (parsed.noEnding === true) throw new ScriptError("script.ending", must);
  if (typeof parsed.endingError === "string") throw new ScriptError("script.ending", parsed.endingError);
  if (typeof parsed.stateError === "string") throw new ScriptError("script.state", parsed.stateError);
  const stateText = text(parsed.state) || "{}";
  if (stateText.length > SCRIPT_LIMITS.stateChars)
    throw new ScriptError("script.state", `Its state is larger than ${SCRIPT_LIMITS.stateChars} characters as JSON.`);
  let state: Record<string, unknown> | null = null;
  try {
    state = plainObject(JSON.parse(stateText));
  } catch {}
  if (!state) throw new ScriptError("script.state", "Its state must stay an object.");
  // Each kind of routine its own endings (the prelude's other ones throw already: this holds whatever came back).
  if (widget ? parsed.kind === "report" || parsed.kind === "silent" : parsed.kind === "update")
    throw new ScriptError("script.ending", must);
  if (parsed.kind === "update") {
    const dataText = text(parsed.data);
    if (dataText.length > SCRIPT_LIMITS.dataChars)
      throw new ScriptError("script.ending", `update()'s data is larger than ${SCRIPT_LIMITS.dataChars} characters.`);
    let data: Record<string, unknown> | null = null;
    try {
      data = plainObject(JSON.parse(dataText));
    } catch {}
    if (!data) throw new ScriptError("script.ending", "update() needs the widget's data: an object with its kind.");
    const summary = cut(text(parsed.summary).replace(/\s+/g, " ").trim(), SCRIPT_LIMITS.updateSummaryChars);
    return { ending: { kind: "update", data, summary }, state, readSource };
  }
  if (parsed.kind === "report") {
    const message = text(parsed.message).trim();
    if (!message) throw new ScriptError("script.ending", "report() needs the message to post.");
    if (message.length > reportChars)
      throw new ScriptError("script.ending", `report()'s message is longer than ${reportChars} characters.`);
    return { ending: { kind: "report", message }, state, readSource };
  }
  if (parsed.kind === "silent") {
    return {
      ending: { kind: "silent", note: cut(text(parsed.note).trim(), SCRIPT_LIMITS.noteChars) },
      state,
      readSource,
    };
  }
  if (parsed.kind === "escalate") {
    const reason = text(parsed.reason).trim();
    if (!reason) throw new ScriptError("script.ending", "escalate() needs the reason the agent should take over.");
    const factsText = text(parsed.facts) || "null";
    let facts: unknown = cut(factsText, SCRIPT_LIMITS.factsChars);
    if (factsText.length <= SCRIPT_LIMITS.factsChars) {
      try {
        facts = JSON.parse(factsText);
      } catch {}
    }
    return { ending: { kind: "escalate", reason: cut(reason, SCRIPT_LIMITS.reasonChars), facts }, state, readSource };
  }
  throw new ScriptError("script.ending", must);
}
