import { createHash } from "node:crypto";
import {
  type BlobStore,
  type BlobStoreResolver,
  firstWords,
  type PubSub,
  type SpeechEngine,
} from "@agenteschat/adapters";
import {
  and,
  type Database,
  desc,
  type Executor,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  not,
  or,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import type { LiveMode } from "@agenteschat/live/protocol";
import { DRIVE_FILE_BYTES, READ_FILE_TYPES } from "@agenteschat/tokens/files";
import {
  type BlockSpec,
  BlockSpecError,
  blockSpecText,
  dryRunBlock,
  parseBlockSpec,
} from "@agenteschat/ui/blocks/spec";
import * as Y from "yjs";
import { type AgentsDmReads, agentsDmReads, readerOfRun } from "./agents-dm-reads";
import { ownsAgentSql } from "./audience";
import { recordAudit } from "./audit";
import { runAuthorityById, runPerson, UUID } from "./authority";
import { routineBriefOfRun } from "./background";
import { confidentialThreadSql, threadIsConfidential } from "./confidential";
import { answersAgentsOnly, peopleSee } from "./consultations";
import { isAgentOnlyDm, openDm } from "./dms";
import { markdownToDocx } from "./docx";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishChannelEvent, publishListChanged } from "./events";
import { MODEL_FILE_READ_BYTES, type ModelFile, openForModel, tooBigToReadNote, transcriptKey } from "./file-reader";
import { FontError, fontMediaType, readFont, sniffFont } from "./fonts/sfnt";
import { andList, cutText, formatBytes, tableToCsv } from "./format";
import { imageSize, pictureSize, videoSize } from "./image-size";
import { originOfActor } from "./live/access";
import { type FileConversationSummary, fileConversationSummaries } from "./live/conversation";
import { documentExport, documentFitsPdf, exportPictureBytes } from "./live/document-export";
import { type MediaKind, mediaOfType } from "./live/media";
import {
  documentFromMarkdown,
  LIVE_SNAPSHOT_TYPE,
  type LiveContent,
  liveContentOf,
  liveExcerpt,
  liveProblems,
  overLimit,
  snapshotContent,
  versionDoc,
} from "./live/preview";
import { docOf, liveDocMeta, loadStored, toB64 } from "./live/store";
import { cleanPeaks, voiceRecording } from "./voice";

export { tableToCsv };

import { assertStorageRoom } from "./limits";
import { can, getMembership, requireActiveMembership } from "./organizations";
import { runItselfReadOutside } from "./outside";
import { askedFromOutside } from "./outsider";
import { markdownToPdf } from "./pdf";
import { maySql } from "./permissions";
import { routineCreatorOf } from "./requester";
import { agentSearchChannels, enqueueIndex, registerDocumentBuilder } from "./search";
import { accountInUse, closedRefusal, readRefusal } from "./standing";
import {
  AUDIENCE_MAX,
  adminChannelSql,
  artifactCol,
  channelReaderSql,
  driveKeeperSql,
  fileConversationReaderSql,
  fileSeenSql,
  fileSharedSql,
  taskReaderSql,
} from "./task-access";
import { hasScope } from "./tools/scopes";
import type { ToolDefinition } from "./tools/types";

const { artifacts, artifactVersions, channels, channelMembers } = schema;

export type ArtifactKind =
  | "document"
  | "table"
  | "diff"
  | "html"
  | "diagram"
  | "file"
  | "block"
  | "poll"
  | "choices"
  | LiveArtifactKind;
export const ARTIFACT_KINDS: readonly ArtifactKind[] = [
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
];
/**
 * What lives in a conversation and not in the Drive (ADR 0113, 0124): made only through `show_block`, `start_poll`
 * and `ask_choices`, never by `create_artifact` or a person.
 */
export type ConversationKind = "block" | "poll" | "choices";
/**
 * Live files (ADR 0196): one Yjs document people and agents change together, through a socket or the agents' own
 * tools, never by saving whole content (`updateArtifact` refuses them). Each version is a snapshot of the document.
 */
export type LiveArtifactKind = "spreadsheet" | "slides" | "canvas" | "document";
export const LIVE_ARTIFACT_KINDS: readonly LiveArtifactKind[] = ["spreadsheet", "slides", "canvas", "document"];
export const isLiveArtifactKind = (kind: string): kind is LiveArtifactKind =>
  (LIVE_ARTIFACT_KINDS as readonly string[]).includes(kind);
/** The agents' tools for each live kind, for a refusal that says which one to use instead. */
const LIVE_TOOLS: Record<LiveArtifactKind, { create: string; read: string; edit: string }> = {
  spreadsheet: { create: "create_spreadsheet", read: "read_spreadsheet", edit: "edit_spreadsheet" },
  slides: { create: "create_presentation", read: "read_presentation", edit: "edit_presentation" },
  canvas: { create: "create_canvas", read: "read_canvas", edit: "edit_canvas" },
  // A document is made from Markdown with the tool agents already know (ADR 0200).
  document: { create: "create_artifact", read: "read_document", edit: "edit_document" },
};
/**
 * What an agent is told of a live file where a tool shows it no whole (`read_artifact`): the tools that read and
 * change it.
 */
export const liveFileHint = (kind: LiveArtifactKind) =>
  `This is a live ${kind === "slides" ? "presentation" : kind}, changed together by people and agents: read it with ${LIVE_TOOLS[kind].read} and change it with ${LIVE_TOOLS[kind].edit}.`;
/** Whole content for a live file: refused, with the tools that change one. */
const liveOnly = (kind: LiveArtifactKind) =>
  new ValidationError(
    `This is a live ${kind === "slides" ? "presentation" : kind}: it changes only through its own tools (${LIVE_TOOLS[kind].create}, ${LIVE_TOOLS[kind].read}, ${LIVE_TOOLS[kind].edit}), never as whole content.`,
    "artifact.live_only",
  );
/** Kinds made from content (JSON); `file` is made only from bytes (`createFileArtifact`, ADR 0025). */
export const TEXT_ARTIFACT_KINDS: readonly Exclude<ArtifactKind, "file" | ConversationKind | LiveArtifactKind>[] = [
  "table",
  "diff",
  "html",
  "diagram",
];

/** A binary file as is: metadata only (the bytes are the blob); `text` for small UTF-8 text files. */
export interface FileContent {
  kind: "file";
  name: string;
  contentType: string;
  size: number;
  sha256: string;
  text?: string;
  /** A picture's own size, read from its header when it was stored (`imageSize`); absent for older files. */
  width?: number;
  height?: number;
  /** An audio file's wave and length (`setFileWave`); absent until an app measured it. */
  wave?: FileWave;
}

export interface FileWave {
  peaks: number[];
  durationMs: number;
}

export type ArtifactContent =
  | { kind: "table"; columns: string[]; rows: string[][] }
  | { kind: "diff"; files: { path: string; patch: string }[] }
  | { kind: "diagram"; mermaid: string }
  | { kind: "html"; html: string }
  /**
   * A live block (ADR 0113): parts the apps draw (`spec`), or, when no part can show it, the agent's own page (`html`),
   * which runs only when a person asks. Exactly one of the two.
   */
  | { kind: "block"; spec?: BlockSpec; html?: string; subtitle?: string }
  | { kind: "poll"; question: string; options: string[]; multiple: boolean }
  /**
   * `goOn`: the agent went on with each question's recommended option without waiting; a different pick reaches it as
   * the person's message and it redoes the work from there.
   */
  | { kind: "choices"; questions: ChoiceQuestion[]; goOn?: true }
  | FileContent
  /**
   * A live file (ADR 0196 §7): its preview (the top-left cells, the first slide, the canvas's first shapes, a
   * document's first blocks; a document also its Markdown, ADR 0200).
   */
  | LiveContent;

/**
 * One question of a choice card (ADR 0124): its options are shown as 1, 2, 3…, and after them "Outra resposta", a
 * written answer (picked as the index past the last option).
 */
export interface ChoiceQuestion {
  question: string;
  /** `recommended`: the agent's pick, at most one per question. */
  options: { label: string; description?: string; recommended?: true }[];
}

/**
 * An option that only says "other" (Outra, Outro, Other, Otra, maybe with "opção" or "(escreva)" after it): every
 * question takes a written answer of its own, so such an option goes, or picking it would answer with the word alone.
 * ponytail: Portuguese, English and Spanish words; another language's stays an option that answers as its label.
 */
const OTHER_OPTION =
  /^(?:outr[ao]|other|otr[ao])(?:\s+(?:op[cç][aã]o|resposta|coisa|option|answer|opci[oó]n|respuesta))?(?:\s*\(.*\))?[\s.…:!?]*$/iu;

/** A choice card as text, for the model and for search: each question with its numbered options. */
export function choicesText(questions: ChoiceQuestion[]): string {
  return questions
    .map((q, i) =>
      [
        questions.length > 1 ? `${i + 1}. ${q.question}` : q.question,
        ...q.options.map(
          (o, j) =>
            `${j + 1}) ${o.label}${o.description ? ` (${o.description})` : ""}${o.recommended ? " [recommended]" : ""}`,
        ),
      ].join("\n"),
    )
    .join("\n\n");
}

type TextContent = Exclude<ArtifactContent, FileContent | LiveContent>;

const isLiveContent = (content: ArtifactContent): content is LiveContent => isLiveArtifactKind(content.kind);

export interface ArtifactAuthor {
  type: "agent" | "person";
  id: string;
}

/** An artifact as the app lists it. */
export interface ArtifactView {
  id: string;
  kind: ArtifactKind;
  title: string;
  /** Who sees and who edits it (ADR 0202). */
  access: FileAccess;
  version: number;
  channelId: string | null;
  threadId: string | null;
  createdBy: ArtifactAuthor;
  updatedBy: ArtifactAuthor;
  createdAt: string;
  updatedAt: string;
  /** The viewer may save new versions (documents, tables, and uploads of files). */
  canEdit: boolean;
  /** HTML pages and files: never rendered on the app's origin (sandboxed iframe on another origin, or download). */
  untrusted: boolean;
  /** False for a block or a poll, which live in their conversation until someone keeps a block (ADR 0113). */
  inDrive: boolean;
  /** Who sees it past its conversation (ADR 0157). */
  sharing: FileSharing;
  /** The Drive folder it is in; null = the Drive's top level. */
  folderId: string | null;
}

/**
 * Who sees a file on top of where it lives (ADR 0157): its conversation alone (`conversation`, the default), also the
 * people and roles chosen and administrators (`people`), or the whole workspace (`everyone`).
 */
export interface FileSharing {
  mode: "conversation" | "people" | "everyone";
  userIds: string[];
  roleIds: string[];
}

/** Someone named on a file's access, and what they may do with it. */
export interface AccessRow {
  id: string;
  level: "view" | "edit";
}

/**
 * Who sees and who edits a file, as Compartilhar shows it (ADR 0202): one level per row. `place` is who reads it where
 * it lives (a conversation's readers; a file of the Drive itself, its maker, who always edits); `workspace` everyone;
 * `agents` every agent (a file of the Drive) or the agents where it lives (one in a conversation). `limited`: someone
 * who sees it only reads it.
 */
export interface FileAccess {
  place: "view" | "edit";
  workspace: AccessLevel;
  users: AccessRow[];
  roles: AccessRow[];
  agents: AccessLevel;
  agentRows: AccessRow[];
  limited: boolean;
}

export interface ArtifactDetailView extends ArtifactView {
  shownVersion: number;
  content: ArtifactContent;
  /** It keeps versions: a history and "Enviar nova versão" (`keepsVersions`). */
  versioned: boolean;
}

/** A picture, a clip or a recording: a snapshot, sent again as a new file rather than as a version. */
const SNAPSHOT_TYPE = /^(image|video|audio)\//i;

/**
 * Whether an artifact keeps versions (ADR 0019, addendum 2026-11-03): what is worked on over time does (documents,
 * tables, diffs, pages, diagrams, files such as a PDF or a spreadsheet), a snapshot does not (an agent's screenshot, a
 * photo), unless it already has a history from before, which stays.
 */
export function keepsVersions(content: ArtifactContent, latestVersion: number): boolean {
  return content.kind !== "file" || latestVersion > 1 || !SNAPSHOT_TYPE.test(content.contentType);
}

function detail(artifact: ArtifactView, shownVersion: number, content: ArtifactContent): ArtifactDetailView {
  return { ...artifact, shownVersion, content, versioned: keepsVersions(content, artifact.version) };
}

export interface ArtifactVersionView {
  version: number;
  author: ArtifactAuthor;
  note: string | null;
  createdAt: string;
}

/** Who acts: a person, or an agent during a run in a channel. */
export type ArtifactActor =
  | { type: "person"; userId: string }
  | { type: "agent"; agentId: string; channelId: string; threadId?: string | null; runId?: string | null };

export interface ArtifactDeps {
  db: Database;
  blobs: BlobStoreResolver;
  pubsub?: PubSub;
  /** The largest file taken (`MAX_FILE_MB`); absent: what one request takes. */
  maxFileBytes?: number;
  /** Speech to text, for the words of an audio file an agent opens (`fileForModel`); absent: none on this server. */
  speech?: () => SpeechEngine[];
}

/** Limits per kind (bytes are UTF-8 of the stored form). */
export const ARTIFACT_LIMITS = {
  titleChars: 200,
  documentBytes: 1_000_000,
  htmlBytes: 2_000_000,
  /** A block is short by design (ADR 0113): the kit does the work and the data goes in it. */
  blockBytes: 200_000,
  pollOptions: 8,
  pollOptionChars: 120,
  /** A choice card (ADR 0124): a few short decisions, never a form. */
  choiceQuestions: 5,
  choiceOptions: 6,
  choiceQuestionChars: 300,
  choiceLabelChars: 120,
  choiceDescriptionChars: 200,
  diagramBytes: 200_000,
  tableRows: 10_000,
  tableColumns: 100,
  cellChars: 10_000,
  tableBytes: 5_000_000,
  diffFiles: 500,
  diffBytes: 2_000_000,
  /** One `file` version in one request or whole in memory (ADR 0025); in parts, up to `maxFileBytes` (ADR 0328). */
  fileBytes: DRIVE_FILE_BYTES,
  fileNameChars: 255,
  /** `file` versions whose text `read_artifact` and the app get (UTF-8 text files only). */
  fileTextChars: 40_000,
};

type ArtifactRow = typeof artifacts.$inferSelect;
type VersionRow = typeof artifactVersions.$inferSelect;

const sha256Hex = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");
const bytes = (s: string) => new TextEncoder().encode(s).byteLength;
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Checks kind, shape and size; returns a clean copy. Never a `file`: those come from bytes. */
export function validateContent(raw: unknown): TextContent {
  const c = (raw ?? {}) as Record<string, unknown>;
  const tooBig = (what: string) => new ValidationError(`${what} is too large`);
  switch (c.kind) {
    case "document":
      // A live file made from Markdown (`createArtifact`, ADR 0200): checked here, never stored as text.
      documentMarkdown(c);
      throw liveOnly("document");
    case "html": {
      if (typeof c.html !== "string") throw new ValidationError("html needs html");
      if (bytes(c.html) > ARTIFACT_LIMITS.htmlBytes) throw tooBig("html page");
      return { kind: "html", html: c.html };
    }
    case "block": {
      const subtitle = typeof c.subtitle === "string" ? c.subtitle.trim().slice(0, 120) : "";
      const more = subtitle ? { subtitle } : {};
      if (c.spec !== undefined) {
        if (c.html !== undefined) throw new ValidationError("a block is a spec or html, not both");
        if (bytes(JSON.stringify(c.spec)) > ARTIFACT_LIMITS.blockBytes) throw tooBig("block");
        let spec: BlockSpec;
        try {
          spec = parseBlockSpec(c.spec);
        } catch (error) {
          if (error instanceof BlockSpecError) throw new ValidationError(error.message, "block.spec");
          throw error;
        }
        // Drawn once from its start: a formula that fails on the block's own data is the agent's to fix now.
        const failing = dryRunBlock(spec);
        if (failing.length > 0) throw new ValidationError(failing.slice(0, 5).join(". "), "block.spec");
        return { kind: "block", spec, ...more };
      }
      if (typeof c.html !== "string" || !c.html.trim()) throw new ValidationError("a block needs a spec or html");
      if (bytes(c.html) > ARTIFACT_LIMITS.blockBytes) throw tooBig("block");
      return { kind: "block", html: c.html, ...more };
    }
    case "poll": {
      const options = Array.isArray(c.options) ? c.options.map((o) => String(o).trim()).filter(Boolean) : [];
      if (typeof c.question !== "string" || !c.question.trim()) throw new ValidationError("a poll needs a question");
      if (new Set(options).size !== options.length) throw new ValidationError("poll options must differ");
      if (options.length < 2 || options.length > ARTIFACT_LIMITS.pollOptions) {
        throw new ValidationError(`a poll takes 2 to ${ARTIFACT_LIMITS.pollOptions} options`);
      }
      if (options.some((o) => o.length > ARTIFACT_LIMITS.pollOptionChars)) throw tooBig("poll option");
      return { kind: "poll", question: c.question.trim(), options, multiple: c.multiple === true };
    }
    case "choices": {
      const L = ARTIFACT_LIMITS;
      const raw = Array.isArray(c.questions) ? (c.questions as Record<string, unknown>[]) : [];
      if (raw.length < 1 || raw.length > L.choiceQuestions)
        throw new ValidationError(`a choice card takes 1 to ${L.choiceQuestions} questions`);
      const questions = raw.map((q): ChoiceQuestion => {
        const question = typeof q?.question === "string" ? q.question.trim() : "";
        if (!question) throw new ValidationError("every question needs its text");
        if (question.length > L.choiceQuestionChars) throw tooBig("question");
        const options = (Array.isArray(q.options) ? (q.options as Record<string, unknown>[]) : []).map((o) => {
          const label = typeof o?.label === "string" ? o.label.trim() : "";
          const description = typeof o?.description === "string" ? o.description.trim() : "";
          if (!label) throw new ValidationError("every option needs a label");
          if (label.length > L.choiceLabelChars || description.length > L.choiceDescriptionChars)
            throw tooBig("option");
          return {
            label,
            ...(description ? { description } : {}),
            ...(o.recommended === true ? { recommended: true as const } : {}),
          };
        });
        if (options.length < 2 || options.length > L.choiceOptions)
          throw new ValidationError(`a question takes 2 to ${L.choiceOptions} options`);
        if (new Set(options.map((o) => o.label)).size !== options.length)
          throw new ValidationError("options must differ");
        if (options.filter((o) => o.recommended).length > 1)
          throw new ValidationError("recommend at most one option per question");
        const named = options.filter((o) => !OTHER_OPTION.test(o.label));
        return { question, options: named.length > 0 ? named : options };
      });
      if (c.goOn !== true) return { kind: "choices", questions };
      if (!questions.every((q) => q.options.some((o) => o.recommended)))
        throw new ValidationError("going on needs a recommended option in every question");
      return { kind: "choices", questions, goOn: true };
    }
    case "diagram": {
      if (typeof c.mermaid !== "string") throw new ValidationError("diagram needs mermaid source");
      if (bytes(c.mermaid) > ARTIFACT_LIMITS.diagramBytes) throw tooBig("diagram");
      return { kind: "diagram", mermaid: c.mermaid };
    }
    case "table": {
      const columns = c.columns;
      if (!isStringArray(columns) || columns.length === 0) throw new ValidationError("table needs columns");
      if (!Array.isArray(c.rows) || !c.rows.every(isStringArray)) throw new ValidationError("table rows: text cells");
      const rows = c.rows as string[][];
      if (columns.length > ARTIFACT_LIMITS.tableColumns || rows.length > ARTIFACT_LIMITS.tableRows) {
        throw tooBig("table");
      }
      const badCell = (r: string[]) => r.length > columns.length || r.some((x) => x.length > ARTIFACT_LIMITS.cellChars);
      if (rows.some(badCell)) throw new ValidationError("table rows: too many cells, or a cell is too long");
      const table: ArtifactContent = { kind: "table", columns: [...columns], rows: rows.map((r) => [...r]) };
      if (bytes(JSON.stringify(table)) > ARTIFACT_LIMITS.tableBytes) throw tooBig("table");
      return table;
    }
    case "diff": {
      const files = c.files;
      const ok = (f: unknown) => {
        const file = f as Record<string, unknown>;
        return typeof file?.path === "string" && file.path.length > 0 && typeof file.patch === "string";
      };
      if (!Array.isArray(files) || files.length === 0 || !files.every(ok)) {
        throw new ValidationError("diff needs files with path and patch");
      }
      if (files.length > ARTIFACT_LIMITS.diffFiles) throw tooBig("diff");
      const clean = (files as { path: string; patch: string }[]).map((f) => ({ path: f.path, patch: f.patch }));
      if (bytes(JSON.stringify(clean)) > ARTIFACT_LIMITS.diffBytes) throw tooBig("diff");
      return { kind: "diff", files: clean };
    }
    case "file":
      throw new ValidationError("files are uploaded as bytes (upload_file, or an upload in the Drive), not as content");
    case "spreadsheet":
    case "slides":
    case "canvas":
      throw liveOnly(c.kind as LiveArtifactKind);
    default:
      throw new ValidationError(`kind must be one of ${TEXT_ARTIFACT_KINDS.join(", ")}`);
  }
}

/** A document's Markdown as `create_artifact` and people send it (ADR 0200): there, and not too large. */
function documentMarkdown(c: Record<string, unknown>): string {
  if (typeof c.markdown !== "string") throw new ValidationError("document needs markdown");
  if (bytes(c.markdown) > ARTIFACT_LIMITS.documentBytes) throw new ValidationError("document is too large");
  return c.markdown;
}

/** How each kind is stored: pages and diagrams as text; tables and diffs as JSON. */
function encode(content: TextContent): { body: Uint8Array; contentType: string } {
  const text = (s: string, contentType: string) => ({ body: new TextEncoder().encode(s), contentType });
  switch (content.kind) {
    case "html":
      return text(content.html, "text/html; charset=utf-8");
    case "block":
      return text(
        JSON.stringify({ spec: content.spec, html: content.html, subtitle: content.subtitle }),
        "application/json",
      );
    case "poll":
      return text(
        JSON.stringify({ question: content.question, options: content.options, multiple: content.multiple }),
        "application/json",
      );
    case "choices":
      return text(JSON.stringify({ questions: content.questions, goOn: content.goOn }), "application/json");
    case "diagram":
      return text(content.mermaid, "text/plain; charset=utf-8");
    case "table":
      return text(JSON.stringify({ columns: content.columns, rows: content.rows }), "application/json");
    case "diff":
      return text(JSON.stringify({ files: content.files }), "application/json");
  }
}

function decode(kind: Exclude<ArtifactKind, "file" | LiveArtifactKind>, body: Uint8Array): TextContent {
  const s = new TextDecoder().decode(body);
  switch (kind) {
    case "html":
      return { kind, html: s };
    case "block":
      return { kind, ...(JSON.parse(s) as { spec?: BlockSpec; html?: string; subtitle?: string }) };
    case "poll":
      return { kind, ...(JSON.parse(s) as { question: string; options: string[]; multiple: boolean }) };
    case "choices": {
      const { questions, goOn } = JSON.parse(s) as { questions: ChoiceQuestion[]; goOn?: true };
      return { kind, questions, ...(goOn ? { goOn } : {}) };
    }
    case "diagram":
      return { kind, mermaid: s };
    case "table": {
      const t = JSON.parse(s) as { columns: string[]; rows: string[][] };
      return { kind, columns: t.columns, rows: t.rows };
    }
    case "diff":
      return { kind, files: (JSON.parse(s) as { files: { path: string; patch: string }[] }).files };
  }
}

const EXTENSIONS: Record<ArtifactKind, string> = {
  document: "md",
  html: "html",
  diagram: "mmd",
  table: "json",
  diff: "json",
  file: "bin",
  block: "json",
  poll: "json",
  choices: "json",
  // What a live file downloads as when no format is asked (ADR 0198): its export.
  spreadsheet: "xlsx",
  slides: "pptx",
  canvas: "json",
};

// ── Files (ADR 0025) ─────────────────────────────────────────────────────────

/** Source code and config: stored and served as plain text, whatever type the browser gave (`.ts` comes as video). */
const CODE_EXTENSIONS = [
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "kt",
  "kts",
  "swift",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "cs",
  "php",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "sql",
  "toml",
  "ini",
  "cfg",
  "conf",
  "css",
  "scss",
  "sass",
  "less",
  "vue",
  "svelte",
  "lua",
  "r",
  "dart",
  "scala",
  "ex",
  "exs",
  "erl",
  "hs",
  "pl",
  "tf",
  "graphql",
  "gql",
  "proto",
  "gradle",
  "jsonl",
  "ndjson",
  "markdown",
  "rst",
  "tex",
  "srt",
  "vtt",
  "diff",
  "patch",
  "env",
  "properties",
  "ipynb",
];
const CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  apng: "image/apng",
  jfif: "image/jpeg",
  bmp: "image/bmp",
  ico: "image/x-icon",
  heic: "image/heic",
  heif: "image/heif",
  tif: "image/tiff",
  tiff: "image/tiff",
  psd: "image/vnd.adobe.photoshop",
  svg: "image/svg+xml",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xls: "application/vnd.ms-excel",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  txt: "text/plain; charset=utf-8",
  log: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  tsv: "text/tab-separated-values; charset=utf-8",
  json: "application/json",
  xml: "application/xml",
  yaml: "application/yaml",
  yml: "application/yaml",
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
  mkv: "video/x-matroska",
  "3gp": "video/3gpp",
  ogv: "video/ogg",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  weba: "audio/webm",
  aif: "audio/aiff",
  aiff: "audio/aiff",
  caf: "audio/x-caf",
  ics: "text/calendar; charset=utf-8",
  vcf: "text/vcard; charset=utf-8",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  ...READ_FILE_TYPES,
  ...Object.fromEntries(CODE_EXTENSIONS.map((ext) => [ext, "text/plain; charset=utf-8"])),
};

/** Text-like extensions whose small files get `text` (beyond `text/*` types). */
const TEXT_EXTENSIONS = new Set(["md", "csv", "tsv", "json", "txt", "log", "yaml", "yml", "xml", ...CODE_EXTENSIONS]);
const TEXT_READ_BYTES = 200_000;

const extensionOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";

/**
 * The type a file is stored and served with: from its extension; otherwise
 * the one given, when it is plain (never a type a browser would run);
 * otherwise `application/octet-stream`.
 */
export function fileContentType(name: string, given?: string | null): string {
  const known = CONTENT_TYPES[extensionOf(name)];
  if (known) return known;
  const g = given?.split(";")[0]?.trim().toLowerCase() ?? "";
  const plain = /^[a-z]+\/[a-z0-9.+-]+$/.test(g) && !/html|xml|svg|javascript|ecmascript/.test(g);
  return plain ? g : "application/octet-stream";
}

/**
 * The original file name, cleaned: no folders, no control characters, at most 255 characters (extension kept).
 * `untitled`: the name of one with nothing left, which is refused without it.
 */
