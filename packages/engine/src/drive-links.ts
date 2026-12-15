import { and, type Database, eq, gt, isNull, or, schema, sql } from "@agenteschat/db";
import { SheetEngine, spreadsheetToData } from "@agenteschat/live";
import type { DriveLinkMinutes } from "@agenteschat/tokens/files";
import {
  type ArtifactActor,
  type ArtifactDeps,
  artifactFile,
  fileContentType,
  getArtifact,
  isLiveArtifactKind,
  liveSnapshotOf,
  publicLinkFile,
  storedArtifactFile,
} from "./artifacts";
import { recordAudit } from "./audit";
import { driveLinkToken, sha256 } from "./crypto";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import { writeCheckpoint } from "./live/checkpoints";
import { officePreview } from "./live/office";
import { docOf } from "./live/store";
import { officeFormatOf } from "./office";
import { OFFICE_LIMITS } from "./office/limits";

const { artifacts, artifactVersions, drivePublicLinks: links, drivePublicItems: items, liveDocs } = schema;
type Link = typeof links.$inferSelect;
type Agent = Extract<ArtifactActor, { type: "agent" }>;
export type PublicLinkDeps = ArtifactDeps & { secret: string; publicUrl: string };
export interface DriveLinkTarget {
  artifactId: string;
}
export const DRIVE_LINK_MAX_MINUTES = 7 * 24 * 60;
const missing = () => new NotFoundError("This link is unavailable", "drive.link_unavailable");
const person = (userId: string) => ({ type: "person" as const, userId });

/** Older servers could publish the root or a folder, even with only one item. Never infer a file from the items. */
function requireFileLink(link: Link | undefined): asserts link is Link & DriveLinkTarget {
  if (!link?.artifactId || link.folderId !== null) throw missing();
}

const active = (orgId: string) =>
  and(eq(artifacts.orgId, orgId), eq(artifacts.inDrive, true), isNull(artifacts.deletedAt));
const unexpired = () => or(isNull(links.expiresAt), gt(links.expiresAt, new Date()));

