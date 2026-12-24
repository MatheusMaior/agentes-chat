// The fake `claude` where it speaks in a call (`fake-claude.mjs` loads this for `--no-session-persistence` with
// stream-json input). As Claude Code 2.1.357 does: `init` on every message and never before one; `usage` of an
// interrupted answer all zeros while `modelUsage` adds up over the process; an interrupt before the message's `init`
// acknowledged and lost; a message that comes meanwhile waits. Each message it reads goes to $FAKE_CLAUDE_LOG
// (`content`). The message's <now> drives it: "SLOW" streams a word every 80 ms, a moment after it
// read the message; "CRASH" dies before a word (once, by a marker file beside the log), "HALF" after one; "DEAF" never
// stops for an interrupt; "BIG" says its conversation grew by 30,000 tokens.
// $FAKE_CLAUDE_EXTRA_TOOL adds a tool to `init`.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const MODEL = "claude-fake-voice";
const log = process.env.FAKE_CLAUDE_LOG;
const total = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
const say = (o) => process.stdout.write(`${JSON.stringify({ ...o, session_id: "s", parent_tool_use_id: null })}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let stopped = null;
let answered = 0;

async function answer(content) {
  const text =
    typeof content === "string"
      ? content
      : content
          .filter((b) => b.type === "text")
          .map((b) => b.text)
          .join("\n");
  if (log) appendFileSync(log, `${JSON.stringify({ pid: process.pid, content })}\n`);
  const order = text.slice(text.lastIndexOf("<now>"));
  await sleep(order.includes("SLOW") ? 60 : 5);
  const extra = process.env.FAKE_CLAUDE_EXTRA_TOOL;
  say({
    type: "system",
    subtype: "init",
    tools: extra ? [extra] : [],
    mcp_servers: [],
    claude_code_version: "2.1.357",
  });
  stopped = null;
  const marker = log && path.join(path.dirname(log), "crashed");
  if (order.includes("CRASH") && !existsSync(marker)) {
    writeFileSync(marker, "");
    process.stderr.write("Error: the fake one crashed\n");
    process.exit(3);
  }
  answered++;
  const words = order.includes("SLOW")
    ? "one two three four five six seven eight nine ten".split(" ")
    : ["answer", `${answered}`];
  const id = `msg-${process.pid}-${answered}`;
  say({ type: "stream_event", event: { type: "message_start", message: { id, model: MODEL } } });
  let said = "";
  for (const w of words) {
    if (stopped && !order.includes("DEAF")) break;
    const t = said ? ` ${w}` : w;
    said += t;
    say({
      type: "stream_event",
      event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } },
    });
    if (order.includes("HALF")) await sleep(60).then(() => process.exit(4));
    if (order.includes("SLOW") || order.includes("DEAF")) await sleep(80);
  }
  if (order.includes("DEAF")) await sleep(60_000);
  const usage = {
    input_tokens: 4,
    output_tokens: said.split(" ").length,
    cache_read_input_tokens: 1000 * answered + (order.includes("BIG") ? 30_000 : 0),
    cache_creation_input_tokens: 100,
  };
  total.inputTokens += usage.input_tokens;
  total.outputTokens += usage.output_tokens;
  total.cacheReadInputTokens += usage.cache_read_input_tokens;
  total.cacheCreationInputTokens += usage.cache_creation_input_tokens;
  say({
    type: "assistant",
    message: { id, model: MODEL, content: [{ type: "text", text: said }], usage: { ...usage, output_tokens: 1 } },
  });
  const modelUsage = { [MODEL]: { ...total } };
  if (stopped) {
    say({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] },
    });
    const none = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    say({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      terminal_reason: "aborted_streaming",
      usage: none,
      modelUsage,
    });
  } else say({ type: "result", subtype: "success", is_error: false, result: said, num_turns: 1, usage, modelUsage });
}

export function speak() {
  let last = Promise.resolve();
  const input = createInterface({ input: process.stdin });
  input.on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.type === "control_request") {
      // Lost when it comes before the message's `init`, which clears it.
      stopped = msg.request.subtype;
      say({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } });
    } else last = last.then(() => answer(msg.message.content));
  });
  input.on("close", () => void last.then(() => process.exit(0)));
}
