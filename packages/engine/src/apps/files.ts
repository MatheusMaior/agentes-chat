import { PDF_MEDIA_TYPE } from "@agenteschat/providers";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  type ArtifactContent,
  type ArtifactDetailView,
  createFileArtifact,
  deleteArtifact,
  fileForModel,
} from "../artifacts";
import { confidentialFiles, fileIsConfidential } from "../confidential";
import { ForbiddenError, ValidationError } from "../errors";
import { noteForApp } from "../file-reader";
import { base64Bytes } from "../format";
import { appWordsMeta } from "../message-origin";
import { fileIdsOf, MAX_MESSAGE_ATTACHMENTS, type MessageView, postPersonMessage, sentWithClientId } from "../messages";
import type { AppPrincipal } from "./grants";
import type { AppsToolDeps } from "./tools";
import { APP_FILES_SCOPE } from "./urls";
import { ID, list, services, takeOrRefuse, text } from "./writes";

/**
 * Files on `/mcp` (ADR 0119 addendum of 2026-12-25): what a connected app reads of one, and the ones it puts on a
 * message it sends. Only for a connection its person allowed from a page that names files (`APP_FILES_SCOPE`).
 */

/** A tool result's pictures and files, beside its data (`toolResult`). */
export const SHOWN = Symbol("shown");
export type Shown = CallToolResult["content"];

/** Files opened, per person and workspace: each may read and unpack up to 50 MB, or be a recording to transcribe. */
const OPEN_LIMITS = [{ limit: 60, windowMs: 600_000 }];
/** The later parts of a long file's text, apart from the openings: each reads the file again. */
const PART_LIMITS = [{ limit: 600, windowMs: 600_000 }];

const opensFiles = (p: AppPrincipal) => p.scopes.includes(APP_FILES_SCOPE);

/** Why an app from before files were part of a connection can't `act`, and its way out: a token has no page to allow. */
const fromBefore = (p: AppPrincipal, act: string, again: string) =>
  p.app.kind === "token"
    ? `The token ${p.app.name} was made before apps could ${act} files. Make a new personal token to ${again}`
    : `${p.app.name} was connected before apps could ${act} files. Connect it again to ${again}`;

/** Refuses a connection that can't send files, with its way out. */
export function requireSendsFiles(p: AppPrincipal) {
  if (!opensFiles(p)) throw new ForbiddenError(fromBefore(p, "send", "send them, or send the message without files."));
}

/**
 * A confidential thread's file is for the people of the thread: an app neither reads it nor does anything with it that
 * takes its words out, such as a copy, a share or a question to an agent.
 */
export async function refuseConfidentialFile(deps: AppsToolDeps, p: AppPrincipal, ...fileIds: string[]) {
  if ((await confidentialFiles(deps.db, p.orgId, fileIds)).size > 0)
    throw new ForbiddenError("This file is in a confidential conversation. It opens only in agentes.chat.");
}

/** A list of files as an app reads it, without the ones of confidential threads. */
export async function withoutConfidential<T extends { id: string }>(deps: AppsToolDeps, p: AppPrincipal, files: T[]) {
  const sealed = await confidentialFiles(
    deps.db,
    p.orgId,
    files.map((f) => f.id),
  );
  return files.filter((f) => !sealed.has(f.id));
}

/**
 * A file as an app reads it: what `fileForModel` reads for an agent, its text in the content and its pictures and PDFs
 * in `shown`. What answers here is read by the app's model, so nothing of a confidential thread's file goes out.
 */
export async function openedFile(
  deps: AppsToolDeps,
  p: AppPrincipal,
  file: ArtifactDetailView,
  inside: string | undefined,
  cursor: string | undefined,
): Promise<{ file: ArtifactDetailView; note?: string; shown?: Shown }> {
  await refuseConfidentialFile(deps, p, file.id);
  const { content } = file;
  if (content.kind !== "file") return { file };
  if (!opensFiles(p))
    return content.text === undefined ? { file, note: fromBefore(p, "open", "open this one.") } : { file };
  const who = `${p.userId}:${p.orgId}`;
  if (Number(cursor ?? 0) === 0)
    await takeOrRefuse(deps.rateLimiter, `mcp:files:${who}`, OPEN_LIMITS, "Too many files opened");
  else await takeOrRefuse(deps.rateLimiter, `mcp:file-parts:${who}`, PART_LIMITS, "Too many parts of files read");
  const person = { type: "person" as const, userId: p.userId };
  const artifacts = services(deps).artifacts();
  const opened = await fileForModel(artifacts, person, p.orgId, file.id, file.shownVersion, inside);
  const read: ArtifactContent = { ...content, text: opened.text ?? opened.pdfText };
  return {
    file: { ...file, content: read },
    note: noteForApp(opened.note) || undefined,
    shown: opened.images?.map((i) =>
      i.mediaType === PDF_MEDIA_TYPE
        ? {
            type: "resource",
            resource: {
              uri: `agentes://file/${encodeURIComponent(i.name ?? "file.pdf")}`,
              mimeType: i.mediaType,
              blob: i.data,
            },
          }
        : { type: "image", data: i.data, mimeType: i.mediaType },
    ),
  };
}

