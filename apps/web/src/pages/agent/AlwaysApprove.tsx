import type { AccessTool, ApprovalRule } from "@agenteschat/client";
import { useAddApprovalRule, useApprovalRules, useRemoveApprovalRule } from "@agenteschat/client";
import { ruleOfTool } from "@agenteschat/client/lib/access-levels";
import { approvalRuleWords } from "@agenteschat/client/lib/approval-words";
import { approvalsLevelOf } from "@agenteschat/client/lib/approvals-level";
import { can } from "@agenteschat/client/lib/permissions";
import { Section, SettingRow, SettingRows, Switch } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { useAgentEdit } from "./context";

/**
 * "Aprovar sempre" for one connection, in its dialog: a switch for each action that asks at its level, and one, on, for
 * every other rule kept from a card (an action, a branch, a SQL target), which turned off is gone. No connection: the
 * commands on the agent's computer. A switch saves at once, outside the page's save bar. Rules are read only at "Só o
 * arriscado": at "Sempre perguntar" the actions that ask are named with no switch, and the rules kept stay to be taken
 * back. `mine`: the viewer's own personal connection, whose person alone decides.
 */
export function AlwaysApprove({
  connectionId,
  tools = [],
  labelOf,
  mine = false,
}: {
  connectionId: string | null;
  /** The sensitive tools of the level, approved or not. */
  tools?: AccessTool[];
  labelOf?: (tool: AccessTool) => string;
  mine?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const { agent, viewer } = useAgentEdit();
  const rules = useApprovalRules(org.id, agent.id);
  const add = useAddApprovalRule(org.id, agent.id);
  const remove = useRemoveApprovalRule(org.id, agent.id);
  const level = approvalsLevelOf(agent);
  const kept = (rules.data ?? []).filter((r) => r.connectionId === connectionId);
  // Which are approved is not known without the rules: no row, never a switch that may say otherwise.
  const rows = (rules.data && level !== "never" ? tools : []).map((tool) => ({
    tool,
    rule: ruleOfTool(tool, kept),
  }));
  const covered = new Set(rows.map((r) => r.rule));
  const others = kept.filter((r) => !covered.has(r));
  const failed = rules.isError && !rules.data;
  if (rows.length + others.length === 0 && !failed) return null;
  const saving = add.isPending || remove.isPending;
  const may = mine || can(org, "approve_actions") || viewer === "owner";
  const title = t("approval.always.button");
  const row = (key: string, label: string, rule: ApprovalRule | undefined, tool?: string) => {
    const switches = may && Boolean(rule || (tool && level === "risky"));
    return (
      <SettingRow
        key={key}
        title={label}
        // The section's own words are the bold ones.
        nested
        // Kept, but not read at this level: the switch alone would say it runs unasked.
        status={switches && level === "always" ? t("connectorUse.use.ask") : undefined}
        value={
          switches
            ? undefined
            : t(rule && level !== "always" ? "agentPage.access.always.title" : "connectorUse.use.ask")
        }
      >
        {switches && (
          <Switch
            checked={Boolean(rule) || (add.isPending && add.variables.tool === tool)}
            disabled={saving}
            onCheckedChange={(on) => {
              if (on && tool && connectionId) add.mutate({ connectionId, tool });
              else if (rule)
                remove.mutate(rule.id, {
                  // Its row goes with it, so the words say what happened; a tool's switch says it itself.
                  onSuccess: () => {
                    if (!tool) toast.show(t("agentPage.access.always.removed", { name: agent.name }));
                  },
                });
            }}
          />
        )}
      </SettingRow>
    );
  };
  return (
    <Section
      title={title}
      info={{ name: t("common.about", { label: title }), text: t("agentPage.access.always.help") }}
    >
      {failed && <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />}
      <SettingRows dialog>
        {rows.map(({ tool, rule }) => row(tool.name, labelOf?.(tool) ?? tool.label, rule, tool.rule))}
        {others.map((rule) => row(rule.id, approvalRuleWords(t, rule), rule))}
      </SettingRows>
    </Section>
  );
}
