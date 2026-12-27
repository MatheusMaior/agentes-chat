import { and, type Executor, eq, schema, sql } from "@agenteschat/db";
import { isLiveArtifactKind, type LiveArtifactKind } from "../artifacts";

const { artifacts, artifactVersions } = schema;

/**
 * Files the apps show in the viewer with a conversation beside them (ADR 0208): a picture, a video or a PDF, told by
 * the type of the version shown, and a page (an HTML file, or an agent's page, ADR 0019). Comments there point at a
 * place in them: an area or a point of the picture, a moment of the video, a page of the PDF, an element of the page.
 */
export type MediaKind = "image" | "video" | "pdf" | "page";
export const MEDIA_KINDS: readonly MediaKind[] = ["image", "video", "pdf", "page"];
export const isMediaKind = (kind: string): kind is MediaKind => (MEDIA_KINDS as readonly string[]).includes(kind);

/** What a file's conversation is about: a live file's kind, or what an uploaded file is (`MediaKind`). */
export type TalkKind = LiveArtifactKind | MediaKind;
export const isTalkKind = (kind: string): kind is TalkKind => isLiveArtifactKind(kind) || isMediaKind(kind);

/**
 * The types with comments (the client's `mediaKindOfType`): the same list, or a message's talk would be its thread on
 * one side and the file's comments on the other. Another type the apps show stays out of both: a message that carried
 * one before would lose its thread.
 */
const MEDIA_TYPES: Record<string, MediaKind> = {
  "image/png": "image",
  "image/jpeg": "image",
  "image/gif": "image",
  "image/webp": "image",
  "video/mp4": "video",
  "video/webm": "video",
  "video/quicktime": "video",
  "application/pdf": "pdf",
  "text/html": "page",
};

/** A content type as a `MediaKind` (parameters and case ignored), or null for anything else. */
export function mediaOfType(contentType: string | null | undefined): MediaKind | null {
  const type = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return MEDIA_TYPES[type] ?? null;
}

/**
 * SQL: the file `fileId` is a picture, a video, a PDF or a page (`mediaKindOf`) and not in the trash: the one file of a
 * message whose talk is its comments (ADR 0199, addendum of 2026-12-14).
 */
export const isMediaFileSql = (fileId: string) =>
  sql<boolean>`exists (select 1 from ${artifacts} fa where fa.id = ${fileId}::uuid and fa.deleted_at is null
    and (fa.kind = 'html' or (fa.kind = 'file' and exists (select 1 from ${artifactVersions} fv
      where fv.artifact_id = fa.id and fv.version = fa.current_version
        and lower(trim(split_part(fv.content_type, ';', 1))) in (${sql.join(
          Object.keys(MEDIA_TYPES).map((t) => sql`${t}`),
          sql`, `,
        )})))))`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The one file a message carries (`meta.artifacts`), when it carries just that one and it wasn't removed: its id. */
export function oneFileOf(meta: Record<string, unknown> | null | undefined): string | null {
  const refs: unknown[] = Array.isArray(meta?.artifacts) ? meta.artifacts : [];
  const ids = new Set(refs.map((r) => (r as { id?: unknown } | null)?.id));
  const [id] = ids;
  if (ids.size !== 1 || typeof id !== "string" || !UUID.test(id)) return null;
  return refs.some((r) => (r as { deleted?: unknown }).deleted === true) ? null : id;
}

/** A file's `MediaKind` by its artifact kind and, for an upload, its type: an agent's page is a page. */
export function mediaOfFile(kind: string, contentType: string | null | undefined): MediaKind | null {
  if (kind === "html") return "page";
  return kind === "file" ? mediaOfType(contentType) : null;
}

/** A file's `MediaKind`: an agent's page, or an upload by the type of its current version; null for anything else. */
export async function mediaKindOf(
  db: Executor,
  file: { id: string; kind: string; currentVersion: number },
): Promise<MediaKind | null> {
  if (file.kind === "html") return "page";
  if (file.kind !== "file") return null;
  const [v] = await db
    .select({ contentType: artifactVersions.contentType })
    .from(artifactVersions)
    .where(and(eq(artifactVersions.artifactId, file.id), eq(artifactVersions.version, file.currentVersion)));
  return mediaOfType(v?.contentType);
}

/** What a file's conversation is about (`TalkKind`), or null for a file that has none. */
export async function talkKindOf(
  db: Executor,
  file: { id: string; kind: string; currentVersion: number },
): Promise<TalkKind | null> {
  if (isLiveArtifactKind(file.kind)) return file.kind;
  return mediaKindOf(db, file);
}