/** A manager can copy the same opaque address again. Even a file address carries no name, id or version. */
function linkView(deps: PublicLinkDeps, row: Link) {
  const token = driveLinkToken(deps.secret, row.id);
  if (sha256(token) !== row.tokenHash) return null;
  const origin = deps.publicUrl.replace(/\/$/, "");
  return {
    id: row.id,
    url: `${origin}/s/${token}`,
    viewUrl: `${origin}/api/public-drive/${token}/view`,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

const linkExpiry = (minutes: DriveLinkMinutes) => {
  if (minutes === "never") return null;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > DRIVE_LINK_MAX_MINUTES)
    throw new ValidationError("Choose between one minute and seven days");
  return new Date(Date.now() + minutes * 60_000);
};

async function inspect(deps: PublicLinkDeps, userId: string, orgId: string, target: DriveLinkTarget, agent?: Agent) {
  if (!target.artifactId || "folderId" in target) throw new ValidationError("Choose one file");
  const { db } = deps;
  const file = await publicLinkFile(deps, orgId, userId, target.artifactId, agent);
  const [doc] = isLiveArtifactKind(file.kind)
    ? await db
        .select({ head: liveDocs.headSeq })
        .from(liveDocs)
        .where(and(eq(liveDocs.orgId, orgId), eq(liveDocs.artifactId, file.id)))
    : [];
  const [existing] = await db
    .select()
    .from(links)
    .where(and(eq(links.orgId, orgId), eq(links.artifactId, file.id), isNull(links.folderId), unexpired()));
  const link = existing ? linkView(deps, existing) : null;
  const item = { artifactId: file.id, version: file.currentVersion, title: file.title, path: [] as string[] };
  const live = doc?.head ?? null;
  // Keep the digest format for pending single-file approvals and sharing controls opened before the upgrade.
  const selection = { title: file.title, live, files: [item] };
  const snapshot = sha256(JSON.stringify([orgId, target.artifactId, null, selection, link?.id, link?.expiresAt]));
  return { item, live, link, snapshot };
}

/** The signed-in sharing control or a one-off approval reviews the exact revision it would publish. */
export async function inspectDriveLink(
  deps: PublicLinkDeps,
  userId: string,
  orgId: string,
  target: DriveLinkTarget,
  agent?: Agent,
) {
  const { item, link, snapshot } = await inspect(deps, userId, orgId, target, agent);
  return { title: item.title, count: 1, link, snapshot };
}

/** A new address replaces the old one atomically, only if the reviewed version and live head still match. */
export async function createDriveLink(
  deps: PublicLinkDeps,
  userId: string,
  orgId: string,
  input: DriveLinkTarget & { minutes: DriveLinkMinutes; snapshot: string },
  agent?: Agent,
) {
  const expiresAt = linkExpiry(input.minutes);
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Database;
    const { artifactId } = input;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`public:${orgId}:${artifactId}`}))`);
    const current = { ...deps, db };
    const { item, live, snapshot } = await inspect(current, userId, orgId, input, agent);
    if (input.snapshot !== snapshot)
      throw new ConflictError("The file or its link changed. Review it again.", "drive.link_changed");
    if (live !== null) {
      const [locked] = await tx
        .select({ head: liveDocs.headSeq })
        .from(liveDocs)
        .where(and(eq(liveDocs.orgId, orgId), eq(liveDocs.artifactId, artifactId)))
        .for("update");
      if (locked?.head !== live) throw new ConflictError("File changed", "drive.link_changed");
      item.version = (await writeCheckpoint(current, orgId, artifactId)) ?? item.version;
    }
    await tx.delete(links).where(and(eq(links.orgId, orgId), eq(links.artifactId, artifactId)));
    const id = crypto.randomUUID();
    const token = driveLinkToken(deps.secret, id);
    const [link] = await tx
      .insert(links)
      .values({ id, orgId, tokenHash: sha256(token), createdBy: userId, artifactId, expiresAt })
      .returning();
    if (!link) throw new Error("Public link insert failed");
    await tx.insert(items).values({ ...item, linkId: id, orgId });
    await recordAudit(tx, {
      orgId,
      actor: agent ? { type: "agent", id: agent.agentId } : { type: "person", id: userId },
      action: "drive.link_created",
      target: { type: "drive_link", id },
      details: { count: 1, minutes: input.minutes, artifactId },
      ...(agent ? { runId: agent.runId, channelId: agent.channelId, onBehalfOfUserId: userId } : {}),
    });
    const view = linkView(deps, link);
    if (!view) throw new Error("Cannot recover the newly created link");
    // Use the same pinned version and media allowlist the recipient will see, even after another upload.
    const directUrl = agent
      ? new URL(directName(media((await resolve(current, token)).row)), view.viewUrl).href
      : undefined;
    return { ...view, directUrl };
  });
}

/** Extending or shortening keeps the same address and saved contents. An expired address cannot be revived. */
export async function changeDriveLink(
  deps: PublicLinkDeps,
  userId: string,
  orgId: string,
  id: string,
  minutes: DriveLinkMinutes | null,
) {
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Database;
    const where = and(eq(links.orgId, orgId), eq(links.id, id), unexpired());
    const [link] = await tx.select().from(links).where(where).for("update");
    requireFileLink(link);
    await publicLinkFile({ ...deps, db }, orgId, userId, link.artifactId);
    const [changed] =
      minutes === null
        ? await tx.delete(links).where(where).returning()
        : await tx
            .update(links)
            .set({ expiresAt: linkExpiry(minutes) })
            .where(where)
            .returning();
    if (!changed) throw missing();
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: minutes === null ? "drive.link_revoked" : "drive.link_updated",
      target: { type: "drive_link", id },
      details: { minutes },
    });
    return minutes === null ? null : linkView(deps, changed);
  });
}

/** Direct media only. All active content and other uploads remain attachments. */
const DIRECT_MEDIA = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["video/quicktime", "mov"],
  ["audio/mpeg", "mp3"],
  ["audio/wav", "wav"],
  ["audio/mp4", "m4a"],
  ["audio/ogg", "ogg"],
]);
const directName = (type: string | null) => (type ? `file.${DIRECT_MEDIA.get(type)}` : "file");
const itemKey = (id: string) => Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url");

/** Recheck the author, their access, the link lifetime and the file at every request, including range requests. */
async function resolve(deps: PublicLinkDeps, token: string, key?: string) {
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) throw missing();
  const [link] = await deps.db
    .select()
    .from(links)
    .where(and(eq(links.tokenHash, sha256(token)), unexpired()));
  requireFileLink(link);
  if (driveLinkToken(deps.secret, link.id) !== token) throw missing();
  const { orgId, createdBy, artifactId } = link;
  await publicLinkFile(deps, orgId, createdBy, artifactId);
  const [row] = await deps.db
    .select({
      id: items.id,
      artifactId: items.artifactId,
      version: items.version,
      title: items.title,
      kind: artifacts.kind,
      name: artifactVersions.fileName,
      contentType: artifactVersions.contentType,
      size: artifactVersions.size,
    })
    .from(items)
    .innerJoin(artifacts, eq(artifacts.id, items.artifactId))
    .innerJoin(
      artifactVersions,
      and(eq(artifactVersions.artifactId, items.artifactId), eq(artifactVersions.version, items.version)),
    )
    .where(
      and(
        eq(items.linkId, link.id),
        eq(items.orgId, orgId),
        eq(artifactVersions.orgId, orgId),
        active(orgId),
        eq(items.artifactId, artifactId),
      ),
    );
  if (!row || (key !== undefined && itemKey(row.id) !== key)) throw missing();
  return { link, row };
}

type Entry = Awaited<ReturnType<typeof resolve>>["row"];
const media = (r: Entry) => {
  const type = fileContentType(r.name ?? "", r.contentType);
  return r.kind === "file" && DIRECT_MEDIA.has(type) ? type : null;
};
const previewable = (r: Entry) =>
  ["table", "document", "spreadsheet", "diff", "diagram"].includes(r.kind) ||
  (r.kind === "file" && r.size <= OFFICE_LIMITS.inputBytes && Boolean(officeFormatOf(r.name ?? "", r.contentType)));

/** This is the entire anonymous projection. No artifact ids, workspace, actors, channel or storage locations. */
export async function openPublicDrive(deps: PublicLinkDeps, token: string) {
  const { link, row } = await resolve(deps, token);
  // Preserve the response shape for older viewers. A file never exposes its folder path.
  return {
    single: true,
    expiresAt: link.expiresAt?.toISOString() ?? null,
    files: [
      {
        key: itemKey(row.id),
        title: row.title,
        path: [],
        name: row.name,
        kind: row.kind,
        size: row.size,
        media: media(row),
        preview: previewable(row),
      },
    ],
  };
}

export async function publicDriveContent(
  deps: PublicLinkDeps,
  token: string,
  target?: { key: string } | { filename: string },
) {
  const { link, row } = await resolve(deps, token, target && "key" in target ? target.key : undefined);
  const inline = media(row);
  if (target && "filename" in target && target.filename !== directName(inline)) throw missing();
  // Keep existing short addresses working for media consumers and the viewer.
  if (!target && !inline) return null;
  const { createdBy, orgId } = link;
  const stored = await storedArtifactFile(deps, createdBy, orgId, row.artifactId, row.version);
  if (stored) return { stored, inline };
  const file = await artifactFile(deps, createdBy, orgId, row.artifactId, { version: row.version });
  return { file, inline: null };
}

export async function publicDrivePreview(deps: PublicLinkDeps, token: string, key: string) {
  const { link, row } = await resolve(deps, token, key);
  if (!previewable(row)) throw missing();
  const actor = person(link.createdBy);
  if (row.kind === "file") return officePreview(deps, actor, link.orgId, row.artifactId, row.version);
  if (row.kind === "spreadsheet") {
    const doc = docOf(await liveSnapshotOf(deps, link.orgId, row.artifactId, row.version), []);
    const engine = new SheetEngine(doc);
    try {
      return { kind: "workbook" as const, workbook: spreadsheetToData(doc, engine) };
    } finally {
      engine.destroy();
      doc.destroy();
    }
  }
  const { content } = await getArtifact(deps, actor, link.orgId, row.artifactId, row.version);
  if (content.kind === "table") return { kind: "table" as const, columns: content.columns, rows: content.rows };
  if (content.kind === "document") return { kind: "text" as const, text: content.markdown };
  if (content.kind === "diff")
    return { kind: "text" as const, text: content.files.map((f) => `${f.path}\n${f.patch}`).join("\n\n") };
  if (content.kind === "diagram") return { kind: "text" as const, text: content.mermaid };
  throw missing();
}
