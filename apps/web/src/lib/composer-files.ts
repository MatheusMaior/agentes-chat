import type { ArtifactRef } from "@agenteschat/client";
import { createDraftFiles } from "@agenteschat/client/lib/draft-files";
import type { IconName } from "@agenteschat/ui";
import { objectUrls } from "./object-urls";

/** A file picked for the next message or comment: uploading, uploaded (with its Drive ref) or failed. */
export interface PendingFile {
  key: string;
  name: string;
  icon: IconName;
  size: number;
  /** An image's local thumbnail (an object URL, revoked when the file leaves the box). */
  preview?: string;
  /** A video or a PDF as a local object URL, for its still or its first page on the card (revoked like `preview`). */
  media?: { kind: "video" | "pdf"; url: string };
  status: "uploading" | "done" | "failed";
  /** The share sent so far, 0 to 1, once the upload reports it. */
  progress?: number;
  ref?: ArtifactRef;
  /** Its conversation's draft has it (not where the browser refuses to store): a reload brings it back. */
  kept?: boolean;
  /** The file itself until it is uploaded, to send it again after a failure. */
  file?: File;
}

/**
 * The files of each composer (`useComposerFiles`): a conversation's wait here, as its unsent text does. The uploaded
 * ones are also in its draft (`writeComposerDraftFiles`), which a reload reads.
 */
export const boxes = createDraftFiles<PendingFile>();

/** What is on its way, by its key: a file taken out of its box stops going up. */
export const sending = new Map<string, AbortController>();

/** Thumbnails and the files behind stills and first pages are object URLs: freed when a file leaves its box. */
export function freeLooks(f: PendingFile) {
  for (const url of [f.preview, f.media?.url]) if (url) objectUrls.revoke(url);
}

/** The file drawn as its paper, its object URLs freed. */
export function withoutLooks(f: PendingFile): PendingFile {
  freeLooks(f);
  return { ...f, preview: undefined, media: undefined };
}

/** Every conversation's files, let go: what was going up stops. */
export function forgetComposerFiles() {
  for (const stop of sending.values()) stop.abort();
  for (const f of boxes.clear()) freeLooks(f);
}