export function cleanFileName(raw: string, untitled?: string): string {
  const base = (raw.split(/[\\/]/).at(-1) ?? "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
    .replace(/[\u0000-\u001f\u007f"]/g, "")
    .trim();
  if (!base || base === "." || base === "..") {
    if (untitled) return untitled;
    throw new ValidationError("the file needs a name", "artifact.file_name_required");
  }
  const max = ARTIFACT_LIMITS.fileNameChars;
  if (base.length <= max) return base;
  const ext = extensionOf(base);
  return ext && ext.length < 20 ? `${cutText(base, max - ext.length - 1)}.${ext}` : cutText(base, max);
}

const isTextFile = (name: string, contentType: string) =>
  contentType.startsWith("text/") ||
  contentType.startsWith("application/json") ||
  TEXT_EXTENSIONS.has(extensionOf(name));

/** A `file` version as content: metadata, plus its text when it is a small UTF-8 text file. */
function fileContent(
  v: Pick<VersionRow, "fileName" | "contentType" | "size" | "sha256"> &
    Partial<Pick<VersionRow, "width" | "height" | "wave">>,
  body: Uint8Array | null,
): FileContent {
  const name = v.fileName ?? "file";
  // By its name first (a picture stored as plain bytes before uploads were typed by name reads as a picture).
  const contentType = fileContentType(name, v.contentType);
  const content: FileContent = { kind: "file", name, contentType, size: v.size, sha256: v.sha256 };
  if (v.width && v.height) {
    content.width = v.width;
    content.height = v.height;
  }
  if (v.wave) content.wave = v.wave;
  if (body && isTextFile(name, v.contentType)) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
      if (text.length <= ARTIFACT_LIMITS.fileTextChars) content.text = text;
    } catch {
      // Not UTF-8: metadata only.
    }
  }
  return content;
}

/**
 * What a file's card on a message (`meta.artifacts`) draws from: its name, type and size, and a picture's own size. The
 * apps show the picture or the video at once from these, with no request for the file's details first.
 */
export const fileFacts = (
  v: Pick<VersionRow, "fileName" | "contentType" | "size"> & Partial<Pick<VersionRow, "width" | "height">>,
) => {
  const name = v.fileName ?? "file";
  return { name, contentType: fileContentType(name, v.contentType), size: v.size, ...pictureSize(v) };
};

/** Message cards with their uploaded files' `fileFacts`, in one read; a card of anything else stays as it is. */
export async function withFileFacts<T extends { id: string; version: number }>(
  db: Executor,
  orgId: string,
  refs: readonly T[],
): Promise<T[]> {
  if (refs.length === 0) return [...refs];
  const rows = await db
    .select({
      artifactId: artifactVersions.artifactId,
      version: artifactVersions.version,
      fileName: artifactVersions.fileName,
      contentType: artifactVersions.contentType,
      size: artifactVersions.size,
      width: artifactVersions.width,
      height: artifactVersions.height,
    })
    .from(artifactVersions)
    .innerJoin(artifacts, eq(artifacts.id, artifactVersions.artifactId))
    .where(
      and(
        eq(artifactVersions.orgId, orgId),
        eq(artifacts.kind, "file"),
        inArray(
          artifactVersions.artifactId,
          refs.map((r) => r.id),
        ),
      ),
    );
  const byVersion = new Map(rows.map((r) => [`${r.artifactId}:${r.version}`, r]));
  return refs.map((r) => {
    const v = byVersion.get(`${r.id}:${r.version}`);
    return v ? { ...r, ...fileFacts(v) } : r;
  });
}

/**
 * Message cards with one card per uploaded file's bytes, the first: the same file sent twice (sent again after its
 * answer was lost on the way, a turn sent again, a picture the computer's AI saved and the agent uploaded too) is two
 * Drive files, and people saw two identical cards side by side. An empty file, and a card of anything else, stay.
 */
export async function oncePerContent<T extends { id: string; version: number }>(
  db: Executor,
  orgId: string,
  refs: readonly T[],
): Promise<T[]> {
  if (refs.length < 2) return [...refs];
  const rows = await db
    .select({
      artifactId: artifactVersions.artifactId,
      version: artifactVersions.version,
      sha: artifactVersions.sha256,
    })
    .from(artifactVersions)
    .innerJoin(artifacts, eq(artifacts.id, artifactVersions.artifactId))
    .where(
      and(
        eq(artifactVersions.orgId, orgId),
        eq(artifacts.kind, "file"),
        gt(artifactVersions.size, 0),
        inArray(
          artifactVersions.artifactId,
          refs.map((r) => r.id),
        ),
      ),
    );
  const shaOf = new Map(rows.map((r) => [`${r.artifactId}:${r.version}`, r.sha]));
  const shown = new Set<string>();
  return refs.filter((r) => {
    const sha = shaOf.get(`${r.id}:${r.version}`);
    if (!sha) return true;
    if (shown.has(sha)) return false;
    shown.add(sha);
    return true;
  });
}

/** Whether a `file` version's bytes are worth reading for `text`. */
const wantsFileText = (v: Pick<VersionRow, "fileName" | "contentType" | "size">) =>
  v.size <= TEXT_READ_BYTES && isTextFile(v.fileName ?? "", v.contentType);

/** The content of a `file` version just written from `body`. */
const storedFileContent = (
  name: string,
  blob: { contentType: string; size: number; sha: string; width: number | null; height: number | null },
  body: Uint8Array,
) => {
  const v = {
    fileName: name,
    contentType: blob.contentType,
    size: blob.size,
    sha256: blob.sha,
    width: blob.width,
    height: blob.height,
  };
  return fileContent(v, wantsFileText(v) ? body : null);
};

/**
 * Plain text for search: what a person would look for in the file (a `file`: its name only). A live file's comes from
 * its whole document (`liveExcerpt`), never its preview: written when it is made, compacted or checkpointed.
 */
function excerptOf(content: ArtifactContent): string {
  if (isLiveContent(content)) return "";
  const s =
    content.kind === "file"
      ? content.name
      : content.kind === "block" && content.spec
        ? blockSpecText(content.spec)
        : content.kind === "html" || content.kind === "block"
          ? tagsAsSpaces(content.html ?? "")
          : content.kind === "poll"
            ? [content.question, ...content.options].join("\n")
            : content.kind === "choices"
              ? choicesText(content.questions)
              : content.kind === "diagram"
                ? content.mermaid
                : content.kind === "table"
                  ? [content.columns.join(" "), ...content.rows.map((r) => r.join(" "))].join("\n")
                  : content.files.map((f) => f.path).join("\n");
  return s.replace(/\s+/g, " ").trim().slice(0, 20_000);
}

/**
 * `html` with each tag (a `<`, at least one character, then the first `>`) as a space, as `/<[^>]+>/g` makes it. By
 * index: that pattern reads the rest of the text again from each `<` that no `>` follows, quadratic in its length.
 */
function tagsAsSpaces(html: string): string {
  let out = "";
  let from = 0;
  let at = html.indexOf("<");
  while (at >= 0) {
    const end = html.indexOf(">", at + 1);
    // No `>` after this `<`: none after a later one either.
    if (end < 0) break;
    if (end === at + 1) {
      // `<>` is no tag.
      at = html.indexOf("<", end);
      continue;
    }
    out += `${html.slice(from, at)} `;
    from = end + 1;
    at = html.indexOf("<", from);
  }
  return out + html.slice(from);
}

/** A Markdown table (for PDF export of tables). */
function tableToMarkdown(columns: string[], rows: string[][]): string {
  const cell = (v: string) => v.replace(/\|/g, "/").replace(/\n/g, " ");
  const line = (r: string[]) => `| ${columns.map((_, i) => cell(r[i] ?? "")).join(" | ")} |`;
  return [line(columns), `| ${columns.map(() => "---").join(" | ")} |`, ...rows.map(line)].join("\n");
}

/** One unified patch with `diff --git` headers per file. */
export function diffToPatch(files: { path: string; patch: string }[]): string {
  return files.map((f) => `diff --git a/${f.path} b/${f.path}\n${f.patch.replace(/\n?$/, "\n")}`).join("");
}

// ── Access ───────────────────────────────────────────────────────────────────

/**
 * The wiki's rule for a run (ADR 0023 addendum), for what a file's sharing adds: a run reaches a shared file only when
 * the person behind it and everyone who reads its conversation see the file, since what it says reaches them all. With
 * nobody behind it, only a file shared with the whole workspace. As a condition over `artifacts`.
 */
function runSharedSql(personId: string | null, channelId: string) {
  return and(
    sql`${artifactCol("share")} <> 'conversation'`,
    personId ? fileSharedSql(sql`${personId}::text`) : sql`${artifactCol("share")} = 'everyone'`,
    readersSeeSql(channelId),
  ) as SQL;
}

/**
 * Everyone who reads the conversation `channelId` sees the file, as a condition over `artifacts`: what a run says or
 * brings there shows it to nobody new. Who reads it by `channelReaderSql`, not its members alone: no person is a member
 * of a task's conversation, which whoever sees the task reads. Aliases of their own: `fileSeenSql` nests
 * `channelReaderSql` too.
 */
function readersSeeSql(channelId: string) {
  return and(
    sql`not exists (select 1 from organization_members runr where runr.org_id = ${artifactCol("org_id")}
      and ${channelReaderSql(sql`${channelId}::uuid`, sql`runr.user_id`)} and not ${fileSeenSql(sql`runr.user_id`)})`,
    sql`not exists (select 1 from ${channels} runc join organization_members runo on runo.org_id = runc.org_id
      where runc.id = ${channelId}::uuid and runc.kind = 'channel' and runc.visibility = 'public'
        and not ${fileSeenSql(sql`runo.user_id`)})`,
  ) as SQL;
}

/** The whole workspace sees the file, now and later: shared with everyone, or in a public channel. Over `artifacts`. */
const fileForEveryoneSql = () => sql`(${artifactCol("share")} = 'everyone' or exists (select 1 from ${channels} oc
    where oc.id = ${artifactCol("channel_id")} and oc.kind = 'channel' and oc.visibility = 'public'))`;

/**
 * Of these files, those everyone who reads `channelId` sees (`readersSeeSql`), now and later: one the whole workspace
 * sees (shared with everyone, or in a public channel) wherever that is, any other never in the Drive (null) or a public
 * channel, which whoever joins the workspace later reads too.
 */
export async function readersSee(db: Executor, ids: string[], channelId: string | null): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: artifacts.id })
    .from(artifacts)
    .where(
      and(
        inArray(artifacts.id, ids),
        channelId
          ? or(
              fileForEveryoneSql(),
              and(
                readersSeeSql(channelId),
                sql`not exists (select 1 from ${channels} pc where pc.id = ${channelId}::uuid and pc.kind = 'channel'
                  and pc.visibility = 'public')`,
              ),
            )
          : fileForEveryoneSql(),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/**
 * One an agent hands on as every member's (`ToolContext.everyMember`): not a confidential thread's, as its messages.
 * The file may not know its thread: one attached on the web, or to the thread's first message, has none. The messages
 * that carry it say so, as `confidential-prune.ts` reads them.
 */
const fileToHandOnSql = () =>
  and(
    fileForEveryoneSql(),
    not(confidentialThreadSql(artifactCol("org_id"), artifactCol("thread_id"))),
    sql`not exists (select 1 from ${schema.confidentialThreads} ct join ${schema.messages} cm on cm.org_id = ct.org_id
      and cm.channel_id = ct.channel_id and (cm.id = ct.root_message_id or cm.thread_id = ct.root_message_id)
      where ct.org_id = ${artifactCol("org_id")}
        and cm.meta ? 'artifacts' and cm.meta->'artifacts' @> jsonb_build_array(jsonb_build_object('id', ${artifactCol("id")}::text)))`,
  ) as SQL;

/**
 * Of these files, those an agent hands on as every member's (`fileToHandOnSql`): none is in the trash, which only who
 * may delete a file sees, and none is closed to this agent.
 */
export async function filesForEveryone(
  db: Executor,
  { orgId, agentId }: { orgId: string; agentId: string },
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: artifacts.id })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.orgId, orgId),
        inArray(artifacts.id, ids),
        isNull(artifacts.deletedAt),
        fileToHandOnSql(),
        not(fileClosedToAgent(agentId)),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/** `ToolDefinition.everyMember` of a tool that reads the file its `field` names (`filesForEveryone`). */
export const readsFileForEveryone =
  (field: string): Exclude<ToolDefinition["everyMember"], true | undefined> =>
  async (input, ctx) => {
    const id = input[field];
    return typeof id === "string" && UUID.test(id) && (await filesForEveryone(ctx.db, ctx, [id])).has(id);
  };

/**
 * Where what a run says lands (`placeFile`): its conversation, or for a room no person reads, where the people its run
 * works for read it. Who reads there reads whatever the agent says of a file.
 */
const runPlace = async (db: Database, actor: Extract<ArtifactActor, { type: "agent" }>, orgId: string) =>
  (await placeFile(db, actor, orgId, { title: "file" })).channelId;

/**
 * What decides who reads a file: where it lives (a file of the Drive itself, with its maker), its sharing, and for an
 * agent its own conversation (ADR 0199).
 */
type Readable = Pick<ArtifactRow, ReadsBy> & Partial<Pick<ArtifactRow, "conversationChannelId">>;
type ReadsBy =
  | "channelId"
  | "share"
  | "shareUserIds"
  | "shareRoleIds"
  | "createdByType"
  | "createdById"
  | "agentBase"
  | "agentViewIds"
  | "agentEditIds";

const CONVERSATION_ALONE: FileSharing = { mode: "conversation", userIds: [], roleIds: [] };
const SHARED_WITH_EVERYONE: FileSharing = { mode: "everyone", userIds: [], roleIds: [] };

const sharingOf = (a: Pick<ArtifactRow, "share" | "shareUserIds" | "shareRoleIds">): FileSharing => ({
  mode: a.share,
  userIds: a.share === "people" ? a.shareUserIds : [],
  roleIds: a.share === "people" ? a.shareRoleIds : [],
});

/** A file's access row by row (ADR 0202), from its sharing, its editors and its agents' columns. */
export function accessOf(
  a: Pick<
    ArtifactRow,
    | "channelId"
    | "share"
    | "shareUserIds"
    | "shareRoleIds"
    | "editorsLimited"
    | "editorUserIds"
    | "editorRoleIds"
    | "conversationEdits"
    | "agentBase"
    | "agentViewIds"
    | "agentEditIds"
  >,
): FileAccess {
  const limited = a.editorsLimited;
  const rows = (listed: string[], editors: string[]): AccessRow[] => {
    const out = new Map<string, AccessRow["level"]>();
    if (a.share === "people") for (const id of listed) out.set(id, !limited || editors.includes(id) ? "edit" : "view");
    // Editors who see it another way (its conversation, the whole workspace) are on the list too.
    if (limited) for (const id of editors) out.set(id, "edit");
    return [...out].map(([id, level]) => ({ id, level }));
  };
  return {
    place: a.channelId && limited && !a.conversationEdits ? "view" : "edit",
    workspace: a.share === "everyone" ? (limited ? "view" : "edit") : "none",
    users: rows(a.shareUserIds, a.editorUserIds),
    roles: rows(a.shareRoleIds, a.editorRoleIds),
    // Files from before keep where they live as the rule: an agent there edits.
    agents: a.agentBase ?? (a.channelId || a.share === "everyone" ? "edit" : "none"),
    agentRows: [
      ...a.agentEditIds.map((id): AccessRow => ({ id, level: "edit" })),
      ...a.agentViewIds.filter((id) => !a.agentEditIds.includes(id)).map((id): AccessRow => ({ id, level: "view" })),
    ],
    limited,
  };
}

/**
 * Whether a person reads a file: where it lives (`readsWhereItLives`; a file of the Drive itself, its maker and
 * administrators), or through its sharing (ADR 0157). Mirrors `fileSeenSql`.
 */
async function personCanRead(db: Database, userId: string, orgId: string, a: Readable) {
  if (a.share === "everyone" || (a.share === "people" && a.shareUserIds.includes(userId))) return true;
  if (a.channelId ? await readsWhereItLives(db, userId, orgId, a.channelId) : madeByPerson(a, userId)) return true;
  // A list's roles, and administrators, who always see a list and a file of the Drive itself.
  const roles = a.share === "people" ? a.shareRoleIds : [];
  return (a.share === "people" || !a.channelId) && sharedByRole(db, userId, orgId, roles);
}

/** Whether a person reads the file where it lives: its conversation, or keeping a file of the Drive itself. */
const readsItThere = (db: Database, userId: string, orgId: string, a: Readable) =>
  a.channelId ? readsWhereItLives(db, userId, orgId, a.channelId) : keepsDriveFile(db, userId, orgId, a);

/** The person made the file. */
const madeByPerson = (a: Pick<ArtifactRow, "createdByType" | "createdById">, userId: string) =>
  a.createdByType === "person" && a.createdById === userId;

/**
 * Whether a person keeps a file of the Drive itself (no conversation), which lives with its maker (ADR 0157,
 * amendment 2026-11-17): they and administrators read it whatever its sharing, and change who else sees it.
 * Mirrors `driveKeeperSql`.
 */
async function keepsDriveFile(
  db: Database,
  userId: string,
  orgId: string,
  a: Pick<ArtifactRow, "createdByType" | "createdById">,
) {
  return madeByPerson(a, userId) || sharedByRole(db, userId, orgId, []);
}

/** Whether a people list's roles reach this person: one they hold, or administrator, who always sees a list. */
async function sharedByRole(db: Database, userId: string, orgId: string, roleIds: string[]) {
  const [row] = rowsOf<{ yes: boolean | string }>(
    await db.execute(sql`select (${maySql(sql`${orgId}::uuid`, sql`${userId}::text`, "administrator")}
      or exists (select 1 from organization_member_roles sr where sr.org_id = ${orgId}::uuid and sr.user_id = ${userId}
        and sr.role_id = any(${`{${roleIds.join(",")}}`}::uuid[]))) as yes`),
  );
  return row?.yes === true || row?.yes === "t";
}

// ── Who edits (ADR 0202) ─────────────────────────────────────────────────────

/** What someone may do with a file: nothing, read it, or change it too. */
export type AccessLevel = "none" | "view" | "edit";

type EditsBy =
  | "editorsLimited"
  | "editorUserIds"
  | "editorRoleIds"
  | "conversationEdits"
  | "createdByType"
  | "createdById";

/**
 * Whether a person who sees a file also changes it (ADR 0202): whoever sees it, unless its editors are limited; then
 * its maker, the people and roles listed, administrators, and who reads it in its conversation when they still edit.
 */
async function personEdits(
  db: Database,
  userId: string,
  orgId: string,
  a: Pick<ArtifactRow, EditsBy | "channelId">,
): Promise<boolean> {
  if (!a.editorsLimited || madeByPerson(a, userId) || a.editorUserIds.includes(userId)) return true;
  if (a.channelId && a.conversationEdits && (await readsWhereItLives(db, userId, orgId, a.channelId))) return true;
  // Administrators always edit (`sharedByRole` counts them).
  return sharedByRole(db, userId, orgId, a.editorRoleIds);
}

/** Whether a person changes who sees a file (`setFileSharing`, `setFileAccess`): they read it where it lives and edit it. */
async function changesSharing(db: Database, userId: string, orgId: string, a: Readable & Pick<ArtifactRow, EditsBy>) {
  return (await readsItThere(db, userId, orgId, a)) && (await personEdits(db, userId, orgId, a));
}

/** Of these files, the ones whose sharing shows them to this person (`fileSharedSql`), deleted ones included. */
async function sharedWith(db: Database, userId: string, ids: string[]) {
  if (ids.length === 0) return new Set<string>();
  const rows = await db
    .select({ id: artifacts.id })
    .from(artifacts)
    .where(and(inArray(artifacts.id, ids), fileSharedSql(sql`${userId}::text`)));
  return new Set(rows.map((r) => r.id));
}

/**
 * Whether a person reads a conversation's files: a member, anyone for a public channel, an administrator for any
 * channel, whoever sees the task of a task's conversation, whoever reads the file of a live file's conversation.
 */
async function readsWhereItLives(db: Database, userId: string, orgId: string, channelId: string) {
  const [row] = await db
    .select({
      visibility: channels.visibility,
      kind: channels.kind,
      memberId: channelMembers.id,
      // A task's conversation: whoever sees the task (ADR 0145).
      taskReader: taskReaderSql(sql`${channels.id}`, sql`${userId}::text`),
      // A live file's conversation: whoever reads the file (ADR 0199).
      fileReader: sql<boolean>`${channels.kind} = 'file' and ${fileConversationReaderSql(sql`${channels.id}`, sql`${userId}::text`)}`,
      admin: sql<boolean>`${adminChannelSql(sql`${orgId}::uuid`, sql`${userId}::text`)}`,
    })
    .from(channels)
    .leftJoin(channelMembers, and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, userId)))
    .where(and(eq(channels.id, channelId), eq(channels.orgId, orgId)));
  if (!row) return false;
  if (row.kind === "task") return row.taskReader === true || String(row.taskReader) === "t";
  if (row.kind === "file") return row.fileReader === true || String(row.fileReader) === "t";
  return (
    row.memberId !== null ||
    (row.visibility === "public" && row.kind === "channel") ||
    row.admin === true ||
    String(row.admin) === "t"
  );
}

/**
 * The channels whose files this person may read: those they belong to, public channels, tasks they see, the
 * conversations of live files they read, and for an administrator every channel.
 */
async function personReadableChannels(db: Database, userId: string, orgId: string): Promise<string[]> {
  const member = and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, userId));
  const open = and(eq(channels.visibility, "public"), eq(channels.kind, "channel"));
  const rows = await db
    .select({ id: channels.id })
    .from(channels)
    .leftJoin(channelMembers, member)
    .where(
      and(
        eq(channels.orgId, orgId),
        or(
          sql`${channelMembers.id} is not null`,
          open,
          and(eq(channels.kind, "task"), taskReaderSql(sql`${channels.id}`, sql`${userId}::text`)),
          and(eq(channels.kind, "file"), fileConversationReaderSql(sql`${channels.id}`, sql`${userId}::text`)),
          adminChannelSql(sql`${orgId}::uuid`, sql`${userId}::text`),
        ),
      ),
    );
  return rows.map((r) => r.id);
}

/** Whether every version of an artifact in the agents' DM was made by a run for the same person (`agentsDmReads`). */
async function madeForSamePerson(db: Database, dm: AgentsDmReads, artifactId: string) {
  const rows = await db
    .select({ runId: artifactVersions.runId })
    .from(artifactVersions)
    .where(eq(artifactVersions.artifactId, artifactId));
  const results = await Promise.all(rows.map((v) => (v.runId ? dm.ofRun(v.runId) : false)));
  return rows.length > 0 && results.every(Boolean);
}

/** Whether a person may add files to the Drive (`placeNew`); someone who left never does. */
async function addsToDrive(db: Database, orgId: string, userId: string) {
  return can(await getMembership(db, userId, orgId), "upload_files");
}

/** A room no person reads (a routine's, an agents' DM), as a channel row, or null for any other conversation. */
export async function agentRoom(db: Executor, orgId: string, channelId: string) {
  const [channel] = await db
    .select({ kind: channels.kind, dmKey: channels.dmKey })
    .from(channels)
    .where(and(eq(channels.orgId, orgId), eq(channels.id, channelId)));
  return channel && isAgentOnlyDm(channel) ? channel : null;
}

/** A run in this room made a version of the row: a room's files land where people see them, and stay the room's. */
const madeInRoomSql = (roomId: string) => sql`exists (
  select 1 from ${artifactVersions} join ${schema.agentRuns} on ${schema.agentRuns.id} = ${artifactVersions.runId}
  where ${artifactVersions.artifactId} = ${artifacts.id} and ${schema.agentRuns.channelId} = ${roomId})`;

/** Whether a run in `roomId` made a version of this file. */
async function madeInRoom(db: Database, artifactId: string, roomId: string) {
  const [row] = await db
    .select({ id: artifacts.id })
    .from(artifacts)
    .where(and(eq(artifacts.id, artifactId), madeInRoomSql(roomId)));
  return row !== undefined;
}

/** A file this agent's room saved elsewhere (`placeFile`); in the agents' DM, only one made for the same person. */
async function ownRoomFile(db: Database, actor: Extract<ArtifactActor, { type: "agent" }>, orgId: string, id: string) {
  if (!(await agentRoom(db, orgId, actor.channelId)) || !(await madeInRoom(db, id, actor.channelId))) return false;
  const dm = await agentsDmReads(db, orgId, actor.channelId, () => readerOfRun(db, orgId, actor.runId));
  return !dm || madeForSamePerson(db, dm, id);
}

/**
 * An agent's own reach, what `listArtifacts` lists and what it may change: the Drive's files shared with everyone and
 * those it made there (a file of the Drive itself lives with its maker, ADR 0157 amendment 2026-11-17), its run's
 * conversation and public channels it is in (in the agents' DM, only those made for the same person), the
 * conversations it shares with the person behind the run, what its room saved elsewhere, and the live file whose own
 * conversation its run is in (ADR 0199: only agents that may work on the file are members there, `admitFileAgents`).
 */
async function agentReaches(
  db: Database,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  orgId: string,
  a: Pick<
    ArtifactRow,
    "id" | "channelId" | "share" | "createdByType" | "createdById" | "agentViewIds" | "agentEditIds"
  > &
    Partial<Pick<ArtifactRow, "conversationChannelId">>,
) {
  if (a.conversationChannelId && a.conversationChannelId === actor.channelId) return true;
  if (!a.channelId) {
    if (a.share === "everyone" || (a.createdByType === "agent" && a.createdById === actor.agentId)) return true;
    return namedWhereSeen(db, actor, orgId, a);
  }
  if (!(await agentSearchChannels(db, orgId, actor.agentId, actor.channelId, actor.runId)).includes(a.channelId)) {
    const person = await runPerson(db, orgId, actor.runId ?? undefined);
    if (person !== null && (await requesterSharedChannels(db, orgId, actor.agentId, person)).includes(a.channelId))
      return true;
    return (await ownRoomFile(db, actor, orgId, a.id)) || namedWhereSeen(db, actor, orgId, a);
  }
  const dm = await agentsDmReads(db, orgId, a.channelId, () => readerOfRun(db, orgId, actor.runId));
  return !dm || madeForSamePerson(db, dm, a.id);
}

/**
 * A file whoever shares it gave this agent by name, where everyone who reads the run's answer sees it already: a
 * routine's run, which nobody is behind, reads it for the people it reports to without showing it to anyone new. Not
 * where no person reads the answer (a widget's refresh, an agents' DM): there nothing says who would read it later.
 */
async function namedWhereSeen(
  db: Database,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  orgId: string,
  a: Pick<ArtifactRow, "id" | "agentViewIds" | "agentEditIds">,
) {
  if (![...a.agentViewIds, ...a.agentEditIds].includes(actor.agentId)) return false;
  const place = await runPlace(db, actor, orgId);
  if (!place || (await agentRoom(db, orgId, place))) return false;
  return (await readersSee(db, [a.id], place)).has(a.id);
}

/** Whether a run reaches a file through its sharing, by the wiki's rule (`runSharedSql`). */
async function runReachesShared(db: Database, channelId: string, person: string | null, artifactId: string) {
  const [row] = await db
    .select({ id: artifacts.id })
    .from(artifacts)
    .where(and(eq(artifacts.id, artifactId), runSharedSql(person, channelId)));
  return row !== undefined;
}

/**
 * By id an agent also reads whatever the person behind the run may read where it lives, a file shared past its
 * conversation by the wiki's rule (`runSharedSql`), and what a teammate made for that person in the agents' DM, which
 * no person sees: an id reaches it in ways `listArtifacts` doesn't list (passed on by the agent asking it, named in a
 * consulted agent's answer). Only where everyone who reads its answer sees the file too (`agentLevel`).
 */
async function canRead(db: Database, actor: ArtifactActor, orgId: string, a: Pick<ArtifactRow, "id"> & Readable) {
  if (actor.type === "person") return personCanRead(db, actor.userId, orgId, a);
  return (await agentLevel(db, actor, orgId, a)) !== "none";
}

/**
 * What an agent may do with a file (ADR 0202). Agents never widen who sees a file (ADR 0157): an agent gets a level only
 * where it reaches the file, by where it lives or for the person behind its run. There, the agent that made it changes
 * it, and one named on the file has its own level. The others get the file's level for agents: every agent of the
 * workspace for a file of the Drive, the agents where it lives for one in a conversation (an agent elsewhere, asked by
 * someone who reads it, only reads it). A file nobody set this on (from before) keeps the rule from before: an agent
 * where it lives changes it, another asked by someone who reads it reads it. Nothing where some who read the run's answer
 * don't see the file: they would read what the agent says of it.
 */
