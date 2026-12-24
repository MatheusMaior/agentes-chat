import { type ApiClient, type ArtifactDetail, type ArtifactRef, keys, type ReadyToSend } from "@agenteschat/client";
import { deviceFailure, withServerTries } from "@agenteschat/client/lib/errors";
import { goesInParts } from "@agenteschat/client/lib/files";
import type { QueryClient } from "@tanstack/react-query";
import { reportError } from "@/lib/error-reports";
import { isLocalMedia, type LocalFile, localFilesOf, uploadMessageFiles, withSentFiles } from "../files/local-files";
import { rememberLocalCopy } from "../files/source";
import { uploadPart } from "../files/upload-part";
import { followUpload } from "../files/upload-progress";
import { readyToUpload, sentCopyOf } from "./attach/library-photo";

/** Where a file goes up: the conversation it is sent in (a thread's files are its channel's). */
export interface FilePlace {
  channelId: string;
  threadId: string | null;
}

/**
 * One file from the phone, up to the Drive of its conversation. A failure on the server's side (a 5xx of its own, its
 * busy limit) is tried again by itself (`withServerTries`); the phone's own failures go to the error reports, never the
 * server's answers nor the network's. Its photo or video stays drawn from the phone once sent (`rememberLocalCopy`).
 */
export async function uploadLocalFile(
  api: ApiClient,
  qc: QueryClient,
  orgId: string,
  place: FilePlace,
  picked: LocalFile,
  signal?: AbortSignal,
): Promise<ArtifactRef> {
  const { onProgress, done } = followUpload(picked.uri);
  try {
    // A photo from the panel's grid goes up as the JPEG made from it (`readyToUpload`); anything else as it is.
    const file = await readyToUpload(picked);
    const saved: ArtifactDetail = await withServerTries(() =>
      api.artifacts.upload(
        orgId,
        uploadPart(file),
        { channelId: place.channelId, ...(place.threadId ? { threadId: place.threadId } : {}) },
        { ...(goesInParts({ size: picked.size ?? 0 }) ? { onProgress } : {}), ...(signal ? { signal } : {}) },
      ),
    );
    // The row switches from the upload to the delivered file with its version and dimensions already known.
    qc.setQueryData(keys.artifact(orgId, saved.id), saved);
    // The phone's own copy stands in for the server's: the sent picture never fades out and back in.
    if (isLocalMedia(picked)) rememberLocalCopy(orgId, saved.id, sentCopyOf(picked.uri), saved.version);
    return { id: saved.id, version: saved.version, title: saved.title };
  } catch (error) {
    // A file this phone couldn't read or hand over; the server's refusals and the network's are no bug here.
    if (deviceFailure(error)) reportError(error, { where: "attachment.upload", file_type: picked.type });
    throw error;
  } finally {
    done();
  }
}

/**
 * The phone's part in sending what waits for the connection (`useSendWaiting`): a message whose files were still on
 * the phone when the connection went takes them up first, from whatever screen is open, then goes with them.
 */
export const readyLocalFiles: ReadyToSend = async (local, { api, qc, orgId, keep }) => {
  if (localFilesOf(local.meta).length === 0) return local;
  const place = { channelId: local.channelId, threadId: local.threadId ?? null };
  const refs = await uploadMessageFiles(qc, orgId, local, (file) => uploadLocalFile(api, qc, orgId, place, file), keep);
  return { ...local, meta: withSentFiles(local.meta, refs) };
};
