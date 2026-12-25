import { useRecents } from "@agenteschat/client";
import {
  dedupe,
  formatSearch,
  parseSearch,
  rememberSearch,
  type SearchChip,
  type SearchOp,
  type SearchSort,
  searchChipKey,
  searchSortFor,
  searchWords,
  typingOperator,
} from "@agenteschat/client/lib/search-filters";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Keyboard } from "react-native";
import { STORED } from "@/lib/storage";
import { useOrgId, usePullRefresh } from "../shared/hooks";
import { useLatest } from "../shared/parts";
import { useConversations } from "../shared/queries";
import { useRecentSearches, useSearchDirectory } from "./hooks";
import { searchQueryRoot, typeSearch } from "./logic";

/**
 * Where the search's words are typed: the field in the bar at the foot of the phone's tabs (`features/tabs`), or the
 * search screen's own, under a wide window's large title. The words and whether the search is on are kept by whoever
 * draws the field; the model reads and sets them through this.
 */
export interface SearchWords {
  q: string;
  setQ: (q: string) => void;
  searching: boolean;
  setSearching: (on: boolean) => void;
  focus: () => void;
  blur: () => void;
}

/**
 * The search, apart from where it is drawn: the typed words read into chips (operators, ADR 0123), the sort, the
 * recent searches kept per workspace on this phone, where I was on any device (`GET …/recents`) and the recent
 * conversations (what an older server, without those places, has instead). `SearchBody` draws it.
 */
export function useSearchModel(words: SearchWords) {
  const { t } = useTranslation();
  const { q, setQ, searching, setSearching } = words;
  const list = useConversations();
  const [chips, setChips] = useState<SearchChip[]>([]);
  // Null until picked: by relevance with words, newest first without (as on the web).
  const [sort, setSort] = useState<SearchSort | null>(null);
  const orgId = useOrgId();
  const places = useRecents(orgId);
  const directory = useSearchDirectory();
  const searchingWords = useMemo(() => searchWords(t), [t]);
  const text = parseSearch(q, directory, searchingWords).text;
  const hasWords = q.trim().length > 0 || chips.length > 0;

  // Recent searches: this phone's, per workspace.
  const [recent, saveRecent] = useRecentSearches(STORED.searchRecent, orgId);
  const remember = () => {
    const s = formatSearch(chips, text);
    if (s) saveRecent(rememberSearch(recent, s));
  };
  const pickRecent = (s: string) => {
    const parsed = parseSearch(s, directory, searchingWords);
    setChips(parsed.chips);
    setQ(parsed.text);
    saveRecent(rememberSearch(recent, s));
  };
  const change = (value: string) => {
    const next = typeSearch(value, chips, directory, searchingWords);
    setChips(next.chips);
    setQ(next.q);
  };
  // Only an explicit edit asks for the keyboard, wherever the field is.
  const editWords = (value: string) => {
    setQ(value);
    words.focus();
  };
  // A filter word starts its operator in the field ("de:"), and the picker under it takes over.
  const startOp = (op: SearchOp) => editWords(`${searchingWords.ops[op]}:`);
  // Preserve the memoized result list while a new keystroke is still in the field.
  const clearWords = useLatest(() => editWords(""));
  const cancel = () => {
    setQ("");
    setChips([]);
    setSearching(false);
    words.blur();
    Keyboard.dismiss();
  };
  const removeChip = (c: SearchChip) => setChips(chips.filter((x) => searchChipKey(x) !== searchChipKey(c)));
  const pickOperator = (chip: SearchChip, rest: string) => {
    setChips(dedupe([...chips, chip]));
    setQ(rest);
  };
  return {
    q,
    text,
    chips,
    setChips,
    removeChip,
    pickOperator,
    sort: searchSortFor(sort, text),
    setSort,
    typing: typingOperator(q, searchingWords),
    directory,
    searchingWords,
    hasWords,
    /** The search is on: its field has the focus, or it has words or chips. */
    active: searching || hasWords,
    searching,
    setSearching,
    recent,
    clearRecent: () => saveRecent([]),
    remember,
    pickRecent,
    change,
    startOp,
    clearWords,
    cancel,
    list,
    places,
  };
}

export type SearchModel = ReturnType<typeof useSearchModel>;

/** A pull on the search's content asks for the conversations, where I was and every search again. */
export function useSearchPull(model: SearchModel) {
  const qc = useQueryClient();
  const orgId = useOrgId();
  return usePullRefresh(() =>
    Promise.all([
      model.list.refetch(),
      model.places.refetch(),
      qc.refetchQueries({ queryKey: searchQueryRoot(orgId), type: "active" }),
    ]),
  );
}
