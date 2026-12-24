/**
 * A conversation's screen on the made-up workspace, with its socket: what a person writes, what the server tells it
 * live, and what its list shows. A file that imports it follows `render.tsx`'s rules.
 */
import type { ActiveRun, ApiClient, ChannelEvent, Message, UserEvent } from "@agenteschat/client";
import { type ReactNode, useState } from "react";
import { act } from "../../../packages/ui/node_modules/@testing-library/react";
import { FakeSocket } from "../../web/test/fake-socket";
import { audio, flickDown as flick, given, goTo, longPresses, now, pans, styleOf } from "./native";
import { ADA_ID, ENG_ID, ORG_ID, on, phone, press, pressable, seedState, settle, show, type } from "./render";

const { ChatScreen } = await import("../src/features/chat/ChatScreen");
const { RealtimeProvider } = await import("../src/providers/realtime");

class PhoneSocket extends FakeSocket {
  constructor(
    url: string,
    _protocols: unknown,
    readonly options: { headers: Record<string, string> },
  ) {
    super(url);
    sockets.push(this);
  }
}
/** The sockets the app opened, the latest last. */
export const sockets: PhoneSocket[] = [];
globalThis.WebSocket = PhoneSocket as unknown as typeof WebSocket;

/** Lets `ms` go by and the screen draw what came of it. */
export async function pass(ms = 60) {
  await act(() => new Promise((r) => setTimeout(r, ms)));
  await settle();
}

/** The socket the app opened last. */
function socket() {
  const last = sockets.at(-1);
  if (!last) throw new Error("the app opened no socket");
  return last;
}
/** The server's side of the open socket. */
export async function push(...frames: unknown[]) {
  await act(async () => {
    for (const frame of frames) socket().push(frame);
  });
  await pass();
}
export const live = (channelId: string, event: ChannelEvent) => push({ type: "event", channelId, event });
export const toMe = (event: UserEvent) => push({ type: "event", scope: "user", event });

/** Takes the socket the app is opening, and confirms the conversation's subscription. */
export async function connect(channelId: string) {
  await act(async () => socket().open());
  await push({ type: "ready", orgId: ORG_ID, userId: "u-walter" }, { type: "subscribed", channelId });
}

/** Sets the phone up as the conversation is about to be drawn. */
export function Before({ set }: { set: () => void }) {
  useState(set);
  return null;
}

/** `over`: what the app keeps over every screen. */
type Options = NonNullable<Parameters<typeof show>[1]> &
  Partial<Parameters<typeof ChatScreen>[0]> & { over?: ReactNode };

/** Opens a conversation (#eng), its list shown and its socket connected. */
export async function openChat({ state, server, params, seed, over, channelId = ENG_ID, ...props }: Options = {}) {
  sockets.length = 0;
  const drawn = await show(
    <RealtimeProvider>
      <ChatScreen channelId={channelId} {...props} />
      {over}
    </RealtimeProvider>,
    { state: state ?? seedState(), ...(server ? { server } : {}), ...(params ? { params } : {}), seed: seed ?? true },
  );
  await pass();
  // Behind another app it opens no socket.
  if (now.app === "active") await connect(channelId);
  // What an earlier test left written there, as the app keeps it.
  if (on().queryByLabelText(FIELD, { selector: "textarea" }) && draft()) await type(FIELD, "");
  return drawn;
}

/** The app goes behind another one or comes back, another screen covers this one, or the keyboard moves. */
export async function moveTo(next: Parameters<typeof goTo>[0]) {
  await act(async () => goTo(next));
  await pass();
}

const FIELD = /^(Message|Reply)/;
/** Writes in the field and presses Send. */
export async function say(text: string) {
  await type(FIELD, text);
  await press("Send");
  await pass();
}
/** Writes in the field and holds Send for as long as its ring takes. */
export async function sayHeld(text: string) {
  await type(FIELD, text);
  const hold = longPresses.get(pressable("Send")?.closest("[data-gesture]") as Element)?.find(isOn);
  if (!hold) throw new Error("holding Send does nothing here");
  await act(async () => hold.onActivate({}));
  await pass();
}
export const draft = () => on().getByLabelText<HTMLTextAreaElement>(FIELD, { selector: "textarea" }).value;

let count = 0;
/** A message of #eng, a minute after the one made before it. */
export function message(over: Partial<Message> = {}): Message {
  count++;
  return {
    id: `m-made-${count}`,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "person", id: "u-joao" },
    body: `Message ${count}`,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(Date.UTC(2026, 9, 14, 14, count)).toISOString(),
    ...over,
  };
}

/** Ada's run, started by the conversation's first message. */
export const running = (channelId: string, over: Partial<ActiveRun> = {}): ActiveRun => ({
  runId: "r-9",
  agentId: ADA_ID,
  channelId,
  threadId: null,
  status: "running",
  triggerMessageId: `m-${channelId}`,
  createdAt: new Date().toISOString(),
  ...over,
});

/** Closes the sheet on top with a flick down. */
export async function flickDown() {
  await act(async () => flick());
  await pass();
}

/** The phone laid this part out, at this size. */
export function layOut(el: Element, size: { width?: number; height?: number }) {
  const { onLayout } = given.get(el) ?? {};
  if (!onLayout) throw new Error(`nothing asks for the size of "${el.textContent}"`);
  onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 0, height: 0, ...size } } });
}

/** This part and what holds it, up to the screen. */
export function* above(el: Element) {
  for (let at: Element | null = el; at; at = at.parentElement) yield at;
}

/**
 * Lays this part out as the phone does when it is `whole` tall: a text reads no taller than the room around it gives it.
 * Gives the height it is drawn at.
 */
