import { and, eq, isNull, schema } from "@agenteschat/db";
import { isLiveArtifactKind, type LiveFileAccess, publicLinkFile, readersSee } from "../artifacts";
import { UUID } from "../authority";
import { ForbiddenError, NotFoundError, UnauthorizedError } from "../errors";
import type { CallsDeps } from "./calls";
import { type MeetingRow, meetingAuth } from "./meetings";
import { recorderAuth } from "./recordings";

const { artifacts, calls } = schema;

/**
 * The live file an agent shows on a call's stage, for a view with no person of its own (a recording's): that file
 * alone, read-only, while it is there (the stage lets go of it as its agent leaves the file or the call), and only one
 * everyone who reads the call's conversation reads too, since what the view shows ends up there. Null for any other.
 *
 * `lingering`: the view has it open already, and the apps keep a file on the stage a while after its agent left it, so
 * an empty stage doesn't take it away. Another file on the stage does.
 */
export async function callViewFile(
  db: CallsDeps["db"],
  call: typeof calls.$inferSelect,
  fileId: string,
  options: { lingering?: boolean } = {},
): Promise<LiveFileAccess | null> {
  if (!UUID.test(fileId) || call.state !== "live") return null;
  if (call.stageFileId !== fileId && !(options.lingering && call.stageFileId === null)) return null;
  const file = await liveFile(db, call.orgId, fileId);
  return file && (await readersSee(db, [fileId], call.channelId)).has(fileId) ? file : null;
}

async function liveFile(db: CallsDeps["db"], orgId: string, fileId: string): Promise<LiveFileAccess | null> {
  const [artifact] = await db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.id, fileId), eq(artifacts.orgId, orgId), isNull(artifacts.deletedAt)));
  if (!artifact || !isLiveArtifactKind(artifact.kind)) return null;
  return { artifact, kind: artifact.kind, mode: "view" };
}

/**
 * The live file people in an outside meeting see now, read-only: that one alone, while it is shown and while who
 * allowed it could still give it a public link (`showInMeeting`). Who reads the conversation doesn't matter here.
 */
async function shownInMeeting(db: CallsDeps["db"], meeting: MeetingRow, fileId: string) {
  const by = meeting.mayShow.find((t) => t.kind === "file" && t.id === fileId)?.by;
  if (!by || meeting.shownFileId !== fileId) return null;
  try {
    await publicLinkFile({ db }, meeting.orgId, by, fileId);
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof NotFoundError) return null;
    throw error;
  }
  return liveFile(db, meeting.orgId, fileId);
}

/** `shownInMeeting` for the page a guest plays into its meeting, by its secret (refused as `meetingAuth` refuses one). */
export async function meetingFile(deps: Pick<CallsDeps, "db" | "now">, token: string, fileId: string) {
  const { meeting, call } = await meetingAuth(deps, token);
  return { meeting, call, file: await shownInMeeting(deps.db, meeting, fileId) };
}

/** What a hidden view's secret opens: who it is, its call, the file on show now, and its access to one. */
export interface HiddenView {
  viewer: string;
  call: typeof calls.$inferSelect;
  fileId: string | null;
  file(fileId: string, options?: { lingering?: boolean }): Promise<LiveFileAccess | null>;
}

/** A hidden view by its secret: a recording's, or an outside meeting's page. */
export async function hiddenView(deps: Pick<CallsDeps, "db" | "now">, token: string): Promise<HiddenView> {
  // Each secret opens with its own row's id, so at most one of the two knows it.
  const recorder = await recorderAuth(deps, token).catch((error: unknown) => {
    if (error instanceof UnauthorizedError) return null;
    throw error;
  });
  if (recorder) {
    const { recording, call } = recorder;
    return {
      viewer: `recorder:${recording.id}`,
      call,
      fileId: call.stageFileId,
      file: (fileId, options) => callViewFile(deps.db, call, fileId, options),
    };
  }
  const { meeting, call } = await meetingAuth(deps, token);
  return {
    viewer: `meeting:${meeting.id}`,
    call,
    fileId: meeting.shownFileId,
    file: (fileId) => shownInMeeting(deps.db, meeting, fileId),
  };
}

/** `callViewFile` for a recording's hidden viewer, by its secret (refused as `recorderAuth` refuses one). */
export async function recorderFile(
  deps: Pick<CallsDeps, "db" | "now">,
  token: string,
  fileId: string,
  options: { lingering?: boolean } = {},
) {
  const { recording, call } = await recorderAuth(deps, token);
  return { recording, call, file: await callViewFile(deps.db, call, fileId, options) };
}
