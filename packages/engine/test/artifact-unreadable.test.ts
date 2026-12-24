import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { createArtifact, getArtifact, getArtifactsBatch, NotFoundError } from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const person = (userId: string) => ({ type: "person" as const, userId });

describe("a card whose stored file no longer reads", () => {
  test("is left out of a conversation's cards, like a missing file, and the others still show", async () => {
    f = await setup();
    const by = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    const table = (title: string) =>
      createArtifact(f.artifactDeps, by, f.org.id, {
        title,
        content: { kind: "table", columns: ["Mês"], rows: [["Março"]] },
      });
    const kept = await table("Vendas");
    const broken = await table("Metas");
    // A write lost in a crash: the file keeps its size, its bytes all zeros.
    const [v] = await f.db
      .select()
      .from(schema.artifactVersions)
      .where(eq(schema.artifactVersions.artifactId, broken.id));
    if (!v) throw new Error("no version");
    const store = await f.artifactDeps.blobs.forConfig(f.org.id, v.storageConfigId);
    const stored = await store.get(v.blobKey);
    await store.put(v.blobKey, new Uint8Array(stored?.body.length ?? 1), { contentType: "application/json" });

    const cards = await getArtifactsBatch(f.artifactDeps, f.owner.id, f.org.id, [{ id: broken.id }, { id: kept.id }]);
    expect(cards.map((c) => c.id)).toEqual([kept.id]);
    await expect(getArtifact(f.artifactDeps, person(f.owner.id), f.org.id, broken.id)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
