import { space as SPACE } from "@agenteschat/tokens";

/**
 * A row of an item list (`ItemRows`), as the web's `.ac-itemlist`: 8 above and below its words, a hairline over every
 * row but the first, and none of that room outside the list's first and last rows. Pure (no React Native import), so it
 * is unit-tested.
 */
export function itemRowEdges<C>(index: number, count: number, line: C, hairline: number) {
  return {
    paddingTop: index === 0 ? 0 : SPACE[2],
    paddingBottom: index === count - 1 ? 0 : SPACE[2],
    ...(index > 0 ? { borderTopWidth: hairline, borderTopColor: line } : {}),
  };
}
