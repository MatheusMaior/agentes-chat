import { codingToolBaseName } from "@agenteschat/providers/coding";
import type { TFunction } from "i18next";
import type { Approval, ApprovalCoverView, ApprovalRule, CardDelegate } from "../api/types";
import type { AgentOwnerLike } from "./agent-owner";
import {
  aheadPhase,
  approvalAction,
  driveTrash,
  emailTitleWords,
  innerTool,
  ownToolName,
  planAskOf,
  sqlReadsTarget,
} from "./approval-kind";
import { humanize } from "./custom-tools";
import { formatShortDate, formatTime, isUuid, lowerFirst, relativeDay } from "./format";
import { agentGrammar } from "./grammar";
import { sentLine, sentText } from "./text";
import { catalogLabel, labelIsName, toolKey } from "./tool-labels";
import { firstVerb, nameWords, partsOf, toolName } from "./tool-review";

/**
 * An approval in the person's words, the same on the web and the phone: its title, what the agent wants
 * to do ("Ada quer ver stack trace do evento"), whether it only looks, and its values as label and value.
 */

type Tt = (key: string, options?: Record<string, unknown>) => string;

/** The git tool whose grants "Aprovar sempre" keeps by target (`owner/repo:branch`, engine `git/branches.ts`). */
const BRANCH_PUSH = "request_branch_push";

/**
 * A git tool of ours by its plain name, whatever the host it is on: GitHub's are plain (`delete_branches`), another
 * host's carry it first (`gitlab_delete_branches`; engine `git/hosts/refs.ts` `gitToolName`).
 */
const plainGitTool = (tool: string) =>
  tool.replace(/^(?:gitlab|bitbucket|gitserver)_(?=delete_branches$|request_branch_push$)/, "");

/** Asking to push to someone else's branch, on any git host. */
export const isBranchPush = (tool: string) => plainGitTool(tool) === BRANCH_PUSH;

/** The app's own tools whose approval title it says in the person's language (`approval.titles.*`). */
const OWN_TITLES = new Set([
  "run_code",
  "upload_file",
  "run_skill_script",
  "post_message",
  "request_permission",
  "delete_branches",
  BRANCH_PUSH,
  "vault_make_password",
]);

/** GitHub's actions whose server title says what they touch (engine `connectors/catalog.ts`), by their own name. */
const GITHUB_TITLES = new Set([
  "merge_pull_request",
  "pull_request_review_write",
  "actions_run_trigger",
  "delete_repository",
]);

/** What `request_approval` was asked for (mission tools): `approval.titles.request_approval.*`. */
const ASKED_ACTIONS = new Set(["merge", "deploy", "rollback"]);

const say = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");

/**
 * The approval's title, in the person's language: the app's own tools, email ("Salvar um rascunho de resposta
 * para…"), a connector tool that runs another by name ("Ver stack trace do evento", not "Sentry: Execute sentry
 * tool"), GitHub's sensitive actions, what a mission asks by name and what the agent itself asks to be approved (its
 * summary), then the action or the tool in words. The server's title stays only for a tool whose name holds no verb:
 * there it is the one name the tool has. A title that would say only the asking ("Approve", "Publish") never shows: the
 * request's own words say what will happen instead (`carriedTitle`).
 */
export function approvalTitle(t: TFunction, approval: TitledApproval): string {
  const title = wordedTitle(t, approval) ?? approval.title;
  return sentLine(namesAction(t, title) ? title : (carriedTitle(t, approval, true) ?? title));
}

/**
 * The same title as it goes on from a lead ("Needs your OK: merge PR #42"): our own words start in lower case. The
 * agent's and the server's stay as they were written, where the first word may be a name.
 */
export function approvalAsked(t: TFunction, approval: TitledApproval, locale: string): string {
  const title = approvalTitle(t, approval);
  const ours = asksInItsWords(approval) ? null : wordedTitle(t, approval);
  return ours !== null && sentLine(ours) === title ? lowerFirst(title, locale) : title;
}

/** An agent's own request (ADR 0126) names no target: its title is the summary the agent wrote. */
const asksInItsWords = ({ tool, params }: TitledApproval) => tool === "request_approval" && !say(params?.target).trim();

/** The longest title a request's own words make (its details, its why): a card's two lines at most. */
const CARRIED_MAX = 80;

/** One line of `text`, cut on a word to `max` characters ("Apply a 15% coupon to the annual…"). */
function oneLine(text: string, max = CARRIED_MAX): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const space = line.lastIndexOf(" ", max - 1);
  return `${line.slice(0, space > max / 2 ? space : max - 1).replace(/[\s,;:.]+$/, "")}…`;
}

/** `text`'s first sentence, on one line: what a paragraph leads with. */
const firstSentence = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  const end = line.search(/[.!?:;](\s|$)/);
  return oneLine(end > 0 ? line.slice(0, end) : line);
};

/**
 * Whether a title says what will happen, not only that something is asked: empty, a mission's or the agent's request
 * with no target ("Approve"), a publication with no object ("Publish") or the server's own bare "Approve" don't.
 */
function namesAction(t: TFunction, title: string): boolean {
  const plain = (s: string) =>
    s
      .replace(/[\s.:…!]+/g, " ")
      .trim()
      .toLocaleLowerCase();
  const said = plain(title);
  if (!said) return false;
  const tt = t as unknown as Tt;
  const bare = [tt("approval.titles.request_approval.other", { target: "" }), tt("approval.titles.action.publish")];
  return ![...bare, "Approve"].some((word) => plain(word) === said);
}

/**
 * A title from what the request carries, for one whose own names no action: an agent's request (`request_approval`), by
 * what it will do once approved (the details it gave); any other tool, by its name in words. Then, where a title may be
 * the agent's reason (`why`), the first sentence of it.
 */
function carriedTitle(t: TFunction, approval: TitledApproval, why: boolean): string | null {
  if (approval.tool === "request_approval") {
    // The agent's own words (ADR 0126's `details`, a mission's `detail`). Another tool's `details` is one of its
    // inputs (a ticket's text, a row's error), never what it does.
    const p = approval.params ?? {};
    const details = firstSentence(say(p.details) || say(p.detail));
    if (details && namesAction(t, details)) return details;
  } else {
    const own = ownToolName(approval);
    const parts = partsOf(own);
    const words = catalogLabel(t, own) ?? (parts.verb ? toolName(t, parts, own) : null);
    if (words && namesAction(t, words)) return words;
  }
  const reason = why ? firstSentence(approval.why ?? "") : "";
  return reason || null;
}

