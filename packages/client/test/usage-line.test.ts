import { expect, test } from "bun:test";
import type { TFunction } from "i18next";
import { messageUsage, usageLine } from "../src/lib/chat";

const t = ((key: string, o?: { value?: string; name?: string }) =>
  o?.value ? `${o.value} tokens` : o?.name ? `${o.name}'s account` : key) as unknown as TFunction;
const line = (model: string, modelLabel?: string) =>
  usageLine(t, "en", { model, inputTokens: 1000, outputTokens: 240 }, { modelLabel });

test("a model off the server's list reads as its catalog row would on it, Claude or not", () => {
  expect(line("claude-opus-5-6")).toBe("opus 5.6 · 1,240 tokens");
  expect(line("gpt-6.2-sol")).toBe("gpt-6.2 sol · 1,240 tokens");
  expect(line("gpt-6.2-sol", "GPT-6.2 Sol")).toBe(line("gpt-6.2-sol"));
  expect(line("zeta-large-1")).toBe("zeta-large-1 · 1,240 tokens");
});

test("who paid comes last: the plan and its owner, or the key", () => {
  const paid = (paidBy: object) =>
    usageLine(
      t,
      "en",
      messageUsage({ usage: { model: "claude-opus-5-6", inputTokens: 1, outputTokens: 1, paidBy } }) as never,
    );
  expect(paid({ plan: "Claude · Max", owner: "Ana Prado" })).toBe(
    "opus 5.6 · 2 tokens · Claude · Max · Ana Prado's account",
  );
  expect(paid({ plan: null, owner: null })).toBe("opus 5.6 · 2 tokens · connectors.apiKey");
});
