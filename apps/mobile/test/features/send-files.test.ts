import { expect, test } from "bun:test";
import { ApiError, type ArtifactRef, keys, type Message, NetworkError } from "@agenteschat/client";
import { noAnswer, sendWaits } from "@agenteschat/client/lib/errors";
import { QueryClient } from "@tanstack/react-query";
import {
  LOCAL_FILES,
  type LocalFile,
  localFilesOf,
  uploadMessageFiles,
  withSentFiles,
} from "../../src/features/files/local-files";
import {
  canCancelUpload,
  cancelUpload,
  sharesOf,
  uploadEnded,
  uploadStarts,
} from "../../src/features/files/upload-progress";

const photo = (name: string): LocalFile => ({ uri: `file:///cache/${name}`, name, type: "image/jpeg" });

/** My message with two photos, just sent: its copy in the conversation, drawn from the phone. */
function sent() {
  const local: Message = {
    id: "local-k1",
    channelId: "c1",
    threadId: null,
    author: { type: "person", id: "u1" },
    body: "olha",
    mentionedAgentIds: [],
    agentRunId: null,
    meta: { replyTo: { messageId: "m0" }, [LOCAL_FILES]: [photo("a.jpg"), photo("b.jpg")] },
    clientId: "k1",
    local: "pending",
    createdAt: "2026-12-17T10:00:00.000Z",
  };
  const qc = new QueryClient();
  qc.setQueryData<Message[]>(keys.messages("o1", "c1"), [local]);
  const copy = () => qc.getQueryData<Message[]>(keys.messages("o1", "c1"))?.[0] as Message;
  return { qc, local, copy };
}

const refOf = (f: LocalFile): ArtifactRef => ({ id: `file-${f.name}`, version: 1, title: f.name });

test("what went up stays up: kept on the message's copy and heard by the outbox, so the next try sends only the rest", async () => {
  const { qc, local, copy } = sent();
  const uploads: string[] = [];
  const heard: (string | null)[][] = [];
  const keep = (next: Message) => void heard.push(localFilesOf(next.meta).map((f) => f.ref?.id ?? null));

  // The connection drops while the second one goes up.
  const cut = new NetworkError(new Error("fetch failed: The Internet connection appears to be offline."));
  const first = uploadMessageFiles(
    qc,
    "o1",
    local,
    async (f) => {
      uploads.push(f.name);
      if (f.name === "b.jpg") throw cut;
      return refOf(f);
    },
    keep,
  );
  await expect(first).rejects.toBe(cut);
  expect(heard).toEqual([["file-a.jpg", null]]);
  expect(localFilesOf(copy().meta).map((f) => f.ref?.id ?? null)).toEqual(["file-a.jpg", null]);

  // Back: from its copy as it is now, only the second goes up, and the refs come in the files' order.
  const refs = await uploadMessageFiles(qc, "o1", copy(), async (f) => {
    uploads.push(f.name);
    return refOf(f);
  });
  expect(uploads).toEqual(["a.jpg", "b.jpg", "b.jpg"]);
  expect(refs.map((r) => r.id)).toEqual(["file-a.jpg", "file-b.jpg"]);
});

test("a refusal is what the message hears before no answer: waiting can't make that file go", async () => {
  const { qc, local } = sent();
  const tooLarge = new ApiError(413, "file.too_large", "Too large");
  const failed = uploadMessageFiles(qc, "o1", local, async (f) => {
    throw f.name === "a.jpg" ? new NetworkError(new TypeError("Network request failed")) : tooLarge;
  });
  await expect(failed).rejects.toBe(tooLarge);
});

test("a TypeError of the phone's own is no dropped connection: the message turns Not sent instead of waiting for good", async () => {
  const { qc, local } = sent();
  const unreadable = new TypeError("undefined is not a function");
  const failed = uploadMessageFiles(qc, "o1", local, async (f) => {
    if (f.name === "a.jpg") throw unreadable;
    return refOf(f);
  });
  const error = await failed.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(Error);
  expect(sendWaits(error)).toBe(false);
  expect(noAnswer(error)).toBe(false);
  expect((error as Error).message).toBe("undefined is not a function");
  expect((error as Error).cause).toBe(unreadable);

  // No answer at all still waits, as it came.
  const cut = new NetworkError(new Error("fetch failed: The network connection was lost."));
  await expect(
    uploadMessageFiles(qc, "o1", local, async () => {
      throw cut;
    }),
  ).rejects.toBe(cut);
  expect(sendWaits(cut)).toBe(true);
});

test("the message goes with its files' refs in place of the phone's copies, and keeps the rest of what it carries", () => {
  const { local } = sent();
  const meta = withSentFiles(local.meta, [refOf(photo("a.jpg"))]);
  expect(meta).toEqual({ replyTo: { messageId: "m0" }, artifacts: [{ id: "file-a.jpg", version: 1, title: "a.jpg" }] });
  expect(localFilesOf(meta)).toEqual([]);
});

test("a message says how much of its files went, each by its size, once a large one moves", () => {
  const film = { uri: "file:///film.mov", size: 900 };
  const small = { uri: "file:///a.jpg", size: 100 };
  const at = (now: Record<string, number>) => (uri: string) => now[uri];
  expect(sharesOf([film, small], at({}))).toBeNull();
  expect(sharesOf([film, small], at({ [film.uri]: 0.5 }))).toBe(0.45);
  // Up already on an earlier try.
  expect(sharesOf([film, { ...small, ref: refOf(photo("a.jpg")) }], at({ [film.uri]: 0.5 }))).toBeCloseTo(0.55, 5);
  // The picker gave no size: nothing to say.
  expect(sharesOf([{ uri: film.uri }], at({ [film.uri]: 0.5 }))).toBeNull();
});

test("Cancel stops only its own message's files, while they go up", () => {
  const one = uploadStarts("k1");
  const two = uploadStarts("k2");
  expect(canCancelUpload("k1")).toBe(true);
  cancelUpload("k1");
  expect([one.aborted, two.aborted]).toEqual([true, false]);
  uploadEnded("k1");
  uploadEnded("k2");
  expect(canCancelUpload("k1")).toBe(false);
  expect(canCancelUpload(null)).toBe(false);
});