async function agentLevel(
  db: Database,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  orgId: string,
  a: Pick<ArtifactRow, "id"> & Readable,
): Promise<AccessLevel> {
  const reaches = await agentReaches(db, actor, orgId, a);
  if (!reaches && !(await readsForItsPerson(db, actor, orgId, a))) return "none";
  // `shareArtifact` brings such a file here first, on the word of the person behind the run. A room's own files stay its
  // runs' to read; with no conversation (a picture job), nobody reads what it says.
  const elsewhere = actor.channelId && a.channelId !== actor.channelId;
  if (elsewhere && !(await readersSee(db, [a.id], await runPlace(db, actor, orgId))).has(a.id)) return "none";
  if (a.createdByType === "agent" && a.createdById === actor.agentId) return "edit";
  if (a.agentEditIds.includes(actor.agentId)) return "edit";
  if (a.agentViewIds.includes(actor.agentId)) return "view";
  if (a.agentBase === "none") return "none";
  if (a.agentBase === null) return reaches ? "edit" : "view";
  return !a.channelId || reaches ? a.agentBase : "view";
}

/** Whether an agent reads a file for the person behind its run (their conversations, its sharing, the agents' DM). */
async function readsForItsPerson(
  db: Database,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  orgId: string,
  a: Pick<ArtifactRow, "id"> & Readable,
) {
  const person = await runPerson(db, orgId, actor.runId ?? undefined);
  if (person !== null && (await readsItThere(db, person, orgId, a))) return true;
  if (await runReachesShared(db, actor.channelId, person, a.id)) return true;
  if (person === null || !a.channelId) return false;
  const dm = await agentsDmReads(db, orgId, a.channelId, () => Promise.resolve(person));
  return dm !== null && madeForSamePerson(db, dm, a.id);
}

async function requireMember(db: Database, actor: ArtifactActor, orgId: string) {
  if (actor.type !== "person") return null;
  const membership = await requireActiveMembership(db, actor.userId, orgId);
  return membership;
}

const authorOf = (actor: ArtifactActor): ArtifactAuthor =>
  actor.type === "person" ? { type: "person", id: actor.userId } : { type: "agent", id: actor.agentId };

function view(a: ArtifactRow, canEdit: boolean): ArtifactView {
  return {
    id: a.id,
    kind: a.kind,
    title: a.title,
    version: a.currentVersion,
    channelId: a.channelId,
    threadId: a.threadId,
    createdBy: { type: a.createdByType as ArtifactAuthor["type"], id: a.createdById },
    updatedBy: { type: a.updatedByType as ArtifactAuthor["type"], id: a.updatedById },
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
    canEdit,
    untrusted: a.untrusted,
    inDrive: a.inDrive,
    sharing: sharingOf(a),
    access: accessOf(a),
    folderId: a.folderId,
  };
}

/** People save new versions of tables (editor) and of files (an upload); documents are live files (ADR 0200). */
const editableKind = (kind: ArtifactKind) => kind === "table" || kind === "file";

async function loadArtifact(db: Database, orgId: string, id: string) {
  // A model can send any 36 characters: Postgres would answer with an error about the uuid type.
  if (!UUID.test(id)) return null;
  const [a] = await db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.id, id), eq(artifacts.orgId, orgId), isNull(artifacts.deletedAt)));
  return a ?? null;
}

/** The SQL twin of `closedTo` for Drive listings. */
function fileClosedToAgent(agentId: string) {
  const named = sql`(${agentId}::uuid = any(${artifacts.agentViewIds}) or ${agentId}::uuid = any(${artifacts.agentEditIds}))`;
  return sql`(coalesce(${artifacts.agentBase}, '') = 'none' and not ${named}
    and (${artifacts.createdByType} <> 'agent' or ${artifacts.createdById} <> ${agentId}))`;
}

/**
 * What a search over everything hands an agent, without the files it can't open: in the trash since (the index follows
 * a moment later) or closed to it (the index doesn't know).
 */
export async function fileHitsForAgent<T extends { kind: string; sourceId: string }>(
  db: Executor,
  agent: { orgId: string; agentId: string },
  hits: T[],
): Promise<T[]> {
  const ids = hits.filter((h) => h.kind === "file").map((h) => h.sourceId);
  if (ids.length === 0) return hits;
  const rows = await db
    .select({ id: artifacts.id })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.orgId, agent.orgId),
        inArray(artifacts.id, ids),
        isNull(artifacts.deletedAt),
        not(fileClosedToAgent(agent.agentId)),
      ),
    );
  const open = new Set(rows.map((r) => r.id));
  return hits.filter((h) => h.kind !== "file" || open.has(h.sourceId));
}

/** Closed to agents by whoever shares it (ADR 0202), but for the agent that made it or one named on it. */
const closedTo = (
  a: Pick<ArtifactRow, "agentBase" | "agentViewIds" | "agentEditIds" | "createdByType" | "createdById">,
  agentId: string,
) =>
  a.agentBase === "none" &&
  !(a.createdByType === "agent" && a.createdById === agentId) &&
  ![...a.agentViewIds, ...a.agentEditIds].includes(agentId);

/**
 * The person is in the conversation this file lives in, or made it in the Drive itself: the only files whose name and
 * place an agent says where others read. Not one they see as an administrator or only through its sharing: its place
 * would name someone else's private conversation (ADR 0111).
 */
async function inItsPlace(db: Database, person: string, a: ArtifactRow) {
  if (!a.channelId) return madeByPerson(a, person);
  const [member] = await db
    .select({ id: channelMembers.id })
    .from(channelMembers)
    .where(and(eq(channelMembers.channelId, a.channelId), eq(channelMembers.userId, person)));
  return member !== undefined;
}

/**
 * Whether `share_artifact` brings this file on the word of the person behind the run: theirs where it lives
 * (`inItsPlace`), never one closed to agents.
 */
const bringsOnWord = async (db: Database, agentId: string, person: string, a: ArtifactRow) =>
  !closedTo(a, agentId) && (await inItsPlace(db, person, a));

/** What an agent says it is private, never what it holds: others here don't see it. */
const PRIVATE_HERE = "is private, and not everyone who reads here sees it: they would read what you say of it";

/**
 * What an agent offers, in one short sentence, for a file its person sees that not everyone where it answers sees:
 * sharing it here when it brings it on that person's word (`bringsOnWord`), else their DM.
 */
const waysOut = (name: string, onWord: boolean) =>
  onWord
    ? `share it here, or continue in your DM with ${name}. When ${name} says to share it here (or attached it here), call share_artifact with its id at once: their word is the approval, and it comes with Undo`
    : `continue in your DM with ${name}`;

/**
 * Why an agent can't open or bring a file, with what to do: a bare "not found" left agents asking people to send the
 * file again, and telling them it was missing when they saw it. A file the person behind the run sees is never called
 * missing: the agent hears the way out, never what it holds, and its name and where it is private only when it is
 * theirs where it lives (`inItsPlace`). Any other id gets one text for wrong and out of reach, deleted or not: which of
 * them it is would say a private conversation holds it.
 */
async function agentRefusal(
  db: Database,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  orgId: string,
  id: string,
  /** Refused on its way into the run's conversation (`shareArtifact`), not to be read. */
  bringing = false,
) {
  const [gone] = UUID.test(id)
    ? await db
        .select()
        .from(artifacts)
        .where(and(eq(artifacts.id, id), eq(artifacts.orgId, orgId), sql`${artifacts.deletedAt} is not null`))
    : [];
  if (gone && (await canRead(db, actor, orgId, gone))) {
    return new NotFoundError(
      "File not found: it was deleted and is in the Drive's trash. Say so: restore_files brings it back, or a person restores it from the trash.",
    );
  }
  const person = await runPerson(db, orgId, actor.runId ?? undefined);
  // Out of this run's reach here but theirs: restore_files can't reach it here either.
  if (gone && person && (await personCanRead(db, person, orgId, gone))) {
    return new NotFoundError(
      "File not found: it was deleted and is in the Drive's trash. Say so: a person restores it from the trash.",
    );
  }
  if (!person) {
    return new NotFoundError(
      `File not found from here: ${id}. Nobody is behind this run (a routine or work scheduled for later), so you open only files everyone who reads your report already sees: those of the conversation you report to and of public channels you are in, the Drive files you made, files that give you access by name, and what the whole workspace sees. If the id is right, the file is private where not everyone who reads your report is. Say so in one short sentence in the language of the conversation (never paste this text), without its name or what it holds, and offer the way out: whoever sees it attaches it in the conversation you report to, or gives you access to it by name (Share, "Compartilhar", the Agents row). Never suggest sharing it with the whole workspace for this.`,
    );
  }
  const a = await loadArtifact(db, orgId, id);
  if (a && (await personCanRead(db, person, orgId, a))) {
    const verb = bringing ? "bring" : "open";
    if (closedTo(a, actor.agentId)) {
      return new ForbiddenError(
        `You can't ${verb} this file here: whoever shares it closed it to agents. The id is right, the file is there. Say so in one sentence, without what it holds, with the way out: whoever shares it gives you access (Share, "Compartilhar", the Agents row).`,
      );
    }
    const name = await makerName(db, orgId, "person", person);
    if (!(await inItsPlace(db, person, a))) {
      return new ForbiddenError(
        `You can't ${verb} this file here: it ${PRIVATE_HERE}. The id is right, the file is there. In one short sentence, say it is private, without its name, where it is or what it holds, and offer: ${waysOut(name, false)}.`,
      );
    }
    const file = view(a, false);
    const where = (await artifactOrigins(db, orgId, [file])).origin(file);
    return new ForbiddenError(
      `You can't ${verb} this file here: "${a.title}" (from: ${where}) ${PRIVATE_HERE}. Don't open it or tell what it holds. In one short sentence, say where it is private and offer: ${waysOut(name, true)}.`,
    );
  }
  return new NotFoundError(
    `File not found: ${id} is no file you or the person who asked can open. The id may be wrong, or the file is in a conversation neither of you is in. Copy the whole id from list_artifacts or an "(attached files: …)" line, never from memory. If that isn't it, say so and ask someone who sees the file to attach it here or share it with the people here. This id won't work again.`,
  );
}

async function readable(deps: Pick<ArtifactDeps, "db">, actor: ArtifactActor, orgId: string, id: string) {
  await requireMember(deps.db, actor, orgId);
  const a = await loadArtifact(deps.db, orgId, id);
  if (a && (await canRead(deps.db, actor, orgId, a))) return a;
  if (actor.type === "agent") throw await agentRefusal(deps.db, actor, orgId, id);
  // Not visible = not found: don't reveal files of channels you can't see.
  throw new NotFoundError("Artifact not found");
}

/** Publishing requires the same authority as changing access. An agent must also see it in this run. */
export async function publicLinkFile(
  deps: Pick<ArtifactDeps, "db">,
  orgId: string,
  userId: string,
  id: string,
  agent?: Extract<ArtifactActor, { type: "agent" }>,
) {
  const file = await readable(deps, { type: "person", userId }, orgId, id);
  if (!file.inDrive || !(await changesSharing(deps.db, userId, orgId, file)))
    throw new ForbiddenError("You cannot share this file", "artifact.sharing_forbidden");
  if (agent && !(await canRead(deps.db, agent, orgId, file)))
    throw new ForbiddenError("This agent cannot see that file here");
  return file;
}

/**
 * Why an agent reads a file it may not change (`agentReaches`): a conversation it isn't in, or a file of the Drive
 * itself not shared with everyone (ADR 0157, amendment 2026-11-17), which a person asks it about in the file's own
 * conversation.
 */
const outOfReach = (a: Pick<ArtifactRow, "channelId">) =>
  a.channelId
    ? "it is in a conversation you aren't in"
    : "it is in the Drive, not shared with the whole workspace (who sees it may mention you in its conversation)";

/**
 * `readable` to change a file (ADR 0202): a person who edits it, an agent whose level is edit. An agent hears why and
 * what to do instead; a person a plain refusal (the apps show the file as read only).
 */
async function writable(deps: ArtifactDeps, actor: ArtifactActor, orgId: string, id: string) {
  const a = await readable(deps, actor, orgId, id);
  if (actor.type === "agent") {
    if ((await agentLevel(deps.db, actor, orgId, a)) !== "edit") throw viewOnlyForAgent(a);
  } else if (!(await personEdits(deps.db, actor.userId, orgId, a))) {
    throw new ForbiddenError("You can view this file but not change it", "artifact.view_only");
  }
  return a;
}

/** Why an agent may read a file but not change it, and what it can do instead. */
function viewOnlyForAgent(a: Pick<ArtifactRow, "channelId" | "agentBase">) {
  const why = a.agentBase === null ? outOfReach(a) : "its access lets you read it, not change it";
  return new ForbiddenError(
    `You can read this file but not change it: ${why}. Ask who made it for edit access, or save your version as a new file with create_artifact.`,
    "artifact.view_only",
  );
}

// ── Writes ───────────────────────────────────────────────────────────────────

/** What a version stores: the bytes and their type (and, for a `file`, its name). */
interface Stored {
  body: Uint8Array;
  contentType: string;
  fileName?: string | null;
}

/** An object in the workspace's store, as a version records it. */
export type WrittenBlob = Awaited<ReturnType<typeof writeBlob>>;

async function writeBlob(deps: ArtifactDeps, orgId: string, artifactId: string, version: number, stored: Stored) {
  const location = await deps.blobs.forOrg(orgId);
  const { body, contentType } = stored;
  // The workspace's own bucket counts against no limit of ours.
  if (location.storageConfigId === null) await assertStorageRoom(deps.db, orgId, body.byteLength);
  // A per-write suffix so two saves racing on the same version number never share a key: without it the
  // loser's put overwrites the winner's committed bytes, leaving the row's size and sha not matching disk.
  const key = `${location.prefix}artifacts/${artifactId}/v${version}-${Bun.randomUUIDv7()}`;
  await location.store.put(key, body, { contentType });
  // A picture or a video keeps its size, so a conversation draws its box before it loads.
  const size = stored.fileName !== undefined && stored.fileName !== null ? (imageSize(body) ?? videoSize(body)) : null;
  return {
    storageConfigId: location.storageConfigId,
    key,
    contentType,
    size: body.byteLength,
    sha: sha256Hex(body),
    width: size?.width ?? null,
    height: size?.height ?? null,
  };
}

/** Who may create, and where: people in the Drive or a channel they see; agents in their run's channel and thread. */
async function placeNew(
  db: Database,
  actor: ArtifactActor,
  orgId: string,
  input: { title: string; channelId?: string | null; threadId?: string | null; folderId?: string | null },
) {
  const membership = await requireMember(db, actor, orgId);
  if (membership && !can(membership, "upload_files")) throw new ForbiddenError();
  const title = input.title.trim().slice(0, ARTIFACT_LIMITS.titleChars);
  if (!title) throw new ValidationError("title is required");
  const channelId = actor.type === "agent" ? actor.channelId : (input.channelId ?? null);
  const threadId = actor.type === "agent" ? (actor.threadId ?? null) : (input.threadId ?? null);
  if (channelId && actor.type === "person" && !(await readsWhereItLives(db, actor.userId, orgId, channelId))) {
    throw new NotFoundError("Channel not found");
  }
  const folderId = input.folderId ? await folderInOrg(db, orgId, input.folderId) : null;
  return { title, channelId, threadId, folderId };
}

/** A folder id of this workspace, or "not found". */
async function folderInOrg(db: Database, orgId: string, folderId: string) {
  const [f] = UUID.test(folderId)
    ? await db
        .select({ id: schema.driveFolders.id })
        .from(schema.driveFolders)
        .where(and(eq(schema.driveFolders.orgId, orgId), eq(schema.driveFolders.id, folderId)))
    : [];
  if (!f) throw new NotFoundError("Folder not found");
  return f.id;
}

/**
 * `placeNew` for a Drive file: an agent's run in a room no person reads saves where people follow that run
 * (`peopleSee`): where its routine reports, or the shared Drive when that is what its people chose (`toDrive`), else
 * the conversation a consultation started in. One that answers agents only, or nobody, stays in the room, and
 * `fileReach` tells the agent so.
 */
async function placeFile(
  db: Database,
  actor: ArtifactActor,
  orgId: string,
  input: { title: string; channelId?: string | null; threadId?: string | null; folderId?: string | null },
) {
  const place = await placeNew(db, actor, orgId, input);
  if (actor.type !== "agent" || !actor.runId) return place;
  const room = await agentRoom(db, orgId, actor.channelId);
  if (!room) return place;
  const [run] = await db
    .select()
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.orgId, orgId), eq(schema.agentRuns.id, actor.runId)));
  if (!run) return place;
  const brief = run.background ? await routineBriefOfRun(db, run) : null;
  const toDrive = brief?.toDrive && brief.creatorUserId && (await addsToDrive(db, orgId, brief.creatorUserId));
  return { ...place, ...(toDrive ? { channelId: null, threadId: null } : await peopleSee(db, run, room)) };
}

/** Version 1 of a new artifact: blob, rows, index, audit and the channel event. */
async function insertArtifact(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  input: {
    kind: ArtifactKind;
    title: string;
    channelId: string | null;
    threadId: string | null;
    folderId?: string | null;
    untrusted: boolean;
    /** False for what lives only in its conversation (ADR 0113): out of the Drive and of search. */
    inDrive?: boolean;
    excerpt: string;
    stored: Stored;
    note?: string | null;
    /** Whose file it is, when not the actor's (an imported agent's own files); the audit keeps the actor. */
    author?: ArtifactAuthor;
    /** Its id, chosen before (a live file's pictures are stored under it first). */
    id?: string;
    /** Bytes already in the store (a call's recording, uploaded straight to the bucket): nothing is written. */
    written?: WrittenBlob;
    /** More rows of the same file, in the same transaction (a live file's document and pictures, ADR 0196). */
    inTx?: (tx: Executor, row: ArtifactRow) => Promise<void>;
    /**
     * Who else sees it (ADR 0157): by default its conversation alone, and a file of the Drive itself the whole
     * workspace (amendment 2026-11-17). A copy of a Drive file takes the original's, so it reaches nobody more.
     */
    sharing?: FileSharing;
  },
) {
  const { db } = deps;
  const id = input.id ?? Bun.randomUUIDv7();
  const sharing = input.sharing ?? (input.channelId ? CONVERSATION_ALONE : SHARED_WITH_EVERYONE);
  const blob = input.written ?? (await writeBlob(deps, orgId, id, 1, input.stored));
  const author = input.author ?? authorOf(actor);
  const row = await db.transaction(async (tx) => {
    const [a] = await tx
      .insert(artifacts)
      .values({
        id,
        orgId,
        kind: input.kind,
        title: input.title,
        channelId: input.channelId,
        threadId: input.threadId,
        folderId: input.folderId ?? null,
        untrusted: input.untrusted,
        inDrive: input.inDrive ?? true,
        excerpt: input.excerpt,
        share: sharing.mode,
        shareUserIds: sharing.userIds,
        shareRoleIds: sharing.roleIds,
        currentVersion: 1,
        createdByType: author.type,
        createdById: author.id,
        updatedByType: author.type,
        updatedById: author.id,
      })
      .returning();
    if (!a) throw new Error("artifact insert returned nothing");
    await tx.insert(artifactVersions).values({
      orgId,
      artifactId: id,
      version: 1,
      storageConfigId: blob.storageConfigId,
      blobKey: blob.key,
      contentType: blob.contentType,
      size: blob.size,
      sha256: blob.sha,
      fileName: input.stored.fileName ?? null,
      width: blob.width,
      height: blob.height,
      note: input.note?.trim().slice(0, 500) || null,
      authorType: author.type,
      authorId: author.id,
      runId: actor.type === "agent" ? (actor.runId ?? null) : null,
    });
    await input.inTx?.(tx, a);
    if (input.inDrive !== false) await enqueueIndex(tx, { orgId, kind: "file", sourceId: id });
    await recordAudit(tx, {
      orgId,
      actor: authorOf(actor),
      action: "artifact.created",
      target: { type: "artifact", id },
      details: { kind: input.kind, version: 1, size: blob.size },
    });
    return a;
  });
  const artifact = view(row, editableKind(row.kind));
  if (row.channelId) {
    await publishChannelEvent(deps.pubsub, { type: "artifact.created", channelId: row.channelId, artifact });
  }
  if (row.inDrive) await publishListChanged(deps.pubsub, orgId, "artifacts");
  return { artifact, blob };
}

/** A new version of `current`: blob, rows (a newer version in between is a conflict), index, audit, event. */
export async function insertVersion(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  current: ArtifactRow,
  input: {
    stored: Stored;
    excerpt: string;
    note?: string | null;
    title?: string;
    /** Bytes already in the store (uploaded in parts, ADR 0328): nothing is written. */
    written?: WrittenBlob;
    /** More rows in the same transaction (a live file's checkpoint mark, ADR 0196 §7). */
    inTx?: (tx: Executor) => Promise<void>;
  },
) {
  const { db } = deps;
  const artifactId = current.id;
  const version = current.currentVersion + 1;
  const blob = input.written ?? (await writeBlob(deps, orgId, artifactId, version, input.stored));
  const author = authorOf(actor);
  const title = input.title?.trim().slice(0, ARTIFACT_LIMITS.titleChars) || current.title;
  const note = input.note?.trim().slice(0, 500) || null;
  const row = await db.transaction(async (tx) => {
    const [a] = await tx
      .update(artifacts)
      .set({
        currentVersion: version,
        title,
        excerpt: input.excerpt,
        updatedByType: author.type,
        updatedById: author.id,
        updatedAt: new Date(),
      })
      .where(and(eq(artifacts.id, artifactId), eq(artifacts.currentVersion, current.currentVersion)))
      .returning();
    if (!a) throw new ConflictError("Someone saved a newer version. Reload and try again.");
    await tx.insert(artifactVersions).values({
      orgId,
      artifactId,
      version,
      storageConfigId: blob.storageConfigId,
      blobKey: blob.key,
      contentType: blob.contentType,
      size: blob.size,
      sha256: blob.sha,
      fileName: input.stored.fileName ?? null,
      width: blob.width,
      height: blob.height,
      note,
      authorType: author.type,
      authorId: author.id,
      runId: actor.type === "agent" ? (actor.runId ?? null) : null,
    });
    await input.inTx?.(tx);
    await enqueueIndex(tx, { orgId, kind: "file", sourceId: artifactId });
    await recordAudit(tx, {
      orgId,
      actor: author,
      action: "artifact.version_created",
      target: { type: "artifact", id: artifactId },
      details: { version, size: blob.size, note },
    });
    return a;
  });
  const artifact = view(row, editableKind(row.kind));
  if (row.channelId) {
    await publishChannelEvent(deps.pubsub, { type: "artifact.updated", channelId: row.channelId, artifact });
  }
  if (row.inDrive) await publishListChanged(deps.pubsub, orgId, "artifacts");
  return { artifact, blob, version };
}

/**
 * Creates an artifact (version 1). People create in the Drive (no channel:
 * the whole org sees it) or in a channel they belong to; agents create in
 * the channel and thread of their run (`placeFile`). `html` is stored as is
 * and marked untrusted. Never a `file` (see `createFileArtifact`).
 */
export async function createArtifact(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  input: {
    title: string;
    content: unknown;
    channelId?: string | null;
    threadId?: string | null;
    folderId?: string | null;
    /** Version 1's note (where it came from, ADR 0198). */
    note?: string | null;
  },
): Promise<ArtifactDetailView> {
  const raw = (input.content ?? {}) as Record<string, unknown>;
  if (raw.kind === "document") return createDocument(deps, actor, orgId, { ...input, markdown: documentMarkdown(raw) });
  const place = await placeFile(deps.db, actor, orgId, input);
  const content = validateContent(input.content);
  const { artifact } = await insertArtifact(deps, actor, orgId, {
    ...place,
    kind: content.kind,
    untrusted: content.kind === "html",
    excerpt: excerptOf(content),
    stored: encode(content),
    note: input.note ?? null,
  });
  return detail(artifact, 1, content);
}

/**
 * A document from Markdown (ADR 0200): a live file people and agents then edit together, made where `createArtifact`
 * makes any file. Refused past the documents' limits, as a live file is.
 */
async function createDocument(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  input: {
    title: string;
    markdown: string;
    channelId?: string | null;
    threadId?: string | null;
    folderId?: string | null;
    note?: string | null;
  },
): Promise<ArtifactDetailView> {
  const doc = documentFromMarkdown(input.markdown, originOfActor(actor));
  try {
    const over = overLimit(doc, "document");
    if (over) throw new ValidationError(`The file would be too large (${over})`, "live.too_large", { limit: over });
    const problems = liveProblems(doc);
    if (problems.length > 0) throw new ValidationError(`The file can't be made: ${problems[0]}`);
    const artifact = await insertLiveArtifact(deps, actor, orgId, {
      kind: "document",
      title: input.title,
      channelId: input.channelId,
      threadId: input.threadId,
      folderId: input.folderId,
      doc,
      note: input.note ?? null,
    });
    return detail(artifact, 1, liveContentOf(doc, "document"));
  } finally {
    doc.destroy();
  }
}

/**
 * What an agent shows in its conversation (ADR 0113): a live block or a poll. Stored like any file, for its channel's
 * visibility, versions and the card on the message, but out of the Drive and of search. Runs apart like a page.
 */
export async function createConversationArtifact(
  deps: ArtifactDeps,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  orgId: string,
  input: { title: string; content: Extract<ArtifactContent, { kind: ConversationKind }> },
): Promise<ArtifactDetailView> {
  const place = await placeNew(deps.db, actor, orgId, input);
  const content = validateContent(input.content) as Extract<ArtifactContent, { kind: ConversationKind }>;
  const { artifact } = await insertArtifact(deps, actor, orgId, {
    ...place,
    kind: content.kind,
    untrusted: true,
    inDrive: false,
    excerpt: excerptOf(content),
    stored: encode(content),
  });
  return detail(artifact, 1, content);
}

/** "Guardar no Drive": a block a person wants to keep joins the Drive and search (ADR 0113). */
export async function keepBlock(deps: ArtifactDeps, userId: string, orgId: string, artifactId: string) {
  const actor: ArtifactActor = { type: "person", userId };
  const current = await readable(deps, actor, orgId, artifactId);
  if (current.kind !== "block") throw new ValidationError("only a block can be kept");
  if (current.inDrive) return view(current, false);
  const row = await deps.db.transaction(async (tx) => {
    const [a] = await tx
      .update(artifacts)
      .set({ inDrive: true })
      .where(and(eq(artifacts.id, artifactId), eq(artifacts.orgId, orgId)))
      .returning();
    if (!a) throw new NotFoundError("Artifact not found");
    await enqueueIndex(tx, { orgId, kind: "file", sourceId: artifactId });
    return a;
  });
  const artifact = view(row, false);
  if (row.channelId) {
    await publishChannelEvent(deps.pubsub, { type: "artifact.updated", channelId: row.channelId, artifact });
  }
  await publishListChanged(deps.pubsub, orgId, "artifacts");
  return artifact;
}

/**
 * Saves a new version (always; old versions stay). People pass the version
 * they edited (`baseVersion`): a newer one in between is a conflict (409).
 */
export async function updateArtifact(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  artifactId: string,
  input: { content: unknown; note?: string | null; baseVersion?: number; title?: string },
): Promise<ArtifactDetailView> {
  const current = await writable(deps, actor, orgId, artifactId);
  if (current.kind === "file") {
    throw new ValidationError("this artifact is an uploaded file: send a new version of the file instead");
  }
  if (isLiveArtifactKind(current.kind)) throw liveOnly(current.kind);
  const content = validateContent(input.content);
  if (content.kind !== current.kind) throw new ValidationError(`this artifact is a ${current.kind}`);
  if (actor.type === "person" && !editableKind(current.kind)) {
    throw new ForbiddenError("Only documents and tables can be edited here");
  }
  if (input.baseVersion !== undefined && input.baseVersion !== current.currentVersion) {
    throw new ConflictError("Someone saved a newer version. Reload and try again.");
  }
  const { artifact, version } = await insertVersion(deps, actor, orgId, current, {
    stored: encode(content),
    excerpt: excerptOf(content),
    note: input.note,
    title: input.title,
  });
  return detail(artifact, version, content);
}

/** Refuses a file over `max` bytes. */
export function assertFileSize(size: number, max: number) {
  if (size <= max) return;
  const maxMb = Math.floor(max / 1024 / 1024);
  throw new ValidationError(`the file is too large (max ${maxMb} MB)`, "artifact.file_too_large", { maxMb });
}

