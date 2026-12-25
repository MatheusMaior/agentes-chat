import { type ReactNode, useMemo } from "react";
import { GestureDetector } from "react-native-gesture-handler";
import { usePane } from "@/ui/pane";
import { StartPullContext } from "@/ui/start-pull";
import { type MenuControl, useMenu } from "./control";
import { shelfPull, usePull } from "./usePull";

/**
 * Conversas' frame (`LargeTitleScreen`'s `frame`): the screen inside the pull that uncovers the menu. None where there
 * is no menu under it: a wide window, a pane.
 */
export function useMenuFrame(): ((screen: ReactNode) => ReactNode) | undefined {
  const menu = useMenu();
  const under = usePane() === null ? menu : null;
  return useMemo(() => (under ? (screen: ReactNode) => <Pull menu={under}>{screen}</Pull> : undefined), [under]);
}

function Pull({ menu, children }: { menu: MenuControl; children: ReactNode }) {
  const pan = usePull(menu, { opening: true, enabled: true });
  const onShelves = useMemo(() => shelfPull(menu), [menu]);
  return (
    <GestureDetector gesture={pan}>
      <StartPullContext value={onShelves}>{children}</StartPullContext>
    </GestureDetector>
  );
}
