import { dark, durations } from "@agenteschat/tokens";
import type { AppColors, Scheme } from "./palette";
import type { OS } from "./type-scale";

/** A border already takes room in some fields. Draw the rim outside the layout everywhere else. */
export function fieldEdges(scheme: Scheme, moreContrast = false) {
  if (scheme === "light") return null;
  const line = moreContrast ? dark.lineStrong : dark.fieldLine;
  const lift = `inset 0px 1px 0px ${dark.fieldHighlight}, 0px 1px 2px ${dark.fieldShade}`;
  return {
    border: { borderColor: line, boxShadow: lift },
    shadow: { boxShadow: `0px 0px 0px 1px ${line}, ${lift}` },
  };
}

export type FieldEdges = ReturnType<typeof fieldEdges>;

/** When Android's search bar grows into the screen header its fill stays, but the edge goes away. */
export function searchBarSurface(colors: AppColors, edges: FieldEdges, mode: "bar" | "raised" | "expanded") {
  return {
    backgroundColor: mode === "raised" ? colors.raised : colors.tonal,
    ...(mode === "expanded" ? null : edges?.shadow),
  };
}

/** Only unselected filters share the search field's rim. */
export function filterSurface(colors: AppColors, edges: FieldEdges, os: OS, selected: boolean) {
  if (os === "android") {
    if (selected) return { backgroundColor: colors.tonal, borderColor: "transparent" };
    if (!edges) return { backgroundColor: "transparent", borderColor: colors.separator };
    return { backgroundColor: colors.raised, ...edges.border };
  }
  if (selected) return { backgroundColor: colors.ink };
  return { backgroundColor: colors.plate, ...edges?.shadow };
}

/** Native glass only when the field floats over the chat and the system allows transparency. */
export function composerGlass(available: boolean, settings: { moreContrast: boolean; reducedTransparency: boolean }) {
  return available && !settings.moreContrast && !settings.reducedTransparency;
}

/** The reply above the field keeps its sunken fill only on a solid dock. */
export function quoteSurface(colors: AppColors, glass: boolean) {
  return glass ? null : { borderRadius: 10, backgroundColor: colors.sunken };
}

/** A held recording shares the field's glass. Its wave fades to clear on glass and into the fill otherwise. */
export function voiceSurface(colors: AppColors, glass: boolean) {
  return glass ? null : colors.raised;
}

/** Crossfade the controls with the held recording, on its entrance and exit timings. A solid take covers them. */
export function composerContent(glass: boolean, holding: boolean, reducedMotion: boolean) {
  if (!glass) return null;
  return {
    opacity: holding ? 0 : 1,
    transitionProperty: "opacity" as const,
    transitionDuration: reducedMotion ? 0 : holding ? durations.base : durations.fast,
  };
}

/**
 * The fill under the field's quiet buttons (the "+" and the stickers): the neutral one on a solid capsule; none on the
 * glass, where a grey disc read as a sticker stuck on it, and the glyph alone is the button, as the system draws the
 * buttons in its own glass field.
 */
export function quietFill(colors: AppColors, glass: boolean): { backgroundColor: string } | null {
  return glass ? null : { backgroundColor: colors.chip };
}

/** The capsule and a voice take float over the chat. Light keeps each system's own edge. */
export function composerSurface(colors: AppColors, edges: FieldEdges, os: OS) {
  const backgroundColor = colors.raised;
  if (!edges && os === "android") {
    return { backgroundColor, outlineWidth: 1, outlineColor: colors.separator, outlineStyle: "solid" as const };
  }
  const edge = edges?.shadow.boxShadow ?? `0px 0px 0px 0.5px ${colors.separator}`;
  return { backgroundColor, boxShadow: `${edge}, 0px 8px 22px -12px rgba(0, 0, 0, 0.28)` };
}
