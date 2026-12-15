/**
 * The ways every story is pictured: each theme on a desktop and on a phone. A story tagged `long-text` is also pictured
 * in German on a phone, the language whose words run longest. One tagged `mid-width` is also pictured in light at 768
 * and 1024: the tablet band (761 to 1199 wide), where the sidebar folds to its rail. One tagged `narrow` is also pictured
 * in light at 320, the narrowest phone, where a row that fits at 390 runs out of room first. One tagged `phone-widths`
 * is also pictured in both themes at 320 and at 430, the widest phone: a layout that changes with a phone's width.
 *
 * A story tagged `fixed-size` draws a window of its own size (the desktop app's), the same picture at every width: it is
 * pictured on a desktop only, and in German there too when it is also `long-text`. A story tagged `one-theme` draws the
 * same in light and dark (colours of its own): it is pictured light only. A dark mode also sets the system's dark mode.
 */
export type Mode = {
  id: string;
  theme: "light" | "dark";
  width: number;
  height: number;
  scale: number;
  touch: boolean;
  locale: string;
};

const desktop = { width: 1280, height: 800, scale: 1, touch: false, locale: "en" } as const;
const phone = { width: 390, height: 844, scale: 2, touch: true, locale: "en" } as const;

export const MODES: Mode[] = [
  { id: "light-1280", theme: "light", ...desktop },
  { id: "dark-1280", theme: "dark", ...desktop },
  { id: "light-390", theme: "light", ...phone },
  { id: "dark-390", theme: "dark", ...phone },
];

export const LONG_TEXT: Mode = { id: "de-390", theme: "light", ...phone, locale: "de" };
const LONG_TEXT_DESKTOP: Mode = { id: "de-1280", theme: "light", ...desktop, locale: "de" };

export const MID_WIDTH: Mode[] = [
  { id: "light-768", theme: "light", ...desktop, width: 768 },
  { id: "light-1024", theme: "light", ...desktop, width: 1024 },
];

export const NARROW: Mode = { id: "light-320", theme: "light", ...phone, width: 320, height: 568 };

export const PHONE_WIDTHS: Mode[] = [
  NARROW,
  { ...NARROW, id: "dark-320", theme: "dark" },
  { id: "light-430", theme: "light", ...phone, width: 430, height: 932 },
  { id: "dark-430", theme: "dark", ...phone, width: 430, height: 932 },
];

export function modesFor(tags: string[]) {
  const fixed = tags.includes("fixed-size");
  const modes = MODES.filter(
    (m) => (!fixed || m.width === desktop.width) && (!tags.includes("one-theme") || m.theme === "light"),
  );
  if (tags.includes("long-text")) modes.push(fixed ? LONG_TEXT_DESKTOP : LONG_TEXT);
  if (tags.includes("mid-width") && !fixed) modes.push(...MID_WIDTH);
  if (tags.includes("narrow") && !fixed) modes.push(NARROW);
  if (tags.includes("phone-widths") && !fixed) modes.push(...PHONE_WIDTHS.filter((m) => !modes.includes(m)));
  return modes;
}
