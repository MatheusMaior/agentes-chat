import type { PlanUsage } from "@agenteschat/client";
import { planMeterText } from "@agenteschat/client/lib/plan-usage";
import { Meter, PLAN_ALMOST, planLine } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import "./ai-choice.css";

/**
 * How much of a plan is used, at the end of any line about an account (the accounts, the pickers, the order of use):
 * its window closest to the limit by name ("5 hours 84% used"), or until when it is at the limit. `bar`: over its bar,
 * where the line has the height.
 */
export function PlanRoom({ usage, bar = false }: { usage: PlanUsage | null | undefined; bar?: boolean }) {
  const { t, i18n } = useTranslation();
  const text = planMeterText(t, i18n.language);
  const line = usage ? planLine(usage, text) : null;
  if (!line?.room) return null;
  if (!bar || !line.top)
    return (
      <span className="aa-room" data-level={line.level} title={line.title}>
        {line.room}
      </span>
    );
  return (
    <span className="ac-planmeter ac-planmeter--compact plan-row__meter" data-level={line.level} title={line.title}>
      <span className="ac-planmeter__line">{line.room}</span>
      <Meter value={line.top.used} max={100} label={text.window(line.top)} marks={[PLAN_ALMOST]} />
    </span>
  );
}
