import { withoutTrailingSlashes } from "../lib/server";

/**
 * Fetch wrapper for the private app API. The web app calls it on the same
 * origin with its cookie session; the phone app passes `baseUrl` and sends its
 * own session headers (`headers`). Errors come back as
 * `{ error: { code, message } }` and are thrown as `ApiError`. Writes are
 * always JSON: the API refuses anything else (CSRF).
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Details for the translated text (`{ error: { params } }`), e.g. who can't see a range. */
  readonly params?: Record<string, unknown>;
  /** How long the server asked to wait before trying again (`Retry-After`, a busy server's 503). */
  readonly retryAfterMs?: number;
  constructor(status: number, code: string, message: string, params?: Record<string, unknown>, retryAfterMs?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    if (params) this.params = params;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

/**
 * A request that got no answer at all: `fetch` threw (no network, the address out of reach, the connection cut).
 * Still the `TypeError` that `fetch` throws, so what reads one as "no network" keeps working.
 */
export class NetworkError extends TypeError {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "NetworkError";
  }
}

/**
 * A throw of `fetch` that means no answer came. The browser's `fetch` throws a `TypeError`; the phone's is Expo's, which
 * throws a plain `Error` "fetch failed: …" for any native request failure (offline, out of reach, TLS). Read as anything
 * but a `NetworkError`, a message sent from a phone with no signal turned "Não enviada" instead of waiting for the
 * connection (`sendWaits`). A request its caller stopped (a Cancel) stays what it was: Expo says that one the same way.
 */
const noAnswerThrown = (error: unknown, init: RequestInit) =>
  error instanceof TypeError ||
  (error instanceof Error && error.message.startsWith("fetch failed: ") && !init.signal?.aborted);

export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface RequestOptions {
  method?: Method;
  json?: unknown;
  query?: Record<string, string | number | undefined | null>;
  /** This request's own, such as the bot check's token. */
  headers?: Record<string, string>;
  /** Stops a write the caller can stop (a large upload's Cancel). */
  signal?: AbortSignal;
  /** The share of the body sent so far, 0 to 1. Sends by `XMLHttpRequest` where there is one: `fetch` can't tell. */
  onUploadProgress?: (sent: number) => void;
  /**
   * A small write that goes on as the page closes (`fetch`'s `keepalive`): not counted as a write a reload would cut
   * (`writesInFlight`).
   */
  keepalive?: boolean;
}

/** A large write's Cancel and progress (`RequestOptions.signal`, `onUploadProgress`). */
export interface UploadOptions {
  signal?: AbortSignal;
  onProgress?: (sent: number) => void;
}

/** Headers added to every request (the phone app's session cookie and client marker). */
export type HeadersSource = () => Record<string, string> | Promise<Record<string, string>>;

/**
 * How long a read (`GET`) waits for its whole answer. A browser can keep a request on a dead connection for minutes
 * (after a sleep or a network change): the screen waiting on it stayed old and its loading bar never ended. Past this
 * it fails as a `NetworkError`, which the query client tries again.
 */
export const READ_TIMEOUT_MS = 30_000;

/** Where requests go and how. Defaults: same origin, the global `fetch`, the browser's cookie. */
export interface TransportOptions {
  /** e.g. "https://app.agentes.chat" (no trailing slash needed); "" or absent = same origin. */
  baseUrl?: string;
  fetch?: FetchLike;
  headers?: HeadersSource;
  /** `READ_TIMEOUT_MS` unless given. */
  readTimeoutMs?: number;
}

interface Transport {
  fetch: FetchLike;
  /** The caller gave its own `fetch`: everything goes through it. */
  ownFetch: boolean;
  base: string;
  /** Same origin sends the browser cookie; another origin sends only what `headers` gives. */
  credentials: "omit" | "same-origin";
  /** The caller's headers; absent on the web (no extra tick before `fetch`). */
  headers?: HeadersSource;
}

function transport(options: TransportOptions): Transport {
  const base = withoutTrailingSlashes(options.baseUrl ?? "");
  const send = options.fetch ?? ((input, init) => fetch(input, init));
  return {
    fetch: async (input, init) => {
      try {
        return await send(input, init);
      } catch (error) {
        throw noAnswerThrown(error, init) ? new NetworkError(error) : error;
      }
    },
    ownFetch: Boolean(options.fetch),
    base,
    credentials: base ? "omit" : "same-origin",
    headers: options.headers,
  };
}

/** What an upload uses of the platform's `XMLHttpRequest`, the browser's or React Native's: this package has no DOM. */
interface Xhr {
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  send(body: string | FormData | Blob): void;
  abort(): void;
  withCredentials: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly responseText: string;
  readonly upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
}
const platformXhr = () => (globalThis as { XMLHttpRequest?: new () => Xhr }).XMLHttpRequest;

