import { and, type Database, type Executor, eq, gt, isNotNull, isNull, or, schema, sql } from "@agenteschat/db";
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
import { UUID } from "./authority";
import { driveLinkToken, sha256 } from "./crypto";
import { inertText } from "./email/inert";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { queueFeedback } from "./feedback";
import { writeCheckpoint } from "./live/checkpoints";
import { officePreview } from "./live/office";
import { isReadFile } from "./live/read-file";
import { docOf } from "./live/store";
import { officeFormatOf } from "./office";
import { OFFICE_LIMITS } from "./office/limits";
import { cloudNotice } from "./standing";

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

/** What whoever may share the file reads of an end by the operator, null while there is none. */
const endedView = (link: Link | undefined) => (link?.endedAt ? { reason: link.endedReason, ...cloudNotice() } : null);

/** The operator ended the file's public link: no new one, and no change to it, until they undo it. */
export class PublicLinkEndedError extends ForbiddenError {
  constructor(readonly ended: NonNullable<ReturnType<typeof endedView>>) {
    super(`This file's public link was ended: ${ended.reason}`, "drive.link_ended", ended);
    this.name = "PublicLinkEndedError";
  }
}

/** One at a time per file: replacing its link and ending it never cross. An id sent in capitals is the same file's. */
const lockFileLink = (tx: Executor, orgId: string, artifactId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`public:${orgId}:${artifactId}`.toLowerCase()}))`);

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
    .where(
      and(
        eq(links.orgId, orgId),
        eq(links.artifactId, file.id),
        isNull(links.folderId),
        or(unexpired(), isNotNull(links.endedAt)),
      ),
    );
  const ended = endedView(existing);
  const link = existing && !ended ? linkView(deps, existing) : null;
  const item = { artifactId: file.id, version: file.currentVersion, title: file.title, path: [] as string[] };
  const live = doc?.head ?? null;
  // Keep the digest format for pending single-file approvals and sharing controls opened before the upgrade.
  const selection = { title: file.title, live, files: [item] };
  const snapshot = sha256(JSON.stringify([orgId, target.artifactId, null, selection, link?.id, link?.expiresAt]));
  return { item, live, link, ended, snapshot };
}

/** The signed-in sharing control or a one-off approval reviews the exact revision it would publish. */
export async function inspectDriveLink(
  deps: PublicLinkDeps,
  userId: string,
  orgId: string,
  target: DriveLinkTarget,
  agent?: Agent,
) {
  const { item, link, ended, snapshot } = await inspect(deps, userId, orgId, target, agent);
  return { title: item.title, count: 1, link, ended, snapshot };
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
    await lockFileLink(tx, orgId, artifactId);
    const current = { ...deps, db };
    const { item, live, ended, snapshot } = await inspect(current, userId, orgId, input, agent);
    if (ended) throw new PublicLinkEndedError(ended);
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
    const ended = endedView(link);
    if (ended) throw new PublicLinkEndedError(ended);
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

const OPERATOR_LINK = {
  orgId: links.orgId,
  linkId: links.id,
  artifactId: sql<string>`${links.artifactId}`,
  createdByUserId: links.createdBy,
  createdAt: links.createdAt,
  endedAt: links.endedAt,
  reason: links.endedReason,
};

/**
 * For the operator API alone: whose link this is, in ids. An expired one answers until a cleanup a few hours later. By
 * its file's id, the link the file has now: the one reported may have been replaced since.
 */
export async function findPublicLink(db: Executor, link: string) {
  const code = driveLinkCode(link);
  const file = link.trim();
  if (!code && !UUID.test(file)) return null;
  const [row] = await db
    .select(OPERATOR_LINK)
    .from(links)
    .where(
      and(
        code ? eq(links.tokenHash, sha256(code)) : eq(links.artifactId, file),
        isNotNull(links.artifactId),
        isNull(links.folderId),
      ),
    );
  return row ?? null;
}

/**
 * Ends one public link, or undoes that (the operator API). Ended, it reads as a link that never was, and its file gets
 * no other. What changes goes into the workspace's audit log with the reason, setting it again doesn't. Null when there
 * is no such link.
 */
export async function setPublicLinkEnded(
  db: Database,
  link: string,
  change: { ended: boolean; reason: string | null },
) {
  return db.transaction(async (tx) => {
    const found = await findPublicLink(tx, link);
    if (!found) return null;
    await lockFileLink(tx, found.orgId, found.artifactId);
    // Read again under the lock, by what was asked: a replacement, or whoever revoked it, may have come first.
    const now = await findPublicLink(tx, link);
    if (!now) return null;
    const theLink = eq(links.id, now.linkId);
    const [before] = await tx.select(OPERATOR_LINK).from(links).where(theLink).for("update");
    if (!before) return null;
    const [after] = await tx
      .update(links)
      .set(
        change.ended
          ? { endedAt: sql`coalesce(${links.endedAt}, now())`, endedReason: change.reason }
          : { endedAt: null, endedReason: null },
      )
      .where(theLink)
      .returning(OPERATOR_LINK);
    if (!after) return null;
    if (!before.endedAt !== !after.endedAt || before.reason !== after.reason)
      await recordAudit(tx, {
        orgId: after.orgId,
        actor: { type: "system", id: null },
        action: after.endedAt ? "drive.link_ended" : "drive.link_restored",
        target: { type: "drive_link", id: after.linkId },
        details: { reason: change.reason, artifactId: after.artifactId },
      });
    return after;
  });
}

/** Direct media only. All active content and other uploads remain attachments. */
const DIRECT_MEDIA = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["image/bmp", "bmp"],
  ["image/x-icon", "ico"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["video/quicktime", "mov"],
  ["video/x-m4v", "m4v"],
  ["audio/mpeg", "mp3"],
  ["audio/wav", "wav"],
  ["audio/mp4", "m4a"],
  ["audio/ogg", "ogg"],
  ["audio/aac", "aac"],
  ["audio/flac", "flac"],
]);
const directName = (type: string | null) => (type ? `file.${DIRECT_MEDIA.get(type)}` : "file");
const itemKey = (id: string) => Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url");

/** Recheck the author, their access, the link lifetime and the file at every request, including range requests. */
async function resolve(deps: PublicLinkDeps, token: string, key?: string) {
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) throw missing();
  const [link] = await deps.db
    .select()
    .from(links)
    .where(and(eq(links.tokenHash, sha256(token)), unexpired(), isNull(links.endedAt)));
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
  (r.kind === "file" &&
    r.size <= OFFICE_LIMITS.inputBytes &&
    (Boolean(officeFormatOf(r.name ?? "", r.contentType)) || isReadFile(r.name ?? "", r.contentType)));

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
  inViewer = false,
) {
  const { link, row } = await resolve(deps, token, target && "key" in target ? target.key : undefined);
  const inline = media(row);
  if (target && "filename" in target && target.filename !== directName(inline)) throw missing();
  // The viewer shows it: media for who opens it there, and any other file by its short address.
  if (inline ? inViewer : !target) return null;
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
  if (row.kind === "file") {
    const preview = await officePreview(deps, actor, link.orgId, row.artifactId, row.version);
    if (preview.kind !== "deck") return preview;
    // JSON carries no bytes, and an address of each picture would be one more to guard: they go inside.
    const media = Object.fromEntries(
      Object.entries(preview.deck.media).map(([name, { bytes, ...m }]) => [
        name,
        bytes ? { ...m, url: `data:${m.type};base64,${Buffer.from(bytes).toString("base64")}` } : m,
      ]),
    );
    return { ...preview, deck: { ...preview.deck, media } };
  }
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

/** What a visitor may say is wrong with a public link, each as the operator's email words it. */
export const DRIVE_REPORT_REASONS = {
  deceptive: "It pretends to be someone else or asks for passwords",
  malware: "It is harmful software",
  illegal: "It shows something illegal",
  other: "Something else",
} as const;
export type DriveReportReason = keyof typeof DRIVE_REPORT_REASONS;
export const DRIVE_REPORT_DETAILS_MAX = 500;

/** The code in a public link: alone, or in any of its addresses, whichever name serves them. */
export const driveLinkCode = (link: string) =>
  /(?:^|\/(?:s|public-drive)\/)([A-Za-z0-9_-]{22})(?![A-Za-z0-9_-])/.exec(link.trim())?.[1] ?? null;

/**
 * The link a code names, for a report. An expired one still counts: whoever saw it may report it later. One the
 * operator ended is to a visitor a link that never was.
 */
export async function reportedDriveLink(db: Database, code: string) {
  const [link] = await db
    .select()
    .from(links)
    .where(and(eq(links.tokenHash, sha256(code)), isNull(links.endedAt)));
  if (!link?.artifactId) throw missing();
  return { id: link.id, orgId: link.orgId, artifactId: link.artifactId, createdBy: link.createdBy };
}

/**
 * A visitor's report of a public link, as one email to whoever runs the server. The ids are the server's own and the
 * reporter never sees them. What they typed is inert in the email: an address in it is no link and matches nothing.
 * The job is no workspace's (`orgId` null), so nothing done to the reported one holds it back.
 */
export async function queueDriveReport(
  db: Database,
  input: {
    to: string;
    url: string;
    link: Awaited<ReturnType<typeof reportedDriveLink>>;
    reason: DriveReportReason;
    details?: string;
    email?: string;
    version: string;
  },
) {
  const { link } = input;
  const details = inertText(input.details ?? "", DRIVE_REPORT_DETAILS_MAX);
  await queueFeedback(db, {
    orgId: null,
    key: `drive-link:${crypto.randomUUID()}`,
    feedback: {
      to: input.to,
      subject: "Report of a public link",
      name: "A visitor",
      email: input.email ?? "",
      text: [DRIVE_REPORT_REASONS[input.reason], details].filter(Boolean).join("\n\n"),
      facts: [
        ["Link", input.url],
        ["Workspace", link.orgId],
        ["File", link.artifactId],
        ["Shared by", link.createdBy],
        ["Link id", link.id],
      ],
      version: input.version,
    },
  });
}
