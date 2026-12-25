import { useChannels, useDms } from "@agenteschat/client";
import { titledWithUnread, unreadTotal } from "@agenteschat/client/lib/unread";
import { useEffect } from "react";

/** The total this put in front of the tab's title last ("(3) "); "" for none. */
let mine = "";

/** A tab's title as its page set it, without the total in front. */
export const withoutUnread = (title: string) => (mine && title.startsWith(mine) ? title.slice(mine.length) : title);

/**
 * The tab's title carries the unread total, "(3) agentes.chat" (unread DM messages and mentions of me, what the
 * sidebar's numbers add up to; DMs with `hiddenAgents` left out, as the sidebar leaves them), over whatever title a
 * page sets.
 */
export function useUnreadTitle(orgId: string, hiddenAgents: ReadonlySet<string>) {
  const channels = useChannels(orgId).data;
  const dms = useDms(orgId).data;
  const total = unreadTotal(channels ?? [], dms ?? [], hiddenAgents);
  useEffect(() => {
    const apply = () => {
      const next = titledWithUnread(document.title, total, mine);
      mine = next.prefix;
      if (next.title !== document.title) document.title = next.title;
    };
    apply();
    // Pages set their own titles: put the total back in front each time.
    const head = document.querySelector("head");
    const watch = head ? new MutationObserver(apply) : null;
    if (head) watch?.observe(head, { subtree: true, childList: true, characterData: true });
    return () => {
      watch?.disconnect();
      document.title = withoutUnread(document.title);
      mine = "";
    };
  }, [total]);
}
