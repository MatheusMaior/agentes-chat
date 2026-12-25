import { hasSecretLabel, type ScreenKind } from "@agenteschat/adapters";
import type { Judge } from "../judge";
import { isPlatformCapError, platformCapWords } from "../platform-cap";
import { type ConditionResult, checkCondition, findDismiss, findInPage } from "./checks";
import {
  diffObservations,
  SCREEN_NOUN,
  type ScreenChanges,
  type ScreenElement,
  type ScreenImage,
  type ScreenObservation,
  type ScreenRegion,
  screenDigest,
  screenRef,
} from "./observation";
import { looksLikeSelector, type PageAnswer, type PageMoves, type PageQuery, runPageScript } from "./script";
import { actionCosts, locateOnImage, namedElements, resolveTarget, type TargetCache, type TargetUse } from "./targets";

/**
 * Plans (ADR 0054): several steps on a screen in one call of the agent's
 * model. Each step's target is resolved on the screen as it is at that
 * moment (so a plan can cross pages whose elements it never saw), acted on,
 * left to settle and, when the step says what it expects, checked. The plan
 * stops at the first step that fails or doesn't show what it expected, and
 * says what the screen looks like then. Surface-agnostic: the browser is one
 * surface, the agent's desktop another (ADR 0062).
 */

export type ScreenVerb =
  | "open"
  | "click"
  | "fill"
  | "select"
  | "check"
  | "uncheck"
  | "press"
  | "type_secret"
  | "scroll"
  | "hover"
  | "wait"
  | "back"
  | "read"
  | "focus"
  | "double_click"
  | "right_click"
  | "drag"
  | "type"
  | "script";

/** One step as the agent writes it. */
export interface ScreenStep {
  do: ScreenVerb;
  /** What to act on: an element's number (`e12`) or words ("the Sign in button"). */
  target?: string;
  text?: string;
  value?: string;
  url?: string;
  /** `open` on a desktop: an app (its name), or a file in the agent's home. */
  app?: string;
  path?: string;
  /** `drag`: where it is dropped, as a number or words like `target`. */
  to?: string;
  key?: string;
  /** `press` in a browser: how many times in a row (`MAX_PRESSES`), and the time between two of them. */
  count?: number;
  interval_ms?: number;
  /** `click` in a browser: how long the button stays down (`HOLD_SECONDS`). */
  hold_seconds?: number;
  secret?: string;
  /** `type_secret`: a Vault login's id (ADR 0144), typed instead of a named `secret`. */
  login?: string;
  /** `type_secret` of a code split in one box per character (ADR 0144): every box in order, instead of `target`. */
  targets?: string[];
  direction?: "up" | "down" | "left" | "right";
  pixels?: number;
  /** `wait`: until this is true on the screen (words), this text shows, or for this long. */
  until?: string;
  seconds?: number;
  /** `read`: what to get from the screen ("the order total"): only the lines that answer it. */
  find?: string;
  /** `script`: JavaScript for the same moves over and over (ADR 0332, `script.ts`). */
  code?: string;
  /** After the step, this should be true on the screen; the plan stops when it isn't. */
  expect?: string;
}

/** Where an action lands: an element, or a point found on an image (the surface's pixels). */
export type ActTarget = { ref: string } | { x: number; y: number };

const STEP_TEXT = [
  "target",
  "to",
  "app",
  "path",
  "url",
  "text",
  "value",
  "key",
  "secret",
  "login",
  "until",
  "find",
  "code",
  "expect",
] as const;

/** A step from a model's input when its `do` is one of `verbs`; fields that aren't a step's are dropped. */
export function screenStepOf(v: unknown, verbs: readonly ScreenVerb[]): ScreenStep | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  if (typeof s.do !== "string" || !(verbs as readonly string[]).includes(s.do)) return null;
  const out: ScreenStep = { do: s.do as ScreenVerb };
  for (const k of STEP_TEXT) if (typeof s[k] === "string") out[k] = s[k] as string;
  // A model that only has the tool's name guesses which of the two a field or an option takes.
  if (out.do === "fill" && out.value !== undefined) out.text ??= out.value;
  if (out.do === "select" && out.text !== undefined) out.value ??= out.text;
  if (s.direction === "up" || s.direction === "down" || s.direction === "left" || s.direction === "right") {
    out.direction = s.direction;
  }
  if (Array.isArray(s.targets)) {
    const boxes = s.targets.filter((t): t is string => typeof t === "string");
    if (boxes.length > 0) out.targets = boxes;
  }
  if (typeof s.pixels === "number") out.pixels = s.pixels;
  if (typeof s.seconds === "number") out.seconds = s.seconds;
  if (typeof s.count === "number") out.count = s.count;
  if (typeof s.interval_ms === "number") out.interval_ms = s.interval_ms;
  if (typeof s.hold_seconds === "number") out.hold_seconds = s.hold_seconds;
  return out;
}

/**
 * The plan acts on the screen the agent last saw: a step acts before any `open`. After a person changed
 * the screen, such a plan waits until the agent looked at it again.
 */
export function actsBeforeOpening(steps: ScreenStep[]) {
  for (const s of steps) {
    if (s.do === "open") return false;
    if (s.do !== "read" && s.do !== "wait" && s.do !== "back") return true;
  }
  return false;
}

/** How long a `click` step may keep the button down, in seconds (a button that must be held). */
export const HOLD_SECONDS = { min: 1, max: 10 } as const;

/** A key pressed again and again (a game, a list, a slider) goes in one step; the most one batch of commands holds. */
export const MAX_PRESSES = 15;
/** The time between two presses, in ms: a person's own pace when none is given, and the longest one takes. */
export const PRESS_INTERVAL_MS = { min: 0, usual: 100, max: 2000 } as const;

