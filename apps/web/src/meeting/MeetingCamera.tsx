import { ApiError, MEETING_ENDED, type MeetingClient, type MeetingSession, VIEW_REFUSED } from "@agenteschat/client";
import { applyFaceEvent, FACE_IDLE } from "@agenteschat/client/lib/call-faces";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MemberCamera } from "@/calls/MemberCamera";
import { type CallMedia, CallMediaContext, type CallMediaHandlers } from "@/calls/media";
import { useAfterDrawn } from "@/hooks/useAfterDrawn";
import { tellGuest } from "./handle";
import "./meeting-view.css";

/** The wait before the page asks the server again, or takes its place in the call again. */
export const RETRY_MS = 2000;
/** The guest's microphone stays open this long after the agent's last sound, so the end of a word is never cut. */
export const TALK_ENDS_MS = 500;
/** An answer on its way or being said. */
const ANSWERING: ReadonlySet<CallMember["activity"]> = new Set(["thinking", "speaking"]);
const noop = () => {};

/**
 * The agent's face as people in an outside meeting see it: the picture its guest gives the meeting as a camera, with
 * what it is written on it for whoever comes late. This page also carries the sound both ways: its microphone is the
 * meeting, sent into the call, and the agent's voice plays here for the guest to pass on. In the meeting the guest is
 * silent with its camera off, but while this page says the agent talks (`talking`) or was asked to show itself
 * (`camera`).
 */
export function MeetingCamera({ session, client }: { session: MeetingSession; client: MeetingClient }) {
  const { t } = useTranslation();
  const connect = useContext(CallMediaContext);
  const { agent } = session;
  const who = `a:${agent.id}`;
  const [member, setMember] = useState<CallMember | null>(null);
  const [face, setFace] = useState(FACE_IDLE);
  const [media, setMedia] = useState<CallMedia | null>(null);
  const first = useRef(session);

  useEffect(() => {
    const stop = new AbortController();
    const { signal } = stop;
    const listeners = new Set<(event: { type: string }) => void>();
    const end = () => {
      tellGuest({ ended: true });
      stop.abort();
    };
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const talks = (now: boolean) => {
      if (now) {
        clearTimeout(quiet);
        quiet = undefined;
        tellGuest({ talking: true });
      } else
        quiet ??= setTimeout(() => {
          quiet = undefined;
          tellGuest({ talking: false });
        }, TALK_ENDS_MS);
    };
    void client.events((event) => {
      if (event.type === MEETING_ENDED || event.type === VIEW_REFUSED) return end();
      for (const listener of listeners) listener(event);
    }, signal);

    /** In the call until the connection is lost for good, or the page is over. */
    const stay = async ({ identity, meeting, join }: MeetingSession) => {
      let drop = noop;
      const dropped = new Promise<void>((resolve) => {
        drop = resolve;
      });
      signal.addEventListener("abort", drop, { once: true });
      let here: CallMember[] = [];
      const on: CallMediaHandlers = {
        members: (members) => {
          here = members;
          const agentHere = members.find((m) => m.identity === who);
          // Gone from the call it says nothing more: a state it left behind would hold the microphone open.
          talks(!!agentHere && (agentHere.speaking || ANSWERING.has(agentHere.activity)));
          if (!agentHere) return;
          setMember(agentHere);
          tellGuest({ camera: agentHere.cameraOn });
        },
        face: (from, event) => {
          if (from === who) setFace((f) => applyFaceEvent(f, event, Date.now()));
        },
        status: (status) => {
          if (status !== "reconnecting" && status !== "connected") drop();
        },
        // The meeting's sound went: the agent would hear nothing more.
        micOff: () => drop(),
        caption: noop,
        speaking: noop,
        videoEnded: noop,
        backgroundFailed: noop,
        mutedSpeech: noop,
        micTrouble: noop,
        noiseFellBack: noop,
        link: noop,
      };
      const m = await connect(join, {
        callId: meeting.callId,
        identity,
        rawSound: true,
        media: client.media,
        refresh: async () => (await client.session()).join,
        signal,
        events: (listener) => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
        on,
      });
      try {
        const heard = here.some((x) => x.identity === identity && x.micOn);
        if (signal.aborted || !heard) return;
        setMedia(m);
        await dropped;
      } finally {
        talks(false);
        setMedia(null);
        m.disconnect();
      }
    };

    void (async () => {
      let next = first.current;
      while (!signal.aborted) {
        await stay(next).catch(noop);
        if (signal.aborted) return;
        await new Promise((r) => setTimeout(r, RETRY_MS));
        try {
          next = await client.session();
        } catch (error) {
          if (error instanceof ApiError && error.status === 401) return end();
        }
      }
    })();
    return () => stop.abort();
  }, [client, connect, who]);

  useAfterDrawn(media !== null && member !== null, () => tellGuest({ ready: true }));

  return (
    <main className="meeting-camera" data-meeting-view="camera">
      <MemberCamera
        member={member ?? idle(agent.id)}
        name={agent.name}
        agent={{ appearance: agent.appearance, cameraScene: agent.camera.scene }}
        face={face}
        level={media?.level(who)}
        // Whoever it looks at is on the other side of the camera.
        gaze={face.gaze ? [0, 0] : null}
      />
      <p className="meeting-camera__tag">{t("callMeeting.view.camera", { name: agent.name })}</p>
    </main>
  );
}

/** The agent before the call says anything of it: its face shows from the first frame. */
const idle = (id: string): CallMember => ({
  identity: `a:${id}`,
  kind: "agent",
  id,
  speaking: false,
  micOn: false,
  cameraOn: true,
  screenOn: false,
  activity: "listening",
  voice: "on",
  hand: null,
  quiet: false,
});
