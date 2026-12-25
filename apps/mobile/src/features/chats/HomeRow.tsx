import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { type SwipeAction, SwipeRow } from "@/ui";
import type { RowAction } from "../channel-sectors/menus";
import { useColors } from "../shared/hooks";
import { ConversationItem } from "./ConversationRowView";
import type { ConversationRow } from "./logic";
import { ROW_KEYS, rowKeys } from "./row-keys";
import type { RowFacts } from "./rowFacts";

export interface HomeRowProps {
  row: ConversationRow;
  facts: RowFacts;
  live: boolean;
  /** Whether it is one of Favoritos; null: it can't be, and the row doesn't swipe. */
  favorite: boolean | null;
  /** What it can be marked as now, read or not read; null: neither. */
  mark: "read" | "unread" | null;
  /** The long press's sheet, its actions (iOS's own menu) and what it does, for screen readers. */
  onHold: (row: ConversationRow) => void;
  holdActions: (row: ConversationRow) => RowAction[];
  holdLabel: string;
  /** A row for an agent with no conversation yet: starts one. */
  onStart?: (agentId: string) => void;
  /** One of Favoritos leading the list (their strip is off): a small pin at its end. */
  pinned?: boolean;
}

const ANDROID = Platform.OS === "android";

/**
 * A row of Conversas' Recentes, and of its "See all": the conversation's row, which a swipe to the left slides off the
 * keys of what is done most (`rowKeys`; the row stays opaque over them, so the sky never shows), and whose long press
 * has the rest (iOS's own menu under the preview, a sheet elsewhere). Memoized on plain values and stable handlers: it
 * draws again only when its own row, its words or its place change.
 */
export const HomeRow = memo(function HomeRow({
  row,
  facts,
  live,
  favorite,
  mark,
  onHold,
  holdActions,
  holdLabel,
  onStart,
  pinned = false,
}: HomeRowProps) {
  const { t } = useTranslation();
  const c = useColors();
  const keys = useMemo(
    () =>
      rowKeys(row, favorite, mark, ANDROID).map((key): SwipeAction => {
        const { does, icon } = ROW_KEYS[key];
        const label = t(ROW_KEYS[key].label);
        return {
          label,
          word: t(ROW_KEYS[key].word),
          icon,
          filled: key === "unfavorite",
          // The menu's own action as it stands when the key is pressed: gone or turned round meanwhile, nothing is done.
          onAction: () =>
            holdActions(row)
              .find((a) => a.key === does && a.label === label)
              ?.run(),
        };
      }),
    [row, favorite, mark, t, holdActions],
  );
  const view = (
    <ConversationItem
      roomy
      row={row}
      facts={facts}
      live={live}
      onHold={onHold}
      holdLabel={holdLabel}
      holdActions={holdActions}
      pinned={pinned}
      {...(onStart ? { onStart } : {})}
    />
  );
  if (keys.length === 0) return view;
  return (
    <SwipeRow right={keys} full={mark !== null}>
      <View style={{ backgroundColor: c.bg }}>{view}</View>
    </SwipeRow>
  );
});
