import type { BrowserBatchCommand, MachineReplies } from "@agenteschat/adapters";
import {
  type ActTarget,
  observeSnapshot,
  type PageAnswer,
  type Press,
  type ScreenAction,
  type ScreenActOutcome,
  type ScreenImage,
  type ScreenObservation,
  type ScreenSurface,
} from "../screen";
import { consentScript } from "./consent";
import { pageReadScript, pageWaitScript } from "./page-read";

/**
 * The agent's browser as a screen (ADR 0054): how a plan's actions become
 * `agent-browser` commands, how the page settles after each one, and how it
 * is looked at. With a runner on protocol 17 an action, its settling and the
 * look after it go in one round trip (`browser.batch`); older runners get the
 * same commands one at a time.
 */

export type BrowserReply = { ok: true; data: unknown } | { ok: false; text: string };

/** How one tool call reaches the agent's browser (its machine, agent and sites already bound). */
export interface BrowserLink {
  detectCaptcha?(): Promise<MachineReplies["browser.captcha.detect"]>;
  applyCaptcha?(request: {
    attemptId: string;
    expectedFingerprint: string;
    widgetId: string;
    token: string;
    userAgent?: string;
    expiresAt: number;
  }): Promise<MachineReplies["browser.captcha.apply"]>;
  act(command: BrowserBatchCommand): Promise<BrowserReply>;
  /** In order, stopping at the first failure that isn't tolerated (fewer replies than commands then). */
  batch(commands: BrowserBatchCommand[]): Promise<BrowserReply[]>;
  /** The page as an annotated JPEG, or null (an older runner, or an image a judge can't take). */
  capture(): Promise<ScreenImage | null>;
}

/** Default time for one command; page loads may take longer. */
export const COMMAND_SECONDS = 30;
export const OPEN_SECONDS = 60;

const b64 = (js: string) => Buffer.from(js, "utf8").toString("base64");

/** What the settling keeps on the page's window (`settleScript`), for the scripts after it. */
const STATE = `Symbol.for("agentes.settle")`;
/** The page's address as far as it names a page: a game or a form may keep its state in the query or the fragment. */
const AT = "location.origin + location.pathname";
const DIALOGS = `[...document.querySelectorAll("dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]")].filter((d) => d.checkVisibility({ opacityProperty: true, visibilityProperty: true }))`;
const PAGE_CHANGED = "agentes: the page changed";
/** `samePage`'s own failure, or its page going away under it (as Chrome words that). */
const LEFT = new RegExp(
  `${PAGE_CHANGED}|execution context|cannot find context|target navigated|promise was collected`,
  "i",
);
/** Pictures a second under which a page can't be used (`DRAWING`), and the first ms of a page, not counted. */
const SLOW_DRAWING = 5;
const LOADING_MS = 5000;

/**
 * Settling, so a look after a click sees what the click did, not the page
 * halfway through: resolves once the DOM has been quiet for 120 ms (at most
 * 2 s). One observer per document remembers when the DOM last changed. Right
 * after an action the quiet is counted from the start of the wait (a
 * response that renders 100 ms later is still seen); the second wait, after
 * the load wait, counts from the last change, so on a page that didn't
 * navigate it returns at once. A navigation cuts the first wait short (its
 * document goes away), and the second one starts fresh on the new document.
 * A page that never goes quiet (a clock, an animation) takes the first wait's
 * whole time, and the ones after it on the same document don't wait again.
 * `lateMs`: after a click nothing may change at first (a submit the server
 * answers later): the wait gives the page that long for its first change.
 */