/** A pull request's or an issue's number, as GitHub's tools name it: the tool's own input before any other. */
const numberOf = (p: Record<string, unknown>, own: string) => {
  const pull = p.pullNumber ?? p.pull_number;
  const issue = p.issue_number ?? p.issueNumber;
  return (own.includes("issue") ? (issue ?? pull) : (pull ?? issue)) ?? p.number ?? null;
};

/** A title the person typed, short enough for a card's line. */
const quoted = (v: unknown) => {
  const text = say(v).replace(/\s+/g, " ").trim();
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
};

/**
 * GitHub's writes on a pull request or an issue said with what they change, from the values they run with: a
 * description ("Update the description of PR #1719"), a title, closing or reopening; a comment, a new issue or pull
 * request by its title. Null for any other tool, or when the values don't say enough.
 */
function githubObjectTitle(t: TFunction, own: string, p: Record<string, unknown>): string | null {
  const number = say(numberOf(p, own));
  const tt = t as unknown as Tt;
  const edit = own === "update_pull_request" ? "pull" : own === "update_issue" ? "issue" : null;
  if (edit && number) {
    const state = say(p.state).toLowerCase();
    const changes = ["title", "body", "state", "base", "labels", "assignees", "draft", "milestone"].filter(
      (k) => p[k] !== undefined && p[k] !== null,
    );
    const what =
      state === "closed"
        ? "close"
        : state === "open"
          ? "reopen"
          : changes.length === 1 && changes[0] === "body"
            ? "body"
            : changes.length === 1 && changes[0] === "title"
              ? "title"
              : "other";
    return tt(`approval.titles.github.${edit}.${what}`, { number });
  }
  if ((own === "add_issue_comment" || own === "create_issue_comment") && number)
    return tt("approval.titles.github.comment", { number });
  if (own === "create_issue" && say(p.title))
    return tt("approval.titles.github.createIssue", { title: quoted(p.title) });
  if (own === "create_pull_request" && say(p.title))
    return tt("approval.titles.github.createPull", { title: quoted(p.title) });
  return null;
}

type TitledApproval = Pick<Approval, "tool" | "title" | "params" | "email"> &
  Partial<Pick<Approval, "connector" | "scope" | "why" | "origin" | "detail">>;

/**
 * The file a connected Google Drive's call replaces, trashes or restores, by the name the server read when it asked:
 * the detail's first line, a folder's with "/" at its end; on a replace the second line is the file that goes in
 * (`source`). A name that couldn't be read is empty (engine `connectors/mcp.ts` `cardDetail`). Null for any other call,
 * and where none could be read: the detail then starts with the tool's own name (`trash_file · …`).
 */
function driveFileOf(a: Partial<Pick<Approval, "tool" | "connector" | "detail">>) {
  const action = a.connector ? /(?:^|_)(upload_update_file|trash_file|untrash_file)$/.exec(a.tool ?? "")?.[1] : null;
  const [line = "", next = "", ...rest] = (a.detail ?? "").split("\n");
  const replaces = action === "upload_update_file";
  if (!action || line.startsWith(`${action} · `) || (replaces ? rest.length === 0 : !next)) return null;
  return { action, name: line.replace(/\/$/, ""), folder: line.endsWith("/"), source: replaces ? next : "" };
}

/** Instagram's steps that hold a post, by their own name (engine `ComposioWay.posts`), and their arguments of files. */
const POST_STEPS = new Set(["post_ig_user_media", "create_carousel_container"]);
const POST_MEDIA = /^(?:child_)?(?:image|video|cover)_(?:url|file)s?$/;
/** Their arguments that say nothing to who decides (engine `asked-to-do.ts` `QUIET_ARGS`): the technical details keep them. */
const POST_QUIET = new Set([
  "ig_user_id",
  "thumb_offset",
  "share_to_feed",
  "is_ai_generated",
  "is_carousel_item",
  "graph_api_version",
]);

/**
 * A post waiting for its yes, from a server that takes its files by their id (`ASKED_MEANS_APPROVED`): their names,
 * which it writes on the detail's first line (engine `connectors/mcp.ts` `cardDetail`), "" with none. Null for any
 * other call.
 */
export function postOf(
  a: Partial<Pick<Approval, "tool" | "title" | "connector" | "detail">>,
): { files: string } | null {
  const own = a.connector ? ownToolName({ ...a, tool: a.tool ?? "" }) : "";
  if (!POST_STEPS.has(own)) return null;
  const [line = "", ...rest] = (a.detail ?? "").split("\n");
  return rest.length === 0 || line.startsWith(`${own} · `) ? null : { files: sentLine(line) };
}

/** The names of the files a post waiting for its yes makes public, on one line; "" for any other request. */
export const approvalPostFiles = (a: Parameters<typeof postOf>[0]) => postOf(a)?.files ?? "";

/** The longest each name in a title of two: both, and the words between them, fit what a push keeps of a title. */
const NAME_OF_TWO_MAX = 50;

/** "Replace Price list.xlsx with prices-october.xlsx", "Move the folder Drafts to the trash". */
function driveFileTitle(t: TFunction, file: NonNullable<ReturnType<typeof driveFileOf>>): string {
  if (file.source) {
    const source = oneLine(file.source, NAME_OF_TWO_MAX);
    const target = oneLine(file.name, NAME_OF_TWO_MAX);
    return target
      ? t("approval.titles.replaceNamedWith", { target, source })
      : t("approval.titles.replaceWith", { source });
  }
  const target = oneLine(file.name);
  if (file.action === "upload_update_file") return t("approval.titles.replaceNamed", { target });
  if (file.action === "untrash_file") return t("approval.titles.restoreNamed", { target });
  return t(file.folder ? "approval.titles.trashFolderNamed" : "approval.titles.trashNamed", { target });
}

/** The strings of a list value (`artifact_ids`, `folders`). */
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * A move to the Drive's trash or out of it (`driveTrash`), by what it takes: "Mover 2 arquivos para a lixeira do
 * Drive", "Mover a pasta Rascunhos para a lixeira do Drive"; files and folders together are counted as items.
 */
