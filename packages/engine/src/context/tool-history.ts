import type { ContentBlock, ModelMessage } from "@agenteschat/providers";

/** Text off the prompt, stored on the run's transcript. No images, provider blocks or other messages. */
export interface SavedTool {
  id: string;
  name: string;
  input: Record<string, unknown>;
  content: string;
  isError?: boolean;
}

export const expandableId = (id: string) => /^[\w.:-]{1,128}$/.test(id);
export const savedResultEnd = (id: string) => `[Middle omitted. Try expand ${id} for the saved text.]`;
const shortened = (result: Extract<ContentBlock, { type: "tool_result" }>) =>
  result.content.endsWith(savedResultEnd(result.toolUseId)) || result.content.includes("\n[Removed to save space:");
// A transcript is written at every turn. Bound both its extra bytes and the number of small calls to look through.
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_CALLS = 256;

/** Keep the newest text results. A placeholder already removed from the prompt never replaces its original. */
export function saveTools(
  previous: readonly SavedTool[],
  messages: ModelMessage[],
  only?: ReadonlySet<string>,
): SavedTool[] {
  const calls = new Map<string, Extract<ContentBlock, { type: "tool_use" }>>();
  const kept = new Map(previous.map((t) => [t.id, t]));
  for (const m of messages) {
    if (typeof m.content === "string") continue;
    for (const b of m.content) {
      if (b.type === "tool_use" && expandableId(b.id) && (!only || only.has(b.id))) calls.set(b.id, b);
      if (b.type !== "tool_result" || !b.content || kept.has(b.toolUseId) || shortened(b)) continue;
      const call = calls.get(b.toolUseId);
      if (!call || call.name === "expand") continue;
      const { id, name, input } = call;
      kept.set(id, { id, name, input, content: b.content, ...(b.isError ? { isError: true } : {}) });
    }
  }
  return boundedTools([...kept.values()]);
}

export function boundedTools(tools: SavedTool[]) {
  const out: SavedTool[] = [];
  // Each result is charged one separator below. Reserve the remaining byte for the array brackets.
  let remaining = MAX_BYTES - 1;
  const seen = new Set<string>();
  for (let i = tools.length - 1; i >= 0; i--) {
    const t = tools[i] as SavedTool;
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    const bytes = Buffer.byteLength(JSON.stringify(t)) + 1;
    if (bytes > remaining) continue;
    remaining -= bytes;
    out.push(t);
    if (out.length === MAX_CALLS) break;
  }
  return out.reverse();
}

/** The summary can still read a result shortened on an earlier turn. */
export function restoreTools(messages: ModelMessage[], saved: readonly SavedTool[]): ModelMessage[] {
  if (!saved.length) return messages;
  const results = new Map(saved.map((t) => [t.id, t.content]));
  return messages.map((m) =>
    typeof m.content === "string"
      ? m
      : {
          ...m,
          content: m.content.map((b) => {
            if (b.type !== "tool_result" || !shortened(b)) return b;
            const content = results.get(b.toolUseId);
            return content ? { ...b, content } : b;
          }),
        },
  );
}

/** A short index on the summary gives the model the exact ids it can open. */
export function toolIndex(saved: readonly SavedTool[]): string {
  const lines: string[] = [];
  let room = 4000;
  for (let i = saved.length - 1; i >= 0; i--) {
    const t = saved[i] as SavedTool;
    const line = `- ${t.id} · ${t.name}${t.isError ? " (error)" : ""}`;
    room -= line.length + 1;
    if (room < 0) break;
    lines.push(line);
  }
  return lines.length
    ? `## Saved tool results (use expand with item_id for details)\n${lines.reverse().join("\n")}`
    : "";
}
