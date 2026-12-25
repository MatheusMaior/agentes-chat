/** The keys a `use_tool` call names its tool by: ours first, then how models spell it when they guess. */
const TOOL_KEYS = ["tool", "ToolName", "toolName", "tool_name", "name"] as const;
/** The keys a `use_tool` call gives the tool's input by, the same way. */
const ARGUMENT_KEYS = ["arguments", "Arguments", "args", "input", "parameters"] as const;

const objectOf = (value: unknown): Record<string, unknown> | null => {
  if (typeof value === "string" && value.trim().startsWith("{")) {
    try {
      return objectOf(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
};

/**
 * The tool a `use_tool` call names and its input. Models don't all spell the schema's keys (`{"ToolName": …,
 * "Arguments": {…}}`), nor give the input as an object (a JSON string of one): read as the call meant it, never as a
 * tool named "".
 */
export function useToolInput(input: Record<string, unknown>): { named: string; args: Record<string, unknown> } {
  const key = TOOL_KEYS.find((k) => typeof input[k] === "string" && (input[k] as string).trim());
  const named = key ? (input[key] as string).trim() : "";
  for (const k of ARGUMENT_KEYS) {
    const args = objectOf(input[k]);
    if (args) return { named, args };
  }
  return { named, args: {} };
}

/** How long a tool call through a computer may take besides its command's own time: an upload of a large file. */
export const TOOL_CALL_TIMEOUT_MS = 6 * 60_000;
/** The longest a call's own time (`timeout_seconds`) may be. */
export const COMMAND_MAX_SECONDS = 3600;
/** The longest a command given no time runs: a workspace's own default never passes it. */
const COMMAND_DEFAULT_SECONDS = 600;
const COMMAND_TOOL = /(^|_)(run_code|run_skill_script|phone_flow)$/;
const USE_TOOL = /(^|_)use_tool$/;

/**
 * How long a tool call through a computer is waited for: a command answers when it ends, so its own time comes on top
 * of what any call gets (`base`). Given up on sooner, it goes on running with nobody to hear its result, and the agent
 * runs it again beside itself.
 */
export function toolCallTimeoutMs(tool: string, input: unknown, base = TOOL_CALL_TIMEOUT_MS): number {
  let name = tool;
  let args = objectOf(input) ?? {};
  // A directory's `use_tool` may name another's.
  for (let hop = 0; hop < 3 && USE_TOOL.test(name); hop++) ({ named: name, args } = useToolInput(args));
  const asked = args.timeout_seconds;
  const seconds =
    typeof asked === "number" && asked > 0
      ? Math.min(asked, COMMAND_MAX_SECONDS)
      : COMMAND_TOOL.test(name)
        ? COMMAND_DEFAULT_SECONDS
        : 0;
  return base + seconds * 1000;
}
