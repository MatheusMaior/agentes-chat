import { islandNoticeOf, noticeElsewhereOf } from "@agenteschat/client/lib/island";
import { playSound, soundForNotification } from "@agenteschat/client/lib/sounds";
import { useEffect, useRef } from "react";
import { elsewhereNotice, inDesktopApp, thisMac } from "@/lib/desktop";
import { island } from "@/lib/island";
import { notificationAudience } from "@/lib/sounds";
import { useRealtimeConnection } from "@/realtime/context";

/** Someone meant me, though nothing waits. */
const FOR_ME: ReadonlySet<string> = new Set(["dm", "mention", "call_missed"]);

/**
 * What reaches me in my other workspaces while this one (`orgId`) is open, told as this one's is (ADR 0071): the
 * island in a tab in view, its sound, and the desktop app's notification, which the app keeps for a window without the
 * focus. This workspace's own come as `notification.upserted`.
 */
export function useNoticesElsewhere(orgId: string) {
  const connection = useRealtimeConnection();
  /** Told already: the server's job may say one again. */
  const heard = useRef(new Set<string>());
  useEffect(
    () =>
      connection?.onUserEvent((event) => {
        const notice = noticeElsewhereOf(event);
        if (!notice || notice.orgId === orgId) return;
        const key = `${notice.notificationId} ${notice.at}`;
        if (heard.current.has(key)) return;
        heard.current.add(key);
        if (document.visibilityState === "visible") island.arrive(islandNoticeOf(notice));
        const { mine, background } = notificationAudience();
        const news = { kind: notice.kind, waiting: notice.waiting, count: 1, readAt: null, doneAt: null };
        const sound = mine ? soundForNotification(news, background) : null;
        if (sound) playSound(sound);
        if (!inDesktopApp()) return;
        const told = elsewhereNotice(notice);
        // What is for the person, and the workspace on screen, go before this one's news.
        const yields = !notice.waiting && !FOR_ME.has(notice.kind);
        if (told) void thisMac.notify(told.title, told.body, told.path, told.stop, false, yields).catch(() => {});
      }),
    [connection, orgId],
  );
}