export function settleAt(el: Element, whole: number) {
  for (let i = 0; i < 4; i++) act(() => layOut(el, { width: 300, height: Math.min(whole, roomOf(el)) }));
  return Math.min(whole, roomOf(el));
}
/** The height a cap over this part leaves it. */
export function roomOf(el: Element) {
  const caps = [...above(el.parentElement as Element)].slice(0, 6).map((at) => styleOf(at));
  return Math.min(
    ...caps.flatMap(({ height, maxHeight }) => [height, maxHeight]).filter((n) => typeof n === "number"),
    Infinity,
  );
}

/** The pans on this part and on what holds it, the innermost first. */
export function pansOf(el: Element) {
  const found = [];
  for (let at = el.closest("[data-gesture]"); at; at = at.parentElement?.closest("[data-gesture]") ?? null)
    found.push(...(pans.get(at) ?? []));
  return found;
}
/** The app has the gesture on (`enabled`, a value or one of the UI thread's). */
const isOn = ({ enabled }: ReturnType<typeof pansOf>[number]) => (enabled?.get ? enabled.get() : enabled) !== false;

type Range = number | [number, number] | undefined;
/** How far along a drag of `by` points its range is left: 0 at the start, never past 1. */
const leaves = (range: Range, by: number) => {
  const [low, high] = Array.isArray(range) ? range : [-Infinity, range ?? Infinity];
  const at = by < 0 ? low / by : by > 0 ? high / by : Infinity;
  return at <= 1 ? at : Infinity;
};
/**
 * A finger dragged from this part in a straight line, as the phone decides whose it is: of the pans under it that are
 * on, the first past its own start with none of its limits crossed before. Null: nobody took it, the list scrolls.
 * `lift` lets go. `held`: it rested on the part first, and the part's own hold took it.
 */
export async function drag(el: Element, x: number, y = 0, { held = false } = {}) {
  const [first] = pansOf(el)
    .filter((pan) => isOn(pan) && !pan.activateAfterLongPress)
    .filter((pan) => !(held && pan.requireToFail?.pan.activateAfterLongPress))
    .map((pan) => ({
      pan,
      starts: Math.min(leaves(pan.activeOffsetX, x), leaves(pan.activeOffsetY, y)),
      fails: Math.min(leaves(pan.failOffsetX, x), leaves(pan.failOffsetY, y)),
    }))
    .filter(({ starts, fails }) => starts < fails)
    .sort((a, b) => a.starts - b.starts);
  if (!first) return null;
  const { pan } = first;
  const at = { x, y, translationX: x, translationY: y, velocityX: 0, velocityY: 0 };
  await act(async () => {
    pan.onActivate?.(at);
    pan.onUpdate?.(at);
  });
  return {
    pan,
    lift: async () => {
      await act(async () => pan.onDeactivate?.(at));
      await pass();
    },
  };
}

/** Opens a conversation where voice messages work, on a phone whose microphone is allowed. */
export async function withVoice({ over, state = seedState(), ...options }: Options = {}) {
  state.media = { ...state.media, voiceAvailable: true };
  const allow = () => {
    audio.allowed = true;
  };
  return openChat({
    ...options,
    state,
    over: (
      <>
        <Before set={allow} />
        {over}
      </>
    ),
  });
}

/** The pan of the microphone. */
function mic() {
  const pan = pansOf(on().getByRole("button", { name: "Hold to record" })).find(isOn);
  if (!pan) throw new Error("holding the microphone does nothing here");
  return pan;
}
const finger = { x: 0, y: 0, translationX: 0, translationY: 0, velocityX: 0, velocityY: 0 };
/** The finger lands on the microphone: `lift` before it held long enough to record. */
export async function touchMic() {
  await act(async () => mic().onBegin(finger));
  await pass();
  return {
    lift: async () => {
      await act(async () => mic().onFinalize(finger));
      await pass();
    },
  };
}
/** The finger on it long enough to record; `letGo` sends the take, `lockTake` leaves it recording. */
export async function record() {
  await touchMic();
  await act(async () => mic().onActivate(finger));
  await pass(200);
}
/** The hold reached its time, and nothing else yet: the recorder is still to start. */
export const holdMic = () => act(() => void mic().onActivate(finger));
export async function letGo() {
  await act(async () => {
    mic().onDeactivate(finger);
    mic().onFinalize(finger);
  });
  await pass();
}
export async function lockTake() {
  await act(async () => mic().onUpdate({ ...finger, translationY: -200 }));
  await pass();
}
/** Picks files with the "+": they wait above the field. */
export async function attach(...names: string[]) {
  phone.picks = names.map((name) => ({ uri: `cache/${name}`, name, size: 10 }));
  await press("Attach and more");
  await pass();
  await press("File");
  await pass();
}

/** The files going up, each until the test says it is `up` or how it `failed`. */
export function holdUploads(api: ApiClient) {
  const going: { name: string; up: () => Promise<void>; failed: (error: Error) => Promise<void> }[] = [];
  const drive = api.artifacts;
  const upload = drive.upload.bind(drive);
  drive.upload = (org, file, place) =>
    new Promise((done, failed) =>
      going.push({
        name: file.name,
        up: () => act(async () => done(await upload(org, new File(["x"], file.name), place))),
        failed: (error) => act(async () => failed(error)),
      }),
    );
  return going;
}
/** The voice messages the phone uploads, each answered with `status` (and the server's `code`). */
export function voiceUploads(status = 200, code = "") {
  const sent: Record<string, FormDataEntryValue>[] = [];
  globalThis.fetch = Object.assign(
    async (_to: unknown, init?: RequestInit) => {
      sent.push(Object.fromEntries(init?.body as FormData));
      return Response.json(code ? { error: { code, message: code } } : {}, { status });
    },
    { preconnect: () => {} },
  );
  return sent;
}
