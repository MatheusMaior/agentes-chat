import type { SkImage } from "@shopify/react-native-skia";
import {
  type ComponentRef,
  createContext,
  type RefObject,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { View } from "react-native";
import { makeMutable } from "react-native-reanimated";
import type { FileRef } from "../../files/logic";
import type { Directory } from "../../shared/hooks";
import type { MessageActionsContext } from "../sheets";
import type { HoldBox, HoldTarget } from "./logic";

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
  /** Who wrote it and its first words, for a message too tall to lift whole. */
  preview: { name: string; words: string } | null;
  /** Where its bubble and its files start and end across, in the window. */
  anchor: { left: number; right: number };
  /** The row's start left out of the lifted picture (the face beside someone's bubble). */
  crop: number;
  /** The row's top left out of it: the gap above it, empty. */
  top: number;
  mine: boolean;
  album: HeldAlbum | null;
  meId: string | null;
  dir: Pick<Directory, "nameOf">;
  /** The row's own copy goes as the lifted one is drawn, and comes back as the lifted one lands. */
  hide: () => void;
  restore: () => void;
  /** Where the row is now (the keyboard going down moves it): the lifted one lands there. */
  measure: () => Promise<HoldBox | null>;
}

/**
 * The finger that lifted the message, while it stays down: in the window's coordinates, where it started, and whether
 * it moved past the dead zone since (`movedPast`). Written by the held row's gesture on the UI thread.
 */
export const holdFinger = makeMutable({ x: 0, y: 0, startX: 0, startY: 0, down: false, moved: false });
/** The open menu's reactions and rows, in the window's coordinates. */
export const holdTargets = makeMutable<HoldTarget[]>([]);
/** What the finger is over now (a reaction's emoji or an action's key), lit in the menu. */
export const holdHover = makeMutable<string | null>(null);

const hosts: number[] = [];
let hostIds = 0;
let held: Held | null = null;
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
  say();
  return true;
}

function clear() {
  held?.restore();
  held = null;
  picker = null;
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

/** The open menu hears the finger lifted over one of its rows (`pickHeld`). */
export function setHoldPicker(pick: ((key: string) => void) | null) {
  picker = pick;
}

/** The finger lifted over a reaction or a row of the open menu. */
export function pickHeld(key: string) {
  picker?.(key);
}

/**
 * What a held row's parts tell its hold: its bubble and its files (where the menu lines up), its album, and how much
 * of its top is the empty gap above it.
 */
export interface HoldParts {
  bubble: RefObject<NativeView | null>;
  files: RefObject<NativeView | null>;
  album: { current: HeldAlbum | null };
  top: { current: number };
}

export const HoldPartsContext = createContext<HoldParts | null>(null);

/** The held row's parts, for its bubble and its files to say where they are and what they hold. */
export const useHoldParts = () => useContext(HoldPartsContext);
