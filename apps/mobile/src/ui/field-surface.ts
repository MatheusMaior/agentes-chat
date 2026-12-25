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

/** A search field's hint: Android's stands on the tonal fill, where the muted ink would be under 4.5:1 in light. */
export const searchHint = (colors: Pick<AppColors, "ink2" | "faint">, os: OS) =>
  os === "android" ? colors.ink2 : colors.faint;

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

/** The capsule and a voice take float over the chat. Light keeps each system's own edge. */
export function composerSurface(colors: AppColors, edges: FieldEdges, os: OS) {
  if (!edges && os === "android") {
    return {
      backgroundColor: colors.raised,
      outlineWidth: 1,
      outlineColor: colors.separator,
      outlineStyle: "solid" as const,
    };
  }
  return liftedSurface(colors, edges);
}

/**
 * A field off what it stands on by its edge and a soft shadow, where there is no glass to do it: the message field's,
 * and on both systems the right hand's on Conversas. There, white on the pale sky with no shadow, it read as a hole.
 */
export function liftedSurface(colors: AppColors, edges: FieldEdges) {
  const edge = edges?.shadow.boxShadow ?? `0px 0px 0px 0.5px ${colors.separator}`;
  return { backgroundColor: colors.raised, boxShadow: `${edge}, 0px 8px 22px -12px rgba(0, 0, 0, 0.28)` };
}
