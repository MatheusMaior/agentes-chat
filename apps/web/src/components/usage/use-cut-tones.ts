import type { UsageCuts } from "@agenteschat/client/lib/usage-parts";
import { agentTone, dayInk, focusTone, stepTone } from "@agenteschat/ui/usage/tones";
import { useMemo } from "react";
import { useOrg } from "@/components/org-context";
import { colorOf } from "@/components/Sky";
import { useDirectory } from "@/hooks/useDirectory";
import { useDarkTheme } from "@/lib/grow";

/** Each part's tone on the page, on a tip's inverted ground, and alone in the page's place. */
export function useCutTones(cuts: UsageCuts) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const dark = useDarkTheme();
  return useMemo(() => {
    const agents = cuts.by === "agents";
    const of = (on: boolean) =>
      new Map(
        cuts.shown.map((c, i): [string, string] => [
          c.key,
          agents ? agentTone(colorOf(dir.anyAgent(c.key)), i) : stepTone(i, on),
        ]),
      );
    return {
      page: of(dark),
      tip: of(!dark),
      rest: dayInk(dark).rest,
      alone: (key: string) => focusTone(agents ? colorOf(dir.anyAgent(key)) : null, dark),
    };
  }, [cuts, dir, dark]);
}
export type CutTones = ReturnType<typeof useCutTones>;
