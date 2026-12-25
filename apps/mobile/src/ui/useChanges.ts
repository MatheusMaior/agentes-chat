import { useState } from "react";

/**
 * How many times `value` changed since this part was first drawn. What a change animates, a list opening doesn't: 0
 * until something changes in front of the person, so a row costs no animated view and no style until then. It is state
 * and not a ref: what is drawn at leisure (`useDeferredValue`) can be thrown away halfway and drawn again, and a ref
 * counted each try, so what stood there was taken for new and blinked.
 */
export function useChanges(value: string | boolean): number {
  const [seen, setSeen] = useState({ value, changes: 0 });
  if (seen.value === value) return seen.changes;
  const changes = seen.changes + 1;
  setSeen({ value, changes });
  return changes;
}
