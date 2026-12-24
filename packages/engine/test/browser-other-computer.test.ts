import { afterEach, expect, test } from "bun:test";
import type { MachineRequest } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  APPS_FALLBACK_GUIDANCE,
  agentBrowserStatus,
  canThereText,
  createBrowserToolSource,
  describeCapabilities,
  forgetMovedBrowser,
  grantScopes,
  type MachineCaller,
  type ToolDefinition,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { runContext } from "./mail-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as never;
});

/** A hub for every paired computer: each serves the browser, and each request is kept with the computer it went to. */
function fakeHub(orgId: string, names: Map<string, string>) {
  const calls: { machineId: string; request: MachineRequest }[] = [];
  /** Computers whose browser is turned off. */
  const off = new Set<string>();
  const hub: MachineCaller = {
    async status(id) {
      const name = names.get(id);
      if (!name) return null;
      return {
        id,
        orgId,
        name,
        online: true,
        execAllowed: true,
        os: "darwin",
        protocol: 12,
        executors: { browser: { available: !off.has(id), version: "0.39.1" } },
        paused: null,
        access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true } },
      };
    },
    async call(machineId, request) {
      calls.push({ machineId, request: request as MachineRequest });
      return { success: true, data: { snapshot: '- button "Save" [ref=e1]', url: "https://shop.example/" } } as never;
    },
  };
  return { hub, calls, off };
}

async function twoComputers() {
  const names = new Map<string, string>();
  const holder: { hub?: MachineCaller } = {};
  const source = createBrowserToolSource({
    machines: {
      hub: {
        status: (id) => (holder.hub as MachineCaller).status(id),
        call: (id, request, options) => (holder.hub as MachineCaller).call(id, request, options),
      },
    },
    pubsub: {
      publish: (topic, event) => f.pubsub.publish(topic, event),
      subscribe: (topic, handler) => f.pubsub.subscribe(topic, handler),
    },
    publicUrl: "http://localhost:3000",
  });
  f = await setup({ toolSources: [source] });
  const deps = { db: f.db, pubsub: f.pubsub };
  const home = await pairMachine(deps, f.owner.id, f.org.id, { name: "Mac mini", os: "darwin" });
  const laptop = await pairMachine(deps, f.owner.id, f.org.id, { name: "MacBook Air", os: "darwin" });
  const sam = await addMember(f.db, f.org.id, "member", "Sam Rivera");
  const samMac = await pairMachine(deps, sam.id, f.org.id, { name: "Studio", os: "darwin" });
  for (const m of [home, laptop, samMac]) names.set(m.machineId, m.name);
  await f.db.update(schema.agents).set({ machineId: home.machineId }).where(eq(schema.agents.id, f.agent.id));
  const fake = fakeHub(f.org.id, names);
  holder.hub = fake.hub;
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "browser:use" }]);
  const ctx = await runContext(f);
  const tools = f.tools as NonNullable<Fixture["tools"]>;
  const call = async (name: string, input: Record<string, unknown>) => {
    const r = await tools.invoke(ctx, { toolUseId: `tu_${Math.random()}`, name, input });
    if (r.type !== "result") throw new Error("expected a result");
    return r.output;
  };
  /** The computers the browser's requests went to since the last look. */
  const wentTo = () => [...new Set(fake.calls.splice(0).map((c) => names.get(c.machineId)))];
  return { ...fake, ctx, call, wentTo, home, laptop, samMac };
}

