import {
  type CallRingOverReason,
  callRingEndedOf,
  callRingingOf,
  callRingOf,
  callRingOverOf,
  useApi,
} from "@agenteschat/client";
import {
  type EndedRing,
  endedRingsOf,
  endRing,
  type HeardRing,
  hearRing,
  type Rings,
  ringOf,
  ringWithoutId,
} from "@agenteschat/client/lib/call-rings";
import { RING_EVERY_MS } from "@agenteschat/client/lib/call-sounds";
import { playSound } from "@agenteschat/client/lib/sounds";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { elsewhereNotice, inDesktopApp, thisMac } from "@/lib/desktop";
import { notificationAudience } from "@/lib/sounds";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import { clearShownPushes } from "@/lib/web-push";
import { useRealtimeConnection } from "@/realtime/context";

/** One tab of the browser holds this while it sounds a ring. */
const RING_LOCK = "agentes.call.ring";
/** A tab the person isn't in lets the one they use take the ring first. */
const OTHER_TAB_MS = 200;
/**
 * A tab never clicked in may be refused sound, and would hold the ring in silence: every other tab asks before it. A
 * hidden tab's timers run once a second, so `OTHER_TAB_MS` can take over a second there.
 */
const UNTOUCHED_TAB_MS = 1500;

/** Why a ring can't be answered any more, for whoever still opens its notification. */
const OVER_WORDS = {
  answered: "call.ended.moved",
  declined: "call.ring.over",
  missed: "call.ring.over",
  ended: "call.ended.ended",
  removed: "call.ended.removed",
} as const satisfies Record<CallRingOverReason, string>;

/** Sounds the ring until the returned stop, in one tab of the browser: when that one closes, another goes on. */
function soundRing(): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const sound = () => {
    playSound("ring");
    timer = setInterval(() => playSound("ring"), RING_EVERY_MS);
  };
  // Only a page served over https has locks: elsewhere each tab sounds.
  if (!navigator.locks) {
    sound();
    return () => clearInterval(timer);
  }
  const stop = new AbortController();
  const ask = () => {
    void navigator.locks
      .request(RING_LOCK, { signal: stop.signal }, () => {
        if (stop.signal.aborted) return;
        sound();
        return new Promise<void>((done) => stop.signal.addEventListener("abort", () => done()));
      })
      .catch(() => {});
  };
  const wait =
    navigator.userActivation?.hasBeenActive === false
      ? UNTOUCHED_TAB_MS
      : notificationAudience().mine
        ? 0
        : OTHER_TAB_MS;
  const asking = setTimeout(ask, wait);
  return () => {
    clearTimeout(asking);
    clearInterval(timer);
    stop.abort();
  };
}

const savedOver = () => endedRingsOf(storage.get(STORAGE_KEYS.ringsOver), Date.now());
const sameEnd = (a: EndedRing) => (b: EndedRing) =>
  a.callId === b.callId && a.ringId === b.ringId && a.until === b.until;

/**
 * The calls ringing me, in any workspace of mine (ADR 0298): heard on the socket of the one on screen, or asked for as
 * it opens and after a drop. `inCall`: the call this tab is in, which never rings here.
 */
