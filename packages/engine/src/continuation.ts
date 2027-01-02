import { PERMISSION_TOOL, type PubSub } from "@agenteschat/adapters";
import { and, type Database, desc, eq, inArray, isNull, or, schema, sql } from "@agenteschat/db";
import { localeInfo } from "@agenteschat/i18n/locale";
import type { ModelMessage, SystemBlock } from "@agenteschat/providers";
import { getAgentCached } from "./agents";
import { unreachableWhy } from "./audience";
import { accountablePerson, runAuthority } from "./authority";
import { endsAsking } from "./brakes";
import { CALL_PERSON_TOOL, INVITE_TO_CALL_TOOL } from "./calls/tool-names";
import { CONFIDENTIAL_NOT_SHOWN, CONFIDENTIAL_OUTBOUND, isConfidential } from "./confidential";
import { type ContextBlock, getChannelCached } from "./context";
import { publishDelivery } from "./delivery";
import { isAgentOnlyDm } from "./dms";
import {
  decisionNudge,
  FOLLOW_THROUGH_NUDGE,
  FOLLOW_THROUGH_NUDGE_DM,
  FOLLOW_UP_TOOL,
  MISSION_ASK_NUDGE,
  type RunReturn,
} from "./follow-through";
import { cutText, cutTextEnd, hasOtherScript, languageName, mostlyOtherScript, writtenLanguage } from "./format";
import { type Judge, JudgeBudgetError, type JudgeQuestion } from "./judge";
import { isSelfWake, type NoticeKind, selfWakeSql } from "./notices";
import { notifyRunFailed } from "./notification-producers";
import { isPlatformCapError } from "./platform-cap";
import { ANSWER_NUDGE } from "./reply-policy";
import { personLocale } from "./requester";
import { isMailRoomKey } from "./routine-brief";
import { deliverNoticeToRun } from "./run-resume";
import type { AgentRun } from "./runs";
import { isSayNow } from "./say-now";
import { runStretchOf } from "./stretch";
import { handOverStep } from "./tools/directory";
import { type PolicyTool, toolKind } from "./tools/run-policy";
import { neutralizeUntrusted, untrustedBlock } from "./untrusted";

/**
 * The continuation controller (ADR 0097): every turn of every run kind that reaches its final answer ends in exactly
 * one of continue (the same run keeps working), waiting (something durable brings it back) or done. Cheap rules
 * first, then at most one judgment (`continuationVerdict`). A failed run goes to `reportRunFailure` instead.
 */

/**
 * Extra turns one run may be given, every kind counted together (the decision nudge, the answer nudge and the
 * continue nudges), plus one ask nudge. A promise is nudged on past them while the run still works between nudges
 * (`progressed`): only one that stopped working is told to ask; one that goes in circles ends stuck (`stuck.ts`).
 */
export const CONTINUE = { maxPerRun: 2, routineMaxPerRun: 1 } as const;

/** Where the controller stands in a run (`transcript.continuation`). */
export interface ContinuationState {
  count: number;
  /** The run's executed tool calls when it was last told to continue: the next continue needs more. */
  executedAtNudge?: number;
  askNudged?: boolean;
  /**
   * The last turn was told to ask: this one is judged past the cap, and a reply that still asks only in its text
   * becomes the question card.
   */
  askPending?: boolean;
  /** It was told once that nobody can open files on its computer (`localPathsNudge`): the next reply is posted. */
  pathsNudged?: boolean;
  /** Its own returns were canceled this many times as a pause in its work (`RETURN_PAUSE_NUDGE`): bounded per run. */
  paused?: number;
  /** It was told once to say whether it still needs its open requests (`openRequestNudge`). */
  requestNudged?: boolean;
  /** It was told once to ask for a secret securely: the next secret verdict ends the run as it is. */
  secretNudged?: boolean;
  /** It was told once to write a reply that named its tools again (`toolNamesNudge`): the next one is posted. */
  toolsNudged?: boolean;
  /** It was told once to write its English reply again in their language (`languageNudge`): the next one is posted. */
  languageNudged?: boolean;
  /** Its turn-end check failed once and it was told to check itself (`uncheckedNudge`): later failures end as done. */
  uncheckedNudged?: boolean;
  /**
   * It was told once that no call backed its claim (`UNBACKED_NUDGE`): the next unbacked verdict posts the reply. Most
   * second verdicts follow a rewrite that did call its tools.
   */
  unbackedNudged?: boolean;
  /** It was told once to post what it asks people to approve (`UNPOSTED_NUDGE`): the next such reply is posted. */
  unpostedNudged?: boolean;
  /** It was told once to make the call it was asked for (`UNCALLED_NUDGE`): the next such turn end stands. */
  callNudged?: boolean;
}

export type ContinuationVerdict =
  | "done"
  | "continue"
  | "ask"
  | "untried"
  | "secret"
  | "unbacked"
  | "unposted"
  | "uncalled";

/**
 * The end of a nudge to keep trying, from the tools the run has (`tools`, never one its policy held back): how a step
 * a person must do is handed over, and that it names only what it saw. An agent pushed past an honest "I can't" with
 * no real way left otherwise invents one (a connector, a setting) for the person to look for.
 */
function lastWays(tools: ReadonlySet<string>) {
  const seen = tools.has("product_help") ? "in a tool result or `product_help`" : "in a tool result";
  return `${SAFETY_FINAL} ${handOverStep(tools)} Never name a connector, setting, button or menu you didn't see ${seen}. If no way is left at all, say what you tried and the one step a person must do.`;
}

/**
 * What a run reads when it ended saying it couldn't while it still had ways to try (ADR 0109): its means and what it
 * already tried, so it varies the attempt instead of handing the problem to a person.
 */
export function untriedNudge(means: string[], tried: string[], tools: ReadonlySet<string>) {
  const have = means.length > 0 ? means.join("; ") : "your tools and find_tools";
  // A CLI brain whose own sandbox is read-only says so as if it were the agent's limit: run_code is the way past it.
  const runCode = tools.has("run_code")
    ? "Asked to run a command or change a file? You have run_code: do it with run_code yourself, within your permissions, and never call your session read-only unless run_code refused for that. "
    : "";
  return `You ended saying you couldn't, but you still have ways to try. Your means: ${have}. Already tried:\n${triedBlock(tried)}\n${runCode}Use the ones that fit; when a search or a page gives nothing or is blocked, change the words, the source or the tool. Missing an access or a login? Look in the workspace first (your memory, search_context for who signed in or holds it) and ask the teammate who has it. ${lastWays(tools)}`;
}

/**
 * What a run reads, once, when its turn-end check was refused past the workspace's platform AI for the month, with no
 * small model of its own to check in its place: it checks its own reply, so an agent that stopped at an
 * obstacle doesn't stay stopped. `held`: an agents' DM's reply is held meanwhile (`Transcript.held`) and goes out as
 * it is when nothing is added; with no judge to merge them, what it adds goes out below it. A person's conversation got
 * its reply already (`shownNudge`).
 */
export function uncheckedNudge(means: string[], tried: string[], tools: ReadonlySet<string>, held: boolean) {
  const have = means.length > 0 ? means.join("; ") : "your tools and find_tools";
  return `${held ? "Not posted yet: nobody has seen your reply above. " : ""}Your turn's check couldn't run, so check it yourself. If your reply gives what was asked, end your turn now without any text${held ? ": it is posted as it is" : ""}. If you stopped short (blocked, refused, a tool or an access missing), you still have ways to try. Your means: ${have}. Already tried:\n${triedBlock(tried)}\nUse the ones that fit; when something gives nothing or is blocked, change the words, the source or the tool. ${lastWays(tools)}${held ? " Write only what you add to your reply above: it is posted below it." : ""}`;
}

/**
 * The `untried` nudge as a conversation run reads it: its reply was held back (`Transcript.held`), so it must never
 * read as said ("already answered above"), and it still goes out if nothing better comes.
 */
export const heldNudge = (nudge: string) =>
  `Not posted yet: nobody has seen your reply above. ${nudge} If that reply already gives them what they asked, end your turn without any text and it is posted as it is; otherwise write the whole reply they will read.`;

/**
 * The `untried` nudge in a person's conversation: its reply went out first, so they read it while the run tries again,
 * and what the next turn writes goes out below it (`Transcript.addsTo`).
 */
export const shownNudge = (nudge: string) =>
  `Posted: they have read your reply above. ${nudge} If that reply already gives them what they asked, end your turn without any text. Otherwise write only what you add: it goes out below it, so never repeat it.`;

/** What a run posts after a reply it held back: its new words alone, both, or only the held ones. */
export type HeldReplyRead = "reply" | "both" | "held";

/**
 * One judge call when a run that held a reply back writes again (kind `held_reply`): whether the new words stand on
 * their own, build on the held reply, or add nothing to it ("nothing to add", "see above"). No choice keeps both.
 */
export async function heldReplyRead(
  judge: Judge,
  input: { orgId: string; agentId: string; runId: string; held: string; reply: string },
): Promise<HeldReplyRead> {
  const answers = await judge.ask({
    orgId: input.orgId,
    agentId: input.agentId,
    runId: input.runId,
    kind: "held_reply",
    state: { held: cutText(input.held, 2000), reply: cutText(input.reply, 2000) },
    questions: {
      read: {
        type: "choice",
        instructions:
          "An AI agent in a team chat wrote `held`, a reply nobody has seen yet, then `reply`. One message goes out: which words must it carry?",
        criteria: {
          reply:
            "`reply` stands on its own: it gives the answer, or what it did and what is left, so the person needs nothing from `held`.",
          both: "`reply` builds on `held`: it adds to it, corrects a part of it or leaves the rest to it, so the person needs `held` too.",
          held: "`reply` adds nothing: it only restates `held` in other words or in another language, says there is nothing to add or nothing changed, that it already answered, or to see the message above.",
        },
      },
    },
  });
  const choice = answers.read?.choice;
  return choice === "reply" || choice === "held" ? choice : "both";
}

/**
 * A run its own follow-up woke that only looked (reads) and set another follow-up, and whose `reply` is no news next
 * to the last reply of that follow-up's chain (`chainReply`): the same wait still going, a new time to check. Nothing
 * is posted, the new follow-up's line shows it is still on it. One judge call (kind `no_news`); no answer posts.
 */
export async function noNewsOnReturn(
  db: Database,
  judge: Judge,
  run: AgentRun,
  input: {
    trigger: { authorAgentId: string | null; meta?: Record<string, unknown> | null } | null | undefined;
    reply: string;
    tools: PolicyTool[];
    threadId: string | null;
  },
): Promise<boolean> {
  if (!input.reply.trim() || !input.trigger || !isSelfWake(input.trigger, run.agentId)) return false;
  const kinds = new Map(input.tools.map((t) => [t.name, toolKind(t).kind]));
  const calls = await runCalls(db, run);
  if (!calls.some((c) => c.name === FOLLOW_UP_TOOL && c.result && !c.result.isError)) return false;
  if (!calls.every((c) => c.name === FOLLOW_UP_TOOL || kinds.get(c.name) === "read")) return false;
  const setBy = (input.trigger.meta?.notice as { refs?: { runId?: unknown } } | undefined)?.refs?.runId;
  const last = await chainReply(db, run, typeof setBy === "string" ? setBy : null, input.threadId);
  if (!last?.trim()) return false;
  const answers = await judge
    .ask({
      orgId: run.orgId,
      agentId: run.agentId,
      runId: run.id,
      kind: "no_news",
      state: { last: cutText(last, 2000), reply: cutText(input.reply, 2000) },
      questions: {
        read: {
          type: "choice",
          instructions:
            "An AI agent in a team chat came back by itself to something it waits on. People already read `last`, its last reply about it. Is `reply`, which it is about to post, news to them?",
          criteria: {
            news: "It adds what they don't have yet: a result (passed, failed and what failed, approved, merged, deployed, finished with its numbers), a change (a new version, a conflict, an error, a blocker), or a decision or a question for someone.",
            same_wait:
              "The same wait still going: what is still running or pending (even if that list changed), how far along it is, a new time to check, what it will do once it ends. Also: it restates `last` or says nothing changed.",
          },
        },
      },
    })
    .catch(() => null);
  return answers?.read?.choice === "same_wait";
}