/** How many times a `press` step presses its key, and how far apart; nothing for a single one. */
export function pressesOf(step: Pick<ScreenStep, "count" | "interval_ms">): { count?: number; intervalMs?: number } {
  const count = Math.min(MAX_PRESSES, Math.round(step.count ?? 1) || 1);
  if (count <= 1) return {};
  const { min, usual, max } = PRESS_INTERVAL_MS;
  return { count, intervalMs: Math.min(max, Math.max(min, Math.round(step.interval_ms ?? usual) || 0)) };
}

/** The most the gaps between the keys of several `press` steps add up to in one action (`burstOf`). */
export const BURST_GAPS_MS = 5000;
/**
 * A key that sends or commands goes by itself: what it acts on may still be loading after the keys before it (a list's
 * options), and what it opens may come later than the next key would.
 */
const GOES_ALONE = /enter|return|space|escape|delete|\+/i;

/** A key, how many times in a row, and how far apart. */
export interface Press {
  key: string;
  count?: number;
  intervalMs?: number;
}

/**
 * The `press` steps at the start of `steps` that go to the page as one action, with no look between them: at most
 * `MAX_PRESSES` keys and `BURST_GAPS_MS` of gaps. It ends before a key that sends or commands, and after a step whose
 * result is checked. Null for fewer than two.
 */
function burstOf(steps: ScreenStep[]): Extract<ScreenAction, { kind: "press" }> | null {
  const { min, usual, max } = PRESS_INTERVAL_MS;
  const presses: (Press & { afterMs: number })[] = [];
  let keys = 0;
  let gaps = 0;
  let afterMs = 0;
  for (const step of steps) {
    const key = step.key?.trim();
    if (step.do !== "press" || !key || GOES_ALONE.test(key)) break;
    const press = { key, ...pressesOf(step) };
    const count = press.count ?? 1;
    keys += count;
    gaps += afterMs + (count - 1) * (press.intervalMs ?? 0);
    if (presses.length > 0 && (keys > MAX_PRESSES || gaps > BURST_GAPS_MS)) break;
    presses.push({ ...press, afterMs });
    if (step.expect?.trim()) break;
    afterMs = Math.min(max, Math.max(min, Math.round(step.interval_ms ?? usual) || 0));
  }
  const [first, ...then] = presses;
  if (!first || then.length === 0) return null;
  const { afterMs: _none, ...press } = first;
  return { kind: "press", ...press, then };
}

type Scroll = { kind: "scroll"; direction: "up" | "down" | "left" | "right"; pixels: number };

/**
 * A step resolved for the surface. A `type` or a `scroll` either has `at` or has no such key, so
 * `"at" in action` says it acts on an element or a point.
 */
export type ScreenAction =
  | { kind: "open"; url: string }
  | { kind: "launch"; app: string }
  | { kind: "open_file"; path: string }
  | { kind: "back" }
  /** `holdMs`: the button stays down that long (a browser only). */
  | { kind: "click"; at: ActTarget; holdMs?: number }
  | { kind: "double_click" | "right_click" | "hover" | "focus" | "check" | "uncheck"; at: ActTarget }
  | { kind: "drag"; from: ActTarget; to: ActTarget }
  | { kind: "fill"; at: ActTarget; text: string }
  | { kind: "type"; text: string }
  | { kind: "type"; text: string; at: ActTarget }
  | { kind: "select"; at: ActTarget; value: string }
  /** A named secret; `more`: the other boxes of a code split in one box per character, in order (ADR 0144). */
  | { kind: "type_secret"; at: { ref: string }; secret: string; more?: { ref: string }[] }
  /** A Vault login (ADR 0144): `url` is the page the field was found on, where the login is checked first. */
  | { kind: "type_secret"; at: { ref: string }; login: string; url: string | null }
  /** `then`: more keys right after it, each `afterMs` after the one before (a surface with `bursts` only). */
  | ({ kind: "press"; then?: (Press & { afterMs: number })[] } & Press)
  | Scroll
  | (Scroll & { at: ActTarget })
  | { kind: "pause"; ms: number };

export type ScreenActOutcome =
  | {
      ok: true;
      observation: ScreenObservation | null;
      /** What was typed, as the report names it (the site a Vault login was typed for, ADR 0144): never a value. */
      typed?: string;
      /** What the screen cleared on its own after the action, in fixed words (`accepted a cookie banner`). */
      cleared?: string;
      /** Pictures a second the page draws, when that is far too few and its computer has no graphics card. */
      drawing?: number;
      /** A `press` with `then` that stopped early, as the page changed under it: how many of its presses went in. */
      pressed?: number;
    }
  /** `pressed`: of a `press` with `then`, how many of its presses went in before the one that failed. */
  | { ok: false; error: string; pressed?: number };

/** What a plan drives: looking, acting, and (when it can) taking an image. */
export interface ScreenSurface {
  /** Which of the agent's screens it is (default the browser): how plans word it and images are read. */
  kind?: ScreenKind;
  /** The screen now. */
  observe(): Promise<ScreenObservation>;
  /** One action; with `settle`, waits until the screen stops changing and looks again. */
  perform(action: ScreenAction, options: { settle: boolean }): Promise<ScreenActOutcome>;
  /**
   * An image of the screen with its elements marked, or null when this surface can't. With a `region`
   * (only when `regions` is set), that part of the screen at its native size.
   */
  capture?(region?: ScreenRegion): Promise<ScreenImage | null>;
  /** `capture` takes a region: a small target found on the image is looked at again up close. */
  regions?: boolean;
  /** What a script reads of the page, and waits for on it (ADR 0332): a surface without them runs none. */
  read?(query: PageQuery): Promise<PageAnswer>;
  waitFor?(css: string, ms: number): Promise<boolean>;
  /** `perform` takes several `press` steps as one action (`then`), and stops it when the page changes under it. */
  bursts?: boolean;
}

