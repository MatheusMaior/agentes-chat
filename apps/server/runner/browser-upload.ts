import { isObject } from "@agenteschat/adapters/machine-protocol";
import type { StreamSocket } from "./browser";
import { type Cdp, openCdp } from "./browser-layout";
import { frameIds } from "./browser-traffic";

/**
 * A file given to a page whose button opens the system's file picker, with no file field an upload could name (many
 * sites make the field at the click and never put it on the page). DevTools holds the picker back and names the field
 * that asked for it, in the page or in a frame of another site.
 */

/** How long the picker may take to open after the click. */
const PICKER_MS = 5_000;

/** A press can't be taken back (a "Publish" publishes), so an upload never gives one that sends a form. */
const SENDS_FORM =
  "That button sends the page's form, so it wasn't pressed. Read the page and aim at the file field, or at the button that asks for the file.";

/**
 * Whether the pointer is over a button that sends a form, in the frame this runs in, whatever the button is called: one
 * that says `type=submit` (a web component's too), a picture button, or a button in a form with no type of its own,
 * which sends it as well. `:hover` holds everything under the pointer, so an icon or a word inside the button tells too.
 */
const OVER_SUBMIT = `(() => {
  const under = (root) =>
    [...root.querySelectorAll(":hover")].flatMap((e) => (e.shadowRoot ? [e, ...under(e.shadowRoot)] : [e]));
  return under(document).some((e) => {
    const says = (e.getAttribute("type") || "").toLowerCase();
    return says === "submit" || (e.localName === "input" && says === "image") ||
      (e.localName === "button" && e.type === "submit" && !!e.form);
  });
})()`;

export interface PickerUpload {
  /** The agent's tab (`ws://127.0.0.1:<port>/devtools/page/<id>`). */
  wsUrl: string;
  connect: (url: string) => StreamSocket;
  /** Absolute paths. */
  files: string[];
  /** Moves the pointer onto the button, then presses it, once the picker is held back; false when it couldn't. */
  point: (command: "hover" | "click") => Promise<boolean>;
  signal: AbortSignal;
  /** Tests: `PICKER_MS`. */
  pickerMs?: number;
}

/**
 * Whether the files went to a field that the click asked files for. Throws when the page can't be reached, and before
 * the press when the button sends a form (`SENDS_FORM`).
 */
export async function uploadToPicker(o: PickerUpload): Promise<boolean> {
  let cdp: Cdp | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    cdp = await openCdp(o.wsUrl, o.connect, o.signal);
    const link = cdp;
    const frames: Promise<void>[] = [];
    const sessions: string[] = [];
    // A frame of another site is a target of its own, and may hold others.
    const holdPicker = async (sessionId?: string) => {
      await link.call("Page.enable", {}, sessionId);
      await link.call("Page.setInterceptFileChooserDialog", { enabled: true }, sessionId);
      const autoAttach = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true };
      await link.call("Target.setAutoAttach", autoAttach, sessionId);
    };
    const opened = new Promise<{ backendNodeId: number; sessionId: string }>((resolve) => {
      link.on((method, params, sessionId) => {
        if (method === "Target.attachedToTarget" && typeof params.sessionId === "string") {
          // A worker has no page, and a frame can go away meanwhile.
          frames.push(holdPicker(params.sessionId).catch(() => undefined));
          sessions.push(params.sessionId);
        }
        // Without a field (`showOpenFilePicker`) there is nothing to give the files to.
        if (method === "Page.fileChooserOpened" && typeof params.backendNodeId === "number") {
          resolve({ backendNodeId: params.backendNodeId, sessionId });
        }
      });
    });
    await holdPicker();
    for (const frame of frames) await frame;
    if (!(await o.point("hover"))) return false;
    const overSubmit = async (sessionId?: string) => {
      const { frameTree } = await link.call("Page.getFrameTree", {}, sessionId);
      for (const frameId of frameIds(frameTree)) {
        // The page's own scripts can't change what is read in a world of ours.
        const world = await link.call("Page.createIsolatedWorld", { frameId, worldName: "agentes-upload" }, sessionId);
        const look = { expression: OVER_SUBMIT, contextId: world.executionContextId, returnByValue: true };
        const { result } = await link.call("Runtime.evaluate", look, sessionId);
        if (isObject(result) && result.value === true) return true;
      }
      return false;
    };
    const inFrames = sessions.map((id) => overSubmit(id).catch(() => false));
    if ((await Promise.all([overSubmit(), ...inFrames])).includes(true)) throw new Error(SENDS_FORM);
    if (!(await o.point("click"))) return false;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), o.pickerMs ?? PICKER_MS);
      o.signal.addEventListener("abort", () => resolve(null), { once: true });
    });
    const field = await Promise.race([opened, late]);
    if (!field) return false;
    await link.call(
      "DOM.setFileInputFiles",
      { files: o.files, backendNodeId: field.backendNodeId },
      field.sessionId || undefined,
    );
    return true;
  } finally {
    clearTimeout(timer);
    // Chrome opens its own pickers again once the socket that held them closes.
    cdp?.close();
  }
}
