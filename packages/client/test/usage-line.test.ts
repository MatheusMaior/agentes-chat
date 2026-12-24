import { expect, test } from "bun:test";
import type { TFunction } from "i18next";
import { usageLine } from "../src/lib/chat";

const t = ((_: string, o: { value: string }) => `${o.value} tokens`) as unknown as TFunction;
const line = (model: string, modelLabel?: string) =>
  usageLine(t, "en", { model, inputTokens: 1000, outputTokens: 240 }, { modelLabel });

test("a model off the server's list reads as its catalog row would on it, Claude or not", () => {
  expect(line("claude-opus-5-6")).toBe("opus 5.6 · 1,240 tokens");
  expect(line("gpt-6.2-sol")).toBe("gpt-6.2 sol · 1,240 tokens");
  expect(line("gpt-6.2-sol", "GPT-6.2 Sol")).toBe(line("gpt-6.2-sol"));
  expect(line("zeta-large-1")).toBe("zeta-large-1 · 1,240 tokens");
});
