import type { CalendarRange } from "@agenteschat/client";
import { routinePreview } from "@agenteschat/client/lib/calendar";
import { formatTime, toYmd } from "@agenteschat/client/lib/format";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { GROUPED_ROW, GroupedList, GroupedRow, SCREEN_X } from "@/ui";
import { router } from "@/ui/navigation";
import { CollapsibleSection } from "../chats/HomeSection";
import { routineHref } from "../links/logic";
import { AgentFace } from "../shared/Face";
import { useDirectory } from "../shared/hooks";

/** Stay at one line until opened. A busy workspace still leaves room for the person's day. */
export function DayRoutines({ day, now, slots }: { day: Date; now: Date; slots: CalendarRange["routines"] }) {
  const { t } = useTranslation();
  const forecastRow = useForecastRow();
  const [collapsed, setCollapsed] = useState(true);
  const { total, preview } = useMemo(() => routinePreview(slots, now), [slots, now]);
  if (!total) return null;
  const more = total > preview.length;
  return (
    <View style={{ paddingHorizontal: SCREEN_X }}>
      <CollapsibleSection
        title={t("routines.horizon.agentRoutines", { count: total })}
        collapsed={collapsed}
        onToggle={() => setCollapsed((old) => !old)}
        mark={<AgentFace agentId={preview[0]?.agentId} size={24} live={false} />}
      >
        <GroupedList>
          {preview.map(forecastRow)}
          <GroupedRow
            label={more ? t("calendar.seeDayRoutines", { total }) : t("calendar.allRoutines")}
            chevron
            onPress={() => router.replace(`/routines?day=${toYmd(day)}${more ? "&scheduled=1" : ""}` as never)}
          />
        </GroupedList>
      </CollapsibleSection>
    </View>
  );
}

/** The same forecast, in the short preview or the full day's list. */
export function useForecastRow() {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  return (r: Pick<CalendarRange["routines"][number], "routineId" | "agentId" | "name" | "at">) => (
    <GroupedRow
      key={r.routineId}
      leading={<AgentFace agentId={r.agentId} size={GROUPED_ROW.lead} live={false} />}
      label={r.name}
      labelLines={0}
      sub={t("calendar.upcomingMeta", {
        day: dir.nameOf({ type: "agent", id: r.agentId }),
        time: formatTime(i18n.language, r.at),
      })}
      chevron
      onPress={() => router.push(routineHref(r.routineId))}
    />
  );
}
