import { redactCommon } from "@agenteschat/adapters";
import type { schema } from "@agenteschat/db";
import { z } from "zod";
import { cutText } from "../format";
import type { CodingStep } from "./provider";
import { stepBody } from "./source";

/**
 * T3 Code's activity, item by item, in the words the apps draw (ADR 0320): what a step did and to what. A command's
 * output, a tool's result and the code of an edit never leave this file. Codex and Claude report the same work in
 * different items, so both read alike here.
 */
export const t3Item = z.object({
  position: z.number().int(),
  itemId: z.string().min(1).max(1024),
  visibility: z.string().nullish(),
  sourceThreadId: z.string().nullish(),
  creationSource: z.string().nullish(),
  type: z.string(),
  fileOperation: z.string().nullish(),
  status: z.string().nullish(),
  title: z.string().nullish(),
  commandDescription: z.string().nullish(),
  commandInput: z.string().nullish(),
  text: z.string().nullish(),
  textTruncated: z.boolean().nullish(),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type T3Item = z.infer<typeof t3Item>;

const LABEL = 120;
type Did = Pick<CodingStep, "kind" | "label"> & Partial<CodingStep>;

const finished = new Set(["completed", "failed", "cancelled", "interrupted"]);
/** Its position is read again until it settles: T3 updates an item in place. */
export const unsettled = (item: T3Item) => !!item.status && !finished.has(item.status);

const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
/** A path whole: it is what opens the file. */
const pathLabel = (raw: string, root?: string | null) => cutText(redactCommon(oneLine(projectFile(raw, root))), 400);
/** One line, without credentials, whole words. */
function label(text: string | null | undefined) {
  const line = redactCommon(oneLine(text ?? ""));
  if (line.length <= LABEL) return line;
  const cut = line.slice(0, LABEL + 1);
  return cut.slice(0, cut.lastIndexOf(" ") > 40 ? cut.lastIndexOf(" ") : LABEL).trimEnd();
}

/** Inside the project, its path there. Anywhere else a folder of the computer stays private: the name alone. */
export function projectFile(raw: string, root: string | null | undefined): string {
  const path = raw
    .trim()
    .replaceAll("\\", "/")
    .replace(/^"(.*)"$/, "$1");
  const base = root?.replaceAll("\\", "/").replace(/\/+$/, "");
  if (base && path.startsWith(`${base}/`)) return path.slice(base.length + 1);
  if (/^(?:\/|~|[a-z]:\/|\.\.\/)/i.test(path)) return path.split("/").filter(Boolean).at(-1) ?? "";
  return path.replace(/^\.\//, "");
}

/** `\s` in a JSON text that may be cut anywhere: the value of the first of these keys, whole. */
function field(json: string, ...names: string[]): string | undefined {
  for (const name of names) {
    const found = new RegExp(`"${name}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(json)?.[1];
    if (!found) continue;
    try {
      const value: unknown = JSON.parse(found);
      if (typeof value === "string" && value.trim()) return value;
    } catch {
      // A cut escape: the next name may be whole.
    }
  }
}

/** Splits a shell line at `&&`, `||`, `;` and `|`, outside quotes. */
function pieces(command: string) {
  const out: { text: string; piped: boolean }[] = [];
  let quote = "";
  let text = "";
  let piped = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i] as string;
    if (quote) {
      if (c === "\\" && quote === '"') text += c + (command[++i] ?? "");
      else {
        if (c === quote) quote = "";
        text += c;
      }
    } else if (c === "'" || c === '"') {
      quote = c;
      text += c;
    } else if (c === "\n" || c === ";" || c === "|" || (c === "&" && command[i + 1] === "&")) {
      out.push({ text: text.trim(), piped });
      piped = c === "|" && command[i + 1] !== "|";
      if (command[i + 1] === c) i++;
      text = "";
    } else text += c;
  }
  out.push({ text: text.trim(), piped });
  return out.filter((p) => p.text);
}

const words = (text: string) =>
  [...text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
const quiet = /^(?:cd|export|set|source|pushd|popd|true|echo|sleep|mkdir|:)\b/;

/**
 * A command in the words of what it is for: `sed -n 1,80p src/a.ts` reads src/a.ts, `rg total src` searches "total",
 * anything else runs. Only its first part that does something is shown.
 */
export function readCommand(input: string, root?: string | null, described?: string | null): Did {
  // Codex runs everything through a shell of its own.
  const inner = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/.exec(input.trim())?.[2];
  const parts = pieces((inner ?? input).replace(/\\\n/g, " ")).filter((p) => !p.piped);
  if (parts.some((p) => /^gh pr create\b/.test(p.text))) return { kind: "ship", label: "" };
  const main = parts.find((p) => !quiet.test(p.text));
  if (!main) return { kind: "run", label: label(described) };
  const text = main.text.replace(/^(?:[A-Z_][A-Z0-9_]*=\S*\s+)+/, "");
  const [name = "", ...args] = words(text);
  const plain = args.filter((a) => !a.startsWith("-") && !/^\d*[<>]/.test(a));
  if (/^(?:cat|head|tail|nl|bat|less|sed)$/.test(name) && !args.includes("-i") && !text.includes("<<")) {
    const file = plain.at(-1);
    if (file && /[./]/.test(file) && !/^\d/.test(file)) return { kind: "read", label: pathLabel(file, root) };
  }
  if (/^(?:rg|grep|egrep|ag|fgrep)$/.test(name) || (name === "git" && args[0] === "grep")) {
    const asked = name === "git" ? plain[1] : plain[0];
    if (asked) return { kind: "search", label: label(asked) };
  }
  if (/^(?:ls|find|tree|fd)$/.test(name)) return { kind: "search", label: label(projectFile(plain[0] ?? "", root)) };
  const short = text.replaceAll(/\s*\d?>\s*&?\S+/g, "").trim();
  // The agent's own few words beat a long command.
  if (short.length > 60 && described?.trim()) return { kind: "run", label: label(described) };
  const shown = root ? short.replaceAll(`${root.replace(/\/+$/, "")}/`, "") : short;
  return {
    kind: "run",
    label: label(shown.replaceAll(/(?<=^|\s)\/(?:home|Users|root|tmp|var|private)\/\S*\/([^\s/]+)/g, "$1")),
  };
}

/** Tools that only organize the agent's own turn. */
const own =
  /^(?:TodoWrite|ToolSearch|ExitPlanMode|EnterPlanMode|Skill|BashOutput|KillShell|TaskOutput|TaskStop|ScheduleWakeup|update_plan|write_stdin)$/;

function dynamicTool(item: T3Item, root?: string | null): Did | null {
  const json = item.text ?? "";
  const tool = field(json, "toolName") ?? "";
  if (own.test(tool)) return null;
  // Only its input: a result may repeat the same names.
  const input = json.split(/\n {2}"output"\s*:/)[0] ?? "";
  const path = field(input, "file_path", "notebook_path", "path");
  if (/^(?:Read|NotebookRead|read_file|view_image)$/i.test(tool))
    return { kind: "read", label: pathLabel(path ?? item.title ?? "", root) };
  if (/^(?:Grep|Glob|LS|list_dir|grep_files)$/i.test(tool))
    return { kind: "search", label: label(field(input, "pattern", "query") ?? projectFile(path ?? "", root)) };
  if (/^(?:WebFetch|WebSearch|web_search|open_page)$/i.test(tool)) {
    const url = field(input, "url");
    const site = url && URL.canParse(url) ? new URL(url).host : undefined;
    return { kind: "web", label: label(field(input, "query") ?? site) };
  }
  if (/^(?:Task|Agent|spawn_agent)$/.test(tool)) return { kind: "agent", label: label(field(input, "description")) };
  const name =
    tool
      .replace(/^mcp__(.+?)__/, "")
      .split("/")
      .at(-1) ?? "";
  if (/^(?:create_pull_request|pull_request_create)$/.test(name)) return { kind: "ship", label: "" };
  return name ? { kind: "tool", label: label(name.replaceAll(/[_-]+/g, " ")) } : null;
}

const asked = z.array(z.object({ id: z.string().nullish(), question: z.string().min(1) })).min(1);
const answered = z.object({ answers: z.record(z.string(), z.unknown()), questions: asked });

/** What was asked, and what was answered there (`label`). A form cut in the middle is not shown. */
function question(text: string): Did | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const done = answered.safeParse(json).data;
  const questions = done?.questions ?? asked.safeParse(json).data;
  if (!questions) return null;
  const answers = Object.values(done?.answers ?? {})
    .flat()
    .filter((a): a is string => typeof a === "string");
  return {
    kind: "say",
    label: cutText(redactCommon(oneLine(answers.join(", "))), 400),
    body: stepBody(questions.map((q) => q.question).join("\n")),
  };
}

type Change = NonNullable<schema.CodingStepChange>;
const changes = new Set<string>(["create", "edit", "delete", "move"]);

function fileChange(item: T3Item, root?: string | null): Did {
  const [file = "", counts = "", ...rest] = (item.text ?? "").split("\n");
  const known = /^\+(\d+) -(\d+)$/.exec(counts);
  const code = known ? rest : [counts, ...rest];
  const count = (sign: string) => code.filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3))).length;
  const unified = code.some((l) => l.startsWith("@@"));
  const change = item.fileOperation && changes.has(item.fileOperation) ? (item.fileOperation as Change) : "edit";
  return {
    kind: "edit",
    label: pathLabel(file, root),
    change,
    additions: known ? Number(known[1]) : unified ? count("+") : 0,
    deletions: known ? Number(known[2]) : unified ? count("-") : 0,
  };
}

function did(item: T3Item, root?: string | null): Did | null {
  const text = item.text ?? "";
  switch (item.type) {
    case "assistant_message":
      return text.trim() ? { kind: "say", label: "", body: stepBody(text) } : null;
    case "user_message":
      return text.trim()
        ? { kind: "me", label: item.creationSource === "mcp" ? "mcp" : "", body: stepBody(text) }
        : null;
    case "user_input_request":
      return question(text);
    case "file_change":
      return fileChange(item, root);
    case "command_execution": {
      // An older T3 Code only sends "$ command\noutput": past the first line it could be output, which stays there.
      const [first = "", more] = item.commandInput == null ? text.replace(/^\$ /, "").split("\n") : [item.commandInput];
      // Half a word at the cut could be half a credential.
      const whole = item.textTruncated && more === undefined ? first.replace(/\S*$/, "") : first;
      return readCommand(whole, root, item.commandDescription);
    }
    case "file_search":
      return { kind: "search", label: label(field(text, "pattern")) };
    case "web_search":
      return { kind: "web", label: label(/"patterns"\s*:\s*\[\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1]) };
    case "subagent":
      return { kind: "agent", label: label(item.title) };
    case "dynamic_tool":
      return dynamicTool(item, root);
    default:
      return null;
  }
}

/** A step of the thread itself, or null for what isn't work: thinking, plans, checkpoints and the like. */
export function t3Step(item: T3Item, threadId: string, root?: string | null): CodingStep | null {
  if ((item.visibility && item.visibility !== "local") || (item.sourceThreadId && item.sourceThreadId !== threadId))
    return null;
  const step = did(item, root);
  if (!step) return null;
  return {
    position: item.position,
    itemId: item.itemId,
    status: unsettled(item) ? "running" : item.status === "failed" ? "failed" : "done",
    additions: 0,
    deletions: 0,
    at: item.updatedAt,
    ...step,
  };
}

/** An edit as a patch: T3's own, or a new file's text turned into one. */
export function t3Patch(text: string, root?: string | null): { path: string; patch: string } | null {
  const [file = "", counts = "", ...rest] = text.split("\n");
  if (!file.trim()) return null;
  const code = /^\+\d+ -\d+$/.test(counts) ? rest : [counts, ...rest];
  const from = code.findIndex((l) => l.startsWith("@@"));
  const path = projectFile(file, root);
  if (from >= 0) return { path, patch: code.slice(from).join("\n") };
  if (!code.join("").trim()) return { path, patch: "" };
  return { path, patch: [`@@ -0,0 +1,${code.length} @@`, ...code.map((l) => `+${l}`)].join("\n") };
}
