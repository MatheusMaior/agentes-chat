import { createHash, createHmac } from "node:crypto";
import {
  attachmentDisposition,
  type BlobStore,
  type ByteRange,
  type PartedUpload,
  StorageError,
  type StoredPart,
} from "./blob";

/** The HTTP transport (global `fetch` by default; a fake S3 server in tests). */
export type S3Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Settings of an S3-compatible bucket (R2, AWS S3, MinIO, Wasabi…). */
export interface S3Settings {
  /** `https://<account>.r2.cloudflarestorage.com`, `https://s3.us-east-1.amazonaws.com`… */
  endpoint: string;
  /** `auto` for R2. */
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** `https://endpoint/bucket/key` instead of `https://bucket.endpoint/key`. */
  pathStyle: boolean;
}

/**
 * Waits before each try again of a request the storage failed for a moment (unreachable, timed out, 5xx, 429). Every
 * request here is idempotent (a PUT writes the same bytes to the same key), so trying again is safe.
 */
const RETRY_MS = [300, 1500];

/** How long a streamed object may take: the whole read, at the pace of whoever receives it (10 GB at 3 MB/s). */
const STREAM_TIMEOUT_MS = 60 * 60_000;

/** A write's time on top of the usual timeout, for its size: a bucket is given 1 MB/s at least. */
const writeTimeoutMs = (base: number, bytes: number) => base + Math.ceil(bytes / 1000);

/** How long a bucket may take to put an object together from its parts. */
const COMPLETE_TIMEOUT_MS = 90_000;

const sha256Hex = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

/** RFC 3986 encoding, as SigV4 wants it. */
const enc = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encodePath = (path: string) => path.split("/").map(enc).join("/");

function amzDates(now: Date) {
  const iso = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, ""); // 20261014T120000Z
  return { amzDate: iso, date: iso.slice(0, 8) };
}

function signingKey(secret: string, date: string, region: string) {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), "s3"), "aws4_request");
}

/** SigV4 signature of a canonical request. */
function signature(settings: S3Settings, canonicalRequest: string, amzDate: string, date: string) {
  const scope = `${date}/${settings.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const key = signingKey(settings.secretAccessKey, date, settings.region);
  return createHmac("sha256", key).update(stringToSign).digest("hex");
}

const canonicalQuery = (query: Record<string, string>) =>
  Object.keys(query)
    .sort()
    .map((k) => `${enc(k)}=${enc(query[k] ?? "")}`)
    .join("&");

/** Where a key lives: host and path, path-style or virtual-hosted. */
function locate(s: S3Settings, key: string) {
  const base = new URL(s.endpoint);
  const objectPath = key ? `/${encodePath(key)}` : "/";
  if (s.pathStyle) {
    const prefix = base.pathname.replace(/\/$/, "");
    return { origin: base.origin, host: base.host, path: `${prefix}/${enc(s.bucket)}${key ? objectPath : "/"}` };
  }
  const host = `${s.bucket}.${base.host}`;
  return { origin: `${base.protocol}//${host}`, host, path: objectPath };
}

function decodeXml(s: string) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

const encodeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const AUTH_CODES = ["InvalidAccessKeyId", "SignatureDoesNotMatch", "InvalidToken", "ExpiredToken"];
const REGION_CODES = ["AuthorizationHeaderMalformed", "PermanentRedirect", "IllegalLocationConstraintException"];

/** Turns an S3 error response into a StorageError with a clear code. */
export function s3Error(status: number, body: string): StorageError {
  const code = /<Code>([^<]+)<\/Code>/.exec(body)?.[1] ?? "";
  const message = decodeXml(/<Message>([^<]*)<\/Message>/.exec(body)?.[1] ?? "");
  const text = `${code || `HTTP ${status}`}${message ? `: ${message}` : ""}`;
  if (AUTH_CODES.includes(code) || status === 401) return new StorageError("auth", text, status);
  if (code === "NoSuchBucket") return new StorageError("bucket_missing", text, status);
  if (REGION_CODES.includes(code) || status === 301) return new StorageError("region", text, status);
  if (code === "AccessDenied" || status === 403) return new StorageError("permission", text, status);
  if (code === "NoSuchKey" || status === 404) return new StorageError("not_found", text, status);
  return new StorageError("other", text, status);
}

/**
 * A minimal S3 client (SigV4 over `fetch`): put, get, delete, list,
 * multipart uploads and presigned links. No SDK, so the transport can be swapped in tests.
 * `presign: false` hands out no links, for a bucket only the server reaches;
 * an http endpoint never does.
 */
