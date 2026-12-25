import { useSyncExternalStore } from "react";

/**
 * The rows waiting open on their keys (the iPhone's: Android's never wait), each by what closes it. As in the system's
 * lists, the next touch closes them and does nothing else: another row pressed (`RowPressable`) or swiped, the list
 * scrolled, the screen pulled (`features/menu`).
 */
type Close = () => void;
const waiting = new Set<Close>();
const listeners = new Set<() => void>();

/** A row now waits open, or no longer does (closing, or leaving the list). */
export function noteWaitingRow(close: Close, waits: boolean): void {
  if (waiting.has(close) === waits) return;
  if (waits) waiting.add(close);
  else waiting.delete(close);
  for (const listener of listeners) listener();
}

/** Closes every row waiting open but this one. Whether there was any. */
export function closeWaitingRows(but?: Close): boolean {
  let any = false;
  for (const close of [...waiting])
    if (close !== but) {
      any = true;
      close();
    }
  return any;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const anyWaiting = () => waiting.size > 0;

/** Whether any row waits open on its keys. */
export const useRowWaitingOpen = (): boolean => useSyncExternalStore(subscribe, anyWaiting, anyWaiting);
