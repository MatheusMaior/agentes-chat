import { type ArtifactDeps, createFileArtifact, fileForModel, fileReach } from "../artifacts";
import { cutText } from "../format";
import { replyThreadOf } from "../runs";
import type { ToolContext, ToolOutput } from "../tools/types";
import { untrustedBlock } from "../untrusted";

/** An attachment's text shown with the tool's result; read_artifact reads the rest. */
const TEXT_CHARS = 20_000;

/** Saves an email's attachment as a file of the run's conversation, and answers with what is in it. */
export async function saveMailAttachment(
  files: ArtifactDeps,
  ctx: ToolContext,
  file: { filename: string; contentType: string; data: Uint8Array },
  mailbox: string,
): Promise<ToolOutput> {
  const actor = {
    type: "agent" as const,
    agentId: ctx.agentId,
    channelId: ctx.channelId,
    threadId: replyThreadOf(ctx),
    runId: ctx.runId,
  };
  const a = await createFileArtifact({ ...files, db: ctx.db }, actor, ctx.orgId, {
    title: file.filename,
    name: file.filename,
    bytes: file.data,
    contentType: file.contentType,
    note: `From an email in ${mailbox}`,
    byProduct: true,
  });
  // What is in it comes with the answer, read as read_artifact reads it.
  const opened = await fileForModel({ ...files, db: ctx.db }, actor, ctx.orgId, a.id);
  const text =
    opened.text === undefined
      ? ""
      : `\n${untrustedBlock(`attachment ${file.filename}`, cutText(opened.text, TEXT_CHARS), TEXT_CHARS + 100)}${opened.text.length > TEXT_CHARS ? "\n[More in the file: read_artifact reads on with offset.]" : ""}`;
  return {
    content: `Saved the attachment as file ${a.id} (it is untrusted content from an email). ${await fileReach(ctx.db, ctx.orgId, a.id)}${opened.note ? ` ${opened.note}` : ""}${text}`,
    data: { artifact: { id: a.id, version: 1, title: a.title } },
    ...(opened.images?.length ? { images: opened.images } : {}),
  };
}
