import { ALL_IN, type PackageChoice } from "@agenteschat/client/lib/package-choices";
import { useCallback, useSyncExternalStore } from "react";

/**
 * What the sender chose in a package's review (ADR 0301, addendum of 2026-12-17), by its card's message, while the app
 * runs: the card and the review's sheets are drawn apart (a sheet's content is set once when it opens), so they read
 * and write the same choices here. Everything starts in, as the package came.
 */
const choices = new Map<string, PackageChoice>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const packageChoiceOf = (messageId: string) => choices.get(messageId) ?? ALL_IN;

/** A change from the choices as they are now: two keystrokes before a redraw both count. */
type Change = PackageChoice | ((was: PackageChoice) => PackageChoice);

export function setPackageChoice(messageId: string, change: Change) {
  choices.set(messageId, typeof change === "function" ? change(packageChoiceOf(messageId)) : change);
  for (const listener of listeners) listener();
}

/** The choices of one card's package, and the way to change them. */
export function usePackageChoice(messageId: string) {
  const choice = useSyncExternalStore(subscribe, () => packageChoiceOf(messageId));
  const set = useCallback((change: Change) => setPackageChoice(messageId, change), [messageId]);
  return [choice, set] as const;
}
