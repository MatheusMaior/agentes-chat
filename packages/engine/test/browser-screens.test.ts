import { afterEach, expect, test } from "bun:test";
import { BROWSER_LAYOUT_PROTOCOL, type MachineRequest } from "@agenteschat/adapters";
import type { PageLayout, PageLayoutRequest, PageSnapshot } from "@agenteschat/adapters/page-layout";
import { eq, schema } from "@agenteschat/db";
import {
  createBrowserToolSource,
  grantScopes,
  type MachineCaller,
  MachineRequestError,
  type MachineStatus,
  setAgentBrowserDomains,
  ValidationError,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { runContext } from "./mail-fixtures";

// A canvas's screens laid out by the agent's own browser, and its tab captured (ADR 0276): the gate and the requests.

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as never;
});

const LAYOUT: PageLayout = { width: 390, height: 900, source: "<p>Hi</p>", elements: [], nodes: [], notes: [] };
const SNAPSHOT: PageSnapshot = { html: "<p>Hi</p>", width: 1280, height: 800, url: "https://shop.example/", notes: [] };
const REQUEST: PageLayoutRequest = {
  html: "<p>Hi</p>",
  width: 390,
  fonts: [],
  base: { family: "Source Sans 3", size: 16, color: "#1a1a1a" },
};

async function screensSetup() {
  const calls: MachineRequest[] = [];
  const s = {
    status: { protocol: BROWSER_LAYOUT_PROTOCOL } as Partial<MachineStatus>,
    error: null as Error | null,
  };
  const holder: { machineId?: string; orgId?: string } = {};
  const hub: MachineCaller = {
    async status(id) {
      if (id !== holder.machineId) return null;
      return {
        id,
        orgId: holder.orgId as string,
        name: "MacBook",
        online: true,
        execAllowed: true,
        os: "darwin",
        protocol: 12,
        executors: { browser: { available: true, version: "0.39.1" } },
        paused: null,
        access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true } },
        ...s.status,
      };
    },
    async call(_id, request) {
      calls.push(request as MachineRequest);
      if (s.error) throw s.error;
      const op = (request as MachineRequest).op;
      return (
        op === "browser.layout" ? { layout: LAYOUT } : op === "browser.snapshot" ? { snapshot: SNAPSHOT } : {}
      ) as never;
    },
  };
  const source = createBrowserToolSource({ machines: { hub }, publicUrl: "http://localhost:3000" });
  f = await setup({ toolSources: [source] });
  const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "MacBook" });
  await f.db.update(schema.agents).set({ machineId: paired.machineId }).where(eq(schema.agents.id, f.agent.id));
  holder.machineId = paired.machineId;
  holder.orgId = f.org.id;
  const ctx = await runContext(f);
  const may = () => grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "browser:use" }]);
  return { screens: source.screens, ctx, calls, s, may, hub };
}

test("layout: none without a browser the agent may use, an online computer and one that lays pages out", async () => {
  const b = await screensSetup();
  // Browser is off for the agent: the server lays the screen out, and the computer is never asked.
  expect(await b.screens.layout(b.ctx, REQUEST)).toEqual({ layout: null });
  await b.may();
  b.s.status = { protocol: BROWSER_LAYOUT_PROTOCOL - 1 };
  expect(await b.screens.layout(b.ctx, REQUEST)).toEqual({ layout: null });
  b.s.status = { protocol: BROWSER_LAYOUT_PROTOCOL, online: false };
  expect(await b.screens.layout(b.ctx, REQUEST)).toEqual({ layout: null });
  expect(b.calls).toHaveLength(0);
  b.s.status = { protocol: BROWSER_LAYOUT_PROTOCOL };
  expect(await b.screens.layout(b.ctx, REQUEST)).toEqual({ layout: LAYOUT });
  expect(b.calls).toEqual([
    { op: "browser.layout", request: REQUEST, agent: { id: f.agent.id, handle: "dev", name: "Dev", lang: "pt-BR" } },
  ]);
});

test("layout: a run that failed is no layout, with the runner's words", async () => {
  const b = await screensSetup();
  await b.may();
  b.s.error = new MachineRequestError("internal", "The layout took longer than 20 s");
  const failed = await b.screens.layout(b.ctx, REQUEST);
  expect(failed.layout).toBeNull();
  expect("why" in failed ? failed.why : "").toContain("The layout took longer than 20 s");
});

test("snapshot: the tab the run's commands go to, with the agent's sites; refusals in the runner's words", async () => {
  const b = await screensSetup();
  const refusal = async () => {
    try {
      await b.screens.snapshot(b.ctx);
      return "ok";
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      return (error as Error).message;
    }
  };
  expect(await refusal()).toContain("You may not use the browser");
  await b.may();
  b.s.status = { protocol: BROWSER_LAYOUT_PROTOCOL - 1 };
  expect(await refusal()).toContain("needs an update to capture pages");
  expect(b.calls).toHaveLength(0);
  b.s.status = { protocol: BROWSER_LAYOUT_PROTOCOL };
  await setAgentBrowserDomains(f.db, b.hub, f.owner.id, f.org.id, f.agent.id, ["shop.example"]);
  expect(await b.screens.snapshot(b.ctx)).toEqual(SNAPSHOT);
  expect(b.calls.at(-1)).toEqual({
    op: "browser.snapshot",
    agent: { id: f.agent.id, handle: "dev", name: "Dev", lang: "pt-BR" },
    allowedDomains: ["shop.example"],
  });
  b.s.error = new MachineRequestError("bad_request", "The browser isn't open: open a page first");
  expect(await refusal()).toContain("The browser isn't open");
  b.s.error = new MachineRequestError(
    "not_allowed",
    "The page went to evil.example, outside the sites this agent may use",
  );
  expect(await refusal()).toContain("outside the sites this agent may use");
});
