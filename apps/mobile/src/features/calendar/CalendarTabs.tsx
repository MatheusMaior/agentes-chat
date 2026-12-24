import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { SCREEN_X, Segmented } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";

/** The calendar's two halves, each a screen of its own that takes the other's place in the stack. */
export function CalendarTabs({ value }: { value: "calendar" | "routines" }) {
  const { t } = useTranslation();
  return (
    <View style={{ paddingHorizontal: SCREEN_X, paddingBottom: SPACE[2] }}>
      <Segmented
        size="page"
        wide
        value={value}
        items={[
          { key: "calendar", label: t("calendar.title") },
          { key: "routines", label: t("routines.title") },
        ]}
        onChange={(next) => {
          if (next !== value) router.replace(`/${next}` as never);
        }}
      />
    </View>
  );
}
