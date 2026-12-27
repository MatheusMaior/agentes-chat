import type { Actor, CalendarProposal } from "@agenteschat/client";
import { useCallsAvailable, useChannels, useDms, useLiveCalls } from "@agenteschat/client";
import {
  type CalItem,
  type CallPlace,
  GOOGLE_CALENDAR,
  type ItemMark,
  placeText,
} from "@agenteschat/client/lib/calendar";
import { MEETING_PLATFORMS } from "@agenteschat/client/lib/call-card";
import { Icon, type IconName } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

const ICON = {
  call: "call",
  event: "calendar",
  reminder: "bell",
  task: "stageTodo",
} as const satisfies Partial<Record<ItemMark, IconName>>;

/** The services with a mark of their own. */
const BRANDS = { ...MEETING_PLATFORMS, google: GOOGLE_CALENDAR };
const isBrand = (mark: ItemMark): mark is keyof typeof BRANDS => mark in BRANDS;

/** What a mark says, for the pointer and a screen reader. */
export function useMarkName() {
  const { t } = useTranslation();
  return (mark: ItemMark) => (isBrand(mark) ? BRANDS[mark].name : t(`calendar.mark.${mark}`));
}

/** What an item is, by one small mark: Google Meet's, Teams' and Google Calendar's own, else ours. Its name is in the words beside it. */
export function Mark({ mark, size = 14 }: { mark: ItemMark; size?: 12 | 14 | 18 | 20 }) {
  const name = useMarkName()(mark);
  return (
    <span className="cal-mark" data-mark={mark} title={name} style={{ width: size, height: size }} aria-hidden="true">
      {isBrand(mark) ? <img src={BRANDS[mark].mark} alt="" /> : <Icon name={ICON[mark]} />}
    </span>
  );
}

/** Where something is held: its words, and the channel its call is in as the viewer knows it. */
export function usePlace() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const channels = useChannels(org.id);
  const dms = useDms(org.id);
  return (at: Parameters<typeof placeText>[1] & { channelId?: string | null }) => {
    const dm = dms.data?.find((d) => d.channelId === at.channelId);
    const channel: CallPlace | null = dm
      ? { name: dm.with.name, dm: true }
      : (channels.data?.find((c) => c.id === at.channelId) ?? null);
    return { channel, text: placeText(t, at, channel) };
  };
}

/** What an agent's proposed event will be held in, in words: its call's channel or its meeting's platform, never a link. */
export function useProposalPlace() {
  const place = usePlace();
  return ({ callChannelId, location, meeting }: Pick<CalendarProposal, "callChannelId" | "location" | "meeting">) =>
    place({ call: Boolean(callChannelId), channelId: callChannelId, location, meeting }).text;
}

/** Who is in an event's call now: the live call itself, which says so sooner than the event does. */
export function useCallPeople(event: Pick<CalItem, "call" | "channelId" | "inCall">, on: boolean): Actor[] {
  const { org } = useOrg();
  const available = useCallsAvailable(org.id);
  const asked = on && available && Boolean(event.call);
  const live = useLiveCalls(org.id, asked).data;
  if (!asked) return [];
  if (!live) return event.inCall ?? [];
  const call = live.find((c) => c.channelId === event.channelId && c.state === "live" && !c.meetingId);
  return (call?.participants ?? []).filter((p) => p.state === "in").map((p) => ({ type: p.kind, id: p.id }));
}
