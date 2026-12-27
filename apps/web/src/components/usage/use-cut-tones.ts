import type { UsageCuts, UsageWay } from "@agenteschat/client/lib/usage-parts";
import type { AgentColor } from "@agenteschat/ui";
import { agentTone, dayInk, focusTone, stepTone } from "@agenteschat/ui/usage/tones";
import { useMemo } from "react";
import { useOrg } from "@/components/org-context";
import { colorOf } from "@/components/Sky";
import { useDirectory } from "@/hooks/useDirectory";
import { useDarkTheme } from "@/lib/grow";

/** Each part's tone on the page, on a tip's inverted ground, and alone in the page's place. */
export function useCutTones(cuts: UsageCuts<UsageWay>) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const dark = useDarkTheme();
  return useMemo(() => {
    const colour = (key: string) =>
      cuts.by === "agents"
        ? colorOf(dir.anyAgent(key))
        : ((cuts.shown.find((c) => c.key === key)?.mark?.color as AgentColor | undefined) ?? null);
    const of = (on: boolean) =>
      new Map(
        cuts.shown.map((c, i): [string, string] => {
          const own = colour(c.key);
          return [c.key, own ? agentTone(own, i) : stepTone(i, on)];
        }),
      );
    return {
      page: of(dark),
      tip: of(!dark),
      rest: dayInk(dark).rest,
      alone: (key: string) => focusTone(colour(key), dark),
    };
  }, [cuts, dir, dark]);
}
export type CutTones = ReturnType<typeof useCutTones>;
