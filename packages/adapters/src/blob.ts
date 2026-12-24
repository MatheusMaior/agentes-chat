/**
 * Object storage for files (artifact versions, uploads). Objects are private:
 * the app hands out short-lived signed URLs after its own org and visibility
 * checks, or streams the bytes itself when a store can't sign.
 *
 * Implementations: S3-compatible buckets (`createS3BlobStore`: Cloudflare R2,
 * AWS S3, MinIO, Wasabi…), a folder on the server's disk (`createDiskBlobStore`),
 * Postgres (`createPostgresBlobStore`, the fallback when neither is configured)
 * and memory (tests). Google Drive and OneDrive (OAuth into a folder the org
 * picks) are planned behind the same interface.
 */
export interface BlobStore {
  /** `s3`, `postgres`, `memory`… */
  readonly kind: string;
  put(key: string, body: Uint8Array, options: { contentType: string }): Promise<void>;
  get(key: string): Promise<{ body: Uint8Array; contentType: string } | null>;
  /**
   * The object's bytes as they are read (only `range`'s, both ends included, when given), where the store can;
   * without it, `get`.
   */
  stream?(key: string, range?: ByteRange): Promise<ReadableStream<Uint8Array> | null>;
  delete(key: string): Promise<void>;
  /** Keys under `prefix`, at most `limit` (default 1000). */
  list(prefix: string, limit?: number): Promise<string[]>;
  /** Everything under the folder `prefix` (ends with `/`) at once, folders included, where the store can. */
  deletePrefix?(prefix: string): Promise<void>;
  /**
   * A short-lived URL that downloads the object, or null when this store
   * can't sign (the server streams it instead). With `filename` it downloads
   * as an attachment of that name; with `contentType` it says it is that type.
   */
  signedUrl(
    key: string,
    options: { expiresInSeconds: number; filename?: string; contentType?: string },
  ): Promise<string | null>;
  /**
   * A short-lived URL that takes the object's bytes in one `PUT` with this `Content-Type`, so a big file goes straight
   * to the bucket; null (or absent) where `signedUrl` would be.
   */
  signedPutUrl?(key: string, options: { expiresInSeconds: number; contentType: string }): Promise<string | null>;
  /** Writing one object in parts (ADR 0328), so a big file is never whole in memory nor in one request. */
  readonly parts: BlobParts;
}

/** An object being written in parts: every part but the last is `partSize` bytes. */
export interface PartedUpload {
  key: string;
  /** What `BlobParts.start` returned: the bucket's upload id, or a name of the store's own. */
  id: string;
  partSize: number;
}

/** One part a store holds. `etag` is the bucket's; empty where the store has none. */
export interface StoredPart {
  /** From 1. */
  number: number;
  size: number;
  etag: string;
}

/** The object is there only after `complete`: until then `get`, `stream` and `list` don't know it. */
export interface BlobParts {
  start(key: string, options: { contentType: string }): Promise<string>;
  /** Keeps a part, over an earlier one of that number. A `StorageError` `not_found` once the upload ended. */
  put(upload: PartedUpload, number: number, body: Uint8Array): Promise<void>;
  /** A short-lived URL that takes one part in a `PUT`, straight to the bucket; null where `signedUrl` would be. */
  signedUrl(upload: PartedUpload, number: number, options: { expiresInSeconds: number }): Promise<string | null>;
  /** The parts kept so far, by number. A `StorageError` `not_found` once the upload ended. */
  list(upload: PartedUpload): Promise<StoredPart[]>;
  /** Makes the object of `parts` (all of `list`'s). Again after it was made: does nothing. */
  complete(upload: PartedUpload, parts: StoredPart[]): Promise<void>;
  /** Forgets the upload and its parts; nothing when it is gone already. */
  abort(upload: PartedUpload): Promise<void>;
}

export type StorageErrorCode =
  | "auth"
  | "bucket_missing"
  | "region"
  | "permission"
  | "network"
  | "not_found"
  | "invalid_endpoint"
  | "other";

/** A storage failure with a code the app can explain ("The key was not accepted"…). */
export class StorageError extends Error {
  constructor(
    readonly code: StorageErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "StorageError";
  }
}

