import { memo, useDeferredValue, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import Animated from "react-native-reanimated";
import { FADE_IN, SectionHeader, useReducedMotion } from "@/ui";
import { RecentPlaceRow } from "../chats/RecentPlaceRow";
import { ConversationRows } from "./ConversationRows";
import { talksOf } from "./logic";
import type { SearchModel } from "./model";
import { FilterChips, FilteredResults, FilterWords, OperatorPicker, RecentSearches } from "./SearchFilters";
import { SearchResults } from "./SearchResults";

/** Places the empty search lists ("Onde você esteve"), or conversations from a server without them. */
const RECENT = 6;

/**
 * What the search shows under its field: the chips of the typed operators, the picker while one is typed, the
 * results grouped with their counts (by channel and sorted when there are chips); with nothing typed, the recent
 * searches, the filters in words (De, Em, Com arquivo, Data: each starts its operator) and where I was on any device
 * (`GET …/recents`; an older server: the recent conversations).
 *
 * All of it follows the field a beat behind: a letter shows in the field first, and those typed on its heels come in
 * before anything is drawn for it, so what stood here stays until what the words find takes its place whole. As the
 * search opens too: its page and the bar answer the tap at once, then this fades in on the page. Drawn with them, its
 * rows held that answer back on a slow phone.
 */
export function SearchBody({ model }: { model: SearchModel }) {
  const reduced = useReducedMotion();
  const shown = useDeferredValue<SearchModel | null>(model, null);
  // Of the words before: it takes no tap.
  const stale = shown === null || shown.q !== model.q || shown.chips !== model.chips;
  // A native view at all times (`collapsable`): else each letter typed moved every row out of its parent and back.
  return (
    <View collapsable={false} pointerEvents={stale ? "none" : "auto"} aria-hidden={stale}>
      {shown ? (
        <Animated.View entering={reduced ? undefined : FADE_IN}>
          <Body model={shown} />
        </Animated.View>
      ) : null}
    </View>
  );
}

const Body = memo(function Body({ model }: { model: SearchModel }) {
  const { t } = useTranslation();
  const { rows } = model.list;
  const recent = useMemo(
    () =>
      talksOf(rows)
        .slice(0, RECENT)
        .map((row) => ({ row, by: null })),
    [rows],
  );
  return (
    <>
      {model.chips.length > 0 ? <FilterChips chips={model.chips} onRemove={model.removeChip} /> : null}
      {model.typing ? (
        <OperatorPicker
          text={model.q}
          directory={model.directory}
          words={model.searchingWords}
          onPick={model.pickOperator}
        />
      ) : model.chips.length > 0 ? (
        <FilteredResults
          chips={model.chips}
          text={model.text}
          directory={model.directory}
          sort={model.sort}
          onSort={model.setSort}
          onClear={() => model.setChips([])}
          onOpen={model.remember}
        />
      ) : model.hasWords ? (
        <SearchResults q={model.text} onClear={model.clearWords} />
      ) : (
        <View>
          <RecentSearches recent={model.recent} onPick={model.pickRecent} onClear={model.clearRecent} />
          <FilterWords onPick={model.startOp} />
          {model.places.data && model.places.data.length > 0 ? (
            <View>
              <SectionHeader title={t("recents.palette")} />
              {model.places.data.slice(0, RECENT).map((p, i) => (
                <RecentPlaceRow key={`${p.channelId}:${p.threadId ?? ""}`} place={p} divider={i > 0} />
              ))}
            </View>
          ) : model.places.isLoading ? null : recent.length > 0 ? (
            <View>
              <SectionHeader title={t("mobile.find.conversations")} />
              <ConversationRows found={recent} all={rows} />
            </View>
          ) : null}
        </View>
      )}
    </>
  );
});
