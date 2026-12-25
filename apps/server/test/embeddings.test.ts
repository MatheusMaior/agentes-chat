import { expect, test } from "bun:test";
import { testConfig } from "@agenteschat/config";
import { embeddingsOf } from "../src/engine";

test("a second embeddings server is used only when set, beside a first one, and for the same model", () => {
  const first = { EMBEDDINGS_PROVIDER: "openai", EMBEDDINGS_URL: "https://first.example.com/v1" } as const;
  const second = {
    EMBEDDINGS_FALLBACK_URL: "https://second.example.com/v1",
    EMBEDDINGS_FALLBACK_API_KEY: "second-key",
    EMBEDDINGS_FALLBACK_MODEL: "@cf/qwen/qwen3-embedding-0.6b",
  };
  expect(embeddingsOf(testConfig(first))).not.toHaveProperty("fallback");
  expect(embeddingsOf(testConfig(second))).toBeUndefined();
  expect(embeddingsOf(testConfig({ ...first, ...second }))?.fallback).toMatchObject({
    apiKey: "second-key",
    provider: { model: "Qwen/Qwen3-Embedding-0.6B", servedAs: "@cf/qwen/qwen3-embedding-0.6b" },
  });
  const other = embeddingsOf(testConfig({ ...first, ...second, EMBEDDINGS_FALLBACK_MODEL: "@cf/baai/bge-m3" }));
  expect(other?.provider.model).toBe("Qwen/Qwen3-Embedding-0.6B");
  expect(other).not.toHaveProperty("fallback");
});