export interface PlanDeps {
  judge: Judge;
  orgId: string;
  agentId?: string | null;
  runId?: string;
  surface: ScreenSurface;
  cache?: TargetCache;
  /** Whose memory of targets this is (the agent's browser). */
  scope: string;
  signal?: AbortSignal;
  /** Before each step: why to stop now (a person took over the screen), or null. */
  hold?: () => Promise<string | null>;
  /** The screen as last seen, when it is fresh enough to resolve the first target on. */
  last?: ScreenObservation | null;
  /** What the agent last saw of this screen (what the report's changes are counted from). */
  before?: ScreenObservation | null;
  /** The judge may look at images (Jev's vision): the fallback for targets the text lacks. */
  vision?: boolean;
  /**
   * Something covering a target is closed once (a cookie banner) and the step runs again; default on.
   * Off on a desktop, where what covers is usually a real dialog ("Save changes?") whose buttons can
   * throw work away: the plan stops there and says what covers it.
   */
  dismiss?: boolean;
  /** A script is about to open this address: why not, in words for the agent, or null (a step's own is checked before the plan). */
  mayOpen?: (url: string) => Promise<string | null>;
  /** All a script is told (what it reads, an address, an error), at `url`: known before the next address it opens is checked. */
  onScriptRead?: (text: string, url: string | null) => void;
  /** How long an `expect` that isn't true yet may take to become true (default `EXPECT_GRACE_MS`). */
  expectGraceMs?: number;
  now?: () => number;
}

export type StepStatus = "done" | "failed" | "skipped";

export interface StepReport {
  step: ScreenStep;
  status: StepStatus;
  /** What happened, in a few words ("button "Sign in" (e7)", "not on the page"). */
  note?: string;
  /** The element acted on (for a drag, the one dragged). */
  element?: Pick<ScreenElement, "ref" | "role" | "name"> | null;
  /** How the target was found. */
  via?: "ref" | "exact" | "cache" | "judge" | "image";
  /** Another element closed first (a banner in the way). */
  dismissed?: string;
  /** What the screen cleared on its own after the step (`ScreenActOutcome.cleared`). */
  cleared?: string;
  /** The step's `expect`, as checked. */
  expected?: { met: boolean | null; p: number };
  /** Its action went through (a failed step with this only failed its `expect`: it must not be done again). */
  ran?: boolean;
  /** What a `type_secret` typed, by name (the site a Vault login was typed for, ADR 0144): never a value. */
  typed?: string;
  /** An `open` the site sent to another page than the one asked (a deep link it doesn't take). */
  landedElsewhere?: boolean;
  /** `read` with `find`: the lines that answer it (page text, untrusted), or why there are none. */
  found?: {
    question: string;
    text: string;
    answered: "yes" | "partly" | "no";
    searched?: { lines: number; of: number };
  };
  /** `script`: what it did, and what it returned or how it failed (both the page's words: untrusted). */
  script?: {
    opened: string[];
    clicks: number;
    /** Names it tried to click that nothing on the page ever had. */
    missed: string[];
    returned?: string;
    cut?: boolean;
    error?: string;
    logs?: string[];
  };
  ms: number;
}

export interface PlanReport {
  /** The screen it ran on (default the browser). */
  kind?: ScreenKind;
  steps: StepReport[];
  /** The first step that didn't go through, and why. */
  stopped?: { index: number; reason: string; candidates?: ScreenElement[] };
  /** The screen before the plan and at its end (null when nothing was seen). */
  before: ScreenObservation | null;
  after: ScreenObservation | null;
  changes: ScreenChanges | null;
  /** Pictures a second the page draws (`ScreenActOutcome.drawing`). */
  drawing?: number;
  ms: number;
}

const USES: Partial<Record<ScreenVerb, TargetUse>> = {
  click: "click",
  double_click: "click",
  right_click: "click",
  drag: "click",
  hover: "hover",
  focus: "window",
  fill: "fill",
  select: "select",
  check: "check",
  uncheck: "check",
  type_secret: "type_secret",
};

/** Steps that need a target (`type` and `scroll` act on one only when it is given). */
export const needsTarget = (step: ScreenStep) => step.do in USES;

const COVERED = /covered by|intercept|obscured|another element would receive/i;
const STALE = /stale|unknown ref|ref\b.*\b(not found|no longer|invalid)|no element (for|matches) ref/i;
/** Most boxes a code split in one box per character fills (ADR 0144). */
export const MAX_CODE_BOXES = 12;
/** Longest a `wait` step waits. */
export const MAX_WAIT_MS = 120_000;
const POLL_MS = 700;
/** A wait gives up after this many failed looks or judgments in a row. */
const WAIT_FAILURES = 3;
/**
 * An `expect` that isn't true yet gets up to this long to become true: a form
 * that navigates 300 ms after its submit, a message that shows when the
 * server answers. Looked at again every 300 ms, the judge only when the page
 * changed; it stops sooner when the page stays the same for `EXPECT_QUIET_MS`.
 */
export const EXPECT_GRACE_MS = 2000;
const EXPECT_QUIET_MS = 1000;
/**
 * Keys a script may press: those that move and close. Any other can act on what has the focus (Enter and Space press a
 * button, a letter is a web app's shortcut), which a step of its own does.
 */