/** A `POST` (or `method`) with the share of its body sent so far, as the platform's `XMLHttpRequest` reports it. */
function sendWithProgress(
  Request: new () => Xhr,
  url: string,
  init: {
    headers: Record<string, string>;
    body: string | FormData | Blob;
    credentials: Transport["credentials"];
    signal?: AbortSignal;
    method?: Method;
    /** Cut off as a `NetworkError` once this long passes with nothing sent and no answer. */
    quietMs?: number;
  },
  onProgress: (sent: number) => void,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new Request();
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let wentQuiet = false;
    const heard = () => {
      clearTimeout(quiet);
      if (!init.quietMs) return;
      quiet = setTimeout(() => {
        wentQuiet = true;
        xhr.abort();
      }, init.quietMs);
    };
    const stop = () => xhr.abort();
    const settled = () => {
      clearTimeout(quiet);
      init.signal?.removeEventListener("abort", stop);
    };
    xhr.open(init.method ?? "POST", url);
    xhr.withCredentials = init.credentials !== "omit";
    for (const [k, v] of Object.entries(init.headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      heard();
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      settled();
      resolve(
        new Response(xhr.status === 204 ? null : xhr.responseText, { status: xhr.status, statusText: xhr.statusText }),
      );
    };
    xhr.onerror = () => {
      settled();
      reject(new NetworkError(new TypeError("Network request failed")));
    };
    xhr.onabort = () => {
      settled();
      reject(wentQuiet ? new NetworkError(new Error(`nothing sent in ${init.quietMs} ms`)) : abortError());
    };
    if (init.signal?.aborted) return reject(abortError());
    init.signal?.addEventListener("abort", stop, { once: true });
    heard();
    xhr.send(init.body);
  });
}

/** The longest one part's bytes may take from a phone: 8 MB at about 30 KB/s. */
const BYTES_MS = 5 * 60_000;

/** `send`, stopped with `signal`, or as a `NetworkError` once `ms` pass. */
async function cutAfter<T>(ms: number, signal: AbortSignal | undefined, send: (cut: AbortSignal) => Promise<T>) {
  const cut = new AbortController();
  const stop = () => cut.abort();
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    stop();
  }, ms);
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop);
  try {
    return await send(cut.signal);
  } catch (error) {
    if (signal?.aborted) throw abortError();
    throw late ? new NetworkError(new Error(`not sent in ${ms} ms`)) : error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** An Error named as `fetch`'s for a request its caller stopped: React Native has no DOMException. */
export const abortError = () => Object.assign(new Error("The operation was aborted."), { name: "AbortError" });

let writing = 0;

/** Writes on their way now (a message sent, an upload), from every requester: a page reloading would cut them. */
export const writesInFlight = () => writing;

export function createRequester(options: TransportOptions = {}) {
  const t = transport(options);
  const readTimeoutMs = options.readTimeoutMs ?? READ_TIMEOUT_MS;
  return async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const method = options.method ?? (options.json === undefined ? "GET" : "POST");
    const headers: Record<string, string> = {
      ...(t.headers ? await t.headers() : {}),
      ...options.headers,
      accept: "application/json",
    };
    // A DELETE goes bare unless it carries something (the proof that deletes an account).
    const hasBody = method !== "GET" && (method !== "DELETE" || options.json !== undefined);
    if (hasBody) headers["content-type"] = "application/json";
    let url = t.base + path;
    if (options.query) {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(options.query)) if (v !== undefined && v !== null) params.set(k, String(v));
      const qs = params.toString();
      if (qs) url += `?${qs}`;
    }
    // Only reads: a write cut short may still have happened on the server.
    const deadline = method === "GET" ? new AbortController() : null;
    const timer = deadline ? setTimeout(() => deadline.abort(), readTimeoutMs) : null;
    const signal = deadline?.signal ?? options.signal;
    const counted = !deadline && !options.keepalive;
    if (counted) writing++;
    try {
      const progress = options.onUploadProgress;
      const xhr = progress && method === "POST" && !t.ownFetch ? platformXhr() : undefined;
      const res =
        progress && xhr
          ? await sendWithProgress(
              xhr,
              url,
              { headers, body: JSON.stringify(options.json ?? {}), credentials: t.credentials, signal },
              progress,
            )
          : await t.fetch(url, {
              method,
              headers,
              credentials: t.credentials,
              body: hasBody ? JSON.stringify(options.json ?? {}) : undefined,
              ...(signal ? { signal } : {}),
              ...(options.keepalive ? { keepalive: true } : {}),
            });
      return await parseResponse<T>(res);
    } catch (error) {
      if (deadline?.signal.aborted && !(error instanceof ApiError || error instanceof NetworkError))
        throw new NetworkError(error);
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      if (counted) writing--;
    }
  };
}