const settleScript = (fromStart: boolean, lateMs = 0) =>
  `(() => { const key = ${STATE}; let s = window[key]; const fresh = !s; if (!s) { s = { last: performance.now(), drawn: 0, watched: 0 }; new MutationObserver(() => { s.last = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); window[key] = s; } s.at = ${AT}; s.dialogs = ${DIALOGS}; if (!${fromStart} && s.busy) return true; const start = performance.now(); const from = ${fromStart} || fresh; let drawn = 0; let next = requestAnimationFrame(function draw() { drawn++; next = requestAnimationFrame(draw); }); return new Promise((resolve) => { const tick = () => { const now = performance.now(); const quiet = now - (from ? Math.max(s.last, start) : s.last); const changed = s.last > start; const ready = quiet >= 120 && (changed || now - start >= ${lateMs}); if (ready || now - start >= 2000) { s.busy = !ready; cancelAnimationFrame(next); if (start >= ${LOADING_MS} && document.visibilityState === "visible") { s.drawn += drawn; s.watched += now - start; } resolve(true); } else setTimeout(tick, Math.max(16, 120 - quiet)); }; tick(); }); })()`;

/**
 * Pictures a second the page drew while it was waited on (`draws 0.4`), once per document and only when its person
 * would call it broken: under `SLOW_DRAWING` over at least a second, on a page that is mostly a picture it draws (a
 * canvas or a frame over half of the view), where graphics run on the processor. Else true.
 */
const DRAWING = `(() => { const s = window[${STATE}]; if (!s || s.told || !s.drawn || s.watched < 1000) return true; const rate = Math.max(0.1, (s.drawn * 1000) / s.watched); s.drawn = s.watched = 0; if (rate >= ${SLOW_DRAWING} || ![...document.querySelectorAll("canvas, iframe")].some((e) => e.clientWidth * e.clientHeight * 2 >= innerWidth * innerHeight)) return true; s.told = true; const gl = document.createElement("canvas").getContext("webgl"); if (!gl) return "draws " + rate.toFixed(1); const info = gl.getExtension("WEBGL_debug_renderer_info"); const by = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)); gl.getExtension("WEBGL_lose_context")?.loseContext(); return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(by) ? "draws " + rate.toFixed(1) : true; })()`;

/**
 * Between two keys of a burst: waits `ms`, then fails, which stops the batch before the next key, when the page isn't
 * the one last settled on: another document or address, or a dialog that wasn't open then.
 */
const samePage = (ms: number): BrowserBatchCommand => ({
  command: "eval",
  args: [
    "-b",
    b64(
      `new Promise((resolve, reject) => setTimeout(() => { const s = window[${STATE}]; if (s && s.at === ${AT} && ${DIALOGS}.every((d) => s.dialogs.includes(d))) resolve(true); else reject(new Error("${PAGE_CHANGED}")); }, ${ms}))`,
    ),
  ],
  timeoutSeconds: 5,
});

const settle: BrowserBatchCommand = {
  command: "eval",
  args: ["-b", b64(settleScript(true))],
  timeoutSeconds: 5,
  tolerate: true,
};
/** After a click, a key or a choice: up to 400 ms for the page's first change. */
const settleLate: BrowserBatchCommand = {
  command: "eval",
  args: ["-b", b64(settleScript(true, 400))],
  timeoutSeconds: 5,
  tolerate: true,
};
/**
 * A click or a key (Enter sends a form) may get its answer later. A choice or a tick changes a
 * property, not the DOM: waiting for a first change there would always run to the end.
 */
const LATE = new Set<ScreenAction["kind"]>(["click", "press"]);
const loaded: BrowserBatchCommand = {
  command: "wait",
  args: ["--load", "domcontentloaded", "--timeout", "8000"],
  timeoutSeconds: 10,
  tolerate: true,
};
const settledAgain: BrowserBatchCommand = {
  command: "eval",
  args: ["-b", b64(`(async () => { await ${settleScript(false)}; return ${DRAWING}; })()`)],
  timeoutSeconds: 5,
  tolerate: true,
};
/**
 * Settled again, then cookie walls accepted and, on a page just opened, pop-ups closed (`clearConsent`); its reply
 * (`CLEARED`) says what it did. A click there may send the page elsewhere (Google's consent form): the load wait and
 * the settle after it wait for that page (on a page that stayed, both return at once).
 */
