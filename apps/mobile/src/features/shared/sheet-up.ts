import { useSyncExternalStore } from "react";

/** A picker or an action menu is up (`PickerHost`): what moves under it (a call's faces and skies) can hold still. */
let up = false;
const listeners = new Set<() => void>();

export const sheetUpNow = () => up;

export function setSheetUp(next: boolean) {
  if (up === next) return;
  up = next;
  for (const cb of listeners) cb();
}

export function onSheetUp(cb: () => void) {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

export const usePickerShown = () => useSyncExternalStore(onSheetUp, sheetUpNow);
