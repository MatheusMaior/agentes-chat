import { useChannelCall } from "@agenteschat/client";
import { callIdentity } from "@agenteschat/client/lib/call-card";
import { raisedHands } from "@agenteschat/client/lib/call-grid";
import { type RosterMark, type RosterVoiceMark, rosterMarks } from "@agenteschat/client/lib/call-roster";
import { HandChip, Icon, type IconName, Tip } from "@agenteschat/ui";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lookOf } from "@/lib/look";
import { fadeOf, revealBy } from "@/lib/reveal-in";
import { useCallState, useCalls } from "./CallProvider";
import { useVoiceBackOn } from "./CallStage";
import { useCallName } from "./CallTile";
import { RecordingBadge } from "./recording";

const MARK_ICON: Record<RosterMark | RosterVoiceMark, IconName> = {
  hand: "hand",
  screen: "screenShare",
  camera: "camera",
  silenced: "mute",
  micOff: "micOff",
  quiet: "micOff",
  capped: "micOff",
};

/**
 * Under a voice channel in the sidebar, a tree from its speaker icon: who is in its call now, with small marks at each
 * row's end, like Discord's: a shared screen, a camera on, the microphone off (what each device told the server, so
 * people outside the call see them too). While this tab is in the call, the room's own state goes first, adding who
 * speaks (a ring on the face, the branch in full colour) and a raised hand.
 */
export function VoiceRoster({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const calls = useCalls();
  const call = useChannelCall(org.id, channelId, Boolean(calls?.available));
  const room = useCallState((s) => (s.channelId === channelId ? s.members : null));
  const name = useCallName();
  const back = useVoiceBackOn();
  const dir = useDirectory(org.id);
  const list = useRef<HTMLUListElement>(null);
  const inCall = call?.participants.filter((p) => p.state === "in" || p.state === "joining") ?? [];
  // My call's tree stays in sight above the call's panel at the sidebar's foot, as its people come and go.
  const mine = room !== null;
  const rows = inCall.length;
  useEffect(() => {
    const el = list.current;
    const column = el?.closest<HTMLElement>(".sidebar__scroll");
    if (!mine || !rows || !el || !column) return;
    const frame = requestAnimationFrame(() => {
      const anchor = el.previousElementSibling ?? el;
      const by = revealBy(column.getBoundingClientRect(), el.getBoundingClientRect(), anchor.getBoundingClientRect(), {
        head: fadeOf(column, "--sidebar-fade-top"),
        foot: fadeOf(column, "--sidebar-fade-bottom"),
      });
      if (by > 0) column.scrollTop += by;
    });
    return () => cancelAnimationFrame(frame);
  }, [mine, rows]);
  if (!calls?.available || !call) return null;
  if (inCall.length === 0) return null;
  const hands = raisedHands(room ?? []).map((m) => m.identity);
  const said = (mark: RosterMark | RosterVoiceMark, who: string) =>
    mark === "micOff"
      ? t("call.micOff")
      : mark === "capped"
        ? t("call.capped", { name: who, date: back })
        : t(`call.roster.${mark}`);
  return (
    <ul ref={list} className="voice-roster" aria-label={t("call.people", { count: inCall.length })}>
      {call.recording?.state === "recording" && (
        <li className="voice-roster__row voice-roster__rec">
          <RecordingBadge channelId={channelId} size="sm" />
        </li>
      )}
      {inCall.map((p) => {
        const live = room?.find((m) => m.identity === callIdentity(p.kind, p.id));
        const who = name(p.kind, p.id);
        const speaking = Boolean(live?.speaking || live?.activity === "speaking");
        const { marks, voice } = rosterMarks(live ?? p);
        const place = hands.indexOf(callIdentity(p.kind, p.id)) + 1;
        const mark = (m: RosterMark | RosterVoiceMark) =>
          m === "hand" ? (
            // The pixel hand in its owner's tones and its place in line, as on the call's tiles.
            <HandChip
              key={m}
              className="voice-roster__mark voice-roster__hand"
              size="sm"
              place={place || undefined}
              color={p.kind === "agent" ? lookOf(dir.anyAgent(p.id))?.color : undefined}
              label={place ? t("call.roster.handPlace", { place }) : said(m, who)}
            />
          ) : (
            <Tip key={m} look="ac-msg__tip" align="end" tip={said(m, who)} className="voice-roster__mark" data-mark={m}>
              <Icon name={MARK_ICON[m]} size={16} label={said(m, who)} />
            </Tip>
          );
        return (
          <li
            key={`${p.kind}:${p.id}`}
            className="voice-roster__row ac-iconline"
            data-joining={p.state === "joining" || undefined}
            data-speaking={speaking || undefined}
          >
            <span className="voice-roster__face">
              <ActorAvatar actor={{ type: p.kind, id: p.id }} name={who} size="xs" speaking={speaking} />
            </span>
            <span className="voice-roster__line">
              <span className="voice-roster__name">{who}</span>
              {(live || p.micOn != null || voice) && (
                <span className="voice-roster__marks">
                  {marks.map(mark)}
                  {/* Kept while empty: a microphone going on and off never moves the name. */}
                  <span className="voice-roster__voice">{voice && mark(voice)}</span>
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
