import { LEVELS, type Level, levelWord } from "@agenteschat/client/lib/access-levels";
import type { TFunction } from "i18next";
import type { IconName } from "@/ui";
import { pickOne } from "../shared/PickerSheet";

/** Each level's mark in the picker: nothing, reading, writing. */
const LEVEL_ICON: Record<Level, IconName> = { none: "eyeoff", read: "eye", write: "pen" };

/**
 * An agent's level on a service, a built-in area or a mailbox, in the app's picker: the levels in the web's words (all
 * three, or the ones `levels` offers; an `area`'s own words, as running code's "Files only"), each with its mark, the
 * one in use checked (none while it is tool by tool). Resolves with the level, or null when cancelled.
 */
export async function pickLevel(
  t: TFunction,
  title: string,
  current: string | null,
  levels: readonly Level[] = LEVELS,
  area: string | null = null,
): Promise<Level | null> {
  const key = await pickOne({
    title,
    value: current,
    options: levels.map((l) => ({
      key: l,
      label: t(`access.level.${levelWord(area, l)}`),
      leading: { kind: "icon" as const, name: LEVEL_ICON[l] },
    })),
  });
  return levels.find((l) => l === key) ?? null;
}
