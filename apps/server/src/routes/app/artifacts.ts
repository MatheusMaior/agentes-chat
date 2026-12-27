import { and, eq, schema } from "@agenteschat/db";
import {
  ARTIFACT_LIMITS,
  ARTIFACT_PAGE_MAX,
  type ArtifactDeps,
  type ArtifactView,
  addFileVersion,
  answerChoices,
  artifactDownload,
  artifactFile,
  BLOCK_REPLY_CHARS,
  BLOCK_STATE_KEYS,
  countArtifacts,
  createArtifact,
  createFileArtifact,
  createFolder,
  DRAW_OPTIONS,
  deleteArtifact,
  deleteFolder,
  drawBlock,
  driveZip,
  getArtifact,
  getBlockState,
  getChoices,
  getPoll,
  keepBlock,
  listArtifacts,
  listArtifactVersions,
  listDeletedArtifacts,
  listFolders,
  MAX_MESSAGE_LENGTH,
  moveArtifacts,
  openFileConversation,
  purgeArtifactNow,
  renameArtifact,
  replyToBlock,
  requireLiveFile,
  restoreArtifact,
  type StoredDownload,
  setBlockState,
  setFileAccess,
  setFileSharing,
  setFileWave,
  storedArtifactFile,
  updateArtifact,
  updateFolder,
  ValidationError,
  votePoll,
  withPersonFacts,
  zipStream,
} from "@agenteschat/engine";
import { DRIVE_ZIP_IDS } from "@agenteschat/tokens/files";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { etagMatches, rangedResponse, storedResponse } from "../../http/byte-range";
import { apiError, errorResponse } from "../../http/errors";
import {
  type AppDeps,
  attachmentHeaders,
  body,
  createAppRouter,
  errors,
  json,
  MULTIPART_SLACK_BYTES,
  noContent,
  OrgParams,
  requireSession,
  security,
  zipHeaders,
} from "./context";
import { exportLive, exportsLive } from "./live-engine";

const tags = ["Drive"];
const Kind = z.enum([
  "document",
  "table",
  "diff",
  "html",
  "diagram",
  "file",
  "block",
  "poll",
  "choices",
  "spreadsheet",
  "slides",
  "canvas",
]);
const Author = z.object({ type: z.enum(["agent", "person"]), id: z.string() });

/** A comma-separated list in a query string, each item read by `item` (at most 50). */
const csv = <T>(description: string, item: z.ZodType<T, string>, max = 50) =>
  z
    .string()
    .max(max * 80)
    .optional()
    .transform((v) =>
      v
        ?.split(",")
        .map((x) => x.trim())
        .filter(Boolean),
    )
    .pipe(z.array(item).max(max).optional())
    .openapi({ description, type: "string" });
const AuthorKey = z
  .string()
  .regex(/^(agent|person):[\w-]{1,100}$/)
  .transform((v) => {
    const [type, id] = v.split(":") as ["agent" | "person", string];
    return { type, id };
  });

/** What people send as a file's content; the document stays first (`Content` returns it as a live file's). */
const textContents = [
  z.object({ kind: z.literal("document"), markdown: z.string() }),
  z.object({ kind: z.literal("table"), columns: z.array(z.string()), rows: z.array(z.array(z.string())) }),
  z.object({ kind: z.literal("diff"), files: z.array(z.object({ path: z.string(), patch: z.string() })) }),
  z.object({ kind: z.literal("diagram"), mermaid: z.string() }),
  z.object({ kind: z.literal("html"), html: z.string() }),
] as const;

/** What people send to create or edit: never a `file` (those are uploads). */
const ContentInput = z.discriminatedUnion("kind", [...textContents]).openapi("ArtifactContentInput");

const FileContent = z
  .object({
    kind: z.literal("file"),
    name: z.string().openapi({ description: "Original file name." }),
    contentType: z.string(),
    size: z.number().openapi({ description: "Bytes." }),
    sha256: z.string(),
    text: z.string().optional().openapi({ description: "Small UTF-8 text files only (≤ 40k characters)." }),
    width: z.number().int().optional().openapi({ description: "A picture's width in pixels, when known." }),
    height: z.number().int().optional().openapi({ description: "A picture's height in pixels, when known." }),
    wave: z
      .object({ peaks: z.array(z.number()), durationMs: z.number().int() })
      .optional()
      .openapi({ description: "An audio file's wave (0–1) and length, once an app measured it." }),
  })
  .openapi("ArtifactFileContent", {
    description: "An uploaded file as is: metadata only; the bytes come from the download link.",
  });

/** A live file's preview (`@agenteschat/live`'s, typed there): what the apps draw on its card. */
function livePreview(what: string) {
  return z.any().openapi({ type: "object", description: `What its card draws: ${what}.` });
}

