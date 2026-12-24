import type { WidgetBoardMode } from "@agenteschat/ui/widgets/look";
import { useTranslation } from "react-i18next";
import { GroupedHeader, Segmented } from "@/ui";

/** Only this widget on the reader's dashboard. Its open card and Home Screen keep the saved look. */
export function WidgetModePicker({
  mode,
  setMode,
}: {
  mode: WidgetBoardMode;
  setMode: (value: WidgetBoardMode) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <GroupedHeader>{t("widgets.panel.boardStyle")}</GroupedHeader>
      <Segmented
        wide
        value={mode}
        onChange={(value) => setMode(value === "colorful" ? "colorful" : "clean")}
        items={[
          { key: "clean", label: t("widgets.panel.clean") },
          { key: "colorful", label: t("widgets.panel.colorful") },
        ]}
      />
    </>
  );
}
