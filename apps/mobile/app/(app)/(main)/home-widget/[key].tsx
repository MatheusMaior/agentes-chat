import { Redirect, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { useWidgetScope } from "@/features/home-widgets/HomeWidgetWork";
import { openedWidget } from "@/features/home-widgets/logic";
import { homeWidgets } from "@/features/home-widgets/store";
import { widgetHref } from "@/features/links/logic";
import { openLink } from "@/features/links/open-link";

/**
 * A Home Screen placement only knows its local key. Old or withdrawn links open the dashboard list. Its button
 * (`press=button`) opens the address its card's `open` button keeps, over the widget (ADR 0324 §7).
 */
export default function HomeWidgetRoute() {
  const { key, press } = useLocalSearchParams<{ key: string; press?: string }>();
  const scope = useWidgetScope();
  const id = scope && homeWidgets && openedWidget(homeWidgets.choices(), scope, key);
  const address = press === "button" && scope && homeWidgets ? homeWidgets.pressedAddress(scope, key) : null;
  useEffect(() => {
    if (address) openLink(address);
  }, [address]);
  return <Redirect href={widgetHref(id)} />;
}
