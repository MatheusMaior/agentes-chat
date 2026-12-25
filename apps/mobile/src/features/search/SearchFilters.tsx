import type { SearchHit } from "@agenteschat/client";
import {
  groupHitsByPlace,
  SEARCH_HAS,
  SEARCH_OPS,
  SEARCH_SORTS,
  type SearchChip,
  type SearchDirectory,
  type SearchOp,
  type SearchSort,
  type SearchWords,
  searchChipKey,
  searchChipLabel,
  searchFilterInput,
  searchTerms,
  suggestActors,
  suggestPlaces,
  typingOperator,
} from "@agenteschat/client/lib/search-filters";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Animated, { FadeOut, LayoutAnimationConfig, LinearTransition } from "react-native-reanimated";
import {
  Button,
  EmptyState,
  Filters,
  Refreshing,
  SectionHeader,
  SideScroll,
  SkeletonList,
  Text,
  TOKEN_GAP,
  Token,
  useReducedMotion,
  useRowSize,
} from "@/ui";
import { router } from "@/ui/navigation";
import { Face } from "../shared/Face";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { useOrgId } from "../shared/hooks";
import { previewOf } from "../shared/logic";
import { ActionList, Tile } from "../shared/parts";
import { useSearchHits } from "./hooks";
import { hitHref, searchPreview } from "./logic";
import { ResultGroup } from "./ResultGroup";

/** Faces and tiles in the operator picker use Material's avatar column (`ActionItem.avatar`). */
export const RESULT_LEAD = 32;

const CHIP_OUT = FadeOut.duration(120);

/**
 * The filters on the box (ADR 0123): each the kit's `Token` (a picked thing in a field) with its ×, on one line that
 * scrolls sideways. A filter added or taken off while the box shows fades and the others slide; those there when it
 * mounts just show.
 */
export function FilterChips({ chips, onRemove }: { chips: SearchChip[]; onRemove: (chip: SearchChip) => void }) {
  const { t, i18n } = useTranslation();
  const { side } = useRowSize();
  const reduced = useReducedMotion();
  const motion = reduced ? {} : { exiting: CHIP_OUT, layout: LinearTransition.duration(200) };
  return (
    <LayoutAnimationConfig skipEntering skipExiting>
      <SideScroll
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.chips, { paddingHorizontal: side }]}
      >
        {chips.map((chip) => {
          const label = searchChipLabel(t, i18n.language, chip);
          const remove = () => onRemove(chip);
          return (
            <Animated.View key={searchChipKey(chip)} {...motion}>
              <Token
                label={label}
                fresh
                onPress={remove}
                onRemove={remove}
                removeLabel={t("searchPage.removeFilter", { filter: label })}
              />
            </Animated.View>
          );
        })}
      </SideScroll>
    </LayoutAnimationConfig>
  );
}

