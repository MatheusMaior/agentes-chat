import {
  type AiChoice,
  FIRST_PLANS,
  FREE_PLAN,
  OTHER_PLANS,
  othersOffSystem,
  type PlanChoice,
  planLabel,
  planMark,
} from "@agenteschat/client/lib/no-ai";
import { Icon, type OptionLinkItem, OptionLinks, ProviderLogo, ProviderStack } from "@agenteschat/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

/** The other plans' row leads with three of their makers, overlapping. */
const OTHERS_SHOWN = 3;

/**
 * Which AI (ADR 0160): one row each, its maker's mark and name on one line, no description. The only line under a
 * name is a fact that changes the pick: the plan doesn't run on that computer's system. A pick opens that plan's own
 * steps (`PlanPanel`, `KeyPanel`), unchanged.
 */
export function ConnectChoices({
  onPick,
  dims,
  mayAddKey,
  offSystem,
}: {
  onPick: (choice: AiChoice) => void;
  /** A plan that can't sign in now: its mark dims, and its steps say why. */
  dims: (choice: PlanChoice) => boolean;
  /** The computer's system where a plan doesn't run there (`planOffSystem`): its row says so before it is picked. */
  offSystem?: (choice: PlanChoice) => string | null;
  mayAddKey: boolean;
}) {
  const { t } = useTranslation();
  const [others, setOthers] = useState(false);
  const row = (choice: AiChoice, leading: ReactNode, title: string, description?: string): OptionLinkItem => ({
    value: choice,
    leading,
    title,
    ...(description ? { description } : {}),
    onSelect: () => onPick(choice),
  });
  const off = (c: PlanChoice) => offSystem?.(c) ?? null;
  const plan = (c: PlanChoice) => {
    const system = off(c);
    return row(
      c,
      <ProviderLogo id={planMark(c)} size="xs" off={dims(c)} />,
      planLabel(t, c),
      system ? t("connectAi.offSystem", { system }) : undefined,
    );
  };
  const offOthers = othersOffSystem(t, off);
  const more: OptionLinkItem = {
    value: "others",
    leading: <ProviderStack ids={OTHER_PLANS.slice(0, OTHERS_SHOWN).map(planMark)} />,
    title: t("arrival.connect.others"),
    ...(offOthers ? { description: offOthers } : {}),
    end: "chevronDown",
    button: { "aria-expanded": false },
    onSelect: () => setOthers(true),
  };
  return (
    <OptionLinks
      flat
      className="arrival-opts"
      options={[
        ...FIRST_PLANS.map(plan),
        ...(others ? OTHER_PLANS.map(plan) : [more]),
        ...(mayAddKey ? [row("key", <Icon name="key" size={20} />, t("connectAi.key.title"))] : []),
        row(
          FREE_PLAN,
          <ProviderLogo id={planMark(FREE_PLAN)} size="xs" off={dims(FREE_PLAN)} />,
          t("arrival.connect.free"),
        ),
      ]}
    />
  );
}
