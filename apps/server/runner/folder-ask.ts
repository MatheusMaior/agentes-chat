import { spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import MARK from "./assets/desktop-mark.png.b64" with { type: "text" };
import { FOLDER_ASK, pageLocale } from "./page-words";

/**
 * An agent's folder request on a Mac whose runner no agentes.chat app keeps (a login service, the server's own Mac):
 * nobody would see `access.requested` there, so macOS's own alert asks the person at the Mac, in the words of the app's
 * card (`RequestCard`, apps/desktop). The answer goes through `accessAnswer`, as the app's does: access still widens
 * only on the machine (ADR 0036 §8).
 */

export interface FolderQuestion {
  name: string;
  /** The real folder, symlinks resolved: what is allowed is what the person read. */
  path: string;
  reason: string;
}
/** Null: nobody answered (no screen to show it on, closed, timed out). The request stays pending. */
export type AskFolder = (question: FolderQuestion, signal: AbortSignal) => Promise<"granted" | "denied" | null>;

/** The window closes by itself after this long, and the request stays pending. */
const ASK_SECONDS = 15 * 60;

/**
 * Fixed, with everything an agent wrote passed as arguments: none of it is ever read as a script. `osascript` draws no
 * Dock icon (accessory), and Return says "Not now": the window can come up while the person types.
 */
const SCRIPT = `ObjC.import("AppKit");
function run([title, text, allow, notNow, mark, seconds]) {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const alert = $.NSAlert.alloc.init;
  alert.messageText = title;
  alert.informativeText = text;
  const data = $.NSData.alloc.initWithBase64EncodedStringOptions(mark, 0);
  alert.icon = $.NSImage.alloc.initWithData(data);
  alert.addButtonWithTitle(allow).keyEquivalent = "";
  alert.addButtonWithTitle(notNow).keyEquivalent = "\\r";
  alert.window.level = $.NSFloatingWindowLevel;
  app.activateIgnoringOtherApps(true);
  // By itself, not killed from here: a runner that dies leaves no window behind for good.
  const modes = $.NSArray.arrayWithObject($.NSModalPanelRunLoopMode);
  app.performSelectorWithObjectAfterDelayInModes("abortModal", $(), Number(seconds), modes);
  const answer = alert.runModal;
  if (answer == $.NSAlertFirstButtonReturn) return "granted";
  return answer == $.NSAlertSecondButtonReturn ? "denied" : "none";
}`;

/** One line an agent can't dress up: no control or invisible formatting characters (new lines, text direction). */
export const plainLine = (s: string, max: number) => {
  const line = s
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

export function folderAskArgs(q: FolderQuestion, locale = Intl.DateTimeFormat().resolvedOptions().locale): string[] {
  const words = FOLDER_ASK[pageLocale(locale)];
  const reason = plainLine(q.reason, 300);
  const text = [q.path, ...(reason ? [`“${reason}”`] : []), words.note].join("\n\n");
  return [
    "-l",
    "JavaScript",
    "-e",
    SCRIPT,
    words.wants(plainLine(q.name, 60)),
    text,
    words.allow,
    words.notNow,
    MARK.trim(),
    String(ASK_SECONDS),
  ];
}

export const askFolderOnMac: AskFolder = (question, signal) =>
  new Promise((resolve) => {
    // A path that wouldn't read as it is can't be judged in a window: the command shows it quoted.
    if (signal.aborted || plainLine(question.path, 1024) !== question.path) return resolve(null);
    const child = spawn("/usr/bin/osascript", folderAskArgs(question), {
      stdio: ["ignore", "pipe", "ignore"],
      signal,
    });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    const ended = child as unknown as EventEmitter;
    ended.once("error", () => resolve(null));
    ended.once("close", () => {
      const answer = out.trim();
      resolve(answer === "granted" || answer === "denied" ? answer : null);
    });
  });
