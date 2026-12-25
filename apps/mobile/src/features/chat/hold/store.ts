import type { SkImage } from "@shopify/react-native-skia";
import {
  type ComponentRef,
  createContext,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { View } from "react-native";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import type { FileRef } from "../../files/logic";
import type { Directory } from "../../shared/hooks";
import type { MessageActionsContext } from "../sheets";
import type { HoldBox, HoldEdge, HoldLift, HoldList, HoldPress, HoldTarget } from "./logic";

/** A native view, as its ref holds it. */
export type NativeView = ComponentRef<typeof View>;

/** The album a held message carries: its pictures and videos, and its screen (or the lightbox) to see them all. */
export interface HeldAlbum {
  files: readonly FileRef[];
  open: () => void;
}

/** A message held: the menu over every screen shows it lifted until a choice, a tap outside or Back. */
export interface Held {
  /** A new one each hold. */
  id: number;
  host: number;
  /** The row that lifted it: gone from the screen, the menu goes too (`dropHold`). */
  owner: object;
  context: MessageActionsContext;
  /** The row as it was drawn, in the window. */
  frame: HoldBox;
  /** The row's picture, the very pixels it drew; null when it is too tall to lift whole (`preview` shows instead). */
  image: SkImage | null;
  /** How the row is under the finger, pressed in, in the window: the lifted copy starts there. Null: at rest. */
  press: HoldPress | null;
  /** Who wrote it and its first words, for a message too tall to lift whole. */
  preview: { name: string; words: string } | null;
  /** What of the row is lifted, and where across the reactions and the menu line up, in the window. */
  lift: HoldLift;
  /** Where the row goes under the conversation's bar: the line that names who speaks stays under it (null: no bar). */
  edge: HoldEdge | null;
  mine: boolean;
  album: HeldAlbum | null;
  meId: string | null;
  dir: Pick<Directory, "nameOf">;
  /** The row's own copy: 0 while the lifted one stands for it, 1 at rest. */
  row: SharedValue<number>;
  /** Where the row is now (the keyboard going down moves it): the lifted one lands there. */
  measure: () => Promise<HoldBox | null>;
  /** How far from its end its list stands, while it holds that (`restOf`). */
  toEnd: HoldList["toEnd"];
  /** Whether a reaction's pill is under the message, and where, in the window: a picked one flies there. */
  hasPill: (reaction: string) => boolean;
  pillOf: (reaction: string) => Promise<HoldBox | null>;
}

/** A reaction picked from a held message, on its way to its pill (`ReactionFlight`), in the host's coordinates. */
export interface Flight {
  id: number;
  host: number;
  messageId: string;
  reaction: string;
  emoji: string;
  /** Someone's pill already stood there: it keeps its own emoji as this one comes. */
  joins: boolean;
  /** The middle of the emoji it leaves from and its size then, and where its pill will likely be. */
  from: { x: number; y: number; scale: number };
  guess: { x: number; y: number };
  /** Where its pill is, once drawn. */
  find: () => Promise<HoldBox | null>;
  landed: boolean;
}

/**
 * The finger that lifted the message, while it stays down: in the window's coordinates, where it started, and whether
 * it moved past the dead zone since (`movedPast`). Written by the held row's gesture on the UI thread.
 */
export const holdFinger = makeMutable({ x: 0, y: 0, startX: 0, startY: 0, down: false, moved: false });
/**
 * The touch that may still press a message in, by when it began (0: none, it left, moved or lifted the message), and
 * the wait until it does. One at a time, for every row.
 */
export const pressTurn = makeMutable(0);
export const pressRest = makeMutable(0);
/** How small the message under the finger goes, and how far it moves for the finger's point to stay where it is. */
export const pressTo = makeMutable({ scale: 1, x: 0, y: 0 });
/** The open menu whose message may still leave its row, by its id (0: none, or it is closing). */
export const holdTurn = makeMutable(0);
/** How far in the open menu is, 0 to 1: the app's screens under it blur with it on Android (`HoldBehind`). */
export const holdIn = makeMutable(0);
/** The open menu's reactions and rows, in the window's coordinates. */
export const holdTargets = makeMutable<HoldTarget[]>([]);
/** What the finger is over now (a reaction's emoji or an action's key), lit in the menu. */
export const holdHover = makeMutable<string | null>(null);

const hosts: number[] = [];
let hostIds = 0;
let held: Held | null = null;
let flight: Flight | null = null;
let ids = 0;
/** The open menu's pick, for the finger lifted over one of its rows. */
let picker: ((key: string) => void) | null = null;
const listeners = new Set<() => void>();
const say = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** A place the menu shows in, as long as it is mounted: the last one mounted (a sheet that shows messages) is in front. */
export function useHoldHost(): number {
  const [id] = useState(() => ++hostIds);
  useEffect(() => {
    hosts.push(id);
    return () => {
      const at = hosts.lastIndexOf(id);
      if (at >= 0) hosts.splice(at, 1);
      // Its place went with a message held in it: the row is shown again, nothing is left to close it.
      if (held?.host === id) clear();
    };
  }, [id]);
  return id;
}

/** Lifts a message in the menu in front. False when none is mounted or one is already open. */
export function openHold(input: Omit<Held, "id" | "host">): boolean {
  const host = hosts[hosts.length - 1];
  if (host === undefined || held) return false;
  held = { ...input, id: ++ids, host };
  holdTurn.value = held.id;
  say();
  return true;
}

function clear() {
  if (held) held.row.value = 1;
  held = null;
  picker = null;
  holdTurn.value = 0;
  holdIn.value = 0;
  holdTargets.value = [];
  holdHover.value = null;
  say();
}

/** The menu is gone from the screen: the row shows again. */
export function endHold(id: number) {
  if (held?.id === id) clear();
}

/** The row that lifted the open menu left the screen (its conversation closed): the menu goes with it. */
export function dropHold(owner: object) {
  if (held?.owner === owner) clear();
}

export function useHeld(): Held | null {
  return useSyncExternalStore(subscribe, () => held);
}

/** `value` as it was when a message was lifted, until its menu is gone: what would move the rows while it lands waits. */
export function useStillWhileHeld<T>(value: T): T {
  const kept = useRef(value);
  const now = useSyncExternalStore(subscribe, () => (held ? kept.current : value));
  useLayoutEffect(() => {
    kept.current = now;
  }, [now]);
  return now;
}

/** Sends a picked reaction to its pill: a second one picked meanwhile takes the first one's place. */
export function flyReaction(input: Omit<Flight, "id" | "landed">) {
  flight = { ...input, id: ++ids, landed: false };
  say();
}

/** On its pill, which shows its own emoji again; its pixels are still leaving. */
export function landFlight(id: number) {
  if (flight?.id !== id) return;
  flight = { ...flight, landed: true };
  say();
}

export function endFlight(id: number) {
  if (flight?.id !== id) return;
  flight = null;
  say();
}

export function useFlight(): Flight | null {
  return useSyncExternalStore(subscribe, () => flight);
}

/** Whether a pill's own emoji is still in the air, or one just landed on it; null: neither. */
export function useFlightTo(messageId: string, reaction: string): "air" | "landed" | null {
  return useSyncExternalStore(subscribe, () => {
    if (flight?.messageId !== messageId || flight.reaction !== reaction) return null;
    return flight.landed ? "landed" : flight.joins ? null : "air";
  });
}

/** The open menu hears the finger lifted over one of its rows (`pickHeld`). */
export function setHoldPicker(pick: ((key: string) => void) | null) {
  picker = pick;
}

/** The finger lifted over a reaction or a row of the open menu. */
export function pickHeld(key: string) {
  picker?.(key);
}

/**
 * What a held row's parts tell its hold: its bubble and its files (where the menu lines up), the line that names who
 * speaks on a page (`PageHead`), its album, how much of its top is the empty gap above it, whether its words stand on
 * the page itself, no bubble behind them, and its reactions' pills by reaction.
 */
export interface HoldParts {
  bubble: RefObject<NativeView | null>;
  files: RefObject<NativeView | null>;
  head: RefObject<NativeView | null>;
  album: { current: HeldAlbum | null };
  top: { current: number };
  bare: { current: boolean };
  pills: { current: Map<string, NativeView> };
}

export const HoldPartsContext = createContext<HoldParts | null>(null);

/** The held row's parts, for its bubble and its files to say where they are and what they hold. */
export const useHoldParts = () => useContext(HoldPartsContext);
