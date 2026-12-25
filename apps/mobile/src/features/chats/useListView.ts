import { startTransition, useCallback, useDeferredValue, useMemo, useState } from "react";
import { type ListFilter, type ListView, showing, showingMore, wholeList } from "./filter";

/**
 * What the home's list shows (`ListView`), all of the conversations each time the app opens. The word answers the finger
 * at once (`filter`) and the list follows (`listed`), so a long one never holds it. Another workspace starts over.
 */
export function useListView(orgId: string): {
  filter: ListFilter;
  listed: ListFilter;
  /** How many rows each choice's list holds; the one on show grows as its end comes near (`more`). */
  held: ListView["held"];
  choose: (filter: ListFilter) => void;
  more: () => void;
} {
  const [kept, setKept] = useState(() => wholeList(orgId));
  const view = useMemo(() => (kept.of === orgId ? kept : wholeList(orgId)), [kept, orgId]);
  const late = useDeferredValue(view);
  // Another workspace's list never waits: the one before it is of rows no longer here.
  const { filter: listed, held } = late.of === orgId ? late : view;
  const change = useCallback(
    (to: (view: ListView) => ListView) => setKept((was) => to(was.of === orgId ? was : wholeList(orgId))),
    [orgId],
  );
  const choose = useCallback((next: ListFilter) => change((was) => showing(was, next, listed)), [change, listed]);
  const more = useCallback(() => startTransition(() => change((was) => showingMore(was, listed))), [change, listed]);
  return { filter: view.filter, listed, held, choose, more };
}