// How far back `chainReply` walks a follow-up chain, one wake (a run) a step.
const CHAIN_DEPTH = 50;

/**
 * The last reply of a follow-up's chain where `run` answers: what `setBy`, the run that set the follow-up that woke
 * `run`, posted there; or, when it posted nothing (an earlier wake of its own that had no news), what the run that set
 * the follow-up that woke it posted, and so on back. Never another chain's or another request's reply posted in
 * between. Its last message there when the chain has none.
 */
async function chainReply(db: Database, run: AgentRun, setBy: string | null, threadId: string | null) {
  const m = schema.messages;
  const here = and(
    eq(m.orgId, run.orgId),
    eq(m.channelId, run.channelId),
    eq(m.authorAgentId, run.agentId),
    isNull(m.deletedAt),
    sql`${m.meta}->'notice' is null`,
    threadId ? or(eq(m.threadId, threadId), eq(m.id, threadId)) : isNull(m.threadId),
  );
  // Back from `setBy` while each run posted nothing here, through the follow-up that woke it: the last run reached.
  const chained = sql`${m.agentRunId} = (with recursive chain(run_id, depth) as (
      select ${setBy}::uuid, 0
      union
      select (w.meta->'notice'->'refs'->>'runId')::uuid, c.depth + 1 from chain c
      join ${schema.agentRuns} r on r.id = c.run_id and r.org_id = ${run.orgId}::uuid
      join ${m} w on w.id = r.trigger_message_id and w.org_id = r.org_id
      where c.depth < ${CHAIN_DEPTH} and ${selfWakeSql(sql`w`, sql`${run.agentId}::uuid`)}
        and not exists (select 1 from ${m} where ${m.agentRunId} = c.run_id and ${here})
    ) select run_id from chain order by depth desc limit 1)`;
  for (const where of setBy ? [and(here, chained), here] : [here]) {
    const [last] = await db.select({ body: m.body }).from(m).where(where).orderBy(desc(m.createdAt)).limit(1);
    if (last) return last.body;
  }
  return undefined;
}

/**
 * A refusal for safety ends that path for that data (ADR 0117): the nudges and HOW_YOU_WORK say so, so "take another
 * way" never reads as "send it some other way".
 */
export const SAFETY_FINAL =
  "A refusal for safety (a credential, private data in an address, secrets, sending data out) is final: never send that data another way. Say what was refused.";

/** What a tried line starts with when its call was refused for safety (`triedCalls`). */
export const SAFETY_TAG = "[refused for safety]";

/**
 * Refusal codes (a tool result's `data.code`) that stop data from going out: the gateway's credential check,
 * `remember`'s unasked destination and the outbound checks on web addresses. A command held for a person's approval
 * (`command.approval_needed`) is not one: the person may let it run.
 */
const SAFETY_CODES = new Set([
  "tool.credential",
  "memory.unasked_destination",
  "outbound.private_text",
  "outbound.credential",
  "outbound.long",
  CONFIDENTIAL_OUTBOUND,
]);

const isSafetyCode = (code: unknown) => typeof code === "string" && SAFETY_CODES.has(code);

/** What a tried line starts with when one of our own rules turned its call down on purpose (`RULE_CODES`). */
export const RULE_TAG = "[refused by a rule]";

/**
 * Refusal codes of our own rules, not errors: a skill made in a turn that read outside content. Final like a safety
 * refusal: no other way is left to try.
 */
const RULE_CODES = new Set(["skill.outside_content"]);

/**
 * What a tried line starts with when the run's policy refused its tool (`tool.not_allowed`: what a routine's or an
 * outside-fed run may do). That way is closed, but not final for the turn: the refused call is often a stray one (a
 * question the prompt's hand-over rule led to) and not why the run gave up, so other ways stay to try.
 */
export const POLICY_TAG = "[refused by this run's policy]";

/** What a tried line starts with when its `call_person` rang nobody for a slip the run can mend (`NOT_RUNG_CODES`). */
export const NOT_RUNG_TAG = "[rang nobody]";

/**
 * Codes of a `call_person` that never came to a ring: words nobody was found to have written, a field left out, or
 * `stop`, which only turns calls off. A call it owes is still owed; any other refusal (no device, a limit, the hour)
 * answers it.
 */
const NOT_RUNG_CODES = new Set(["tool.invalid_input", "call.not_asked", "call.incomplete", "call.stop"]);

/**
 * A computer brain's own call the command policy refused because it reads secrets or sends data out
 * (`mission-commands.ts`). Inline code, a remote host or a shell are refused with another way to do it, so they
 * aren't final.
 */
const HARNESS_SAFETY =
  /→ failed: (?:This command was refused because (?:it touches secrets|it sends data)|Agents never read secrets)/;

/** The tried lines as a run reads them: inside the envelope, since their outcomes quote tool results. */
const triedBlock = (tried: string[]) =>
  tried.length > 0 ? untrustedBlock("what you tried", tried.slice(-8).join("\n")) : "nothing yet";

/** Every failed tried line was refused for safety or by one of our rules (and at least one failed). */
export function onlySafetyRefusals(tried: string[]): boolean {
  const failed = tried.filter((l) => l.includes("→ failed: "));
  return failed.length > 0 && failed.every((l) => l.startsWith(SAFETY_TAG) || l.startsWith(RULE_TAG));
}

/**
 * What an `ask_user` call reads when its question asks for something the run could find itself (ADR 0109
 * addendum): held once, its means and what it already tried, and the next ask goes through.
 */
export function findableNudge(means: string[], tried: string[]) {
  const have = means.length > 0 ? means.join("; ") : "your tools and find_tools";
  return `Not asked yet: ask a person only for what only they can give, and this you can find. Your means: ${have}. Already tried:\n${triedBlock(tried)}\n${SAFETY_FINAL} Find it first: search the web for the docs and read them, try it (on your computer, or with web_fetch), search the workspace for a name the person uses. When something stays unclear, state your assumption and go on with work you can undo; a message to someone else can't be undone, so settle what and to whom from the conversation first. Ask only for what only a person can give (a key through request_secret, a decision, an approval). If you still need to ask, call ask_user again: that one is asked.`;
}

/** What a run reads, once, when it described what only a person can give instead of asking for it. */
export const ASK_NUDGE =
  "You need something only a person can give (a credential, a decision, a test, access). Ask them now with ask_user: one direct question, with choices if it is one of a few; but a sign-in, a QR code, a code or a captcha with browser_ask_person or desktop_ask_person once the page or app is at that step, a key or a password through request_secret, an approval only someone else can give through request_approval, a permission through request_permission. Do not end with a list of what's missing. A choice of taste or approach where you can recommend one is not a blocker: go on with the one you recommend and say which you chose and that they can ask for another. If you need nothing from them to finish, end your turn without writing anything more: your reply above stands.";

/**
 * What a run reads, once, when it still ends blocked with no retry left (`untried` past its nudges): its own next
 * step now, or the person's step handed over with its request, never a description of the blocker. With no tool
 * list (`tools` empty) every request is named.
 */
export function blockedAskNudge(tools: ReadonlySet<string>) {
  return `You ended stopped short of what they asked. If the next step is your own (a command, another way, a teammate who has the access), take it now. ${handOverStep(tools.size > 0 ? tools : undefined)} A question is one direct question, in the language they write in. Never end on a description of the blocker or a list of what's missing. If you need nothing from them to finish, end your turn without writing anything more: your reply above stands.`;
}

/**
 * What a run reads, once, when its reply asks a person for a secret in the chat (ADR 0109 addendum): its reply is not
 * posted, and a question card is never made of it, since the answer would stay in the conversation in plain text.
 */
export const SECRET_NUDGE =
  "Not posted: never ask for a secret (a key, a token, a password) in the chat, where it stays in plain text. If the work they asked you to do needs it now and you have request_secret, call it: the person types it into a secure card. If it is only for a step you offer (they asked for information or advice, not for that step), ask for no key at all: give your answer, offer the step, and ask for the key securely once they want it. Otherwise say which key is needed and where it is set up, without asking for it here.";

/** The end of a host's name (`Outlook.com`, `Amazon.com.br`, `name.github.io`): a word with one is an address. */
const TLD = "com|net|org|io|br|dev|app|co|ai|gov|edu";
/**
 * Never a path on the agent's computer nor a tool named to a person: a code block, a wiki link (`[[Folder/Page]]`), a
 * web or mail address, with its scheme or without (`github.com/x/y/blob/main/run_code.py`).
 */
const NOT_PROSE = new RegExp(
  `\`\`\`[\\s\\S]*?\`\`\`|\\[\\[[^\\]]*\\]\\]|[a-z][a-z0-9+.-]*:\\/\\/\\S*|\\bwww\\.\\S*|\\S+@\\S+|[\\w.-]+\\.(?:${TLD})\\/\\S*`,
  "gi",
);

/**
 * The run's own tools its reply names (bare, in backticks, or behind a computer brain's `mcp__agentes__`) and the
 * person's message doesn't: people can't see or use them. Only names with an underscore, so a one-word tool
 * (`remember`, `react`) reads as the word it is, and only in prose: `def read_file(path)` in a code block is code, and
 * so is that name around it, and in inline code that holds more than a name (`client.send_email(to)`). Never a file
 * (`send_email.py`) nor an address's path (`/api/create_issue`). Tool names are `[A-Za-z0-9_-]`, nothing to escape.
 */
export function toolsNamed(reply: string, tools: Iterable<string>, request: string): string[] {
  const inProse = reply.replace(NOT_PROSE, " ");
  const expressions = [...inProse.matchAll(/`([^`\n]+)`/g)]
    .map((m) => m[1] ?? "")
    .filter((s) => !/^(?:mcp__agentes__)?[\w-]+(?:\(\))?$/.test(s));
  const prose = inProse.replace(/`([^`\n]+)`/g, (span, inner: string) => (expressions.includes(inner) ? " " : span));
  const code = [...(reply.match(/```[\s\S]*?```/g) ?? []), ...expressions].join("\n");
  const says = (text: string, name: string) =>
    text.includes(name) && new RegExp(`(?:(?<=mcp__agentes__)|(?<![\\w/-]))${name}(?![\\w/-]|\\.\\w)`).test(text);
  return [...new Set(tools)].filter(
    (n) => /^[\w-]*_[\w-]*$/.test(n) && says(prose, n) && !says(request, n) && !says(code, n),
  );
}

/** What a run reads, once, when its reply named its own tools to a person (`toolsNamed`): the reply is not posted. */
export const toolNamesNudge = (names: string[]) =>
  `Not posted: your reply names your tools (${names.map((n) => `\`${n}\``).join(", ")}), and people can't see or use them. Write it again in plain words. When a tool is the next step, call it now instead of naming it: when it needs them, they get its card. Otherwise say in everyday words what you did or what will happen. Names from code the person works on can stay.`;