test("`computer` on browser_open moves the run's browser to the person's other computer, and back", async () => {
  const b = await twoComputers();
  const opened = await b.call("browser_open", { url: "https://shop.example/", computer: "MacBook Air" });
  expect(opened.isError).toBeFalsy();
  expect(b.wentTo()).toEqual(["MacBook Air"]);

  // The next calls in the run follow it, with no `computer`.
  expect((await b.call("browser_read", {})).isError).toBeFalsy();
  expect(b.wentTo()).toEqual(["MacBook Air"]);
  expect(await agentBrowserStatus(f.db, b.hub, f.org.id, f.agent.id, null, b.ctx)).toMatchObject({
    machineName: "MacBook Air",
  });
  // Outside the run, the agent's browser is still its own computer's.
  expect(await agentBrowserStatus(f.db, b.hub, f.org.id, f.agent.id)).toMatchObject({ machineName: "Mac mini" });

  await b.call("browser_do", { steps: [{ do: "open", url: "https://shop.example/" }], computer: "Mac mini" });
  expect(b.wentTo()).toEqual(["Mac mini"]);
  const [run] = await f.db
    .select({ machineId: schema.agentRuns.browserMachineId })
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, b.ctx.runId));
  expect(run?.machineId).toBeNull();
});

test("someone else's computer asks its owner first, and an unknown name lists the choices", async () => {
  const b = await twoComputers();
  const refused = await b.call("browser_open", { url: "https://shop.example/", computer: "Studio" });
  expect(refused.isError).toBe(true);
  expect(refused.content).toContain("Sam was asked");
  expect(b.wentTo()).toEqual([]);

  const unknown = await b.call("browser_open", { url: "https://shop.example/", computer: "Nowhere" });
  expect(unknown.isError).toBe(true);
  expect(unknown.content).toContain("MacBook Air");
  expect(b.wentTo()).toEqual([]);
});

test("the apps tools are named as the way left when no browser can do a web task", () => {
  const tool = (name: string) => ({ name, scope: "desktop:use" }) as ToolDefinition;
  expect(describeCapabilities([tool("apps_act"), tool("apps_read")], [])).toContain(APPS_FALLBACK_GUIDANCE);
  expect(describeCapabilities([tool("browser_read")], [])).not.toContain(APPS_FALLBACK_GUIDANCE);
});

test("computer_status says what each other computer can do: commands, its browser", () => {
  const on = { claude: true, codex: true, commands: true, browser: true };
  expect(canThereText({ execAllowed: true, access: { tools: on }, executors: { browser: { available: true } } })).toBe(
    "Can there: commands (run_code with `computer`), its browser (browser_do with `computer`).",
  );
  expect(
    canThereText({
      execAllowed: false,
      access: { tools: { ...on, browser: false } },
      executors: { browser: { available: true } },
    }),
  ).toBe("");
});

/** Sam shares his computer with everyone, so the agent may use it for the person it works for. */
async function shareStudio(b: Awaited<ReturnType<typeof twoComputers>>, mode: "everyone" | "owner") {
  await f.db.update(schema.machines).set({ audienceMode: mode }).where(eq(schema.machines.id, b.samMac.machineId));
}

const agentBrowser = async () =>
  (await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id)))[0]?.browserMachineId;

const runBrowser = async (runId: string) =>
  (
    await f.db
      .select({ machineId: schema.agentRuns.browserMachineId })
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, runId))
  )[0]?.machineId ?? null;

test("a Vault login or a secret is never sent to someone else's computer the browser moved to", async () => {
  const b = await twoComputers();
  await shareStudio(b, "everyone");
  expect((await b.call("browser_open", { url: "https://shop.example/", computer: "Studio" })).isError).toBeFalsy();
  b.wentTo();

  const login = await b.call("browser_type_secret", { target: "Password", login: crypto.randomUUID() });
  expect(login.isError).toBe(true);
  expect(login.content).toContain("never go to someone else's computer");
  const asked = await b.call("request_secret", {
    name: "SHOP_PASSWORD",
    purpose: "Sign in",
    site: "https://shop.example",
  });
  expect(asked.isError).toBe(true);
  expect(asked.content).toContain("never go to someone else's computer");
  expect(b.wentTo()).toEqual([]);
});

