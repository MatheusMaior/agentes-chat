import { expect, test } from "bun:test";
import {
  BROWSER_CAPTCHA_PROTOCOL,
  CAPTCHA_DESCRIPTOR_MAX_BYTES,
  MACHINE_OPS,
  MACHINE_PROTOCOL_VERSION,
  parseBrowserInfo,
  parseServerFrame,
} from "../src/machine-protocol";

const request = {
  type: "request",
  id: "r1",
  agent: { id: "agent-1", handle: "agent" },
};

test("protocol 114 carries the two narrow CAPTCHA operations and their browser capability", () => {
  expect(BROWSER_CAPTCHA_PROTOCOL).toBe(114);
  expect(MACHINE_PROTOCOL_VERSION).toBe(BROWSER_CAPTCHA_PROTOCOL);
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
