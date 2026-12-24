import { expect, test } from "bun:test";
import { MAESTRI_PROTOCOL } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import { createMachineHub } from "../src";
import { setup } from "./fixtures";
import { fakeRunner, pairMachine, RUNNER } from "./machine-fixtures";
import { until } from "./stream-fixtures";

test("a Wire code reaches only a current runner and is sealed between replicas, then discarded", async () => {
  const f = await setup();
  const deps = { db: f.db, pubsub: f.pubsub, keyWrappers: [f.keyWrapper], rpcPollMs: 15 };
  const a = createMachineHub({ ...deps, replicaId: "wire-a" });
  const b = createMachineHub({ ...deps, replicaId: "wire-b" });
  try {
    const paired = await pairMachine(deps, f.owner.id, f.org.id, { name: "My computer", ...RUNNER, exec: true });
    const request = {
      op: "maestri" as const,
      pairingId: Bun.randomUUIDv7(),
      action: { kind: "pair" as const, port: 7434, code: "042607", host: "100.88.0.5", securityKey: "a1".repeat(32) },
    };
    const old = fakeRunner(a);
    await old.hello(paired.token, { protocol: MAESTRI_PROTOCOL - 1 });
    await expect(a.call(paired.machineId, request)).rejects.toMatchObject({ code: "unsupported" });
    expect(old.sent.some((frame) => frame.type === "request" && frame.op === "maestri")).toBe(false);
    await old.disconnect();
    const current = fakeRunner(a);
    await current.hello(paired.token, { protocol: MAESTRI_PROTOCOL });
    const call = b.call(paired.machineId, request, { timeoutMs: 5000 });
    const received = () => current.sent.find((frame) => frame.type === "request" && frame.op === "maestri");
    await until(() => !!received(), "Wire pairing");
    const sent = received();
    if (sent?.type !== "request") throw new Error("Missing code");
    expect(sent).toMatchObject(request);
    const [pending] = await f.db.select().from(schema.machineRpc);
    expect(pending?.request).toMatchObject({ op: "maestri", pairing: { ciphertext: expect.any(String) } });
    expect(JSON.stringify(pending?.request)).not.toContain(request.action.code);
    expect(JSON.stringify(pending?.request)).not.toContain(request.action.securityKey);
    await current.frame({ type: "result", id: sent.id, ok: true, data: { ok: true } });
    expect(await call).toEqual({ ok: true });
    const [done] = await f.db.select().from(schema.machineRpc);
    expect(done?.request).toEqual({ op: "maestri" });
    expect(done?.reply).toBeNull();
  } finally {
    await b.stop();
    await a.stop();
    await f.close();
  }
});
