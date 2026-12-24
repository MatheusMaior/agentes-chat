import { createWidgetModes, widgetModeKey } from "@agenteschat/client/lib/widget-mode";
import { Segmented, useDarkTheme } from "@agenteschat/ui";
import { groundTones, type WidgetBoardMode, type WidgetGround } from "@agenteschat/ui/widgets/look";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { STORAGE_KEYS, storage } from "@/lib/storage";

const modes = createWidgetModes(
  () => storage.get(STORAGE_KEYS.colorfulWidgets),
  (value) => storage.set(STORAGE_KEYS.colorfulWidgets, value),
);

export function useWidgetMode(widgetId: string) {
  const { org, me } = useOrg();
  return modes.useMode(widgetModeKey(me.user.id, org.id, widgetId));
}

/** One sample tile for this widget in each mode. The text also names the choice without relying on color. */
function Swatch({ ground }: { ground?: WidgetGround }) {
  const dark = useDarkTheme();
  const palette = ground && groundTones(ground, dark);
  return (
    <svg aria-hidden="true" width="16" height="14" viewBox="0 0 16 14">
      <rect
        x="0.5"
        y="0.5"
        width="15"
        height="13"
        rx="3"
        fill={palette?.ground ?? "currentColor"}
        stroke={palette?.ring ?? "currentColor"}
        opacity={palette ? 1 : 0.18}
      />
      <path d="M4 5h8M4 9h5" stroke={palette?.ink ?? "currentColor"} strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function WidgetModePicker({
  ground,
  mode,
  setMode,
}: {
  ground: WidgetGround;
  mode: WidgetBoardMode;
  setMode: (mode: WidgetBoardMode) => void;
}) {
  const { t } = useTranslation();
  const label = t("widgets.panel.boardStyle");
  return (
    <div className="wd-mode">
      <span>{label}</span>
      <Segmented<WidgetBoardMode>
        size="sm"
        label={label}
        value={mode}
        onValueChange={setMode}
        options={[
          { value: "clean", label: t("widgets.panel.clean"), mark: <Swatch /> },
          { value: "colorful", label: t("widgets.panel.colorful"), mark: <Swatch ground={ground} /> },
        ]}
      />
    </div>
  );
}
