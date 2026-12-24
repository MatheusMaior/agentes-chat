import { afterEach, expect, test } from "bun:test";
import path from "node:path";
import type { BrowserCaptchaApplyRequest, MachineRequest, RunnerAccess } from "@agenteschat/adapters/machine-protocol";
import { BrowserManager } from "../../runner/browser";
import type { CaptchaObservation } from "../../runner/browser-captcha";
import { handleRequest, type RequestScope } from "../../runner/handlers";
import { errorCode, removeDirs, tempDir } from "./helpers";

const agent = { id: "01a142cb-489d-7000-87a3-efb5adb382ca", handle: "agent" };
const FORM = {
  fingerprint: "e".repeat(64),
  method: "post" as const,
  action: "https://shop.example.com/checkout",
  fields: [{ type: "email", label: "Email" }],
  submits: [{ label: "Continue", enabled: true }],
  cardFields: false,
};
const dirs: string[] = [];
afterEach(() => removeDirs(dirs));

function fixture(initialTab = "a1b2c3d4") {
  const workspace = tempDir();
  const home = tempDir("runner-home-");
  dirs.push(workspace, home);
  let now = 100_000;
  let tab = initialTab;
  const applied: unknown[] = [];
  let detections = 0;
  const started: unknown[] = [];
  const sent: unknown[] = [];
  const manager = new BrowserManager({
    home,
    log: () => {},
    send: (frame) => {
      sent.push(frame);
      return true;
    },
    secret: async () => null,
    command: [process.execPath, path.join(import.meta.dir, "fake-agent-browser.mjs")],
    chrome: () => "/opt/google/chrome/chrome",
    chromeVersion: () => "156.0.8078.79",
    userHome: home,
    isOurChrome: async () => false,
    now: () => now,
    startChrome: async () => {
      started.push(true);
      return {
        pid: 40_001,
        port: 9333,
        boot: "chrome-process-1",
        kill: () => {},
        exited: new Promise<void>(() => {}),
      };
    },
    fetch: (async () => ({
      json: async () => [{ type: "page", id: tab, url: "https://shop.example.com/checkout" }],
    })) as unknown as typeof fetch,
    captcha: {
      detect: async ({ targetId }) => {
        detections++;
        return {
          status: "detected",
          observation: {
            targetId,
            documentLoaderId: "document-1",
            providerFrameId: "provider-frame",
            providerLoaderId: "provider-document-1",
            descriptor: {
              kind: "turnstile",
              origin: "https://shop.example.com",
              pageUrl: "https://shop.example.com/checkout",
              sitekey: "site-key",
              widget: {
                id: `detect-instance-${detections}`,
                fingerprint: `${detections.toString(16)}${"f".repeat(63)}`,
                expiresAt: now + 90_000,
              },
            },
            form: FORM,
            shown: { box: { x: 400, y: 300, width: 300, height: 80 }, view: { width: 1280, height: 720 } },
            corner: { x: 10, y: 90 },
          },
        };
      },
      apply: async ({ request, onSent }) => {
        applied.push(request);
        onSent?.();
        return { status: "applied" };
      },
    },
  });
  const request = (
    o: { descriptor: CaptchaObservation["descriptor"] },
    patch: Partial<BrowserCaptchaApplyRequest> = {},
  ): BrowserCaptchaApplyRequest => ({
    attemptId: "attempt-1",
    expectedFingerprint: o.descriptor.widget.fingerprint,
    widgetId: o.descriptor.widget.id,
    token: "solution-artifact-not-for-output",
    userAgent: "Mozilla/5.0 (fixture)",
    expiresAt: now + 60_000,
    submit: { formFingerprint: FORM.fingerprint, control: 0 },
    ...patch,
  });
  const scope: RequestScope = { signal: new AbortController().signal, output: () => {} };
  const access = (): RunnerAccess => ({
    folders: [],
    tools: { claude: false, codex: false, commands: true, browser: true },
  });
  const ctx = { workspaceReal: workspace, exec: true, token: "machine-token", access, browser: manager };
  return {
    manager,
    request,
    scope,
    ctx,
    started,
    setTab: (next: string) => {
      tab = next;
    },
    setNow: (next: number) => {
      now = next;
    },
    applied,
    sent,
  };
}