const settledAndCleared = (interruptions: boolean): BrowserBatchCommand[] => [
  {
    command: "eval",
    args: ["-b", b64(`(async () => { await ${settleScript(false)}; return ${consentScript({ interruptions })}; })()`)],
    // The settle's 2 s, then at most three clicks, none started after 4 s, each waited on up to 3 s.
    timeoutSeconds: 10,
    tolerate: true,
  },
  loaded,
  settledAgain,
];
/** Where `clearConsent`'s reply sits in `settledAndCleared`. */
const CLEARED = 0;
/** What an eval answered, as the runner relays it: under `data.result`. */
const resultOf = (r: BrowserReply | undefined): unknown =>
  r?.ok ? (typeof r.data === "string" ? r.data : (r.data as { result?: unknown } | null)?.result) : undefined;
/** The words an eval answered (`accepted a cookie banner`). */
const saidBy = (r: BrowserReply | undefined): string | undefined => {
  const v = resultOf(r);
  return typeof v === "string" && v ? v : undefined;
};
/** `DRAWING`'s answer as a number. */
const drawingOf = (r: BrowserReply | undefined): number | undefined => {
  const rate = /^draws (\d+\.\d)$/.exec(saidBy(r) ?? "")?.[1];
  return rate === undefined ? undefined : Number(rate);
};
/** What runs on a page `web_search` opens before it is read: what an `open` action waits for. */
export const OPENED_PAGE: BrowserBatchCommand[] = [settle, loaded, ...settledAndCleared(true)];
/**
 * The look after an action: the whole page, its text and the elements' refs. Not `-c`: on a page of
 * plain paragraphs the compact tree drops the text (measured: 3 lines of 290 on a long cart page).
 */
export const LOOK: BrowserBatchCommand = { command: "snapshot", args: [], timeoutSeconds: COMMAND_SECONDS };

const ref = (at: { ref: string }) => `@${at.ref.replace(/^@/, "")}`;
const isPoint = (at: ActTarget): at is { x: number; y: number } => "x" in at;
const px = (n: number) => String(Math.max(0, Math.round(n)));

/**
 * A point on the page, clicked like a person: move there, press, release. `holdMs` keeps the button down that long, on
 * a point or an element: that wait tolerates failing, so the button always comes up again.
 */
const clickAt = (at: ActTarget, holdMs = 0): BrowserBatchCommand[] => [
  isPoint(at)
    ? { command: "mouse", args: ["move", px(at.x), px(at.y)], timeoutSeconds: COMMAND_SECONDS }
    : { command: "hover", args: [ref(at)], timeoutSeconds: COMMAND_SECONDS },
  { command: "mouse", args: ["down", "left"], timeoutSeconds: COMMAND_SECONDS },
  ...(holdMs
    ? [{ command: "wait", args: [String(holdMs)], timeoutSeconds: Math.ceil(holdMs / 1000) + 5, tolerate: true }]
    : []),
  { command: "mouse", args: ["up", "left"], timeoutSeconds: COMMAND_SECONDS },
];

/** Which way the wheel turns for each direction: `mouse wheel <dy> <dx>`. */
const WHEEL: Record<"up" | "down" | "left" | "right", [number, number]> = {
  up: [-1, 0],
  down: [1, 0],
  left: [0, -1],
  right: [0, 1],
};

/** Selects what the focused field holds, so typing replaces it (a fill on a point). */
const SELECT_FOCUSED = "document.activeElement && document.activeElement.select && document.activeElement.select()";

/**
 * The commands for one action (`secretSite`: where a `type_secret`'s secret may be typed). A Vault login isn't one
 * of them: it is sealed for its one use at its step (`BrowserSurfaceOptions.vaultLogin`).
 */