function trashTitle(t: TFunction, approval: TitledApproval): string {
  const tt = t as unknown as Tt;
  const files = strings(approval.params?.artifact_ids).length;
  if (approval.tool === "restore_files") return tt("approval.titles.restore_files", { count: files });
  const folders = strings(approval.params?.folders);
  if (folders.length === 0) return tt("approval.titles.delete_files", { count: files });
  if (folders.length === 1 && files === 0) return tt("approval.titles.delete_folder", { folder: quoted(folders[0]) });
  return tt("approval.titles.delete_items", { count: files + folders.length });
}

function wordedTitle(t: TFunction, approval: TitledApproval): string | null {
  if (approval.email) {
    const words = emailTitleWords(approval.email);
    const label = (t as unknown as Tt)(words.key, words.values);
    const files = approval.email.files ?? [];
    // Every one, whatever the length: where nothing else names them, a yes rests on this line.
    return files.length > 0
      ? t("approval.valueLine", { label, value: files.map((file) => file.name).join(", ") })
      : label;
  }
  if (driveTrash(approval)) return trashTitle(t, approval);
  const plan = planAskOf(approval);
  const routine = approval.origin?.kind === "routine" ? approval.origin.routineName : "";
  if (plan)
    return routine
      ? t("approval.titles.answer_with_plan_routine", {
          routine,
          person: plan.personName,
          owner: plan.ownerName,
          defaultValue: approval.title,
        })
      : t("approval.titles.answer_with_plan", {
          person: plan.personName,
          owner: plan.ownerName,
          defaultValue: approval.title,
        });
  const inner = innerTool(approval);
  if (inner) return toolName(t, doneParts(inner, false) ?? AS_WRITTEN, inner);
  const p = approval.params ?? {};
  // A command that takes a certificate (engine `certificateTitle`): among its `keys`, only that title says which is one.
  const certificate = approval.tool === "run_code" ? /^Use the certificate (.+)$/.exec(approval.title)?.[1] : null;
  if (certificate) return t("approval.titles.certificate", { name: certificate });
  if (codingToolBaseName(approval.tool) === "import_coding_project")
    return p.repository ? t("approval.titles.clone_coding_project") : t("toolNames.label.import_coding_project");
  if (OWN_TITLES.has(plainGitTool(approval.tool)))
    return t(`approval.titles.${plainGitTool(approval.tool)}`, {
      language: say(p.language),
      path: say(p.path),
      skill: say(p.skill),
      channel: say(p.channel).replace(/^#/, ""),
      permission: permissionLabel(t, say(p.permission), approval.title),
      repo: say(p.repo),
      branch: say(p.branch),
      ...(Array.isArray(p.branches) ? { count: p.branches.length } : {}),
      defaultValue: approval.title,
    });
  if (approval.tool === "request_approval") {
    // A mission's request names its action and its target (`mission-tools.ts`): "Merge PR #42".
    const target = say(p.target).trim();
    if (target) {
      const action = ASKED_ACTIONS.has(say(p.action)) ? say(p.action) : "other";
      return t(`approval.titles.request_approval.${action}`, { target, defaultValue: approval.title });
    }
    // The agent's own request (`asksInItsWords`): its summary, written for the approvers in their language, says what
    // is asked ("Approve {{target}}" with no target read only "Approve").
    return oneLine(say(p.summary)) || null;
  }
  const own = ownToolName(approval);
  if (GITHUB_TITLES.has(own) && p.owner && p.repo)
    return t(`approval.titles.github.${own}`, {
      number: say(numberOf(p, own)),
      method: say(p.method),
      repo: `${say(p.owner)}/${say(p.repo)}`,
      defaultValue: approval.title,
    });
  const github = githubObjectTitle(t, own, p);
  if (github) return github;
  const file = driveFileOf(approval);
  if (file) return driveFileTitle(t, file);
  if (postOf(approval)) return t("approval.titles.postInstagram");
  // A database's question: the server's title is the connection's name after "Query".
  if (isPgQuery(approval)) return t("approval.titles.pg_query", { target: approval.title.replace(/^Query /, "") });
  // Composio's executor: the server's title lists the actions it would run ("Slack: SLACK_SEND_MESSAGE, …").
  const said = approval.title.slice(approval.title.indexOf(": ") + 2);
  if (/^[A-Z0-9_]+(, [A-Z0-9_]+)*$/.test(said))
    return said
      .split(", ")
      .map((slug) => actionName(t, slug))
      .join(", ");
  const parts = doneParts(own, READ_SCOPE.test(approval.scope ?? ""));
  // The action is guessed from any word of the tool's own name (never its connection's: Dropbox drops nothing, Resend
  // sends nothing): a read that names one ("list_merge_requests") is still a read.
  const action = approvalAction({ tool: own, scope: approval.scope ?? "" });
  if (action !== "other" && parts && !looks(parts.verb)) {
    // A deletion names what goes when the call carries it plainly, so the approver knows what they let go. Never by a
    // value called `name`, which may be another tool's (`innerTool`).
    const target = action === "delete" ? oneLine(say(p.key ?? p.path ?? p.title)) : "";
    return target ? t("approval.titles.deleteNamed", { target }) : t(`approval.titles.action.${action}`);
  }
  // A custom server's tool someone named on its review keeps that name (the server's title says it after the colon).
  const named = approval.title.includes(": ") ? said : "";
  if (approval.connector?.startsWith("custom") && named && !labelIsName(named, own)) return null;
  // A common tool by the catalog's words, a verb in its name or not ("Gerar imagem", not "Higgsfield: Generate image").
  return catalogLabel(t, own) ?? (!parts || parts.verb ? toolName(t, parts ?? AS_WRITTEN, own) : null);
}

/**
 * A request card's kind line: what's waiting on this person says so, anyone else reads it in words with no "you"
 * (`ask.kindOther`, where the kind's own words have one).
 */
export const askKindWords = (t: TFunction, kind: string, mine: boolean) =>
  (t as unknown as (keys: string[]) => string)(
    mine ? [`ask.kind.${kind}`] : [`ask.kindOther.${kind}`, `ask.kind.${kind}`],
  );

/** What a card with no why of its own leads with, as the agent asking: of this person only when it waits on them. */
export const approvalAskLine = (t: TFunction, mine: boolean, count?: number) =>
  count === undefined
    ? t(mine ? "approval.askPlain" : "approval.askPlainOther")
    : t(mine ? "approval.askMany" : "approval.askManyOther", { count });

/**
 * A digest's first line (ADR 0177 §4): how many approvals wait, then how many are routine and how many are to read
 * one by one. Nothing once none waits.
 */
export function digestLine(t: TFunction, counts: { waiting: number; routine: number; careful: number }): string {
  const tt = t as unknown as Tt;
  if (counts.waiting === 0) return "";
  const waiting = tt("rightHand.digest.waiting", { count: counts.waiting });
  if (counts.routine === 0) return waiting;
  const split =
    counts.careful === 0
      ? tt("rightHand.digest.allRoutine")
      : tt("rightHand.digest.split", { routine: counts.routine, careful: counts.careful });
  return tt("common.joinSentences", { a: waiting, b: split });
}

/** What `request_permission` asks to turn on: a built-in scope in the person's language, a connector by its name. */
function permissionLabel(t: TFunction, permission: string, title: string) {
  const fromServer = title.replace(/^Turn on: /, "");
  if (!permission || permission.startsWith("connector:")) return fromServer;
  // The person's own browser, by the name the server quoted (`Your own browser "Work"`).
  if (permission.startsWith("personal-browser:"))
    return t("approval.personalBrowser", { name: /"(.*)"$/.exec(fromServer)?.[1] ?? "Chrome" });
  return (t as unknown as Tt)(`scopes.${permission.replace(/[^a-zA-Z0-9]/g, "_")}.label`, { defaultValue: fromServer });
}

/** Verbs that only look (the backend classifies connector tools by the same words). */
const READ_VERBS = new Set([
  "get",
  "list",
  "search",
  "read",
  "describe",
  "query",
  "check",
  "estimate",
  "fetch",
  "find",
  "view",
  "show",
  "count",
  "preview",
  "lookup",
]);
const looks = (verb: string | null) => verb !== null && READ_VERBS.has(verb);

/** A scope that only reads: a server's by address (`custom:…:read`), a catalog connector's (`github:issues.read`). */
const READ_SCOPE = /[:.]read$/;

/** A question to one of the workspace's databases (`pg_<slug>_query`), never a connected server's tool named like it. */
const isPgQuery = (a: Pick<Approval, "tool"> & Partial<Pick<Approval, "connector">>) =>
  !a.connector && /^pg_[a-z0-9_]+_query$/.test(a.tool);

/** A name said in its own order, no word of it read as the verb. */
const AS_WRITTEN = { verb: null, words: [] };

/** Reading verbs that never name a thing, as "list", "view", "read" or "search" may. */
const ONLY_READS = new Set(["get", "fetch", "find", "describe"]);

/**
 * `partsOf` for a call that asks: a name whose reading word comes after another verb ("delete_list",
 * "bulk_update_view") does what its first verb says. Null when that word may as well be the thing the call changes
 * ("wipe_list", "mark_as_read") and its scope doesn't say it reads (`reads`): the name stays as written.
 */
function doneParts(own: string, reads: boolean): Pick<ReturnType<typeof partsOf>, "verb" | "words"> | null {
  const parts = partsOf(own);
  if (!parts.verb || !looks(parts.verb)) return parts;
  const all = nameWords(own);
  if (looks(all[0] ?? null)) return partsOf(own, null, true);
  const verb = firstVerb(own);
  if (looks(verb)) return reads || ONLY_READS.has(parts.verb) ? parts : null;
  return { verb, words: all.filter((_, i) => i !== all.indexOf(verb ?? "")) };
}

/** A tool's own name says it only looks: the verb it is read by does, and it does nothing more ("get_or_create"). */
const readsByName = (own: string) =>
  looks(doneParts(own, false)?.verb ?? null) && !nameWords(own).some((w) => w === "and" || w === "or");

/**
 * What it will do, said after "Ada quer …": the title's own words (`approvalTitle`) with a lower-case start, never the
 * server's English: a tool with no verb in its name goes by that name. Only where the title would say just the asking
 * (as `approvalTitle` tells it), what the request carries, never its reason (which doesn't follow "wants to").
 */
export function approvalDoing(
  t: TFunction,
  approval: Pick<Approval, "tool" | "title" | "params" | "connector" | "scope" | "email"> &
    Partial<Pick<Approval, "why">>,
  locale: string,
) {
  const worded = wordedTitle(t, approval);
  const carried = namesAction(t, worded ?? approval.title) ? null : carriedTitle(t, approval, false);
  // "Ver …" → "ver …"; an acronym ("PR #42") stays.
  return lowerFirst(sentLine(carried ?? worded ?? toolName(t, partsOf(approval.tool), approval.tool)), locale);
}

/** It only looks: asked under a read scope, or by its tool's name (`readsByName`). */
export function approvalReadsOnly(
  approval: Pick<Approval, "tool" | "scope" | "params" | "connector"> & Partial<Pick<Approval, "title">>,
) {
  if (READ_SCOPE.test(approval.scope) || isPgQuery(approval)) return true;
  const inner = innerTool(approval);
  if (inner) return readsByName(inner);
  // A connection renamed since: its tools still start with its old name, which says nothing about what they do.
  const own = ownToolName(approval);
  return !(approval.connector && own === approval.tool) && readsByName(own);
}

/** Where a connector's send or reply call carries the message's text. */
const BODY_KEYS = ["text", "body", "html", "message", "content"] as const;
const LETTER_VERB = /(^|_)(send|reply|forward|draft)(_|$)/i;

/**
 * A connector's call that sends or answers a message (an email through a mail service): its subject and text, so its
 * card reads as the message, not as its ids. `reply`: it answers a message, whose sender it goes to. Null for any
 * other call, and for the built-in mailboxes' (`email`).
 */
export function approvalLetter(
  approval: Pick<Approval, "params" | "connector" | "email"> & Partial<Pick<Approval, "tool">>,
): { subject: string; body: string; to: string; reply: boolean } | null {
  if (approval.email || !approval.connector) return null;
  const ran = innerTool(approval);
  const name = ran ?? approval.tool ?? "";
  if (!LETTER_VERB.test(name)) return null;
  const inner = ran ? approval.params?.arguments : null;
  const params = (inner && typeof inner === "object" && !Array.isArray(inner) ? inner : approval.params) as Record<
    string,
    unknown
  >;
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const key = BODY_KEYS.find((k) => text(params[k]));
  if (!key) return null;
  const body = key === "html" ? text(params[key]).replace(/<[^>]+>/g, " ") : text(params[key]);
  const to = Array.isArray(params.to) ? params.to.filter((v) => typeof v === "string").join(", ") : text(params.to);
  return {
    subject: sentLine(text(params.subject)),
    body: sentText(body.replace(/[ \t]+/g, " ").trim()),
    to: sentLine(to),
    reply: /reply/i.test(name),
  };
}

/** The values a connector's message (`approvalLetter`) already shows, for its exact rows to leave out. */
export function approvalLetterKeys(
  approval: Pick<Approval, "params" | "connector" | "email"> & Partial<Pick<Approval, "tool">>,
): string[] {
  return approvalLetter(approval) && !innerTool(approval) ? ["to", "subject", ...BODY_KEYS] : [];
}

/** Who a connector's message goes to, in words: its addresses, or the sender of the message it answers. */
export const approvalLetterTo = (t: TFunction, letter: NonNullable<ReturnType<typeof approvalLetter>>) =>
  letter.to ? t("approval.email.toList", { to: letter.to }) : letter.reply ? t("approval.email.toSender") : "";

/**
 * What an agent's own request (`request_approval`, ADR 0126) will do once approved, in its words: its `details` (a
 * mission's `detail`). Its card says it as the request itself, under the agent's why, never as a tool's values. Null
 * for any other tool, and when it said nothing more.
 */
export function ownRequestWords(approval: Pick<Approval, "tool" | "params">): string | null {
  if (approval.tool !== "request_approval") return null;
  const p = approval.params ?? {};
  return sentText((say(p.details) || say(p.detail)).trim()) || null;
}

/**
 * Its values in words, label and value ("Issue id", "ACME-177"), one level into objects: a value inside one says
 * which ("Filter › Status"), except a run-by-name call's `arguments`, which are the values of the tool it runs. Lists
 * keep them short (`long: false`, at most `max`): without ids (a UUID says nothing to a person) and,
 * for a message (`approvalLetter`), without its subject, recipients and text, which its card shows as the message. The details
 * (`long`) show every one, whole: what is deeper as it is sent (JSON), and one sent empty (`""`, null, an empty list),
 * which may erase something, as an empty text.
 */
export const approvalValues = (approval: ValuedApproval, options: ValueOptions = {}): [string, string][] =>
  readValues(approval, options).values;

/** An id alone, as tools take one: a Drive file's may come after "file" and end with the format it goes as. */
const isBareId = (text: string) => isUuid(text.replace(/^file /i, "").replace(/\.\w+$/, ""));

type ValuedApproval = Pick<Approval, "params" | "connector" | "email"> &
  Partial<Pick<Approval, "tool" | "title" | "scope" | "detail">>;
interface ValueOptions {
  max?: number;
  long?: boolean;
  /** What a post's files are called, in the reader's language (default "Files"). */
  files?: string;
  /** Numbers in the locale's format ("97.000"); grouped from five digits, so a year or an id stays as is. */
  locale?: string;
}

/**
 * `approvalValues`, and whether its long form says every value the call holds in words (`whole`): a list that holds
 * objects and anything deeper than one level into an object are only there as JSON.
 */
function readValues(
  approval: ValuedApproval,
  { max = Number.POSITIVE_INFINITY, long = false, files = "Files", locale }: ValueOptions,
): { values: [string, string][]; whole: boolean } {
  // Grouped from five digits by hand: Hermes reads `useGrouping` as a boolean, so "min2" would group a year.
  const formatNumber = locale
    ? (v: number) =>
        new Intl.NumberFormat(locale, { maximumFractionDigits: 4, useGrouping: Math.abs(v) >= 10000 }).format(v)
    : null;
  // An email is said by its sentence and its letter; its fields aren't values.
  if (approval.email) return { values: [], whole: true };
  // The public link's reviewed name, count, duration and replacement warning sit on the card.
  // Only the technical disclosure needs the internal ids and the digest.
  if (approval.tool === "request_public_link") return { values: [], whole: false };
  // An agent's own request (ADR 0126) is no tool's action: its title (`summary`) and its words (`ownRequestWords`) say
  // all it holds, never as a tool's values with their keys for labels.
  if (approval.tool === "request_approval") return { values: [], whole: true };
  const ran = innerTool(approval);
  const letter = !long && approvalLetter(approval);
  // The Drive's trash names its files by the titles the server read when the call asked, never by their ids.
  const titles = driveTrash(approval) ? sentLine(approval.detail ?? "") : "";
  const file = driveFileOf(approval);
  const post = postOf(approval);
  // The title cuts a long name: the details say it whole.
  const out: [string, string][] = long && file?.name ? [[sentLine(humanize("file")), sentLine(file.name)]] : [];
  if (post?.files) out.push([files, post.files]);
  let whole = true;
  const plain = (v: unknown) => typeof v === "string" || typeof v === "number" || typeof v === "boolean";
  const walk = (obj: Record<string, unknown>, top: boolean, inside = "") => {
    for (const [k, v] of Object.entries(obj)) {
      if (top && ran && k === "name" && !long) continue;
      if (top && titles && k === "artifact_ids") {
        out.push([sentLine(humanize("files")), long || titles.length <= 60 ? titles : `${titles.slice(0, 59)}…`]);
        continue;
      }
      if (top && post?.files && POST_MEDIA.test(k)) continue;
      // Where it goes is worth a line only when it isn't the feed, which the title already means.
      if (top && post && (POST_QUIET.has(k) || (k === "media_type" && v !== "STORIES"))) {
        whole = false;
        continue;
      }
      const label = inside + sentLine(humanize(k));
      // The file that goes in, by its name: on a card the title says it.
      if (top && file?.source && k === "file_to_upload") {
        if (long) out.push([label, sentLine(file.source)]);
        continue;
      }
      if (letter && (k === "subject" || k === "to" || (BODY_KEYS as readonly string[]).includes(k))) continue;
      if (plain(v)) {
        const text = typeof v === "number" && formatNumber ? formatNumber(v) : sentText(String(v).trim());
        if (long || (text && text.length <= 60 && !isBareId(text))) out.push([label, text]);
      } else if (Array.isArray(v) && v.length > 0 && v.every(plain)) {
        if (!long && v.every((item) => isBareId(String(item).trim()))) continue;
        // A list of names (the branches to delete) is one value; on a card it is cut, never left out.
        const text = sentText(v.map(String).join(", "));
        out.push([label, long || text.length <= 60 ? text : `${text.slice(0, 59)}…`]);
      } else if (top && v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0) {
        walk(v as Record<string, unknown>, false, ran && k === "arguments" ? "" : `${label} › `);
      } else {
        const filled = Boolean(v && Object.keys(v).length > 0);
        if (filled) whole = false;
        if (long) out.push([label, filled ? sentText(JSON.stringify(v)) : ""]);
      }
    }
  };
  walk(approval.params ?? {}, true);
  return { values: out.slice(0, max), whole };
}

/** Articles in an action's slug (`GITHUB_CREATE_AN_ISSUE_COMMENT`) that only make its words longer. */
const SLUG_ARTICLES = new Set(["a", "an", "the"]);

/**
 * An action a tool runs for the agent (Composio's slugs), in words: what it does, then its app as it writes its name
 * ("Comentar numa issue (GitHub)"). The slug itself is for a title on hover.
 */
export function actionName(t: TFunction, slug: string) {
  const known = toolKey(slug);
  const [first = "", ...rest] = slug.toLowerCase().split("_");
  const name = known.app ? known.key : rest.filter((w) => !SLUG_ARTICLES.has(w)).join("_");
  return name ? `${toolName(t, partsOf(name, null, true), name)} (${known.app ?? humanize(first)})` : humanize(slug);
}

/** A routine's own action that lets its commands use a Vault key (`vault:NAME`); mirrors engine `routine-keys.ts`. */
const VAULT_ACTION_PREFIX = "vault:";

/** The Vault key of a routine's own action, or null for a connected app's action. */
export const routineVaultKey = (action: string) =>
  action.startsWith(VAULT_ACTION_PREFIX) ? action.slice(VAULT_ACTION_PREFIX.length) || null : null;

/** A routine's own actions split: what it does in connected apps, and the Vault keys its commands may use. */
export const splitOwnActions = (own: readonly string[]) => ({
  apps: own.filter((a) => !routineVaultKey(a)),
  keys: own.flatMap((a) => routineVaultKey(a) ?? []),
});

/**
 * One of a routine's own actions (`Routine.ownActions`) in words: a Vault key by its name, a Composio slug (upper case)
 * by its app, else the tool's name.
 */
export const ownActionName = (t: TFunction, name: string) => {
  const key = routineVaultKey(name);
  if (key) return t("routines.vaultKeys.named", { key });
  return /^[A-Z0-9_]+$/.test(name) ? actionName(t, name) : toolName(t, partsOf(name), name);
};

/** A remembered push (`owner/repo:branch`) in words: "enviar para ana/fix em acme/app". */
function pushWords(t: TFunction, target: string) {
  // The branch comes after the last colon: a repository on another host carries one of its own (`gitlab:group/project`).
  const at = target.lastIndexOf(":");
  return t("approval.always.pushTo", { repo: target.slice(0, at), branch: target.slice(at + 1) });
}

/** A command rule's tool (no connection, its action the command's kind); mirrors engine `approval-rules.ts` `COMMAND_RULE_TOOL`. */
export const COMMAND_RULE_TOOL = "command";

/** What "Aprovar sempre" covers on a card, in words: each action the tool runs, else the tool itself. */
export function approveAlwaysWords(t: TFunction, approval: Pick<Approval, "approveAlways">) {
  const kind = approval.approveAlways;
  if (!kind) return "";
  if (kind.routineId) return kind.actions.map((name) => ownActionName(t, name)).join(", ");
  if (kind.tool === COMMAND_RULE_TOOL) return kind.actions.join(", ");
  if (isBranchPush(kind.tool)) return kind.actions.map((target) => pushWords(t, target)).join(", ");
  const tool = toolName(t, partsOf(kind.tool), kind.tool);
  if (sqlReadsTarget(kind.actions[0]) !== null) return tool;
  return kind.actions.length > 0 ? kind.actions.map((slug) => actionName(t, slug)).join(", ") : tool;
}

/**
 * "Aprovar sempre", "Aprovar sempre leituras" where only the SQL reads of one project would be covered, or "Sempre
 * nesta rotina" on a routine's card.
 */
export const approveAlwaysLabel = (t: TFunction, approval: Pick<Approval, "approveAlways">) =>
  t(
    approval.approveAlways?.routineId
      ? "approval.always.routine"
      : sqlReadsTarget(approval.approveAlways?.actions[0]) === null
        ? "approval.always.button"
        : "approval.always.reads",
  );

/** The name of the routine "Sempre nesta rotina" keeps a kind for; null on any other card. */
export function alwaysRoutineName(t: TFunction, approval: Pick<Approval, "approveAlways" | "origin">) {
  if (!approval.approveAlways?.routineId) return null;
  const origin = approval.origin;
  return (origin?.kind === "routine" && origin.routineName) || t("approval.always.thisRoutine");
}

/**
 * Exactly what approving for good covers: with any values, one branch, or only the reads of one project. Says nothing of
 * requests already waiting, which a card that only keeps the rule leaves waiting (`approveAlwaysMenuHint` adds them).
 */
export function approveAlwaysHint(
  t: TFunction,
  approval: Pick<Approval, "approveAlways"> & Partial<Pick<Approval, "origin">>,
  agentName: string,
) {
  const routine = alwaysRoutineName(t, { origin: null, ...approval });
  if (routine) return t("approval.always.noteRoutine", { routine, actions: approveAlwaysWords(t, approval) });
  const target = sqlReadsTarget(approval.approveAlways?.actions[0]);
  const key =
    target !== null
      ? target
        ? "approval.always.noteReads"
        : "approval.always.noteReadsAll"
      : isBranchPush(approval.approveAlways?.tool ?? "")
        ? "approval.always.noteTarget"
        : approval.approveAlways?.tool === COMMAND_RULE_TOOL
          ? "approval.always.noteCommand"
          : "approval.always.note";
  return t(key, { ...agentGrammar(agentName), actions: approveAlwaysWords(t, approval), target: target ?? "" });
}

/** Under "Aprovar sempre" on a request, which also approves the agent's waiting ones it covers (engine `waitingCovered`). */
export const approveAlwaysMenuHint = (
  t: TFunction,
  approval: Parameters<typeof approveAlwaysHint>[1],
  agentName: string,
) => t("approval.always.andWaiting", { note: approveAlwaysHint(t, approval, agentName) });

/** Covers its kind with any values from now on, and no narrower: what "Aprovar sempre: <request>" can say in a line. */
const coversAnyValue = (kind: Approval["approveAlways"]) =>
  !!kind &&
  !kind.routineId &&
  kind.tool !== COMMAND_RULE_TOOL &&
  !isBranchPush(kind.tool) &&
  sqlReadsTarget(kind.actions[0]) === null;

/**
 * Under "Aprovar sempre: <request>" on the ⋯ at the foot of a card of several (ADR 0273, addendum of 2026-12-16): how
 * many of its requests it approves now (`also` the others of that kind), and that the next run unasked with any values.
 * A narrower kind (one branch, one project's reads, a command, a routine) says exactly what, as on a card of one.
 */
export function approveAlwaysSeveralHint(
  t: TFunction,
  approval: Pick<Approval, "approveAlways"> & Partial<Pick<Approval, "origin">>,
  also: number,
  agentName: string,
) {
  return coversAnyValue(approval.approveAlways)
    ? t("approval.always.several", { count: also + 1 })
    : approveAlwaysMenuHint(t, approval, agentName);
}

/**
 * Why "Aprovar sempre" is off on a request for this person, said beside it faint (ADR 0273, addendum of 2026-12-16); null
 * where it is offered. A server from before the reason was kept says nothing: not offered there is this time only.
 */
export function approveAlwaysOffWhy(
  t: TFunction,
  approval: Pick<Approval, "approveAlways" | "approveAlwaysOff"> & Partial<Pick<Approval, "approvers" | "tool">>,
  agentName: string,
) {
  const off = approval.approveAlwaysOff ?? (approval.approveAlways ? null : "once");
  if (!off) return null;
  if (off === "once" && approval.tool === "request_permission") return t("approval.permissionLasts");
  const label = approval.approvers?.label;
  if (off === "named") return label ? t("approval.always.off.named", { label }) : t("approval.always.off.once");
  return t(`approval.always.off.${off}`, { name: agentName });
}

/**
 * What a no does with its note, said under it: a lesson for the agent; on an email of the agent's own that teaches
 * nothing (`Approval.learns`), another version, or none without a note. Null: nothing to say.
 */
export function refuseHelp(
  t: TFunction,
  a: Pick<Approval, "tool" | "connector" | "learns">,
  agentName: string,
): string | null {
  if (a.learns !== false) return t("approvals.refuseLearn", agentGrammar(agentName));
  return !a.connector && a.tool.startsWith("mail_own_")
    ? t("approvals.refuseEmailHelp", agentGrammar(agentName))
    : null;
}

/** Where a rule applies, for its list: the connection's name, or the agent's computer for a command. */
export const approvalRuleServer = (t: TFunction, rule: Pick<ApprovalRule, "server">) =>
  rule.server ?? t("approval.always.computer");

/** A rule the agent runs without asking, in words: a push by its branch, its action, else the tool as labelled. */
export function approvalRuleWords(
  t: TFunction,
  rule: Pick<ApprovalRule, "tool" | "action" | "toolLabel"> & { connectionId?: string | null },
) {
  const target = sqlReadsTarget(rule.action);
  if (target !== null) {
    const words = t("approval.always.readsRule", { tool: rule.toolLabel });
    return target ? `${words} · ${target}` : words;
  }
  if (isBranchPush(rule.tool) && rule.action) return pushWords(t, rule.action);
  if (rule.tool === COMMAND_RULE_TOOL && !rule.connectionId) return rule.action;
  if (rule.action) return actionName(t, rule.action);
  return labelIsName(rule.toolLabel, rule.tool) ? toolName(t, partsOf(rule.tool), rule.tool) : rule.toolLabel;
}

/** How an action prepared ahead ended without running, in a line (its card, Aprovações, the phone's sheet). */
export function aheadEndLine(t: TFunction, a: Pick<Approval, "runAt" | "status" | "executedAt" | "decidedAt">) {
  const phase = aheadPhase(a);
  return phase === "lapsed" || phase === "unapproved" || phase === "canceled" ? t(`approval.ahead.${phase}`) : null;
}

/**
 * How a decided approval ended, as the line that takes its card's place says it, the same on the web and the
 * phone: "Aprovado por você", "Recusado por Ana", "Expirou", "Cancelado".
 */
export function decisionOutcome(
  t: TFunction,
  a: Pick<Approval, "status" | "decidedByUserId" | "decidedForUserId"> &
    Partial<Pick<Approval, "supersededById" | "decidedViaApp">>,
  meId: string | null,
  nameOf: (userId: string) => string | undefined,
): string {
  const outcome = decidedBy(t, a, meId, nameOf);
  // Decided through an AI app (`/mcp`): which one, after who.
  return a.decidedViaApp && (a.status === "approved" || a.status === "refused")
    ? t("approval.outcomeViaApp", { outcome, app: a.decidedViaApp })
    : outcome;
}

function decidedBy(
  t: TFunction,
  a: Pick<Approval, "status" | "decidedByUserId" | "decidedForUserId"> & Partial<Pick<Approval, "supersededById">>,
  meId: string | null,
  nameOf: (userId: string) => string | undefined,
): string {
  if (a.status === "canceled" && a.supersededById) return t("approval.outcomeSuperseded");
  if (a.status === "expired" || a.status === "canceled") return t(`approvals.status.${a.status}`);
  const approved = a.status === "approved";
  const by = a.decidedByUserId;
  // Someone covering decided it (ADR 0139): "Aprovado por Bruno, cobrindo Ana".
  const covered = a.decidedForUserId;
  if (by && covered) {
    const verb = approved ? "Approved" : "Refused";
    if (by === meId) return t(`approval.outcome${verb}ByYouCovering`, { for: nameOf(covered) ?? "" });
    if (covered === meId) return t(`approval.outcome${verb}CoveringYou`, { name: nameOf(by) ?? "" });
    return t(`approval.outcome${verb}Covering`, { name: nameOf(by) ?? "", for: nameOf(covered) ?? "" });
  }
  if (by && by === meId) return t(approved ? "approval.outcomeApprovedByYou" : "approval.outcomeRefusedByYou");
  const name = by ? nameOf(by) : undefined;
  if (name) return t(approved ? "approval.outcomeApprovedBy" : "approval.outcomeRefusedBy", { name });
  return t(approved ? "approvals.status.approved" : "approvals.status.refused");
}

/**
 * Who answers for a request: the owner it was made with (a person or a role, ADR 0085, addendum of 2026-11-21), else
 * its agent's now (a request from before the server kept one). Its name is `ownerNameOf`'s.
 */
export const approvalOwnerOf = (
  a: Pick<Approval, "ownerUserId" | "ownerRoleId">,
  agent: AgentOwnerLike | undefined,
): AgentOwnerLike => (a.ownerUserId || a.ownerRoleId ? a : (agent ?? {}));

/**
 * Who an approval waits for, by name: the people `request_approval` asked (ADR 0126), else the agent's owner (a
 * person's name, or the role's: "Waiting for Engineering").
 */
export const approvalWaitsFor = (approval: Pick<Approval, "approvers">, ownerName: string | undefined) =>
  approval.approvers?.label || ownerName;

/**
 * Who a shared card's requests wait for: one `request_approval` and an ordinary approval of the same agent can share
 * a card while different people decide them, so every distinct name of the waiting requests (all of them once none
 * waits).
 */
export function approvalGroupWaitsFor(items: Pick<Approval, "approvers" | "status">[], ownerName: string | undefined) {
  const waiting = items.filter((a) => a.status === "pending");
  const names = new Set((waiting.length > 0 ? waiting : items).map((a) => approvalWaitsFor(a, ownerName)));
  return [...names].filter(Boolean).join(", ") || undefined;
}

/**
 * Waiting on the person whose message the agent answers, with their own access (`approvers.askerOnly`: a public link to
 * their file), and `meId` can't decide it: the card offers "Ask me instead", which asks the agent in the conversation
 * to ask them, and its details say why.
 */
export const asksAnotherAsker = (a: Pick<Approval, "approvers" | "status" | "canDecide">, meId: string) =>
  a.status === "pending" &&
  !a.canDecide &&
  a.approvers?.askerOnly === true &&
  Boolean(a.approvers.requestedByUserId) &&
  a.approvers.requestedByUserId !== meId;

/**
 * The line saying the person whose request it is decides it too, as an approver by role (ADR 0126): while it waits
 * and once they decided it. Null for any other approval.
 */
export function requesterDecidesLine(
  t: TFunction,
  a: Pick<Approval, "approvers" | "status" | "decidedByUserId"> & Partial<Pick<Approval, "tool">>,
) {
  if (a.tool === "request_public_link") return null;
  const asked = a.approvers;
  if (!asked?.requesterDecides || !asked.requestedByUserId) return null;
  if (a.status !== "pending" && a.decidedByUserId !== asked.requestedByUserId) return null;
  return t("approval.requesterDecides");
}

/** Whom I cover, in a line (ADR 0139): "Quando a pessoa estiver fora · até 10 de nov. · Cobrindo agora". */
export function coveringLine(t: TFunction, locale: string, c: Pick<ApprovalCoverView, "mode" | "endsAt" | "active">) {
  return [
    t(c.mode === "always" ? "approvalCover.always" : "approvalCover.coveringWhileOut"),
    c.endsAt ? t("approvalCover.coveringUntil", { date: formatShortDate(locale, c.endsAt) }) : null,
    c.active ? t("approvalCover.coveringNow") : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * What the right hand did with a card (ADR 0139 §2), in a line: "Aprovado pelo Gerente em nome de Ana", "O Gerente
 * passou para você: …". What is only about the person it decided for (passed, out of reach, its own, a cap) is said
 * to them alone: null for anyone else.
 */
export function delegateLine(
  t: TFunction,
  d: CardDelegate,
  meId: string | null,
  nameOf: (userId: string) => string | undefined,
  rightHandName: string,
): string | null {
  const mine = d.forUserId === meId;
  const name = rightHandName;
  const forName = nameOf(d.forUserId) ?? "";
  switch (d.state) {
    case "deciding":
      return mine
        ? t("rightHandApprovals.card.decidingForYou", { name })
        : t("rightHandApprovals.card.deciding", { name, for: forName });
    case "approved":
      return mine
        ? t("rightHandApprovals.card.approvedForYou", { name })
        : t("rightHandApprovals.card.approved", { name, for: forName });
    case "undone":
      return d.undoneByUserId === meId
        ? t("rightHandApprovals.card.undoneByYou")
        : t("rightHandApprovals.card.undoneBy", { name: nameOf(d.undoneByUserId ?? "") ?? "" });
    default:
      if (!mine) return null;
      if (d.state === "passed")
        return d.reason
          ? t("rightHandApprovals.card.passedWhy", { name, reason: d.reason })
          : t("rightHandApprovals.card.passed", { name });
      return t(`rightHandApprovals.card.${d.state}`, { name });
  }
}

/** "Desfazer arquiva a Triagem. Vale até 09:42.": what Desfazer does, and until when. */
export function delegateUndoLine(t: TFunction, locale: string, d: CardDelegate, agentName: string | null) {
  const end = d.undoUntil ? new Date(d.undoUntil) : null;
  // It lasts a day: tomorrow's word ("amanhã", "tomorrow") before the hour when it ends then.
  const tomorrow = end && end.toDateString() !== new Date().toDateString() ? `${relativeDay(locale, 1)}, ` : "";
  const until = end ? `${tomorrow}${formatTime(locale, end.toISOString())}` : "";
  return agentName
    ? t("rightHandApprovals.card.undoArchives", { name: agentName, until })
    : t("rightHandApprovals.card.undoSettings", { until });
}
