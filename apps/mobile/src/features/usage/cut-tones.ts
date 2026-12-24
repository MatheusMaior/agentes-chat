import type { UsageCuts } from "@agenteschat/client/lib/usage-parts";
import { agentTone, dayInk, focusTone, stepTone } from "@agenteschat/ui/usage/tones";
import { useMemo } from "react";
import { useTheme } from "@/ui";
import { useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";

/** Each part's tone on the page and alone in its place, as the web's. */
export function useCutTones(cuts: UsageCuts) {
  const dir = useDirectory();
  const dark = useTheme().scheme === "dark";
  return useMemo(() => {
    const agents = cuts.by === "agents";
    const color = (id: string) => agentLook(dir.anyAgent(id)).color;
    return {
      page: new Map(
        cuts.shown.map((c, i): [string, string] => [c.key, agents ? agentTone(color(c.key), i) : stepTone(i, dark)]),
      ),
      rest: dayInk(dark).rest,
      alone: (key: string) => focusTone(agents ? color(key) : null, dark),
    };
  }, [cuts, dir, dark]);
}
export type CutTones = ReturnType<typeof useCutTones>;
