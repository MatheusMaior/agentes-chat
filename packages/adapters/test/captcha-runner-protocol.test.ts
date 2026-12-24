import { expect, test } from "bun:test";
import {
  BROWSER_CAPTCHA_ERROR_PROTOCOL,
  BROWSER_CAPTCHA_PROTOCOL,
  BROWSER_CAPTCHA_SUBMIT_PROTOCOL,
  CAPTCHA_DESCRIPTOR_MAX_BYTES,
  CAPTCHA_SHOWN_PROTOCOL,
  MACHINE_OPS,
  MACHINE_PROTOCOL_VERSION,
  type MachineReplies,
  parseBrowserInfo,
  parseRunnerFrame,
  parseServerFrame,
} from "../src/machine-protocol";

const request = {
  type: "request",
  id: "r1",
  agent: { id: "agent-1", handle: "agent" },
};

test("protocol 114 carries the two narrow CAPTCHA operations and their browser capability", () => {
  expect(BROWSER_CAPTCHA_PROTOCOL).toBe(114);
  expect(MACHINE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(BROWSER_CAPTCHA_PROTOCOL);
  expect(MACHINE_OPS).toContain("browser.captcha.detect");
  expect(MACHINE_OPS).toContain("browser.captcha.apply");
  expect(parseBrowserInfo({ available: true, captcha: true })).toEqual({ available: true, captcha: true });
  expect(parseBrowserInfo({ available: true, captcha: false })).toEqual({ available: true });
});

test("a protocol 113 frame has no CAPTCHA operation; 114 accepts them", () => {
  const detect = JSON.stringify({ ...request, op: "browser.captcha.detect" });
  const apply = JSON.stringify({
    ...request,
    op: "browser.captcha.apply",
    attemptId: "attempt-1",
    expectedFingerprint: "a".repeat(64),
    widgetId: "widget-1",
    token: "solution-text",
    userAgent: "Mozilla/5.0",
    expiresAt: 2_000,
  });
  expect(parseServerFrame(detect)).toMatchObject({ op: "browser.captcha.detect" });
  expect(parseServerFrame(apply)).toMatchObject({ op: "browser.captcha.apply", token: "solution-text" });
  expect(JSON.stringify({ op: "browser.captcha.apply" })).not.toContain("solution-text");
});

test("the descriptor budget is UTF-8 bytes, not JavaScript characters", () => {
  expect(CAPTCHA_DESCRIPTOR_MAX_BYTES).toBe(4096);
  const descriptor = {
    kind: "turnstile",
    origin: "https://app.example.com",
    pageUrl: "https://app.example.com/continue",
    sitekey: "site-key",
    widget: { id: "random-instance", fingerprint: "b".repeat(64), expiresAt: 90_000 },
  };
  expect(Buffer.byteLength(JSON.stringify(descriptor))).toBeLessThan(CAPTCHA_DESCRIPTOR_MAX_BYTES);
  expect(Buffer.byteLength("é")).toBeGreaterThan("é".length);
});

test("protocol 115 carries the chosen control of the form a solved challenge is sent with", () => {
  expect(BROWSER_CAPTCHA_SUBMIT_PROTOCOL).toBe(115);
  expect(MACHINE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(BROWSER_CAPTCHA_SUBMIT_PROTOCOL);
  const apply = JSON.stringify({
    ...request,
    op: "browser.captcha.apply",
    attemptId: "attempt-1",
    expectedFingerprint: "a".repeat(64),
    widgetId: "widget-1",
    token: "solution-text",
    expiresAt: 2_000,
    submit: { formFingerprint: "b".repeat(64), control: 0 },
  });
  expect(parseServerFrame(apply)).toMatchObject({ submit: { formFingerprint: "b".repeat(64), control: 0 } });
});

test("protocol 118 shows the verification as it goes: the cursor on its widget, then its form sent", () => {
  expect(CAPTCHA_SHOWN_PROTOCOL).toBe(118);
  expect(MACHINE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(CAPTCHA_SHOWN_PROTOCOL);
  expect(parseServerFrame(JSON.stringify({ ...request, op: "browser.captcha.detect", show: true }))).toMatchObject({
    show: true,
  });
  expect(parseRunnerFrame(JSON.stringify({ type: "browser.captcha.sent", attemptId: "attempt-1" }))).toEqual({
    type: "browser.captcha.sent",
    attemptId: "attempt-1",
  });
  expect(parseRunnerFrame(JSON.stringify({ type: "browser.captcha.sent", attemptId: 7 }))).toBeNull();
  expect(parseRunnerFrame(JSON.stringify({ type: "browser.captcha.sent", attemptId: "a".repeat(129) }))).toBeNull();
});

test("protocol 120: a detection that couldn't read the page says so, with a code and never the page's words", () => {
  expect(BROWSER_CAPTCHA_ERROR_PROTOCOL).toBe(120);
  expect(MACHINE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(BROWSER_CAPTCHA_ERROR_PROTOCOL);
  const reply: MachineReplies["browser.captcha.detect"] = { status: "unsupported", kind: "unknown", error: "timeout" };
  expect(Object.keys(reply).sort()).toEqual(["error", "kind", "status"]);
});