export function createS3BlobStore(
  settings: S3Settings,
  options: {
    fetch?: S3Fetch;
    now?: () => Date;
    timeoutMs?: number;
    presign?: boolean;
    retryMs?: readonly number[];
  } = {},
): BlobStore {
  const http: S3Fetch = options.fetch ?? ((url, init) => fetch(url, init));
  const retryMs = options.retryMs ?? RETRY_MS;
  const now = options.now ?? (() => new Date());
  let endpoint: URL;
  try {
    endpoint = new URL(settings.endpoint);
  } catch {
    throw new StorageError("invalid_endpoint", "The endpoint is not a valid URL");
  }
  if (endpoint.protocol !== "https:" && endpoint.protocol !== "http:")
    throw new StorageError("invalid_endpoint", "The endpoint must be an https URL");

  type Method = "GET" | "PUT" | "POST" | "DELETE" | "HEAD";
  type SendInit = {
    query?: Record<string, string>;
    body?: Uint8Array;
    contentType?: string;
    range?: ByteRange;
    timeoutMs?: number;
  };

  /** `sendOnce`, tried again after a moment while the storage fails for a moment; its last answer or error. */
  async function send(method: Method, key: string, init: SendInit = {}) {
    for (let attempt = 0; ; attempt++) {
      const wait = retryMs[attempt];
      try {
        const res = await sendOnce(method, key, init);
        if (wait === undefined || (res.status < 500 && res.status !== 429)) return res;
        await res.body?.cancel().catch(() => {});
      } catch (error) {
        if (wait === undefined || !(error instanceof StorageError && error.code === "network")) throw error;
      }
      await new Promise((go) => setTimeout(go, wait));
    }
  }

  async function sendOnce(method: Method, key: string, init: SendInit): Promise<Response> {
    const { origin, host, path } = locate(settings, key);
    const query = init.query ?? {};
    const { amzDate, date } = amzDates(now());
    const payloadHash = sha256Hex(init.body ?? new Uint8Array());
    const headers: Record<string, string> = {
      host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      ...(init.contentType ? { "content-type": init.contentType } : {}),
      ...(init.range ? { range: `bytes=${init.range.start}-${init.range.end}` } : {}),
    };
    const names = Object.keys(headers).sort();
    const canonicalHeaders = names.map((n) => `${n}:${String(headers[n]).trim()}\n`).join("");
    const signedHeaders = names.join(";");
    const qs = canonicalQuery(query);
    const canonicalRequest = [method, path, qs, canonicalHeaders, signedHeaders, payloadHash].join("\n");
    const credential = `${settings.accessKeyId}/${date}/${settings.region}/s3/aws4_request`;
    const signed = signature(settings, canonicalRequest, amzDate, date);
    const fields = [`Credential=${credential}`, `SignedHeaders=${signedHeaders}`, `Signature=${signed}`];
    const authorization = `AWS4-HMAC-SHA256 ${fields.join(", ")}`;
    // `host` is signed but set by the transport.
    const sendHeaders = Object.fromEntries(Object.entries(headers).filter(([n]) => n !== "host"));
    try {
      return await http(`${origin}${path}${qs ? `?${qs}` : ""}`, {
        method,
        headers: { ...sendHeaders, authorization },
        body: init.body,
        redirect: "manual",
        signal: AbortSignal.timeout(
          init.timeoutMs ?? writeTimeoutMs(options.timeoutMs ?? 15_000, init.body?.byteLength ?? 0),
        ),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new StorageError("network", `Could not reach the storage endpoint: ${reason}`);
    }
  }

  /** A presigned URL (SigV4 in the query); `headers` are signed too, so the request must send them as they are. */
  function presign(
    method: "GET" | "PUT",
    key: string,
    expiresInSeconds: number,
    extra: Record<string, string>,
    headers: Record<string, string> = {},
  ): string | null {
    // An http endpoint is never linked to: a page served over https can't load it (mixed content), and it is most
    // often a bucket on the server's own network. Its files go through the server.
    if (options.presign === false || endpoint.protocol === "http:") return null;
    const { origin, host, path } = locate(settings, key);
    const { amzDate, date } = amzDates(now());
    const expires = Math.max(1, Math.min(604_800, Math.round(expiresInSeconds)));
    const signedHeaders: Record<string, string> = { host, ...headers };
    const names = Object.keys(signedHeaders).sort();
    const query: Record<string, string> = {
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": `${settings.accessKeyId}/${date}/${settings.region}/s3/aws4_request`,
      "X-Amz-Date": amzDate,
      "X-Amz-Expires": String(expires),
      "X-Amz-SignedHeaders": names.join(";"),
      ...extra,
    };
    const qs = canonicalQuery(query);
    const canonicalHeaders = names.map((n) => `${n}:${String(signedHeaders[n]).trim()}\n`).join("");
    const canonicalRequest = [method, path, qs, canonicalHeaders, names.join(";"), "UNSIGNED-PAYLOAD"].join("\n");
    return `${origin}${path}?${qs}&X-Amz-Signature=${signature(settings, canonicalRequest, amzDate, date)}`;
  }

  const fail = async (res: Response) => s3Error(res.status, await res.text().catch(() => ""));

  async function object(key: string, timeoutMs?: number, range?: ByteRange) {
    const res = await send("GET", key, { ...(timeoutMs ? { timeoutMs } : {}), ...(range ? { range } : {}) });
    if (res.status === 404) {
      const err = await fail(res);
      if (err.code === "not_found") return null;
      throw err;
    }
    if (!res.ok) throw await fail(res);
    // A store that ignores the range answers the whole object: sent as the part, it would play as garbage.
    if (range && res.status !== 206) {
      await res.body?.cancel();
      throw new StorageError("other", `The storage answered ${res.status} to a byte range`, res.status);
    }
    return res;
  }

  const partQuery = (upload: PartedUpload, number: number) => ({ partNumber: String(number), uploadId: upload.id });
  const parts: BlobStore["parts"] = {
    async start(key, { contentType }) {
      const res = await send("POST", key, { query: { uploads: "" }, contentType });
      if (!res.ok) throw await fail(res);
      const id = /<UploadId>([^<]+)<\/UploadId>/.exec(await res.text())?.[1];
      if (!id) throw new StorageError("other", "The storage started no upload");
      return decodeXml(id);
    },
    async put(upload, number, body) {
      const res = await send("PUT", upload.key, { query: partQuery(upload, number), body });
      if (!res.ok) throw await fail(res);
    },
    async signedUrl(upload, number, { expiresInSeconds }) {
      return presign("PUT", upload.key, expiresInSeconds, partQuery(upload, number));
    },
    async list(upload) {
      const found: StoredPart[] = [];
      for (let marker = "0"; ; ) {
        const query = { uploadId: upload.id, "part-number-marker": marker };
        const res = await send("GET", upload.key, { query });
        if (!res.ok) throw await fail(res);
        const xml = await res.text();
        for (const [, part = ""] of xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)) {
          const field = (name: string) => decodeXml(new RegExp(`<${name}>([^<]*)</${name}>`).exec(part)?.[1] ?? "");
          found.push({ number: Number(field("PartNumber")), size: Number(field("Size")), etag: field("ETag") });
        }
        const next = /<NextPartNumberMarker>(\d+)</.exec(xml)?.[1];
        if (!/<IsTruncated>true</.test(xml) || !next || next === marker) return found;
        marker = next;
      }
    },
    async complete(upload, stored) {
      const list = stored.map(
        (p) => `<Part><PartNumber>${p.number}</PartNumber><ETag>${encodeXml(p.etag)}</ETag></Part>`,
      );
      const body = new TextEncoder().encode(
        `<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${list.join("")}</CompleteMultipartUpload>`,
      );
      const query = { uploadId: upload.id };
      const res = await send("POST", upload.key, {
        query,
        body,
        contentType: "application/xml",
        timeoutMs: COMPLETE_TIMEOUT_MS,
      });
      // The bucket may answer 200 first and say in the body that it failed.
      const text = await res.text();
      if (res.ok && !text.includes("<Error>")) return;
      const error = s3Error(res.ok ? 500 : res.status, text);
      // An earlier try made it and its answer was lost: the upload is gone and the object is there.
      if (error.code !== "not_found") throw error;
      const made = await send("HEAD", upload.key);
      if (made.ok) return;
      // Gone only when the bucket says so: one that can't answer now may well hold the object.
      throw made.status === 404 ? error : await fail(made);
    },
    async abort(upload) {
      const res = await send("DELETE", upload.key, { query: { uploadId: upload.id } });
      if (!res.ok && res.status !== 404) throw await fail(res);
    },
  };

  return {
    kind: "s3",
    parts,
    async put(key, body, { contentType }) {
      const res = await send("PUT", key, { body, contentType });
      if (!res.ok) throw await fail(res);
    },
    async get(key) {
      const res = await object(key);
      if (!res) return null;
      return {
        body: new Uint8Array(await res.arrayBuffer()),
        contentType: res.headers.get("content-type") ?? "application/octet-stream",
      };
    },
    async stream(key, range) {
      return (await object(key, STREAM_TIMEOUT_MS, range))?.body ?? null;
    },
    async delete(key) {
      const res = await send("DELETE", key);
      if (!res.ok && res.status !== 404) throw await fail(res);
    },
    async list(prefix, limit = 1000) {
      const res = await send("GET", "", {
        query: { "list-type": "2", prefix, "max-keys": String(Math.min(1000, limit)) },
      });
      if (!res.ok) throw await fail(res);
      const xml = await res.text();
      return [...xml.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => decodeXml(m[1] ?? "")).slice(0, limit);
    },
    async signedUrl(key, { expiresInSeconds, filename, contentType }) {
      return presign("GET", key, expiresInSeconds, {
        ...(filename ? { "response-content-disposition": attachmentDisposition(filename) } : {}),
        ...(contentType ? { "response-content-type": contentType } : {}),
      });
    },
    async signedPutUrl(key, { expiresInSeconds, contentType }) {
      return presign("PUT", key, expiresInSeconds, {}, { "content-type": contentType });
    },
  };
}