/** The type a font is stored as, once read (ADR 0220 §2): one the server can't read never reaches the Drive as a font. */
export function fontTypeOf(bytes: Uint8Array): string | null {
  const font = sniffFont(bytes);
  if (!font) return null;
  try {
    readFont(bytes);
  } catch (error) {
    throw new ValidationError(
      `This font can't be used: ${error instanceof FontError ? error.message : "it couldn't be read"}`,
      "live.font_invalid",
    );
  }
  return fontMediaType(font);
}

/** A file's bytes: in hand, or already in the workspace's store (uploaded in parts, ADR 0328). */
export type FileSource = { bytes: Uint8Array; written?: undefined } | { written: WrittenBlob; bytes?: undefined };

/** Checks a file's name and size and describes it (ADR 0025). */
function fileInput(deps: ArtifactDeps, input: { name: string; contentType?: string | null } & FileSource) {
  const name = cleanFileName(input.name);
  if (input.written) {
    // Checked where it was put together.
    const stored: Stored = { body: new Uint8Array(0), contentType: input.written.contentType, fileName: name };
    return { name, stored, written: input.written };
  }
  assertFileSize(input.bytes.byteLength, Math.min(ARTIFACT_LIMITS.fileBytes, deps.maxFileBytes ?? Infinity));
  const contentType = fontTypeOf(input.bytes) ?? fileContentType(name, input.contentType);
  return { name, stored: { body: input.bytes, contentType, fileName: name } satisfies Stored };
}

/** What a `file` version just stored reads as: a small text file's words too, read back when they aren't in hand. */
async function savedFileContent(
  deps: ArtifactDeps,
  orgId: string,
  name: string,
  blob: WrittenBlob,
  source: FileSource,
) {
  if (source.bytes) return storedFileContent(name, blob, source.bytes);
  if (!wantsFileText({ fileName: name, contentType: blob.contentType, size: blob.size }))
    return storedFileContent(name, blob, new Uint8Array(0));
  const store = await deps.blobs.forConfig(orgId, blob.storageConfigId);
  return storedFileContent(name, blob, (await store.get(blob.key))?.body ?? new Uint8Array(0));
}

/** The file the actor already keeps of these bytes in this very thread (another's may be erased with it, ADR 0190). */
async function sameBytesHere(
  db: Database,
  actor: ArtifactActor,
  orgId: string,
  place: { channelId: string | null; threadId: string | null },
  bytes: Uint8Array,
) {
  if (!place.channelId) return null;
  const author = authorOf(actor);
  const rows = await db
    .select({ artifact: artifacts, version: artifactVersions })
    .from(artifacts)
    .innerJoin(
      artifactVersions,
      and(eq(artifactVersions.artifactId, artifacts.id), eq(artifactVersions.version, artifacts.currentVersion)),
    )
    .where(
      and(
        eq(artifacts.orgId, orgId),
        eq(artifacts.channelId, place.channelId),
        place.threadId ? eq(artifacts.threadId, place.threadId) : isNull(artifacts.threadId),
        eq(artifacts.kind, "file"),
        eq(artifacts.untrusted, true),
        eq(artifacts.createdByType, author.type),
        eq(artifacts.createdById, author.id),
        isNull(artifacts.deletedAt),
        eq(artifactVersions.sha256, sha256Hex(bytes)),
      ),
    )
    .orderBy(desc(artifacts.updatedAt))
    .limit(5);
  // In the agents' DM, one made for another person isn't read here.
  for (const row of rows) if (await canRead(db, actor, orgId, row.artifact)) return row;
  return null;
}

/**
 * Stores any bytes as a `file` artifact (version 1), with the original name,
 * type, size and SHA-256 (ADR 0025). Always untrusted: downloaded as an
 * attachment, never rendered on the app's origin. Placed like `createArtifact`.
 */
export async function createFileArtifact(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  input: FileSource & {
    title: string;
    name: string;
    /** Its id, chosen before its bytes were stored under it. */
    id?: string;
    contentType?: string | null;
    channelId?: string | null;
    threadId?: string | null;
    folderId?: string | null;
    note?: string | null;
    author?: ArtifactAuthor;
    /**
     * What a tool brought back for the agent to work on, not saved for anyone: it stays in the run's conversation, and
     * the same bytes brought again are the file already there.
     */
    byProduct?: boolean;
  },
): Promise<ArtifactDetailView> {
  const place = await (input.byProduct ? placeNew : placeFile)(deps.db, actor, orgId, input);
  const same = input.byProduct && input.bytes ? await sameBytesHere(deps.db, actor, orgId, place, input.bytes) : null;
  if (same) {
    const { artifact, version } = same;
    return detail(
      view(artifact, editableKind(artifact.kind)),
      version.version,
      fileContent(version, input.bytes ?? null),
    );
  }
  const file = fileInput(deps, input);
  const { artifact, blob } = await insertArtifact(deps, actor, orgId, {
    ...place,
    id: input.id,
    kind: "file",
    untrusted: true,
    excerpt: file.name,
    stored: file.stored,
    written: file.written,
    note: input.note,
    author: input.author,
  });
  return detail(artifact, 1, await savedFileContent(deps, orgId, file.name, blob, input));
}

/**
 * A `file` artifact (version 1) of bytes already in the workspace's store, in a conversation, with no check of who
 * may add files there: a call's recording, uploaded by the recorder, lands in its call's conversation. Its size is
 * counted like any file's, never refused after the fact.
 */
export async function createFileArtifactFromBlob(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  input: { id: string; orgId: string; title: string; name: string; channelId: string; blob: WrittenBlob },
): Promise<ArtifactView> {
  const name = cleanFileName(input.name);
  const { artifact } = await insertArtifact(deps, actor, input.orgId, {
    id: input.id,
    kind: "file",
    title: input.title.trim().slice(0, ARTIFACT_LIMITS.titleChars),
    channelId: input.channelId,
    threadId: null,
    untrusted: true,
    excerpt: name,
    stored: { body: new Uint8Array(0), contentType: input.blob.contentType, fileName: name },
    written: input.blob,
  });
  return artifact;
}

/**
 * The file this agent already has in its conversation under the name a new one would get (`title`, or the path's file
 * name with none given), of a kind that keeps versions: the newest.
 */
export async function sameFileHere(
  db: Database,
  place: { orgId: string; agentId: string; channelId: string },
  file: { path: string; title: string; kinds: ArtifactKind[] },
): Promise<{ id: string; kind: ArtifactKind; title: string; version: number } | null> {
  const base = cleanFileName(file.path);
  // A folder goes as its .zip.
  const names = file.title ? [file.title.trim()] : [base, `${base}.zip`];
  const rows = await db
    .select({ artifact: artifacts, version: artifactVersions })
    .from(artifacts)
    .innerJoin(
      artifactVersions,
      and(eq(artifactVersions.artifactId, artifacts.id), eq(artifactVersions.version, artifacts.currentVersion)),
    )
    .where(
      and(
        eq(artifacts.orgId, place.orgId),
        eq(artifacts.channelId, place.channelId),
        eq(artifacts.createdByType, "agent"),
        eq(artifacts.createdById, place.agentId),
        isNull(artifacts.deletedAt),
        inArray(artifacts.kind, file.kinds),
        or(inArray(artifacts.title, names), file.title ? undefined : inArray(artifactVersions.fileName, names)),
      ),
    )
    .orderBy(desc(artifacts.updatedAt))
    .limit(10);
  const same = rows.find(
    ({ artifact, version }) =>
      artifact.kind !== "file" || keepsVersions(fileContent(version, null), artifact.currentVersion),
  )?.artifact;
  return same ? { id: same.id, kind: same.kind, title: same.title, version: same.currentVersion } : null;
}

/** The `file` a new version of these may go to: one the actor writes, of a kind that keeps versions. */
export async function versionedFile(deps: ArtifactDeps, actor: ArtifactActor, orgId: string, artifactId: string) {
  const current = await writable(deps, actor, orgId, artifactId);
  if (isLiveArtifactKind(current.kind)) throw liveOnly(current.kind);
  if (current.kind !== "file") {
    throw new ValidationError(`this artifact is a ${current.kind}, not an uploaded file`);
  }
  const latest = await versionRow(deps.db, current);
  if (!keepsVersions(fileContent(latest, null), current.currentVersion)) {
    throw new ValidationError(
      "this file is a snapshot (an image, a video or a recording): send it as a new file",
      "artifact.not_versioned",
    );
  }
  return current;
}

/** Where a new file of these would go, or why it can't: asked before its bytes are sent (ADR 0328). */
export const checkFilePlace = (
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  input: { title: string; channelId?: string | null; threadId?: string | null; folderId?: string | null },
) => placeFile(deps.db, actor, orgId, input);

/** A new version of a `file` artifact (who may: like documents and tables). */
export async function addFileVersion(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  artifactId: string,
  input: FileSource & {
    name: string;
    contentType?: string | null;
    note?: string | null;
    title?: string;
    baseVersion?: number;
  },
): Promise<ArtifactDetailView> {
  const current = await versionedFile(deps, actor, orgId, artifactId);
  if (input.baseVersion !== undefined && input.baseVersion !== current.currentVersion) {
    throw new ConflictError("Someone saved a newer version. Reload and try again.");
  }
  const file = fileInput(deps, input);
  const { artifact, blob, version } = await insertVersion(deps, actor, orgId, current, {
    stored: file.stored,
    written: file.written,
    excerpt: file.name,
    note: input.note,
    title: input.title,
  });
  return detail(artifact, version, await savedFileContent(deps, orgId, file.name, blob, input));
}

/**
 * Why a run can't show a file of a private conversation to the whole workspace, null when it can. Only someone who may
 * add to the Drive widens an audience: the person behind the run, or the creator of the routine it works for in a room
 * no person reads (a run a report woke sits in a conversation, whose private text is no routine's to publish). And a
 * file it didn't make takes more: a routine only moves what its room alone made, and a run that read outside content
 * moves nothing of anyone's, so an injected page can't publish a person's private file.
 */
async function sharedDriveRefusal(
  db: Database,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  orgId: string,
  a: ArtifactRow,
) {
  const [here] = await db
    .select({ kind: channels.kind, visibility: channels.visibility })
    .from(channels)
    .where(eq(channels.id, a.channelId as string));
  if (!(await hasScope(db, orgId, actor.agentId, null, "drive:write"))) return "this agent may not add to the Drive";
  if (here?.kind === "channel" && here.visibility === "public") return null;
  const runId = actor.runId ?? "";
  if (runId && (await answersAgentsOnly(db, orgId, runId))) {
    return "nothing of this run reaches people, it answers the agent that asked";
  }
  const authority = await runAuthorityById(db, orgId, runId);
  const room = await agentRoom(db, orgId, actor.channelId);
  const asker = authority.personId ?? (room ? routineCreatorOf(authority) : null);
  if (!asker || !(await addsToDrive(db, orgId, asker))) {
    return "only a person who may add files to the Drive can ask for that, and nobody who can is behind this run";
  }
  const made = await db
    .select({ runId: artifactVersions.runId, roomId: schema.agentRuns.channelId })
    .from(artifactVersions)
    .leftJoin(schema.agentRuns, eq(schema.agentRuns.id, artifactVersions.runId))
    .where(eq(artifactVersions.artifactId, a.id));
  if (made.every((m) => m.runId === runId)) return null;
  if (!authority.personId) {
    return made.every((m) => m.roomId === actor.channelId)
      ? null
      : "a person changed this file where it is, so only a person can ask to move it";
  }
  return (await runItselfReadOutside(db, orgId, runId))
    ? "this run read content from outside and didn't make this file. It moves when the person asks for it in a new message"
    : null;
}

/**
 * `shared_drive`: the file leaves its conversation for the workspace's shared Drive (no channel), shared with
 * everyone there (`sharedDriveRefusal`; ADR 0157, amendment 2026-11-17). Links and cards keep working, since it is
 * the same file.
 */
export async function moveToSharedDrive(
  deps: ArtifactDeps,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  orgId: string,
  artifactId: string,
) {
  const a = await writable(deps, actor, orgId, artifactId);
  if (!a.inDrive) throw new ValidationError(`a ${a.kind} lives in its conversation, not in the Drive`);
  if (!a.channelId) return;
  const refusal = await sharedDriveRefusal(deps.db, actor, orgId, a);
  if (refusal) throw new ForbiddenError(refusal);
  const row = await deps.db.transaction(async (tx) => {
    const [moved] = await tx
      .update(artifacts)
      .set({ channelId: null, threadId: null, share: "everyone", shareUserIds: [], shareRoleIds: [] })
      .where(and(eq(artifacts.id, a.id), eq(artifacts.orgId, orgId)))
      .returning();
    if (!moved) throw new NotFoundError("Artifact not found");
    await enqueueIndex(tx, { orgId, kind: "file", sourceId: a.id });
    await recordAudit(tx, {
      orgId,
      actor: authorOf(actor),
      action: "artifact.moved_to_drive",
      target: { type: "artifact", id: a.id },
      details: { fromChannelId: a.channelId },
    });
    return moved;
  });
  const artifact = view(row, editableKind(row.kind));
  await publishChannelEvent(deps.pubsub, { type: "artifact.updated", channelId: a.channelId, artifact });
  await publishListChanged(deps.pubsub, orgId, "artifacts");
}

const SHARED_DRIVE_HINT = "To put it there: update_artifact with shared_drive: true.";

/** Where a file is and who sees it, for an agent to tell people (what `withPersonFacts` shows them). */
export async function fileReach(db: Database, orgId: string, artifactId: string, hint = SHARED_DRIVE_HINT) {
  const [a] = await db
    .select({
      channelId: artifacts.channelId,
      kind: channels.kind,
      name: channels.name,
      open: channels.visibility,
      share: artifacts.share,
      userIds: artifacts.shareUserIds,
      roleIds: artifacts.shareRoleIds,
      createdByType: artifacts.createdByType,
      createdById: artifacts.createdById,
    })
    .from(artifacts)
    .leftJoin(channels, eq(channels.id, artifacts.channelId))
    .where(and(eq(artifacts.id, artifactId), eq(artifacts.orgId, orgId)));
  if (!a || (!a.channelId && a.share === "everyone")) {
    return "It is in the workspace's shared Drive: everyone in the workspace sees it.";
  }
  if (!a.channelId) {
    // A file of the Drive itself lives with its maker (ADR 0157, amendment 2026-11-17).
    const maker = await makerName(db, orgId, a.createdByType, a.createdById);
    const who =
      a.share === "people"
        ? `${maker}, ${await sharedList(db, orgId, a.userIds, a.roleIds)}`
        : `${maker} and administrators`;
    return `It is in the Drive, not shared with the whole workspace: only ${who} see it.`;
  }
  if (a.share === "everyone") return "It was shared with the whole workspace: everyone in the workspace sees it.";
  const notShared = `in the Drive's private section, not in the shared Drive. ${hint}`.trimEnd();
  if (a.share === "people") {
    return `Who reads its conversation sees it, and it is also shared with ${await sharedList(db, orgId, a.userIds, a.roleIds)}: it is ${notShared}`;
  }
  if (a.kind === "task") return "It is in the Drive, on its task: whoever sees the task sees it.";
  if (a.kind === "channel" && a.open === "public") {
    return `It is in the shared Drive, from #${a.name}: everyone in the workspace sees it.`;
  }
  if (a.kind === "channel") return `Only the members of #${a.name} and administrators see it: it is ${notShared}`;
  const people = await db
    .select({ name: schema.users.name })
    .from(channelMembers)
    .innerJoin(schema.users, eq(schema.users.id, channelMembers.userId))
    .where(eq(channelMembers.channelId, a.channelId));
  if (people.length > 0) return `Only ${people.map((p) => p.name).join(", ")} can see it: it is ${notShared}`;
  return `No person sees it: it is in a conversation between agents, not in the shared Drive. Don't say it is saved for people. ${hint}`.trimEnd();
}

/** Who made a file, for `fileReach`: a person's name, an agent's handle. */
async function makerName(db: Database, orgId: string, type: string, id: string) {
  if (type === "agent") {
    const [agent] = UUID.test(id)
      ? await db
          .select({ handle: schema.agents.handle })
          .from(schema.agents)
          .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, id)))
      : [];
    return agent ? `@${agent.handle}` : "the agent that made it";
  }
  const [person] = await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, id));
  return person?.name ?? "the person who made it";
}

/** Who a people list adds, for `fileReach`: "Ana, the role Finance and administrators". */
async function sharedList(db: Database, orgId: string, userIds: string[], roleIds: string[]) {
  const [people, roles] = await Promise.all([
    userIds.length
      ? db.select({ name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, userIds))
      : Promise.resolve([]),
    roleIds.length
      ? db
          .select({ name: schema.orgRoles.name })
          .from(schema.orgRoles)
          .where(and(eq(schema.orgRoles.orgId, orgId), inArray(schema.orgRoles.id, roleIds)))
      : Promise.resolve([]),
  ]);
  const names = [...people.map((p) => p.name), ...roles.map((r) => `the role ${r.name}`), "administrators"];
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The Drive files a run saved, as a message carries them, of those the people of `channelId` see (or everyone does: a
 * file of the Drive itself only when shared with everyone, ADR 0157 amendment 2026-11-17).
 */
export function filesOfRun(db: Executor, orgId: string, runId: string, channelId: string) {
  return db
    .selectDistinct({ id: artifacts.id, version: artifacts.currentVersion, title: artifacts.title })
    .from(artifacts)
    .innerJoin(artifactVersions, eq(artifactVersions.artifactId, artifacts.id))
    .where(
      and(
        eq(artifacts.orgId, orgId),
        eq(artifactVersions.runId, runId),
        isNull(artifacts.deletedAt),
        eq(artifacts.inDrive, true),
        or(and(isNull(artifacts.channelId), eq(artifacts.share, "everyone")), eq(artifacts.channelId, channelId)),
      ),
    );
}

async function versionRow(db: Database, a: ArtifactRow, version?: number) {
  const wanted = version ?? a.currentVersion;
  // A link's `?version=abc` names no version: Postgres would fail on it, a failure of ours to whoever opened it.
  const [v] = Number.isSafeInteger(wanted)
    ? await db
        .select()
        .from(artifactVersions)
        .where(and(eq(artifactVersions.artifactId, a.id), eq(artifactVersions.version, wanted)))
    : [];
  if (!v) throw new NotFoundError("Version not found", "artifact.version_not_found", { latest: a.currentVersion });
  return v;
}

/** A version's bytes whole: refused past what fits in memory, which only a file uploaded in parts passes. */
async function readVersion(deps: ArtifactDeps, a: ArtifactRow, v: VersionRow) {
  assertFileSize(v.size, ARTIFACT_LIMITS.fileBytes);
  const store = await deps.blobs.forConfig(a.orgId, v.storageConfigId);
  const object = await store.get(v.blobKey);
  if (!object) throw new NotFoundError("The stored file is missing");
  return object;
}

/** A version's content: decoded text kinds; a `file`'s metadata (its bytes read only for a small text file). */
async function contentOf(deps: ArtifactDeps, a: ArtifactRow, v: VersionRow): Promise<ArtifactContent> {
  if (a.kind === "file") return fileContent(v, wantsFileText(v) ? (await readVersion(deps, a, v)).body : null);
  // A live file's version is a snapshot of its document: its preview, as the head's (ADR 0196 §7).
  if (isLiveArtifactKind(a.kind)) return snapshotContent(a.kind, (await readVersion(deps, a, v)).body, v.contentType);
  const body = (await readVersion(deps, a, v)).body;
  try {
    return decode(a.kind, body);
  } catch (err) {
    // Bytes that no longer parse (a write a crash cut short leaves zeros) read as a missing file: a conversation's cards
    // leave this one out instead of the whole page failing.
    if (err instanceof SyntaxError) throw new NotFoundError("The stored file can't be read");
    throw err;
  }
}

/** What an artifact holds and where it lives, for the server's own work on it (a poll's close): nobody's access is checked. */
export async function artifactContent(deps: ArtifactDeps, orgId: string, artifactId: string) {
  const a = await loadArtifact(deps.db, orgId, artifactId);
  return a && { channelId: a.channelId, content: await contentOf(deps, a, await versionRow(deps.db, a)) };
}

/**
 * A block's parts at `version`, or null for a page or anything else: what the agent's context computes the block's
 * results from (`blockStateNotes`). The context only names blocks of messages the run already reads.
 */
export async function blockSpecAt(
  deps: ArtifactDeps,
  orgId: string,
  artifactId: string,
  version: number,
): Promise<BlockSpec | null> {
  const [a] = await deps.db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.id, artifactId), eq(artifacts.orgId, orgId), isNull(artifacts.deletedAt)));
  if (a?.kind !== "block") return null;
  const v = await versionRow(deps.db, a, version).catch(() => null);
  if (!v) return null;
  const content = await contentOf(deps, a, v);
  return content.kind === "block" ? (content.spec ?? null) : null;
}

/** A voice message's recording an agent names by its clip id instead of a file's (`voiceRecording`); null otherwise. */
const recordingFor = (deps: ArtifactDeps, actor: ArtifactActor, orgId: string, id: string) =>
  actor.type === "agent" ? voiceRecording(deps, actor, orgId, id) : null;

/**
 * Where the bytes of a `file` artifact at `version` (default: latest) are, after
 * the visibility check: for `import_file` and the like. A voice clip's id gives its recording.
 */
export async function storedFileOfArtifact(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  artifactId: string,
  version?: number,
) {
  const voice = await recordingFor(deps, actor, orgId, artifactId);
  if (voice) {
    const { name, storageConfigId, blobKey, size } = voice;
    return { version: 1, name, storageConfigId, blobKey, size, sha256: null };
  }
  const a = await readable(deps, actor, orgId, artifactId);
  if (a.kind !== "file") throw new ValidationError(`this artifact is a ${a.kind}, not an uploaded file`);
  const v = await versionRow(deps.db, a, version);
  return {
    version: v.version,
    name: v.fileName ?? "file",
    storageConfigId: v.storageConfigId,
    blobKey: v.blobKey,
    size: v.size,
    sha256: v.sha256,
  };
}

/** What a file written here goes to another app as, when its id names no format. The other kinds don't go. */
const SENT_AS: Partial<Record<ArtifactKind, ArtifactFileFormat>> = {
  document: "pdf",
  spreadsheet: "xlsx",
  slides: "pptx",
  table: "csv",
};
const SENT_FORMATS: ReadonlySet<string> = new Set(["pdf", "docx", "md", "xlsx", "csv", "pptx"]);
/** An export is made whole in memory, several times its size, on a server every workspace shares. */
export const SENT_EXPORT_MAX_BYTES = 50 * 1024 * 1024;
const SENT_ID = /^([0-9a-f-]{36})(?:\.(\w+))?$/i;

/** A file on its way out of the workspace (`sentFileOf`): what a card says of it, and its bytes. */
export interface SentFile {
  /** As it was asked for: the file's id, with the format when it was given one. */
  id: string;
  /** The state of the file these are of: an uploaded file's or a table's version, a live file's last change after an `h`. */
  pin: string;
  name: string;
  contentType: string;
  size: number;
  read(): Promise<Uint8Array>;
}

/**
 * A file as the actor reads it, for what posts it elsewhere (ADR 0170): an uploaded file's own and a voice clip's
 * recording by the clip's id (an ending after the id must be the file's own), and a file written here as its download,
 * in the format its id ends with (`<id>.docx`) or its kind's (`SENT_AS`; a document whose letters our PDFs can't draw
 * goes as Word). Refused over `maxBytes`, a file written here over `SENT_EXPORT_MAX_BYTES` too; without `maxBytes`, only
 * what was uploaded or recorded is taken. `pin`: that state of it and no other, so a live file changed since is refused.
 * No `actor`: this server goes on with a file an agent sent, which was checked then.
 */
export async function sentFileOf(
  deps: ArtifactDeps,
  actor: ArtifactActor | null,
  orgId: string,
  fileId: string,
  maxBytes?: number,
  pin?: string,
): Promise<SentFile> {
  const [, id = "", ending] = SENT_ID.exec(fileId) ?? [];
  if (!UUID.test(id)) throw new ValidationError(`${fileId} isn't a Drive file's id`);
  const ext = ending?.toLowerCase();
  const checkStored = (name: string, size: number) => {
    if (ext && ext !== extensionOf(name)) {
      throw new ValidationError("this file was uploaded and goes as it is: give its id alone");
    }
    if (maxBytes !== undefined) assertFileSize(size, maxBytes);
  };
  const voice = actor ? await recordingFor(deps, actor, orgId, id) : await voiceRecording(deps, null, orgId, id);
  if (voice) {
    const { name, contentType, size } = voice;
    checkStored(name, size);
    return { id: fileId, pin: "1", name, contentType, size, read: () => voice.read() };
  }
  const a = actor ? await readable(deps, actor, orgId, id) : await loadArtifact(deps.db, orgId, id);
  if (!a) throw new NotFoundError("Artifact not found", "artifact.not_found");
  const own = SENT_AS[a.kind];
  if (own && maxBytes !== undefined) {
    if (ext && !SENT_FORMATS.has(ext)) {
      throw new ValidationError(
        `${ext.toUpperCase()} export is not available for this file`,
        "artifact.format_unavailable",
      );
    }
    const format = (ext as ArtifactFileFormat | undefined) ?? own;
    const max = Math.min(maxBytes, SENT_EXPORT_MAX_BYTES);
    const live = isLiveArtifactKind(a.kind);
    const version = live ? a.currentVersion : pin ? Number(pin) : a.currentVersion;
    const out = await downloadOf(deps, a, {
      format,
      sent: { maxBytes: max, orWord: !ext },
      ...(live ? {} : { version }),
    });
    const now = live ? `h${out.head}` : String(version);
    if (pin && pin !== now) throw new ConflictError("this file was changed since", "artifact.changed_since");
    assertFileSize(out.body.byteLength, max);
    // Its title as people read it: a download's name keeps only the letters A to Z.
    const name = cleanFileName(`${a.title.replace(/[\\/]/g, "-")}.${extensionOf(out.filename)}`);
    const { body, contentType } = out;
    return { id: fileId, pin: now, name, contentType, size: body.byteLength, read: async () => body };
  }
  if (a.kind !== "file") throw new ValidationError(`this artifact is a ${a.kind}, not an uploaded file`);
  const v = await versionRow(deps.db, a, pin ? Number(pin) : undefined);
  const name = v.fileName ?? "file";
  checkStored(name, v.size);
  return {
    id: fileId,
    pin: String(v.version),
    name,
    contentType: fileContentType(name, v.contentType),
    size: v.size,
    read: async () => (await readVersion(deps, a, v)).body,
  };
}

/** `sentFileOf` with its bytes, for what sends it at once. */
export async function fileBytesOf(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  fileId: string,
  maxBytes?: number,
) {
  const { name, contentType, read } = await sentFileOf(deps, actor, orgId, fileId, maxBytes);
  return { name, contentType, bytes: await read() };
}

/**
 * An uploaded file's stored bytes by its id alone, with no reader: only for a link this server signed for a file an
 * agent could read when it made it (`openConnectorMedia`), a voice clip's recording included. Null when it is gone.
 */
export async function storedFileById(
  deps: ArtifactDeps,
  orgId: string,
  artifactId: string,
  version?: number,
): Promise<StoredDownload | null> {
  if (!UUID.test(artifactId) || !UUID.test(orgId)) return null;
  const voice = await voiceRecording(deps, null, orgId, artifactId).catch(() => null);
  if (voice) {
    const store = await deps.blobs.forConfig(orgId, voice.storageConfigId);
    return {
      store,
      key: voice.blobKey,
      size: voice.size,
      sha256: "",
      contentType: voice.contentType,
      filename: voice.name,
    };
  }
  const [a] = await deps.db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.orgId, orgId), eq(artifacts.id, artifactId), isNull(artifacts.deletedAt)));
  if (a?.kind !== "file") return null;
  return storedOf(deps, a, await versionRow(deps.db, a, version));
}

/**
 * A picture, a video or a PDF the actor reads (ADR 0208), with what it is: not in the trash, its current version's
 * type one the apps show (`mediaOfType`). Null for anything else, a refusal included (it reads as not found).
 */
