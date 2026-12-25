import { useMarkChannelRead } from "@agenteschat/client";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { haptics, type RowMenuItem } from "@/ui";
import { useOrgId } from "../shared/hooks";
import { unreadIds } from "./filter";
import type { ConversationRow } from "./logic";

/**
 * "Marcar tudo como lido", in the menu at the end of the words over the list, as the web's Não lidas has it: every
 * conversation with something unread, at once. With fewer than two it is not there: a row's own swipe reads one.
 */
export function useReadAll(rows: readonly ConversationRow[]): readonly RowMenuItem[] {
  const { t } = useTranslation();
  const { mutate: markRead } = useMarkChannelRead(useOrgId());
  // As one word, so the item is made again only when which ones are unread changes.
  const ids = unreadIds(rows).join(" ");
  return useMemo(() => {
    const unread = ids.split(" ");
    if (unread.length < 2) return [];
    return [
      {
        label: t("unreads.markAll"),
        icon: "read",
        sf: "checkmark.message",
        section: "read",
        onPress: () => {
          haptics.success();
          for (const id of unread) markRead(id);
        },
      },
    ];
  }, [ids, markRead, t]);
}
