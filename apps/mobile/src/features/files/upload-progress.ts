import { byPercent } from "@agenteschat/client/lib/files";
import { useSyncExternalStore } from "react";
import type { LocalFile } from "./local-files";

/**
 * How much of my files on their way up has gone (0 to 1, by the file's place on the phone), and the Cancel of a
 * message that waits for them. Kept in memory: an upload is never longer than the app's life.
 */
const shares = new Map<string, number>();
const stops = new Map<string, AbortController>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const heard of listeners) heard();
};

/** The progress of one file's upload, once per whole percent; `done` forgets it. */
export function followUpload(uri: string): { onProgress: (share: number) => void; done: () => void } {
  return {
    onProgress: byPercent((share) => {
      shares.set(uri, share);
      changed();
    }),
    done: () => {
      if (shares.delete(uri)) changed();
    },
  };
}

type Sent = Pick<LocalFile, "uri" | "size" | "ref">;

/** The share of a message's files that went, each by its size; null until one says how much. */
export function sharesOf(files: readonly Sent[], shareOf: (uri: string) => number | undefined): number | null {
  if (!files.some((f) => shareOf(f.uri) !== undefined)) return null;
  const total = files.reduce((sum, f) => sum + (f.size ?? 0), 0);
  if (total === 0) return null;
  return files.reduce((sum, f) => sum + (f.size ?? 0) * (f.ref ? 1 : (shareOf(f.uri) ?? 0)), 0) / total;
}

const subscribe = (heard: () => void) => {
  listeners.add(heard);
  return () => {
    listeners.delete(heard);
  };
};

/** `sharesOf` as it moves, in whole percents (the same number draws nothing again). */
export function useUploadPercent(files: readonly Sent[]): number | null {
  const now = () => {
    const share = sharesOf(files, (uri) => shares.get(uri));
    return share === null ? null : Math.floor(share * 100);
  };
  return useSyncExternalStore(subscribe, now, now);
}

/** A message's files start up: what stops them, until `uploadEnded`. */
export function uploadStarts(clientId: string): AbortSignal {
  const stop = new AbortController();
  stops.set(clientId, stop);
  return stop.signal;
}
export const uploadEnded = (clientId: string) => void stops.delete(clientId);
export const canCancelUpload = (clientId: string | null | undefined) => Boolean(clientId && stops.has(clientId));
export const cancelUpload = (clientId: string) => stops.get(clientId)?.abort();
