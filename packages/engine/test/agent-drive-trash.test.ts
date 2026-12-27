import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  type ActionServices,
  addChannelMember,
  createArtifact,
  deleteArtifact,
  drainOutbox,
  getArtifact,
  grantScopes,
  indexSource,
  listFolders,
  NotFoundError,
  postPersonMessage,
  type ToolContext,
  undoAgentAction,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const DRIVE = ["drive:read", "drive:write"].map((scope) => ({ connectionId: null, scope }));
const owner = () => ({ type: "person" as const, userId: f.owner.id });
const idOf = (content: unknown) => /artifact ([0-9a-f-]{36})/.exec(String(content))?.[1] ?? "";

async function drive(options: Parameters<typeof setup>[0] = {}) {
  f = await setup({ artifactTools: true, ...options });
  await grantScopes(f.db, f.org.id, f.agent.id, DRIVE);
}

async function member(name: string) {
  const m = await addMember(f.db, f.org.id, "member", name);
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: m.id });
  return m;
}

/** `userId` asks @dev in #general: the run's tool context, and its calls through the Tool Gateway. */
async function runFor(userId: string) {
  const trigger = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, f.general.id, {
    body: "@dev oi",
  });
  await drainOutbox(f.db, f.handlers);
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.agentId, f.agent.id), eq(schema.agentRuns.triggerMessageId, trigger.id)));
  if (!run) throw new Error("no run");
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: run.agentId,
    runId: run.id,
    channelId: run.channelId,
    threadRootId: run.threadRootId,
    triggerMessageId: run.triggerMessageId,
    background: run.background,
  };
  const invoke = (name: string, input: Record<string, unknown>) =>
    f.tools?.invoke(ctx, { toolUseId: crypto.randomUUID(), name, input });
  const call = async (name: string, input: Record<string, unknown>) => {
    const outcome = await invoke(name, input);
    if (outcome?.type !== "result") throw new Error(`expected a result, got ${outcome?.type}`);
    return outcome.output;
  };
  const receipts = () => f.db.select().from(schema.agentActions).where(eq(schema.agentActions.runId, run.id));
  return { ctx, call, invoke, receipts };
}

const services = (): ActionServices => ({ artifacts: { blobs: f.artifactDeps.blobs } });