export async function mediaFileOf(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  fileId: string,
): Promise<{ artifact: ArtifactRow; kind: MediaKind; version: number; contentType: string } | null> {
  if (!UUID.test(fileId) || !UUID.test(orgId)) return null;
  const a = await readable(deps, actor, orgId, fileId).catch(() => null);
  if (!a || a.kind !== "file" || a.deletedAt) return null;
  const v = await versionRow(deps.db, a).catch(() => null);
  const kind = mediaOfType(v?.contentType);
  return v && kind ? { artifact: a, kind, version: v.version, contentType: v.contentType } : null;
}

/**
 * A `file` as the AI that opens it reads it (`read_artifact`, a task's or an email's files): `readForModel`, and an
 * audio file's words from the speech service, kept beside its bytes so it is transcribed once per version.
 */
export async function fileForModel(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  artifactId: string,
  version?: number,
  inside?: string,
): Promise<ModelFile> {
  const a = await readable(deps, actor, orgId, artifactId);
  if (a.kind !== "file") throw new ValidationError(`this artifact is a ${a.kind}, not an uploaded file`);
  const v = await versionRow(deps.db, a, version);
  const name = v.fileName ?? "file";
  if (v.size > MODEL_FILE_READ_BYTES) return { note: tooBigToReadNote(name, v.contentType, v.size) };
  const { body } = await readVersion(deps, a, v);
  const read = await openForModel({ name, contentType: v.contentType, bytes: body }, inside);
  if (read.audio) {
    // The transcript kept beside the file is of the file itself, never of a recording inside it.
    if (read.audio.bytes === body) return audioForModel(deps, a, v, body);
    return hearForModel(deps.speech, read.audio.bytes, read.audio.contentType, a.orgId);
  }
  return read.holdsFiles ? { ...read, note: `${read.note} ${OPEN_INSIDE}` } : read;
}

const OPEN_INSIDE =
  "To open one of the files in it, call read_artifact with this file's id and `inside`: its path as listed (`inside` for a file in an archive in it: `backup.zip/notes/plan.docx`). A PDF or a picture is shown to you, a recording comes as its words, an archive as its own list, and a folder's path lists that folder.";

/** The most audio an agent hears at once: what a voice note may be. */
const AUDIO_MAX_BYTES = 25 * 1024 * 1024;

async function audioForModel(deps: ArtifactDeps, a: ArtifactRow, v: VersionRow, audio: Uint8Array): Promise<ModelFile> {
  const store = await deps.blobs.forConfig(a.orgId, v.storageConfigId);
  const kept = await store.get(transcriptKey(v.blobKey)).catch(() => null);
  if (kept) return { text: new TextDecoder().decode(kept.body), note: HEARD };
  const heard = await hearForModel(deps.speech, audio, v.contentType, a.orgId);
  if (heard.text !== undefined) {
    await store
      .put(transcriptKey(v.blobKey), new TextEncoder().encode(heard.text), { contentType: "text/plain; charset=utf-8" })
      .catch(() => undefined);
  }
  return heard;
}

const HEARD = "It is an audio file: what is said in it, transcribed, follows.";

/** An audio file's words from the speech service, as the AI that opens it reads them (`text` only when heard). */
export async function hearForModel(
  speech: ArtifactDeps["speech"],
  audio: Uint8Array,
  type: string,
  orgId: string,
): Promise<ModelFile> {
  const engines = speech?.() ?? [];
  if (engines.length === 0) {
    return {
      note: "It is an audio file, and this server has no speech-to-text set up, so it can't be heard here. Tell the person exactly that: what it says written in a message would go through.",
    };
  }
  if (audio.byteLength > AUDIO_MAX_BYTES) {
    return {
      note: `It is an audio file of ${formatBytes(audio.byteLength)}, past the ${formatBytes(AUDIO_MAX_BYTES)} transcribed at once. Tell the person exactly that: a shorter clip would go through.`,
    };
  }
  // A recording's type as stored: `.webm` and `.mp4` arrive typed as video though they hold sound here.
  const contentType = type.replace(/^video\//, "audio/");
  try {
    const words = await firstWords(engines, { audio, contentType, language: null, terms: [], orgId }, 30_000);
    if (!words) {
      return { note: "It is an audio file the speech service refused to transcribe. Tell the person exactly that." };
    }
    return { text: words.text || "(no words could be made out)", note: HEARD };
  } catch (error) {
    return {
      note: `It is an audio file that couldn't be transcribed just now (${error instanceof Error ? error.message : String(error)}). Tell the person exactly that, and try again in a few minutes.`,
    };
  }
}

/** One artifact at `version` (default: latest), with content. */
export async function getArtifact(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  artifactId: string,
  version?: number,
): Promise<ArtifactDetailView> {
  const a = await readable(deps, actor, orgId, artifactId);
  // A live file without a version asked: its head, newer than any version (ADR 0196 §7).
  if (version === undefined && isLiveArtifactKind(a.kind)) {
    const head = await liveHeadContent(deps, a, a.kind);
    if (head) return detail(view(a, editableKind(a.kind)), a.currentVersion, head);
  }
  const v = await versionRow(deps.db, a, version);
  return detail(view(a, editableKind(a.kind)), v.version, await contentOf(deps, a, v));
}

/**
 * Batch version of `getArtifact` for a person (used by `messageCards` on `GET …/messages?include=cards`):
 * checks membership once, loads all artifact rows and versions in two batched queries, deduplicates channel
 * visibility checks per unique channelId, and leaves out any artifact that is missing or unreadable.
 */
export async function getArtifactsBatch(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  refs: readonly { id: string; version?: number }[],
): Promise<ArtifactDetailView[]> {
  if (refs.length === 0) return [];
  const actor: ArtifactActor = { type: "person", userId };
  await requireMember(deps.db, actor, orgId);
  const uniqueIds = [...new Set(refs.map((r) => r.id).filter((id) => UUID.test(id)))];
  if (uniqueIds.length === 0) return [];
  const rows = await deps.db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, uniqueIds), isNull(artifacts.deletedAt)));
  if (rows.length === 0) return [];

  // Deduplicate readsWhereItLives per channelId and sharedByRole per sorted role-id set across the whole batch.
  const channelReadCache = new Map<string, Promise<boolean>>();
  const readsChannel = (channelId: string) => {
    let p = channelReadCache.get(channelId);
    if (!p) {
      p = readsWhereItLives(deps.db, userId, orgId, channelId);
      channelReadCache.set(channelId, p);
    }
    return p;
  };
  const roleReadCache = new Map<string, Promise<boolean>>();
  const readsByRole = (roleIds: string[]) => {
    const key = roleIds.length === 0 ? "" : [...roleIds].sort().join(",");
    let p = roleReadCache.get(key);
    if (!p) {
      p = sharedByRole(deps.db, userId, orgId, roleIds);
      roleReadCache.set(key, p);
    }
    return p;
  };
  const canReadOne = async (a: ArtifactRow): Promise<boolean> => {
    if (a.share === "everyone" || (a.share === "people" && a.shareUserIds.includes(userId))) return true;
    if (a.channelId ? await readsChannel(a.channelId) : madeByPerson(a, userId)) return true;
    const roles = a.share === "people" ? a.shareRoleIds : [];
    return (a.share === "people" || !a.channelId) && readsByRole(roles);
  };

  const readableMap = new Map<string, ArtifactRow>();
  await Promise.all(
    rows.map(async (a) => {
      if (await canReadOne(a)) readableMap.set(a.id, a);
    }),
  );
  if (readableMap.size === 0) return [];

  const readableRefs = refs
    .map((r) => ({ ref: r, artifact: readableMap.get(r.id) }))
    .filter((x): x is { ref: { id: string; version?: number }; artifact: ArtifactRow } => x.artifact !== undefined);
  const needVersionIds = [...new Set(readableRefs.map((x) => x.artifact.id))];
  const versionRows = await deps.db
    .select()
    .from(artifactVersions)
    .where(inArray(artifactVersions.artifactId, needVersionIds));
  const versionByKey = new Map<string, VersionRow>();
  for (const v of versionRows) versionByKey.set(`${v.artifactId}@${v.version}`, v);

  const out: ArtifactDetailView[] = [];
  await Promise.all(
    readableRefs.map(async ({ ref, artifact: a }) => {
      try {
        if (ref.version === undefined && isLiveArtifactKind(a.kind)) {
          const head = await liveHeadContent(deps, a, a.kind);
          if (head) {
            out.push(detail(view(a, editableKind(a.kind)), a.currentVersion, head));
            return;
          }
        }
        const wanted = ref.version ?? a.currentVersion;
        if (!Number.isSafeInteger(wanted)) return;
        const v = versionByKey.get(`${a.id}@${wanted}`);
        if (!v) return;
        out.push(detail(view(a, editableKind(a.kind)), v.version, await contentOf(deps, a, v)));
      } catch (err) {
        if (!(err instanceof NotFoundError || err instanceof ForbiddenError)) throw err;
      }
    }),
  );
  return out;
}

/** Longest sound a wave is kept for: past it, what an app sent is not a length. */
const WAVE_MAX_MS = 24 * 3600_000;

/**
 * An audio file's wave and length, measured by the first app that played it (no audio decoder on the server) and kept
 * with that version, so every app draws the same one. Anyone who can read the file may set it, once: it only draws.
 */
export async function setFileWave(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  artifactId: string,
  version: number,
  input: { peaks: unknown; durationMs: unknown },
): Promise<FileWave> {
  const a = await readable(deps, actor, orgId, artifactId);
  const v = await versionRow(deps.db, a, version);
  if (a.kind !== "file" || !fileContentType(v.fileName ?? "", v.contentType).startsWith("audio/"))
    throw new ValidationError("only an audio file has a wave", "artifact.not_audio");
  if (v.wave) return v.wave;
  const durationMs = Math.round(Number(input.durationMs));
  if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > WAVE_MAX_MS)
    throw new ValidationError("the sound's length is not valid", "artifact.wave_invalid");
  const wave = { peaks: cleanPeaks(input.peaks), durationMs };
  const [kept] = await deps.db
    .update(artifactVersions)
    .set({ wave })
    .where(and(eq(artifactVersions.id, v.id), isNull(artifactVersions.wave)))
    .returning({ wave: artifactVersions.wave });
  // Two apps measured it at once: the first one's stays.
  return kept?.wave ?? (await versionRow(deps.db, a, version)).wave ?? wave;
}

/**
 * A live file's head as cards draw it: the preview its last compaction kept, or, before the first one, made from the
 * head itself (and kept). Null when it has no live document (its latest version stands in).
 */
async function liveHeadContent(
  deps: ArtifactDeps,
  a: ArtifactRow,
  kind: LiveArtifactKind,
): Promise<LiveContent | null> {
  const row = await liveDocMeta(deps.db, a.orgId, a.id);
  if (!row) return null;
  // A document's content also carries its whole Markdown (ADR 0200), so it is read from the head every time.
  if (row.preview && kind !== "document") return { kind, preview: row.preview } as unknown as LiveContent;
  const stored = await loadStored(deps.db, a.orgId, a.id);
  if (!stored) return null;
  const doc = docOf(stored.state, stored.changes);
  try {
    const content = liveContentOf(doc, kind);
    if (row.preview) return content;
    await deps.db
      .update(schema.liveDocs)
      .set({ preview: content.preview as unknown as Record<string, unknown> })
      .where(eq(schema.liveDocs.artifactId, a.id));
    return content;
  } finally {
    doc.destroy();
  }
}

/** What a file's pill in a text shows (`idRef`): its name and type, only for a person who may read it; else null. */
export async function fileRefOf(db: Database, userId: string, orgId: string, artifactId: string) {
  const a = await loadArtifact(db, orgId, artifactId);
  if (!a || !(await personCanRead(db, userId, orgId, a))) return null;
  const v = a.kind === "file" ? await versionRow(db, a).catch(() => null) : null;
  return {
    id: a.id,
    title: a.title,
    artifactKind: a.kind,
    fileName: v?.fileName ?? null,
    contentType: v?.contentType ?? null,
  };
}

export async function listArtifactVersions(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  artifactId: string,
): Promise<ArtifactVersionView[]> {
  const a = await readable(deps, actor, orgId, artifactId);
  const rows = await deps.db
    .select()
    .from(artifactVersions)
    .where(eq(artifactVersions.artifactId, a.id))
    .orderBy(desc(artifactVersions.version));
  return rows.map((v) => ({
    version: v.version,
    author: { type: v.authorType as ArtifactAuthor["type"], id: v.authorId },
    note: v.note,
    createdAt: v.createdAt.toISOString(),
  }));
}

/** What a list of files narrows by: the Drive's filters, the same for a page and for the counts by kind. */
export interface ArtifactFilters {
  /** Words in the title, the text or the conversation's name. */
  q?: string;
  kind?: ArtifactKind;
  /** Any of these kinds (the Drive's kind chips, several on). */
  kinds?: ArtifactKind[];
  channelId?: string;
  /** In any of these conversations. */
  channelIds?: string[];
  author?: ArtifactAuthor;
  /** Made or last changed by any of them. */
  authors?: ArtifactAuthor[];
  /** Made or changed by (any version), e.g. an agent's files on its page. */
  changedBy?: ArtifactAuthor;
  /** Made by an agent or by a person (Quem fez). */
  who?: "agents" | "people";
  /** Updated at or after this time. */
  since?: Date;
  /** Agents: also the conversations this person shares with the agent (see `requesterSharedChannels`). */
  requesterUserId?: string | null;
  /** In this Drive folder; null = at the Drive's top level; absent = anywhere. */
  folderId?: string | null;
  /** The trash instead: files deleted in the last `ARTIFACT_TRASH_DAYS`, for an agent to restore. */
  inTrash?: boolean;
  /** Only the files the whole workspace sees. */
  everyMember?: boolean;
}

export type ArtifactSort = "recent" | "name" | "kind";

/** The longest page a list returns. */
export const ARTIFACT_PAGE_MAX = 200;

/** The order of `sort: "kind"`, as the apps list the kinds (mirror of `ARTIFACT_KINDS` in `@agenteschat/client`). */
const KIND_ORDER = ["document", "spreadsheet", "slides", "canvas", "table", "diff", "diagram", "html", "file"];

/** The files the actor can see that pass `filters` (all but the kinds), as SQL, and what an agent's DM reads. */
export async function artifactScope(db: Database, actor: ArtifactActor, orgId: string, filters: ArtifactFilters) {
  await requireMember(db, actor, orgId);
  let visible: string[];
  let dm: AgentsDmReads | null = null;
  let ownRoom: SQL | undefined;
  let own: SQL | undefined;
  // What a file's sharing adds (ADR 0157).
  let widened: SQL;
  // The Drive's own files they read where they live (ADR 0157, amendment 2026-11-17).
  let drive: SQL | undefined;
  // An agent: the files closed to agents but the ones that name it or that it made (ADR 0202, `agentLevel`). Naming an
  // agent never lists it a file it doesn't reach otherwise: agents never widen who sees a file (ADR 0157).
  let closedToAgent: SQL | undefined;
  if (actor.type === "agent") {
    closedToAgent = fileClosedToAgent(actor.agentId);
    widened = runSharedSql(filters.requesterUserId ?? null, actor.channelId);
    drive = or(
      eq(artifacts.share, "everyone"),
      and(eq(artifacts.createdByType, "agent"), eq(artifacts.createdById, actor.agentId)),
      // The live file whose own conversation the run is in (`agentReaches`).
      eq(artifacts.conversationChannelId, actor.channelId),
    );
    dm = await agentsDmReads(db, orgId, actor.channelId, () => readerOfRun(db, orgId, actor.runId));
    visible = await agentSearchChannels(db, orgId, actor.agentId, actor.channelId, actor.runId);
    if (await agentRoom(db, orgId, actor.channelId)) ownRoom = madeInRoomSql(actor.channelId);
    if (filters.requesterUserId) {
      const shared = await requesterSharedChannels(db, orgId, actor.agentId, filters.requesterUserId);
      // A run where the agent isn't a member (the right hand, called by name) still lists that conversation, but not
      // one asked from outside a channel: it opens a file its thread carries by id.
      const here =
        !(await askedFromOutside(db, { orgId, agentId: actor.agentId, channelId: actor.channelId })) &&
        (await getMembership(db, filters.requesterUserId, orgId)) &&
        (await readsWhereItLives(db, filters.requesterUserId, orgId, actor.channelId));
      visible = [...new Set([...visible, ...shared, ...(here ? [actor.channelId] : [])])];
      // Its own files in the conversations that person is in: what it made consulted by another agent lands in the
      // conversation it was consulted from, which it isn't in (`peopleSee`).
      own = and(
        eq(artifacts.createdByType, "agent"),
        eq(artifacts.createdById, actor.agentId),
        sql`exists (select 1 from ${channelMembers} om where om.channel_id = ${artifacts.channelId}
          and om.user_id = ${filters.requesterUserId})`,
      );
    }
  } else {
    visible = await personReadableChannels(db, actor.userId, orgId);
    widened = fileSharedSql(sql`${actor.userId}::text`);
    drive = driveKeeperSql(sql`${actor.userId}::text`);
  }
  // Each word anywhere (its title, its text, its channel's name), not the words as one phrase.
  const words = (filters.q ?? "")
    .split(/[\s"'“”‘’]+/)
    .filter(Boolean)
    .slice(0, 12);
  const madeBy = (a: ArtifactAuthor) => and(eq(artifacts.createdByType, a.type), eq(artifacts.createdById, a.id));
  // A private channel's name is not every member's: a word that finds its files would tell it.
  const named = filters.everyMember ? sql` and ${channels.visibility} = 'public'` : sql``;
  const where = and(
    eq(artifacts.orgId, orgId),
    filters.inTrash ? inTrash() : isNull(artifacts.deletedAt),
    eq(artifacts.inDrive, true),
    or(
      and(isNull(artifacts.channelId), drive),
      visible.length > 0 ? inArray(artifacts.channelId, visible) : undefined,
      ownRoom,
      own,
      widened,
    ),
    closedToAgent ? not(closedToAgent) : undefined,
    filters.everyMember ? fileToHandOnSql() : undefined,
    filters.folderId === null
      ? isNull(artifacts.folderId)
      : filters.folderId
        ? eq(artifacts.folderId, filters.folderId)
        : undefined,
    filters.channelId ? eq(artifacts.channelId, filters.channelId) : undefined,
    filters.channelIds?.length ? inArray(artifacts.channelId, filters.channelIds) : undefined,
    filters.since ? gte(artifacts.updatedAt, filters.since) : undefined,
    filters.author ? madeBy(filters.author) : undefined,
    filters.authors?.length
      ? or(
          ...filters.authors.flatMap((a) => [
            madeBy(a),
            and(eq(artifacts.updatedByType, a.type), eq(artifacts.updatedById, a.id)),
          ]),
        )
      : undefined,
    filters.changedBy
      ? sql`exists (select 1 from ${artifactVersions} where ${artifactVersions.artifactId} = ${artifacts.id} and ${artifactVersions.authorType} = ${filters.changedBy.type} and ${artifactVersions.authorId} = ${filters.changedBy.id})`
      : undefined,
    filters.who ? eq(artifacts.createdByType, filters.who === "agents" ? "agent" : "person") : undefined,
    ...words.map(
      (w) =>
        sql`(${artifacts.title} ilike ${`%${w}%`} or ${artifacts.excerpt} ilike ${`%${w}%`} or exists (select 1 from ${channels} where ${channels.id} = ${artifacts.channelId} and ${channels.kind} = 'channel' and ${channels.name} ilike ${`%${w}%`}${named}))`,
    ),
  );
  return { where, dm, visible };
}

const kindsSql = (filters: ArtifactFilters) =>
  filters.kind
    ? eq(artifacts.kind, filters.kind)
    : filters.kinds?.length
      ? inArray(artifacts.kind, filters.kinds)
      : undefined;

/**
 * What the actor can see, newest update first unless `sort` says otherwise: org-wide files, files of channels they
 * belong to, and of public channels (people), and what a file's sharing adds (ADR 0157): for a person who it shows the
 * file to, for an agent the wiki's rule (`runSharedSql`). `offset` and `limit` page it, at most `ARTIFACT_PAGE_MAX` and
 * one more (so a page knows another follows).
 */
export async function listArtifacts(
  db: Database,
  actor: ArtifactActor,
  orgId: string,
  filters: ArtifactFilters & { limit?: number; offset?: number; sort?: ArtifactSort } = {},
): Promise<ArtifactView[]> {
  const { where, dm, visible } = await artifactScope(db, actor, orgId, filters);
  const order =
    filters.sort === "name"
      ? [sql`lower(${artifacts.title})`]
      : filters.sort === "kind"
        ? [sql`array_position(${`{${KIND_ORDER.join(",")}}`}::text[], ${artifacts.kind}::text) nulls last`]
        : [];
  const rows = await db
    .select()
    .from(artifacts)
    .where(and(where, kindsSql(filters)))
    .orderBy(...order, desc(artifacts.updatedAt), desc(artifacts.id))
    .limit(Math.min(ARTIFACT_PAGE_MAX + 1, filters.limit ?? 100))
    .offset(filters.offset ?? 0);
  const fromDm = dm
    ? await Promise.all(
        rows.map(
          // Shared past its conversation: listed by `runSharedSql`, which no file of the agents' DM passes (nobody may share one).
          (a) =>
            !a.channelId ||
            a.share !== "conversation" ||
            (a.channelId !== dm.channelId && visible.includes(a.channelId)) ||
            madeForSamePerson(db, dm, a.id),
        ),
      )
    : null;
  return rows
    .filter((_, i) => fromDm?.[i] !== false)
    .map((a) => view(a, actor.type === "person" && editableKind(a.kind)));
}

/** How many files a person sees per kind for `filters` (the kinds left out): the Drive's kind chips. */
export async function countArtifacts(
  db: Database,
  actor: Extract<ArtifactActor, { type: "person" }>,
  orgId: string,
  filters: ArtifactFilters = {},
): Promise<Partial<Record<ArtifactKind, number>>> {
  const { where } = await artifactScope(db, actor, orgId, filters);
  const rows = await db
    .select({ kind: artifacts.kind, n: sql<number>`count(*)::int` })
    .from(artifacts)
    .where(where)
    .groupBy(artifacts.kind);
  return Object.fromEntries(rows.map((r) => [r.kind, r.n]));
}

/**
 * Conversations (channels and DMs, not archived) where both the agent and
 * this person are members: what the agent may look at on that person's
 * behalf, never more.
 */
export async function requesterSharedChannels(db: Database, orgId: string, agentId: string, userId: string) {
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`select c.id from channels c
      where c.org_id = ${orgId}::uuid and c.archived_at is null
        and exists (select 1 from channel_members m where m.channel_id = c.id and m.agent_id = ${agentId}::uuid)
        and exists (select 1 from channel_members m where m.channel_id = c.id and m.user_id = ${userId})`),
  );
  return rows.map((r) => r.id);
}

/** Where artifacts came from, for agents picking one ("DM with Walter and @ada", "#general", "Drive"). */
export async function artifactOrigins(
  db: Database,
  orgId: string,
  list: Pick<ArtifactView, "channelId" | "createdBy">[],
) {
  const channelIds = [...new Set(list.flatMap((a) => (a.channelId ? [a.channelId] : [])))];
  const agentIds = [...new Set(list.flatMap((a) => (a.createdBy.type === "agent" ? [a.createdBy.id] : [])))];
  const userIds = [...new Set(list.flatMap((a) => (a.createdBy.type === "person" ? [a.createdBy.id] : [])))];
  const [chans, dmPeople, agentRows, userRows] = await Promise.all([
    channelIds.length
      ? db
          .select({ id: channels.id, kind: channels.kind, name: channels.name })
          .from(channels)
          .where(and(eq(channels.orgId, orgId), inArray(channels.id, channelIds)))
      : Promise.resolve([]),
    channelIds.length
      ? db
          .select({ channelId: channelMembers.channelId, name: schema.users.name, handle: schema.agents.handle })
          .from(channelMembers)
          .leftJoin(schema.users, eq(schema.users.id, channelMembers.userId))
          .leftJoin(schema.agents, eq(schema.agents.id, channelMembers.agentId))
          .where(inArray(channelMembers.channelId, channelIds))
      : Promise.resolve([]),
    agentIds.length
      ? db
          .select({ id: schema.agents.id, handle: schema.agents.handle })
          .from(schema.agents)
          .where(and(eq(schema.agents.orgId, orgId), inArray(schema.agents.id, agentIds)))
      : Promise.resolve([]),
    userIds.length
      ? db
          .select({ id: schema.users.id, name: schema.users.name })
          .from(schema.users)
          .where(inArray(schema.users.id, userIds))
      : Promise.resolve([]),
  ]);
  const channelLabel = new Map<string, string>(
    chans.map((c): [string, string] => {
      if (c.kind !== "dm") return [c.id, `#${c.name}`];
      const members = dmPeople.filter((p) => p.channelId === c.id);
      const people = members.flatMap((p) => (p.name ? [p.name] : []));
      const agentsIn = members.flatMap((p) => (p.handle ? [`@${p.handle}`] : []));
      return [c.id, people.length ? `DM with ${andList([...people, ...agentsIn])}` : "a conversation between agents"];
    }),
  );
  const creator = new Map<string, string>([
    ...agentRows.map((a) => [a.id, `@${a.handle}`] as [string, string]),
    ...userRows.map((u) => [u.id, u.name] as [string, string]),
  ]);
  return {
    origin: (a: Pick<ArtifactView, "channelId"> & { sharing?: Pick<FileSharing, "mode"> }) =>
      a.channelId
        ? (channelLabel.get(a.channelId) ?? "another conversation")
        : !a.sharing || a.sharing.mode === "everyone"
          ? "Drive (the whole organization)"
          : "the Drive's private section",
    creator: (a: Pick<ArtifactView, "createdBy">) => creator.get(a.createdBy.id) ?? a.createdBy.type,
  };
}

/**
 * How listed files stand where the run answers (`list_artifacts`): a mark on each one not everyone who reads there sees,
 * private (its name and where it is are said, never what it holds), and what to offer for those (`waysOut`). Those the
 * person isn't in where they live (`inItsPlace`) are `unnamed`: left out of the list, only counted in the note.
 */
