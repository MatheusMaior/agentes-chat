import type { Agent } from "@agenteschat/client";
import { useSetAccountPermissions } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { type CodingPlan, planReplies } from "@agenteschat/client/lib/plans";
import { type PlanAi, whoAnswers } from "@agenteschat/client/lib/who-uses";
import { Icon, InfoHint, Switch } from "@agenteschat/ui";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { usePersonalView } from "@/hooks/usePersonalView";
import { useToast } from "@/lib/toast";

/**
 * Whether a plan just connected says whom the agent answers on it: alone in a personal workspace there is nobody else
 * to answer, so off it waits until someone joins (ADR 0159); on, it shows, to turn it off.
 */
export function usePlanRepliesShown(on: boolean) {
  return !usePersonalView().solo || on;
}

/**
 * "Atende outras pessoas" (ADR 0059 §5), where an agent's setup says who may talk to it: off, an agent on its owner's
 * plan answers only them; on, everyone who may talk to it. Under it, a line saying which, on which plan (whose, to an
 * admin), and the plan's terms behind its ⓘ. A plan just connected says it in one line instead (`AnswersLine`).
 */
export function PlanReplies({
  on,
  onChange,
  agent,
  owner,
  brain,
  plan,
  coding,
  disabled,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
  agent: string;
  /** The plan's owner's first name, to anyone else (an admin); absent: the viewer's own plan. */
  owner?: string;
  brain: "claude_code" | "codex" | "cursor" | "opencode" | "grok" | "antigravity" | "devin";
  /** The account's plan as the CLI says it (`max`, `team`…): a seat has its own words. */
  plan?: string | null;
  /** A coding plan, named by the line, its maker's words behind the ⓘ. */
  coding?: CodingPlan;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const says = planReplies(t, { on, agent, owner, brain, plan, coding });
  return (
    <div className="plan-replies">
      <label htmlFor={id}>{t("aiAccounts.share.switch")}</label>
      <Switch
        id={id}
        checked={on}
        onCheckedChange={onChange}
        disabled={disabled}
        aria-describedby={`${id}-line ${id}-terms`}
      />
      <span className="plan-replies__terms ac-hintline">
        <span id={`${id}-line`}>{says.line}</span>
        <InfoHint name={says.about} id={`${id}-terms`}>
          {says.text}
        </InfoHint>
      </span>
    </div>
  );
}

/**
 * Whom agents that think with a plan answer, as one line: the words, the ones that change it (`action`, where the viewer
 * may) and the plan's terms behind the ⓘ.
 */
export function AnswersLine({
  on,
  line,
  action,
  about,
  text,
  busy,
  onAction,
}: {
  /** They answer whoever may talk to them; else only their own owner. */
  on: boolean;
  line: string;
  action: string | null;
  about: string;
  /** The plan's terms; null: no plan. */
  text: string | null;
  busy: boolean;
  onAction: () => void;
}) {
  return (
    <p className="ai-aud ac-iconline">
      <Icon name={on ? "audienceEveryone" : "audienceOwner"} size={16} />
      <span className="ai-aud__text">
        <span>{line}</span>{" "}
        {action && (
          <>
            <button type="button" className="ac-link" disabled={busy} onClick={onAction}>
              {action}
            </button>{" "}
          </>
        )}
        {text && <InfoHint name={about}>{text}</InfoHint>}
      </span>
    </p>
  );
}

/**
 * Whom several agents going onto a plan will answer there (`whoAnswers`), the viewer's own account opened to the team in
 * place. Alone in a personal workspace there is nobody else to answer.
 */
export function PlanAnswers({ ai, agents, busy }: { ai: PlanAi; agents: readonly Agent[]; busy: boolean }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const { solo } = usePersonalView();
  const toast = useToast();
  const save = useSetAccountPermissions(org.id);
  const [opened, setOpened] = useState(false);
  const says = whoAnswers(t, { ai, agents, meId: me.user.id, opened });
  if (!says || solo) return null;
  const change = () => {
    if (!("account" in ai)) return;
    setOpened(true);
    save.mutate(
      {
        accountId: ai.account.id,
        permissions: { reply: { mode: says.on ? "owner" : "everyone", userIds: [], roleIds: [] } },
      },
      { onError: (e) => toast.show(errorText(t, e), "error") },
    );
  };
  return <AnswersLine {...says} busy={busy || save.isPending} onAction={change} />;
}