export function actionCommands(
  action: ScreenAction,
  secretSite: (name: string) => string | null,
): BrowserBatchCommand[] {
  const c = (command: string, ...args: string[]): BrowserBatchCommand => ({
    command,
    args,
    timeoutSeconds: COMMAND_SECONDS,
  });
  switch (action.kind) {
    case "open":
      return [{ command: "open", args: [action.url], timeoutSeconds: OPEN_SECONDS }];
    case "back":
      return [c("back")];
    case "press": {
      const press = (key: string): BrowserBatchCommand => ({ command: "press", args: [key], timeoutSeconds: 5 });
      const again = ({ key, count = 1, intervalMs }: Press) =>
        Array.from({ length: count - 1 }, () => [
          ...(intervalMs ? [{ command: "wait", args: [String(intervalMs)], timeoutSeconds: 5 }] : []),
          press(key),
        ]).flat();
      return [
        c("press", action.key),
        ...again(action),
        ...(action.then ?? []).flatMap((p) => [samePage(p.afterMs), press(p.key), ...again(p)]),
      ];
    }
    case "scroll": {
      if (!("at" in action)) return [c("scroll", action.direction, String(action.pixels))];
      // `scroll` moves the window: a list that scrolls inside the page (a chat list) moves only under the wheel.
      const [dy, dx] = WHEEL[action.direction];
      const over = isPoint(action.at)
        ? c("mouse", "move", px(action.at.x), px(action.at.y))
        : c("hover", ref(action.at));
      return [over, c("mouse", "wheel", String(dy * action.pixels), String(dx * action.pixels))];
    }
    case "pause":
      return [{ command: "wait", args: [String(action.ms)], timeoutSeconds: Math.ceil(action.ms / 1000) + 5 }];
    case "click":
      return action.holdMs || isPoint(action.at) ? clickAt(action.at, action.holdMs) : [c("click", ref(action.at))];
    case "hover":
      return isPoint(action.at) ? [c("mouse", "move", px(action.at.x), px(action.at.y))] : [c("hover", ref(action.at))];
    case "check":
    case "uncheck":
      // A click on a point only toggles the box, whatever it is now: only its element can be set as asked.
      if (isPoint(action.at)) throw new Error("a box is ticked by its element, not by a point on the page");
      return [c(action.kind, ref(action.at))];
    case "fill":
      return isPoint(action.at)
        ? [
            ...clickAt(action.at),
            { command: "eval", args: [SELECT_FOCUSED], timeoutSeconds: 5, tolerate: true },
            c("keyboard", "inserttext", action.text),
          ]
        : [c("fill", ref(action.at), action.text)];
    case "select":
      if (isPoint(action.at)) throw new Error("a list is picked by its element, not a point on the page");
      return [c("select", ref(action.at), action.value)];
    case "type_secret": {
      if ("login" in action) throw new Error("a Vault login is typed through the Vault, not as a named secret");
      const site = secretSite(action.secret);
      if (!site) throw new Error(`no secret named ${action.secret} was delivered for a site`);
      // A code split in one box per character: the runner types one character into each box, in order (protocol 45).
      return [c("agentes:type_secret", ref(action.at), action.secret, site, ...(action.more ?? []).map(ref))];
    }
    default:
      throw new Error(`${action.kind.replace("_", " ")} is not in the browser: it is for a desktop`);
  }
}

/** A snapshot's answer as a screen. */
export function observationOf(data: unknown): ScreenObservation | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (typeof d.snapshot !== "string") return null;
  const url = typeof d.origin === "string" ? d.origin : typeof d.url === "string" ? d.url : null;
  return observeSnapshot({ text: d.snapshot, url, refs: d.refs });
}

/** A Vault login made ready to type once (ADR 0144): the runner's command and what follows its answer. */
export interface VaultTyping {
  /** `agentes:type_vault [ref, rule, box]`: the password sealed to a one-use key of the agent's computer. */
  command: BrowserBatchCommand;
  /** What the report names it by: the site of its rule (`github.com`), never its title (ADR 0144 §4) nor a value. */
  label: string;
  /** The runner typed it: the use is recorded. */
  typed(): Promise<void>;
  /** The runner refused or failed it: what the agent reads instead of the runner's words. */
  refused(text: string): string;
}