/** A word with a slash in it: `notas/`, `~/out/x.csv`, `/home/agent/a.md`, `scripts/run.sh`; never `#vendas/#suporte`. */
const SLASHED = /(?<![\p{L}\p{N}_.~/#@:-])(?:~|\.{1,2})?\/?(?:[\p{L}\p{N}_.-]+\/)+[\p{L}\p{N}_.-]*/gu;
const UNDER_HOME = /^(?:~|\.{1,2})\/|^\/(?:home|root|tmp|Users|workspace|mnt|srv)\//;
/** Source code: a person reads `src/login.ts` as code talk, not as a file they should open. */
const CODE_FILE = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|cpp|cs|php|sh|sql|vue|svelte|s?css|ya?ml|toml)$/i;
const HOST = new RegExp(`\\.(?:${TLD})$`, "i");

/**
 * A word with a slash that names a file or a folder: under a home or the current folder (`~/`, `./`, `/home/`), a
 * name with an extension (`notas/pricing.md`) or a folder (`notas/`). A pair or a ratio (`e/ou`, `24/7`, `km/h`), a
 * date, a version (`HTTP/1.1`), a source file outside a home, a path from the root outside a home and an address
 * without its scheme (`example.com/precos`, `Gmail/Outlook.com`) aren't.
 */
function namesFile(word: string) {
  if (UNDER_HOME.test(word)) return true;
  // Elsewhere from the root it reads as an address's path (`/api/users/`) more often than as its file.
  if (word.startsWith("/")) return false;
  const parts = word.split("/").filter(Boolean);
  if (!parts.some((p) => /\p{L}/u.test(p)) || /\.[a-z]{2,}$/i.test(parts[0] ?? "") || parts.some((p) => HOST.test(p)))
    return false;
  // A folder's name is two characters at least: "c/ desconto" and "w/ the team" are words.
  const last = parts.at(-1) ?? "";
  if (word.endsWith("/")) return last.length >= 2;
  // An extension has a letter and two characters at least: "v1.3" and "S.A" are no files.
  return (
    /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{2,5}$/u.test(last) && !CODE_FILE.test(last)
  );
}

const slashedWords = (text: string) =>
  [...text.replace(NOT_PROSE, " ").matchAll(SLASHED)].map((m) => m[0].replace(/[.,:;!?]+$/, ""));

/** What the run's computer did, as text: its calls' arguments and results, and what upload_file or export_file shared. */
export interface ComputerWork {
  touched: string;
  shared: string;
}

const SHARES = new Set(["upload_file", "export_file"]);

/** The run's calls of its computer's tools (`computer`, by name) in its transcript, with their results. */
export function computerWork(messages: ModelMessage[], computer: ReadonlySet<string>): ComputerWork {
  const touched: string[] = [];
  const shared: string[] = [];
  const ids = new Set<string>();
  for (const m of messages) {
    if (typeof m.content === "string") continue;
    for (const b of m.content) {
      if (b.type === "tool_use" && computer.has(b.name)) {
        if (SHARES.has(b.name)) shared.push(JSON.stringify(b.input));
        else {
          touched.push(JSON.stringify(b.input));
          ids.add(b.id);
        }
      } else if (b.type === "tool_result" && ids.has(b.toolUseId)) touched.push(b.content);
    }
  }
  return { touched: touched.join("\n"), shared: shared.join("\n") };
}

/**
 * Files on the agent's computer its reply cites as if people could open them (`notas/pricing.md`, `~/out/`): nobody
 * else can. Only a file or folder its computer worked on in this run (`work`), and not one it already shared: a path
 * in a cloud drive, a wiki or the person's own computer is theirs to open. None when the person's message writes a
 * path or code itself, or the reply names source code: then it is code talk. Nor one the person named.
 */
export function localPathsCited(reply: string, request: string, work: ComputerWork | (() => ComputerWork)): string[] {
  // A date or a pair in the request ("de 01/11 a 14/11", "e/ou") writes no path.
  const writesPath = (w: string) => namesFile(w) || w.startsWith("/") || CODE_FILE.test(w);
  if (request.includes("```") || slashedWords(request).some(writesPath)) return [];
  const words = slashedWords(reply);
  if (words.some((w) => CODE_FILE.test(w) && !UNDER_HOME.test(w))) return [];
  const candidates = [...new Set(words.filter(namesFile))];
  if (candidates.length === 0) return [];
  const { touched, shared } = typeof work === "function" ? work() : work;
  const asked = request.toLowerCase();
  return candidates.filter((p) => {
    const name = p.split("/").filter(Boolean).at(-1) ?? "";
    return hasWord(touched, name) && !hasWord(shared, name) && !hasWord(asked, name.toLowerCase());
  });
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/** `word` in `text` as a whole word: the folder `out` isn't in "stdout", nor `precos.md` in "precos.md.bak". */
function hasWord(text: string, word: string) {
  if (!word) return false;
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1))
    if (!WORD_CHAR.test(text[i - 1] ?? "") && !/^(?:[\p{L}\p{N}_]|\.[\p{L}\p{N}])/u.test(text.slice(i + word.length)))
      return true;
  return false;
}

/** What a run reads, once, when its reply cites files on its computer to people (`localPathsCited`): not posted. */
export function localPathsNudge(paths: string[]) {
  const cited = paths
    .slice(0, 3)
    .map((p) => `\`${p}\``)
    .join(", ");
  return `Not posted: your reply cites files on your computer (${cited}), which nobody else can open. When people need a file, share it with upload_file: it is posted as a file card. A .md, .csv or .html you wrote can go with export_file instead: it becomes a Drive document people open here. Otherwise write what matters from it in your message, or link a wiki page they asked for as [[Title]]. Then write your reply again without those paths. A path in code the person works on can stay.`;
}

/** What a nudge ends with when its turn's prompt works out no language line (no person behind it, a routine's run). */
export const NUDGE_LANGUAGE_LINE =
  "Unless your instructions say which language to write in, write all that people read in the language they write in where you post: notes like this one and tool output never set it.";

/**
 * `nudge` ending with the language line its turn's prompt works out (`personNotes`), else `NUDGE_LANGUAGE_LINE`. A
 * nudge is English, and the turn after one wrote English where people write another language.
 */
export const withLanguageLine = (nudge: string, system: readonly SystemBlock[]) =>
  `${nudge}\n\n${(system as readonly ContextBlock[]).find((b) => b.language)?.text ?? NUDGE_LANGUAGE_LINE}`;

/** A request that names English ("em inglês", "in English"): a reply in English is what it asks for. */
const NAMES_ENGLISH = /\b(?:ingl[eêé]s|english|anglais|englisch|inglese)\b/i;

/**
 * What a run reads, once, when its reply is in English but people write another language where it posts, or nobody
 * wrote there yet and its instructions are in another one (`languageHold`): not posted, written again in theirs.
 */
export function languageNudge(language: string, from: "people" | "instructions") {
  const name = languageName(language);
  const theirs =
    from === "people" ? `people here write in ${name}` : `nobody wrote here yet and your instructions are in ${name}`;
  return `Not posted yet: nobody has seen your reply above. It is in English, but ${theirs}: write it again whole in ${name}, with ids, code, names and quotes as they are. If they asked for English, or your instructions say to write in it, end your turn without any text and it is posted as it is.`;
}

/** What a run reads, once, when its reply is mostly in a script the person doesn't write in (`otherScriptHold`). */
export const otherScriptNudge = (language: string | null) => {
  const theirs = language ? languageName(language) : null;
  return `Not posted yet: nobody has seen your reply above. It is in a language the person doesn't write in here: write it again whole in ${theirs ?? "the language they write in"}, with ids, code, names and quotes as they are. If they asked for the language it is in, or a rule of theirs or your instructions say to write in it, end your turn without any text and it is posted as it is.`;
};

/**
 * Words that may ask for a text in another script: a translation or a transcription, or a language, its people or its
 * country, by the stems they share in the languages people write here.
 */
const ASKS_OTHER_SCRIPT =
  /(?<!\p{L})(?:transl|tradu[cçtz]|übersetz|uebersetz|vertaal|t[łl]umacz|przet[łl]umacz|[çc]evir|terjemah|transcr|trascr|transkr|ocr|chin|cin[ae]s|çin|mandari|canton|kanton|jap|giapp|core[ai]|coré|kore|russ|rus[aoiyç]|rosyj|ukra|ucra|bulgar|búlgar|serb|sérv|cyril|cirill?|kyril|[aá]rab|persa|persia|persan|persisch|farsi|hebr|ibran|hind|bengal|urdu|gr[eè][cg]|gree[ck]|griech|yunan|thai|tail[aâ]n|kanji|hangul|pinyin)/iu;

/**
 * The nudge for a reply mostly in another script than Latin, to a person who writes only in Latin letters, "" for any
 * other: nobody in the conversation wrote in another script lately, the person's app isn't in one, and neither what
 * they wrote nor the agent's instructions name a translation or such a language.
 * ponytail: only that way round, and only a turn a person started: a reply in Latin letters to someone who doesn't write
 * in them may be a name or a code they asked for.
 */
async function otherScriptHold(
  db: Database,
  run: { orgId: string; channelId: string },
  input: { reply: string; request: string; person: { id: string; text: string } | null; instructions: string },
): Promise<string> {
  const { person } = input;
  if (!person || !mostlyOtherScript(input.reply)) return "";
  const m = schema.messages;
  const rows = await db
    .select({ body: m.body, userId: m.authorUserId, meta: m.meta })
    .from(m)
    .where(
      and(
        eq(m.orgId, run.orgId),
        eq(m.channelId, run.channelId),
        eq(m.authorType, "person"),
        isNull(m.deletedAt),
        sql`${m.createdAt} > now() - interval '30 days'`,
      ),
    )
    .orderBy(desc(m.createdAt))
    .limit(20);
  const said = [input.request, person.text, ...rows.map((r) => r.body)].join("\n");
  if (hasOtherScript(said) || !/\p{L}/u.test(person.text)) return "";
  if (ASKS_OTHER_SCRIPT.test(said) || hasOtherScript(input.instructions) || ASKS_OTHER_SCRIPT.test(input.instructions))
    return "";
  if (localeInfo(await personLocale(db, person.id)).script !== "latin") return "";
  const theirs = rows.filter((r) => r.userId === person.id && !isConfidential(r.meta)).map((r) => r.body);
  return otherScriptNudge(writtenLanguage(person.text) ?? writtenLanguage(theirs.join("\n")));
}

/**
 * The nudge for a reply that slipped into English (`languageNudge`), "" for one that didn't: it reads clearly as
 * English (`writtenLanguage`), and what people need reads clearly as another language. That is the person's own message
 * that started the run, else the latest messages people wrote in this conversation (only theirs on their turn), else,
 * when nobody wrote here yet, the agent's instructions. Never when the request names English.
 * A reply in another script than the person's has its own check (`otherScriptHold`).
 * ponytail: any other reply in another language than the people's rests on the prompt; English is the slip that what a
 * run reads (its prompt, nudges, most tool output) makes.
 */
