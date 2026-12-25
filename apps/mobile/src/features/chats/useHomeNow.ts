import { useMemo } from "react";
import type { WorkItem } from "../agents/logic";
import type { ConversationRow } from "./logic";
import { indexRowStates, listedIn } from "./now";
import type { WaitingItem } from "./waiting";

/**
 * What each row says instead of its last message (`indexRowStates`): what waits on you there, an agent that waits for
 * its offline computer, or what it is doing. Looked up only for the rows actually drawn, and built again only when the
 * work, what waits or which conversations are listed change, never for a new message.
 */
export function useRowStates({
  rows,
  work,
  waiting,
  offline,
}: {
  rows: readonly ConversationRow[];
  work: readonly WorkItem[];
  waiting: readonly WaitingItem[];
  offline?: ReadonlyMap<string, { name: string }>;
}) {
  const ids = useMemo(() => listedIn(rows).sort().join(" "), [rows]);
  return useMemo(
    () => indexRowStates({ work, waiting, offline, listed: new Set(ids.split(" ")) }),
    [work, waiting, offline, ids],
  );
}