test("a computer whose browser is off is refused before the move, and a run whose browser went away can go home", async () => {
  const b = await twoComputers();
  b.off.add(b.laptop.machineId);
  const refused = await b.call("browser_open", { url: "https://shop.example/", computer: "MacBook Air" });
  expect(refused.isError).toBe(true);
  expect(await runBrowser(b.ctx.runId)).toBeNull();
  expect(b.wentTo()).toEqual([]);

  // Moved while it worked, then turned off there: the tools stay, and naming its own computer goes back.
  b.off.delete(b.laptop.machineId);
  expect((await b.call("browser_open", { url: "https://shop.example/", computer: "MacBook Air" })).isError).toBeFalsy();
  b.off.add(b.laptop.machineId);
  const stuck = await b.call("browser_read", {});
  expect(stuck.isError).toBe(true);
  expect(stuck.content).toContain("Name your own computer");
  b.wentTo();
  const back = await b.call("browser_open", { url: "https://shop.example/", computer: "Mac mini" });
  expect(back.isError).toBeFalsy();
  expect(b.wentTo()).toEqual(["Mac mini"]);
  expect(await runBrowser(b.ctx.runId)).toBeNull();
});

test("access taken back during the run stops the next browser call there, without asking the owner again", async () => {
  const b = await twoComputers();
  await shareStudio(b, "everyone");
  expect((await b.call("browser_open", { url: "https://shop.example/", computer: "Studio" })).isError).toBeFalsy();
  expect(b.wentTo()).toEqual(["Studio"]);

  await shareStudio(b, "owner");
  const read = await b.call("browser_read", {});
  expect(read.isError).toBe(true);
  expect(read.content).toContain("no longer use that computer's browser");
  expect(b.wentTo()).toEqual([]);
  expect(await runBrowser(b.ctx.runId)).toBeNull();
  const asks = await f.db.select().from(schema.deviceAccessRequests);
  expect(asks).toHaveLength(0);

  // The next call goes to its own computer.
  expect((await b.call("browser_read", {})).isError).toBeFalsy();
  expect(b.wentTo()).toEqual(["Mac mini"]);
});

test("once the run ends, the agent's browser is its own computer's again", async () => {
  const b = await twoComputers();
  expect((await b.call("browser_open", { url: "https://shop.example/", computer: "MacBook Air" })).isError).toBeFalsy();
  expect(await agentBrowser()).toBe(b.laptop.machineId);
  // Still going: kept for the live view.
  await forgetMovedBrowser(f.db, b.ctx.runId);
  expect(await agentBrowser()).toBe(b.laptop.machineId);
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, b.ctx.runId));
  await forgetMovedBrowser(f.db, b.ctx.runId);
  expect(await agentBrowser()).toBeNull();
});

test("access taken back, then no further browser call: nothing of the agent's points at that computer", async () => {
  const b = await twoComputers();
  await shareStudio(b, "everyone");
  expect((await b.call("browser_open", { url: "https://shop.example/", computer: "Studio" })).isError).toBeFalsy();
  expect(await agentBrowser()).toBe(b.samMac.machineId);

  await shareStudio(b, "owner");
  expect((await b.call("browser_read", {})).isError).toBe(true);
  // Cleared with the refusal: the run no longer names the computer, so its end would not find it.
  expect(await agentBrowser()).toBeNull();
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, b.ctx.runId));
  await forgetMovedBrowser(f.db, b.ctx.runId);
  expect(await agentBrowser()).toBeNull();
});

test("sent home while its own browser is off: the agent no longer points at the other computer", async () => {
  const b = await twoComputers();
  expect((await b.call("browser_open", { url: "https://shop.example/", computer: "MacBook Air" })).isError).toBeFalsy();
  expect(await agentBrowser()).toBe(b.laptop.machineId);

  b.off.add(b.home.machineId);
  const back = await b.call("browser_open", { url: "https://shop.example/", computer: "Mac mini" });
  expect(back.isError).toBe(true);
  expect(await runBrowser(b.ctx.runId)).toBeNull();
  expect(await agentBrowser()).toBeNull();
});