const Content = z
  .discriminatedUnion("kind", [
    // A document is a live file (ADR 0200): its card's preview, and its Markdown for the apps that show it read-only.
    z.object({
      kind: z.literal("document"),
      markdown: z.string(),
      preview: livePreview("its first blocks, how many it has and where it came from"),
    }),
    ...textContents.slice(1),
    FileContent,
    z.object({
      kind: z.literal("block"),
      // Checked by the engine (`parseBlockSpec`); typed loosely here, since the spec's own type nests too deep for zod.
      spec: z.any().optional().openapi({
        type: "object",
        description: "The block's parts, data and formulas, drawn by the apps (ADR 0113). Either this or html.",
      }),
      html: z
        .string()
        .optional()
        .openapi({ description: "The agent's own page, which runs only when a person opens it. Either this or spec." }),
      subtitle: z.string().optional(),
    }),
    z.object({
      kind: z.literal("poll"),
      question: z.string(),
      options: z.array(z.string()),
      multiple: z.boolean(),
    }),
    z.object({
      kind: z.literal("choices"),
      questions: z.array(
        z.object({
          question: z.string(),
          options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
        }),
      ),
    }),
    // Live files (ADR 0196 §7): a small preview for cards and the Drive, never the whole document (`…/live`).
    z.object({ kind: z.literal("spreadsheet"), preview: livePreview("the top-left cells of its first sheet") }),
    z.object({ kind: z.literal("slides"), preview: livePreview("its theme, how many slides and the first one") }),
    z.object({ kind: z.literal("canvas"), preview: livePreview("its bounds and its first shapes") }),
  ])
  .openapi("ArtifactContent");

/** A file in one request (multipart): at most 256 MB. A larger one goes in parts (`file-uploads.ts`, ADR 0328). */
const fileField = z.any().openapi({ type: "string", format: "binary", description: "The file (≤ 256 MB)." });
const multipart = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { "multipart/form-data": { schema } },
});

const Audience = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("workspace") }),
    z.object({
      kind: z.literal("channel"),
      name: z.string(),
      private: z.boolean(),
      outside: z.literal(true).optional().openapi({
        description: "I don't read the channel: the file was shared with me (ADR 0157), so it can't be opened.",
      }),
    }),
    z.object({
      kind: z.literal("dm"),
      with: Author.nullable().openapi({ description: "The other participant." }),
      gone: z.literal(true).optional().openapi({
        description: "The other side is an archived agent or a person who left: the DM can't be opened.",
      }),
      between: z.array(Author).optional().openapi({
        description: "I'm not in the DM, the file was shared with me (ADR 0157): its sides, and no `with`.",
      }),
    }),
  ])
  .openapi("ArtifactAudience", { description: "Who can see the file, from the conversation it came from." });

const Sharing = z
  .object({
    mode: z.enum(["conversation", "people", "everyone"]),
    userIds: z.array(z.string()).max(200),
    roleIds: z.array(z.string()).max(200),
  })
  .openapi("ArtifactSharing", {
    description:
      "Who sees it on top of its conversation (ADR 0157): nobody more, the people and roles listed (and administrators), or the whole workspace. A file of the Drive itself lives with its maker: `conversation` is its maker alone (and administrators).",
  });

const Level = z.enum(["none", "view", "edit"]);
const AccessRow = z.object({ id: z.string(), level: z.enum(["view", "edit"]) });
const AccessShape = {
  place: z.enum(["view", "edit"]).openapi({
    description:
      "Who reads it where it lives: a conversation's readers. A file of the Drive itself has its maker there, who always edits.",
  }),
  workspace: Level.openapi({ description: "Everyone in the workspace." }),
  users: z.array(AccessRow).max(200),
  roles: z.array(AccessRow).max(200),
  agents: Level.openapi({
    description: "Every agent (a file of the Drive) or the agents where it lives (a file in a conversation).",
  }),
  agentRows: z.array(AccessRow).max(200),
};
const Access = z
  .object({
    ...AccessShape,
    limited: z.boolean().openapi({ description: "Someone who sees it only reads it." }),
  })
  .openapi("ArtifactAccess", {
    description:
      "Who sees and who edits a file (ADR 0202), row by row as Compartilhar shows it. Administrators always see and edit; the agent that made a file always edits it.",
  });

/** Where a live file's conversation lives (ADR 0199): the chat's routes read and post to this thread. */
const FileConversationRef = z
  .object({
    channelId: z.uuid().openapi({ description: "The conversation's own channel (kind `file`): the chat's routes." }),
    rootId: z.uuid().openapi({ description: "The thread's root: replies go to it (`threadId`)." }),
  })
  .openapi("FileConversationRef");

const FileConversation = FileConversationRef.extend({
  count: z.number().int().openapi({ description: "Messages in it." }),
  lastAt: z.string().nullable(),
  participants: z.array(Author).openapi({ description: "The first ones to write, oldest first (at most 5)." }),
  working: z.boolean().openapi({ description: "An agent's turn is live in it." }),
}).openapi("FileConversation");

export const Artifact = z
  .object({
    id: z.uuid(),
    kind: Kind,
    title: z.string(),
    version: z.number(),
    channelId: z.uuid().nullable(),
    threadId: z.uuid().nullable(),
    createdBy: Author,
    updatedBy: Author,
    createdAt: z.string(),
    updatedAt: z.string(),
    canEdit: z.boolean(),
    untrusted: z.boolean().openapi({
      description:
        "HTML and files: never rendered on the app's origin (sandboxed iframe on another origin, or download).",
    }),
    inDrive: z.boolean().openapi({ description: "False for a block or a poll, which live in their conversation." }),
    canDelete: z.boolean().openapi({ description: "I may move it to the trash (and restore it)." }),
    audience: Audience,
    sharing: Sharing,
    access: Access,
    myAccess: z.enum(["view", "edit"]).openapi({
      description: "What its access lets me do: `view` is read only (with Pedir para editar).",
    }),
    canShare: z.boolean().openapi({
      description:
        "I may change its sharing: it lives in a conversation not everyone reads, and I read it there; or it is a file of the Drive itself, and I made it or I'm an administrator.",
    }),
    conversation: FileConversation.nullable().optional().openapi({
      description:
        "A live file's conversation (ADR 0199), once someone opened or wrote in it; null until then and for other kinds.",
    }),
    folderId: z.uuid().nullable().openapi({ description: "The Drive folder it is in; null = the top level." }),
  })
  .openapi("Artifact");

