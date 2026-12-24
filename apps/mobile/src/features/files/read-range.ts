/** What reading a stretch of a file uses of `expo-file-system`'s open file. */
export interface OpenFile {
  offset: number | null;
  readBytes(length: number): Promise<Uint8Array<ArrayBuffer>>;
  close(): void;
}

/** The bytes from `start` to `end` of a file, opened for this one read and closed after it. */
export async function readRange(open: () => OpenFile, start: number, end: number): Promise<Uint8Array<ArrayBuffer>> {
  const handle = open();
  try {
    handle.offset = start;
    const bytes = await handle.readBytes(end - start);
    // Short of its end, the file on the phone is no longer the one picked.
    if (bytes.byteLength !== end - start) throw new Error("The file changed while it was sent");
    return bytes;
  } finally {
    handle.close();
  }
}
