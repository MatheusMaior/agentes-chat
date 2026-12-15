import { toYmd } from "@agenteschat/client/lib/format";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { SCREEN_X, Segmented } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";

/** Switching views keeps one place in the stack. The chosen day comes back from Routines too. */
export function CalendarTabs({
  value,
  day,
  onFold,
}: {
  value: "agenda" | "month" | "routines";
  day: Date;
  onFold?: (folded: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={{ paddingHorizontal: SCREEN_X, paddingBottom: SPACE[2] }}>
      <Segmented
        size="page"
        wide
        value={value}
        items={[
          { key: "agenda", label: t("calendar.views.agenda") },
          { key: "month", label: t("calendar.views.month") },
          { key: "routines", label: t("routines.title") },
        ]}
        onChange={(next) => {
          if (next === value) return;
          if (next === "routines") router.replace(`/routines?day=${toYmd(day)}` as never);
          else if (onFold) onFold(next === "agenda");
          else router.replace(`/calendar?day=${toYmd(day)}&view=${next}` as never);
        }}
      />
    </View>
  );
}