const SCRIPT_KEYS = /^(?:arrow(?:up|down|left|right)|page(?:up|down)|home|end|tab|escape)$/i;
/**
 * No script starts once its plan has run this long. A computer's brain waits 300 s for one call: past that the agent
 * goes on, with the script (120 s at most) still moving its page.
 */
export const SCRIPT_START_MS = 120_000;
const EXPECT_POLL_MS = 300;

/** The plan stops here, for this reason (said to the agent). */
class Stop extends Error {
  constructor(
    readonly reason: string,
    readonly candidates?: ScreenElement[],
  ) {
    super(reason);
  }
}

/** The surface refused or failed an action: its own words. */
class ActFailed extends Error {}

const elementOf = (e: ScreenElement | null | undefined) => (e ? { ref: e.ref, role: e.role, name: e.name } : null);
/**
 * An element as the report names it: its role and number only. Names are page text, and page text
 * reaches the agent only inside the untrusted block (the screen part of the report, which has them).
 */
const quoted = (e: Pick<ScreenElement, "role" | "ref">) => `${e.role} (${e.ref})`;

type Found = { at: ActTarget; element: ScreenElement | null; via: NonNullable<StepReport["via"]> };

/** What a step that acts on elements acts on (one, or two for a drag), and its action on them. */
interface Targets {
  words: string[];
  use: TargetUse;
  act: (at: ActTarget[]) => ScreenAction;
}

/**
 * The page an `open` landed on is another one than asked: another site or path, past a `www.`, a trailing slash, a
 * language prefix, the query and the fragment. Opening a site's front page never counts (it may send to a language's own).
 */
export function landedElsewhere(asked: string, landed: string): boolean {
  const place = (u: string) => {
    try {
      const url = new URL(u);
      return { host: url.host.replace(/^www\./, ""), path: url.pathname.replace(/\/+$/, "") };
    } catch {
      return null;
    }
  };
  const a = place(asked);
  const b = place(landed);
  // A language or region put in front (`/docs` → `/en/docs`) is the same page.
  return Boolean(a && b && a.path !== "" && (a.host !== b.host || !b.path.endsWith(a.path)));
}

