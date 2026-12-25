import { namesPlace } from "./landing";

const hears = new Set<() => void>();

/**
 * Hears that something goes to one of the places at the tabs' foot by its name, as it goes: a screen of the app
 * (`@/ui/navigation`), or a link from outside it (`app/+native-intent.tsx`). The place may be the one in front already:
 * nothing else says it was asked for.
 */
export function onPlaceAsked(hear: () => void): () => void {
  hears.add(hear);
  return () => {
    hears.delete(hear);
  };
}

/** Something goes to `href`: said to whoever hears it when that is a place. */
export function goesTo(href: string | { pathname?: string }) {
  if (namesPlace(href)) for (const hear of [...hears]) hear();
}
