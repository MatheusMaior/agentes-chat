import { expect, test } from "bun:test";
import {
  COMPATIBLE_MAX_TOOLS,
  ProviderError,
  providerCause,
  REFUSED_TOOL_CAP_MS,
  rememberToolCap,
  toolCapKey,
  toolCountRefusal,
  toolLimitOf,
} from "../src";

const CUSTOM = "custom:3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d:some-model";

test("toolLimitOf: APIs that speak Chat Completions for servers we don't know take a capped list, the others none", () => {
  expect(toolLimitOf(CUSTOM)).toBe(COMPATIBLE_MAX_TOOLS);
  expect(toolLimitOf("~anthropic/claude-sonnet-latest")).toBe(COMPATIBLE_MAX_TOOLS);
  expect(toolLimitOf("claude-sonnet-5-5")).toBeNull();
  expect(toolLimitOf("no-such-model")).toBeNull();
});

test("toolCountRefusal: the limit a refusal names, a number below what was sent, and null for other refusals", () => {
  const refused = (said: string, status = 400) =>
    new ProviderError(`provider rejected the request (${status}): ${said}`, false, status, undefined, said);
  expect(toolCountRefusal(refused("Too many tools: at most 150 per request"), 212)).toEqual({ max: 150 });
  expect(
    toolCountRefusal(
      refused("Invalid 'tools': array too long. Expected an array with maximum length 128, but got 200 instead."),
      200,
    ),
  ).toEqual({ max: 128 });
  // No number below what was sent: the caller picks one.
  expect(toolCountRefusal(refused("too many tools in the request"), 90)).toEqual({ max: null });
  expect(toolCountRefusal(refused("model not found"), 212)).toBeNull();
  expect(toolCountRefusal(refused("Too many tools: at most 150 per request", 500), 212)).toBeNull();
  // A reply that broke mid-stream was taken: nothing says the list was refused.
  const mid = refused("Too many tools: at most 150 per request");
  mid.partial = { inputTokens: null, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: null, outputChars: 3 };
  expect(toolCountRefusal(mid, 212)).toBeNull();
});

test("a refused cap is kept for its key and model for some hours, never above the API's own", () => {
  const now = 1_800_000_000_000;
  const key = toolCapKey({ orgId: "org-a", credentialId: "cred-a", model: CUSTOM });
  // A workspace endpoint's model names its key: the agent's key doesn't change whose cap it is.
  expect(key).toBe(toolCapKey({ orgId: "org-b", credentialId: null, model: CUSTOM }));
  expect(toolCapKey({ orgId: "org-a", credentialId: null, model: "gpt-x" })).not.toBe(
    toolCapKey({ orgId: "org-a", credentialId: "cred-a", model: "gpt-x" }),
  );
  rememberToolCap(key, 128, now);
  expect(toolLimitOf(CUSTOM, key, now + 1000)).toBe(128);
  expect(toolLimitOf(CUSTOM, "other|key", now + 1000)).toBe(COMPATIBLE_MAX_TOOLS);
  expect(toolLimitOf(CUSTOM, key, now + REFUSED_TOOL_CAP_MS + 1)).toBe(COMPATIBLE_MAX_TOOLS);
  // An API with no cap of its own takes the refused one.
  const direct = toolCapKey({ orgId: "org-a", credentialId: "cred-a", model: "claude-sonnet-5-5" });
  rememberToolCap(direct, 64, now);
  expect(toolLimitOf("claude-sonnet-5-5", direct, now)).toBe(64);
});

test("a refusal for the tool count is its own cause, which the run's failure line names", () => {
  const refused = (said: string, status = 400) =>
    providerCause(
      new ProviderError(`provider rejected the request (${status}): ${said}`, false, status, undefined, said),
    );
  expect(refused("Too many tools: at most 150 per request")).toBe("too_many_tools");
  expect(refused("Too many tools: at most 150 per request", 429)).toBe("rate_limit");
  expect(refused("model not found")).toBe("model_unavailable");
});
