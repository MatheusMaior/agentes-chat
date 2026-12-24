import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  CAPTCHA_OPEN_MAX_MS,
  CAPTCHA_OUTCOME_MS,
  captchaPhaseKey,
  captchaShownFor,
  captchaSolvingSince,
  cursorSolves,
  noteCaptchaAttempt,
  noteCaptchaRunFinished,
  resetCaptchaAttempts,
  useCaptchaFor,
} from "@agenteschat/client";
import { act, renderHook } from "@testing-library/react";

afterEach(resetCaptchaAttempts);

const at = { channelId: "c1", threadId: null };
const attempt = (phase: "solving" | "passed" | "needs_person" | "cancelled" | "failed", attemptId = "a1") => ({
  ...at,
  captcha: { attemptId, runId: "r1", agentId: "g1", phase },
});

test("a run's card follows its attempt: solving, then how it ended, for a moment", () => {
  noteCaptchaAttempt(attempt("solving"));
  const { result } = renderHook(() => useCaptchaFor({ runId: "r1", agentId: "g1" }));
  expect(result.current?.phase).toBe("solving");
  act(() => noteCaptchaAttempt(attempt("needs_person")));
  expect(result.current?.phase).toBe("needs_person");
  // The computer's view has no run: the agent's latest.
  expect(renderHook(() => useCaptchaFor({ agentId: "g1" })).result.current?.attemptId).toBe("a1");
  expect(renderHook(() => useCaptchaFor({ runId: "other", agentId: "g1" })).result.current).toBeNull();
});

test("a late start never hides the end it came after; a fallback's start replaces it", () => {
  noteCaptchaAttempt(attempt("failed"));
  noteCaptchaAttempt(attempt("solving"));
  expect(renderHook(() => useCaptchaFor({ runId: "r1", agentId: "g1" })).result.current?.phase).toBe("failed");
  noteCaptchaAttempt(attempt("solving", "a2"));
  expect(renderHook(() => useCaptchaFor({ runId: "r1", agentId: "g1" })).result.current?.attemptId).toBe("a2");
});

test("an outcome shows for a moment; an open attempt whose end went unheard goes after its deadline", () => {
  const base = { attemptId: "a", runId: "r", agentId: "g", channelId: "c", threadId: null, at: 0 };
  expect(captchaShownFor({ ...base, phase: "passed" }, 0)).toBe(CAPTCHA_OUTCOME_MS);
  expect(captchaShownFor({ ...base, phase: "solving" }, CAPTCHA_OPEN_MAX_MS)).toBe(0);
  expect(captchaPhaseKey({ phase: "needs_person" })).toBe("browser.watch.captcha.needsPerson");
});

test("the run's place stays where its start was heard (a run sealed into a thread mid-run)", () => {
  noteCaptchaAttempt({ channelId: "c1", threadId: "t1", captcha: attempt("solving").captcha });
  noteCaptchaAttempt(attempt("cancelled"));
  const { result } = renderHook(() => useCaptchaFor({ runId: "r1", agentId: "g1" }));
  expect(result.current).toMatchObject({ phase: "cancelled", threadId: "t1" });
  expect(captchaPhaseKey({ phase: "cancelled" })).toBe("browser.watch.captcha.cancelled");
});

test("its form sent, the card says the site's answer is awaited and the cursor stops solving", () => {
  const t0 = Date.now();
  noteCaptchaAttempt(attempt("solving"), t0);
  const { result } = renderHook(() => useCaptchaFor({ runId: "r1", agentId: "g1" }));
  expect(captchaPhaseKey(result.current ?? { phase: "failed" })).toBe("browser.watch.captcha.solving");
  expect(captchaSolvingSince(result.current)).toBe(t0);
  act(() => noteCaptchaAttempt({ ...at, captcha: { ...attempt("solving").captcha, sent: true } }, t0 + 1));
  expect(captchaPhaseKey(result.current ?? { phase: "failed" })).toBe("browser.watch.captcha.sent");
  expect(captchaSolvingSince(result.current)).toBeNull();
  // Its start heard late never takes the sent form back.
  act(() => noteCaptchaAttempt(attempt("solving"), t0 + 2));
  expect(result.current?.sent).toBe(true);
});

test("a run that ended lets go of its outcome; one that only waits, or still solves, keeps it", () => {
  noteCaptchaAttempt(attempt("passed"));
  const { result } = renderHook(() => useCaptchaFor({ runId: "r1", agentId: "g1" }));
  act(() => noteCaptchaRunFinished({ runId: "r1", status: "waiting_approval" }));
  expect(result.current?.phase).toBe("passed");
  act(() => noteCaptchaRunFinished({ runId: "r1", status: "done" }));
  expect(result.current).toBeNull();
  noteCaptchaAttempt(attempt("solving", "a2"));
  act(() => noteCaptchaRunFinished({ runId: "r1", status: "failed" }));
  expect(renderHook(() => useCaptchaFor({ runId: "r1", agentId: "g1" })).result.current?.phase).toBe("solving");
});

test("the cursor solves on its widget, or where it rested before the attempt; a later gesture is work again", () => {
  expect(cursorSolves({ act: "solve", at: 5_000 }, 1_000)).toBe(true);
  expect(cursorSolves({ act: "move", at: 900 }, 1_000)).toBe(true);
  expect(cursorSolves({ act: "click", at: 0 }, 1_000)).toBe(true);
  expect(cursorSolves({ act: "click", at: 1_500 }, 1_000)).toBe(false);
  expect(cursorSolves({ act: "solve", at: 5_000 }, null)).toBe(false);
});