/** JSON body, or `ApiError` from `{ error: { code, message } }`. */
export async function parseResponse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch (error) {
    // A page where our answer should be (a hotel's Wi-Fi sign-in, a proxy's own page): the server didn't answer.
    if (res.ok) throw new NetworkError(error);
    data = undefined;
  }
  if (!res.ok) {
    const raw = (
      data as { error?: string | { code?: string; message?: string; params?: Record<string, unknown> } } | undefined
    )?.error;
    // Some routes answer `{ error: "auth" }`: the string is the code.
    const error = typeof raw === "string" ? { code: raw, message: raw, params: undefined } : raw;
    const retryAfter = Number(res.headers.get("retry-after"));
    throw new ApiError(
      res.status,
      error?.code ?? `http_${res.status}`,
      error?.message ?? (res.statusText || `HTTP ${res.status}`),
      error?.params && typeof error.params === "object" ? error.params : undefined,
      retryAfter > 0 ? retryAfter * 1000 : undefined,
    );
  }
  return data as T;
}

export type Requester = ReturnType<typeof createRequester>;

/**
 * Multipart uploads (only the Drive's two file routes accept them) and raw
 * downloads (file previews). Same origin, cookie and headers as the JSON requests.
 */
export function createFileRequester(options: TransportOptions = {}) {
  const t = transport(options);
  const download = async (path: string) => {
    const res = await t.fetch(t.base + path, {
      method: "GET",
      headers: t.headers ? await t.headers() : {},
      credentials: t.credentials,
    });
    if (!res.ok) await parseResponse<never>(res);
    return res;
  };
  return {
    /** `POST` a form; the platform sets the multipart boundary. With `onProgress`, by `XMLHttpRequest` where there is one. */
    async upload<T>(path: string, form: FormData, upload?: UploadOptions): Promise<T> {
      writing++;
      try {
        const headers = { ...(t.headers ? await t.headers() : {}), accept: "application/json" };
        const Xhr = upload?.onProgress && !t.ownFetch ? platformXhr() : undefined;
        const res =
          Xhr && upload?.onProgress
            ? await sendWithProgress(
                Xhr,
                t.base + path,
                { headers, body: form, credentials: t.credentials, signal: upload.signal },
                upload.onProgress,
              )
            : await t.fetch(t.base + path, {
                method: "POST",
                headers,
                credentials: t.credentials,
                body: form,
                ...(upload?.signal ? { signal: upload.signal } : {}),
              });
        return await parseResponse<T>(res);
      } finally {
        writing--;
      }
    },
    /** `run` counted as one write from its start to its end (`writesInFlight`): an upload of many requests. */
    async asOneWrite<T>(run: () => Promise<T>): Promise<T> {
      writing++;
      try {
        return await run();
      } finally {
        writing--;
      }
    },
    /**
     * `PUT`s bytes: to a path of the API, or (an absolute `https:` or `http:` address) to a signed link of a bucket,
     * which gets neither the cookie nor a header of ours. Cut off after `quietMs` with nothing sent; bytes in memory
     * (the phone's, whose `fetch` can't tell what went) after `BYTES_MS` in all.
     */
    async put(
      path: string,
      body: Blob | Uint8Array<ArrayBuffer>,
      upload: UploadOptions & { quietMs?: number } = {},
    ): Promise<void> {
      const signed = /^https?:/.test(path);
      const headers: Record<string, string> = signed
        ? {}
        : {
            ...(t.headers ? await t.headers() : {}),
            accept: "application/json",
            "content-type": "application/octet-stream",
          };
      const credentials = signed ? "omit" : t.credentials;
      const url = signed ? path : t.base + path;
      const { signal, onProgress = () => {}, quietMs } = upload;
      if (body instanceof Uint8Array) {
        const res = await cutAfter(BYTES_MS, signal, (cut) =>
          t.fetch(url, { method: "PUT", headers, body, credentials, signal: cut }),
        );
        if (!res.ok) await parseResponse<never>(res);
        return;
      }
      const Xhr = t.ownFetch ? undefined : platformXhr();
      const res = Xhr
        ? await sendWithProgress(Xhr, url, { method: "PUT", headers, body, credentials, signal, quietMs }, onProgress)
        : await t.fetch(url, { method: "PUT", headers, body, credentials, ...(signal ? { signal } : {}) });
      if (!res.ok) await parseResponse<never>(res);
    },
    /** The bytes of a download. */
    async blob(path: string): Promise<Blob> {
      // Bun's and React Native's Blob types differ from the DOM's; the value is the platform's Blob.
      return (await (await download(path)).blob()) as unknown as Blob;
    },
    /** The same for the phone too, where a Blob gives no bytes back. */
    async bytes(path: string): Promise<Uint8Array<ArrayBuffer>> {
      return new Uint8Array(await (await download(path)).arrayBuffer());
    },
  };
}

export type FileRequester = ReturnType<typeof createFileRequester>;

export const enc = encodeURIComponent;
