import { createHmac } from "node:crypto";
import { and, eq, schema } from "@agenteschat/db";
import { uploadPartBytes } from "@agenteschat/tokens/files";
import { ARTIFACT_LIMITS, type ArtifactDeps, checkFilePlace, cleanFileName, getArtifact } from "../artifacts";
import { deriveSecret, safeEqual } from "../crypto";
import { ForbiddenError, ValidationError } from "../errors";
import { cancelFileUpload, filePartSlot, finishFileUpload, putFilePart, startFileUpload } from "../file-uploads";
import { requireSendsFiles } from "./files";
import { type AppPrincipal, principalOfGrant } from "./grants";
import type { AppsToolDeps } from "./tools";
import { appsUrls } from "./urls";
import { services } from "./writes";

/**
 * A file on its way from the computer an AI app works on (ADR 0119 addendum of 2026-12-26). What a tool call carries
 * is written by the app's model, letter by letter, so base64 suits a note and never a file of megabytes: `upload_file`
 * answers a command instead, whose `PUT` sends the bytes past the model. The link is signed, not stored: it holds the
 * connection, the conversation and the id the file will have, and the connection is asked again when the bytes come.
 */

export const APP_FILES_PATH = "/api/app-files";
/** One request holds the whole file, and Cloudflare's free and Pro plans pass 100 MB. */
export const APP_FILE_BYTES = 95 * 1024 * 1024;
const LINK_MS = 30 * 60_000;
const PREFIX = "agu_";

interface FileLink {
  fileId: string;
  grantId: string;
  channelId: string;
  threadId: string | null;
  name: string;
  /** Milliseconds. */
  expiresAt: number;
}

const signature = (secret: string, body: string) =>
  createHmac("sha256", Buffer.from(deriveSecret(secret, "app-files"), "hex"))
    .update(body)
    .digest("base64url");

/** What `upload_file` answers: where the person may add a file is checked now, before anything is sent. */
export async function appFileLink(
  deps: AppsToolDeps,
  p: AppPrincipal,
  to: { name: string; channelId: string; threadId: string | null },
) {
  const { secret, artifacts } = services(deps);
  const name = cleanFileName(to.name);
  const place = { channelId: to.channelId, threadId: to.threadId };
  await checkFilePlace(artifacts(), { type: "person", userId: p.userId }, p.orgId, { title: name, ...place });
  const link: FileLink = {
    fileId: Bun.randomUUIDv7(),
    grantId: p.grantId,
    ...place,
    name,
    expiresAt: Date.now() + LINK_MS,
  };
  const body = Buffer.from(JSON.stringify(link)).toString("base64url");
  const url = `${appsUrls(deps.publicUrl).issuer}${APP_FILES_PATH}`;
  return {
    file_id: link.fileId,
    // `-T` reads the file as it goes, and curl comes with Windows, macOS and nearly every Linux.
    command: `curl -sS -T "PATH_TO_FILE" -H "Authorization: Bearer ${PREFIX}${body}.${signature(secret, body)}" "${url}"`,
    max_bytes: Math.min(APP_FILE_BYTES, artifacts().maxFileBytes ?? ARTIFACT_LIMITS.fileBytes),
    expires_at: new Date(link.expiresAt).toISOString(),
  };
}

export interface OpenFileLink extends FileLink {
  principal: AppPrincipal;
}

/** The link a request brings and who it acts as now; null when it isn't ours, ran out or its app was disconnected. */
export async function openAppFileLink(
  db: AppsToolDeps["db"],
  secret: string,
  header: string | undefined,
): Promise<OpenFileLink | null> {
  const [, body, mac] = /^Bearer\s+agu_([\w-]+)\.([\w-]+)$/i.exec(header ?? "") ?? [];
  if (!body || !mac || !safeEqual(mac, signature(secret, body))) return null;
  const link = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as FileLink;
  if (link.expiresAt <= Date.now()) return null;
  const principal = await principalOfGrant(db, link.grantId);
  return principal && { ...link, principal };
}

/**
 * Stores the file a link was made for, one part in memory at a time (ADR 0328). The link makes one file: sent again
 * after the answer was lost, it answers the same one. A send cut short leaves nothing behind.
 */
export async function receiveAppFile(
  deps: ArtifactDeps,
  link: OpenFileLink,
  size: number,
  bytes: AsyncIterable<Uint8Array>,
) {
  const { principal: p, fileId } = link;
  if (p.refusal) throw new ForbiddenError(p.refusal);
  if (!p.scopes.includes("write")) throw new ForbiddenError();
  requireSendsFiles(p);
  const person = { type: "person" as const, userId: p.userId };
  const owner = { userId: p.userId };
  const { artifacts } = schema;
  const [made] = await deps.db
    .select({ id: artifacts.id })
    .from(artifacts)
    .where(and(eq(artifacts.orgId, p.orgId), eq(artifacts.id, fileId)));
  if (made) return getArtifact(deps, person, p.orgId, fileId);
  const upload = await startFileUpload(deps, person, owner, p.orgId, {
    name: link.name,
    size,
    channelId: link.channelId,
    threadId: link.threadId,
    newId: fileId,
  });
  try {
    const wrong = () => new ValidationError(`This file was to have ${size} bytes`, "upload.part_size");
    const partSize = uploadPartBytes(size);
    // Empty past the last part, where no byte is left to come.
    const emptyPart = (n: number) => new Uint8Array(Math.max(0, Math.min(partSize, size - (n - 1) * partSize)));
    let number = 1;
    let part = emptyPart(number);
    let filled = 0;
    let left = size;
    for await (const chunk of bytes) {
      if (chunk.byteLength > left) throw wrong();
      left -= chunk.byteLength;
      for (let at = 0; at < chunk.byteLength; ) {
        const piece = chunk.subarray(at, at + part.byteLength - filled);
        part.set(piece, filled);
        at += piece.byteLength;
        filled += piece.byteLength;
        if (filled < part.byteLength) continue;
        await putFilePart(deps, await filePartSlot(deps, owner, p.orgId, upload.id, number), part);
        number += 1;
        filled = 0;
        part = emptyPart(number);
      }
    }
    if (left > 0) throw wrong();
    return await finishFileUpload(deps, person, owner, p.orgId, upload.id);
  } catch (error) {
    await cancelFileUpload(deps, owner, p.orgId, upload.id).catch(() => undefined);
    throw error;
  }
}