/** The files of a message an app sends. The body limit of `/mcp` bounds them all together. */
export const MESSAGE_FILES = list(
  z
    .object({
      file_id: ID.optional(),
      name: text(200, 1).optional(),
      text: z.string().optional(),
      base64: z.string().optional(),
    })
    .strict(),
  MAX_MESSAGE_ATTACHMENTS,
)
  .optional()
  .describe("file_id (upload_file gives one), or name with text or base64");
type MessageFiles = z.output<typeof MESSAGE_FILES>;

/** Each file as given: one that is here, or a new one's bytes. Everything is checked before anything is stored. */
const filesGiven = (files: NonNullable<MessageFiles>) =>
  files.map((f) => {
    if ([f.file_id, f.text, f.base64].filter((v) => v !== undefined).length !== 1 || (!f.file_id && !f.name))
      throw new ValidationError("Each file takes file_id, or name with one of text or base64.");
    if (f.file_id) return { id: f.file_id };
    const bytes = f.text === undefined ? base64Bytes(f.base64 ?? "") : new TextEncoder().encode(f.text);
    if (!bytes?.length) throw new ValidationError(`The file ${f.name} is empty or isn't base64.`);
    return { name: f.name as string, bytes, contentType: f.text === undefined ? null : "text/plain" };
  });

/**
 * A message an app sends as the person, marked as sent through it, with its files: the ones it brings are stored in the
 * conversation first, as an upload from the composer is. The person's request, written by their AI: their own words when
 * the connection holds `manage`, else relayed (`appWordsMeta`, ADR 0250 addendum of 2026-12-13).
 */
export async function postFromApp(
  deps: AppsToolDeps,
  p: AppPrincipal,
  channelId: string,
  input: { body: string; threadId: string | null; clientId: string; files: MessageFiles },
): Promise<MessageView> {
  const { files = [], threadId, ...message } = input;
  if (files.length > 0) requireSendsFiles(p);
  // Sent already, and only the answer was lost: its files are there too.
  const again = files.length > 0 && (await sentWithClientId(deps.db, p.orgId, p.userId, input.clientId));
  const given = again ? [] : filesGiven(files);
  // A message shows its files' names wherever it goes, and an app could take one out of its thread by its id alone.
  for (const file of given)
    if (file.id !== undefined && (await fileIsConfidential(deps.db, p.orgId, file.id)))
      throw new ForbiddenError("A file of a confidential conversation is sent only in agentes.chat.");
  const attachments: string[] = [];
  const stored: string[] = [];
  /** Files stored here that no message shows: of a refused one, or of a resend that lost the race to the first. */
  const discard = (keep: string[] = []) =>
    Promise.all(
      stored
        .filter((id) => !keep.includes(id))
        .map((id) => deleteArtifact(services(deps).artifacts(), p.userId, p.orgId, id).catch(() => null)),
    );
  try {
    for (const file of given) {
      if (file.id !== undefined) {
        attachments.push(file.id);
        continue;
      }
      const made = await createFileArtifact(services(deps).artifacts(), { type: "person", userId: p.userId }, p.orgId, {
        ...file,
        title: file.name,
        channelId,
        threadId,
      });
      stored.push(made.id);
      attachments.push(made.id);
    }
    const posted = await postPersonMessage(
      { db: deps.db, pubsub: deps.pubsub, judge: deps.judge, talker: deps.talker, gifs: deps.gifs },
      p.userId,
      p.orgId,
      channelId,
      {
        ...message,
        threadId,
        attachments,
        origin: "mcp",
        meta: {
          via: { kind: "app", grantId: p.grantId, name: p.app.name, brand: p.app.brand, host: p.app.host },
          ...appWordsMeta(p.scopes),
        },
      },
    );
    await discard(fileIdsOf(posted.meta));
    return posted;
  } catch (error) {
    await discard();
    throw error;
  }
}