/** Bytes `start` to `end` of an object, both included (`Range: bytes=start-end`). */
export interface ByteRange {
  start: number;
  end: number;
}

/** A file name safe in any header: non-ASCII, quotes and separators become `_`. */
const asciiName = (name: string) => name.replace(/[^\x20-\x7e]|["\\;]/g, "_");

/** `Content-Disposition: attachment` with the name as is (RFC 6266 `filename*`) and an ASCII fallback. */
export function attachmentDisposition(filename: string) {
  return `attachment; filename="${asciiName(filename)}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * Where blobs of one organization go. `storageConfigId` null = platform
 * storage (with a per-org key prefix). Every read and write goes through a
 * resolver; each stored object records the config it was written to, so a
 * switch never breaks old files.
 */
export interface BlobLocation {
  storageConfigId: string | null;
  store: BlobStore;
  /** Key prefix for new objects of this org in this store (ends with `/`). */
  prefix: string;
}

export interface BlobStoreResolver {
  /** Where new objects of `orgId` are written. */
  forOrg(orgId: string): Promise<BlobLocation>;
  /** The store an existing object was written to. */
  forConfig(orgId: string, storageConfigId: string | null): Promise<BlobStore>;
}

/** Platform storage for every org, with a per-org prefix (core default and tests). */
export function singleStoreResolver(store: BlobStore, root = "orgs"): BlobStoreResolver {
  return {
    async forOrg(orgId) {
      return { storageConfigId: null, store, prefix: `${root}/${orgId}/` };
    },
    async forConfig() {
      return store;
    },
  };
}

/** In-memory store (tests and local experiments). `signedUrl` returns a fake URL unless `sign: false`. */
export function createMemoryBlobStore(options: { sign?: boolean; kind?: string } = {}) {
  const objects = new Map<string, { body: Uint8Array; contentType: string }>();
  const uploads = new Map<string, { contentType: string; parts: Map<number, Uint8Array> }>();
  const store: BlobStore & { objects: typeof objects } = {
    kind: options.kind ?? "memory",
    objects,
    async put(key, body, { contentType }) {
      objects.set(key, { body: new Uint8Array(body), contentType });
    },
    async get(key) {
      const o = objects.get(key);
      return o ? { body: new Uint8Array(o.body), contentType: o.contentType } : null;
    },
    async delete(key) {
      objects.delete(key);
    },
    async list(prefix, limit = 1000) {
      return [...objects.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit);
    },
    async signedUrl(key, { expiresInSeconds }) {
      if (options.sign === false) return null;
      return `memory://${encodeURIComponent(key)}?expires=${expiresInSeconds}`;
    },
    async signedPutUrl(key, { expiresInSeconds }) {
      if (options.sign === false) return null;
      return `memory://${encodeURIComponent(key)}?put&expires=${expiresInSeconds}`;
    },
    parts: {
      async start(key, { contentType }) {
        uploads.set(key, { contentType, parts: new Map() });
        return "memory";
      },
      async put({ key }, number, body) {
        const upload = uploads.get(key);
        if (!upload) throw new StorageError("not_found", "no such upload");
        upload.parts.set(number, new Uint8Array(body));
      },
      async signedUrl() {
        return null;
      },
      async list({ key }) {
        const upload = uploads.get(key);
        if (!upload) throw new StorageError("not_found", "no such upload");
        return [...upload.parts]
          .map(([number, b]) => ({ number, size: b.length, etag: "" }))
          .sort((a, b) => a.number - b.number);
      },
      async complete({ key }, parts) {
        const upload = uploads.get(key);
        if (!upload) {
          if (objects.has(key)) return;
          throw new StorageError("not_found", "no such upload");
        }
        const body = Buffer.concat(parts.map((p) => upload.parts.get(p.number) ?? new Uint8Array()));
        objects.set(key, { body: new Uint8Array(body), contentType: upload.contentType });
        uploads.delete(key);
      },
      async abort({ key }) {
        uploads.delete(key);
      },
    },
  };
  return store;
}