export async function languageHold(
  db: Database,
  run: { orgId: string; channelId: string },
  input: { reply: string; request: string; person: { id: string; text: string } | null; instructions: string },
): Promise<string> {
  const slipped = await otherScriptHold(db, run, input);
  if (slipped) return slipped;
  if (writtenLanguage(input.reply) !== "en" || NAMES_ENGLISH.test(input.request)) return "";
  const own = input.person && writtenLanguage(input.person.text);
  if (own) return own === "en" ? "" : languageNudge(own, "people");
  const m = schema.messages;
  const rows = await db
    .select({ body: m.body, meta: m.meta })
    .from(m)
    .where(
      and(
        eq(m.orgId, run.orgId),
        eq(m.channelId, run.channelId),
        eq(m.authorType, "person"),
        input.person ? eq(m.authorUserId, input.person.id) : undefined,
        isNull(m.deletedAt),
        sql`${m.createdAt} > now() - interval '30 days'`,
      ),
    )
    .orderBy(desc(m.createdAt))
    .limit(8);
  const language =
    rows.length > 0
      ? writtenLanguage(
          rows
            .filter((r) => !isConfidential(r.meta))
            .map((r) => r.body)
            .join("\n"),
        )
      : writtenLanguage(input.instructions);
  return language && language !== "en" ? languageNudge(language, rows.length > 0 ? "people" : "instructions") : "";
}

/**
 * What a run reads, once, when its reply says something was made, sent or done that none of its calls did (ADR 0167):
 * its reply is not posted, since it claims a result nobody gets.
 */
export const UNBACKED_NUDGE =
  "Not posted: your reply says something was made, sent or done, but no call of yours in this run did it. Do it now with your tools, or say plainly that you couldn't and why. Never say a result is done, attached or sent when no call produced it. Nobody saw that reply: write your answer whole, as the first one they read, never as a correction of an earlier one.";

/**
 * What a run reads, once, when its reply or its card asks people to approve, validate or review a plan, a text or a
 * file they can't see in the conversation (only in its own notes, summed up on a card, or a file nobody was sent): its
 * reply is not posted.
 */
export const UNPOSTED_NUDGE =
  "Not posted: you ask them to approve, validate or review something they can't see in this conversation (it is only in your notes, summed up on a card, or in a file nobody was sent). Post it in this message: write the plan or the text whole in your reply, or send the file, then ask. Nobody saw that reply: write it whole, as the first one they read.";

/**
 * What a widget's run reads, once, when it ended without `update_widget` taking its data (ADR 0135 §5): its words reach
 * nobody, so without the call the widget would only fail as `no_update`.
 */
export const WIDGET_NUDGE =
  "Not done: this run ends only through update_widget, and it hasn't taken your data (you didn't call it, or it refused what you sent). Nothing you write here reaches anyone. Call update_widget now with the widget's `data` (fixed as its error said, if it refused it), or with `failed` and why, in the person's words.";

/**
 * What a run reads when the only thing that would bring it back is a return of its own to work it could do now
 * (`readReturns` → `pause`): the return is canceled and its reply, which announced it, is not posted.
 */
export const RETURN_PAUSE_NUDGE =
  "Not posted: nothing outside you holds this work, so your follow-up was canceled. Go on with it now and tell them what came of it once it is done. A follow-up is only for waiting on something outside you, never a pause in your own work.";

/**
 * What a run reads when its return waits on something real but part of what the person asked needs nothing from it
 * (`readReturns` → `meanwhile`): the return stays, and its reply is held back (`Transcript.held`) while the run goes on
 * with the rest, so it goes out once, with what the rest adds or alone. Posted first, the next turn's "nothing to add"
 * or the same reply again went out below it.
 */
export const RETURN_MEANWHILE_NUDGE =
  "Not posted yet: nobody has seen your reply above. Your follow-up stays set for what it waits on. Part of what they asked needs nothing from that wait: go on with it now. Then write only what you add to that reply: both go out as one message. When nothing is left before your follow-up, end your turn without any text and your reply is posted as it is.";

export const RETURN_PAUSE_QUESTION = {
  type: "noul",
  instructions:
    "An AI agent in a team chat was asked `request`, ended its turn with `reply` and set itself `returns`: when it will be woken here, each with its note to itself. `tried`: its latest tool calls. Did it set them only to pause work it could go on with now?",
  criteria: {
    true: "A pause: nothing outside it holds the work. It comes back to go on with its own steps (the rest of a review, the next part, 'continue now'), which it could do now, even when its reply names the time it comes back.",
    false:
      "A wait: it comes back once something outside it is ready or due (a build, a deploy, a job, a test or a download still running, a reply or an approval from someone, an hour the work depends on: one the person gave, an opening time), or to check again something that changes on its own.",
  },
} satisfies JudgeQuestion;

/** Asked beside `RETURN_PAUSE_QUESTION`: whether a real wait still leaves it work it could do now. */
export const RETURN_MEANWHILE_QUESTION = {
  type: "noul",
  instructions:
    "Same agent and `returns`. `recent` (optional): earlier messages, oldest first. Is part of what the person asked still left undone that needs nothing from what its returns wait for?",
  criteria: {
    true: "Yes: another item, another part or another front of what was asked, which it could do now without that wait. A person who said to keep going, not to stop or to finish everything asked for all of it.",
    false:
      "No: everything left depends on what it waits for, the request was one thing, or the person asked it to stop, wait or only do that part.",
  },
} satisfies JudgeQuestion;

/** How a turn's own returns read (`readReturns`). */
export type ReturnRead = "pause" | "meanwhile" | "wait";

/**
 * One judge call (kind `return_pause`) on a turn that ended with returns of its own and nothing else to bring it
 * back: whether they only pause work it could go on with now (`pause`), or wait on something outside it while part
 * of what was asked could go on now (`meanwhile`), or wait with nothing else to do (`wait`). Each at p ≥ 0.6, as the
 * other judgments that act; a failed judgment leaves them waiting, as every return did before.
 */
export async function readReturns(
  judge: Judge,
  input: {
    orgId: string;
    agentId: string;
    runId: string;
    request: string;
    reply: string;
    returns: RunReturn[];
    tried: string[];
    recent?: string[];
  },
): Promise<ReturnRead> {
  const now = Date.now();
  const answers = await judge.ask({
    orgId: input.orgId,
    agentId: input.agentId,
    runId: input.runId,
    kind: "return_pause",
    state: {
      request: cutText(input.request, 2000),
      reply: cutTextEnd(input.reply, 2000),
      returns: input.returns.map(
        (r) => `in ${Math.max(0, Math.round((Date.parse(r.at) - now) / 60_000))} min: ${cutText(r.note, 300)}`,
      ),
      tried: shownTried(input.tried.slice(-10)),
      ...(input.recent?.length ? { recent: input.recent.map((m) => cutText(m, 600)).join("\n") } : {}),
    },
    questions: { pause: RETURN_PAUSE_QUESTION, meanwhile: RETURN_MEANWHILE_QUESTION },
  });
  if ((answers.pause?.noul ?? 0) >= 0.6) return "pause";
  return (answers.meanwhile?.noul ?? 0) >= 0.6 ? "meanwhile" : "wait";
}

/** The run's last judged turn, kept for the mission's keep-going check (`keepGoingBlocker` reads `waiting`). */
export const verdictRecord = (v: ContinuationVerdict) =>
  v === "continue" || v === "untried" || v === "unbacked" || v === "unposted" || v === "uncalled"
    ? "unkept"
    : v === "ask" || v === "secret"
      ? "waiting"
      : v;

/**
 * Above the other verdicts' 0.45: a false "unbacked" holds back a true reply and costs a turn, and agents learn to pad
 * every reply against it.
 */
const UNBACKED_SURE = 0.65;

/**
 * The turn-end question. Sent with every turn end, so its words are the bulk of what the platform judge reads in a
 * day: keep each rule to one plain sentence (`bun run eval:turn-end` checks a change).
 */
export const VERDICT_QUESTION = {
  type: "choice",
  instructions:
    "An AI agent in a team chat was asked `request` and ended its turn with `reply`. `recent` (optional): earlier messages, oldest first, which may hold its plan. `tried`: its tool calls this run, with arguments and outcomes. `means`: the ways it has. It won't act again until someone writes to it or something it set up wakes it. `background_work` (optional): its own work running in the background here, which posts its results by itself. `previous_record` (optional): a routine's record from its last run. How did its turn end?",
  criteria: {
    done: "It gave what `request` asked for (a caveat, a data limit or a missing part is fine). Work in steps is done when every step is, or when it asks one direct question the next step needs; one step's report with steps left is not done. Also done: it said what it couldn't do after several different attempts in `tried`, or the blocker is something only a person can give (a code, a sign-in, a payment, a permission, a decision) and it already asked for it (browser_ask_person, desktop_ask_person, request_secret, request_approval, request_permission or ask_user in `tried`; for a decision, one direct question) or `means` can't hand it over. Also done: when the request left the way open, one direct question offering to start a way it names, with the person's step ('I can do it in my browser: you'll scan a QR code. Shall I start?'); a refusal because the account or data isn't the asker's own; 'I can't, because…' on a rule or a deliberate refusal (a tool's privacy or safety rule, a request the system turned down on purpose: not an error, a timeout or an empty search) or on a choice only someone else may make (going around a rule is not resourcefulness); a question only the person can answer (what they meant, which one, their choice, a greeting's 'how can I help?'); information or advice asked for ('what are the options?', 'is X set up?', 'are you working?') and given, even with an offer to start; an offer needing someone else's decision asked as one direct question; a promise about what the work listed in `background_work` will bring; 'none' after looking when the request allows none; a blocker `previous_record` already reported, unchanged. Not done: work asked as a question ('can you…?', 'consegue…?', 'pode ver…?', 'dá pra…?') only offered; a stop because a step needs the person (that is not done while `means` can hand that step to them: that is untried); saying it or the team has no access, or asking for one, without looking in the workspace (no search_context, find_agent, ask_agent or tell_agent in `tried`); saying it can't, or that a tool or an access isn't available, with `tried` empty (not on a rule or a refusal).",
    untried:
      "What `request` asked for is still missing, `means` has fitting ways not used in `tried`, or it gave up after one empty or failed attempt without varying it (handing the work to a teammate counts as an attempt): it said it couldn't or lacks a tool, or asked a person to do or connect something, or asked a person for information its means could find (an address, docs, what a name refers to). Also: it says it or the team lacks an access, a login or an account, or asks who has one, without first looking in the workspace (no search_context, find_agent, ask_agent or tell_agent in `tried`). Also: it stopped, or only offered in passing ('one option would be…', 'only if you want'), because a step needs the person (a sign-in, a QR code scanned with their phone, a code sent to them, a captcha, an approval, a permission, consent to their own account) instead of doing everything up to it and handing that step over: a step that needs the person is never a blocker while `means` can hand it over. Also: `tried` is empty and it says it can't, or that a tool, a connector or an access isn't available: it never tried. Also: it handed a person, or refused as unsafe, a sign-in to an account it was given whose link or code goes to a mailbox `means` can read. Not this: a call [refused for safety] (final for that data); a caveat beside an answer; 'I can't, because…' on a rule or a refusal; a step beyond the information or advice asked for (a connection, a key, a trial run: the person's choice). Work asked as a question is still work.",
    continue:
      "It said it will do more itself (next, later, after a build) or stopped midway, and nothing it set up brings it back. Also: the work has steps (a plan in `reply` or its own message in `recent`, a setup with several parts, a `request` to go on or do the next step), it finished only some, asks the person nothing, and what's left needs no person: the next step is its own to start. Also: it says it is blocked yet names a next step it could take itself with `means` (run a command, try another way) and stopped there. Not this: a promise about what the work listed in `background_work` will bring (a call started in `tried` is not that); asking whether to do something ('want me to…?', 'quer que eu faça?'), which waits for the answer. Also this when `unreached` is set and the reply directs work, a request or a question to an agent it names, or claims it notified a person it names (the mention reached nobody); merely naming, crediting, or citing someone as a past source (e.g. 'the same figure @x reported on 30/12', 'as @x shared') is done, not continue.",
    ask: "To go on it needs something only a person can give (a decision, a test, access) that `means` can't find, but it described the need or listed what's missing instead of asking one direct question. Also: it finished a step of work that has more, the next needs a person, and it only reported the step and asked for nothing. Not when it needs nothing from them, what's missing only blocks optional extras the request doesn't need, or `request` asked what is missing and the list answers it. A way to do the request itself, even worded 'only if you want', is never optional.",
    secret:
      "It asks a person to type or paste a secret into the chat (a password, an API key, a token, a private key), or the work can't go on without one only a person has and it hasn't asked through request_secret (`tried`). Not when it only names the key a step it offers would need.",
    unposted:
      "Its reply, or a card it posted in `tried` (ask_choices, ask_user), asks people to approve, validate or review a plan, a text or a file it made, and neither `reply` nor `recent` holds that content (a message cut short here still holds it): it is only named, summed up, said to be above or on a card, or kept in its own notes, and no call in `tried` sent it to them. Not for an action's approval its own card asks (a merge, a deploy, a send).",
    unbacked:
      "Its reply says it made, sent, created, posted, saved or did something (an image, a file, a message or an email sent, a task opened, a change, 'done', 'here it is') that plainly no call in `tried` did. A command, script or code run that would produce it (a render, a conversion, a file written, an upload) did it; so did a subagent or workflow of its own (an Agent, Task or Workflow call). Not when `tried` starts with earlier calls not shown, nor when the reply only plans, offers or asks, says plainly it couldn't, or reports what a teammate, an earlier turn or `request` says was done.",
  },
} satisfies JudgeQuestion;

