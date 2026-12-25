import { useFocusEffect, useNavigation, useRoute } from "expo-router";
import { CommonActions } from "expo-router/react-navigation";
import { useCallback, useRef } from "react";
import { BAR_ROUTE, type BarTab } from "./bar";
import { useBarControl } from "./control";

export { useBarControl };

/**
 * Goes to a place as the system's own bar does: the tabs are asked for it by its route, drawn in the same pass as the
 * press. A path through the app's router waits its turn in a queue and is read against every route there is, and the
 * place would come that much after the plate. The bar stands beside the tabs, so it names them (`target`: an action
 * only climbs, never goes down to them); a screen inside them has nothing under it to name, and its own climbs there.
 */
export function useGoToPlace(): (tab: BarTab) => void {
  const navigation = useNavigation();
  const { key } = useRoute();
  return useCallback(
    (tab) => {
      const under = navigation.getState()?.routes.find((route) => route.key === key)?.state?.key;
      navigation.dispatchSync({ ...CommonActions.navigate(BAR_ROUTE[tab]), ...(under ? { target: under } : {}) });
    },
    [navigation, key],
  );
}

/** Tells the bar at the foot which place is in front, from the place's own route. */
export function useBarTab(tab: BarTab) {
  const bar = useBarControl();
  useFocusEffect(useCallback(() => bar?.arrive(tab), [bar, tab]));
}

/** The search's own place, which a phone has none of: it opens over the conversations. */
export function useSearchLanding() {
  const bar = useBarControl();
  const goTo = useGoToPlace();
  useFocusEffect(
    useCallback(() => {
      if (!bar) return;
      bar.land();
      goTo("chats");
    }, [bar, goTo]),
  );
}

/**
 * Hands the root's own "New" to the bar while the root is in front. True where the bar took it, so the root's top bar
 * leaves it out; false with no bar of ours (a wide window, a sheet), and nothing is handed over.
 */
export function useBarCreate(create: { label: string; disabled?: boolean; onPress: () => void } | null): boolean {
  const bar = useBarControl();
  const press = useRef(create?.onPress);
  press.current = create?.onPress;
  const label = create?.label ?? null;
  const disabled = create?.disabled ?? false;
  useFocusEffect(
    useCallback(() => {
      if (!bar || label === null) return;
      return bar.offer({ label, disabled }, () => press.current?.());
    }, [bar, label, disabled]),
  );
  return bar !== null;
}
