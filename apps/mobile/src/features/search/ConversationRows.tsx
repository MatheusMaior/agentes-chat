import { memo } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { ConversationItem } from "../chats/ConversationRowView";
import type { ConversationRow } from "../chats/logic";
import { useRowStates } from "../chats/useHomeNow";
import { useRowFacts } from "../chats/useRows";
import { useWaitingItems } from "../chats/useWaitingItems";
import { useWorkingNow } from "../shared/queries";
import type { FoundTalk } from "./logic";
import { useFolded } from "./ResultGroup";

/** As many as stand over the keyboard. */
const FIRST = 5;

/**
 * Conversations in the search as the home draws them: the last message, or what waits on you there or its agent is
 * doing. One found by something else than its name says that instead (`by`). `all`: every conversation of mine, so a
 * request says itself on its own row only.
 */
export const ConversationRows = memo(function ConversationRows({
  found,
  all,
}: {
  found: readonly FoundTalk[];
  all: readonly ConversationRow[];
}) {
  const factsOf = useRowFacts();
  const stateOf = useRowStates({ rows: all, work: useWorkingNow(), waiting: useWaitingItems().items });
  return found.map(({ row, by }, i) => {
    const facts = factsOf(row, stateOf(row));
    return (
      <ConversationItem
        key={row.key}
        row={row}
        facts={by ? { ...facts, line: { kind: "last", lead: "", text: by }, label: by } : facts}
        divider={i > 0}
      />
    );
  });
});

/** My conversations the words name, first among the results. */
export const ConversationGroup = memo(function ConversationGroup({
  query,
  found,
  all,
}: {
  query: string;
  found: FoundTalk[];
  all: readonly ConversationRow[];
}) {
  const { t } = useTranslation();
  const { shown, header } = useFolded(t("mobile.find.conversations"), query, found, FIRST);
  if (!header) return null;
  return (
    <View>
      {header}
      <ConversationRows found={shown} all={all} />
    </View>
  );
});
