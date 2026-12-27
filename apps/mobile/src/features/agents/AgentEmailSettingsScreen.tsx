import {
  type AgentEmailInput,
  type AgentEmailWriters,
  useAgentEmailMutations,
  useAgentEmailSettings,
} from "@agenteschat/client";
import { approvalsLevelOf } from "@agenteschat/client/lib/approvals-level";
import { editsAgent } from "@agenteschat/client/lib/audience";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { splitAddresses } from "@agenteschat/client/lib/mail";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, GroupedTextField, SkeletonList } from "@/ui";
import { router } from "@/ui/navigation";
import { Problem } from "../connectors/Problem";
import { useFailed } from "../routines/hooks";
import { Gap, SettingsPage } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory } from "../shared/hooks";
import { Loaded } from "../shared/parts";
import { EmailHealthNotice, NoAgentEmail, useAnswersLine } from "./AgentEmailScreen";
import { ApprovalsLevelRow } from "./ApprovalsLevelRow";
import { withWriters } from "./agent-email";

const WRITERS: readonly AgentEmailWriters[] = ["anyone", "team", "list"];

export const openAgentEmailSettings = (id: string) =>
  router.push({ pathname: "/agent-email-settings/[id]", params: { id } });

/**
 * "Ada's email", the web's dialog as a screen: the address on or off, whose emails it reads, and what it does with them
 * at its level of approvals, changed right there. Every change saves at once, the page off while it does.
 */
export function AgentEmailSettingsScreen({ id }: { id: string }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const failed = useFailed();
  const dir = useDirectory();
  const agent = dir.agentById.get(id);
  const reads = Boolean(agent?.email) && editsAgent(agent);
  const settings = useAgentEmailSettings(orgId, id, reads);
  const { update } = useAgentEmailMutations(orgId);
  const answersLine = useAnswersLine();
  const [typed, setTyped] = useState("");
  const [wrong, setWrong] = useState(false);
  if (!agent || !reads)
    return (
      <SettingsPage title={t("agentEmail.settings")}>
        <NoAgentEmail rows={4} />
      </SettingsPage>
    );
  const facts = { ...agentGrammar(agent.name), org: org?.name ?? "" };
  // What is being saved shows at once.
  const shown = settings.data && { ...settings.data, ...(update.isPending ? update.variables : {}) };
  const answers = answersLine(agent, shown ?? {});
  const save = (input: AgentEmailInput, onSuccess?: () => void) =>
    update.mutate({ agentId: id, ...input }, { onError: failed, ...(onSuccess ? { onSuccess } : {}) });
  const add = () => {
    if (!shown || !typed.trim() || update.isPending) return;
    const { valid, invalid } = splitAddresses(typed);
    setWrong(invalid.length > 0);
    if (invalid.length === 0) save({ writerRules: withWriters(shown.writerRules, valid) }, () => setTyped(""));
  };
  return (
    <SettingsPage
      title={t("agentEmail.settings")}
      subtitle={agent.name}
      frozen={settingsFrozen(org, "email")}
      locked={update.isPending}
    >
      {!shown ? (
        settings.isError ? (
          <LoadFailed onRetry={() => void settings.refetch()} />
        ) : (
          <SkeletonList rows={4} />
        )
      ) : (
        <Loaded>
          <EmailHealthNotice health={shown.health} gap />
          <Gap />
          <GroupedList>
            <GroupedRow
              icon="mail"
              label={t("agentEmail.dialog.address")}
              labelLines={2}
              sub={
                shown.enabled && (shown.state === "creating" || shown.state === "failed")
                  ? t(`agentEmail.${shown.state}.text`)
                  : (shown.address ?? agent.email?.address ?? "")
              }
              subLines={0}
              {...(shown.enabled && shown.state === "failed"
                ? { action: { label: t("common.retry"), onPress: () => save({ enabled: true }) } }
                : {})}
              toggle={shown.enabled}
              onPress={() => save({ enabled: !shown.enabled })}
            />
          </GroupedList>
          {shown.enabled ? (
            <>
              <GroupedHeader
                hint={{
                  name: t("common.about", { label: t("agentEmail.dialog.who") }),
                  text: t("agentEmail.dialog.whoHelp", facts),
                }}
              >
                {t("agentEmail.dialog.who")}
              </GroupedHeader>
              <GroupedList>
                {WRITERS.map((who) => (
                  <GroupedRow
                    key={who}
                    label={t(`agentEmail.dialog.${who}`, facts)}
                    labelLines={0}
                    checked={shown.writers === who}
                    onPress={() => {
                      if (shown.writers !== who) save({ writers: who });
                    }}
                  />
                ))}
              </GroupedList>
              {answers ? <GroupedFooter>{answers}</GroupedFooter> : null}
              {shown.writers === "team" ? null : (
                <GroupedFooter>
                  {t(
                    shown.writers === "list" && shown.writerRules.length === 0
                      ? "agentEmail.nobody"
                      : "agentEmail.dialog.strangers",
                    facts,
                  )}
                </GroupedFooter>
              )}
              {shown.writers === "list" ? (
                <>
                  <GroupedHeader>{t("agentEmail.dialog.listLabel")}</GroupedHeader>
                  <GroupedList>
                    {shown.writerRules.map((rule) => (
                      <GroupedRow
                        key={rule}
                        label={rule}
                        labelLines={0}
                        remove={{
                          label: t("common.removeName", { name: rule }),
                          onPress: () => save({ writerRules: shown.writerRules.filter((r) => r !== rule) }),
                        }}
                      />
                    ))}
                    <GroupedTextField
                      label={t("agentPage.tabs.email")}
                      stacked
                      value={typed}
                      onChangeText={(text) => {
                        setTyped(text);
                        setWrong(false);
                      }}
                      placeholder={t("mail.list.placeholder")}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="off"
                      returnKeyType="done"
                      submitBehavior="submit"
                      onSubmitEditing={add}
                    />
                    {typed.trim() ? <GroupedRow icon="plus" accent label={t("mail.list.add")} onPress={add} /> : null}
                  </GroupedList>
                  {wrong ? <Problem text={t("mail.list.invalid")} /> : null}
                </>
              ) : null}
              <Gap />
              <ApprovalsLevelRow agent={agent} />
              <GroupedFooter>{t(`agentEmail.dialog.asks.${approvalsLevelOf(agent)}`)}</GroupedFooter>
            </>
          ) : null}
        </Loaded>
      )}
    </SettingsPage>
  );
}