export async function privateMarks(
  db: Database,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  orgId: string,
  ids: string[],
  person: string | null,
): Promise<{ mark: (id: string) => string; note: string; unnamed: Set<string> }> {
  const none = { mark: () => "", note: "", unnamed: new Set<string>() };
  if (ids.length === 0) return none;
  const seen = await readersSee(db, ids, await runPlace(db, actor, orgId));
  const hidden = ids.filter((id) => !seen.has(id));
  if (hidden.length === 0) return none;
  const keep = "Marked private: don't open it or tell what it holds.";
  if (!person) {
    return {
      ...none,
      mark: (id) => (seen.has(id) ? "" : "; private: not everyone here sees it"),
      note: `${keep} Nobody is behind this run: say it is private, and that someone who sees it can share it with the people here.`,
    };
  }
  const name = await makerName(db, orgId, "person", person);
  const rows = await db.select().from(artifacts).where(inArray(artifacts.id, hidden));
  const placed = await Promise.all(rows.map((a) => inItsPlace(db, person, a)));
  const named = rows.filter((_, i) => placed[i]);
  const unnamed = new Set(rows.filter((_, i) => !placed[i]).map((a) => a.id));
  const onWord = new Set(named.filter((a) => !closedTo(a, actor.agentId)).map((a) => a.id));
  return {
    unnamed,
    mark: (id) =>
      seen.has(id)
        ? ""
        : `; private: not everyone here sees it${onWord.has(id) ? "" : `, and it can't come here on ${name}'s word`}`,
    note: [
      named.length > 0 ? `${keep} In one short sentence, say where it is private and offer:` : "",
      onWord.size > 0 ? `${waysOut(name, true)}.` : "",
      named.length > onWord.size
        ? `${onWord.size > 0 ? "For one that can't come here on their word, offer instead: " : ""}${waysOut(name, false)}.`
        : "",
      unnamed.size > 0
        ? `Not listed here: ${unnamed.size === 1 ? "a file" : `${unnamed.size} files`} private elsewhere, which not everyone here sees. If what they ask for isn't listed, say in one short sentence that it is private, without its name or where it is, and offer: ${waysOut(name, false)}.`
        : "",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/**
 * What `list_artifacts` says when it lists nothing (`filters` as it asked): that the words found nothing, never that a
 * file is out of reach. Then what the person behind the run sees elsewhere that matches, by id, name and place, those
 * not everyone here sees marked private or only counted (`privateMarks`), so the agent can say a file exists without
 * what it holds.
 */
export async function nothingListed(
  db: Database,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  orgId: string,
  filters: ArtifactFilters,
): Promise<string> {
  const q = filters.q?.trim();
  const none = q
    ? `No file you can list here matches "${q}". Try fewer or other words, or no query.`
    : "No files you can list here.";
  const person = filters.requesterUserId;
  if (!person) {
    return (await runPerson(db, orgId, actor.runId ?? undefined))
      ? none
      : `${none} Nobody is behind this run, so you list only the files of the conversation you report to, of public channels you are in, the Drive files you made and what the whole workspace sees.`;
  }
  const theirs = await listArtifacts(db, { type: "person", userId: person }, orgId, { ...filters, limit: 5 }).catch(
    () => [],
  );
  if (theirs.length === 0) return none;
  const { mark, note, unnamed } = await privateMarks(
    db,
    actor,
    orgId,
    theirs.map((f) => f.id),
    person,
  );
  const listed = theirs.filter((f) => !unnamed.has(f.id));
  const name = await makerName(db, orgId, "person", person);
  const names = await artifactOrigins(db, orgId, listed);
  return [
    none,
    listed.length === 0
      ? ""
      : listed.some((f) => mark(f.id))
        ? `${name} sees these elsewhere:`
        : `${name} sees these elsewhere, and so does everyone here: read_artifact and share_artifact take them.`,
    ...listed.map((f) => `${f.id} "${f.title}" (${f.kind}) — from: ${names.origin(f)}${mark(f.id)}`),
    note,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Whether a run that answers agents only made a version: nothing of it reaches a person. */
async function madeForAgentsOnly(db: Database, orgId: string, artifactId: string) {
  const rows = await db
    .select({ runId: artifactVersions.runId })
    .from(artifactVersions)
    .where(eq(artifactVersions.artifactId, artifactId));
  const results = await Promise.all(rows.map((v) => (v.runId ? answersAgentsOnly(db, orgId, v.runId) : false)));
  return results.some(Boolean);
}

/**
 * A copy of a file as it is now, in `channelId` (an agent's: its run's conversation). A live file is copied whole: its
 * document at its head and its pictures (ADR 0196 §8).
 */
async function copyArtifact(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  a: ArtifactRow,
  channelId: string | null,
): Promise<ArtifactView> {
  const kind = a.kind;
  if (isLiveArtifactKind(kind)) return copyLiveArtifact(deps, actor, orgId, a, kind, { channelId });
  const v = await versionRow(deps.db, a, undefined);
  const body = (await readVersion(deps, a, v)).body;
  if (kind !== "file") {
    return createArtifact(deps, actor, orgId, { title: a.title, content: decode(kind, body), channelId });
  }
  return createFileArtifact(deps, actor, orgId, {
    title: a.title,
    name: v.fileName ?? "file",
    bytes: body,
    contentType: v.contentType,
    channelId,
  });
}

/**
 * A file of a message a person forwards to `channelId` (ADR 0337): the same one when whoever reads there may open it
 * already (it lives there, is shared with the workspace or lives in a public channel), else a copy placed there as the
 * person's. Returns its id, or null for one that doesn't go: deleted, one they can't open, a poll or a choice card,
 * which belong to the conversation that answers them.
 */
export async function bringArtifact(
  deps: ArtifactDeps,
  actor: Extract<ArtifactActor, { type: "person" }>,
  orgId: string,
  artifactId: string,
  channelId: string,
): Promise<string | null> {
  const a = await loadArtifact(deps.db, orgId, artifactId);
  if (!a || a.kind === "poll" || a.kind === "choices" || !(await canRead(deps.db, actor, orgId, a))) return null;
  if (a.channelId === channelId || a.share === "everyone") return a.id;
  const [origin] = a.channelId
    ? await deps.db
        .select({ kind: channels.kind, visibility: channels.visibility })
        .from(channels)
        .where(and(eq(channels.id, a.channelId), eq(channels.orgId, orgId)))
    : [];
  if (origin?.kind === "channel" && origin.visibility === "public") return a.id;
  const copy = await copyArtifact(deps, actor, orgId, a, channelId);
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actor.userId },
    action: "artifact.shared",
    target: { type: "artifact", id: a.id },
    details: { fromChannelId: a.channelId, toChannelId: channelId, copyId: copy.id },
  });
  return copy.id;
}

/**
 * An agent brings an artifact into its run's conversation (`share_artifact`). Visible here already (same channel,
 * org-wide, shared with the workspace or a public channel, or already where a room's run saves its files): the same
 * file is attached. From a DM or a private channel: a copy is saved here, so the people here can open it, when the
 * person who asked can see where it came from (and the agent was there too), on `share_artifact` when that person says
 * so (`bringsOnWord`), when it was made for that person in the agents' DM, or when the agent reads it and everyone who
 * reads here sees it already; the original stays where it was. Audited either way.
 */
export async function shareArtifact(
  deps: ArtifactDeps,
  actor: Extract<ArtifactActor, { type: "agent" }>,
  orgId: string,
  artifactId: string,
  /**
   * `alsoFrom`: a conversation the agent's run may take files from on its own (a routine's room). `onWord`:
   * `share_artifact`, which the person who asked tells the agent to call (the agent alone picks a message's files).
   */
  input: { requesterUserId: string | null; note?: string | null; alsoFrom?: string | null; onWord?: boolean },
): Promise<{ artifact: ArtifactView; copied: boolean; from: { channelId: string | null; kind: string | null } }> {
  const { db } = deps;
  const a = await loadArtifact(db, orgId, artifactId);
  if (!a) {
    // A voice message's recording becomes a file only here, when asked for one (ADR 0100, addendum 2026-12-15).
    const voice = await voiceRecording(deps, actor, orgId, artifactId, { requester: input.requesterUserId });
    if (!voice) throw await agentRefusal(db, actor, orgId, artifactId, true);
    const file = await createFileArtifact(deps, actor, orgId, {
      title: voice.name,
      name: voice.name,
      bytes: await voice.read(),
      contentType: voice.contentType,
    });
    await recordAudit(db, {
      orgId,
      actor: { type: "agent", id: actor.agentId },
      action: "artifact.shared",
      target: { type: "voice_clip", id: artifactId },
      details: {
        fromChannelId: voice.channelId,
        toChannelId: actor.channelId,
        copyId: file.id,
        requesterUserId: input.requesterUserId,
        note: input.note?.slice(0, 500) ?? null,
      },
    });
    return { artifact: file, copied: true, from: { channelId: voice.channelId, kind: "voice" } };
  }
  const [origin] = a.channelId
    ? await db
        .select({ kind: channels.kind, visibility: channels.visibility })
        .from(channels)
        .where(and(eq(channels.id, a.channelId), eq(channels.orgId, orgId)))
    : [];
  // Where the run's files land: its conversation, or where the people a room's run works for see them (`placeFile`).
  const place = (await placeFile(db, actor, orgId, { title: a.title })).channelId;
  const openHere =
    (a.channelId !== null && a.channelId === actor.channelId) ||
    a.share === "everyone" ||
    (origin?.kind === "channel" && origin.visibility === "public") ||
    // Already where a consulted agent's or a routine's files land: a copy would only sit beside it.
    (a.channelId !== null && a.channelId === place && (await canRead(db, actor, orgId, a)));
  if (!openHere) {
    // From a DM or a private channel: the requester and the agent must both be in it. Reading for a person is no
    // reason to carry a file into another audience, unless that person says so. From the Drive itself, not shared
    // with everyone: its maker asks (ADR 0157, amendment 2026-11-17).
    const requester = input.requesterUserId;
    const where = a.channelId;
    const dm = requester && where ? await agentsDmReads(db, orgId, where, async () => requester) : null;
    const theirs =
      requester !== null &&
      (where
        ? (await requesterSharedChannels(db, orgId, actor.agentId, requester)).includes(where)
        : madeByPerson(a, requester));
    const allowed =
      (input.alsoFrom != null && (where === input.alsoFrom || (await madeInRoom(db, a.id, input.alsoFrom)))) ||
      theirs ||
      (input.onWord === true && requester !== null && (await bringsOnWord(db, actor.agentId, requester, a))) ||
      // No person is in the agents' DM: what a teammate made there for the person asking is theirs to have, unless
      // that teammate may only answer agents (`answersAgentsOnly`).
      (dm !== null && (await madeForSamePerson(db, dm, a.id)) && !(await madeForAgentsOnly(db, orgId, a.id))) ||
      // A file it reads that everyone who reads where the copy goes sees already: it shows nobody anything new.
      ((await readersSee(db, [a.id], place)).has(a.id) && (await canRead(db, actor, orgId, a)));
    if (!allowed) throw await agentRefusal(db, actor, orgId, artifactId, true);
  }
  let shared: ArtifactView = view(a, editableKind(a.kind));
  let copied = false;
  if (!openHere) {
    shared = await copyArtifact(deps, actor, orgId, a, null);
    copied = true;
  }
  await recordAudit(db, {
    orgId,
    actor: { type: "agent", id: actor.agentId },
    action: "artifact.shared",
    target: { type: "artifact", id: a.id },
    details: {
      fromChannelId: a.channelId,
      toChannelId: actor.channelId,
      copyId: copied ? shared.id : null,
      requesterUserId: input.requesterUserId,
      note: input.note?.slice(0, 500) ?? null,
    },
  });
  return { artifact: shared, copied, from: { channelId: a.channelId, kind: origin?.kind ?? null } };
}

/**
 * Files saved before `placeFile` still sit in rooms no person reads, written by agents told nobody reads them. Each goes
 * to the one person its runs worked for, in their DM with the agent, however wide the place its routine reports to: a
 * run's working file was never saved for a channel, and that person can have it put in the shared Drive
 * (`moveToSharedDrive`). The rest stay. Once at boot, off its path: who a run worked for is a rule in code, which a SQL
 * migration couldn't read.
 * ponytail: what stays is looked at again on every boot; a mark on the row when that many ever add up.
 */
export async function surfaceRoomFiles(db: Database) {
  const stuck = await db
    .select({ id: artifacts.id, orgId: artifacts.orgId, roomId: channels.id })
    .from(artifacts)
    .innerJoin(channels, eq(channels.id, artifacts.channelId))
    .where(
      and(
        eq(channels.kind, "dm"),
        sql`${channels.dmKey} not like '%u:%'`,
        eq(artifacts.inDrive, true),
        isNull(artifacts.deletedAt),
      ),
    );
  let moved = 0;
  for (const a of stuck) {
    const made = await db
      .select({ run: schema.agentRuns, note: artifactVersions.note })
      .from(artifactVersions)
      .leftJoin(schema.agentRuns, eq(schema.agentRuns.id, artifactVersions.runId))
      .where(eq(artifactVersions.artifactId, a.id));
    // "From …": what a connector or an email brought in, which nobody may have meant for people.
    if (made.some((m) => m.note?.startsWith("From "))) continue;
    const runs = made.flatMap((m) => (m.run ? [m.run] : []));
    const [run] = runs;
    if (!run || runs.length !== made.length) continue;
    const people = await Promise.all(
      runs.map(async (r) => {
        const authority = await runAuthorityById(db, a.orgId, r.id);
        return (await answersAgentsOnly(db, a.orgId, r.id))
          ? null
          : (authority.personId ?? routineCreatorOf(authority));
      }),
    );
    const person = people[0];
    if (!person || people.some((p) => p !== person)) continue;
    // Refused for someone who left or whom the agent no longer answers: the file stays.
    const dm = await openDm(db, person, a.orgId, { agentId: run.agentId }).catch(() => null);
    if (!dm) continue;
    await db.transaction(async (tx) => {
      await tx
        .update(artifacts)
        .set({ channelId: dm.id, threadId: null })
        .where(and(eq(artifacts.id, a.id), eq(artifacts.channelId, a.roomId)));
      await enqueueIndex(tx, { orgId: a.orgId, kind: "file", sourceId: a.id });
      await recordAudit(tx, {
        orgId: a.orgId,
        actor: { type: "system", id: null },
        action: "artifact.surfaced",
        target: { type: "artifact", id: a.id },
        details: { fromChannelId: a.roomId, toChannelId: dm.id, personId: person },
      });
    });
    moved++;
  }
  return moved;
}

/** Deleted files can be restored for this long; then the purge job removes their contents (all versions). */
export const ARTIFACT_TRASH_DAYS = 30;

type Ownable = Pick<ArtifactRow, "id" | "createdByType" | "createdById">;

/**
 * Which of these files this person may delete (and restore): whoever created
 * it; for files an agent made, the person who asked it and the agent's owner;
 * admins always.
 */
async function deletableIds(db: Database, userId: string, orgId: string, list: Ownable[]): Promise<Set<string>> {
  const membership = await requireActiveMembership(db, userId, orgId);
  if (can(membership, "configure")) return new Set(list.map((a) => a.id));
  const out = new Set(list.filter((a) => a.createdByType === "person" && a.createdById === userId).map((a) => a.id));
  const byAgent = list.filter((a) => a.createdByType === "agent");
  if (byAgent.length === 0) return out;
  const [owned, asked] = await Promise.all([
    db
      .select({ id: schema.agents.id })
      .from(schema.agents)
      .where(
        and(
          eq(schema.agents.orgId, orgId),
          ownsAgentSql("agents", sql`${userId}::text`),
          inArray(schema.agents.id, [...new Set(byAgent.map((a) => a.createdById))]),
        ),
      ),
    // The person behind the run that made the first version.
    db
      .select({ artifactId: artifactVersions.artifactId })
      .from(artifactVersions)
      .innerJoin(schema.agentRuns, eq(schema.agentRuns.id, artifactVersions.runId))
      .innerJoin(
        schema.messages,
        and(eq(schema.messages.id, schema.agentRuns.triggerMessageId), eq(schema.messages.orgId, orgId)),
      )
      .where(
        and(
          inArray(
            artifactVersions.artifactId,
            byAgent.map((a) => a.id),
          ),
          eq(artifactVersions.version, 1),
          eq(schema.messages.authorUserId, userId),
        ),
      ),
  ]);
  const ownedAgents = new Set(owned.map((r) => r.id));
  for (const a of byAgent) if (ownedAgents.has(a.createdById)) out.add(a.id);
  for (const r of asked) out.add(r.artifactId);
  return out;
}

const canDeleteArtifact = async (db: Database, userId: string, orgId: string, a: Ownable) =>
  (await deletableIds(db, userId, orgId, [a])).has(a.id);

/** A person's id stands for that person; an agent comes as itself. */
export const actorFrom = (by: string | ArtifactActor): ArtifactActor =>
  typeof by === "string" ? { type: "person", userId: by } : by;

/**
 * Who may delete a file, and bring it back from the trash: a person as `deletableIds` says; an agent where it changes
 * the file (`agentLevel`), and then for the person behind its run only what that person may delete in the Drive
 * themselves (their Undo of it runs with their own right), with nobody behind it only what it made. An agent hears why
 * not. Returns the person an agent acts for (null: nobody).
 */
async function requireDeleter(
  db: Database,
  actor: ArtifactActor,
  orgId: string,
  a: ArtifactRow,
  verb: "delete" | "restore",
): Promise<string | null> {
  const code = verb === "delete" ? "artifact.delete_forbidden" : "artifact.restore_forbidden";
  if (actor.type === "person") {
    if (await canDeleteArtifact(db, actor.userId, orgId, a)) return null;
    throw verb === "delete"
      ? new ForbiddenError(
          "Only who created it, who asked the agent, the agent's owner or an admin can delete this",
          code,
        )
      : new ForbiddenError("Only who could delete it can restore it", code);
  }
  if ((await agentLevel(db, actor, orgId, a)) !== "edit") {
    const why = a.agentBase === null ? outOfReach(a) : "its access lets you read it, not change it";
    throw new ForbiddenError(`You can read this file but not ${verb} it: ${why}. Say so: who made it can.`, code);
  }
  const person = await runPerson(db, orgId, actor.runId ?? undefined);
  if (person === null) {
    if (a.createdByType === "agent" && a.createdById === actor.agentId) return null;
    throw new ForbiddenError(
      `You can't ${verb} this file: nobody is behind this run, so you ${verb} only files you made.`,
      code,
    );
  }
  if ((await personCanRead(db, person, orgId, a)) && (await canDeleteArtifact(db, person, orgId, a))) return person;
  throw new ForbiddenError(
    `You can't ${verb} this file: only who made it, who asked an agent for it, that agent's owner or an admin may, and the person who asked you is none of them. Say so: one of them can ${verb} it in the Drive.`,
    code,
  );
}

/** An agent's audit row says its run, its conversation and the person it acted for (`agent-audit.ts`). */
export const auditRun = (actor: ArtifactActor, person: string | null = null) =>
  actor.type === "agent" ? { runId: actor.runId ?? null, channelId: actor.channelId, onBehalfOfUserId: person } : {};

/** `auditRun` with the person behind an agent's run read from the run. */
export const auditRunOf = async (db: Database, actor: ArtifactActor, orgId: string) =>
  actor.type === "agent" ? auditRun(actor, await runPerson(db, orgId, actor.runId ?? undefined)) : {};

/**
 * Who can see a file, as the person looking at it reads it (ADR 0111). A
 * file follows the conversation it came from: no conversation = the whole
 * workspace; a public channel = the whole workspace too (anyone may open
 * it), a private channel = its members; a DM = its two participants. Agents
 * follow the same rules, narrower (`agentSearchChannels`).
 */
export type ArtifactAudience =
  | { kind: "workspace" }
  /** `outside`: the viewer doesn't read it there, the file was shared with them (ADR 0157): no way into it. */
  | { kind: "channel"; name: string; private: boolean; outside?: true }
  /**
   * `gone`: the other side is an archived agent or a person who left, so the DM can't be opened any more. `between`:
   * the viewer isn't one of its sides (it was shared with them, ADR 0157), so no `with` and no way into it: its sides.
   */
  | { kind: "dm"; with: ArtifactAuthor | null; gone?: true; between?: ArtifactAuthor[] };

/** What the app adds for the person viewing: may they delete it, who can see it, may they change who sees it. */
export interface PersonArtifactFacts {
  canDelete: boolean;
  audience: ArtifactAudience;
  /**
   * They may change its sharing (`setFileSharing`): it lives in a conversation not everyone reads, and they read it
   * there; or it is a file of the Drive itself, and they made it or are an administrator (ADR 0157, amendment
   * 2026-11-17). False for what a public channel holds.
   */
  canShare: boolean;
  /**
   * What its access lets them do (ADR 0202): `view` shows it read only, with Pedir para editar. `canEdit` (its kind's
   * own editing: a table, a new version of a file) needs `edit` too.
   */
  myAccess: "view" | "edit";
  /** A live file's conversation (ADR 0199) once someone opened or wrote in it; null otherwise. */
  conversation: FileConversationSummary | null;
}

export async function withPersonFacts<
  T extends Pick<ArtifactView, "id" | "channelId" | "createdBy" | "inDrive" | "access" | "canEdit">,
>(db: Database, userId: string, orgId: string, list: T[]): Promise<(T & PersonArtifactFacts)[]> {
  if (list.length === 0) return [];
  const channelIds = [...new Set(list.flatMap((a) => (a.channelId ? [a.channelId] : [])))];
  const [deletable, chans, conversations] = await Promise.all([
    deletableIds(
      db,
      userId,
      orgId,
      list.map((a) => ({ id: a.id, createdByType: a.createdBy.type, createdById: a.createdBy.id })),
    ),
    channelIds.length
      ? db
          .select({ id: channels.id, kind: channels.kind, name: channels.name, visibility: channels.visibility })
          .from(channels)
          .where(and(eq(channels.orgId, orgId), inArray(channels.id, channelIds)))
      : Promise.resolve([]),
    fileConversationSummaries(
      db,
      orgId,
      list.map((a) => a.id),
    ),
  ]);
  const dmIds = chans.filter((c) => c.kind === "dm").map((c) => c.id);
  const dmMembers = dmIds.length
    ? await db
        .select({ channelId: channelMembers.channelId, userId: channelMembers.userId, agentId: channelMembers.agentId })
        .from(channelMembers)
        .where(inArray(channelMembers.channelId, dmIds))
    : [];
  const others = dmMembers.filter((m) => m.userId !== userId);
  const otherAgents = [...new Set(others.flatMap((m) => (m.agentId ? [m.agentId] : [])))];
  const otherPeople = [...new Set(others.flatMap((m) => (m.userId && !m.agentId ? [m.userId] : [])))];
  // What `openDm` refuses: an archived agent, or a person no longer (or blocked) in the workspace.
  const [liveAgents, livePeople] = await Promise.all([
    otherAgents.length
      ? db
          .select({ id: schema.agents.id })
          .from(schema.agents)
          .where(
            and(
              eq(schema.agents.orgId, orgId),
              inArray(schema.agents.id, otherAgents),
              isNull(schema.agents.archivedAt),
            ),
          )
      : Promise.resolve([]),
    otherPeople.length
      ? db
          .select({ id: schema.organizationMembers.userId })
          .from(schema.organizationMembers)
          .innerJoin(schema.users, eq(schema.users.id, schema.organizationMembers.userId))
          .where(
            and(
              eq(schema.organizationMembers.orgId, orgId),
              inArray(schema.organizationMembers.userId, otherPeople),
              accountInUse,
            ),
          )
      : Promise.resolve([]),
  ]);
  const live = new Set([...liveAgents, ...livePeople].map((r) => r.id));
  // The Drive's own files: whoever made one and administrators change who sees it (`setFileSharing`).
  const mine = (a: T) => a.createdBy.type === "person" && a.createdBy.id === userId;
  const admin = list.some((a) => a.inDrive && !a.channelId && !mine(a)) && (await sharedByRole(db, userId, orgId, []));
  const keeps = (a: T) => mine(a) || admin;
  const closed = new Set(chans.filter((c) => c.kind !== "channel" || c.visibility !== "public").map((c) => c.id));
  const readsThere = closed.size ? new Set(await personReadableChannels(db, userId, orgId)) : closed;
  // Shared with them from a conversation they don't read (ADR 0157): what's said is never "you and …", and there's no
  // way into it.
  const outside = (id: string) => closed.has(id) && !readsThere.has(id);
  // Who edits (ADR 0202, `personEdits`): only files with limited editors ask more than who sees them.
  const limited = list.filter((a) => a.access.limited && !mine(a));
  const isAdmin = limited.length > 0 && (await sharedByRole(db, userId, orgId, []));
  const myRoles = new Set(
    limited.some((a) => a.access.roles.some((r) => r.level === "edit"))
      ? (
          await db
            .select({ id: schema.organizationMemberRoles.roleId })
            .from(schema.organizationMemberRoles)
            .where(
              and(eq(schema.organizationMemberRoles.orgId, orgId), eq(schema.organizationMemberRoles.userId, userId)),
            )
        ).map((r) => r.id)
      : [],
  );
  const edits = (a: T) =>
    !a.access.limited ||
    mine(a) ||
    isAdmin ||
    a.access.users.some((u) => u.id === userId && u.level === "edit") ||
    a.access.roles.some((r) => r.level === "edit" && myRoles.has(r.id)) ||
    (a.access.place === "edit" &&
      a.channelId !== null &&
      !outside(a.channelId) &&
      (!closed.has(a.channelId) || readsThere.has(a.channelId)));
  const audience = new Map<string, ArtifactAudience>(
    chans.map((c): [string, ArtifactAudience] => {
      if (c.kind !== "dm") {
        const channel = { kind: "channel", name: c.name, private: c.visibility !== "public" } as const;
        return [c.id, outside(c.id) ? { ...channel, outside: true } : channel];
      }
      if (outside(c.id)) {
        const sides = dmMembers.filter((m) => m.channelId === c.id);
        const between: ArtifactAuthor[] = [
          ...sides.flatMap((m) => (m.userId && !m.agentId ? [{ type: "person" as const, id: m.userId }] : [])),
          ...sides.flatMap((m) => (m.agentId ? [{ type: "agent" as const, id: m.agentId }] : [])),
        ];
        return [c.id, { kind: "dm", with: null, between }];
      }
      const other = dmMembers.find((m) => m.channelId === c.id && m.userId !== userId);
      const who: ArtifactAuthor | null = other?.agentId
        ? { type: "agent", id: other.agentId }
        : other?.userId
          ? { type: "person", id: other.userId }
          : null;
      return [c.id, who && !live.has(who.id) ? { kind: "dm", with: who, gone: true } : { kind: "dm", with: who }];
    }),
  );
  return list.map((a) => ({
    ...a,
    // What lives in its conversation was never in the Drive, so it has no trash to go to (ADR 0113).
    canDelete: a.inDrive && deletable.has(a.id),
    audience: a.channelId ? (audience.get(a.channelId) ?? { kind: "dm", with: null }) : { kind: "workspace" },
    canShare: a.inDrive && (a.channelId ? closed.has(a.channelId) && readsThere.has(a.channelId) : keeps(a)),
    canEdit: a.canEdit && edits(a),
    myAccess: edits(a) ? ("edit" as const) : ("view" as const),
    conversation: conversations.get(a.id) ?? null,
  }));
}

/** The people (active members of this workspace) and roles (its own, never `everyone`) a list may hold. */
async function cleanSharing(db: Database, orgId: string, input: Partial<FileSharing>): Promise<FileSharing> {
  if (input.mode === "everyone") return { mode: "everyone", userIds: [], roleIds: [] };
  if (input.mode !== "people") return { mode: "conversation", userIds: [], roleIds: [] };
  const askedPeople = [...new Set(input.userIds ?? [])];
  const askedRoles = [...new Set(input.roleIds ?? [])].filter((id) => UUID.test(id));
  if (askedPeople.length > AUDIENCE_MAX || askedRoles.length > AUDIENCE_MAX) {
    throw new ValidationError(
      `Choose at most ${AUDIENCE_MAX} people and ${AUDIENCE_MAX} roles`,
      "artifact.sharing_too_many",
      {
        max: AUDIENCE_MAX,
      },
    );
  }
  const [people, roles] = await Promise.all([
    askedPeople.length
      ? db
          .select({ id: schema.organizationMembers.userId })
          .from(schema.organizationMembers)
          .innerJoin(schema.users, eq(schema.users.id, schema.organizationMembers.userId))
          .where(
            and(
              eq(schema.organizationMembers.orgId, orgId),
              inArray(schema.organizationMembers.userId, askedPeople),
              accountInUse,
            ),
          )
      : Promise.resolve([]),
    askedRoles.length
      ? db
          .select({ id: schema.orgRoles.id })
          .from(schema.orgRoles)
          .where(
            and(
              eq(schema.orgRoles.orgId, orgId),
              eq(schema.orgRoles.kind, "custom"),
              inArray(schema.orgRoles.id, askedRoles),
            ),
          )
      : Promise.resolve([]),
  ]);
  const userIds = askedPeople.filter((id) => people.some((p) => p.id === id));
  const roleIds = askedRoles.filter((id) => roles.some((r) => r.id === id));
  if (userIds.length === 0 && roleIds.length === 0) {
    throw new ValidationError("Choose who sees it", "artifact.sharing_empty");
  }
  return { mode: "people", userIds, roleIds };
}

/**
 * "Compartilhar" (ADR 0157): who sees a file on top of the conversation it lives in. Whoever reads it there may change
 * it (a DM's participants, a channel's members and administrators, whoever sees a task for its conversation); someone
 * it was shared with may not. A file of the Drive itself lives with its maker (amendment 2026-11-17): `conversation`
 * is its maker alone, and its maker and administrators change it. A public channel's file has nothing to widen.
 * Audited; its conversation and the workspace's Drive lists hear of it.
 */
export async function setFileSharing(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: Partial<FileSharing>,
) {
  const { db } = deps;
  const a = await readable(deps, { type: "person", userId }, orgId, artifactId);
  if (!a.inDrive) throw new ValidationError(`a ${a.kind} lives in its conversation`, "artifact.not_in_drive");
  const [where] = a.channelId
    ? await db
        .select({ kind: channels.kind, visibility: channels.visibility })
        .from(channels)
        .where(eq(channels.id, a.channelId))
    : [];
  if (where?.kind === "channel" && where.visibility === "public") {
    throw new ValidationError("Everyone in the workspace sees this file already", "artifact.sharing_open");
  }
  // Someone who only views it (ADR 0202) may not widen it through this older route either.
  if (!(await changesSharing(db, userId, orgId, a))) {
    throw new ForbiddenError(
      a.channelId
        ? "Only who is in the conversation the file is in changes who sees it"
        : "Only who made the file and administrators change who sees it",
      "artifact.sharing_forbidden",
    );
  }
  const next = await cleanSharing(db, orgId, input);
  const before = sharingOf(a);
  const row = await db.transaction(async (tx) => {
    const [saved] = await tx
      .update(artifacts)
      .set({ share: next.mode, shareUserIds: next.userIds, shareRoleIds: next.roleIds })
      .where(and(eq(artifacts.id, a.id), eq(artifacts.orgId, orgId)))
      .returning();
    if (!saved) throw new NotFoundError("Artifact not found");
    await enqueueIndex(tx, { orgId, kind: "file", sourceId: a.id });
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "artifact.sharing_changed",
      target: { type: "artifact", id: a.id },
      details: { from: before.mode, mode: next.mode, userIds: next.userIds, roleIds: next.roleIds },
    });
    return saved;
  });
  const artifact = view(row, editableKind(row.kind));
  if (a.channelId) {
    await publishChannelEvent(deps.pubsub, { type: "artifact.updated", channelId: a.channelId, artifact });
  }
  // Who sees it changed: the Drive lists, and the open pages of a file of the Drive itself, read it again.
  await publishListChanged(deps.pubsub, orgId, "artifacts");
  return artifact;
}