export interface BrowserSurfaceOptions {
  link: BrowserLink;
  /** A `type_secret`'s site, from what `request_secret` delivered (never from the agent). */
  secretSite?: (name: string) => string | null;
  /**
   * A Vault login (ADR 0144), released and sealed at the step that types it, for the field `ref` on the page at `url`
   * (where it was found); or why it can't be typed. Without it a login step fails.
   */
  vaultLogin?: (login: string, ref: string, url: string | null) => Promise<VaultTyping | string>;
  /** Several `press` steps go as one action (`ScreenSurface.bursts`). */
  bursts?: boolean;
  /** Every look, as it happens (the caller keeps the last one). */
  onLook?: (o: ScreenObservation) => void;
}

/** The browser as a `ScreenSurface`. */
export function browserSurface(options: BrowserSurfaceOptions): ScreenSurface {
  const { link } = options;
  const seen = (o: ScreenObservation | null) => {
    if (o) options.onLook?.(o);
    return o;
  };
  return {
    ...(options.bursts ? { bursts: true } : {}),
    async observe() {
      const r = await link.act(LOOK);
      if (!r.ok) throw new Error(r.text);
      const o = seen(observationOf(r.data));
      if (!o) throw new Error("the browser didn't return the page");
      return o;
    },
    async perform(action, { settle: wait }): Promise<ScreenActOutcome> {
      let commands: BrowserBatchCommand[];
      let vault: VaultTyping | null = null;
      if (action.kind === "type_secret" && "login" in action) {
        // Released only now, on the page it goes into: a one-use key lives two minutes on the computer.
        const ready = options.vaultLogin
          ? await options
              .vaultLogin(action.login, ref(action.at), action.url)
              .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
          : "this browser can't type Vault logins";
        if (typeof ready === "string") return { ok: false, error: ready };
        vault = ready;
        commands = [ready.command];
      } else {
        try {
          commands = actionCommands(action, options.secretSite ?? (() => null));
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      }
      const after = [
        LATE.has(action.kind) ? settleLate : settle,
        loaded,
        ...settledAndCleared(action.kind === "open"),
        LOOK,
      ];
      const replies = await link.batch(wait ? [...commands, ...after] : commands);
      let looked = replies.slice(commands.length);
      let pressed: number | undefined;
      // The action's own commands must all have gone through.
      for (let i = 0; i < commands.length; i++) {
        const r = replies[i];
        const command = commands[i] as BrowserBatchCommand;
        if (r?.ok || (r && command.tolerate)) continue;
        // Each press after the first comes right after its own `samePage`.
        const before =
          action.kind === "press" ? commands.slice(0, i + 1).filter((c) => c.command === "eval").length : 0;
        if (r && command.command === "eval" && LEFT.test(r.text)) {
          pressed = before;
          looked = wait ? await link.batch(after) : [];
          break;
        }
        const error = !r ? "the browser stopped before the action" : vault ? vault.refused(r.text) : r.text;
        return { ok: false, error, ...(before > 0 ? { pressed: before } : {}) };
      }
      if (vault) await vault.typed().catch(() => undefined);
      const last = looked[after.length - 1];
      const cleared = saidBy(looked[2 + CLEARED]);
      const drawing = drawingOf(looked[after.length - 2]);
      return {
        ok: true,
        observation: last?.ok ? seen(observationOf(last.data)) : null,
        ...(vault ? { typed: vault.label } : {}),
        ...(cleared ? { cleared } : {}),
        ...(drawing !== undefined ? { drawing } : {}),
        ...(pressed !== undefined ? { pressed } : {}),
      };
    },
    capture: () => link.capture(),
    async read(query) {
      const r = await link.act({
        command: "eval",
        args: ["-b", b64(pageReadScript(query))],
        timeoutSeconds: COMMAND_SECONDS,
      });
      if (!r.ok) throw new Error(r.text);
      const said = resultOf(r);
      if (typeof said !== "string") throw new Error("the browser didn't return the page");
      return JSON.parse(said) as PageAnswer;
    },
    async waitFor(css, ms) {
      const r = await link.act({
        command: "eval",
        args: ["-b", b64(pageWaitScript(css, ms))],
        timeoutSeconds: Math.ceil(ms / 1000) + 5,
      });
      // A page that went away while it waited showed nothing.
      return resultOf(r) === true;
    },
  };
}
