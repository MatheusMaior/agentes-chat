import { answerWithin, noAnswer, sendRetries, withServerTries } from "../lib/errors";
import {
  ApiError,
  abortError,
  enc,
  type FileRequester,
  NetworkError,
  type Requester,
  type UploadOptions,
} from "./http";
import type { ArtifactDetail } from "./types";

/**
 * A large file to the Drive in parts (ADR 0328): each part is cut from the file as its turn comes, so the file is
 * never whole in memory, and goes straight to the bucket by a signed link, or through the server where the storage
 * signs none or the bucket can't be reached from here. A part that fails goes again alone, and a file sent again
 * after a failure goes on from the parts that arrived.
 */

/** What the server says of an upload (`FileUpload`). */
interface FileUpload {
  id: string;
  size: number;
  partSize: number;
  parts: number;
  received: number[];
  direct: boolean;
}

/** Where the finished file goes: the start's body besides the file itself. */
export interface UploadTarget {
  title?: string | undefined;
  channelId?: string | null | undefined;
  threadId?: string | null | undefined;
  folderId?: string | null | undefined;
  artifactId?: string | undefined;
  note?: string | undefined;
}

/**
 * What stands for a browser's `File` where there is none (the phone's file, on its disk): `read` brings one part's
 * bytes, and `key` says the same file again, since each try makes its own object of it.
 */
export interface DiskFile {
  name: string;
  type: string;
  size: number;
  key: string;
  read(start: number, end: number): Promise<Uint8Array<ArrayBuffer>>;
}
const onDisk = (file: File): DiskFile | null => ("read" in file ? (file as unknown as DiskFile) : null);

/**
 * For a file sent whole in a form: a phone's goes without its progress, which only `XMLHttpRequest` tells and React
 * Native's takes no file of this kind.
 */
export function formOptions(file: File, options?: UploadOptions): UploadOptions | undefined {
  return options && onDisk(file) ? (options.signal ? { signal: options.signal } : {}) : options;
}

/** Parts on their way at once: enough to fill a fast line, few enough that each still moves on a slow one. */
const AT_ONCE = 4;
/** A phone holds the bytes of every part on its way. */
const AT_ONCE_ON_DISK = 2;
/** Signed links asked for at a time; they last an hour. */
const LINKS_AT_ONCE = 20;
/** Failures of one part in a row, with none arriving meanwhile, before the person decides (about a minute and a half). */
const FAILURES = 8;
const FAILED_WAIT_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
/** A part with nothing sent, or an answer this late, is on a dead connection. */
const QUIET_MS = 60_000;
/** The finish joins the parts on the storage's side; a proxy may give up on it before the server is done. */
const FINISH_MS = 120_000;
/** While another request of ours is still joining the parts: asked again every few seconds, for ten minutes. */
const FINISHING_WAIT_MS = 3_000;
const FINISHING_ASKS = 200;

/** Waits `ms` before the next try. Rejects when `signal` aborts. */
export type UploadPause = (ms: number, signal?: AbortSignal) => Promise<void>;

/** The browser knows it has no connection. The phone's `navigator` doesn't say. */
const offline = () => (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false;

/** `ms`, less when the connection comes back meanwhile, and until it does when the browser says there is none. */
const pauseOnline: UploadPause = (ms, signal) =>
  new Promise((done, stopped) => {
    const page = globalThis as Partial<Pick<EventTarget, "addEventListener" | "removeEventListener">>;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = (go: () => void) => () => {
      clearTimeout(timer);
      page.removeEventListener?.("online", on);
      signal?.removeEventListener("abort", off);
      go();
    };
    const on = end(done);
    const off = end(() => stopped(abortError()));
    if (signal?.aborted) return off();
    // A little apart, so parts that failed together don't come back together.
    if (!offline()) timer = setTimeout(on, ms * (0.75 + Math.random() / 2));
    page.addEventListener?.("online", on);
    signal?.addEventListener("abort", off);
  });

/** Worth another try: no answer, or a failure or a busy answer of the server's or the bucket's. */
const passes = (error: unknown) =>
  noAnswer(error) || sendRetries(error) || (error instanceof ApiError && error.status === 429);

const failedWait = (tries: number, error: unknown) =>
  Math.max(
    (error instanceof ApiError ? error.retryAfterMs : 0) ?? 0,
    FAILED_WAIT_MS[Math.min(tries, FAILED_WAIT_MS.length) - 1] ?? 0,
  );

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : null);