/** With nothing typed: the recent searches first (what was looked for last is what is looked for again). */
export function RecentSearches({
  recent,
  onPick,
  onClear,
}: {
  recent: string[];
  onPick: (search: string) => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const { side } = useRowSize();
  if (recent.length === 0) return null;
  return (
    <View>
      <SectionHeader
        title={t("mobile.find.recent")}
        action={{ label: t("searchPage.clearRecent"), onPress: onClear, chevron: false }}
      />
      <View style={{ paddingHorizontal: side }}>
        <ActionList
          items={recent.map((r) => ({ key: r, icon: "clock", label: r, oneLine: true, onPress: () => onPick(r) }))}
        />
      </View>
    </View>
  );
}

/**
 * The filters in words over the search (ADR 0123 operators, said plainly): De, Em, Com arquivo, Data. Each starts
 * its operator in the field; the picker under the field takes it from there. "Data" starts `before:` (the picker says
 * how a date is written).
 */
const FILTER_WORDS: { key: "from" | "in" | "has" | "date"; op: SearchOp }[] = [
  { key: "from", op: "from" },
  { key: "in", op: "in" },
  { key: "has", op: "has" },
  { key: "date", op: "before" },
];

export function FilterWords({ onPick }: { onPick: (op: SearchOp) => void }) {
  const { t } = useTranslation();
  return (
    <View>
      <SectionHeader title={t("mobile.find.filters")} />
      <Filters
        items={FILTER_WORDS.map((f) => ({ key: f.key, label: t(`mobile.find.filterWord.${f.key}`) }))}
        value=""
        onChange={(key) => {
          const f = FILTER_WORDS.find((x) => x.key === key);
          if (f) onPick(f.op);
        }}
      />
    </View>
  );
}

/**
 * With nothing typed inside one conversation's search: the operators to start a filter with (`from:`, `in:`…; `ops`,
 * all by default), and the recent searches.
 */
export function SearchOptions({
  words,
  ops = SEARCH_OPS,
  onInsert,
  recent,
  onPickRecent,
  onClearRecent,
}: {
  words: SearchWords;
  ops?: readonly SearchOp[];
  onInsert: (word: string) => void;
  recent: string[];
  onPickRecent: (search: string) => void;
  onClearRecent: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View>
      <RecentSearches recent={recent} onPick={onPickRecent} onClear={onClearRecent} />
      <SectionHeader title={t("searchPage.options")} />
      <Filters
        items={ops.map((op) => ({ key: op, label: `${words.ops[op]}:` }))}
        value=""
        onChange={(op) => onInsert(`${words.ops[op as keyof SearchWords["ops"]]}:`)}
      />
    </View>
  );
}

/** The picker of the operator being typed: people and agents with their faces, channels and DMs, kinds. */
export function OperatorPicker({
  text,
  directory,
  words,
  onPick,
}: {
  text: string;
  directory: SearchDirectory;
  words: SearchWords;
  /** The chip, and the box's text without the operator. */
  onPick: (chip: SearchChip, rest: string) => void;
}) {
  const { t } = useTranslation();
  const { side } = useRowSize();
  const typing = typingOperator(text, words);
  if (!typing) return null;
  const rest = text.slice(0, typing.start);
  const op = typing.op;
  const items =
    op === "from" || op === "mentions"
      ? suggestActors(typing.value, directory.actors).map((a) => ({
          key: `${a.type}:${a.id}`,
          leading: <Face who={a} size={RESULT_LEAD} live={false} />,
          avatar: true,
          label: a.name,
          ...(a.handle ? { hint: `@${a.handle}` } : {}),
          oneLine: true,
          onPress: () => onPick({ op, actor: a }, rest),
        }))
      : op === "in"
        ? suggestPlaces(typing.value, directory.places).map((p) => ({
            key: p.id,
            leading: <Tile icon={p.dm ? "chat" : "hash"} size={RESULT_LEAD} />,
            avatar: true,
            label: p.dm ? t("searchPage.dm", { name: p.name }) : p.name,
            oneLine: true,
            onPress: () => onPick({ op, place: p }, rest),
          }))
        : op === "has"
          ? SEARCH_HAS.map((h) => ({
              key: h,
              label: t(`searchPage.hasLabel.${h}`),
              onPress: () => onPick({ op, value: h }, rest),
            }))
          : op === "author"
            ? (["person", "agent"] as const).map((a) => ({
                key: a,
                label: t(`searchPage.authorLabel.${a}`),
                onPress: () => onPick({ op, value: a }, rest),
              }))
            : op === "pinned"
              ? [
                  {
                    key: "pinned",
                    icon: "pin" as const,
                    label: t("searchPage.pinnedChip"),
                    onPress: () => onPick({ op }, rest),
                  },
                ]
              : // Dates are typed (`before:2026-10-01`), the format is the hint.
                [];
  return (
    <View>
      <SectionHeader title={t(`searchPage.option.${op}`)} />
      {items.length > 0 ? (
        <View style={{ paddingHorizontal: side }}>
          <ActionList items={items} />
        </View>
      ) : (
        <Text tone="faint" style={[styles.hint, { paddingHorizontal: side }]}>
          {op === "in" || op === "from" || op === "mentions"
            ? t("common.noMatch", { q: typing.value })
            : t("searchPage.dateHint")}
        </Text>
      )}
    </View>
  );
}

/**
 * Messages that pass the filters (ADR 0123), by where they were said (a thread's replies under the thread), the
 * search's words lit, with the sort; a tap opens the conversation at the message (a reply in its thread), or
 * `onPick` takes it.
 */
export function FilteredResults({
  chips,
  text,
  directory,
  sort,
  onSort,
  onClear,
  onOpen,
  onPick,
}: {
  chips: SearchChip[];
  text: string;
  directory: SearchDirectory;
  sort: SearchSort;
  onSort: (sort: SearchSort) => void;
  /** Removes every chip; without it, no way to (a DM's search holds to it). */
  onClear?: () => void;
  onOpen: () => void;
  onPick?: (hit: SearchHit) => void;
}) {
  const { t, i18n } = useTranslation();
  const { side } = useRowSize();
  const filters = searchFilterInput(chips, sort);
  const hits = useSearchHits(useOrgId(), text, ["message"], filters);
  const list = hits.data ?? [];
  const empty = hits.isSuccess && !hits.isPlaceholderData && list.length === 0;
  const emptyTitle = empty
    ? t("common.noMatch", { q: text.trim() || chips.map((c) => searchChipLabel(t, i18n.language, c)).join(" ") })
    : "";
  const place = (id: string) => directory.places.find((p) => p.id === id);
  const placeName = (id: string) => {
    const p = place(id);
    return p ? (p.dm ? t("searchPage.dm", { name: p.name }) : `#${p.name}`) : t("mobile.find.messages");
  };
  const terms = searchTerms(text);
  const query = JSON.stringify([text, filters]);
  // Without a thread title, its first message can be a whole paragraph.
  const threadName = (title: string, channelId: string) => {
    const p = place(channelId);
    const name = searchPreview(previewOf(title), terms).text;
    const where = p && !p.dm ? t("searchPage.panel.threadIn", { channel: p.name }) : null;
    return [name, where].filter(Boolean).join(" · ") || t("mobile.chat.thread");
  };
  const open = (hit: SearchHit) => {
    onOpen();
    if (onPick) onPick(hit);
    else router.push(hitHref(hit));
  };
  return (
    <View>
      <Filters
        items={SEARCH_SORTS.map((s) => ({ key: s, label: t(`searchPage.sort.${s}`) }))}
        value={sort}
        onChange={(s) => onSort(s as SearchSort)}
      />
      <View style={styles.res}>
        {!empty ? (
          <View style={[styles.bar, { paddingHorizontal: side }]}>
            <Text tone="faint" accessibilityRole="text">
              {hits.isPlaceholderData
                ? ""
                : list.length >= 100
                  ? t("searchPage.countMore", { count: 100 })
                  : list.length > 0
                    ? t("searchPage.count", { count: list.length })
                    : ""}
            </Text>
            {onClear && chips.length > 0 ? (
              // The kit's quiet button (its press, its tap, its 44-point target): × takes every filter off.
              <Button
                variant="ghost"
                size="sm"
                icon="x"
                label={t("searchPage.filtersApplied", { count: chips.length })}
                onPress={onClear}
              />
            ) : null}
          </View>
        ) : null}
        {/* The results' own shape while they come, never a spinner. */}
        {hits.isLoading ? <SkeletonList rows={3} /> : null}
        {hits.isError && !hits.data ? <LoadFailed onRetry={() => void hits.refetch()} /> : null}
        <Refreshing busy={hits.isPlaceholderData} label={t("common.loading")}>
          <View
            collapsable={false}
            pointerEvents={hits.isPlaceholderData ? "none" : "auto"}
            aria-hidden={hits.isPlaceholderData}
          >
            {groupHitsByPlace(list).map((g) => (
              <ResultGroup
                key={g.key}
                title={g.thread ? threadName(g.thread.title, g.channelId) : placeName(g.channelId)}
                query={query}
                items={g.hits.map((hit) => ({ hit, onPress: () => open(hit) }))}
                terms={terms}
              />
            ))}
            {empty ? (
              onClear && chips.length > 0 ? (
                <NoResults icon="filter" title={emptyTitle} label={t("filters.clearAll")} onPress={onClear} />
              ) : (
                <EmptyState size="inline" title={emptyTitle} />
              )
            ) : null}
          </View>
        </Refreshing>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { gap: TOKEN_GAP, paddingBottom: 8 },
  // The operator's empty state, at the headers' text column.
  hint: { paddingTop: 8, paddingBottom: 6 },
  res: { paddingTop: 2 },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingTop: 8 },
});
