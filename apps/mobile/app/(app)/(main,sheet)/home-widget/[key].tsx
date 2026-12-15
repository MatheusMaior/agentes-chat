import { Redirect, useLocalSearchParams } from "expo-router";
import { useWidgetScope } from "@/features/home-widgets/HomeWidgetWork";
import { openedWidget } from "@/features/home-widgets/logic";
import { homeWidgets } from "@/features/home-widgets/store";
import { widgetHref } from "@/features/links/logic";

/** A Home Screen placement only knows its local key. Old or withdrawn links open the dashboard list. */
export default function HomeWidgetRoute() {
  const { key } = useLocalSearchParams<{ key: string }>();
  const scope = useWidgetScope();
  const id = scope && homeWidgets && openedWidget(homeWidgets.choices(), scope, key);
  return <Redirect href={widgetHref(id)} />;
}
