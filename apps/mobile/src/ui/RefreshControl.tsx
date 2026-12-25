import { Platform, type RefreshControlProps, RefreshControl as SystemRefreshControl } from "react-native";
import { useTheme } from "./theme";

const ANDROID = Platform.OS === "android";

/**
 * The pull to refresh every list of the app takes, never React Native's own: the system's, on Android in the theme's
 * colors, where the system's wheel comes down on a white disc whatever the theme is.
 */
export function RefreshControl(props: RefreshControlProps) {
  const { colors } = useTheme();
  return (
    <SystemRefreshControl
      {...(ANDROID ? { colors: [colors.ink], progressBackgroundColor: colors.raised } : {})}
      {...props}
    />
  );
}