export function useRings(orgId: string, inCall: () => string | null) {
  const api = useApi();
  const { t } = useTranslation();
  const toast = useToast();
  const connection = useRealtimeConnection();
  const rings = useRef<Rings>({ on: [], over: [] });
  /** Each end as it came, with the server's reason or none (ended here): what tells an answer asked for before it. */
  const ends = useRef<{ ringId: string | null; reason?: CallRingOverReason }[]>([]);
  const [on, setOn] = useState<Rings["on"]>([]);
  const become = useCallback((next: Rings) => {
    rings.current = next;
    setOn(next.on);
  }, []);

  /** What ended in another tab, or here before a reload, is over in this one. */
  const heedOtherTabs = useCallback(() => {
    const news = savedOver().filter((o) => !rings.current.over.some(sameEnd(o)));
    if (!news.length) return;
    ends.current.push(...news.map((o) => ({ ringId: o.ringId })));
    become(news.reduce((all, o) => endRing(all, o, Date.now()), rings.current));
  }, [become]);

  const hear = useCallback(
    (ring: HeardRing) => {
      heedOtherTabs();
      if (ring.callId !== inCall()) become(hearRing(rings.current, ring, Date.now()));
    },
    [become, heedOtherTabs, inCall],
  );

  /** Ends a ring on this device: answered, declined, silenced, or over for everyone. */
  const end = useCallback(
    (ring: Pick<HeardRing, "ringId" | "callId"> & { reason?: CallRingOverReason }) => {
      ends.current.push({ ringId: ring.ringId, reason: ring.reason });
      heedOtherTabs();
      const next = endRing(rings.current, ring, Date.now());
      if (next === rings.current) return;
      become(next);
      storage.set(STORAGE_KEYS.ringsOver, JSON.stringify(next.over));
      if (ring.ringId) void clearShownPushes([ring.ringId]);
    },
    [become, heedOtherTabs],
  );

  /**
   * Asks the server for one ring and shows it if it goes on, though it ended here before; an end that comes while the
   * server answers is newer than the answer. Null: the server couldn't say.
   */
  const ask = useCallback(
    async (ringId: string) => {
      heedOtherTabs();
      const before = ends.current.length;
      const answer = await api.calls.ringing(ringId).catch(() => null);
      heedOtherTabs();
      const ring = answer?.rings.find((r) => r.ringId === ringId);
      const ended = ends.current.slice(before).find((e) => e.ringId === ringId);
      if (ended?.reason) return { ring: undefined, over: ended.reason };
      if (ring && !ended) {
        const over = rings.current.over.filter((o) => o.ringId !== ringId && (o.ringId || o.callId !== ring.callId));
        storage.set(STORAGE_KEYS.ringsOver, JSON.stringify(over));
        become({ ...rings.current, over });
        hear(ringOf(ring, Date.now()));
      }
      const up = rings.current.on.find((r) => r.ringId === ringId);
      if (up && answer?.over) end(up);
      return answer && { ring, over: answer.over };
    },
    [api, become, end, hear, heedOtherTabs],
  );

  /** What rings now, and how what rang here ended while nobody could say so. */
  const catchUp = useCallback(async () => {
    const mine = rings.current.on.filter((r) => r.ringId);
    const asked = mine.length ? mine : [null];
    await Promise.all(
      asked.map(async (ring) => {
        const answer = await api.calls.ringing(ring?.ringId ?? undefined);
        if (ring && answer.over) end(ring);
        for (const r of answer.rings) hear(ringOf(r, Date.now()));
      }),
    ).catch(() => {});
  }, [api, end, hear]);

  /** A click on a ring's notification: the ring again, or why it is over. False: the server couldn't say. */
  const open = useCallback(
    async (ringId: string): Promise<boolean> => {
      const answer = await ask(ringId);
      if (!answer) return false;
      // Answered, with a call going on in this tab: it is on screen.
      if (!answer.ring && !(answer.over === "answered" && inCall()))
        toast.show(t(OVER_WORDS[answer.over ?? "missed"]), "info");
      return true;
    },
    [ask, inCall, t, toast],
  );

  useEffect(() => {
    if (!connection) return;
    const offEvents = connection.onUserEvent((event) => {
      const now = Date.now();
      const named = callRingOf(event);
      if (named && Date.parse(named.endsAt) > now) {
        hear(ringOf(named, now));
        // This workspace's own ring has its notification from `notification.upserted`, with the same `alert`.
        if (named.alert !== false && named.orgId !== orgId && named.callId !== inCall() && inDesktopApp()) {
          const { name } = named.from;
          const told = elsewhereNotice({
            orgId: named.orgId,
            orgName: named.orgName,
            notificationId: named.ringId,
            kind: "call_incoming",
            waiting: true,
            title: name ? t("call.ring.title", { name }) : t("desktopNotice.call_incoming"),
            body: t("call.ring.dm"),
          });
          if (told) void thisMac.notify(told.title, told.body, told.path, undefined, true).catch(() => {});
        }
      } else if (named) {
        // Past its end by this device's clock: a frame that came late, or a clock that is off. The server knows.
        become(endRing(rings.current, named, now));
        void ask(named.ringId);
      }
      const unnamed = callRingingOf(event);
      if (unnamed) hear(ringWithoutId(unnamed, orgId, now));
      const over = callRingOverOf(event);
      if (over) end(over);
      const ended = callRingEndedOf(event);
      if (ended) end({ ringId: null, callId: ended });
    });
    // Rung before this socket listened (a page that just loaded, another workspace's socket) or while it was down.
    const offStatus = connection.onStatus((status) => {
      if (status !== "open") return;
      offStatus();
      void catchUp();
    });
    if (connection.status === "open") {
      offStatus();
      void catchUp();
    }
    const offCatchUp = connection.onCatchUp(() => void catchUp());
    return () => {
      offEvents();
      offStatus();
      offCatchUp();
    };
  }, [ask, become, catchUp, connection, end, hear, inCall, orgId, t]);

  useEffect(() => {
    const heed = (event: StorageEvent) => event.key === STORAGE_KEYS.ringsOver && heedOtherTabs();
    window.addEventListener("storage", heed);
    return () => window.removeEventListener("storage", heed);
  }, [heedOtherTabs]);

  // Whatever else is heard, or isn't: each stops by itself at its end.
  useEffect(() => {
    const timers = on.map((ring) => setTimeout(() => end(ring), Math.max(0, ring.endsAt - Date.now())));
    return () => timers.forEach(clearTimeout);
  }, [on, end]);

  const ringing = on.at(-1) ?? null;
  const since = ringing?.since;
  const callId = ringing?.callId;
  // By its call and its start: what a later word of the same ring fills in never starts the sound over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the start names the ring.
  useEffect(() => (callId ? soundRing() : undefined), [callId, since]);

  return { ringing, others: on.length > 1, end, open };
}