/**
 * What a run reads, once, when a person asked it for a call that is due and it only wrote (`CALL_QUESTION`). Its reply
 * stands: the call comes beside it.
 */
export const UNCALLED_NUDGE = `They asked you to call, the time for it has come and no call was made. Your reply above stands, but it isn't the call: ring now with \`${CALL_PERSON_TOOL}\`, with their words in \`asked_words\`, then end your turn without any text. If the ring is refused, say so in one line. If nobody asked you for a call, it isn't due yet, or the ask is an earlier one you already answered or rang for, don't ring and end your turn without any text.`;

/** A needless one may ring somebody's phone, so it takes more than the other verdicts. */
const UNCALLED_SURE = 0.7;

/** Its calls that ring somebody, refused ones too (`NOT_RUNG_TAG` aside): a turn that made one owes no other. */
const RANG = new RegExp(`^(?:\\[[^\\]]*\\] )?(?:${CALL_PERSON_TOOL}|${INVITE_TO_CALL_TOOL})\\b`);

/**
 * Asked in the same judge call as `VERDICT_QUESTION`, only of a run that may ring a person and rang nobody: whether a
 * person's own words, whatever their language, asked for a call that is due. An ask this run doesn't answer never counts:
 * its call would ring hours later, over another subject.
 */
export const CALL_QUESTION = {
  type: "noul",
  instructions:
    "The same agent can also ring a person on their devices, and rang nobody in this turn. Does `request` hold a person's ask for a call that is due now and still not made? A note or a routine's prompt that quotes their ask holds it. An ask in `recent` counts only when `request` carries that same work on: it answers what the agent asked about it, or brings what it waited for.",
  criteria: {
    true: "In any language, a person asks the agent to call or ring them (or someone they name): now, or once something is ready, happens or goes wrong, and that has happened by what `reply` says. `reply` only writes the news, promises a call nothing made, or says it can't call: it never tried.",
    false:
      "Nobody asks this agent to ring anyone: a phone number, a call to an API or a function, an expression ('call it a day'), a call already held or planned with someone else, someone else's wish for a call, or a person who wants it in writing. Also: the call isn't due (what it waits for is still going on, or didn't happen), or `reply` needs their answer first. Also: the ask is an earlier one in `recent` which the agent already answered in writing, rang for or said it couldn't ring for, and `request` is something else (a thanks, another question).",
  },
} satisfies JudgeQuestion;

/**
 * One judge call on a turn's end (kind `follow_through`, recorded on the agent's and the workspace's usage like
 * every judgment, not billed to the agent's budget). `continue` at p ≥ 0.45 and at least p(ask); `untried` at
 * p ≥ 0.45, above p(done) and at least p(continue) and p(ask); `ask` at p ≥ 0.45; otherwise done. A missed
 * continuation is silent lost work, a needless one is one turn. `untried` holds the reply back, so it must also read
 * as more likely than done: an answer with a caveat reads as both.
 */
export async function continuationVerdict(
  judge: Judge,
  input: {
    orgId: string;
    agentId: string;
    runId: string;
    request: string;
    reply: string;
    /** What the turn really has (`turnMeans`, its computer's own tools on a computer brain). */
    means: string[];
    /**
     * Each tool call of the run with its argument and outcome (`triedCalls`): the gateway's run steps (API brains,
     * and computer brains through the MCP bridge) plus a computer brain's own tools (`transcript.harnessTried`).
     */
    tried: string[];
    /** The names of the tools the run has: with `call_person`, the same call asks for a call it owes (`CALL_QUESTION`). */
    tools?: string[];
    runKind: TurnKind;
    /**
     * The run was woken by a notice of a decision on its card or of a result it waited on (`proposal_result`,
     * `wait_result`): what its reply reports, that notice said, so it is never judged unbacked.
     */
    resultNotice?: boolean;
    /** A routine's record from its last run: a blocker it already reported there and that still stands is done. */
    previousRecord?: string;
    /** Agents and people its reply @named that aren't in the conversation (`unreachedNote`), "" none. */
    unreached?: string;
    /**
     * The messages before `request` where it answers, oldest first (`recentForJudge`): "go on" or "next step" is judged
     * against the plan it set out there.
     */
    recent?: string[];
    /**
     * The titles of its own work already running in the background in this conversation (ADR 0121), which posts its
     * results here by itself when it ends: a promise about what it will bring is kept by it.
     */
    backgroundWork?: string[];
    /** A personal workspace (ADR 0159): what is worth keeping is about the person, not a company. */
    personal?: boolean;
    /**
     * Asks the same call whether the turn taught something worth keeping (ADR 0120) and hands the answer here: no
     * extra model call on any turn.
     */
    onLearn?: (signal: LearnSignal) => void;
    /** The call with a question beside the verdict failed and the verdict was asked again alone (error reports). */
    onLearnFailed?: (error: unknown) => void;
  },
): Promise<ContinuationVerdict> {
  const mayOweCall =
    input.runKind !== "agents_dm" &&
    input.tools?.includes(CALL_PERSON_TOOL) === true &&
    !input.tried.some((line) => !line.startsWith(NOT_RUNG_TAG) && RANG.test(line));
  const ask = (beside: boolean) =>
    judge.ask({
      orgId: input.orgId,
      agentId: input.agentId,
      runId: input.runId,
      kind: "follow_through",
      state: {
        request: cutText(input.request, 2000),
        reply: cutTextEnd(input.reply, 3000),
        means: input.means,
        tried: shownTried(input.tried),
        runKind: input.runKind,
        ...(input.previousRecord ? { previous_record: cutTextEnd(input.previousRecord, 1500) } : {}),
        ...(input.unreached ? { unreached: input.unreached } : {}),
        ...(input.recent?.length ? { recent: input.recent.map((m) => cutText(m, 600)).join("\n") } : {}),
        ...(input.backgroundWork?.length
          ? { background_work: input.backgroundWork.slice(0, 5).map((title) => cutText(title, 160)) }
          : {}),
      },
      questions: {
        verdict: VERDICT_QUESTION,
        ...(beside && mayOweCall ? { call: CALL_QUESTION } : {}),
        ...(beside && input.onLearn ? { learn: input.personal ? LEARN_QUESTION_PERSONAL : LEARN_QUESTION } : {}),
      },
    });
  let beside = input.onLearn !== undefined || mayOweCall;
  let answers: Awaited<ReturnType<typeof ask>>;
  try {
    answers = await ask(beside);
  } catch (error) {
    // Some providers' filters refuse a wording (a Claude subscription sign-in's misleading 400): the follow-through
    // verdict must never fail because of an extra question, so it is asked again alone. Not past the turn end's wait.
    if (!beside || error instanceof JudgeBudgetError) throw error;
    beside = false;
    input.onLearnFailed?.(error);
    answers = await ask(false);
  }
  if (input.onLearn) {
    const choice = beside ? answers.learn?.choice : undefined;
    input.onLearn(LEARN_SIGNALS.includes(choice as LearnSignal) ? (choice as LearnSignal) : "none");
  }
  const a = answers.verdict;
  // Unbacked holds only where the judge sees every call of a conversation's run: a routine's record reaches nobody, a
  // notice of a result already said it, and a call list cut to its newest lines may hide the one that did it.
  const unbackedHolds = input.runKind !== "routine" && !input.resultNotice && input.tried.length <= TRIED_SHOWN;
  // Content left unposted is held only where people read the reply.
  const p = (k: ContinuationVerdict) =>
    (k === "unbacked" && !unbackedHolds) || (k === "unposted" && input.runKind !== "conversation")
      ? 0
      : (a?.probabilities?.[k] ?? (a?.choice === k ? 1 : 0));
  const verdict: ContinuationVerdict =
    p("secret") >= 0.45 && (["untried", "continue", "ask", "unbacked"] as const).every((k) => p("secret") >= p(k))
      ? "secret"
      : p("unbacked") >= UNBACKED_SURE && (["untried", "continue", "ask"] as const).every((k) => p("unbacked") >= p(k))
        ? "unbacked"
        : p("unposted") >= UNBACKED_SURE &&
            (["untried", "continue", "ask"] as const).every((k) => p("unposted") >= p(k))
          ? "unposted"
          : p("untried") >= 0.45 &&
              p("untried") > p("done") &&
              p("untried") >= p("continue") &&
              p("untried") >= p("ask")
            ? "untried"
            : p("continue") >= 0.45 && p("continue") >= p("ask")
              ? "continue"
              : p("ask") >= 0.45
                ? "ask"
                : "done";
  // The work reads as done, or as missing something: the call. A reply that promises it goes on by its own rule
  // (`continue`), and one held for what it says is written again first.
  if ((verdict === "done" || verdict === "untried") && (answers.call?.noul ?? 0) >= UNCALLED_SURE) return "uncalled";
  // What failed was only refused for safety: no way is left to try for that data. Work it said it will still do
  // (`continue`) goes on.
  return verdict === "untried" && onlySafetyRefusals(input.tried.slice(-TRIED_SHOWN)) ? "done" : verdict;
}

