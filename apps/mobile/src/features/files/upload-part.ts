import type { DiskFile } from "@agenteschat/client";
import { File, FileMode } from "expo-file-system";
import { readRange } from "./read-range";

/** A file on the phone (a picked photo, video or document, one shared from another app) on its way up. */
export interface LocalFile {
  uri: string;
  name: string;
  type: string;
}

/**
 * A local file the app's `fetch` sends. That `fetch` is Expo's, whose FormData takes a part with `bytes()` (its
 * filename and type from `name` and `type`) and refuses React Native's `{ uri }` part: given one, every upload threw
 * "Unsupported FormDataPart implementation" before it left the phone, so no photo, video or file ever went (the voice
 * messages met it first: `voice/outbox.ts`). The bytes are read only as the request is built, and of a large file
 * (ADR 0328) only the part on its way: `read`.
 */
export function uploadPart(file: LocalFile): globalThis.File {
  const source = new File(file.uri);
  const part: DiskFile & { bytes: () => Promise<Uint8Array> } = {
    name: file.name,
    type: file.type,
    size: source.size,
    key: file.uri,
    bytes: () => source.bytes(),
    read: (start, end) => readRange(() => source.open(FileMode.ReadOnly), start, end),
  };
  return part as unknown as globalThis.File;
}
