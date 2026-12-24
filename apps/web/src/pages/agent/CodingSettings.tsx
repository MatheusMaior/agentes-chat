import {
  type AgentCoding,
  codingAppLabel,
  codingApps,
  codingTargets,
  isCodingApp,
  readyCodingApps,
  useAgentCoding,
  useCodingEditor,
} from "@agenteschat/client";
import { startsDm } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  FormStack,
  Locked,
  ProviderLogo,
  Select,
  SettingRow,
} from "@agenteschat/ui";
import { Link, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConnectFlow, codingConnectFlow, type FlowState, useConnectorReturn } from "@/components/ConnectFlow";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { copyText } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";
import { useAgentEdit } from "./context";

type Editing = { flow?: FlowState };

/** Only load the connection lists on the way back from sign-in. The usual access dialog
 * runs before project discovery, so the agent's permissions are checked after the choice. */
function CodingReturn({
  connected,
  outcome,
  resume,
}: {
  connected: string;
  outcome?: string | undefined;
  resume: (flow: FlowState) => void;
}) {
  useConnectorReturn({ connected, outcome, onFlow: resume });
  return null;
}

export function CodingSettings() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const settings = useAgentCoding(org.id, agent.id);
  const [editing, edit] = useState<Editing | null>(null);
  const search = useRouterState({ select: (s) => s.location.search }) as Record<string, unknown>;
  const { codingApp, connected, outcome } = search;
  const [saved, setSaved] = useState(false);
  const current = settings.data;
  if (!current)
    return settings.isError ? (
      <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
    ) : (
      <LoadingLine />
    );
  const app = current.provider && codingAppLabel(current.provider);
  return (
    <>
      {can(org, "manage_connectors") &&
        isCodingApp(codingApp) &&
        codingApps[codingApp].target === "mcp" &&
        typeof connected === "string" &&
        connected.startsWith("custom:") && (
          <CodingReturn
            connected={connected}
            outcome={typeof outcome === "string" ? outcome : undefined}
            resume={(flow) => edit({ flow })}
          />
        )}
      <SettingRow
        title={t("coding.app")}
        sub={
          app
            ? undefined
            : Object.values(codingApps)
                .map((c) => c.label)
                .join(" · ")
        }
        value={app || t("coding.autoApp")}
        lead={current.provider && <ProviderLogo id={current.provider} size="xs" />}
        onOpen={() => edit({})}
      />
      {saved && app && startsDm(org, agent) && (
        <SettingRow title={t("coding.askHint")} sub={t("coding.askExample", { app })} nested>
          <Button asChild size="sm">
            <Link to="/org/$orgId/dm/agent/$agentId" params={{ orgId: org.id, agentId: agent.id }}>
              {t("coding.startChat")}
            </Link>
          </Button>
        </SettingRow>
      )}
      {editing && (
        <CodingDialog
          current={current}
          initial={editing}
          reload={() => void settings.refetch()}
          close={(success) => {
            if (success) setSaved(true);
            edit(null);
          }}
        />
      )}
    </>
  );
}