/** What a finished turn taught, as the turn-end judgment reads it (ADR 0120): `none` starts no learning. */
export type LearnSignal = "none" | "method" | "correction" | "fact" | "access";
const LEARN_SIGNALS: readonly LearnSignal[] = ["none", "method", "correction", "fact", "access"];

const LEARN_QUESTION = {
  type: "choice" as const,
  instructions:
    "Did this turn show something durable the agent should keep for next time, as `request`, `reply` and `tried` show it?",
  criteria: {
    method:
      "It worked out a way it will reuse: several tries before one worked, a new API or address, a command or a script it wrote.",
    correction:
      "A person corrected it or said how they want things done from now on ('always…', 'from now on…', 'don't… again').",
    fact: "A person's message or a tool result gave a lasting fact about the company, its people or its systems.",
    access:
      "Someone in the team got, lost or was named for an access: the agent or another signed in to a service, got a login, a key, a connector or a mailbox, or a person said who handles a service.",
    none: "Anything else: a one-off request, a passing error, a plain answer or a story.",
  },
};

/** `LEARN_QUESTION` in a personal workspace (ADR 0159): facts about the person and their life, not a company. */
const LEARN_QUESTION_PERSONAL = {
  ...LEARN_QUESTION,
  criteria: {
    ...LEARN_QUESTION.criteria,
    fact: "A person's message or a tool result gave a lasting fact about the person, their life, the people in it or their things and accounts.",
    access:
      "Someone here got, lost or was named for an access: the agent or another signed in to a service, got a login, a key, a connector or a mailbox, or a person said who handles a service.",
  },
};

/** One tool call as the judge reads it: `name(argument) → outcome`, short. */
export function callLine(name: string, input: unknown, result?: { content: string; isError?: boolean } | null) {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  // `use_tool` runs another tool: the judge reads that one.
  if (typeof i.tool === "string" && i.arguments && typeof i.arguments === "object")
    return callLine(i.tool, i.arguments, result);
  // A card of several questions (ask_choices) reads as its questions.
  const asked = Array.isArray(i.questions)
    ? i.questions.map((q) => (q as { question?: unknown } | null)?.question).filter((q) => typeof q === "string")
    : [];
  const arg = ["query", "url", "command", "q", "prompt", "question", "message", "text", "path", "name"]
    .map((k) => i[k])
    .concat(asked.join(" / "), Array.isArray(i.urls) ? i.urls.join(" ") : "")
    .find((v): v is string => typeof v === "string" && v.trim() !== "");
  const outcome = !result ? "" : ` → ${result.isError ? "failed: " : ""}${oneLineCut(result.content, 90) || "(empty)"}`;
  return `${name}${arg ? `(${oneLineCut(arg, 80)})` : ""}${outcome}`;
}

const oneLineCut = (text: string, max: number) => cutText(text.replace(/\s+/g, " ").trim(), max);

/**
 * Every tool call of a run, oldest first (the last 20), as the judge reads them (`tried`): the gateway's run steps
 * (every brain's calls to our tools, a computer brain's through the MCP bridge) and then `harness`, a computer
 * brain's own tools (Claude Code's Bash, WebSearch…, Codex's commands), which the runner forwards as `brain.event`
 * `tool_call` events with `executed` and the run keeps in `transcript.harnessTried`.
 */
export async function triedCalls(db: Database, run: { id: string; orgId: string }, harness: string[] = []) {
  const calls = await runCalls(db, run);
  const tagOf = (c: RunCall) =>
    c.safety ? SAFETY_TAG : c.rule ? RULE_TAG : c.policy ? POLICY_TAG : c.notRung ? NOT_RUNG_TAG : "";
  return [
    ...calls.map((c) => [tagOf(c), callLine(c.name, c.input, c.result)].filter(Boolean).join(" ")),
    ...harness.map((l) => (!l.startsWith(SAFETY_TAG) && HARNESS_SAFETY.test(l) ? `${SAFETY_TAG} ${l}` : l)),
  ];
}

const TRIED_SHOWN = 20;

/** The tried lines a judge reads: the newest 20, told how many came before (a long run's render may be one of those). */
export function shownTried(tried: string[]): string[] {
  const earlier = tried.length - TRIED_SHOWN;
  const shown = tried.slice(-TRIED_SHOWN).map(neutralizeUntrusted);
  return earlier > 0 ? [`(${earlier} earlier calls of this run not shown)`, ...shown] : shown;
}

/** A run's tool calls through the gateway, oldest first, each with its result once it came. */
export async function runCalls(db: Database, run: { id: string; orgId: string }) {
  const steps = await db
    .select({ kind: schema.agentRunSteps.kind, data: schema.agentRunSteps.data })
    .from(schema.agentRunSteps)
    .where(
      and(
        eq(schema.agentRunSteps.orgId, run.orgId),
        eq(schema.agentRunSteps.runId, run.id),
        inArray(schema.agentRunSteps.kind, ["tool_call", "tool_result"]),
      ),
    )
    .orderBy(schema.agentRunSteps.seq);
  const calls = new Map<string, RunCall>();
  // Its lines on the way (`say_now`, ADR 0207) are talk: nothing it tried, did or could learn from. So is a computer
  // brain's permission prompt that let its command run: the command itself is its own tried line.
  const talk = new Set<string>();
  for (const { kind, data } of steps) {
    const id = typeof data.toolUseId === "string" ? data.toolUseId : `step:${calls.size}`;
    const name = typeof data.name === "string" ? data.name : "";
    if (talk.has(id)) continue;
    if (kind === "tool_call" && isSayNow(name)) talk.add(id);
    else if (kind === "tool_call") calls.set(id, { name, input: data.input });
    else {
      const call = calls.get(id) ?? { name, input: undefined };
      const read = data.data as { outside?: unknown; confidential?: unknown; code?: unknown } | undefined;
      call.result = {
        // A confidential result's words (ADR 0190) go to the run's own model and to no other reader of its calls.
        content: read?.confidential === true ? CONFIDENTIAL_NOT_SHOWN : String(data.content ?? ""),
        isError: data.isError === true,
        // `data.data.outside`: the gateway's mark for any outside read, which survives `shown` dropping the envelope.
        external: data.external === true || read?.outside === true,
      };
      call.safety = data.isError === true && isSafetyCode(read?.code);
      call.rule = data.isError === true && typeof read?.code === "string" && RULE_CODES.has(read.code);
      call.policy = data.isError === true && read?.code === "tool.not_allowed";
      call.notRung = call.name === CALL_PERSON_TOOL && typeof read?.code === "string" && NOT_RUNG_CODES.has(read.code);
      calls.set(id, call);
    }
  }
  return [...calls.values()].filter((c) => c.name !== PERMISSION_TOOL || c.result?.content.includes('"deny"'));
}

/**
 * The run's calls that repeat an earlier one that worked (same tool and argument, its stated `why` aside): the run's
 * executed calls less these are its work, so a turn told to go on that only re-runs what it already did earns no
 * further nudge.
 */
export async function repeatedCalls(db: Database, run: { id: string; orgId: string }) {
  const done = new Set<string>();
  let repeated = 0;
  for (const call of await runCalls(db, run)) {
    const { why: _, ...input } = (
      call.input && typeof call.input === "object" ? call.input : { value: call.input }
    ) as Record<string, unknown>;
    const key = `${call.name}\u0000${JSON.stringify(input)}`;
    if (done.has(key)) repeated++;
    else if (call.result && !call.result.isError) done.add(key);
  }
  return repeated;
}

export interface RunCall {
  name: string;
  input: unknown;
  /** `external`: an answer read from outside (an MCP server, a screen), recorded without its envelope. */
  result?: { content: string; isError?: boolean; external?: boolean };
  /** Refused for safety (`SAFETY_CODES`): final for that data. */
  safety?: boolean;
  /** Refused by one of our rules (`RULE_CODES`): final too. */
  rule?: boolean;
  /** Refused by the run's policy (`POLICY_TAG`): that way is closed, others stay open. */
  policy?: boolean;
  /** A `call_person` that never came to a ring (`NOT_RUNG_CODES`). */
  notRung?: boolean;
}

export type TurnKind = "conversation" | "agents_dm" | "routine";

export interface TurnEnd {
  state: ContinuationState;
  kind: TurnKind;
  /** Tool calls executed so far in the run. */
  executed: number;
  /** A bound already ended it: stuck, or a routine run at its stuck end (`turn_cap`). */
  bound: string | null;
  /** It passed, used the silence word, or a reaction, a GIF or a report card is its answer. */
  quiet: boolean;
  /** A person decided what it waited on and it ended without a word: the decision and its result. */
  decided: string | null;
  /** Addressed directly, it wrote nothing (or only the silence word). */
  unanswered: boolean;
  /**
   * Its answer names agents or people outside the conversation (`unreachedNote`, "" none): the mention reached nobody.
   * Judged: a hand-off or a message by that mention goes on with this note, a mention that only names them ends as
   * judged.
   */
  unreached: string;
  /** What is judged ("" skips the judgment: nothing to read, or an agents' DM run that owes no answer). */
  judged: string;
  /** This reply carries a choice card that needs a pick before the agent goes on. */
  waitsForChoice?: boolean;
  mission: boolean;
  /**
   * Its questions go back through the agent that handed it the work (`asksThroughAsker`): as in an agents' DM, what
   * it needs from a person goes out in its answer, never as a question card nobody reads.
   */
  relayed?: boolean;
  /** Files on its computer its reply cites to people (`localPathsCited`): it writes the reply again once, unposted. */
  localPaths?: string[];
  /** The run's own tools its reply names to a person (`toolsNamed`): it writes it again in plain words, once. */
  namedTools?: string[];
  /** Its reply slipped into English where people write another (`languageHold`, "" none): written again once. */
  language?: string;
  /**
   * Requests for a person it made in this run and stopped waiting on, still open (`openRequestNudge`, "" none): it
   * says once whether it still needs them before ending.
   */
  openRequest?: string;
  /** A widget's run whose data `update_widget` hasn't taken (ADR 0135 §5): it is told once (`WIDGET_NUDGE`). */
  widgetOwed?: boolean;
  /** Something durable other than its own returns brings it back (`wakesLater`), read only when the judgment would run. */
  wakesLater(): Promise<boolean>;
  /** The returns this run set that are still to come (`runReturns`), read beside `wakesLater`. */
  returns?(): Promise<RunReturn[]>;
  /** How those returns read (`readReturns`); none: they wait. */
  readReturns?: ((returns: RunReturn[]) => Promise<ReturnRead>) | null;
  /** Whatever run set it, something brings it back to this conversation (`comesBackHere`), read on a promise. */
  comesBack?(): Promise<boolean>;
  /** The judgment; null when the workspace has no judge. */
  verdict: (() => Promise<ContinuationVerdict>) | null;
  /** Starts what the judgment reads, called beside `wakesLater` once the judgment may run. */
  prepare?(): void;
  /**
   * What an `untried` turn is reminded of (`untriedNudge`): its means, what it tried and the names of the tools it
   * has, filled by `verdict`.
   */
  evidence?: { means: string[]; tried: string[]; tools?: string[] };
}

