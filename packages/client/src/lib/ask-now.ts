import type { Query, QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * Asks for these reads now, each from its first try, and says at their first answers whether all of them came.
 *
 * With nothing kept, TanStack hands a refetch the read already on its way, and one the server didn't answer may wait
 * half a minute for its next try (`busyRetryDelay`): "try now" asked nothing until then, and only knew once that read's
 * two minutes of tries were over. Here a try that failed is an answer, and the tries after it go on by themselves. A
 * read nothing asks for is left alone.
 */
export function askNow(client: QueryClient, ...keys: readonly QueryKey[]): Promise<boolean> {
  const cache = client.getQueryCache();
  const answers = keys.map((queryKey) => {
    const query = cache.find({ queryKey, exact: true });
    return query && (query.state.fetchStatus !== "idle" || !query.isDisabled()) ? startOver(client, query) : false;
  });
  return Promise.all(answers).then((came) => came.every(Boolean));
}

/** The read from its first try, in place of the one on its way (TanStack's own way to replace one: a silent cancel). */
function startOver(client: QueryClient, query: Query): Promise<boolean> {
  // A list's next page on its way is asked for as that page, not as the whole list again.
  const page = query.state.fetchStatus === "idle" ? null : query.state.fetchMeta;
  void query.cancel({ silent: true });
  const answer = new Promise<boolean>((done) => {
    const off = client.getQueryCache().subscribe((event) => {
      if (event.query !== query || (event.type !== "updated" && event.type !== "removed")) return;
      const action = event.type === "updated" ? event.action : null;
      // Data written meanwhile (a live event) isn't this read's.
      const came = action?.type === "success" && !action.manual;
      if (!came && action && action.type !== "failed" && query.state.fetchStatus !== "idle") return;
      off();
      done(came);
    });
  });
  // A copy: with what the last one had, the failures counted so far would stay.
  const again = page ? { cancelRefetch: true, meta: { ...page } } : { cancelRefetch: true };
  void query.fetch(undefined, again).catch(() => undefined);
  return answer;
}
