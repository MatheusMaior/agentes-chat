import type { PlanUsage } from "@agenteschat/client";
import { planWord as planStateWord } from "@agenteschat/client/lib/plan-usage";
import { planState } from "@agenteschat/ui";
import type { TFunction } from "i18next";

// The words of the usage views live in the client, shared with the phone (ADR 0063).
export {
  accountName,
  accountOwner,
  accountShares,
  accountWhere,
  accountWhose,
  brandOf,
  groupUsageAccounts,
  loginsText,
  modelLimitText,
  notSharedText,
  noWindowsText,
  ownPlanLines,
  partedUsage,
  planMeterText,
  servesText,
  shareCells,
  splitUsage,
  usageShown,
  usageSourceName,
  usageSourcePart,
  workspaceUsesApi,
} from "@agenteschat/client/lib/plan-usage";
// At the limit, the owner's other accounts that could think instead: shared with the phone.
export { limitOffers } from "@agenteschat/ui";

/** The plan's state in a few words, for a line that has no room for the meter; null when it is fine. */
export const planWord = (t: TFunction, locale: string, usage: PlanUsage | null | undefined, now = new Date()) =>
  planStateWord(t, locale, usage ? planState(usage, now.getTime()) : null, now);