describe("agents and the Drive's trash", () => {
  test("an agent deletes a file it made: in the trash, audited as the agent, a receipt with Undo, restore_files brings it back", async () => {
    await drive();
    const bia = await member("bia");
    const r = await runFor(bia.id);
    const id = idOf(
      (await r.call("create_artifact", { title: "Draft", kind: "document", markdown: "# Draft" })).content,
    );

    const out = await r.call("delete_files", { artifact_ids: [id] });
    expect(out.isError).toBeUndefined();
    expect(out.content).toBe(
      `Moved 1 file to the trash: "Draft". They stay in the Drive's trash 30 days: restore_files brings them back.`,
    );
    await expect(getArtifact(f.artifactDeps, owner(), f.org.id, id)).rejects.toBeInstanceOf(NotFoundError);
    const [audit] = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "artifact.deleted"));
    expect(audit).toMatchObject({
      actorType: "agent",
      actorId: f.agent.id,
      runId: r.ctx.runId,
      onBehalfOfUserId: bia.id,
    });

    // The reply's receipt is the right hand's own for a file, so the person who asked undoes it.
    const [receipt] = await r.receipts();
    expect(receipt).toMatchObject({
      kind: "workspace.changed",
      requestedByUserId: bia.id,
      params: { action: "drive_file", title: "Draft", variant: "delete" },
    });
    await undoAgentAction({ db: f.db, pubsub: f.pubsub, services: services() }, bia.id, f.org.id, receipt?.id ?? "");
    expect((await getArtifact(f.artifactDeps, owner(), f.org.id, id)).title).toBe("Draft");

    await r.call("delete_files", { artifact_ids: [id] });
    const trash = await r.call("list_artifacts", { in_trash: true });
    expect(trash.content).toContain(`${id} "Draft"`);
    expect(trash.content).toContain("; in the trash");
    expect((await r.call("restore_files", { artifact_ids: [id] })).content).toBe('Restored 1 file: "Draft".');
    expect((await r.call("list_artifacts", { in_trash: true })).content).toBe("No file you can reach is in the trash.");
    expect((await r.receipts()).map((a) => a.params.variant)).toEqual(["delete", "delete", "restore"]);
    const restored = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "artifact.restored"));
    expect(restored.map((a) => a.actorType).sort()).toEqual(["agent", "person"]);
  });

  test("an agent deletes only what the person who asked may delete themselves, and never what it only reads", async () => {
    await drive();
    const [bia, caio] = [await member("bia"), await member("caio")];
    const doc = (title: string) =>
      createArtifact(f.artifactDeps, { type: "person", userId: bia.id }, f.org.id, {
        title,
        channelId: f.general.id,
        content: { kind: "document", markdown: `# ${title}` },
      });
    const plan = await doc("Plan");
    // Caio may not delete Bia's file, so the agent he asks may not either.
    const forCaio = await runFor(caio.id);
    const refused = await forCaio.call("delete_files", { artifact_ids: [plan.id] });
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain("the person who asked you is none of them");
    const forBia = await runFor(bia.id);
    expect((await forBia.call("delete_files", { artifact_ids: [plan.id] })).content).toContain('the trash: "Plan"');

    // A file the agent made for Bia is hers to delete, not Caio's: the agent having made it changes nothing, so no
    // Undo is ever left that the person who asked can't use.
    const made = idOf(
      (await forBia.call("create_artifact", { title: "Bia's notes", kind: "document", markdown: "x" })).content,
    );
    const notCaio = await forCaio.call("delete_files", { artifact_ids: [made] });
    expect(notCaio.isError).toBe(true);
    expect(notCaio.content).toContain("the person who asked you is none of them");
    expect((await getArtifact(f.artifactDeps, owner(), f.org.id, made)).title).toBe("Bia's notes");
    await forBia.call("delete_files", { artifact_ids: [made] });
    expect((await forCaio.call("restore_files", { artifact_ids: [made] })).isError).toBe(true);
    const [receipt] = (await forBia.receipts()).filter((a) => a.targetId === made);
    await undoAgentAction({ db: f.db, pubsub: f.pubsub, services: services() }, bia.id, f.org.id, receipt?.id ?? "");
    expect((await getArtifact(f.artifactDeps, owner(), f.org.id, made)).title).toBe("Bia's notes");

    // Its access lets agents only read it.
    const read = await doc("Read only");
    await f.db.update(schema.artifacts).set({ agentBase: "view" }).where(eq(schema.artifacts.id, read.id));
    expect((await forBia.call("delete_files", { artifact_ids: [read.id] })).content).toContain(
      "You can read this file but not delete it",
    );
    // A poll's or a block's place is its conversation, not the Drive.
    const block = await doc("Block");
    await f.db.update(schema.artifacts).set({ inDrive: false }).where(eq(schema.artifacts.id, block.id));
    expect((await forBia.call("delete_files", { artifact_ids: [block.id] })).content).toContain(
      "lives in its conversation",
    );
    // Nobody behind the run: only what the agent made itself.
    const agent = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    await expect(deleteArtifact(f.artifactDeps, agent, f.org.id, read.id)).rejects.toMatchObject({
      code: "artifact.delete_forbidden",
    });
  });

  test("a search never quotes a file deleted a moment ago, nor one closed to the agent", async () => {
    await drive({ contextTools: true });
    const bia = await member("bia");
    const docs: string[] = [];
    for (const title of ["Kept", "Deleted", "Closed", "Closed but for it"]) {
      const doc = await createArtifact(f.artifactDeps, { type: "person", userId: bia.id }, f.org.id, {
        title,
        channelId: f.general.id,
        content: { kind: "document", markdown: `The harbour price list, ${title.toLowerCase()}.` },
      });
      await indexSource(f.context, { orgId: f.org.id, kind: "file", sourceId: doc.id });
      docs.push(doc.id);
    }
    const [kept = "", deleted = "", closed = "", named = ""] = docs;
    const { artifacts } = schema;
    const r = await runFor(bia.id);
    const search = async () => {
      const { content } = await r.call("search_context", { query: "harbour price list", kinds: ["file"] });
      return docs.filter((id) => String(content).includes(id));
    };
    expect((await search()).sort()).toEqual([...docs].sort());
    // Neither job has run yet: the index still holds both.
    await deleteArtifact(f.artifactDeps, bia.id, f.org.id, deleted);
    await f.db.update(artifacts).set({ agentBase: "none" }).where(eq(artifacts.id, closed));
    await f.db
      .update(artifacts)
      .set({ agentBase: "none", agentViewIds: [f.agent.id] })
      .where(eq(artifacts.id, named));
    expect((await search()).sort()).toEqual([kept, named].sort());
  });

  test("a search full of files closed to the agent still finds the one it may open", async () => {
    await drive({ contextTools: true });
    const bia = await member("bia");
    const add = async (title: string, markdown: string) => {
      const doc = await createArtifact(f.artifactDeps, { type: "person", userId: bia.id }, f.org.id, {
        title,
        channelId: f.general.id,
        content: { kind: "document", markdown },
      });
      await indexSource(f.context, { orgId: f.org.id, kind: "file", sourceId: doc.id });
      return doc.id;
    };
    // More than the largest `limit` it may ask for.
    for (let n = 1; n <= 21; n++) await add(`Harbour price list ${n}`, "Harbour price list.");
    await f.db.update(schema.artifacts).set({ agentBase: "none" });
    const open = await add("Notes", "What the harbour asks for, with its price and a list.");
    const r = await runFor(bia.id);
    const { content } = await r.call("search_context", { query: "harbour price list" });
    expect(String(content)).toContain(open);
    expect(String(content)).not.toContain("Harbour price list");
  });

  test("folders: organize_folder makes, renames and moves one; delete_files takes one with what is inside", async () => {
    await drive();
    const bia = await member("bia");
    const r = await runFor(bia.id);
    expect((await r.call("organize_folder", { folder: "Clients / Acme" })).content).toBe(
      'The Drive folder "Clients/Acme" is there.',
    );
    expect((await r.call("organize_folder", { folder: "clients/acme", name: "Acme Ltd" })).content).toBe(
      'The Drive folder "Clients/Acme" is now "Clients/Acme Ltd".',
    );
    expect((await r.call("organize_folder", { folder: "Clients/Acme Ltd", into: "" })).content).toBe(
      'The Drive folder "Clients/Acme Ltd" is now "Acme Ltd".',
    );
    // Never inside itself, and nothing is made on the way.
    expect((await r.call("organize_folder", { folder: "Acme Ltd", into: "acme ltd/Old" })).isError).toBe(true);
    const names = async () => (await listFolders(f.db, owner(), f.org.id)).map((x) => x.name).sort();
    expect(await names()).toEqual(["Acme Ltd", "Clients"]);

    await r.call("create_artifact", { title: "Notes", kind: "document", markdown: "x", folder: "Acme Ltd/Assets" });
    const acme = (await listFolders(f.db, owner(), f.org.id)).find((x) => x.name === "Acme Ltd");
    // The owner's file in it: Bia may not delete it, so it moves up instead.
    const contract = await createArtifact(f.artifactDeps, owner(), f.org.id, {
      title: "Contract",
      channelId: f.general.id,
      folderId: acme?.id ?? null,
      content: { kind: "document", markdown: "x" },
    });
    const out = await r.call("delete_files", { folders: ["acme ltd"] });
    expect(out.content).toBe(
      `Deleted the folder "Acme Ltd" and 1 folder inside it: 1 file went to the trash, 1 file you may not delete moved up to the Drive's top level. They stay in the Drive's trash 30 days: restore_files brings them back.`,
    );
    expect(await names()).toEqual(["Clients"]);
    expect((await getArtifact(f.artifactDeps, owner(), f.org.id, contract.id)).folderId).toBeNull();
    expect((await r.receipts()).map((a) => a.params.title)).toEqual(["Notes"]);
    expect((await r.call("delete_files", { folders: ["Nowhere"] })).isError).toBe(true);
    // Each folder change is on record as the agent's, in its run, for the person who asked.
    const rows = await f.db.select().from(schema.auditLog);
    const folderRows = rows.filter((a) => a.action.startsWith("drive.folder_"));
    expect(new Set(folderRows.map((a) => a.action))).toEqual(
      new Set(["drive.folder_created", "drive.folder_changed", "drive.folder_deleted"]),
    );
    for (const a of folderRows) {
      expect(a).toMatchObject({ actorType: "agent", runId: r.ctx.runId, onBehalfOfUserId: bia.id });
    }
  });

  test("update_artifact with only a title renames the file, no new version, and Undo names it back", async () => {
    await drive();
    const bia = await member("bia");
    const r = await runFor(bia.id);
    const id = idOf(
      (await r.call("create_artifact", { title: "Q1", kind: "table", columns: ["a"], rows: [["1"]] })).content,
    );
    const out = await r.call("update_artifact", { artifact_id: id, note: "rename", title: "Q1 2026" });
    expect(String(out.content)).toStartWith('Renamed "Q1" to "Q1 2026". "Q1 2026":');
    expect(await getArtifact(f.artifactDeps, owner(), f.org.id, id)).toMatchObject({ title: "Q1 2026", version: 1 });
    const [receipt] = await r.receipts();
    expect(receipt?.params).toMatchObject({ action: "drive_file", title: "Q1", variant: "rename" });
    const [renamed] = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "artifact.renamed"));
    expect(renamed).toMatchObject({
      actorType: "agent",
      runId: r.ctx.runId,
      channelId: f.general.id,
      onBehalfOfUserId: bia.id,
    });
    await undoAgentAction({ db: f.db, pubsub: f.pubsub, services: services() }, bia.id, f.org.id, receipt?.id ?? "");
    expect((await getArtifact(f.artifactDeps, owner(), f.org.id, id)).title).toBe("Q1");
  });

  test("approvals: an agent that always asks asks before deleting; one that never asks deletes at once", async () => {
    await drive();
    const bia = await member("bia");
    const r = await runFor(bia.id);
    const id = idOf((await r.call("create_artifact", { title: "Old", kind: "document", markdown: "x" })).content);
    await f.db.update(schema.agents).set({ approvalsLevel: "always" }).where(eq(schema.agents.id, f.agent.id));
    const asked = await r.invoke("delete_files", {
      artifact_ids: [id],
      why: "Bia asked to clear out the drafts she no longer needs in the Drive.",
    });
    if (asked?.type !== "approval") throw new Error(`expected an approval, got ${asked?.type}`);
    // The card names the file, and a move to the trash comes back: not high risk.
    expect(asked.approval).toMatchObject({ title: "Move 1 file to the Drive's trash", detail: "Old", highRisk: false });
    expect((await getArtifact(f.artifactDeps, owner(), f.org.id, id)).title).toBe("Old");
    await f.db.update(schema.agents).set({ approvalsLevel: "never" }).where(eq(schema.agents.id, f.agent.id));
    expect((await r.invoke("delete_files", { artifact_ids: [id] }))?.type).toBe("result");
    await expect(getArtifact(f.artifactDeps, owner(), f.org.id, id)).rejects.toBeInstanceOf(NotFoundError);
  });
});