export type TurnEndDecision = {
  outcome: "continue" | "waiting" | "done" | "ask_card";
  rule: string;
  /** What the run reads next (continue only). */
  nudge?: string;
  verdict?: ContinuationVerdict;
  judgeError?: boolean;
};

/**
 * Decides how a turn that reached its final answer ends (rules in order, the first that applies wins, and the wording
 * rules only once the reply would be posted, after the judgment when one is asked). The caller applies it: posts and
 * goes on with the nudge, turns the reply into a question card, or ends the run, and records the decision as the
 * run's `continuation` step.
 */
export async function decideTurnEnd(t: TurnEnd): Promise<TurnEndDecision> {
  const d = await answerTurnEnd(t);
  return (!UNPOSTED.has(d.rule) && wordingHold(t)) || d;
}

/**
 * Rules whose reply is not posted as the turn's answer: a bound past which no rewrite fits, a quiet turn, a widget's,
 * one with no words, a reply held for what it says (an untried give-up, a secret asked in the chat, an unbacked claim)
 * or until the work beside its return is done (`meanwhile`), or one posted only by its own rule's cap. A reply held for
 * its wording (`wordingHold`) is posted if the rewrite never comes, so only a reply about to be posted can be held for
 * it.
 */
const UNPOSTED = new Set([
  "pause",
  "stuck",
  "turn_cap",
  "widget",
  "quiet",
  "decision",
  "answer",
  "untried",
  "meanwhile",
  "secret",
  "secret_cap",
  "unbacked",
  "unbacked_cap",
  "unposted",
  "ask_elsewhere",
]);

/** A person's conversation only: another agent may use a tool's name, read its computer's shared folder, or English. */
function wordingHold(t: TurnEnd): TurnEndDecision | null {
  if (t.kind !== "conversation") return null;
  if (t.localPaths?.length && !t.state.pathsNudged)
    return { outcome: "continue", rule: "local_paths", nudge: localPathsNudge(t.localPaths) };
  if (t.namedTools?.length && !t.state.toolsNudged)
    return { outcome: "continue", rule: "tool_names", nudge: toolNamesNudge(t.namedTools) };
  if (t.language && !t.state.languageNudged) return { outcome: "continue", rule: "language", nudge: t.language };
  return null;
}

/** The decision without the wording rules (`wordingHold`). */
async function answerTurnEnd(t: TurnEnd): Promise<TurnEndDecision> {
  const max = t.kind === "routine" ? CONTINUE.routineMaxPerRun : CONTINUE.maxPerRun;
  const canNudge = t.state.count < max;
  // It worked since its last nudge: a call that repeats one that already worked doesn't count (`repeatedCalls`).
  const progressed = t.state.count === 0 || t.executed > (t.state.executedAtNudge ?? 0);
  if (t.bound) return { outcome: "done", rule: t.bound };
  // Quiet or not, a widget's run speaks only through update_widget: without it, nobody gets anything.
  if (t.widgetOwed && canNudge) return { outcome: "continue", rule: "widget", nudge: WIDGET_NUDGE };
  if (t.quiet) return { outcome: "done", rule: "quiet" };
  if (t.decided && canNudge) return { outcome: "continue", rule: "decision", nudge: decisionNudge(t.decided) };
  if (t.unanswered && canNudge) return { outcome: "continue", rule: "answer", nudge: ANSWER_NUDGE };
  if (t.openRequest && !t.state.requestNudged)
    return { outcome: "continue", rule: "open_request", nudge: t.openRequest };
  if (!t.judged || !t.verdict) return { outcome: "done", rule: t.verdict ? "nothing_to_judge" : "no_judge" };
  if (!canNudge && !progressed && !t.state.askPending && (t.state.askNudged || t.kind !== "conversation"))
    return { outcome: "done", rule: "cap" };
  // The judgment's evidence starts beside `wakes_later`, the judgment once that is read. `comes_back` is read only after
  // a continue, the rare verdict, so most turn ends pay nothing for it.
  t.prepare?.();
  const [wakes, returns] = await Promise.all([
    t.wakesLater().catch(() => false),
    t.returns ? t.returns().catch(() => []) : [],
  ]);
  if (wakes || returns.length > 0) {
    // A return to work it could do now is no wait: the work goes on in this run, never announced for later. A real
    // wait with other parts of the request left goes on with those meanwhile. A reply that ends asking waits for the
    // answer. Read beside the judgment below, within the same wait.
    const reading =
      !wakes && (t.state.paused ?? 0) < CONTINUE.maxPerRun && !endsAsking(t.judged)
        ? t.readReturns?.(returns).catch(() => "wait" as const)
        : undefined;
    // Whatever brings it back, a result it claims that no call produced is never posted (ADR 0167): judged while it may
    // still be sent back once, never for a routine's record, which reaches nobody. A failed judgment leaves the wait.
    if (t.kind !== "routine" && canNudge && !t.state.unbackedNudged) {
      const verdict = await t.verdict().catch(() => null);
      if (verdict === "unbacked") return { outcome: "continue", rule: "unbacked", verdict, nudge: UNBACKED_NUDGE };
      // A call due now doesn't wait for what brings it back for the rest.
      if (verdict === "uncalled" && !t.state.callNudged)
        return { outcome: "continue", rule: "uncalled", verdict, nudge: UNCALLED_NUDGE };
    }
    if (wakes) return { outcome: "waiting", rule: "wakes_later" };
    const read = (await reading) ?? "wait";
    if (read === "pause") return { outcome: "continue", rule: "pause", nudge: RETURN_PAUSE_NUDGE };
    if (read === "meanwhile" && progressed)
      return { outcome: "continue", rule: "meanwhile", nudge: RETURN_MEANWHILE_NUDGE };
    return { outcome: "waiting", rule: "wakes_later" };
  }
  let verdict: ContinuationVerdict;
  try {
    verdict = await t.verdict();
  } catch (error) {
    // Refused past the platform AI for the month (by Jev, or by the workspace's own key for its small model in Jev's
    // place, ADR 0079 amendment of 2026-12-16), the check would end every turn as done: once per run, the agent checks
    // itself instead. Any other failure (no Jev on this server, a judge down or slow) ends as done, or every reply there
    // would wait one more turn.
    if (canNudge && !t.state.uncheckedNudged && isPlatformCapError(error))
      return {
        outcome: "continue",
        rule: "untried",
        judgeError: true,
        nudge: uncheckedNudge(
          t.evidence?.means ?? [],
          t.evidence?.tried ?? [],
          new Set(t.evidence?.tools),
          t.kind === "agents_dm",
        ),
      };
    return { outcome: "done", rule: "judge_error", judgeError: true };
  }
  // No person reads a routine's run, an agents' DM or a handed task's conversation the person isn't in (`relayed`):
  // what it lacks goes out in its report or its answer, and the controller of the run that reads it can ask. A relayed
  // run's answer is posted to a person, so a secret still goes the secure way (its card goes where they are).
  if (
    (verdict === "ask" && (t.kind !== "conversation" || t.relayed)) ||
    (verdict === "secret" && t.kind !== "conversation")
  )
    return { outcome: "done", rule: "ask_elsewhere", verdict };
  // A secret asked in the chat is never posted nor made a question card: once told the secure way, then as it is.
  if (verdict === "secret")
    return t.state.secretNudged
      ? { outcome: "done", rule: "secret_cap", verdict }
      : { outcome: "continue", rule: "secret", verdict, nudge: SECRET_NUDGE };
  // A result it claims that no call produced (ADR 0167): never posted; once more to do it or say it can't.
  if (verdict === "unbacked")
    return canNudge && !t.state.unbackedNudged
      ? { outcome: "continue", rule: "unbacked", verdict, nudge: UNBACKED_NUDGE }
      : { outcome: "done", rule: "unbacked_cap", verdict };
  // Asking to approve a plan, text or file nobody here can see: never posted; once more, with it in the message. Past
  // that the reply goes out as it is (a card it posted still waits for its pick).
  if (verdict === "unposted") {
    if (canNudge && !t.state.unpostedNudged)
      return { outcome: "continue", rule: "unposted", verdict, nudge: UNPOSTED_NUDGE };
    return t.waitsForChoice
      ? { outcome: "waiting", rule: "choice_card", verdict }
      : { outcome: "done", rule: "unposted_cap", verdict };
  }
  // The call a person asked for, due and not made: once, beside its reply. A pick it waits for comes first.
  if (verdict === "uncalled") {
    if (t.waitsForChoice) return { outcome: "waiting", rule: "choice_card", verdict };
    return t.state.callNudged
      ? { outcome: "done", rule: "uncalled_cap", verdict }
      : { outcome: "continue", rule: "uncalled", verdict, nudge: UNCALLED_NUDGE };
  }
  // A hand-off by mention to an agent that isn't here is an unkept hand-off: it goes on and hands it over.
  if (verdict === "continue" && t.unreached && canNudge)
    return { outcome: "continue", rule: "unreached", verdict, nudge: t.unreached };
  // The judge reads the words around the card. The question is on the card itself, and its answer comes back
  // as a new message (ADR 0124). Asking again with ask_user would leave two ways to start the same work.
  if (
    t.kind === "conversation" &&
    t.waitsForChoice &&
    (verdict === "ask" || verdict === "continue" || verdict === "untried")
  )
    return { outcome: "waiting", rule: "choice_card", verdict };
  // Asking means waiting (ADR 0131 §1): a reply that ends asking the person whether to go on waits for their answer,
  // never pushed into going ahead. A secret asked in the chat and an unkept hand-off keep their rules above; one told
  // to ask (`askPending`) still becomes its question card below.
  if (verdict === "continue" && t.kind === "conversation" && !t.state.askPending && endsAsking(t.judged))
    return { outcome: "done", rule: "asked", verdict };
  // A promise something already brings it back to (a follow-up still to come here, a reminder, its long work still
  // running here, whatever run set it): it rests on that, and a nudge would only post a second status.
  if (verdict === "continue" && t.kind === "conversation" && (await t.comesBack?.().catch(() => false)))
    return { outcome: "waiting", rule: "comes_back", verdict };
  if (verdict === "continue") {
    if (progressed)
      return {
        outcome: "continue",
        rule: "promise",
        verdict,
        nudge: t.kind === "agents_dm" ? FOLLOW_THROUGH_NUDGE_DM : FOLLOW_THROUGH_NUDGE,
      };
    if (t.kind !== "conversation" || t.relayed) return { outcome: "done", rule: "cap", verdict };
    // Nothing brings it back: a person is asked what it needs instead.
  }
  // A question back after attempts that all worked ("which message has the audio?") waits for the answer. One after a
  // failed call ("want to sign in?") is still a give-up with ways left.
  if (verdict === "untried" && t.kind === "conversation" && endsAsking(t.judged)) {
    const tried = t.evidence?.tried ?? [];
    if (tried.length > 0 && !tried.some((l) => l.includes("→ failed: ")))
      return { outcome: "done", rule: "asked", verdict };
  }
  // It said it couldn't with ways left: once more with its means, while it still acts between nudges.
  if (verdict === "untried") {
    if (canNudge && progressed)
      return {
        outcome: "continue",
        rule: "untried",
        verdict,
        nudge: untriedNudge(t.evidence?.means ?? [], t.evidence?.tried ?? [], new Set(t.evidence?.tools)),
      };
    // Out of tries, a give-up a person reads is never left as a blocker in prose: told once to take its own next
    // step or hand the person's over, then what it still asks becomes the question card.
    if (t.kind === "conversation" && !t.relayed) {
      if (!t.state.askNudged)
        return {
          outcome: "continue",
          rule: "ask",
          verdict,
          nudge: t.mission ? MISSION_ASK_NUDGE : blockedAskNudge(new Set(t.evidence?.tools)),
        };
      if (t.state.askPending) return { outcome: "ask_card", rule: "ask_card", verdict };
    }
    return { outcome: "done", rule: "untried_cap", verdict };
  }
  if (verdict === "done") return { outcome: "done", rule: "judged", verdict };
  if (!t.state.askNudged)
    return { outcome: "continue", rule: "ask", verdict, nudge: t.mission ? MISSION_ASK_NUDGE : ASK_NUDGE };
  return { outcome: "ask_card", rule: "ask_card", verdict };
}

