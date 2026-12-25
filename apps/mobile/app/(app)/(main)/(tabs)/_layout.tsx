import { memo, useLayoutEffect, useState } from "react";
import { useCallOn } from "@/features/calls/CallLine";
import { useUnreadConversations, useWaitingCount } from "@/features/shared/queries";
import { AppTabs } from "@/features/tabs/AppTabs";
import { useHasWorkAlong } from "@/features/work-along/WorkAlong";

/**
 * What the bar shows besides its places: Conversas' unread conversations, what waits on you in Caixa, whether a work
 * line goes along, and whether this phone is in a call. Threads with something new count on their row in the menu.
 */
interface BarNow {
  chats: number;
  waiting: number;
  along: boolean;
  onCall: boolean;
}

const QUIET: BarNow = { chats: 0, waiting: 0, along: false, onCall: false };

/**
 * Reads what the bar shows, in a leaf of its own that draws nothing. The lists behind it (conversations, runs) refresh
 * at every message and step: each refresh redraws this leaf alone, and the bar only when a count or the line itself
 * changes. Handed over before the frame is shown, so a mark never comes in a frame late.
 */
const BarSources = memo(function BarSources({ onChange }: { onChange: (now: BarNow) => void }) {
  const chats = useUnreadConversations();
  const waiting = useWaitingCount();
  const along = useHasWorkAlong();
  const onCall = useCallOn() !== null;
  useLayoutEffect(() => onChange({ chats, waiting, along, onCall }), [onChange, chats, waiting, along, onCall]);
  return null;
});

/**
 * Conversas (the home), Drive (the workspace's files), Agentes and Caixa (`activity`: the inbox, ADR 0218), the same
 * in a team's and a personal workspace (ADR 0159), each a stack with a native header, held by the system's tabs, and
 * the search over all of them. Threads and missions have no place of their own since the Drive took theirs (ADR 0035,
 * addendum of 2026-11-29): the menu under Conversas and You have them.
 *
 * On a phone the bar at their foot is ours (`AppTabs`): the search's field over the places. A wide window (an iPad, an
 * unfolded iPhone Duo) keeps the system's own, where the search is a tab too.
 */
export default function TabsLayout() {
  const [now, setNow] = useState(QUIET);
  return (
    <>
      <BarSources onChange={setNow} />
      <AppTabs {...now} />
    </>
  );
}
