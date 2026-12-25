import { useLocalSearchParams } from "expo-router";
import { ConversationListScreen } from "@/features/chats/ConversationListScreen";
import { asListFilter } from "@/features/chats/filter";
import { isListKind } from "@/features/chats/logic";
import { ThreadsScreen } from "@/features/chats/ThreadsScreen";
import { LandOn } from "@/ui/navigation";

/**
 * Lists of conversations pushed over the tabs. Recentes' "See all" from Conversas (`recent`): every conversation by
 * latest activity, or those the words over the list chose (`?show=unread`, `?show=waiting`). Threads (`threads`): threads and missions, from You › Work in every workspace, a link to them
 * (`agenteschat://threads`, the website's `/org/<id>/threads`) and the old Threads tab's `/threads` (a redirect in
 * `app.config.ts`): the tab bar has the Drive in their place (ADR 0035, addendum of 2026-11-29). Any other kind (an
 * older link to a list the home no longer has) lands back on Conversas (never a second copy of the tabs).
 */
export default function ConversationListRoute() {
  const { kind, show } = useLocalSearchParams<{ kind: string; show?: string }>();
  if (isListKind(kind)) return <ConversationListScreen show={asListFilter(show)} />;
  if (kind === "threads") return <ThreadsScreen />;
  return <LandOn href="/" />;
}