/** What Compartilhar sends (ADR 0202): `FileAccess` without what the server works out. */
export type FileAccessInput = Omit<FileAccess, "limited">;

const LEVELS: readonly AccessLevel[] = ["none", "view", "edit"];

/** The agents of this workspace (not archived) among `ids`. */
async function workspaceAgents(db: Database, orgId: string, ids: string[]) {
  if (ids.length === 0) return new Set<string>();
  const rows = await db
    .select({ id: schema.agents.id })
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, orgId), inArray(schema.agents.id, ids), isNull(schema.agents.archivedAt)));
  return new Set(rows.map((r) => r.id));
}

/**
 * Compartilhar with levels (ADR 0202): who sees a file and who edits it, people, roles and agents. Whoever may change
 * who sees it (`setFileSharing`) and edits it may change this. Stored as its sharing (who sees), its editors (who
 * among them edits) and its agents' access; rows that say what the rest already says are left out. Audited; its
 * conversation and the workspace's Drive lists hear of it.
 */
export async function setFileAccess(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: FileAccessInput,
) {
  const { db } = deps;
  const a = await readable(deps, { type: "person", userId }, orgId, artifactId);
  if (!a.inDrive) throw new ValidationError(`a ${a.kind} lives in its conversation`, "artifact.not_in_drive");
  if (!(await changesSharing(db, userId, orgId, a))) {
    throw new ForbiddenError(
      a.channelId
        ? "Only who edits the file in its conversation changes who sees and edits it"
        : "Only who made the file and administrators change who sees and edits it",
      "artifact.sharing_forbidden",
    );
  }
  const level = (v: unknown, allowed: readonly AccessLevel[], what: string): AccessLevel => {
    if (typeof v === "string" && allowed.includes(v as AccessLevel)) return v as AccessLevel;
    throw new ValidationError(`${what}: one of ${allowed.join(", ")}`, "artifact.access_invalid");
  };
  const [where] = a.channelId
    ? await db
        .select({ kind: channels.kind, visibility: channels.visibility })
        .from(channels)
        .where(eq(channels.id, a.channelId))
    : [];
  // A public channel's file: the whole workspace reads it there already.
  const open = where?.kind === "channel" && where.visibility === "public";
  const place = a.channelId ? level(input.place, ["view", "edit"], "place") : "edit";
  const workspace = open ? "none" : level(input.workspace, LEVELS, "workspace");
  const agents = level(input.agents, LEVELS, "agents");
  const rowsOf = (rows: unknown, what: string) => {
    if (!Array.isArray(rows)) throw new ValidationError(`${what}: a list`, "artifact.access_invalid");
    const out = new Map<string, AccessRow["level"]>();
    for (const r of rows as Partial<AccessRow>[]) {
      if (typeof r?.id !== "string" || !r.id) continue;
      out.set(r.id, level(r.level, ["view", "edit"], what) as AccessRow["level"]);
    }
    return out;
  };
  const users = rowsOf(input.users, "users");
  const roles = rowsOf(input.roles, "roles");
  const agentRows = rowsOf(input.agentRows, "agentRows");
  if (agentRows.size > AUDIENCE_MAX) {
    throw new ValidationError(`Choose at most ${AUDIENCE_MAX} agents`, "artifact.sharing_too_many", {
      max: AUDIENCE_MAX,
    });
  }
  // Who sees: the whole workspace, or the people and roles listed (members and roles of this workspace only).
  const listed =
    workspace === "none" && !open && users.size + roles.size > 0
      ? await cleanSharing(db, orgId, { mode: "people", userIds: [...users.keys()], roleIds: [...roles.keys()] })
      : null;
  const sharing: FileSharing = open
    ? { mode: "conversation", userIds: [], roleIds: [] }
    : workspace !== "none"
      ? { mode: "everyone", userIds: [], roleIds: [] }
      : (listed ?? { mode: "conversation", userIds: [], roleIds: [] });
  // Who edits: everyone who sees it, unless someone who sees it only reads it.
  const editUsers = [...users].filter(([, l]) => l === "edit").map(([id]) => id);
  const editRoles = [...roles].filter(([, l]) => l === "edit").map(([id]) => id);
  const limited =
    workspace !== "edit" &&
    (place === "view" || workspace === "view" || [...users.values(), ...roles.values()].some((l) => l === "view"));
  if (limited && (editUsers.length > AUDIENCE_MAX || editRoles.length > AUDIENCE_MAX)) {
    throw new ValidationError(
      `Choose at most ${AUDIENCE_MAX} people and ${AUDIENCE_MAX} roles`,
      "artifact.sharing_too_many",
      { max: AUDIENCE_MAX },
    );
  }
  const known =
    limited && (editUsers.length || editRoles.length)
      ? await cleanSharing(db, orgId, { mode: "people", userIds: editUsers, roleIds: editRoles })
      : null;
  const agentIds = await workspaceAgents(
    db,
    orgId,
    [...agentRows.keys()].filter((id) => UUID.test(id)),
  );
  const agentEdit = [...agentRows].filter(([id, l]) => l === "edit" && agentIds.has(id)).map(([id]) => id);
  const agentView = [...agentRows].filter(([id, l]) => l === "view" && agentIds.has(id)).map(([id]) => id);
  const before = accessOf(a);
  const row = await db.transaction(async (tx) => {
    const [saved] = await tx
      .update(artifacts)
      .set({
        share: sharing.mode,
        shareUserIds: sharing.userIds,
        shareRoleIds: sharing.roleIds,
        editorsLimited: limited,
        editorUserIds: known?.userIds ?? [],
        editorRoleIds: known?.roleIds ?? [],
        conversationEdits: place === "edit",
        agentBase: agents,
        agentViewIds: agentView,
        agentEditIds: agentEdit,
      })
      .where(and(eq(artifacts.id, a.id), eq(artifacts.orgId, orgId)))
      .returning();
    if (!saved) throw new NotFoundError("Artifact not found");
    await enqueueIndex(tx, { orgId, kind: "file", sourceId: a.id });
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "artifact.access_changed",
      target: { type: "artifact", id: a.id },
      details: { from: before, to: accessOf(saved) },
    });
    return saved;
  });
  const artifact = view(row, editableKind(row.kind));
  if (a.channelId) {
    await publishChannelEvent(deps.pubsub, { type: "artifact.updated", channelId: a.channelId, artifact });
  }
  await publishListChanged(deps.pubsub, orgId, "artifacts");
  return artifact;
}

/**
 * Who may arrange a file in the Drive (a folder, its name): a person who reads it and adds to the Drive, an agent where
 * it may change the file (`writable`). Only Drive files: what lives in a conversation has no place in a folder.
 */
async function arrangeable(deps: ArtifactDeps, actor: ArtifactActor, orgId: string, id: string) {
  const a = await writable(deps, actor, orgId, id);
  if (actor.type === "person" && !(await addsToDrive(deps.db, orgId, actor.userId))) throw new ForbiddenError();
  if (!a.inDrive) throw new ValidationError(`a ${a.kind} lives in its conversation`, "artifact.not_in_drive");
  return a;
}

/** Puts files in a Drive folder (null: the top level). A folder never changes who sees a file. Returns how many moved. */
export async function moveArtifacts(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  ids: string[],
  folderId: string | null,
) {
  const target = folderId ? await folderInOrg(deps.db, orgId, folderId) : null;
  const files = [];
  for (const id of new Set(ids)) files.push(await arrangeable(deps, actor, orgId, id));
  const moving = files.filter((a) => a.folderId !== target);
  if (moving.length === 0) return 0;
  await deps.db.transaction(async (tx) => {
    await tx
      .update(artifacts)
      .set({ folderId: target })
      .where(
        and(
          eq(artifacts.orgId, orgId),
          inArray(
            artifacts.id,
            moving.map((a) => a.id),
          ),
        ),
      );
    await recordAudit(tx, {
      orgId,
      actor: authorOf(actor),
      action: "artifact.moved_to_folder",
      target: { type: "drive_folder", id: target },
      details: { artifactIds: moving.map((a) => a.id) },
    });
  });
  await publishListChanged(deps.pubsub, orgId, "artifacts");
  return moving.length;
}

/** Renames a Drive file: its title only, no new version. */
export async function renameArtifact(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  artifactId: string,
  rawTitle: string,
): Promise<ArtifactView> {
  const a = await arrangeable(deps, actor, orgId, artifactId);
  const title = rawTitle.trim().slice(0, ARTIFACT_LIMITS.titleChars);
  if (!title) throw new ValidationError("title is required");
  if (title === a.title) return view(a, editableKind(a.kind));
  const run = await auditRunOf(deps.db, actor, orgId);
  const row = await deps.db.transaction(async (tx) => {
    const [saved] = await tx
      .update(artifacts)
      .set({ title })
      .where(and(eq(artifacts.id, a.id), eq(artifacts.orgId, orgId)))
      .returning();
    if (!saved) throw new NotFoundError("Artifact not found");
    await enqueueIndex(tx, { orgId, kind: "file", sourceId: a.id });
    await recordAudit(tx, {
      orgId,
      actor: authorOf(actor),
      action: "artifact.renamed",
      target: { type: "artifact", id: a.id },
      details: { from: a.title, title },
      ...run,
    });
    return saved;
  });
  const artifact = view(row, editableKind(row.kind));
  if (row.channelId) {
    await publishChannelEvent(deps.pubsub, { type: "artifact.updated", channelId: row.channelId, artifact });
  }
  await publishListChanged(deps.pubsub, orgId, "artifacts");
  return artifact;
}

/**
 * Deletes a file, by a person or by an agent's `delete_files` (`requireDeleter` says who may). It leaves the Drive
 * and search; messages that show it say it was removed. It can be restored for 30 days; then its contents are purged.
 * Audited. `by` null: this server, for a file that goes with the message it was made for, whoever may still open it.
 */
export async function deleteArtifact(
  deps: ArtifactDeps,
  by: string | ArtifactActor | null,
  orgId: string,
  artifactId: string,
): Promise<{ id: string; title: string }> {
  const actor = by === null ? null : actorFrom(by);
  const a = actor ? await readable(deps, actor, orgId, artifactId) : await loadArtifact(deps.db, orgId, artifactId);
  if (!a) throw new NotFoundError("Artifact not found", "artifact.not_found");
  // A poll or a block is part of its conversation's history, never the Drive's to throw away.
  if (actor?.type === "agent" && !a.inDrive) {
    throw new ValidationError(`a ${a.kind} lives in its conversation, not in the Drive`, "artifact.not_in_drive");
  }
  const person = actor && (await requireDeleter(deps.db, actor, orgId, a, "delete"));
  await deps.db.transaction(async (tx) => {
    await tx.update(artifacts).set({ deletedAt: new Date() }).where(eq(artifacts.id, a.id));
    // Restoring from the trash must never restore public access, nor lift an operator's end: that row stays, expired.
    const publicLink = and(eq(schema.drivePublicLinks.orgId, orgId), eq(schema.drivePublicLinks.artifactId, a.id));
    await tx.delete(schema.drivePublicLinks).where(and(publicLink, isNull(schema.drivePublicLinks.endedAt)));
    await tx.update(schema.drivePublicLinks).set({ expiresAt: new Date() }).where(publicLink);
    await enqueueIndex(tx, { orgId, kind: "file", sourceId: a.id });
    await recordAudit(tx, {
      orgId,
      actor: actor ? authorOf(actor) : { type: "system", id: null },
      action: "artifact.deleted",
      target: { type: "artifact", id: a.id },
      details: { title: a.title },
      ...(actor && auditRun(actor, person)),
    });
  });
  if (a.channelId) {
    await publishChannelEvent(deps.pubsub, { type: "artifact.deleted", channelId: a.channelId, artifactId: a.id });
  }
  await publishListChanged(deps.pubsub, orgId, "artifacts");
  return { id: a.id, title: a.title };
}

/** A deleted file as the trash shows it. */
export interface TrashedArtifactView {
  id: string;
  title: string;
  kind: ArtifactRow["kind"];
  channelId: string | null;
  createdBy: ArtifactAuthor;
  deletedAt: string;
  /** When its contents go for good. */
  purgeAt: string;
}

/** A trashed file this person or agent can still read (as `readable` for live files), else null. */
async function deletedRow(db: Database, actor: ArtifactActor | null, orgId: string, id: string) {
  if (!UUID.test(id)) return null;
  const [a] = await db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.id, id), eq(artifacts.orgId, orgId), sql`${artifacts.deletedAt} is not null`));
  return a && (!actor || (await canRead(db, actor, orgId, a))) ? a : null;
}

/** The titles of the files of `ids` that this person or agent reads, in the trash or not, in the order given. */
export async function readableTitles(db: Database, actor: ArtifactActor, orgId: string, ids: readonly string[]) {
  const valid = ids.filter((id) => UUID.test(id));
  if (valid.length === 0) return [];
  const rows = await db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, valid)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const titles: string[] = [];
  for (const id of valid) {
    const a = byId.get(id);
    if (a && (await canRead(db, actor, orgId, a))) titles.push(a.title);
  }
  return titles;
}

/** Still in the trash: deleted, and not longer ago than the trash keeps files. */
const inTrash = () =>
  sql`${artifacts.deletedAt} > ${new Date(Date.now() - ARTIFACT_TRASH_DAYS * 86_400_000).toISOString()}::timestamptz`;

const purgeAt = (deletedAt: Date) => new Date(deletedAt.getTime() + ARTIFACT_TRASH_DAYS * 86_400_000);

/** "Lixeira": files deleted in the last 30 days that this person may restore. */
export async function listDeletedArtifacts(
  db: Database,
  userId: string,
  orgId: string,
): Promise<TrashedArtifactView[]> {
  await requireActiveMembership(db, userId, orgId);
  const since = new Date(Date.now() - ARTIFACT_TRASH_DAYS * 86_400_000);
  const rows = await db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.orgId, orgId), sql`${artifacts.deletedAt} > ${since.toISOString()}::timestamptz`))
    .orderBy(desc(artifacts.deletedAt))
    .limit(500);
  // Deleting a file never widens who may read it: the trash shows only files this person could still open.
  const readable = new Set(await personReadableChannels(db, userId, orgId));
  const sharedIds = await sharedWith(
    db,
    userId,
    rows.filter((a) => a.share !== "conversation").map((a) => a.id),
  );
  // A file of the Drive itself: its maker's and administrators' (ADR 0157, amendment 2026-11-17).
  const othersDrive = rows.some((a) => !a.channelId && !madeByPerson(a, userId));
  const admin = othersDrive && (await sharedByRole(db, userId, orgId, []));
  const reads = (a: ArtifactRow) =>
    (a.channelId ? readable.has(a.channelId) : admin || madeByPerson(a, userId)) || sharedIds.has(a.id);
  const deletable = await deletableIds(db, userId, orgId, rows.filter(reads));
  const out: TrashedArtifactView[] = [];
  for (const a of rows) {
    if (!deletable.has(a.id)) continue;
    out.push({
      id: a.id,
      title: a.title,
      kind: a.kind,
      channelId: a.channelId,
      createdBy: { type: a.createdByType as ArtifactAuthor["type"], id: a.createdById },
      deletedAt: (a.deletedAt as Date).toISOString(),
      purgeAt: purgeAt(a.deletedAt as Date).toISOString(),
    });
  }
  return out;
}

/** Brings a deleted file back (within 30 days), for the same people and agents who may delete it (null: this server). */
export async function restoreArtifact(
  deps: ArtifactDeps,
  by: string | ArtifactActor | null,
  orgId: string,
  artifactId: string,
) {
  const actor = by === null ? null : actorFrom(by);
  const a = await deletedRow(deps.db, actor, orgId, artifactId);
  if (!a?.deletedAt) throw new NotFoundError("Artifact not found", "artifact.not_found");
  if (purgeAt(a.deletedAt).getTime() <= Date.now()) {
    throw new ConflictError("This file was deleted more than 30 days ago", "artifact.purged", {
      days: ARTIFACT_TRASH_DAYS,
    });
  }
  const person = actor && (await requireDeleter(deps.db, actor, orgId, a, "restore"));
  // Out of the trash, what it keeps on this server's storage counts against the limit again.
  const [kept] = await deps.db
    .select({ bytes: sql<string>`coalesce(sum(${artifactVersions.size}), 0)` })
    .from(artifactVersions)
    .where(and(eq(artifactVersions.artifactId, a.id), isNull(artifactVersions.storageConfigId)));
  const bytes = Number(kept?.bytes ?? 0) + (isLiveArtifactKind(a.kind) ? await liveKeptBytes(deps.db, a.id) : 0);
  if (bytes > 0) await assertStorageRoom(deps.db, orgId, bytes, { daily: false });
  const [row] = await deps.db.transaction(async (tx) => {
    // Conditional: a "delete for good" that committed since the read above wins.
    const updated = await tx
      .update(artifacts)
      .set({ deletedAt: null })
      .where(and(eq(artifacts.id, a.id), inTrash()))
      .returning();
    if (updated.length === 0) throw new NotFoundError("Artifact not found", "artifact.not_found");
    await enqueueIndex(tx, { orgId, kind: "file", sourceId: a.id });
    await recordAudit(tx, {
      orgId,
      actor: actor ? authorOf(actor) : { type: "system", id: null },
      action: "artifact.restored",
      target: { type: "artifact", id: a.id },
      details: { title: a.title },
      ...(actor && auditRun(actor, person)),
    });
    return updated;
  });
  if (!row) throw new NotFoundError("Artifact not found", "artifact.not_found");
  await publishListChanged(deps.pubsub, orgId, "artifacts");
  return view(row, true);
}

/** Removes these versions' blobs and rows (the artifact row stays as a tombstone). */
async function dropVersions(deps: ArtifactDeps, list: { version: VersionRow; orgId: string }[]) {
  for (const { version: v, orgId } of list) {
    const store = await deps.blobs.forConfig(orgId, v.storageConfigId).catch(() => null);
    await store?.delete(v.blobKey).catch(() => undefined);
    await store?.delete(transcriptKey(v.blobKey)).catch(() => undefined);
    await deps.db.delete(artifactVersions).where(eq(artifactVersions.id, v.id));
  }
  return list.length;
}

/**
 * Job: files deleted more than 30 days ago lose their contents (every
 * version's blob and row, and a live file's document and pictures). The artifact row stays as a tombstone, so old
 * messages can still say "File removed" with its title.
 */
export async function purgeDeletedArtifacts(deps: ArtifactDeps, now = new Date()) {
  await deps.db
    .delete(schema.drivePublicLinks)
    .where(and(sql`${schema.drivePublicLinks.expiresAt} <= ${now}`, isNull(schema.drivePublicLinks.endedAt)));
  const cutoff = new Date(now.getTime() - ARTIFACT_TRASH_DAYS * 86_400_000);
  const gone = sql`${artifacts.deletedAt} < ${cutoff.toISOString()}::timestamptz`;
  const versions = await deps.db
    .select({ version: artifactVersions, orgId: artifacts.orgId })
    .from(artifactVersions)
    .innerJoin(artifacts, eq(artifacts.id, artifactVersions.artifactId))
    .where(gone)
    .limit(500);
  const live = await deps.db
    .select({ id: artifacts.id, orgId: artifacts.orgId })
    .from(artifacts)
    .where(
      and(
        gone,
        inArray(artifacts.kind, [...LIVE_ARTIFACT_KINDS]),
        or(
          sql`exists (select 1 from ${schema.liveDocs} where ${schema.liveDocs.artifactId} = ${artifacts.id})`,
          sql`exists (select 1 from ${schema.liveAssets} where ${schema.liveAssets.artifactId} = ${artifacts.id})`,
        ),
      ),
    )
    .limit(100);
  for (const file of live) await dropLiveContent(deps, file.orgId, file.id);
  return (await dropVersions(deps, versions)) + live.length;
}

/**
 * "Apagar para sempre" in the trash: its contents go now, as the purge job
 * would take them after 30 days. The same people who may restore it.
 */
export async function purgeArtifactNow(deps: ArtifactDeps, userId: string, orgId: string, artifactId: string) {
  const a = await deletedRow(deps.db, { type: "person", userId }, orgId, artifactId);
  if (!a?.deletedAt || purgeAt(a.deletedAt).getTime() <= Date.now()) {
    throw new NotFoundError("Artifact not found", "artifact.not_found");
  }
  if (!(await canDeleteArtifact(deps.db, userId, orgId, a))) {
    throw new ForbiddenError("Only who could delete it can delete it for good", "artifact.delete_forbidden");
  }
  // A tombstone is a row deleted longer ago than the trash keeps it: backdating takes it out of the trash
  // (and out of restore) with no column of its own.
  const gone = new Date(Date.now() - ARTIFACT_TRASH_DAYS * 86_400_000 - 1000);
  await deps.db.transaction(async (tx) => {
    // Conditional: a restore that committed since the read above wins, and its contents stay.
    const updated = await tx
      .update(artifacts)
      .set({ deletedAt: gone })
      .where(and(eq(artifacts.id, a.id), inTrash()))
      .returning({ id: artifacts.id });
    if (updated.length === 0) throw new NotFoundError("Artifact not found", "artifact.not_found");
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: "artifact.purged",
      target: { type: "artifact", id: a.id },
      details: { title: a.title },
    });
  });
  const versions = await deps.db
    .select({ version: artifactVersions, orgId: artifacts.orgId })
    .from(artifactVersions)
    .innerJoin(artifacts, eq(artifacts.id, artifactVersions.artifactId))
    .where(eq(artifactVersions.artifactId, a.id));
  await dropVersions(deps, versions);
  if (isLiveArtifactKind(a.kind)) await dropLiveContent(deps, orgId, a.id);
  await publishListChanged(deps.pubsub, orgId, "artifacts");
}

/** Message attachments (`meta.artifacts`) of deleted files, as `{ id, deleted: true, title }`. */
export async function withDeletedArtifacts<T extends { meta: Record<string, unknown> }>(
  db: Database,
  orgId: string,
  list: T[],
): Promise<T[]> {
  const ids = new Set<string>();
  for (const m of list) {
    const files = m.meta.artifacts;
    if (Array.isArray(files)) for (const f of files) if (f && typeof f.id === "string") ids.add(f.id);
  }
  if (ids.size === 0) return list;
  const gone = await db
    .select({ id: artifacts.id, title: artifacts.title })
    .from(artifacts)
    .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, [...ids]), sql`${artifacts.deletedAt} is not null`));
  if (gone.length === 0) return list;
  const byId = new Map(gone.map((g) => [g.id, g]));
  return list.map((m) => {
    const files = m.meta.artifacts;
    if (!Array.isArray(files) || !files.some((f) => byId.has(f?.id))) return m;
    return {
      ...m,
      meta: {
        ...m.meta,
        artifacts: files.map((f) => {
          const g = byId.get(f?.id);
          return g ? { id: g.id, deleted: true, title: g.title } : f;
        }),
      },
    };
  });
}

const fileName = (a: ArtifactRow, version: number, ext: string) => {
  const slug =
    a.title
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "file";
  return `${slug}-v${version}.${ext}`;
};

export const DOWNLOAD_URL_TTL_SECONDS = 300;

export { attachmentDisposition } from "@agenteschat/adapters";

/** A version's bytes where they are kept, with what they download as: served or linked to, never read whole first. */
export interface StoredDownload {
  store: BlobStore;
  key: string;
  size: number;
  sha256: string;
  contentType: string;
  filename: string;
}

/** Uploads download as they were sent (name and type); the other stored kinds as their stored form. */
async function storedOf(deps: ArtifactDeps, a: ArtifactRow, v: VersionRow): Promise<StoredDownload> {
  const store = await deps.blobs.forConfig(a.orgId, v.storageConfigId);
  // Its hash comes a moment after a file uploaded in parts; until then its own id tells it from any other.
  const where = { store, key: v.blobKey, size: v.size, sha256: v.sha256 || v.id };
  if (a.kind !== "file") {
    return { ...where, contentType: v.contentType, filename: fileName(a, v.version, EXTENSIONS[a.kind]) };
  }
  const filename = v.fileName ?? fileName(a, v.version, "bin");
  return { ...where, contentType: fileContentType(filename, v.contentType), filename };
}

/**
 * A short-lived download link, after the visibility check: a signed URL of
 * the bucket, or (stores that can't sign) our own streaming endpoint.
 */
export async function artifactDownload(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version?: number,
): Promise<{ url: string; expiresAt: string }> {
  const a = await readable(deps, { type: "person", userId }, orgId, artifactId);
  const v = await versionRow(deps.db, a, version);
  if (isLiveArtifactKind(a.kind)) {
    // A version holds the document, not what it downloads as: the export is made by our own endpoint (ADR 0198).
    const at = version === undefined ? "" : `?version=${v.version}`;
    const url = `/api/app/organizations/${orgId}/artifacts/${artifactId}/file${at}`;
    return { url, expiresAt: new Date(Date.now() + DOWNLOAD_URL_TTL_SECONDS * 1000).toISOString() };
  }
  const file = await storedOf(deps, a, v);
  const signed = await file.store.signedUrl(file.key, {
    expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
    filename: file.filename,
    contentType: file.contentType,
  });
  const expiresAt = new Date(Date.now() + DOWNLOAD_URL_TTL_SECONDS * 1000).toISOString();
  const url = signed ?? `/api/app/organizations/${orgId}/artifacts/${artifactId}/file?version=${v.version}`;
  return { url, expiresAt };
}

/**
 * A version's stored bytes, after the visibility check, for `GET …/file` to stream or link to; null for a live file,
 * whose download is made from its document (`artifactFile`, ADR 0198).
 */
export async function storedArtifactFile(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  version?: number,
): Promise<StoredDownload | null> {
  const a = await readable(deps, { type: "person", userId }, orgId, artifactId);
  if (isLiveArtifactKind(a.kind)) return null;
  return storedOf(deps, a, await versionRow(deps.db, a, version));
}

/**
 * The stored bytes (streamed by the server), or an export: CSV for tables,
 * a `.patch` for diffs. Always an attachment; HTML is never served inline.
 */
