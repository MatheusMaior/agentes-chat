import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ModelInfo } from "../packages/providers/src/catalog";
import { insertRows, newModels, renderRow, summary } from "./model-catalog";

const DAY = 86_400;
const NOW = 1_800_000_000;

const listed = (id: string, created: number, pricing: Record<string, unknown> = {}) => ({
  id,
  name: `Maker: ${id.split("/")[1]}`,
  created,
  context_length: 400_000,
  architecture: { output_modalities: ["text"] },
  endpoints: ["/api/v1/chat/completions"],
  supported_parameters: ["tools", "structured_outputs"],
  reasoning: { supported_efforts: ["high", "low"] },
  top_provider: { max_completion_tokens: 64_000 },
  pricing: { prompt: "0.000003", completion: "0.000015", input_cache_read: "0.0000003", ...pricing },
});

const row = (provider: ModelInfo["provider"]): ModelInfo => ({
  provider,
  label: "Known",
  prices: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
  serverSideFallback: false,
});

const catalog: Record<string, ModelInfo> = {
  "claude-opus-8-5": row("anthropic"),
  "gpt-9-nova": row("openai"),
};

const body = {
  data: [
    listed("anthropic/claude-opus-8.5", NOW - 30 * DAY),
    listed("anthropic/claude-opus-9.1", NOW - DAY),
    // Older than the newest Claude row already carried: left out on purpose.
    listed("anthropic/claude-legacy-2", NOW - 40 * DAY),
    listed("anthropic/claude-opus-9.1:extended", NOW - DAY),
    listed("~anthropic/claude-opus-latest", NOW - DAY),
    listed("anthropic/claude-opus-9.1-0101", NOW - DAY),
    // The id is written into catalog.ts in a comment: parseOpenRouterModels's id shape keeps a line break out.
    listed("anthropic/claude-opus-9.2\nprocess.exit(1)", NOW - DAY),
    listed("openai/gpt-9-nova", NOW - 10 * DAY),
    listed("openai/gpt-9.1-nova", NOW - 2 * DAY, { overrides: [{ min_prompt_tokens: 272_001, prompt: "0.000006" }] }),
    listed("openai/gpt-9.1-skipped", NOW - 2 * DAY),
    // No catalog row of the provider: the last 60 days count.
    listed("z-ai/glm-9", NOW - 5 * DAY),
    listed("z-ai/glm-8", NOW - 90 * DAY),
    // No API provider here.
    listed("x-ai/grok-9", NOW - DAY),
  ],
};

test("only models newer than the provider's newest carried row, not carried, not ignored, not variants", () => {
  const found = newModels(body, catalog, ["openai/gpt-9.1-skipped"], NOW * 1000);
  expect(found.map((m) => [m.id, m.source])).toEqual([
    ["glm-9", "z-ai/glm-9"],
    ["gpt-9.1-nova", "openai/gpt-9.1-nova"],
    ["claude-opus-9-1", "anthropic/claude-opus-9.1"],
  ]);
  const [glm, nova, claude] = found;
  expect(claude?.info).toEqual({
    provider: "anthropic",
    label: "claude-opus-9.1",
    prices: { input: 3000, output: 15000, cacheRead: 300, cacheWrite: 3000 },
    contextWindow: 400_000,
    maxOutputTokens: 64_000,
    serverSideFallback: false,
  });
  expect(nova?.info).toMatchObject({ provider: "openai", reasoning: true });
  expect(nova?.info.longContext).toEqual({
    aboveInputTokens: 272_000,
    prices: { input: 6000, output: 15000, cacheRead: 300, cacheWrite: 6000 },
  });
  expect(glm?.info.provider).toBe("zai");
  expect(
    newModels(body, { ...catalog, "glm-9": row("zai"), "claude-opus-9-1": row("anthropic") }, [], NOW * 1000),
  ).toEqual(
    newModels(body, catalog, [], NOW * 1000).filter((m) => m.source !== "z-ai/glm-9" && !m.id.startsWith("claude")),
  );
});

test("a row renders as catalog source and lands after its provider's last row", () => {
  const nova = newModels(body, catalog, [], NOW * 1000).find((m) => m.id === "gpt-9.1-nova");
  if (!nova) throw new Error("no model");
  expect(renderRow(nova)).toBe(
    [
      "  // New on OpenRouter's public list, added for review: check the id, prices and window on the provider's own page,",
      "  // then set tier, recommended, efforts and the rest by hand. Listed as `openai/gpt-9.1-nova` on 2027-01-13.",
      '  "gpt-9.1-nova": {',
      '    provider: "openai",',
      '    label: "gpt-9.1-nova",',
      "    prices: { input: 3000, output: 15_000, cacheRead: 300, cacheWrite: 3000 },",
      "    longContext: {",
      "      aboveInputTokens: 272_000,",
      "      prices: { input: 6000, output: 15_000, cacheRead: 300, cacheWrite: 6000 },",
      "    },",
      "    contextWindow: 400_000,",
      "    maxOutputTokens: 64_000,",
      "    serverSideFallback: false,",
      "    reasoning: true,",
      "  },",
      "",
    ].join("\n"),
  );
  const source = [
    "export const MODEL_CATALOG: Record<string, ModelInfo> = {",
    '  "a": {',
    '    provider: "openai",',
    "  },",
    '  "b": {',
    '    provider: "gemini",',
    "  },",
    "};",
    "",
  ].join("\n");
  const out = insertRows(source, [nova, { ...nova, id: "z", info: { ...nova.info, provider: "deepseek" } }]);
  expect(out.indexOf('"gpt-9.1-nova"')).toBeGreaterThan(out.indexOf('"a"'));
  expect(out.indexOf('"gpt-9.1-nova"')).toBeLessThan(out.indexOf('"b"'));
  expect(out.indexOf('"z"')).toBeGreaterThan(out.indexOf('"b"'));
  expect(out.endsWith("  },\n};\n")).toBe(true);
});

test("rows go into the real catalog's source inside the table, and the summary lists each", () => {
  const file = readFileSync(path.join(import.meta.dir, "../packages/providers/src/catalog.ts"), "utf8");
  const found = newModels(body, catalog, [], NOW * 1000);
  const out = insertRows(file, found);
  const table = out.slice(
    out.indexOf("export const MODEL_CATALOG"),
    out.indexOf("\n};\n", out.indexOf("export const MODEL_CATALOG")),
  );
  for (const m of found) expect(table).toContain(renderRow(m));
  expect(out.indexOf('"claude-opus-9-1"')).toBeLessThan(out.indexOf('provider: "openai"'));
  expect(summary(found)).toContain(
    "| anthropic | `claude-opus-9-1` | claude-opus-9.1 | $3 / $15 | 400_000 | `anthropic/claude-opus-9.1` |",
  );
});

test("a MiniMax model gets MiniMax's own id, each word capitalized", () => {
  const minimax = { data: [listed("minimax/minimax-m9.1-flash", NOW - DAY)] };
  expect(newModels(minimax, catalog, [], NOW * 1000).map((m) => [m.id, m.info.provider])).toEqual([
    ["MiniMax-M9.1-Flash", "minimax"],
  ]);
  // Already carried under MiniMax's spelling: not new.
  expect(newModels(minimax, { "MiniMax-M9.1-Flash": row("minimax") }, [], NOW * 1000)).toEqual([]);
});
