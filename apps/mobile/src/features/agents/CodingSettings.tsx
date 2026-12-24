import {
  type AgentCoding,
  type CodingProvider,
  type CodingTarget,
  codingAppLabel,
  codingApps,
  codingTargets,
  useAgentCoding,
  useCodingEditor,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { addsConnectors } from "@agenteschat/client/lib/permissions";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import {
  Button,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Locked,
  ProviderLogo,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { codingExampleApp, codingResume } from "../coding/logic";
import { openAddress, openConnection } from "../connectors/connect";
import { LoadFailed } from "../shared/FirstUse";
import { useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { SheetTitle } from "../shared/PromptForm";
import { copyText, useLatest } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";

type Props = { agentId: string; agentName: string; onChat: (() => void) | undefined };
type ConnectorStep = { add: CodingProvider } | { review: string };

export function CodingSettings({ agentId, agentName, onChat }: Props) {
  const { t } = useTranslation();
  const sheet = useSheet();
  const { data: current, refetch, isError } = useAgentCoding(useOrgId(), agentId);
  const [saved, setSaved] = useState(false);
  const resume = useRef<{ draft: CodingTarget; step: ConnectorStep } | null>(null);
  const edit = useLatest((settings: AgentCoding, selected?: CodingTarget) =>
    sheet.open(
      <CodingEditor
        current={settings}
        agentId={agentId}
        agentName={agentName}
        onChat={onChat}
        selected={selected}
        onSaved={() => setSaved(true)}
        onConnect={(draft, step) =>
          sheet.close(() => {
            resume.current = { draft, step };
            if ("add" in step) openAddress({ codingApp: step.add });
            else openConnection(step.review);
          })
        }
      />,
    ),
  );
  // The native access picker can take focus again after connecting. Wait for its return before reading the grant.
  useFocusEffect(
    useCallback(() => {
      const pending = resume.current;
      if (!pending) return;
      let active = true;
      void refetch().then((result) => {
        if (!active || pending !== resume.current) return;
        resume.current = null;
        if (!result.isSuccess) return;
        const { draft, step } = pending;
        // Automatic is already the default. Adding an app doesn't change it or require a second save.
        if ("add" in step && !draft.provider && !result.data.provider)
          setSaved(codingTargets(result.data, step.add).length > 0);
        else edit(result.data, codingResume(result.data, draft));
      });
      return () => {
        active = false;
      };
    }, [edit, refetch]),
  );
  if (isError) return <LoadFailed onRetry={() => void refetch()} />;
  if (!current) return <SkeletonList rows={1} />;
  const example = saved && codingExampleApp(current, current.provider);
  return (
    <GroupedList>
      <GroupedRow
        label={t("coding.app")}
        labelLines={0}
        {...(current.provider
          ? { value: codingAppLabel(current.provider), leading: <ProviderLogo id={current.provider} size="row" /> }
          : {
              value: t("coding.autoApp"),
              icon: "terminal" as const,
              sub: Object.values(codingApps)
                .map((app) => app.label)
                .join(" · "),
              subLines: 0,
            })}
        chevron
        onPress={() => edit(current)}
      />
      {example && onChat ? (
        <GroupedRow
          icon="reply"
          label={t("coding.startChat")}
          sub={t("coding.askExample", { app: codingAppLabel(example) })}
          subLines={0}
          chevron
          onPress={onChat}
        />
      ) : null}
    </GroupedList>
  );
}

function CodingEditor({
  current,
  agentId,
  agentName,
  selected,
  onConnect,
  onChat,
  onSaved,
}: Props & {
  current: AgentCoding;
  selected: CodingTarget | undefined;
  onConnect: (draft: CodingTarget, step: ConnectorStep) => void;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const sheet = useSheet();
  const toast = useToast();
  const canConnect = addsConnectors(useOrg().org);
  const editor = useCodingEditor(useOrgId(), agentId, current, selected);
  const { provider, connectionId, projects, projectId, save, app, changed } = editor;
  const pickConnection = async () => {
    const id = await pickOne({
      title: t(editor.targetLabel),
      value: connectionId ?? "",
      options: editor.targets.map((c) => ({ key: c.id, label: c.label })),
    });
    if (typeof id === "string") editor.selectConnection(id);
  };
  const pickProject = async () => {
    const id = await pickOne({
      title: t("coding.project"),
      value: projectId ?? "",
      options: [
        { key: "", label: t("coding.automatic") },
        ...editor.options.map((p) => ({ key: p.value, label: p.label })),
      ],
    });
    if (typeof id === "string") editor.selectProject(id);
  };
  const loaded = editor.connected && projects.isSuccess;
  const available = loaded && editor.options.length > 0;
  const exampleApp = provider ? (available && editor.validProject ? provider : null) : codingExampleApp(current, null);
  const example = exampleApp && t("coding.askExample", { app: codingAppLabel(exampleApp) });
  const reviewId =
    app?.target === "mcp" && editor.connected
      ? connectionId
      : !provider && current.connections.length === 1
        ? current.connections[0]?.id
        : null;
  return (
    <>
      <SheetTitle title={t("coding.app")} />
      <Locked when={save.isPending} style={{ gap: 16 }}>
        <GroupedHeader>{t("coding.preference")}</GroupedHeader>
        <GroupedList>
          <GroupedRow
            icon="terminal"
            label={t("coding.autoApp")}
            {...(!provider ? { sub: t("coding.autoHint", { agent: agentName }), subLines: 0 } : {})}
            checked={!provider}
            onPress={() => editor.selectProvider("")}
          />
          {editor.apps.map(({ value, label, disabled }) => {
            const info = codingApps[value];
            const leading = <ProviderLogo id={value} size="row" />;
            if (info.target === "mcp" && !codingTargets(current, value).length) {
              return (
                <GroupedRow
                  key={value}
                  leading={leading}
                  label={canConnect ? t("connectFlow.connectTitle", { name: label }) : label}
                  labelLines={0}
                  {...(canConnect
                    ? {
                        chevron: true,
                        onPress: () => onConnect({ provider, connectionId, projectId }, { add: value }),
                      }
                    : { sub: t("coding.setupAdmin"), subLines: 0 })}
                />
              );
            }
            return (
              <GroupedRow
                key={value}
                leading={leading}
                label={label}
                disabled={disabled}
                checked={provider === value}
                {...(disabled ? { sub: t(info.setup), subLines: 0 } : {})}
                onPress={() => editor.selectProvider(value)}
              />
            );
          })}
        </GroupedList>
        {provider && !editor.targets.length ? <GroupedFooter>{t("coding.disconnected")}</GroupedFooter> : null}
        <GroupedList>
          {provider && editor.targets.length > 0 ? (
            <GroupedRow
              label={t(editor.targetLabel)}
              value={editor.targets.find((c) => c.id === connectionId)?.label ?? t(editor.targetHint)}
              menu
              onPress={() => void pickConnection()}
            />
          ) : null}
          {provider && available ? (
            <GroupedRow
              label={t("coding.project")}
              value={
                editor.options.find((p) => p.value === projectId)?.label ??
                t(projectId ? "coding.disconnected" : "coding.automatic")
              }
              menu
              onPress={() => void pickProject()}
            />
          ) : null}
          {reviewId && canConnect ? (
            <GroupedRow
              icon="shield"
              label={t("coding.reviewAccess")}
              labelLines={0}
              chevron
              onPress={() => onConnect({ provider, connectionId, projectId }, { review: reviewId })}
            />
          ) : null}
        </GroupedList>
        {editor.connected && projects.isLoading ? <SkeletonList rows={1} /> : null}
        {editor.connected && projects.isError ? <LoadFailed onRetry={() => void projects.refetch()} /> : null}
        {loaded && !available ? (
          <LoadFailed title={t("coding.setupNoProjects")} onRetry={() => void projects.refetch()} />
        ) : null}
        {example ? (
          <>
            <GroupedList>
              <GroupedRow
                icon="reply"
                label={t("coding.askHint")}
                labelLines={0}
                sub={example}
                subLines={0}
                buttons={[
                  {
                    icon: "copy",
                    label: t("common.copy"),
                    onPress: () =>
                      void copyText(example, {
                        confirm: () => toast({ title: t("common.copied"), icon: "copy" }),
                      }).then((ok) => ok || toast({ title: t("mobile.app.failed"), icon: "x" })),
                  },
                ]}
              />
            </GroupedList>
            {app ? <GroupedFooter>{t("coding.agentReply", { agent: agentName, app: app.label })}</GroupedFooter> : null}
          </>
        ) : null}
        {save.error ? (
          <Text variant="footnote" tone="danger">
            {errorText(t, save.error, i18n.language)}
          </Text>
        ) : null}
      </Locked>
      {changed ? (
        <Button
          variant="primary"
          wide
          loading={save.isPending}
          disabled={!editor.canSave}
          label={t("common.save")}
          onPress={() => save.mutate(undefined, { onSuccess: () => sheet.close(onSaved) })}
        />
      ) : example && onChat ? (
        <Button variant="primary" wide label={t("coding.startChat")} onPress={() => sheet.close(onChat)} />
      ) : null}
      <Button
        variant="ghost"
        wide
        label={t(changed ? "common.cancel" : "common.close")}
        onPress={() => sheet.close()}
      />
    </>
  );
}