export async function artifactFile(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  options: { version?: number; format?: ArtifactFileFormat } = {},
): Promise<{ body: Uint8Array; contentType: string; filename: string }> {
  return downloadOf(deps, await readable(deps, { type: "person", userId }, orgId, artifactId), options);
}

interface DownloadOptions {
  version?: number;
  format?: ArtifactFileFormat;
  /**
   * A live file on its way to another app (`fileBytesOf`): refused before its pictures are read when they alone pass
   * `maxBytes`, and with `orWord` a document goes as Word when our PDFs can't draw its letters.
   */
  sent?: { maxBytes: number; orWord: boolean };
}

interface Download {
  body: Uint8Array;
  contentType: string;
  filename: string;
  /** A live file's: the number of the last change in it (0 with no live document). */
  head?: number;
}

/** `artifactFile` of a file already checked for who reads it. */
async function downloadOf(deps: ArtifactDeps, a: ArtifactRow, options: DownloadOptions): Promise<Download> {
  const v = await versionRow(deps.db, a, options.version);
  if (isLiveArtifactKind(a.kind)) return liveFile(deps, a, a.kind, v, options);
  if (a.kind === "file") {
    // Uploaded files download as they are: original bytes, name and type.
    if (options.format) {
      throw new ValidationError(
        `${options.format.toUpperCase()} export is not available for uploaded files`,
        "artifact.format_unavailable",
      );
    }
    const object = await readVersion(deps, a, v);
    const filename = v.fileName ?? fileName(a, v.version, "bin");
    return { body: object.body, contentType: fileContentType(filename, v.contentType), filename };
  }
  const object = await readVersion(deps, a, v);
  const content = decode(a.kind, object.body);
  if (options.format === "csv") {
    if (content.kind !== "table") throw new ValidationError("CSV export is for tables", "artifact.format_unavailable");
    const body = new TextEncoder().encode(tableToCsv(content.columns, content.rows));
    return { body, contentType: "text/csv; charset=utf-8", filename: fileName(a, v.version, "csv") };
  }
  if (options.format === "pdf" || options.format === "docx") {
    // A document's are its live file's (`liveFile`, ADR 0200); here, a table's.
    const markdown = content.kind === "table" ? tableToMarkdown(content.columns, content.rows) : null;
    if (markdown === null)
      throw new ValidationError(
        `${options.format.toUpperCase()} export is for documents and tables`,
        "artifact.format_unavailable",
      );
    if (options.format === "docx") {
      return {
        body: markdownToDocx(markdown, { title: a.title }),
        contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        filename: fileName(a, v.version, "docx"),
      };
    }
    const body = markdownToPdf(markdown, { title: a.title });
    return { body, contentType: "application/pdf", filename: fileName(a, v.version, "pdf") };
  }
  if (options.format === "xlsx" || options.format === "pptx" || options.format === "json" || options.format === "md") {
    throw new ValidationError(
      `${options.format.toUpperCase()} export is for live files`,
      "artifact.format_unavailable",
    );
  }
  if (options.format === "patch") {
    if (content.kind !== "diff") throw new ValidationError("Patch export is for diffs", "artifact.format_unavailable");
    const body = new TextEncoder().encode(diffToPatch(content.files));
    return { body, contentType: "text/x-diff; charset=utf-8", filename: fileName(a, v.version, "patch") };
  }
  return { body: object.body, contentType: object.contentType, filename: fileName(a, v.version, EXTENSIONS[a.kind]) };
}

// ── Live files (ADR 0196) ────────────────────────────────────────────────────

/** What `artifactFile` makes: tables' CSV, diffs' patch, PDF and docx, and live files' exports (ADR 0198, 0200). */
export type ArtifactFileFormat = "csv" | "patch" | "pdf" | "docx" | "xlsx" | "pptx" | "json" | "md";

/** A live file as it downloads (ADR 0198). */
export interface LiveExport {
  body: Uint8Array;
  contentType: string;
  /** The file name's extension: `xlsx`, `csv`, `pptx`, `pdf`, `json`. */
  ext: string;
}

/**
 * Turns a live document into a download; `format` null: the kind's own (a spreadsheet's xlsx, a presentation's pptx).
 * Set at boot by what writes those formats (`setLiveExporter`), so the Drive imports none of them.
 */
export type LiveExporter = (input: {
  deps: ArtifactDeps;
  artifact: ArtifactRow;
  kind: LiveArtifactKind;
  doc: Y.Doc;
  format: ArtifactFileFormat | null;
}) => Promise<LiveExport>;

let liveExporter: LiveExporter | null = null;

/** What makes live files' downloads (ADR 0198); without one only a canvas downloads, as its JSON. */
export function setLiveExporter(exporter: LiveExporter | null) {
  liveExporter = exporter;
}

/** A live file's document at its head, or at its latest version when it has no live document (never one made here). */
async function liveHeadDoc(deps: ArtifactDeps, a: ArtifactRow): Promise<{ doc: Y.Doc; head: number }> {
  const stored = await loadStored(deps.db, a.orgId, a.id);
  if (stored) return { doc: docOf(stored.state, stored.changes), head: stored.seq };
  const v = await versionRow(deps.db, a);
  const { body } = await readVersion(deps, a, v);
  return { doc: versionDoc(a.kind as LiveArtifactKind, body, v.contentType), head: 0 };
}

/** A live file's download: its head (no version asked) or a version's snapshot, as the exporter writes it. */
async function liveFile(
  deps: ArtifactDeps,
  a: ArtifactRow,
  kind: LiveArtifactKind,
  v: VersionRow,
  options: DownloadOptions,
): Promise<Download> {
  const { doc, head } =
    options.version === undefined
      ? await liveHeadDoc(deps, a)
      : { doc: versionDoc(kind, (await readVersion(deps, a, v)).body, v.contentType), head: undefined };
  try {
    const { sent } = options;
    if (sent) assertFileSize(await exportPictureBytes(deps, a, kind, doc), sent.maxBytes);
    const format =
      sent?.orWord && kind === "document" && !documentFitsPdf(a.title, doc) ? "docx" : (options.format ?? null);
    if (kind === "document") {
      // Written here, with or without the Office exporter (ADR 0200).
      const out = await documentExport(deps, a, doc, format);
      return { body: out.body, contentType: out.contentType, filename: fileName(a, v.version, out.ext), head };
    }
    if (liveExporter) {
      const out = await liveExporter({ deps, artifact: a, kind, doc, format });
      return { body: out.body, contentType: out.contentType, filename: fileName(a, v.version, out.ext), head };
    }
    if (kind === "canvas" && (format === null || format === "json")) {
      const body = new TextEncoder().encode(JSON.stringify(doc.toJSON()));
      return { body, contentType: "application/json", filename: fileName(a, v.version, "json"), head };
    }
    const asked = (format ?? EXTENSIONS[kind]).toUpperCase();
    throw new ValidationError(`${asked} export is not available on this server`, "artifact.format_unavailable");
  } finally {
    doc.destroy();
  }
}

/** How a live file opens for someone (ADR 0196 §1). */
export interface LiveFileAccess {
  /** Its row, deleted ones included (in the trash it opens read-only). */
  artifact: ArtifactRow;
  kind: LiveArtifactKind;
  /** `edit`, or `view`: in the trash, a workspace being deleted, or (an agent) out of its reach to change. */
  mode: LiveMode;
}

/**
 * Whether `actor` may open this live file, and how (ADR 0196 §1): null when it isn't a live file they read (a wrong
 * id, another kind, out of their reach, gone from the trash), since every refusal of a file reads as "not found".
 * People change what they read (`writable` is `readable` for them, ADR 0157), except in the trash and while the
 * workspace is being deleted; agents change what they reach (`agentReaches`) and only read the rest. Only a person
 * who still reads it opens one in the trash.
 */
export async function liveFileAccess(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  fileId: string,
): Promise<LiveFileAccess | null> {
  if (!UUID.test(fileId) || !UUID.test(orgId)) return null;
  const { db } = deps;
  let closed = false;
  if (actor.type === "person") {
    const membership = await getMembership(db, actor.userId, orgId);
    if (!membership || readRefusal(membership.standing)) return null;
    closed = closedRefusal(membership.standing) !== null;
  }
  const [a] = await db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.id, fileId), eq(artifacts.orgId, orgId)));
  const kind = a?.kind;
  if (!a || !kind || !isLiveArtifactKind(kind)) return null;
  if (a.deletedAt) {
    if (actor.type !== "person" || purgeAt(a.deletedAt).getTime() <= Date.now()) return null;
    return (await personCanRead(db, actor.userId, orgId, a)) ? { artifact: a, kind, mode: "view" } : null;
  }
  if (actor.type === "agent") {
    const level = await agentLevel(db, actor, orgId, a);
    return level === "none" ? null : { artifact: a, kind, mode: level };
  }
  if (!(await canRead(db, actor, orgId, a))) return null;
  return { artifact: a, kind, mode: closed || !(await personEdits(db, actor.userId, orgId, a)) ? "view" : "edit" };
}

/**
 * `liveFileAccess` for a tool or a route acting on the file, refused as `readable` and `writable` refuse (an agent
 * hears what to do instead): not found, not a live file, or (`write`) not one this actor may change now.
 */
export async function requireLiveFile(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  fileId: string,
  options: { write?: boolean } = {},
): Promise<LiveFileAccess> {
  const access = await liveFileAccess(deps, actor, orgId, fileId);
  if (!access) {
    // Not one they read (the right refusal, an agent's with what to do), or one they read of another kind.
    const a = await readable(deps, actor, orgId, fileId);
    if (actor.type === "agent") {
      throw new ValidationError(
        `This file is a ${a.kind}, not a spreadsheet, presentation, canvas or document: read or change it with read_artifact and update_artifact.`,
      );
    }
    throw new NotFoundError("Artifact not found", "artifact.not_found");
  }
  if (!options.write || access.mode === "edit") return access;
  if (actor.type === "agent") {
    throw new ForbiddenError(
      `You can read this file but not change it: ${outOfReach(access.artifact)}. Make your own with ${LIVE_TOOLS[access.kind].create} instead.`,
    );
  }
  throw new ConflictError(
    access.artifact.deletedAt
      ? "This file is in the trash: restore it to change it"
      : "The workspace is being deleted: its files can only be read",
    "live.read_only",
  );
}

/** A live file's version as its snapshot (the Yjs state), as a restore writes it back. No access check: the caller's. */
export async function liveSnapshotOf(deps: ArtifactDeps, orgId: string, fileId: string, version: number) {
  const a = await loadArtifact(deps.db, orgId, fileId);
  if (!a || !isLiveArtifactKind(a.kind)) throw new NotFoundError("Artifact not found", "artifact.not_found");
  const v = await versionRow(deps.db, a, version);
  if (v.contentType !== LIVE_SNAPSHOT_TYPE) {
    // A document saved as Markdown before documents were live files: that Markdown as a document (ADR 0200).
    if (a.kind === "document") {
      const doc = versionDoc(a.kind, (await readVersion(deps, a, v)).body, v.contentType);
      try {
        return Y.encodeStateAsUpdate(doc);
      } finally {
        doc.destroy();
      }
    }
    throw new NotFoundError("Version not found", "artifact.version_not_found", { latest: a.currentVersion });
  }
  return (await readVersion(deps, a, v)).body;
}

/**
 * Gives a document saved as Markdown before documents were live files (ADR 0200) its live document: made from its
 * latest version, as `createArtifact` makes one, and stored once (whoever gets there first; the others read theirs).
 * False for anything else (no such file, another kind, one that has its live document already).
 */
export async function adoptMarkdownDocument(deps: ArtifactDeps, orgId: string, fileId: string): Promise<boolean> {
  const a = await loadArtifact(deps.db, orgId, fileId);
  if (a?.kind !== "document" || (await liveDocMeta(deps.db, orgId, fileId))) return false;
  const v = await versionRow(deps.db, a);
  const doc = versionDoc("document", (await readVersion(deps, a, v)).body, v.contentType);
  try {
    const state = Y.encodeStateAsUpdate(doc);
    const at = new Date();
    await deps.db
      .insert(schema.liveDocs)
      .values({
        artifactId: a.id,
        orgId,
        kind: "document",
        state: toB64(state),
        stateBytes: state.byteLength,
        preview: liveContentOf(doc, "document").preview as unknown as Record<string, unknown>,
        editedAt: at,
        checkpointAt: at,
        createdAt: at,
        updatedAt: at,
      })
      .onConflictDoNothing();
    return true;
  } finally {
    doc.destroy();
  }
}

/**
 * Stores a picture of a live file where the workspace keeps its files, refused past its storage limits like any
 * version (`writeBlob`, ADR 0196 §8). Under the file's own key prefix, so a workspace's deletion takes it too.
 */
export async function writeLiveAssetBlob(
  deps: ArtifactDeps,
  orgId: string,
  fileId: string,
  assetId: string,
  body: Uint8Array,
  contentType: string,
) {
  const location = await deps.blobs.forOrg(orgId);
  if (location.storageConfigId === null) await assertStorageRoom(deps.db, orgId, body.byteLength);
  const key = `${location.prefix}artifacts/${fileId}/assets/${assetId}-${Bun.randomUUIDv7()}`;
  await location.store.put(key, body, { contentType });
  return { storageConfigId: location.storageConfigId, key };
}

/**
 * Copies a live file's pictures to another, keeping their ids (the copied document points at them): blobs first,
 * rows for the caller's transaction. A picture missing from storage is left out (the copy draws its placeholder).
 */
async function copyLiveAssets(deps: ArtifactDeps, orgId: string, fromId: string, toId: string) {
  const rows = await deps.db.select().from(schema.liveAssets).where(eq(schema.liveAssets.artifactId, fromId));
  if (rows.length === 0) return [];
  const location = await deps.blobs.forOrg(orgId);
  const total = rows.reduce((n, r) => n + r.size, 0);
  if (location.storageConfigId === null) await assertStorageRoom(deps.db, orgId, total);
  const copies: (typeof schema.liveAssets.$inferInsert)[] = [];
  for (const r of rows) {
    const source = await deps.blobs.forConfig(orgId, r.storageConfigId).catch(() => null);
    const object = await source?.get(r.blobKey).catch(() => null);
    if (!object) continue;
    const key = `${location.prefix}artifacts/${toId}/assets/${r.id}-${Bun.randomUUIDv7()}`;
    await location.store.put(key, object.body, { contentType: r.contentType });
    copies.push({
      id: r.id,
      orgId,
      artifactId: toId,
      storageConfigId: location.storageConfigId,
      blobKey: key,
      contentType: r.contentType,
      size: r.size,
      sha256: r.sha256,
      width: r.width,
      height: r.height,
      source: "copied",
      origin: r.origin,
      createdByType: r.createdByType,
      createdById: r.createdById,
      runId: r.runId,
    });
  }
  return copies;
}

/** A picture a new live file starts with: its id (what the document names), bytes and what they are. */
export interface LivePicture {
  id: string;
  bytes: Uint8Array;
  contentType: string;
  width: number | null;
  height: number | null;
}

/** A new live file's own pictures (an imported deck's, ADR 0198): blobs first, rows for the caller's transaction. */
async function storeLivePictures(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  fileId: string,
  pictures: readonly LivePicture[],
) {
  const location = await deps.blobs.forOrg(orgId);
  const total = pictures.reduce((n, p) => n + p.bytes.byteLength, 0);
  if (location.storageConfigId === null) await assertStorageRoom(deps.db, orgId, total);
  const by = actor.type === "person" ? { type: "person", id: actor.userId } : { type: "agent", id: actor.agentId };
  const runId = actor.type === "agent" && actor.runId && UUID.test(actor.runId) ? actor.runId : null;
  const rows: (typeof schema.liveAssets.$inferInsert)[] = [];
  for (const p of pictures) {
    const key = `${location.prefix}artifacts/${fileId}/assets/${p.id}-${Bun.randomUUIDv7()}`;
    await location.store.put(key, p.bytes, { contentType: p.contentType });
    rows.push({
      id: p.id,
      orgId,
      artifactId: fileId,
      storageConfigId: location.storageConfigId,
      blobKey: key,
      contentType: p.contentType,
      size: p.bytes.byteLength,
      sha256: sha256Hex(p.bytes),
      width: p.width,
      height: p.height,
      source: "imported",
      createdByType: by.type,
      createdById: by.id,
      runId,
    });
  }
  return rows;
}

/**
 * A new live file (ADR 0196 §7): placed like any Drive file (`placeFile`), version 1 a snapshot of `doc`, its
 * `live_docs` row the same state with its preview, and (a copy) the pictures of `assetsFrom`, all in the artifact's
 * transaction. The caller made the document and checked it.
 */
export async function insertLiveArtifact(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  input: {
    kind: LiveArtifactKind;
    title: string;
    channelId?: string | null;
    threadId?: string | null;
    folderId?: string | null;
    doc: Y.Doc;
    note?: string | null;
    /** A live file of this workspace whose pictures the new one takes (its copy). */
    assetsFrom?: string | null;
    /** Pictures it starts with, under the ids its document names (an imported deck's, ADR 0198). */
    pictures?: readonly LivePicture[];
    /** Who else sees it, when not the default of where it is placed (`insertArtifact`). */
    sharing?: FileSharing;
  },
): Promise<ArtifactView> {
  const place = await placeFile(deps.db, actor, orgId, input);
  const id = Bun.randomUUIDv7();
  const state = Y.encodeStateAsUpdate(input.doc);
  const content = liveContentOf(input.doc, input.kind);
  const assets: (typeof schema.liveAssets.$inferInsert)[] = input.assetsFrom
    ? await copyLiveAssets(deps, orgId, input.assetsFrom, id)
    : [];
  if (input.pictures?.length) assets.push(...(await storeLivePictures(deps, actor, orgId, id, input.pictures)));
  const at = new Date();
  const { artifact } = await insertArtifact(deps, actor, orgId, {
    ...place,
    id,
    kind: input.kind,
    untrusted: false,
    excerpt: liveExcerpt(input.doc),
    stored: { body: state, contentType: LIVE_SNAPSHOT_TYPE },
    note: input.note,
    // Placed where it was asked (an agent's run lands in its own conversation): a sharing only for that place.
    sharing: (place.channelId ?? null) === (input.channelId ?? null) ? input.sharing : undefined,
    inTx: async (tx) => {
      await tx.insert(schema.liveDocs).values({
        artifactId: id,
        orgId,
        kind: input.kind,
        state: toB64(state),
        stateBytes: state.byteLength,
        preview: content.preview as unknown as Record<string, unknown>,
        editedAt: at,
        checkpointAt: at,
        createdAt: at,
        updatedAt: at,
      });
      if (assets.length > 0) await tx.insert(schema.liveAssets).values(assets);
    },
  });
  return artifact;
}

/** A copy of a live file at its head, with its pictures (`shareArtifact`, Duplicate), placed for `actor`. */
export async function copyLiveArtifact(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  a: ArtifactRow,
  kind: LiveArtifactKind,
  input: {
    title?: string;
    channelId?: string | null;
    threadId?: string | null;
    note?: string | null;
    sharing?: FileSharing;
  },
): Promise<ArtifactView> {
  const { doc } = await liveHeadDoc(deps, a);
  try {
    return await insertLiveArtifact(deps, actor, orgId, {
      kind,
      title: input.title ?? a.title,
      channelId: input.channelId,
      threadId: input.threadId,
      doc,
      note: input.note,
      assetsFrom: a.id,
      sharing: input.sharing,
    });
  } finally {
    doc.destroy();
  }
}

/**
 * Renames a live file from its page (ADR 0196 §9): the title only, never its document, so no version is written.
 * Whoever may change the file may rename it; a file read-only now (in the trash, its workspace closing) can't be.
 */
export async function renameLiveFile(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  fileId: string,
  title: string,
): Promise<ArtifactView> {
  const access = await requireLiveFile(deps, actor, orgId, fileId, { write: true });
  const name = title.trim().slice(0, ARTIFACT_LIMITS.titleChars);
  if (!name) throw new ValidationError("title is required");
  const was = access.artifact;
  if (name === was.title) return view(was, editableKind(was.kind));
  const author = authorOf(actor);
  const row = await deps.db.transaction(async (tx) => {
    const [saved] = await tx
      .update(artifacts)
      .set({ title: name, updatedByType: author.type, updatedById: author.id, updatedAt: new Date() })
      .where(and(eq(artifacts.id, fileId), eq(artifacts.orgId, orgId), isNull(artifacts.deletedAt)))
      .returning();
    if (!saved) throw new NotFoundError("Artifact not found", "artifact.not_found");
    await enqueueIndex(tx, { orgId, kind: "file", sourceId: fileId });
    await recordAudit(tx, {
      orgId,
      actor: author,
      action: "artifact.renamed",
      target: { type: "artifact", id: fileId },
      details: { from: was.title, to: name },
    });
    return saved;
  });
  const artifact = view(row, editableKind(row.kind));
  if (row.channelId) {
    await publishChannelEvent(deps.pubsub, { type: "artifact.updated", channelId: row.channelId, artifact });
  }
  if (row.inDrive) await publishListChanged(deps.pubsub, orgId, "artifacts");
  return artifact;
}

/**
 * Duplicate, from a live file's page: a copy at its head with its pictures, beside it (the same conversation and
 * thread), never anywhere more people see. Someone the file was shared with who doesn't read its conversation gets
 * "not found" for that place, as when making a file there. A file of the Drive itself keeps its sharing on the copy
 * (ADR 0157, amendment 2026-11-17), whose maker is who copied it.
 */
export async function duplicateLiveFile(
  deps: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  fileId: string,
  input: { title?: string } = {},
): Promise<ArtifactView> {
  const access = await requireLiveFile(deps, actor, orgId, fileId);
  const a = access.artifact;
  if (a.deletedAt) throw new ConflictError("This file is in the trash: restore it to copy it", "live.read_only");
  return copyLiveArtifact(deps, actor, orgId, a, access.kind, {
    title: input.title?.trim() || a.title,
    channelId: a.channelId,
    threadId: a.threadId,
    sharing: a.channelId ? undefined : sharingOf(a),
  });
}

/**
 * A live file's row after its document changed (compaction, ADR 0196 §4): its search text, and when and by whom it
 * was last changed, for the Drive's order and "last edited by". The time moves at most once a minute: each move has
 * every viewer of its conversation fetch the file again.
 */
export async function touchLiveArtifact(
  deps: ArtifactDeps,
  orgId: string,
  fileId: string,
  input: { excerpt: string; editedAt: Date | null; by: ArtifactAuthor | null; now: Date },
) {
  const a = await loadArtifact(deps.db, orgId, fileId);
  if (!a) return;
  const edited = input.editedAt;
  const bump = edited !== null && edited > a.updatedAt && input.now.getTime() - a.updatedAt.getTime() >= 60_000;
  const retext = input.excerpt !== a.excerpt;
  if (!bump && !retext) return;
  const row = await deps.db.transaction(async (tx) => {
    const [saved] = await tx
      .update(artifacts)
      .set({
        excerpt: input.excerpt,
        ...(bump ? { updatedAt: edited } : {}),
        ...(bump && input.by ? { updatedByType: input.by.type, updatedById: input.by.id } : {}),
      })
      .where(and(eq(artifacts.id, a.id), isNull(artifacts.deletedAt)))
      .returning();
    if (saved && retext) await enqueueIndex(tx, { orgId, kind: "file", sourceId: a.id });
    return saved;
  });
  if (!row || !bump) return;
  const artifact = view(row, editableKind(row.kind));
  if (row.channelId) {
    await publishChannelEvent(deps.pubsub, { type: "artifact.updated", channelId: row.channelId, artifact });
  }
  if (row.inDrive) await publishListChanged(deps.pubsub, orgId, "artifacts");
}

/**
 * A live file's preview was drawn again (ADR 0196 §7): the conversation it lives in hears `artifact.updated`, so the
 * cards there read the file again and draw what it holds now. Its "last edited" stays `touchLiveArtifact`'s.
 */
export async function announceLivePreview(deps: ArtifactDeps, orgId: string, fileId: string) {
  const row = await loadArtifact(deps.db, orgId, fileId);
  if (!row?.channelId) return;
  await publishChannelEvent(deps.pubsub, {
    type: "artifact.updated",
    channelId: row.channelId,
    artifact: view(row, editableKind(row.kind)),
  });
}

/**
 * After a message in a file's conversation (ADR 0199, 0208): the conversation the file was posted in hears
 * `artifact.updated`, so its card there reads the file again and the line under it ("2 comments on the image") counts
 * the new one, for everyone looking at that conversation.
 */
export async function announceFileConversation(
  deps: Pick<ArtifactDeps, "db" | "pubsub">,
  orgId: string,
  messageId: string,
) {
  const [message] = await deps.db
    .select({ channelId: schema.messages.channelId })
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, orgId), eq(schema.messages.id, messageId)));
  if (!message) return;
  const [row] = await deps.db
    .select()
    .from(artifacts)
    .where(
      and(
        eq(artifacts.orgId, orgId),
        eq(artifacts.conversationChannelId, message.channelId),
        isNull(artifacts.deletedAt),
      ),
    );
  if (!row?.channelId) return;
  await publishChannelEvent(deps.pubsub, {
    type: "artifact.updated",
    channelId: row.channelId,
    artifact: view(row, editableKind(row.kind)),
  });
}

/** What a live file keeps on this server's storage besides its versions: its pictures there and its document. */
async function liveKeptBytes(db: Database, fileId: string) {
  const [[assets], [doc]] = await Promise.all([
    db
      .select({ bytes: sql<string>`coalesce(sum(${schema.liveAssets.size}), 0)` })
      .from(schema.liveAssets)
      .where(and(eq(schema.liveAssets.artifactId, fileId), isNull(schema.liveAssets.storageConfigId))),
    db
      .select({ bytes: schema.liveDocs.stateBytes })
      .from(schema.liveDocs)
      .where(eq(schema.liveDocs.artifactId, fileId)),
  ]);
  return Number(assets?.bytes ?? 0) + (doc?.bytes ?? 0);
}

/** Removes a live file's document, its changes, its picture requests and its pictures (blobs first); the row stays. */
async function dropLiveContent(deps: ArtifactDeps, orgId: string, fileId: string) {
  const assets = await deps.db
    .select({ storageConfigId: schema.liveAssets.storageConfigId, blobKey: schema.liveAssets.blobKey })
    .from(schema.liveAssets)
    .where(eq(schema.liveAssets.artifactId, fileId));
  for (const asset of assets) {
    const store = await deps.blobs.forConfig(orgId, asset.storageConfigId).catch(() => null);
    await store?.delete(asset.blobKey).catch(() => undefined);
  }
  await deps.db.transaction(async (tx) => {
    await tx.delete(schema.liveAssets).where(eq(schema.liveAssets.artifactId, fileId));
    await tx.delete(schema.liveImageRequests).where(eq(schema.liveImageRequests.artifactId, fileId));
    await tx.delete(schema.liveDocUpdates).where(eq(schema.liveDocUpdates.artifactId, fileId));
    await tx.delete(schema.liveDocs).where(eq(schema.liveDocs.artifactId, fileId));
  });
}

/**
 * Search: title and excerpt, visible like the channel it came from (shared with people too: its conversation and its
 * agents keep finding it); shared with the workspace, the whole org. A file of the Drive itself not shared with
 * everyone takes its own id as its scope, which no conversation is (ADR 0157, amendment 2026-11-17). Who it's shared
 * with, and a Drive file's maker and administrators, find it by its own id (`visibleFileScopes`), which only
 * `searchForUser` passes.
 */
registerDocumentBuilder("file", async (db, orgId, id) => {
  const [a] = await db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.id, id), eq(artifacts.orgId, orgId)));
  if (!a || a.deletedAt) return null;
  // A block or a poll a run showed in a confidential thread (ADR 0190): what its agent typed stays in that thread.
  if (a.threadId && (await threadIsConfidential(db, orgId, a.threadId))) return null;
  return {
    orgId,
    kind: "file",
    sourceId: a.id,
    channelIds: a.share === "everyone" ? [] : [a.channelId ?? a.id],
    title: a.title,
    body: a.excerpt,
    createdAt: a.createdAt,
  };
});
