/*
 * Conversas as the person arranged it (Você › Personalizar Conversas): which of its parts show and in what order, and
 * whether the right hand's field stands under the title. Pure, so the tests run it; kept on this phone by
 * `useHomeLayout`.
 */

/** The parts that change places, in their order by default. Recentes (or Seções) is the list of conversations itself. */
export const HOME_PARTS = ["continue", "widgets", "pinned", "recent"] as const;
export type HomePart = (typeof HOME_PARTS)[number];
/** A part that may be hidden but always stands last: the channels an administrator isn't in (ADR 0151). */
export const LAST_PART = "otherChannels";
export type HidablePart = Exclude<HomePart, "recent"> | typeof LAST_PART;

export interface HomeLayout {
  /** Every part of `HOME_PARTS`, each once, in the person's order. */
  order: HomePart[];
  /** The parts turned off; Recentes is never one of them. */
  hidden: HidablePart[];
  /** The right hand's field under the large title. */
  field: boolean;
}

/**
 * What starts turned off, for being in the list already: "Continuar de onde parou", since the place I was last is its
 * first row or near it, and the favorites' strip of faces, since without it they lead the list, each with its pin. On a
 * small Android phone the strips left room for one conversation.
 */
const OFF_AT_FIRST: readonly HidablePart[] = ["continue", "pinned"];

export const DEFAULT_LAYOUT: HomeLayout = { order: [...HOME_PARTS], hidden: [...OFF_AT_FIRST], field: true };

const HIDABLE: readonly string[] = [...HOME_PARTS.filter((p) => p !== "recent"), LAST_PART];
const isPart = (v: unknown): v is HomePart => HOME_PARTS.includes(v as HomePart);
const isHidable = (v: unknown): v is HidablePart => HIDABLE.includes(v as string);

/**
 * The layout as remembered. Anything unreadable is the default; a part it doesn't name (one added since) takes its
 * default place, and a name it no longer knows is dropped.
 */
export function parseLayout(raw: string | null): HomeLayout {
  if (!raw) return DEFAULT_LAYOUT;
  try {
    const v = JSON.parse(raw) as { order?: unknown; hidden?: unknown; field?: unknown };
    const order = (Array.isArray(v.order) ? v.order : []).filter(isPart).filter((p, i, all) => all.indexOf(p) === i);
    HOME_PARTS.forEach((p, i) => {
      if (!order.includes(p)) order.splice(Math.min(i, order.length), 0, p);
    });
    const hidden = (Array.isArray(v.hidden) ? v.hidden : OFF_AT_FIRST)
      .filter(isHidable)
      .filter((p, i, all) => all.indexOf(p) === i);
    return { order, hidden, field: v.field !== false };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

/** What to keep: null when it is the default (nothing to remember). */
export function serializeLayout(layout: HomeLayout): string | null {
  return isDefaultLayout(layout) ? null : JSON.stringify(layout);
}

export function isDefaultLayout(layout: HomeLayout): boolean {
  return (
    layout.field &&
    layout.hidden.length === OFF_AT_FIRST.length &&
    layout.hidden.every((p) => OFF_AT_FIRST.includes(p)) &&
    layout.order.length === HOME_PARTS.length &&
    layout.order.every((p, i) => p === HOME_PARTS[i])
  );
}

/** Whether a part shows on Conversas. */
export const shows = (layout: HomeLayout, part: HomePart | typeof LAST_PART) =>
  !(layout.hidden as readonly string[]).includes(part);

/** The layout with `part` shown or hidden (Recentes always shows). */
export function setShown(layout: HomeLayout, part: HidablePart, on: boolean): HomeLayout {
  const hidden = layout.hidden.filter((p) => p !== part);
  return { ...layout, hidden: on ? hidden : [...hidden, part] };
}

/** The layout with the part at `from` moved to `to` (indexes in `order`). */
export function movePart(layout: HomeLayout, from: number, to: number): HomeLayout {
  const order = [...layout.order];
  const [moved] = order.splice(from, 1);
  if (!moved || to < 0 || to > order.length) return layout;
  order.splice(to, 0, moved);
  return { ...layout, order };
}