const Folder = z
  .object({
    id: z.uuid(),
    name: z.string(),
    parentId: z.uuid().nullable(),
    createdBy: Author,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("DriveFolder");
const FolderParams = OrgParams.extend({ folderId: z.uuid() });
const FolderName = z.string().trim().min(1).max(120);

export const Poll = z
  .object({
    id: z.string(),
    closesAt: z.string(),
    closedAt: z.string().nullable(),
    people: z.number().openapi({ description: "How many people can answer." }),
    votes: z.array(z.object({ userId: z.string(), option: z.number() })),
  })
  .openapi("Poll");

export const BlockState = z
  .object({
    id: z.string(),
    version: z.number(),
    state: z.record(z.string(), z.unknown()),
    changes: z.record(
      z.string(),
      z.object({
        by: z.string(),
        name: z.string(),
        at: z.string(),
        drawn: z.number().optional().openapi({ description: "Drawn by the server among this many options." }),
      }),
    ),
    rev: z.number().openapi({ description: "Goes up on every change: keep the newest." }),
  })
  .openapi("BlockState");

export const Choices = z
  .object({
    id: z.string(),
    answer: z
      .object({
        userId: z.string(),
        picks: z.array(z.number()).openapi({
          description:
            "The option picked for each question, in order. One past the question's last option: a written answer (`others`).",
        }),
        messageId: z.string().nullable(),
        at: z.string(),
        others: z
          .array(z.string().nullable())
          .optional()
          .openapi({ description: "What was written for each question answered in words (null for a picked option)." }),
      })
      .nullable(),
  })
  .openapi("Choices");

export const ArtifactDetail = Artifact.extend({
  shownVersion: z.number(),
  content: Content,
  versioned: z.boolean().openapi({
    description: "It keeps versions (a history, new versions): false for a snapshot such as a screenshot.",
  }),
}).openapi("ArtifactDetail");

const ArtifactParams = OrgParams.extend({ artifactId: z.uuid() });
const VersionQuery = z.object({ version: z.coerce.number().int().min(1).optional() });

/**
 * What a download may be turned into: a table's CSV, a diff's patch, a document's PDF, Word or Markdown file (ADR
 * 0200), and a live file's Office file, CSV, PDF or (a canvas) JSON (ADR 0198).
 */
const FILE_FORMATS = ["csv", "patch", "pdf", "docx", "xlsx", "pptx", "json", "md"] as const;
/** What a live file downloads as when no format is asked: what other apps open (ADR 0198); a canvas, its JSON. */
const LIVE_DOWNLOAD: Partial<Record<string, "xlsx" | "pptx">> = { spreadsheet: "xlsx", slides: "pptx" };
/** What `exportLive` writes of a live file as it stands now (ADR 0198). */
const LIVE_EXPORTS = ["xlsx", "csv", "pptx", "pdf"] as const;
/** Zips a person may ask for: each is read and packed by the server as it goes. */
const ZIPS_PER_HOUR = { limit: 20, windowMs: 3600_000 };
/** How long the bucket's link a download is sent to lives. */
const FILE_LINK_TTL_SECONDS = 3600;

/**
 * A version's stored bytes. A download (a navigation) goes to the bucket's signed link. Everything else gets the
 * bytes from us, read in parts as they go: a script's fetch (the previews: the bucket may allow no CORS), apps that
 * send no fetch metadata, and a video or a sound in the page. Those never go to the bucket's own address, which some
 * networks refuse (its TLS reset by name) while ours stays reachable: an element sent there sat black or failed,
 * while the same file played from us in the viewer. An asked version never changes, so it is cached for good; the
 * newest is checked again each time.
 */
async function storedFile(c: Context, file: StoredDownload, versioned: boolean) {
  if (c.req.header("sec-fetch-mode") === "navigate") {
    const url = await file.store.signedUrl(file.key, {
      expiresInSeconds: FILE_LINK_TTL_SECONDS,
      filename: file.filename,
      contentType: file.contentType,
    });
    if (url) {
      return new Response(null, { status: 302, headers: { location: url, "cache-control": "private, no-store" } });
    }
  }
  const etag = `"${file.sha256}"`;
  const headers = {
    ...attachmentHeaders(file),
    // no-transform: no proxy rewrites the bytes (Cloudflare's email obfuscation edits text/html).
    "cache-control": versioned
      ? "private, max-age=31536000, immutable, no-transform"
      : "private, no-cache, no-transform",
    etag,
  };
  if (etagMatches(c.req.header("if-none-match"), etag)) return new Response(null, { status: 304, headers });
  // A part of another version than the one the client holds (`If-Range`) would mix two files: the whole one instead.
  const ifRange = c.req.header("if-range");
  return storedResponse(file, ifRange && ifRange !== etag ? undefined : c.req.header("range"), headers);
}

/**
 * The Drive: files people and agents make (documents, tables, diffs, HTML
 * pages, diagrams, uploaded files), visible like the channel they came
 * from. Content lives in the org's storage; downloads are short-lived
 * signed links.
 */
export function artifactRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  // Uploads: the bytes are counted as they arrive, so a request that states no length is held to the same size.
  const sizeGuard = bodyLimit({
    maxSize: ARTIFACT_LIMITS.fileBytes + MULTIPART_SLACK_BYTES,
    onError: (c) => {
      const maxMb = ARTIFACT_LIMITS.fileBytes / 1024 / 1024;
      return apiError(c, 413, "artifact.file_too_large", `The file is too large (max ${maxMb} MB)`, { maxMb });
    },
  });
  app.use("/organizations/:orgId/artifacts/files", sizeGuard);
  app.use("/organizations/:orgId/artifacts/:artifactId/files", sizeGuard);
  /** The `file` field of an upload, checked, as bytes. */
  const uploaded = async (value: unknown) => {
    if (!(value instanceof File))
      throw new ValidationError("send the file in the field file", "artifact.file_required");
    if (value.size > ARTIFACT_LIMITS.fileBytes) {
      const maxMb = ARTIFACT_LIMITS.fileBytes / 1024 / 1024;
      throw new ValidationError(`the file is too large (max ${maxMb} MB)`, "artifact.file_too_large", { maxMb });
    }
    return { name: value.name, contentType: value.type || null, bytes: new Uint8Array(await value.arrayBuffer()) };
  };
  const artifacts = (): ArtifactDeps => {
    const a = deps.extras?.artifacts;
    if (!a) throw new Error("artifacts are not configured on this server");
    return a;
  };
  const liveDeps = () => {
    const a = deps.extras?.liveDeps;
    if (!a) throw new Error("live files are not configured on this server");
    return a;
  };
  const person = (userId: string) => ({ type: "person" as const, userId });
  /** One file with what the viewer may do with it and who can see it. */
  const withFacts = async <T extends ArtifactView>(userId: string, orgId: string, a: T) => {
    const [out] = await withPersonFacts(db, userId, orgId, [a]);
    if (!out) throw new Error("withPersonFacts returned nothing for one file");
    return out;
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/artifacts",
      tags,
      security,
      summary: "Files you can see, newest update first",
      request: {
        params: OrgParams,
        query: z.object({
          q: z.string().max(200).optional(),
          kind: Kind.optional(),
          kinds: csv("Comma-separated kinds: any of them.", Kind),
          channelId: z.uuid().optional(),
          channelIds: csv("Comma-separated channel or DM ids: in any of them.", z.uuid()),
          authorType: z.enum(["agent", "person"]).optional(),
          authorId: z.string().optional(),
          /** With `authorType`/`authorId`: made or changed by them (any version), not only made. */
          changed: z.literal("1").optional(),
          authors: csv(
            "Comma-separated `agent:<id>` or `person:<id>`: made or last changed by any of them.",
            AuthorKey,
          ),
          who: z.enum(["agents", "people"]).optional().openapi({ description: "Made by an agent or by a person." }),
          sort: z.enum(["recent", "name", "kind"]).optional(),
          folder: z
            .union([z.literal("root"), z.uuid()])
            .optional()
            .openapi({ description: "In this Drive folder, or `root` for the top level. Absent: anywhere." }),
          cursor: z
            .string()
            .regex(/^\d{1,7}$/)
            .optional()
            .openapi({ description: "`nextCursor` of the page before." }),
          limit: z.coerce.number().int().min(1).max(ARTIFACT_PAGE_MAX).optional(),
          counts: z
            .enum(["0", "1"])
            .optional()
            .openapi({ description: "Pass `0` to omit per-kind counts on the first page." }),
        }),
      },
      responses: {
        200: json(
          z.object({
            artifacts: z.array(Artifact),
            nextCursor: z.string().nullable().openapi({ description: "Where the next page starts; null at the end." }),
            counts: z
              .record(z.string(), z.number().int())
              .optional()
              .openapi({ description: "First page only: how many files per kind for these filters, kinds left out." }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const userId = c.get("user").id;
      const query = c.req.valid("query");
      const author = query.authorType && query.authorId ? { type: query.authorType, id: query.authorId } : undefined;
      const filters = {
        q: query.q,
        kind: query.kind,
        kinds: query.kinds,
        channelId: query.channelId,
        channelIds: query.channelIds,
        authors: query.authors,
        who: query.who,
        ...(query.folder ? { folderId: query.folder === "root" ? null : query.folder } : {}),
        ...(query.changed ? { changedBy: author } : { author }),
      };
      const limit = query.limit ?? 100;
      const offset = Number(query.cursor ?? 0);
      const rows = await listArtifacts(db, person(userId), orgId, {
        ...filters,
        sort: query.sort,
        limit: limit + 1,
        offset,
      });
      const page = rows.slice(0, limit);
      const wantCounts = !query.cursor && query.counts !== "0";
      const [artifacts, counts] = await Promise.all([
        withPersonFacts(db, userId, orgId, page),
        wantCounts ? countArtifacts(db, person(userId), orgId, filters) : Promise.resolve(undefined),
      ]);
      return c.json(
        {
          artifacts,
          nextCursor: rows.length > limit ? String(offset + limit) : null,
          ...(counts !== undefined ? { counts } : {}),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts",
      tags,
      security,
      summary: "Create a file (in the Drive, or in a channel you belong to)",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            title: z.string().min(1).max(200),
            channelId: z.uuid().nullable().optional(),
            folderId: z.uuid().nullable().optional(),
            content: ContentInput,
          }),
        ),
      },
      responses: { 201: json(ArtifactDetail, "Created"), ...errors },
    }),
    async (c) => {
      const userId = c.get("user").id;
      const { orgId } = c.req.valid("param");
      const created = await createArtifact(artifacts(), person(userId), orgId, c.req.valid("json"));
      return c.json(await withFacts(userId, orgId, created), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/files",
      tags,
      security,
      summary:
        "Upload a file as is (any type, ≤ 256 MB here, larger in parts through /uploads) to the Drive, or to a channel you belong to",
      request: {
        params: OrgParams,
        body: multipart(
          z.object({
            file: fileField,
            title: z.string().max(200).optional().openapi({ description: "Default: the file name." }),
            channelId: z.uuid().optional(),
            threadId: z.uuid().optional(),
            folderId: z.uuid().optional().openapi({ description: "A Drive folder to put it in." }),
          }),
        ),
      },
      responses: { 201: json(ArtifactDetail, "Created"), 413: errorResponse("The file is too large"), ...errors },
    }),
    async (c) => {
      const form = c.req.valid("form");
      const file = await uploaded(form.file);
      const userId = c.get("user").id;
      const { orgId } = c.req.valid("param");
      const created = await createFileArtifact(artifacts(), person(userId), orgId, {
        ...file,
        title: form.title?.trim() || file.name,
        channelId: form.channelId ?? null,
        threadId: form.threadId ?? null,
        folderId: form.folderId ?? null,
      });
      return c.json(await withFacts(userId, orgId, created), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/{artifactId}/files",
      tags,
      security,
      summary: "Upload a new version of a file (≤ 256 MB here, larger in parts through /uploads)",
      request: {
        params: ArtifactParams,
        body: multipart(z.object({ file: fileField, note: z.string().max(500).optional() })),
      },
      responses: { 200: json(ArtifactDetail), 413: errorResponse("The file is too large"), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const form = c.req.valid("form");
      const file = await uploaded(form.file);
      const userId = c.get("user").id;
      const saved = await addFileVersion(artifacts(), person(userId), orgId, artifactId, {
        ...file,
        note: form.note ?? null,
      });
      return c.json(await withFacts(userId, orgId, saved), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/artifacts/{artifactId}",
      tags,
      security,
      summary: "A file at a version (default: latest), with content",
      request: { params: ArtifactParams, query: VersionQuery },
      responses: { 200: json(ArtifactDetail), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const { version } = c.req.valid("query");
      const userId = c.get("user").id;
      return c.json(
        await withFacts(userId, orgId, await getArtifact(artifacts(), person(userId), orgId, artifactId, version)),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/{artifactId}/conversation",
      tags,
      security,
      summary:
        "Open a live file's conversation (made on first use): its channel and thread root, for the chat's routes",
      description:
        "Whoever reads the file reads and writes there (ADR 0199). 404 for a file you don't read or in the trash, 400 `artifact.no_conversation` for a kind without one.",
      request: { params: ArtifactParams },
      responses: { 200: json(FileConversationRef), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      return c.json(await openFileConversation(artifacts(), c.get("user").id, orgId, artifactId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/artifacts/{artifactId}/versions",
      tags,
      security,
      summary: "Versions, newest first, with who made each and why",
      request: { params: ArtifactParams },
      responses: {
        200: json(
          z.object({
            versions: z.array(
              z.object({ version: z.number(), author: Author, note: z.string().nullable(), createdAt: z.string() }),
            ),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const versions = await listArtifactVersions(artifacts(), person(c.get("user").id), orgId, artifactId);
      return c.json({ versions }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/{artifactId}/versions",
      tags,
      security,
      summary: "Save a new version (documents and tables; files: upload to …/files); a stale baseVersion is 409",
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            content: ContentInput,
            note: z.string().max(500).nullable().optional(),
            baseVersion: z.number().int().min(1),
            title: z.string().min(1).max(200).optional(),
          }),
        ),
      },
      responses: { 200: json(ArtifactDetail), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const userId = c.get("user").id;
      const saved = await updateArtifact(artifacts(), person(userId), orgId, artifactId, c.req.valid("json"));
      return c.json(await withFacts(userId, orgId, saved), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/artifacts/{artifactId}/download",
      tags,
      security,
      summary: "A short-lived download link (signed by the bucket, or served by us)",
      request: { params: ArtifactParams, query: VersionQuery },
      responses: { 200: json(z.object({ url: z.string(), expiresAt: z.string() })), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const { version } = c.req.valid("query");
      return c.json(await artifactDownload(artifacts(), c.get("user").id, orgId, artifactId, version), 200);
    },
  );

  /**
   * A live file (ADR 0196) as it stands now, as an Office file, a CSV or a PDF (`exportLive`, ADR 0198): the format
   * asked, else its kind's own. Null for any other file, a canvas's own JSON and a version, which `artifactFile`
   * writes (as it does every export where the engine writes none itself). Who doesn't read the file gets "not found"
   * here too.
   */
  const liveExport = async (userId: string, orgId: string, artifactId: string, asked: string | undefined) => {
    if (asked === "patch" || asked === "docx" || asked === "json" || !exportsLive()) return null;
    if (!z.uuid().safeParse(orgId).success || !z.uuid().safeParse(artifactId).success) return null;
    const [row] = await db
      .select({ kind: schema.artifacts.kind })
      .from(schema.artifacts)
      .where(and(eq(schema.artifacts.id, artifactId), eq(schema.artifacts.orgId, orgId)));
    const kind = row?.kind as string | undefined;
    if (kind !== "spreadsheet" && kind !== "slides" && kind !== "canvas") return null;
    const format = LIVE_EXPORTS.find((f) => f === asked) ?? LIVE_DOWNLOAD[kind];
    if (!format) return null;
    await requireLiveFile(artifacts(), person(userId), orgId, artifactId);
    return exportLive(liveDeps(), userId, orgId, artifactId, format);
  };

  // The bytes, always as an attachment (HTML and uploaded files are never rendered on our origin): a version's stored
  // bytes (`storedFile`), or what is made of it. A live file downloads as an Office file, a CSV or a PDF of how it
  // stands now (ADR 0198).
  app.get("/organizations/:orgId/artifacts/:artifactId/file", async (c) => {
    const version = c.req.query("version");
    const asked = FILE_FORMATS.find((f) => f === c.req.query("format"));
    const userId = c.get("user").id;
    const orgId = c.req.param("orgId");
    const artifactId = c.req.param("artifactId");
    const exported = version ? null : await liveExport(userId, orgId, artifactId, asked);
    const at = version ? Number(version) : undefined;
    const stored = exported || asked ? null : await storedArtifactFile(artifacts(), userId, orgId, artifactId, at);
    if (stored) return storedFile(c, stored, at !== undefined);
    const file =
      exported ?? (await artifactFile(artifacts(), userId, orgId, artifactId, { version: at, format: asked }));
    // In parts when asked (a video starts at once and jumps without the whole file first).
    return rangedResponse(file.body, c.req.header("range"), {
      ...attachmentHeaders(file),
      "cache-control": "private, no-store, no-transform",
    });
  });

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/artifacts/{artifactId}/sharing",
      tags,
      security,
      summary:
        "Who sees a file on top of its conversation (Compartilhar); whoever reads it there may change it, a Drive file's maker and administrators",
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            mode: z.enum(["conversation", "people", "everyone"]),
            userIds: z.array(z.string()).max(200).optional(),
            roleIds: z.array(z.string()).max(200).optional(),
          }),
        ),
      },
      responses: { 200: json(Artifact), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const userId = c.get("user").id;
      const saved = await setFileSharing(artifacts(), userId, orgId, artifactId, c.req.valid("json"));
      return c.json(await withFacts(userId, orgId, saved), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/artifacts/{artifactId}/access",
      tags,
      security,
      summary:
        "Who sees and who edits a file, people, roles and agents (Compartilhar with levels); whoever may share it and edits it may change it",
      request: { params: ArtifactParams, body: body(z.object(AccessShape)) },
      responses: { 200: json(Artifact), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const userId = c.get("user").id;
      const saved = await setFileAccess(artifacts(), userId, orgId, artifactId, c.req.valid("json"));
      return c.json(await withFacts(userId, orgId, saved), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/{artifactId}/keep",
      tags,
      security,
      summary: "Keep a block in the Drive (it lives only in its conversation until then)",
      request: { params: ArtifactParams },
      responses: { 200: json(Artifact), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const userId = c.get("user").id;
      return c.json(await withFacts(userId, orgId, await keepBlock(artifacts(), userId, orgId, artifactId)), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/{artifactId}/reply",
      tags,
      security,
      summary: "Send a block's answer to the agent that made it, as the person's own message",
      description: "The apps show this exact text beside the button, outside the block, before it goes.",
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            text: z.string().min(1).max(BLOCK_REPLY_CHARS),
            clientId: z.string().max(64).nullable().optional(),
          }),
        ),
      },
      responses: {
        201: json(z.object({ id: z.string() })),
        ...errors,
        429: errorResponse("Too many messages (`rate_limited`)"),
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const user = c.get("user");
      const limit = await deps.adapters.rateLimiter.consume(`post:${user.id}`, { limit: 30, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      const message = await replyToBlock(
        {
          ...artifacts(),
          pubsub: deps.adapters.pubsub,
          judge: deps.extras?.context?.judge,
          talker: deps.extras?.talker,
        },
        user.id,
        orgId,
        artifactId,
        c.req.valid("json"),
      );
      deps.wakeWorkers?.();
      return c.json({ id: message.id }, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/artifacts/{artifactId}/wave",
      tags,
      security,
      summary: "Keep an audio file's wave and length, measured by the first app that played it (kept once)",
      request: {
        params: ArtifactParams,
        query: z.object({ version: z.coerce.number().int().min(1) }),
        body: body(
          z.object({
            peaks: z.array(z.number().min(0).max(1)).max(200),
            durationMs: z.number().int().positive(),
          }),
        ),
      },
      responses: {
        200: json(z.object({ peaks: z.array(z.number()), durationMs: z.number().int() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const { version } = c.req.valid("query");
      const wave = await setFileWave(
        artifacts(),
        person(c.get("user").id),
        orgId,
        artifactId,
        version,
        c.req.valid("json"),
      );
      return c.json(wave, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/blocks/{artifactId}/state",
      tags,
      security,
      summary: "What a live block shows, the same for everyone in its conversation (ADR 0113)",
      request: { params: ArtifactParams, query: z.object({ version: z.coerce.number().int().min(1) }) },
      responses: { 200: json(BlockState), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const { version } = c.req.valid("query");
      return c.json(await getBlockState(artifacts(), c.get("user").id, orgId, artifactId, version), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/blocks/{artifactId}/state",
      tags,
      security,
      summary: "Set values in a live block, for everyone who sees it",
      description: "Merged into the block's state; everyone in the conversation gets `block.state`.",
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            version: z.number().int().min(1),
            values: z.record(z.string().max(64), z.unknown()).refine((v) => Object.keys(v).length <= BLOCK_STATE_KEYS),
          }),
        ),
      },
      responses: { 200: json(BlockState), ...errors, 429: errorResponse("Too many changes (`rate_limited`)") },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const user = c.get("user");
      const limit = await deps.adapters.rateLimiter.consume(`block:${user.id}`, { limit: 60, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      return c.json(await setBlockState(artifacts(), user.id, orgId, artifactId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/blocks/{artifactId}/draw",
      tags,
      security,
      summary: "Draw one of the options at random for a live block, once, the same for everyone",
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            version: z.number().int().min(1),
            name: z.string().min(1).max(64),
            options: z
              .array(z.union([z.string().max(200), z.number()]))
              .min(2)
              .max(DRAW_OPTIONS),
          }),
        ),
      },
      responses: { 200: json(BlockState), ...errors, 429: errorResponse("Too many changes (`rate_limited`)") },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const user = c.get("user");
      const limit = await deps.adapters.rateLimiter.consume(`block:${user.id}`, { limit: 60, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      return c.json(await drawBlock(artifacts(), user.id, orgId, artifactId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/polls/{artifactId}",
      tags,
      security,
      summary: "A vote in a conversation: who marked what, and when it closes",
      request: { params: ArtifactParams },
      responses: { 200: json(Poll), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      return c.json(await getPoll(artifacts(), c.get("user").id, orgId, artifactId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/polls/{artifactId}/vote",
      tags,
      security,
      summary: "Mark options in a vote, replacing your last choice (empty takes it back)",
      request: {
        params: ArtifactParams,
        body: body(z.object({ options: z.array(z.number().int().min(0)).max(8) })),
      },
      responses: { 200: json(Poll), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      return c.json(await votePoll(artifacts(), c.get("user").id, orgId, artifactId, c.req.valid("json").options), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/choices/{artifactId}",
      tags,
      security,
      summary: "A choice card in a conversation: its answer, once someone picked (ADR 0124)",
      request: { params: ArtifactParams },
      responses: { 200: json(Choices), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      return c.json(await getChoices(artifacts(), c.get("user").id, orgId, artifactId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/choices/{artifactId}/answer",
      tags,
      security,
      summary:
        "Answer a choice card: one option per question, or a written answer, sent to its agent as the person's own message",
      description:
        'Once: the first answer in wins (409 `choices.answered` after that); 403 to someone the agent does not answer. A question answered in words ("Outra resposta") takes the pick one past its last option and the text at its place in `others`.',
      request: {
        params: ArtifactParams,
        body: body(
          z.object({
            picks: z.array(z.number().int().min(0)).min(1).max(ARTIFACT_LIMITS.choiceQuestions),
            others: z
              .array(z.string().max(MAX_MESSAGE_LENGTH).nullable())
              .max(ARTIFACT_LIMITS.choiceQuestions)
              .nullable()
              .optional(),
            clientId: z.string().max(64).nullable().optional(),
          }),
        ),
      },
      responses: {
        200: json(z.object({ choices: Choices, messageId: z.string() })),
        ...errors,
        429: errorResponse("Too many messages (`rate_limited`)"),
      },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const user = c.get("user");
      const limit = await deps.adapters.rateLimiter.consume(`post:${user.id}`, { limit: 30, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      const out = await answerChoices(
        {
          ...artifacts(),
          pubsub: deps.adapters.pubsub,
          judge: deps.extras?.context?.judge,
          talker: deps.extras?.talker,
        },
        user.id,
        orgId,
        artifactId,
        c.req.valid("json"),
      );
      deps.wakeWorkers?.();
      return c.json({ choices: out.choices, messageId: out.message.id }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/artifacts/{artifactId}",
      tags,
      security,
      summary:
        "Delete a file (who created it, who asked the agent, the agent's owner, or an admin). Restorable for 30 days",
      request: { params: ArtifactParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      await deleteArtifact(artifacts(), c.get("user").id, orgId, artifactId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/{artifactId}/restore",
      tags,
      security,
      summary: "Restore a deleted file (within 30 days)",
      request: { params: ArtifactParams },
      responses: { 200: json(z.object({ id: z.uuid(), title: z.string() }).passthrough()), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      return c.json(await restoreArtifact(artifacts(), c.get("user").id, orgId, artifactId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/artifacts-trash",
      tags,
      security,
      summary: "Lixeira: files deleted in the last 30 days that I may restore",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            files: z.array(
              z.object({
                id: z.uuid(),
                title: z.string(),
                kind: z.string(),
                channelId: z.uuid().nullable(),
                createdBy: z.object({ type: z.enum(["person", "agent"]), id: z.string() }),
                deletedAt: z.string(),
                purgeAt: z.string().openapi({ description: "When its contents go for good." }),
              }),
            ),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ files: await listDeletedArtifacts(db, c.get("user").id, orgId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/artifacts-trash/{artifactId}",
      tags,
      security,
      summary: "Delete a file in the trash for good, now (the same people who may restore it)",
      request: { params: ArtifactParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      await purgeArtifactNow(artifacts(), c.get("user").id, orgId, artifactId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/artifacts/{artifactId}",
      tags,
      security,
      summary: "Rename a Drive file (no new version)",
      request: { params: ArtifactParams, body: body(z.object({ title: z.string().trim().min(1).max(200) })) },
      responses: { 200: json(Artifact), ...errors },
    }),
    async (c) => {
      const { orgId, artifactId } = c.req.valid("param");
      const userId = c.get("user").id;
      const saved = await renameArtifact(artifacts(), person(userId), orgId, artifactId, c.req.valid("json").title);
      return c.json(await withFacts(userId, orgId, saved), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/artifacts/move",
      tags,
      security,
      summary: "Put Drive files in a folder (null: the top level). Who sees them doesn't change",
      request: {
        params: OrgParams,
        body: body(z.object({ ids: z.array(z.uuid()).min(1).max(ARTIFACT_PAGE_MAX), folderId: z.uuid().nullable() })),
      },
      responses: { 200: json(z.object({ moved: z.number().int() })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { ids, folderId } = c.req.valid("json");
      const moved = await moveArtifacts(artifacts(), person(c.get("user").id), orgId, ids, folderId);
      return c.json({ moved }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/drive-folders",
      tags,
      security,
      summary: "Every Drive folder of the workspace (the shared Drive's structure)",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ folders: z.array(Folder) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ folders: await listFolders(db, person(c.get("user").id), orgId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/drive-folders",
      tags,
      security,
      summary: "Create a Drive folder (at the top level, or inside `parentId`)",
      request: {
        params: OrgParams,
        body: body(z.object({ name: FolderName, parentId: z.uuid().nullable().optional() })),
      },
      responses: { 201: json(Folder, "Created"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await createFolder(artifacts(), person(c.get("user").id), orgId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/drive-folders/{folderId}",
      tags,
      security,
      summary: "Rename a Drive folder, or move it (`parentId`, null: the top level)",
      request: {
        params: FolderParams,
        body: body(z.object({ name: FolderName.optional(), parentId: z.uuid().nullable().optional() })),
      },
      responses: { 200: json(Folder), ...errors },
    }),
    async (c) => {
      const { orgId, folderId } = c.req.valid("param");
      return c.json(await updateFolder(artifacts(), c.get("user").id, orgId, folderId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/drive-folders/{folderId}",
      tags,
      security,
      summary:
        "Delete a folder with what is inside: its folders, and the files I may delete (to the trash). The rest move up",
      request: { params: FolderParams },
      responses: {
        200: json(
          z.object({
            trashed: z.number().int(),
            kept: z.number().int().openapi({ description: "Files I may not delete: moved to where the folder was." }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, folderId } = c.req.valid("param");
      const { trashed, kept } = await deleteFolder(artifacts(), c.get("user").id, orgId, folderId);
      return c.json({ trashed, kept }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/drive-zip",
      tags,
      security,
      summary: "Drive folders, with all inside them, and files as one zip: what I see of them",
      description:
        "Ask with `check=1` first: a browser saves a refused download as a file. At most 200 ids in all. 400 `drive.zip_too_big` past them, 5,000 files, 2 GiB, or folders nested deeper than a computer can extract.",
      request: {
        params: OrgParams,
        query: z.object({
          files: csv("Comma-separated file ids.", z.uuid(), DRIVE_ZIP_IDS),
          folders: csv("Comma-separated folder ids.", z.uuid(), DRIVE_ZIP_IDS),
          check: z
            .literal("1")
            .optional()
            .openapi({ description: "Only whether it can be downloaded, its name and what it holds." }),
        }),
      },
      responses: {
        200: {
          description: "The zip, or with `check` what it would be",
          content: {
            "application/zip": { schema: z.string().openapi({ format: "binary" }) },
            "application/json": {
              schema: z.object({
                name: z.string(),
                files: z.number().int(),
                bytes: z.number().int().openapi({ description: "Before compression." }),
              }),
            },
          },
        },
        ...errors,
        429: errorResponse("Too many zips in an hour (`rate_limited`)"),
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { files = [], folders = [], check } = c.req.valid("query");
      if (files.length + folders.length > DRIVE_ZIP_IDS) {
        throw new ValidationError("Too much for one download", "drive.zip_too_big");
      }
      const userId = c.get("user").id;
      // Counted apart, so the check is what refuses: the download that follows one it let through always goes.
      const key = `drive-zip${check ? "-check" : ""}:${userId}`;
      if (!(await deps.adapters.rateLimiter.consume(key, ZIPS_PER_HOUR)).allowed) {
        return apiError(c, 429, "rate_limited", "Too many downloads. Try again in an hour.");
      }
      const { entries, ...zip } = await driveZip(artifacts(), userId, orgId, { files, folders });
      if (check) return c.json(zip, 200);
      return c.body(zipStream(entries()), 200, zipHeaders(zip.name));
    },
  );

  return app;
}
