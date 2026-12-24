import type { CalKind } from "@agenteschat/client/lib/calendar-kind";
import { Image } from "expo-image";
import { StyleSheet, View } from "react-native";
import { Icon, type IconName, useTheme } from "@/ui";

const MARKS = {
  meet: require("../../../assets/images/brands/googlemeet.png"),
  teams: require("../../../assets/images/brands/microsoftteams.png"),
};
const ICONS: Record<Exclude<CalKind, "meet" | "teams">, IconName> = {
  call: "call",
  event: "calendar",
  reminder: "bell",
  task: "circle",
};

/**
 * What an item of the calendar is, by its icon alone, the web's: a call in the agent blue, Google Meet's and Teams' own
 * marks, a reminder's bell in amber, an event and a task due in the quiet ink. Its row says it in words.
 */
export function KindIcon({ kind, size, faded = false }: { kind: CalKind; size: number; faded?: boolean }) {
  const { colors: c } = useTheme();
  return (
    <View style={{ width: size, height: size, opacity: faded ? 0.5 : 1 }}>
      {kind === "meet" || kind === "teams" ? (
        <Image source={MARKS[kind]} contentFit="contain" style={StyleSheet.absoluteFill} accessible={false} />
      ) : (
        <Icon
          name={ICONS[kind]}
          size={size}
          color={kind === "call" ? c.agent : kind === "reminder" ? c.amber : c.muted}
        />
      )}
    </View>
  );
}
