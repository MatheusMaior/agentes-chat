import { useEffect } from "react";
import { withoutUnread } from "@/hooks/useUnreadTitle";

/** The page's own title while a ring shows in its place, whatever the page sets it to meanwhile. */
let under: string | null = null;

/** The page's title: the tab's, or the one a ring covers. */
export const titleUnderRing = () => under ?? document.title;

/** While a call rings the person the tab says who calls (`title`), over the page's own title, which then comes back. */
export function useRingTitle(title: string | null) {
  useEffect(() => {
    if (!title) return;
    const cover = () => {
      // The unread total in front of it is no title of the page's.
      if (document.title.endsWith(title)) return;
      under = withoutUnread(document.title);
      document.title = title;
    };
    cover();
    const watch = new MutationObserver(cover);
    watch.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => {
      watch.disconnect();
      if (under !== null) document.title = under;
      under = null;
    };
  }, [title]);
}
