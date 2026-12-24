import type { RecurrenceRule } from "@agenteschat/ui/recurrence";
import type { TFunction } from "i18next";
import { useDeferredValue } from "react";
import { useRuleDescribe, useRuleParse } from "../api/queries";
import { errorText } from "./errors";
import { fromApiRule, toApiRule } from "./recurrence";

/** Preview and save the same rule. A cached answer for the previous phrase or zone can't authorize a save. */
export function useRoutineSchedule(
  t: TFunction,
  orgId: string,
  picked: RecurrenceRule,
  phrase: string,
  enabled: boolean,
) {
  const text = phrase.trim();
  const deferred = useDeferredValue(text);
  const reading = enabled && text.length > 0;
  const current = reading && deferred === text;
  const parsed = useRuleParse(orgId, deferred, current, picked.timezone);
  const result = current && !parsed.isPlaceholderData ? parsed.data : undefined;
  const failed = current && parsed.isError;
  const pending = reading && !result && !failed;
  const rule = result?.ok ? { ...fromApiRule(result.rule, picked.start), timezone: picked.timezone } : picked;
  const described = useRuleDescribe(orgId, enabled && !reading && rule.freq !== "once" ? toApiRule(rule) : null);
  const info = reading ? result : !described.isPlaceholderData && enabled ? described.data : undefined;
  const translate = t as unknown as (key: string, options: { defaultValue: string }) => string;
  const error = failed
    ? errorText(t, parsed.error)
    : result && !result.ok
      ? result.code
        ? translate(`routines.form.parseError.${result.code.replace(/\./g, "_")}`, { defaultValue: result.error })
        : result.error
      : undefined;
  return {
    rule,
    pending,
    error,
    retry: failed ? () => void parsed.refetch() : undefined,
    valid: !reading || (!failed && result?.ok === true),
    nextRuns: info?.ok ? info.nextRuns : undefined,
  };
}