/** Runs `steps` in order on `deps.surface` (see the file's comment). */
export async function runPlan(deps: PlanDeps, steps: ScreenStep[]): Promise<PlanReport> {
  const now = deps.now ?? Date.now;
  const started = now();
  const kind = deps.surface.kind ?? "browser";
  const noun = SCREEN_NOUN[kind];
  const ids = { judge: deps.judge, orgId: deps.orgId, agentId: deps.agentId, runId: deps.runId };
  const reports: StepReport[] = steps.map((step) => ({ step, status: "skipped", ms: 0 }));
  let screen: ScreenObservation | null = deps.last ?? null;
  const before = deps.before ?? screen;
  let stopped: PlanReport["stopped"];
  let drawing: number | undefined;
  let dismissedOnce = false;
  /** The step just run typed at a bare point found on the image: where the text went isn't known. */
  let typedAtSpot = false;

  const look = async () => {
    screen = await deps.surface.observe();
    return screen;
  };
  /** After an action that went through: a look that fails doesn't undo the action (the next step looks again). */
  const lookAfter = async (seen: ScreenObservation | null) => {
    if (seen) {
      screen = seen;
      return;
    }
    screen = await deps.surface.observe().catch(() => null);
  };

  /** What an action that went through says besides the screen. */
  const noted = (out: Extract<ScreenActOutcome, { ok: true }>, report: StepReport) => {
    if (out.cleared) report.cleared = out.cleared;
    drawing = out.drawing ?? drawing;
  };

  const settleOn = async (action: ScreenAction, report: StepReport) => {
    const out = await deps.surface.perform(action, { settle: true });
    if (!out.ok) throw new ActFailed(out.error);
    noted(out, report);
    await lookAfter(out.observation);
  };

  /**
   * A check the text left unsure, judged once more on an image of the screen when the judge sees
   * images: much only shows (a progress bar, a window that drew).
   */
  const onImage = async (
    r: ConditionResult,
    condition: string,
    observation: ScreenObservation,
    changes?: ScreenChanges,
  ): Promise<ConditionResult> => {
    if (r.met !== null || !deps.vision || !deps.surface.capture) return r;
    const image = await deps.surface.capture().catch(() => null);
    if (!image) return r;
    return checkCondition({ ...ids, condition, observation, changes, image }).catch(() => r);
  };

  /** The step after this one looks at the screen first thing: a look here would be thrown away. */
  const looksNext = (index: number) => {
    const next = steps[index + 1]?.do;
    return !steps[index]?.expect?.trim() && (next === "read" || next === "wait");
  };

  async function runStep(step: ScreenStep, report: StepReport, index: number) {
    if ((step.do === "fill" || step.do === "type") && hasSecretLabel(step.text ?? "")) {
      throw new Stop(
        `\`[secret:…]\` is only a secret's label, not its value, so nothing was typed: ${
          kind === "browser"
            ? "browser_type_secret (or a `type_secret` step) types the value"
            : "passwords aren't typed into desktop apps, a person signs in (desktop_ask_person)"
        }`,
      );
    }
    switch (step.do) {
      case "open": {
        const app = step.app?.trim();
        const path = step.path?.trim();
        if (app || path) {
          await settleOn(app ? { kind: "launch", app } : { kind: "open_file", path: path as string }, report);
          report.note = app || path;
          return;
        }
        const url = (step.url ?? step.target ?? "").trim();
        if (!/^https?:\/\//i.test(url)) {
          throw new Stop(
            kind === "browser"
              ? "give a full address starting with https://"
              : "say which app (`app`) or file (`path`)",
          );
        }
        await settleOn({ kind: "open", url }, report);
        report.note = url;
        if (kind === "browser" && screen?.url && landedElsewhere(url, screen.url)) report.landedElsewhere = true;
        return;
      }
      case "back":
        await settleOn({ kind: "back" }, report);
        return;
      case "press":
        if (!step.key?.trim()) throw new Stop("say which key");
        await settleOn({ kind: "press", key: step.key.trim(), ...(kind === "browser" ? pressesOf(step) : {}) }, report);
        return;
      case "scroll":
      case "type":
        // Over or into an element when one is named; else wherever the screen is.
        if (step.target?.trim()) await targeted(step, report);
        else await settleOn(untargeted(step), report);
        return;
      case "wait":
        await waitStep(step, report, looksNext(index));
        return;
      case "read":
        await readStep(step, report);
        return;
      case "script":
        await scriptStep(step, report);
        return;
      default:
        await targeted(step, report);
    }
  }

  /**
   * A script (ADR 0332): every move is one of this plan's own steps, so it finds, waits, settles and is refused the same
   * way, and a person taking the screen stops it at its next move.
   */
  async function scriptStep(step: ScreenStep, report: StepReport) {
    const code = step.code?.trim();
    if (!code) throw new Stop("give the script (`code`)");
    const { read, waitFor } = deps.surface;
    if (!read || !waitFor) throw new Stop(`scripts don't run on the ${noun}`);
    if (now() - started > SCRIPT_START_MS) {
      throw new Stop("this plan has run long already: send the script and what follows in a new call");
    }
    const did = { opened: [] as string[], clicks: 0, missed: [] as string[] };
    const hit = new Set<string>();
    report.script = did;
    /** Why the plan itself stops here, whatever the script does with the error. */
    let ended: Stop | null = null;
    const ready = async () => {
      const why = ended?.reason ?? (deps.signal?.aborted ? "stopped" : await deps.hold?.());
      if (!why) return;
      ended ??= new Stop(why);
      throw ended;
    };
    // No step of the plan comes after one of the script's moves.
    const run = async (s: ScreenStep) => runStep(s, { step: s, status: "skipped", ms: 0 }, steps.length);
    const page = async () => screen ?? (await look());
    /** The `nth` element of this name (or its number) on the page as it was last seen, else as it is now. */
    const named = async (name: string, nth: number): Promise<ScreenElement | null> => {
      const on = (o: ScreenObservation) => {
        const given = screenRef(name);
        if (given) return o.elements.filter((e) => e.ref === given)[nth];
        return namedElements(name, "click", o)[nth];
      };
      const kept = screen;
      return (kept && on(kept)) ?? on(await look()) ?? null;
    };
    /** The judge says once per script whether a control costs, wherever in a list it is clicked again. */
    const free = new Set<string>();
    const mayClick = async (e: ScreenElement) => {
      if (!e.name.trim()) throw new Error(`${quoted(e)} has no name: click it with a step of its own`);
      const key = JSON.stringify([e.role, e.name, e.context.filter((c) => /dialog/.test(c))]);
      if (free.has(key)) return;
      if (await actionCosts({ ...ids, element: e, url: screen?.url ?? null })) {
        throw new Error(
          `"${e.name}" may send, pay, delete or confirm something, which a script never does: click it with a step of its own`,
        );
      }
      free.add(key);
    };
    const moves: PageMoves = {
      async open(url) {
        await ready();
        const refused = await deps.mayOpen?.(url);
        if (refused) throw new Error(refused);
        await run({ do: "open", url });
        did.opened.push(url);
        return screen?.url ?? null;
      },
      async click(name, nth) {
        await ready();
        if (!name) throw new Error("say what to click: its name on the page");
        for (let again = false; ; again = true) {
          const e = await named(name, nth);
          // A carousel's last slide keeps its Next, switched off: nothing left to click there either.
          if (!e) {
            if (looksLikeSelector(name)) {
              throw new Error(
                `click takes a control's name as the page shows it, such as "Next", not a selector (${name.slice(0, 80)})`,
              );
            }
            if (nth === 0 && !hit.has(name) && !did.missed.includes(name)) did.missed.push(name);
            return false;
          }
          hit.add(name);
          did.missed = did.missed.filter((m) => m !== name);
          if (/\[[^[\]]*\bdisabled\b/.test(e.line.slice(e.line.lastIndexOf('"') + 1))) return false;
          await mayClick(e);
          try {
            await run({ do: "click", target: e.ref });
            did.clicks++;
            return true;
          } catch (error) {
            // The page changed since it was seen (its number went stale): found on the page as it is, once.
            if (again || !(error instanceof ActFailed) || !STALE.test(error.message)) throw error;
            screen = null;
          }
        }
      },
      async press(key) {
        await ready();
        if (!SCRIPT_KEYS.test(key)) {
          throw new Error(
            `a script presses only arrows, PageUp, PageDown, Home, End, Tab and Escape: press ${key} with a step of its own`,
          );
        }
        await run({ do: "press", key });
      },
      async scroll(pixels) {
        await ready();
        await run({ do: "scroll", direction: pixels < 0 ? "up" : "down", pixels: Math.abs(pixels) });
      },
      async wait(ms) {
        await ready();
        await deps.surface.perform({ kind: "pause", ms }, { settle: false });
        // Whatever it waited for changed the page: seen again when something is looked for on it.
        screen = null;
      },
      async waitFor(css, ms) {
        await ready();
        const showed = await waitFor(css, ms);
        screen = null;
        return showed;
      },
      async read(query) {
        await ready();
        return read(query);
      },
      async url() {
        await ready();
        return (await page()).url;
      },
    };
    const out = await runPageScript(code, moves, {
      signal: deps.signal,
      onTold: (text) => deps.onScriptRead?.(text, screen?.url ?? null),
    });
    // The report shows the page the script left.
    if (!screen) await lookAfter(null);
    if (ended) throw ended;
    report.script = {
      ...did,
      ...(out.ok
        ? { returned: out.returned, ...(out.cut ? { cut: true } : {}) }
        : { error: out.error, ...(out.logs.length > 0 ? { logs: out.logs } : {}) }),
    };
    if (!out.ok) throw new Stop("it failed, and what it said is below");
  }

  const scrollOf = (step: ScreenStep, at?: ActTarget): ScreenAction => {
    const scroll: Scroll = {
      kind: "scroll",
      direction: step.direction ?? "down",
      pixels: Math.min(10_000, Math.max(50, Math.round(step.pixels ?? 800))),
    };
    return at ? { ...scroll, at } : scroll;
  };

  /** A `scroll` or a `type` with no target. */
  function untargeted(step: ScreenStep): ScreenAction {
    if (step.do === "scroll") return scrollOf(step);
    if (!step.text) throw new Stop("say what to type (`text`)");
    return { kind: "type", text: step.text };
  }

  /** A look at the screen as a step: with `find`, only the lines that answer it go into the report. */
  async function readStep(step: ScreenStep, report: StepReport) {
    const current = await look();
    const question = step.find?.trim() || step.target?.trim();
    if (!question) {
      report.note = `the ${noun}`;
      return;
    }
    const found = await findInPage({ ...ids, question, observation: current });
    report.note = `"${question}"`;
    report.found = {
      question,
      text: found.text,
      answered: found.answered,
      ...(found.searched ? { searched: found.searched } : {}),
    };
  }

  async function waitStep(step: ScreenStep, report: StepReport, looksNext: boolean) {
    const ms = Math.min(MAX_WAIT_MS, Math.max(0, Math.round((step.seconds ?? 30) * 1000)));
    const until = step.until?.trim();
    const text = step.text?.trim();
    if (!until && !text) {
      await deps.surface.perform({ kind: "pause", ms: Math.min(ms, 30_000) }, { settle: false });
      if (!looksNext) await lookAfter(null);
      return;
    }
    const deadline = now() + ms;
    // What changed since the judge last looked goes to it: on a long page it may be far from the condition's words.
    // Since the wait began would keep growing on a busy page and crowd out the lines that answer the condition.
    let since = screen;
    let checked: string | null = null;
    let failures = 0;
    for (;;) {
      if (deps.signal?.aborted) throw new Stop("stopped");
      try {
        const current = await look();
        if (text && current.lines.some((l) => l.includes(text))) {
          report.note = `"${text}" showed`;
          return;
        }
        // The judge only looks again when the screen changed.
        const digest = screenDigest(current);
        since ??= current;
        if (until && digest !== checked) {
          const changes = diffObservations(since, current);
          const r = await onImage(
            await checkCondition({ ...ids, condition: until, observation: current, changes }),
            until,
            current,
            changes,
          );
          checked = digest;
          since = current;
          if (r.met === true) {
            report.note = `"${until}" is true`;
            return;
          }
        }
        failures = 0;
      } catch (error) {
        // A look or a judgment that failed once (a page loading, a slow answer) isn't the end of the wait.
        if (isPlatformCapError(error) || ++failures >= WAIT_FAILURES) throw error;
      }
      if (now() + POLL_MS > deadline) throw new Stop(`waited ${Math.round(ms / 1000)} s and it didn't happen`);
      await deps.surface.perform({ kind: "pause", ms: POLL_MS }, { settle: false });
    }
  }

  /** Where `words` are on the screen (see the comments inside); `fresh`: never on the look kept from before. */
  async function find(words: string, use: TargetUse, fresh: boolean): Promise<Found> {
    // A number from the page needs no look: the surface checks it (a stale one fails and says so).
    const given = screenRef(words);
    if (given)
      return { at: { ref: given }, element: screen?.elements.find((e) => e.ref === given) ?? null, via: "ref" };
    const resolveOn = (observation: ScreenObservation) =>
      resolveTarget({ ...ids, target: words, use, observation, cache: deps.cache, scope: deps.scope });
    // A look kept from before may predate the target (seconds old): when it isn't there, look once more.
    const kept = fresh ? null : screen;
    let current = kept ?? (await look());
    let r = await resolveOn(current);
    if (!r.found && kept) {
      current = await look();
      r = await resolveOn(current);
    }
    if (r.found) return { at: { ref: r.ref }, element: r.element, via: r.via };
    // Not in the text (an icon without a name, a canvas): look at the screen itself.
    if (deps.vision && deps.surface.capture && use !== "type_secret") {
      const image = await deps.surface.capture().catch(() => null);
      if (image) {
        const spot = await locateOnImage({
          ...ids,
          target: words,
          image,
          url: current.url,
          kind,
          ...(deps.surface.regions
            ? { zoom: async (region: ScreenRegion) => (await deps.surface.capture?.(region)) ?? null }
            : {}),
        });
        if (spot.found) {
          const element = spot.ref ? (current.elements.find((e) => e.ref === spot.ref) ?? null) : null;
          return { at: spot.ref ? { ref: spot.ref } : { x: spot.x, y: spot.y }, element, via: "image" };
        }
        if (spot.refused) {
          throw new Stop(
            `found "${words}" only on the ${noun} image, not as an element: something that can't be undone isn't done at a bare spot. Do it another way (a menu, keys) or ask a person`,
          );
        }
      }
    }
    throw new Stop(
      r.reason === "unsure"
        ? `"${words}" could be more than one thing on the ${noun}`
        : r.reason === "unjudged"
          ? `couldn't match "${words}" to an element by its words here${r.why ? ` (${r.why})` : ""}: give its number or its exact name (read the ${noun} for them)`
          : `couldn't find "${words}" on the ${noun}`,
      r.candidates,
    );
  }

  /** What `step` acts on and how, its fields checked first. */
  function targetsOf(step: ScreenStep): Targets {
    // A code split in one box per character names every box (ADR 0144); any other step one target.
    const boxes =
      step.do === "type_secret" ? (step.targets ?? []).map((t) => t.trim()).filter((t) => t.length > 0) : [];
    const words = boxes[0] ?? step.target?.trim();
    if (!words) throw new Stop("say what to act on (`target`)");
    if (step.do === "fill" && step.text === undefined) throw new Stop("say what to write (`text`)");
    if (step.do === "select" && !step.value?.trim()) throw new Stop("say which option (`value`)");
    if (step.do === "type_secret") {
      const login = step.login?.trim();
      const secret = step.secret?.trim();
      if (!login && !secret) throw new Stop("say which secret (`secret`) or Vault login (`login`)");
      if (login && secret) throw new Stop("give either `secret` or `login`, not both");
      if (login && boxes.length > 1) {
        throw new Stop("a Vault login goes into one password field: give its `target`, not `targets`");
      }
      if (boxes.length > MAX_CODE_BOXES) throw new Stop(`a code goes into at most ${MAX_CODE_BOXES} boxes`);
    }
    if (step.do === "type" && !step.text) throw new Stop("say what to type (`text`)");
    const to = step.to?.trim();
    if (step.do === "drag" && !to) throw new Stop("say where to drop it (`to`)");
    const one = (use: TargetUse, act: (at: ActTarget) => ScreenAction): Targets => ({
      words: [words],
      use,
      act: ([at]) => act(at as ActTarget),
    });
    switch (step.do) {
      case "fill":
        return one("fill", (at) => ({ kind: "fill", at, text: step.text ?? "" }));
      case "select":
        return one("select", (at) => ({ kind: "select", at, value: (step.value ?? "").trim() }));
      case "type_secret": {
        const login = step.login?.trim();
        return {
          words: boxes.length > 0 ? boxes : [words],
          use: "type_secret",
          act: (ats) => {
            const refs = ats.map((at) => {
              if (!("ref" in at)) throw new Stop(`a password goes only into a field found on the ${noun}`);
              return at;
            });
            const [first, ...more] = refs as [{ ref: string }, ...{ ref: string }[]];
            // The page the field was found on: the Vault checks the login's site against it before the value goes out.
            if (login) return { kind: "type_secret", at: first, login, url: screen?.url ?? null };
            return {
              kind: "type_secret",
              at: first,
              secret: (step.secret ?? "").trim(),
              ...(more.length > 0 ? { more } : {}),
            };
          },
        };
      }
      case "type":
        return one("click", (at) => ({ kind: "type", text: step.text ?? "", at }));
      case "scroll":
        return one("hover", (at) => scrollOf(step, at));
      case "drag":
        return {
          words: [words, to as string],
          use: "click",
          act: ([from, at]) => ({ kind: "drag", from: from as ActTarget, to: at as ActTarget }),
        };
      case "click": {
        const { min, max } = HOLD_SECONDS;
        const held = step.hold_seconds ? { holdMs: Math.min(max, Math.max(min, step.hold_seconds)) * 1000 } : {};
        return one("click", (at) => ({ kind: "click", at, ...held }));
      }
      case "double_click":
      case "right_click":
      case "hover":
      case "focus":
      case "check":
      case "uncheck": {
        const verb = step.do;
        return one(USES[verb] as TargetUse, (at) => ({ kind: verb, at }));
      }
      default:
        throw new Stop(`can't ${step.do} a target`);
    }
  }

  async function targeted(step: ScreenStep, report: StepReport) {
    const { words, use, act } = targetsOf(step);
    // Each end of a drag is found on the screen as it is: the second on the look the first was found on.
    const findAll = async (fresh: boolean) => {
      const out: Found[] = [];
      for (const [i, w] of words.entries()) out.push(await find(w, use, fresh && i === 0));
      return out;
    };
    const noteOf = (f: Found) =>
      f.element ? quoted(f.element) : "ref" in f.at ? `element ${f.at.ref}` : `a spot on the ${noun}`;
    const describe = (found: Found[]) => {
      report.element = elementOf(found[0]?.element);
      const [first, last] = [found[0], found.at(-1)];
      report.note =
        step.do === "type_secret" && found.length > 1 && first && last
          ? `${found.length} boxes, ${noteOf(first)} to ${noteOf(last)}`
          : found.map(noteOf).join(" to ");
      report.via = found.some((f) => f.via === "image") ? "image" : found[0]?.via;
    };
    const perform = (found: Found[]) => deps.surface.perform(act(found.map((f) => f.at)), { settle: true });

    let found = await findAll(false);
    describe(found);
    let out = await perform(found);
    if (!out.ok && COVERED.test(out.error)) {
      // On a desktop, what covers it may be asking to save or discard work: never closed on a guess. The
      // report shows the screen as it is now, so what covers it (named only by its number) is in it.
      if (deps.dismiss === false) {
        screen = (await deps.surface.observe().catch(() => null)) ?? screen;
        throw new Stop(`${out.error}: nothing was done; deal with what covers it first`);
      }
      // Something covers it (a cookie banner, a dialog): close it once, then the step again.
      if (!dismissedOnce) {
        dismissedOnce = true;
        const current = await look();
        const close = await findDismiss({ ...ids, observation: current, covering: out.error });
        if (close) {
          const closed = await deps.surface.perform({ kind: "click", at: { ref: close.ref } }, { settle: true });
          if (closed.ok) {
            report.dismissed = quoted(close);
            await lookAfter(closed.observation);
            found = await findAll(false);
            out = await perform(found);
          }
        }
      }
    }
    // The screen changed since the target was found (its number went stale): find it again once.
    if (!out.ok && STALE.test(out.error) && found.some((f) => f.via !== "ref")) {
      found = await findAll(true);
      out = await perform(found);
    }
    if (!out.ok) throw new ActFailed(out.error);
    describe(found);
    typedAtSpot = (step.do === "fill" || step.do === "type") && found.some((f) => "x" in f.at);
    if (out.typed) report.typed = out.typed;
    noted(out, report);
    await lookAfter(out.observation);
  }

  for (let index = 0; index < steps.length; index++) {
    let step = steps[index] as ScreenStep;
    let report = reports[index] as StepReport;
    const t0 = now();
    try {
      if (deps.signal?.aborted) throw new Stop("stopped");
      const held = await deps.hold?.();
      if (held) throw new Stop(held);
      const afterSpot = typedAtSpot;
      // A wait, a read or more typing with no target leaves the text where it went.
      if (step.do !== "wait" && step.do !== "read" && !(step.do === "type" && !step.target?.trim())) {
        typedAtSpot = false;
      }
      // A search typed at a point can land in a chat's message box: Enter would send it there.
      if (afterSpot && step.do === "press" && /enter|return/i.test(step.key ?? "")) {
        throw new Stop(
          `the text before went into a spot found only on the ${noun} image, not a named field: read the ${noun} to check where it went, then press ${step.key?.trim()} in its own step`,
        );
      }
      const prior: ScreenObservation | null = screen;
      const burst = deps.surface.bursts ? burstOf(steps.slice(index)) : null;
      if (burst) {
        const out = await deps.surface.perform(burst, { settle: true });
        const pressed = out.pressed ?? (out.ok ? 1 + (burst.then?.length ?? 0) : 0);
        // The steps before the last one pressed, or before the one that failed, are done; the plan goes on from it.
        const last = index + (out.ok ? pressed - 1 : pressed);
        for (; index < last; index++) Object.assign(reports[index] as StepReport, { status: "done", ran: true });
        step = steps[index] as ScreenStep;
        report = reports[index] as StepReport;
        if (!out.ok) throw new ActFailed(out.error);
        noted(out, report);
        await lookAfter(out.observation);
      } else await runStep(step, report, index);
      // The action went through; what follows only checks it.
      report.ran = true;
      if (step.expect?.trim()) {
        const condition = step.expect.trim();
        const focus = step.target?.trim();
        const judgeOn = (o: ScreenObservation) =>
          checkCondition({ ...ids, condition, observation: o, changes: diffObservations(prior, o), focus });
        let after = screen ?? (await look());
        let check = await judgeOn(after);
        // Not true yet: the page may still be on its way (a submit that navigates later, a server's answer).
        const until = now() + (deps.expectGraceMs ?? EXPECT_GRACE_MS);
        let judged = screenDigest(after);
        let changedAt = now();
        let failures = 0;
        while (check.met !== true && now() < until && now() - changedAt < EXPECT_QUIET_MS) {
          if (deps.signal?.aborted) throw new Stop("stopped");
          await deps.surface.perform({ kind: "pause", ms: EXPECT_POLL_MS }, { settle: false });
          try {
            after = await look();
            const digest = screenDigest(after);
            if (digest !== judged) {
              check = await judgeOn(after);
              // Judged once the judge answered (a failed judgment is asked again), and quiet counts from
              // then: nobody looked while it ran.
              judged = digest;
              changedAt = now();
            }
            failures = 0;
          } catch (error) {
            // A look or a judgment that failed once (the page navigating, a slow answer) isn't the end of the
            // grace, nor a quiet page.
            if (isPlatformCapError(error) || ++failures >= WAIT_FAILURES) throw error;
            changedAt = now();
          }
        }
        check = await onImage(check, condition, after, diffObservations(prior, after));
        report.expected = check;
        if (check.met !== true) {
          throw new Stop(
            check.met === false
              ? `the ${noun} doesn't show "${condition}"`
              : `couldn't confirm "${condition}" on the ${noun}`,
          );
        }
      }
      report.status = "done";
    } catch (error) {
      report.status = "failed";
      // Past the platform AI for the month, why in words the agent passes on, never the bare code (ADR 0079).
      const reason = isPlatformCapError(error)
        ? platformCapWords(error)
        : error instanceof Error
          ? error.message
          : String(error);
      // A step that ran keeps saying what it did: only its check failed.
      if (!report.ran) report.note = report.note ? `${report.note}: ${reason}` : reason;
      stopped = {
        index,
        reason,
        ...(error instanceof Stop && error.candidates ? { candidates: error.candidates } : {}),
      };
    } finally {
      report.ms = now() - t0;
    }
    if (stopped) break;
  }
  const after: ScreenObservation | null = screen;
  return {
    ...(kind !== "browser" ? { kind } : {}),
    steps: reports,
    ...(stopped ? { stopped } : {}),
    before,
    after,
    changes: after ? diffObservations(before, after) : null,
    ...(drawing !== undefined ? { drawing } : {}),
    ms: now() - started,
  };
}
