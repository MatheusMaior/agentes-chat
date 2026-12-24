import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { CaptchaAttemptView } from "../api/types";

/**
 * An agent's automatic verification (`browser_solve`), as its conversation heard it (`browser.captcha.updated`). Its run
 * waits meanwhile and has no live block, so this is what keeps the run's browser card in the conversation. Shared by
 * the web and the phone app.
 */
export interface CaptchaPlace extends CaptchaAttemptView {
  channelId: string;
  threadId: string | null;
  /** When this device heard its latest phase. */
  at: number;
}

/** How long an ended attempt's outcome stays on the card: the run goes on meanwhile. */
export const CAPTCHA_OUTCOME_MS = 30_000;
/** An attempt ends by its deadline (105 s on the server): one still solving after this, its end went unheard. */
export const CAPTCHA_OPEN_MAX_MS = 180_000;

let places = new Map<string, CaptchaPlace>();
let snapshot: CaptchaPlace[] = [];
const listeners = new Set<() => void>();

function changed() {
  snapshot = [...places.values()];
  for (const l of listeners) l();
}

/** From a `browser.captcha.updated` event: keyed by run, as a fallback attempt replaces the one before it. */
export function noteCaptchaAttempt(
  event: { channelId: string; threadId: string | null; captcha: CaptchaAttemptView },
  now = Date.now(),
) {
  const { captcha } = event;
  const old = places.get(captcha.runId);
  // An end heard before its own start (events of two replicas): the end stands; so does a sent form before its start.
  if (
    old?.attemptId === captcha.attemptId &&
    captcha.phase === "solving" &&
    (old.phase !== "solving" || (old.sent && !captcha.sent))
  )
    return;
  // The run's place as first heard: a run sealed into a confidential thread mid-run says its main timeline at the end.
  places = new Map(places).set(captcha.runId, {
    ...captcha,
    channelId: old?.channelId ?? event.channelId,
    threadId: old ? old.threadId : event.threadId,
    at: now,
  });
  changed();
}

/**
 * From a `run.finished` event: a run that ended (done, failed, stopped) lets go of the outcome its attempt left, so the
 * run's closed trail takes over at its reply. A run that only waits keeps it, and so does an attempt still solving.
 */
export function noteCaptchaRunFinished({ runId, status }: { runId: string; status: string }) {
  if (status !== "done" && status !== "failed" && status !== "canceled") return;
  const place = places.get(runId);
  if (!place || place.phase === "solving") return;
  places = new Map(places);
  places.delete(runId);
  changed();
}

/** Tests: start empty. */
export function resetCaptchaAttempts() {
  places = new Map();
  changed();
}

/** Ms left for this place on the card (≤ 0: gone). */
export const captchaShownFor = (p: CaptchaPlace, now = Date.now()) =>
  p.at + (p.phase === "solving" ? CAPTCHA_OPEN_MAX_MS : CAPTCHA_OUTCOME_MS) - now;

const PHASE_KEY = {
  solving: "browser.watch.captcha.solving",
  passed: "browser.watch.captcha.passed",
  needs_person: "browser.watch.captcha.needsPerson",
  cancelled: "browser.watch.captcha.cancelled",
  failed: "browser.watch.captcha.failed",
} as const;

/** The words for where an attempt stands: solving until its form goes, then the site's answer awaited. */
export const captchaPhaseKey = (at: Pick<CaptchaAttemptView, "phase" | "sent">) =>
  at.phase === "solving" && at.sent ? "browser.watch.captcha.sent" : PHASE_KEY[at.phase];

/**
 * Since when the agent's cursor shows it solving (`CaptchaPlace.at`): while the attempt is solving and its form hasn't
 * gone yet; null otherwise.
 */
export const captchaSolvingSince = (p: CaptchaPlace | null) => (p?.phase === "solving" && !p.sent ? p.at : null);

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const getSnapshot = () => snapshot;

/** The attempts a card still shows (open, or ended lately); renders again when the next one stops showing. */
export function useCaptchaPlaces(): CaptchaPlace[] {
  const all = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const [tick, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is when to look again
  const shown = useMemo(() => all.filter((p) => captchaShownFor(p) > 0), [all, tick]);
  useEffect(() => {
    const next = Math.min(...shown.map((p) => captchaShownFor(p)));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setTick((n) => n + 1), Math.max(0, next) + 50);
    return () => clearTimeout(timer);
  }, [shown]);
  return shown;
}

/**
 * The attempt a card shows: its run's, else (no `runId` at all: the computer's view) the agent's latest. Null once it
 * ended `CAPTCHA_OUTCOME_MS` ago; the hook renders again at that moment.
 */
export function useCaptchaFor(at: { runId?: string | null; agentId: string }): CaptchaPlace | null {
  const all = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const place =
    at.runId !== undefined
      ? all.find((p) => p.runId === at.runId)
      : all
          .filter((p) => p.agentId === at.agentId)
          .reduce<CaptchaPlace | undefined>((a, b) => (a && a.at > b.at ? a : b), undefined);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!place) return;
    const left = captchaShownFor(place);
    if (left <= 0) return;
    const timer = setTimeout(() => tick((n) => n + 1), left + 50);
    return () => clearTimeout(timer);
  }, [place]);
  return place && captchaShownFor(place) > 0 ? place : null;
}