function CodingDialog({
  current,
  reload,
  close,
  initial,
}: {
  current: AgentCoding;
  initial: Editing;
  reload: () => void;
  close: (saved?: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const editor = useCodingEditor(org.id, agent.id, current);
  const toast = useToast();
  const { app, provider, connectionId, projects, projectId, save } = editor;
  const [flow, setFlow] = useState<FlowState | null>(initial.flow ?? null);
  const admin = can(org, "manage_connectors");
  const servers = editor.apps.filter(({ value }) => codingApps[value].target === "mcp");
  const ready = readyCodingApps(current);
  const missing = servers.find(
    ({ value }) => (!provider || provider === value) && !codingTargets(current, value).length,
  );
  const connect = missing && (provider || !ready.length) ? codingApps[missing.value] : null;
  const automatic = !provider && !editor.changed;
  const exampleApp = app
    ? editor.validProject && projects.isSuccess
      ? app.label
      : null
    : !provider && ready.length === 1 && ready[0]
      ? codingAppLabel(ready[0])
      : null;
  const example = exampleApp && t("coding.askExample", { app: exampleApp });
  const reviewId =
    app?.target === "mcp" && editor.connected
      ? connectionId
      : !provider && current.connections.length === 1
        ? current.connections[0]?.id
        : null;
  const mark = flow?.step === 0 ? flow.teamServer?.mark : null;
  if (flow)
    return (
      <ConnectFlow
        flow={flow}
        onChange={setFlow}
        onClose={() => {
          setFlow(null);
          reload();
          if (provider && flow.step !== 0 && !flow.item.ownerUserId) editor.selectConnection(flow.item.id);
        }}
        returnTo={`/org/${org.id}/agents/${agent.id}?tab=settings&sec=computer&codingApp=${mark ?? provider}`}
      />
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={t("coding.app")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogBody>
        <Locked when={save.isPending}>
          <FormStack>
            <Field label={t("coding.preference")}>
              <Select
                value={provider ?? ""}
                onValueChange={editor.selectProvider}
                options={[
                  { value: "", label: t("coding.autoApp") },
                  ...editor.apps.map((option) => ({
                    ...option,
                    leading: <ProviderLogo id={option.value} size="xs" />,
                    description: option.disabled ? t(codingApps[option.value].setup) : undefined,
                  })),
                ]}
              />
            </Field>
            {!provider && <p className="small muted">{t("coding.autoHint", { agent: agent.name })}</p>}
            {provider && editor.targets.length > 0 && (
              <Field label={t(editor.targetLabel)}>
                <Select
                  value={editor.connected ? (connectionId ?? "") : undefined}
                  placeholder={t(editor.targetHint)}
                  onValueChange={editor.selectConnection}
                  options={editor.targets.map((c) => ({ value: c.id, label: c.label }))}
                />
              </Field>
            )}
            {connect?.target === "mcp" && !admin && <p className="small muted">{t("coding.setupAdmin")}</p>}
            {app?.target === "computer" && !editor.connected && <p className="small muted">{t(app.setup)}</p>}
            {app &&
              editor.connected &&
              (projects.isLoading ? (
                <LoadingLine />
              ) : projects.isError ? (
                <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
              ) : editor.options.length === 0 ? (
                <p className="small muted">
                  {t("coding.setupNoProjects")}{" "}
                  <Button variant="link" loading={projects.isFetching} onClick={() => void projects.refetch()}>
                    {t("common.retry")}
                  </Button>
                </p>
              ) : (
                <Field label={t("coding.project")}>
                  <Select
                    value={editor.validProject ? (projectId ?? "") : undefined}
                    placeholder={t("coding.disconnected")}
                    onValueChange={editor.selectProject}
                    options={[{ value: "", label: t("coding.automatic") }, ...editor.options]}
                  />
                </Field>
              ))}
            {example && (
              <SettingRow title={t("coding.askHint")} sub={example}>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="copy"
                  aria-label={t("common.copy")}
                  onClick={() =>
                    void copyText(
                      example,
                      () => toast.show(t("common.copied")),
                      () => toast.show(t("common.unknownError"), "error"),
                    )
                  }
                />
              </SettingRow>
            )}
            {app && example && (
              <p className="small muted">{t("coding.agentReply", { agent: agent.name, app: app.label })}</p>
            )}
            {reviewId && admin && (
              <Link
                className="ac-link small"
                to="/org/$orgId/settings/$section"
                params={{ orgId: org.id, section: "connectors" }}
                search={{ service: `on:${reviewId}` }}
                onClick={() => close()}
              >
                {t("coding.reviewAccess")}
              </Link>
            )}
            {save.error && (
              <p role="alert" className="small danger">
                {errorText(t, save.error, i18n.language)}
              </p>
            )}
          </FormStack>
        </Locked>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={() => close()}>
          {t(automatic ? "common.close" : "common.cancel")}
        </Button>
        {admin && missing && connect?.target === "mcp" && (automatic || provider) ? (
          <Button variant="primary" onClick={() => setFlow(codingConnectFlow(t, missing.value))}>
            <ProviderLogo id={missing.value} size="chip" />
            {t("connectFlow.connectTitle", { name: connect.label })}
          </Button>
        ) : automatic ? (
          ready.length > 0 &&
          startsDm(org, agent) && (
            <Button asChild variant="primary">
              <Link to="/org/$orgId/dm/agent/$agentId" params={{ orgId: org.id, agentId: agent.id }}>
                {t("coding.startChat")}
              </Link>
            </Button>
          )
        ) : (
          <Button
            variant="primary"
            loading={save.isPending}
            disabled={!editor.canSave}
            onClick={() => save.mutate(undefined, { onSuccess: () => close(true) })}
          >
            {t("common.save")}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