test("the manager rejects changed tabs, expired artifacts and duplicate bindings without exposing the token", async () => {
  const t = fixture();
  const manager = t.manager as BrowserManager;
  const folder = t.ctx.workspaceReal;
  // Open the session and its runner-owned Chrome without any agent-browser invocation.
  await manager.warm(agent, folder, false);
  expect(t.started).toHaveLength(1);
  const first = await manager.captchaDetect(agent);
  expect(first).toMatchObject({ status: "detected", form: FORM });
  if (first.status !== "detected") return;
  const req = t.request({ descriptor: first.descriptor });
  expect(await manager.captchaApply(agent, req)).toEqual({ status: "applied" });
  expect(await manager.captchaApply(agent, req)).toEqual({ status: "refused", reason: "duplicate" });
  expect(JSON.stringify(t.applied)).toContain("solution-artifact-not-for-output");
  expect(await manager.captchaApply(agent, { ...req, token: "wrong-copy" })).toEqual({
    status: "refused",
    reason: "duplicate",
  });

  const expired = await manager.captchaDetect(agent);
  if (expired.status !== "detected") throw new Error("not detected");
  t.setNow(200_000);
  expect(await manager.captchaApply(agent, t.request({ descriptor: expired.descriptor }))).toEqual({
    status: "stale",
    reason: "expired",
  });

  t.setNow(300_000);
  const changed = await manager.captchaDetect(agent);
  if (changed.status !== "detected") throw new Error("not detected");
  t.setTab("e5f6a7b8");
  expect(await manager.captchaApply(agent, t.request({ descriptor: changed.descriptor }))).toEqual({
    status: "stale",
    reason: "tab",
  });
});

test("a verification shows as it goes: the cursor on its widget when asked, then its form sent", async () => {
  const t = fixture();
  const manager = t.manager as BrowserManager;
  await manager.warm(agent, t.ctx.workspaceReal, false);
  await manager.captchaDetect(agent);
  // The engine's own check after the send detects again: nothing points then.
  expect(t.sent.filter((f) => (f as { act?: string }).act === "solve")).toEqual([]);
  const shown = await manager.captchaDetect(agent, undefined, undefined, true);
  if (shown.status !== "detected") throw new Error("not detected");
  // Its page's picture alone: a browser with no window on a desktop says no desktop point.
  expect(t.sent.filter((f) => (f as { act?: string }).act === "solve")).toEqual([
    {
      type: "browser.pointer",
      agentId: agent.id,
      x: 430,
      y: 340,
      width: 1280,
      height: 720,
      act: "solve",
      box: { x: 400, y: 300, width: 300, height: 80 },
    },
  ]);
  expect(JSON.stringify(shown)).not.toContain("box");
  await manager.captchaApply(agent, t.request({ descriptor: shown.descriptor }));
  expect(t.sent.at(-1)).toEqual({ type: "browser.captcha.sent", attemptId: "attempt-1" });
});

test("browser CAPTCHA requests require the browser switch and profile sessions keep the same binding boundary", async () => {
  const t = fixture();
  const manager = t.manager as BrowserManager;
  await manager.warm(agent, t.ctx.workspaceReal, false);
  const detect: MachineRequest = { agent, op: "browser.captcha.detect" };
  const apply: MachineRequest = {
    agent,
    op: "browser.captcha.apply",
    attemptId: "attempt-1",
    expectedFingerprint: "f".repeat(64),
    widgetId: "random-widget",
    token: "secret",
    expiresAt: 1,
  };
  expect(
    await errorCode(() =>
      handleRequest(
        { ...t.ctx, access: () => ({ folders: [], tools: { claude: false, codex: false, commands: true } }) },
        detect,
        t.scope,
      ),
    ),
  ).toBe("not_allowed");
  expect(await handleRequest(t.ctx, detect, t.scope)).toMatchObject({ status: "detected" });
  expect(await handleRequest(t.ctx, apply, t.scope)).toEqual({ status: "refused", reason: "duplicate" });
  expect(await handleRequest(t.ctx, { ...apply, op: "browser.captcha.apply", expiresAt: -1 }, t.scope)).toEqual({
    status: "refused",
    reason: "duplicate",
  });
  expect(await handleRequest(t.ctx, { ...apply, attemptId: "" }, t.scope)).toEqual({
    status: "refused",
    reason: "attempt",
  });
  expect(await handleRequest(t.ctx, { ...apply, token: "" }, t.scope)).toEqual({
    status: "refused",
    reason: "attempt",
  });
  for (const submit of [
    { formFingerprint: "not-a-hash", control: 0 },
    { formFingerprint: "f".repeat(64), control: -1 },
    { formFingerprint: "f".repeat(64), control: 1.5 },
  ]) {
    expect(await handleRequest(t.ctx, { ...apply, submit }, t.scope)).toEqual({ status: "refused", reason: "attempt" });
  }
  const profile = "0b7c6a52-3f4e-4c1d-9a8b-2e5f6d7c8b9a";
  await manager.warm({ ...agent, id: `profile:${profile}` }, t.ctx.workspaceReal, false);
  expect(await handleRequest(t.ctx, { ...detect, profile: { id: profile } }, t.scope)).toMatchObject({
    status: "detected",
  });
});
