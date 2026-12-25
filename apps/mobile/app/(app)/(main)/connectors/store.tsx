import { useLocalSearchParams } from "expo-router";
import { AppStoreScreen } from "@/features/connectors/AppStoreScreen";

/**
 * The app store (ADR 0016 addendum of 2026-12-13), pushed from You, from Apps and on Android from the places the
 * iPhone's toolbar opens in a sheet: `personal=1` adds one's own apps and `personal=0` the team's (Apps' tab), else
 * the store picks as the web's does; `from=apps` when Apps opened it, whose back leads there.
 */
export default function AppStoreRoute() {
  const { personal, from } = useLocalSearchParams<{ personal?: string; from?: string }>();
  return (
    <AppStoreScreen
      personal={personal === "1" ? true : personal === "0" ? false : undefined}
      fromApps={from === "apps"}
    />
  );
}
