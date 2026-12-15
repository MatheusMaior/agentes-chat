import type { ArtifactRef } from "@agenteschat/client";
import { MAX_PREVIEW_BYTES, previewKind, previewKindOfName } from "@agenteschat/client/lib/files";

/** A folded item can join the viewer before any card has read its details. Videos stream at any size. */
export function albumKind(ref: ArtifactRef) {
  if (ref.deleted) return null;
  const kind = ref.contentType ? previewKind(ref.contentType) : previewKindOfName(ref.name || ref.title || "");
  if (kind === "video") return kind;
  return kind === "image" && (ref.size === undefined || ref.size <= MAX_PREVIEW_BYTES) ? kind : null;
}

export const albumMedia = (ref: ArtifactRef) => albumKind(ref) !== null;

/** A standalone video keeps its inline player. A document batch keeps the message above the files. */
export const hasMediaCaption = (refs: readonly ArtifactRef[]) =>
  refs.length === 1 ? Boolean(refs[0] && albumKind(refs[0]) === "image") : refs.length > 1 && refs.every(albumMedia);
