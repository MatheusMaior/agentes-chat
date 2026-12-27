import type { MailFile } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { type ArtifactActor, type ArtifactDeps, type SentFile, sentFileOf } from "../artifacts";
import { SENT_DOCUMENT_HINT } from "../connectors/native/types";
import { stripInvisible } from "../email/inert";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { replyThreadOf } from "../runs";
import type { ToolContext } from "../tools/types";
import { type MailPreviewFile, parseMailDetail } from "./preview";
import { oneLine } from "./text";

/** How many files of the Drive one email takes. */
const FILES_MAX = 10;
const MB = 1024 * 1024;

const CHANGED =
  "A file of this email was changed or is no longer the one that was approved, so the email was not sent. Ask again to send it as it is now.";

/** The `file_ids` of the tools that write an email. `maxBytes`: of all its files together. */
export const fileIdsArg = (maxBytes: number) => ({
  type: "array",
  items: { type: "string", minLength: 36, maxLength: 41 },
  maxItems: FILES_MAX,
  description: `Files of the Drive to attach, by id, ${maxBytes / MB} MB in all. ${SENT_DOCUMENT_HINT}`,
});

/** The ids a call gives in `file_ids`, each once. */
export const fileIdsOf = (input: Record<string, unknown>): string[] => [
  ...new Set(
    Array.isArray(input.file_ids)
      ? input.file_ids.filter((id) => typeof id === "string").map((id) => id.trim().toLowerCase())
      : [],
  ),
];

/** The run as the reader and maker of files. */
export const fileActorOf = (ctx: ToolContext): Extract<ArtifactActor, { type: "agent" }> => ({
  type: "agent",
  agentId: ctx.agentId,
  channelId: ctx.channelId,
  threadId: replyThreadOf(ctx),
  runId: ctx.runId,
});

/** The files on the card that approved this call; undefined for a call nobody approved. */
async function approvedFiles(ctx: ToolContext): Promise<MailPreviewFile[] | undefined> {
  if (!ctx.approved) return undefined;
  if (!ctx.approvalId) return [];
  const { approvals } = schema;
  const [card] = await ctx.db
    .select({ detail: approvals.detail })
    .from(approvals)
    .where(eq(approvals.id, ctx.approvalId));
  return parseMailDetail(card?.detail ?? "")?.files?.filter((file) => file.id !== null) ?? [];
}

/**
 * The files a call attaches, as this agent reads them now; a string: why the email can't go with them. An approved call
 * takes them exactly as its card named them. `quiet`: a refusal says nothing of the file, for a run somebody outside
 * reads the answers of.
 */
export async function filesToAttach(
  deps: ArtifactDeps,
  ctx: ToolContext,
  input: Record<string, unknown>,
  maxBytes: number,
  quiet = false,
): Promise<SentFile[] | string> {
  const ids = fileIdsOf(input);
  if (ids.length === 0) return [];
  const approved = await approvedFiles(ctx);
  if (approved && (approved.length !== ids.length || ids.some((id, i) => approved[i]?.id !== id))) return CHANGED;
  const files: SentFile[] = [];
  let left = maxBytes;
  for (const [i, id] of ids.entries()) {
    const card = approved?.[i];
    try {
      const file = await sentFileOf({ ...deps, db: ctx.db }, fileActorOf(ctx), ctx.orgId, id, left, card?.pin);
      const name = shownName(file.name);
      if (card && card.name !== name) return CHANGED;
      files.push({ ...file, name });
      left -= file.size;
    } catch (error) {
      if (error instanceof ConflictError) return CHANGED;
      if (error instanceof ValidationError && error.code === "artifact.file_too_large")
        return `The files of one email come to ${maxBytes / MB} MB at most.`;
      if (error instanceof ValidationError || error instanceof NotFoundError || error instanceof ForbiddenError)
        return `File ${id} can't be attached${quiet ? "." : `: ${error.message}`}`;
      throw error;
    }
  }
  return files;
}

/** A file's name as a card has it and an email carries it: one line, no character that hides or turns around others. */
export const shownName = (name: string) => oneLine(stripInvisible(name), 300) || "file";

/** The files as a card names them. */
export const cardFiles = (files: readonly SentFile[]): MailPreviewFile[] =>
  files.map(({ id, pin, name, size }) => ({ id, pin, name, size }));

/** The files with their bytes, as an email carries them. */
export const withBytes = (files: readonly SentFile[]): Promise<MailFile[]> =>
  Promise.all(
    files.map(async ({ name: filename, contentType, read }) => ({ filename, contentType, data: await read() })),
  );

/** Added to the title of a card that attaches files: ` with a.pdf, b.pdf`. */
export const withFilesWords = (files: readonly Pick<MailPreviewFile, "name">[]) =>
  files.length > 0 ? ` with ${files.map((file) => file.name).join(", ")}` : "";