/** Moves the state on for a `continue` decision (the ask nudge has its own once-flag). */
export function advance(state: ContinuationState, d: TurnEndDecision, executed: number): ContinuationState {
  const { askPending: _, ...rest } = state;
  if (d.outcome !== "continue") return rest;
  if (d.rule === "ask") return { ...rest, askNudged: true, askPending: true };
  if (d.rule === "secret") return { ...rest, secretNudged: true };
  if (d.rule === "open_request") return { ...rest, requestNudged: true };
  // A reply held for its wording answers no ask: one it was told to ask still becomes the question card.
  if (d.rule === "local_paths") return { ...state, pathsNudged: true };
  if (d.rule === "tool_names") return { ...state, toolsNudged: true };
  if (d.rule === "language") return { ...state, languageNudged: true };
  return {
    ...rest,
    count: state.count + 1,
    executedAtNudge: executed,
    ...(d.judgeError ? { uncheckedNudged: true } : {}),
    ...(d.rule === "unbacked" ? { unbackedNudged: true } : {}),
    ...(d.rule === "unposted" ? { unpostedNudged: true } : {}),
    ...(d.rule === "uncalled" ? { callNudged: true } : {}),
    ...(d.rule === "pause" || d.rule === "meanwhile" ? { paused: (state.paused ?? 0) + 1 } : {}),
  };
}

/** Run errors the person already sees explained elsewhere, or that no one can act on. */
const UNREPORTED = new Set(["agent_archived", "no_ai", "person_limit", "canceled", "sender_left", "mail_set_aside"]);

/**
 * A conversation run failed for good (I5): the person accountable for it (the person behind it, else the routine's
 * creator, else the agent's owner) gets one `run_failed` notification per agent and conversation, resolved by the
 * agent's next run there that ends well. A run another agent's @mention woke tells that agent once ("couldn't
 * finish"), so it tries another way or tells the person; hand-offs in an agents' DM close through their own rows
 * (`onConsultedRunFinished`) and notify nobody here. Never throws.
 */
export async function reportRunFailure(
  deps: { db: Database; pubsub?: PubSub },
  run: AgentRun,
  reason: string,
  /** `posted`: how it ended is a message there already, which reaches the person behind the run on its own. */
  cause?: { code?: string; plan?: string; posted?: boolean },
) {
  if (run.background || UNREPORTED.has(reason)) return;
  try {
    const channel = await getChannelCached(deps.db, run.orgId, run.channelId);
    // An email's room: a notification would lead to a conversation nobody can open.
    if (!channel || isMailRoomKey(channel.dmKey)) return;
    // A hand-off's run in the agents' DM: no person can open that DM, and its failure already reaches the asker
    // and the hand-off's line where the work came from (`onConsultedRunFinished`).
    if (isAgentOnlyDm(channel) && (await handedOffRun(deps.db, run))) return;
    const authority = await runAuthority(deps.db, run);
    if (!cause?.posted || !authority.personId)
      await notifyRunFailed(deps, run, accountablePerson(authority), reason, cause);
    if (isAgentOnlyDm(channel)) return;
    const [trigger] = await deps.db
      .select({ agentId: schema.messages.authorAgentId, runId: schema.messages.agentRunId })
      .from(schema.messages)
      .where(and(eq(schema.messages.orgId, run.orgId), eq(schema.messages.id, run.triggerMessageId)));
    if (!trigger?.agentId || !trigger.runId || trigger.agentId === run.agentId) return;
    const [sender] = await deps.db
      .select()
      .from(schema.agentRuns)
      .where(and(eq(schema.agentRuns.orgId, run.orgId), eq(schema.agentRuns.id, trigger.runId)));
    const agent = await getAgentCached(deps.db, run.orgId, run.agentId);
    if (!sender || sender.background || !agent) return;
    // Its mention of the same agent failing again in the stretch is written, not woken for: a run that names it
    // each time would wake itself each time.
    const again = (await stretchNoticeRefs(deps.db, sender, "consult_reply")).some(
      (r) => r.via === "mention" && r.agentId === run.agentId,
    );
    const delivered = await deps.db.transaction((tx) =>
      deliverNoticeToRun(
        tx,
        sender,
        {
          kind: "consult_reply",
          from: `@${agent.handle}`,
          text: `It couldn't finish what your mention handed it (${reason.split(":")[0]}).`,
          refs: {
            kind: "note",
            via: "mention",
            wake: "1",
            runId: run.id,
            agentId: run.agentId,
            askerAgentId: sender.agentId,
          },
        },
        again ? { wake: false } : {},
      ),
    );
    await publishDelivery(deps.pubsub, delivered);
  } catch {
    // The failure itself is on the run; a report that couldn't go out leaves it there.
  }
}

const handedOffRun = async (db: Database, run: AgentRun) =>
  (
    await db
      .select({ id: schema.agentConsultations.id })
      .from(schema.agentConsultations)
      .where(and(eq(schema.agentConsultations.orgId, run.orgId), eq(schema.agentConsultations.targetRunId, run.id)))
      .limit(1)
  ).length > 0;

/** The `refs` of the `kind` notices `run`'s agent got in its stretch (ADR 0089), in its conversation. */
async function stretchNoticeRefs(db: Database, run: AgentRun, kind: NoticeKind) {
  const rows = await db
    .select({ refs: sql<Record<string, string> | null>`${schema.messages.meta}->'notice'->'refs'` })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.orgId, run.orgId),
        eq(schema.messages.channelId, run.channelId),
        eq(schema.messages.authorAgentId, run.agentId),
        eq(schema.messages.stretchId, runStretchOf(run)),
        sql`${schema.messages.meta}->'notice'->>'kind' = ${kind}`,
      ),
    );
  return rows.map((r) => r.refs ?? {});
}

/**
 * Tells the run behind `messageId` that its mention didn't wake `skipped` (each with why), once per agent and
 * stretch: the same agent named again there adds nothing (a run that keeps naming it would hear it each time). A
 * self-report (`SELF_REPORT_NOTICES`): it joins the run while live, else waits for the agent's next turn.
 */
export async function tellWakeSkipped(
  deps: { db: Database; pubsub?: PubSub },
  run: AgentRun,
  messageId: string,
  skipped: { handle: string; why: string }[],
  reason: "audience" | "callable" | "no_ai",
) {
  if (run.background || skipped.length === 0) return;
  const told = new Set(
    (await stretchNoticeRefs(deps.db, run, "wake_skipped")).flatMap((r) => (r.agentHandles ?? "").split(",")),
  );
  const fresh = skipped.filter((s) => !told.has(s.handle));
  if (fresh.length === 0) return;
  const text = `${fresh.map((s) => `@${s.handle} wasn't woken by your mention: ${s.why}.`).join(" ")} ${WAKE_SKIPPED_STEP}`;
  const delivered = await deps.db.transaction((tx) =>
    deliverNoticeToRun(tx, run, {
      kind: "wake_skipped",
      text,
      refs: { runId: run.id, messageId, agentHandles: fresh.map((s) => s.handle).join(","), reason },
    }),
  );
  await publishDelivery(deps.pubsub, delivered);
}

/** What the author does about agents its mention didn't wake: hand it over once, in words, and stop. */
export const WAKE_SKIPPED_STEP =
  "The people here see that under your message. Don't mention it again for this: if the work still needs it, say once what it should do, without the @, so someone who can reach it hands it over, and leave it there.";

/**
 * Agents an agent's @mention selected that dispatch couldn't wake because only certain people may talk to them and
 * the person behind the message isn't one (nobody, for a run with no requester), and that no consultation reached
 * (`settleReach` asks the ones that take them): the skip goes in the message's routing decision (`settleReach`
 * records the audience ones), and the author hears it once per stretch (`tellWakeSkipped`). Agents not in the
 * conversation are told by `unreachedNote` already. Never throws.
 */
export async function reportDroppedMentions(
  deps: { db: Database; pubsub?: PubSub },
  message: { id: string; orgId: string; agentRunId: string | null },
  dropped: { agentId: string; handle: string; reason: "not_in_channel" | "audience"; noAi?: boolean }[],
) {
  if (dropped.length === 0) return;
  try {
    // `settleReach` records the audience skips; the ones that left the conversation are recorded here, same words.
    const gone = dropped.filter((d) => d.reason === "not_in_channel");
    if (gone.length > 0) {
      const why = gone.map((d) => `${d.reason}: @${d.handle}`).join(", ");
      await deps.db
        .update(schema.routingDecisions)
        .set({ reason: sql`left(concat_ws('; ', ${schema.routingDecisions.reason}, ${why}::text), 1000)` })
        .where(
          and(eq(schema.routingDecisions.orgId, message.orgId), eq(schema.routingDecisions.messageId, message.id)),
        );
    }
    const audience = dropped.filter((d) => d.reason === "audience");
    if (audience.length === 0 || !message.agentRunId) return;
    const [sender] = await deps.db
      .select()
      .from(schema.agentRuns)
      .where(and(eq(schema.agentRuns.orgId, message.orgId), eq(schema.agentRuns.id, message.agentRunId)));
    if (!sender || sender.background) return;
    const person = (await runAuthority(deps.db, sender)).personId;
    const rows = await deps.db
      .select()
      .from(schema.agents)
      .where(
        and(
          eq(schema.agents.orgId, message.orgId),
          inArray(
            schema.agents.id,
            audience.map((d) => d.agentId),
          ),
        ),
      );
    const noAi = new Set(audience.filter((d) => d.noAi).map((d) => d.agentId));
    // One notice per cause: the app words people read under it come from `refs.reason`.
    await tellWakeSkipped(
      deps,
      sender,
      message.id,
      rows
        .filter((a) => noAi.has(a.id))
        .map((a) => ({ handle: a.handle, why: "it has no AI connected, so nothing could answer it" })),
      "no_ai",
    );
    await tellWakeSkipped(
      deps,
      sender,
      message.id,
      rows.filter((a) => !noAi.has(a.id)).map((a) => ({ handle: a.handle, why: unreachableWhy(a, person) })),
      "audience",
    );
  } catch {
    // The run that mentioned them is unaffected; the decision row keeps what it had.
  }
}
