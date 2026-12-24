import { codingIndicator, codingTaskView, useCodingTask } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { useTranslation } from "react-i18next";
import { Alert, Linking } from "react-native";
import { Button, GroupedList, GroupedRow, Locked, ProviderLogo, SkeletonList, Text, useToast } from "@/ui";
import { LoadFailed } from "../shared/FirstUse";
import { useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { copyText } from "../shared/parts";
import { codingContext, codingStatus } from "./logic";

/** The thread menu and an individual message in a shared discussion open the same task-specific sheet. */
export function CodingDetails({
  id,
  threadId,
  agent,
  readOnly,
}: {
  id: string;
  threadId: string | null;
  agent?: string | undefined;
  readOnly: boolean;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const { task, data, act } = useCodingTask(useOrgId(), id);
  if (task.isPending) return <SkeletonList rows={4} />;
  if (!data || data.id !== id || (data.threadId ?? null) !== threadId || task.isError)
    return <LoadFailed onRetry={() => void task.refetch()} />;
  const { app, url, prUrl, canStop, refresh } = codingTaskView(data, readOnly);
  const decision = data.state === "waiting" && codingIndicator(data, readOnly).kind !== "answer";
  const open = (url: string) =>
    void Linking.openURL(url).catch(() => toast({ title: t("mobile.app.failed"), icon: "x" }));
  const stop = () =>
    Alert.alert(t("issues.work.stop"), data.title, [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("issues.work.stop"), style: "destructive", onPress: () => act.mutate({ action: "stop" }) },
    ]);
  const number = prUrl && /\/pull\/(\d+)\/?(?:[?#].*)?$/.exec(prUrl)?.[1];
  const { target, branch, changes } = codingContext(data, i18n.language);
  const copyBranch = (name: string) =>
    void copyText(name, { confirm: () => toast({ title: t("common.copied"), icon: "copy" }) }).then(
      (ok) => ok || toast({ title: t("mobile.app.failed"), icon: "x" }),
    );
  return (
    <>
      <SheetTitle
        leading={<ProviderLogo id={data.provider} size="row" />}
        title={data.title}
        subtitle={codingStatus(t, data, readOnly, agent)}
      />
      {!threadId && data.text?.trim() && data.text.trim() !== data.title.trim() ? (
        <Text variant="small" tone="ink2">
          {data.text.trim()}
        </Text>
      ) : null}
      {data.state === "disconnected" ? <Text variant="footnote">{t("coding.connectionLost", { app })}</Text> : null}
      {decision && data.canControl && !readOnly && !url ? (
        <Text variant="footnote">{t("coding.openForDecision", { app })}</Text>
      ) : null}
      <GroupedList>
        {url ? (
          <GroupedRow
            icon="link"
            chevron
            label={t("approval.openIn", { service: app })}
            labelLines={0}
            onPress={() => open(url)}
          />
        ) : null}
        {target ? (
          <GroupedRow icon={target.icon} label={t(target.label)} labelLines={0} sub={target.name} subLines={0} />
        ) : null}
        {data.project ? (
          <GroupedRow icon="drive" label={t("coding.projectName")} labelLines={0} sub={data.project} subLines={0} />
        ) : null}
      </GroupedList>
      <GroupedList>
        {branch ? (
          <GroupedRow
            icon="gitPull"
            label={t("coding.branch")}
            labelLines={0}
            sub={branch}
            subLines={0}
            buttons={[{ icon: "copy", label: t("coding.copyBranch"), onPress: () => copyBranch(branch) }]}
          />
        ) : null}
        {changes ? (
          <GroupedRow
            icon="file"
            label={t("coding.changes")}
            labelLines={0}
            sub={`${changes.added} ${changes.removed}`}
            subLines={0}
          />
        ) : null}
        {prUrl || data.prState ? (
          <GroupedRow
            icon="gitPull"
            label={t(data.prState ? `coding.pr.${data.prState}` : "linkPills.pull") + (number ? ` #${number}` : "")}
            labelLines={0}
            {...(prUrl ? { chevron: true, onPress: () => open(prUrl) } : {})}
          />
        ) : null}
        {data.ci ? (
          <GroupedRow
            icon={data.ci === "failed" ? "x" : data.ci === "passed" ? "checkc" : "clock"}
            label={t(`coding.ci.${data.ci}`)}
            labelLines={0}
            danger={data.ci === "failed"}
            labelTone={data.ci === "passed" ? "ok" : "quiet"}
          />
        ) : null}
      </GroupedList>
      {act.error ? (
        <Text variant="footnote" tone="danger">
          {errorText(t, act.error, i18n.language)}
        </Text>
      ) : null}
      {refresh || canStop ? (
        <Locked when={act.isPending}>
          {refresh ? (
            <Button
              wide
              wrap
              variant="secondary"
              label={t(data.state === "disconnected" ? "coding.checkConnection" : "toolNames.verb.refresh")}
              loading={act.isPending && act.variables.action === "refresh"}
              onPress={() => act.mutate({ action: "refresh" })}
            />
          ) : null}
          {canStop ? (
            <Button
              wide
              wrap
              variant="text"
              danger
              label={t("issues.work.stop")}
              loading={act.isPending && act.variables.action === "stop"}
              onPress={stop}
            />
          ) : null}
        </Locked>
      ) : null}
    </>
  );
}