/** The uploads a failure left behind, by their file, for the same file sent to the same place to go on from. */
const leftBehind = new WeakMap<File, { place: string; id: string }>();
const leftOnDisk = new Map<string, { place: string; id: string }>();
const keyOf = (file: DiskFile) => `${file.key}|${file.size}`;

/** The upload `file` left behind for this place, taken: a second send of it at the same time starts its own. */
function takeLeft(file: File, place: string): string | null {
  const disk = onDisk(file);
  const left = disk ? leftOnDisk.get(keyOf(disk)) : leftBehind.get(file);
  if (left?.place !== place) return null;
  if (disk) leftOnDisk.delete(keyOf(disk));
  else leftBehind.delete(file);
  return left.id;
}
function leave(file: File, left: { place: string; id: string }) {
  const disk = onDisk(file);
  if (disk) leftOnDisk.set(keyOf(disk), left);
  else leftBehind.set(file, left);
}

const placeOf = (base: string, target: UploadTarget) => JSON.stringify([base, target]);

/** A server from before uploads in parts has no such route; its other 404s name what it couldn't find. */
const noRoute = (error: unknown) => codeOf(error) === "not_found" && (error as ApiError).message === "Route not found";

export function createPartUploads(request: Requester, files: FileRequester, pause: UploadPause = pauseOnline) {
  /** Null when the server takes no uploads in parts. */
  async function begin(base: string, file: File, target: UploadTarget, signal?: AbortSignal) {
    const place = placeOf(base, target);
    const left = takeLeft(file, place);
    if (left) {
      try {
        return await withServerTries(() => request<FileUpload>(`${base}/${enc(left)}`));
      } catch (error) {
        if (codeOf(error) !== "upload.not_found") {
          leave(file, { place, id: left });
          throw error;
        }
      }
    }
    const json = { name: file.name, size: file.size, contentType: file.type || undefined, ...target };
    try {
      return await withServerTries(() => request<FileUpload>(base, { json, ...(signal ? { signal } : {}) }));
    } catch (error) {
      if (noRoute(error)) return null;
      throw error;
    }
  }

  /** Sends the parts of `up` that `have` lacks. */
  async function sendParts(
    one: string,
    file: File,
    up: FileUpload,
    have: Set<number>,
    route: { direct: boolean; directWorked: boolean },
    options: UploadOptions,
  ) {
    const disk = onDisk(file);
    const bytesOf = (n: number) => Math.min(up.partSize, up.size - (n - 1) * up.partSize);
    const queue = Array.from({ length: up.parts }, (_, i) => i + 1).filter((n) => !have.has(n));
    const links = new Map<number, string>();
    const moving = new Map<number, number>();
    let asking: Promise<void> | null = null;
    let arrivals = 0;
    // One part's end (a refusal, a Cancel) stops the others.
    const all = new AbortController();
    const stop = () => all.abort();
    if (options.signal?.aborted) throw abortError();
    options.signal?.addEventListener("abort", stop);
    const { signal } = all;

    const arrived = () => [...have].reduce((sum, n) => sum + bytesOf(n), 0);
    const report = () => {
      const under = [...moving].reduce((sum, [n, share]) => sum + bytesOf(n) * share, 0);
      options.onProgress?.(Math.min(1, (arrived() + under) / up.size));
    };

    async function linkOf(n: number): Promise<string | null> {
      while (route.direct && !links.has(n)) {
        // One request at a time, for this part and the next ones in line.
        asking ??= (async () => {
          const parts = [...new Set([n, ...queue.filter((q) => !links.has(q))])].slice(0, LINKS_AT_ONCE);
          const said = await answerWithin(
            request<{ links: { number: number; url: string }[] | null }>(`${one}/links`, { json: { parts }, signal }),
            QUIET_MS,
          );
          if (said.links) for (const l of said.links) links.set(l.number, l.url);
          else route.direct = false;
        })().finally(() => {
          asking = null;
        });
        await asking;
      }
      const url = links.get(n) ?? null;
      links.delete(n);
      return route.direct ? url : null;
    }

    async function sendPart(n: number) {
      const at = (n - 1) * up.partSize;
      let refused = 0;
      let tries = 0;
      let seen = arrivals;
      while (true) {
        let straight = false;
        try {
          const link = await linkOf(n);
          straight = link !== null;
          // No type on the slice: a signed link takes the bytes with no header of ours.
          const bytes = disk ? await disk.read(at, at + bytesOf(n)) : file.slice(at, at + bytesOf(n));
          await files.put(link ?? `${one}/parts/${n}`, bytes, {
            signal,
            quietMs: QUIET_MS,
            onProgress: (share) => {
              moving.set(n, share);
              report();
            },
          });
          if (straight) route.directWorked = true;
          arrivals++;
          return;
        } catch (error) {
          moving.delete(n);
          if (signal.aborted) throw error;
          if (straight && !passes(error)) {
            // The bucket refused: links past their time give way to new ones, a second refusal goes through the server.
            links.clear();
            if (++refused > 1) route.direct = false;
          } else if (straight && error instanceof NetworkError && !route.directWorked) {
            // Never reached: a bucket with no rule for this page, or a network that blocks it, looks like no network.
            route.direct = false;
          } else if (!passes(error)) throw error;
          if (arrivals !== seen || offline()) tries = 0;
          seen = arrivals;
          if (++tries >= FAILURES) throw error;
          await pause(failedWait(tries, error), signal);
        }
      }
    }

    const worker = async () => {
      for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
        await sendPart(n);
        moving.delete(n);
        have.add(n);
        report();
      }
    };
    report();
    try {
      await Promise.all(Array.from({ length: Math.min(disk ? AT_ONCE_ON_DISK : AT_ONCE, queue.length) }, worker));
    } finally {
      options.signal?.removeEventListener("abort", stop);
      all.abort();
    }
  }

  async function finish(one: string, again: () => Promise<void>, signal?: AbortSignal): Promise<ArtifactDetail> {
    let asks = 0;
    let missed = 0;
    let tries = 0;
    while (true) {
      if (signal?.aborted) throw abortError();
      try {
        return await answerWithin(request<ArtifactDetail>(`${one}/finish`, { json: {} }), FINISH_MS);
      } catch (error) {
        const code = codeOf(error);
        if (code === "upload.incomplete" && ++missed <= 3) await again();
        else if (code === "upload.finishing" && ++asks <= FINISHING_ASKS) await pause(FINISHING_WAIT_MS, signal);
        else if (passes(error) && ++tries < FAILURES) await pause(failedWait(tries, error), signal);
        else throw error;
      }
    }
  }

  /** `file` in parts to the workspace at `org` (its API path); null when this server takes none. */
  return (org: string, file: File, target: UploadTarget, options: UploadOptions = {}): Promise<ArtifactDetail | null> =>
    files.asOneWrite(async () => {
      const base = `${org}/uploads`;
      const up = await begin(base, file, target, options.signal);
      if (!up) return null;
      const one = `${base}/${enc(up.id)}`;
      const route = { direct: up.direct, directWorked: false };
      try {
        await sendParts(one, file, up, new Set(up.received), route, options);
        return await finish(
          one,
          async () => {
            const now = await request<FileUpload>(one);
            await sendParts(one, file, up, new Set(now.received), route, options);
          },
          options.signal,
        );
      } catch (error) {
        if (options.signal?.aborted) {
          // The server drops it by itself within a day; asked now, its room goes back at once.
          void request<void>(one, { method: "DELETE" }).catch(() => {});
          throw abortError();
        }
        const code = codeOf(error);
        if (code !== "upload.not_found" && code !== "upload.closed")
          leave(file, { place: placeOf(base, target), id: up.id });
        throw error;
      }
    });
}
