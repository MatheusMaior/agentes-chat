import {
  type CodingRoot,
  type CodingTask,
  codingAppLabel,
  codingApps,
  codingTaskView,
  keys,
  useCodingTask,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Button, CloseButton, Icon, type IconName, ProviderLogo } from "@agenteschat/ui";
import { useIsMutating } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { SidePanel } from "@/components/SidePanel";
import { useEscClose } from "@/hooks/useEscClose";
import { copyText } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";
import "./coding-side.css";

interface CodingSideProps {
  reference: CodingRoot;
  readOnly: boolean;
}

/** Details open above the thread so neither the conversation nor the reply field loses space. */
export function CodingDetailsButton({ reference, readOnly }: CodingSideProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  useEscClose(open ? close : undefined);
  const label = t("coding.details");
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        icon="sidebar"
        className="coding-details-toggle"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        aria-label={label}
        title={label}
      />
      {open && (
        <SidePanel className="dm-side dm-side--float" label={label} onClose={close}>
          <CodingSideSection reference={reference} onClose={close} readOnly={readOnly} />
        </SidePanel>
      )}
    </>
  );
}

function CodingSideSection({ reference, onClose, readOnly }: CodingSideProps & { onClose: () => void }) {
  const { org } = useOrg();
  const { t } = useTranslation();
  const { task, act, data } = useCodingTask(org.id, reference.id);
  const current = data?.id === reference.id && data.threadId === reference.threadId ? data : undefined;
  const provider = current?.provider;
  const app = provider && codingAppLabel(provider);
  return (
    <>
      <header className="channel__header side-col__head coding-side__head">
        <h2 className="channel__title side-col__title" aria-label={app && t("coding.sessionIn", { app })}>
          {provider ? <ProviderLogo id={provider} size="chip" /> : <Icon name="computerLinux" size={20} />}
          {app ?? t("coding.sessions")}
        </h2>
        <CloseButton className="side-col__close" onClick={onClose} />
      </header>
      <div className="side-col__scroll coding-side__scroll">
        {current ? (
          <CodingDetails data={current} readOnly={readOnly} act={act} error={act.error ?? task.error} />
        ) : (
          <div className="coding-side__notice">
            {task.isPending ? <LoadingLine /> : <ErrorState error={task.error} onRetry={() => void task.refetch()} />}
          </div>
        )}
      </div>
    </>
  );
}

function Line({
  icon,
  children,
  href,
  hint,
}: {
  icon: IconName;
  children: ReactNode;
  href?: string | null;
  hint?: string;
}) {
  const line = (
    <>
      <Icon name={icon} size={18} tone="muted" />
      {children}
    </>
  );
  return href ? (
    <a className="coding-side__line" href={href} target="_blank" rel="noopener noreferrer">
      {line}
      <Icon name="external" size={14} tone="muted" />
    </a>
  ) : (
    <div className="coding-side__line" title={hint}>
      {line}
    </div>
  );
}

export function CodingDetails({
  data,
  readOnly,
  act,
  error,
}: {
  data: CodingTask;
  readOnly: boolean;
  act: ReturnType<typeof useCodingTask>["act"];
  error: Error | null;
}) {
  const { org } = useOrg();
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const busy = useIsMutating({ mutationKey: keys.codingTask(org.id, data.id) }) > 0;
  const { app, url, prUrl, canStop, refresh } = codingTaskView(data, readOnly);
  const { branch, changes, targetLabel, ci, prState } = data;
  const number = prUrl && /\/pull\/(\d+)\/?(?:[?#].*)?$/.exec(prUrl)?.[1];
  const format = new Intl.NumberFormat(i18n.language);
  return (
    <>
      <section className="side-sec" aria-label={t("coding.projectName")}>
        <div className="coding-side__group">
          {targetLabel && (
            <Line
              icon={codingApps[data.provider]?.target === "mcp" ? "cloud" : "computer"}
              hint={t(codingApps[data.provider]?.target === "mcp" ? "devices.facts.connection" : "coding.computer")}
            >
              <span>{targetLabel}</span>
            </Line>
          )}
          <Line icon="repo" hint={t("coding.projectName")}>
            <span>{data.project}</span>
          </Line>
          {url && (
            <Line href={url} icon="codeBlock">
              <span>{t("approval.openIn", { service: app })}</span>
            </Line>
          )}
        </div>
      </section>
      {(branch || changes || prUrl || ci) && (
        <section className="side-sec" aria-label={t("codeSessions.gitTab.label")}>
          <div className="coding-side__group">
            {branch && (
              <Line icon="pullRequest" hint={t("coding.branch")}>
                <bdi>{branch}</bdi>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="copy"
                  aria-label={t("coding.copyBranch")}
                  title={t("coding.copyBranch")}
                  onClick={() =>
                    void copyText(
                      branch,
                      () => toast.show(t("common.copied")),
                      () => toast.show(t("common.unknownError"), "error"),
                    )
                  }
                />
              </Line>
            )}
            {prUrl && (
              <Line icon="gitPull" href={prUrl}>
                <span>
                  {prState ? t(`coding.pr.${prState}`) : t("linkPills.pull")}
                  {number && ` #${number}`}
                </span>
              </Line>
            )}
            {changes && (
              <Line icon="file">
                <span>{t("coding.changes")}</span>
                <span className="coding-side__diff" dir="ltr">
                  <b>+{format.format(changes.additions)}</b>
                  <b>−{format.format(changes.deletions)}</b>
                </span>
              </Line>
            )}
            {ci && (
              <Line icon={ci === "passed" ? "checks" : ci === "failed" ? "alert" : "clock"}>
                <span data-ci={ci}>{t(`coding.ci.${ci}`)}</span>
              </Line>
            )}
          </div>
        </section>
      )}
      {(refresh || canStop) && (
        <div className="side-sec">
          <div className="coding-side__group coding-side__actions">
            {refresh && (
              <Button
                size="sm"
                variant="ghost"
                icon="refresh"
                disabled={busy}
                loading={act.isPending && act.variables.action === "refresh"}
                onClick={() => act.mutate({ action: "refresh" })}
              >
                {t("toolNames.verb.refresh")}
              </Button>
            )}
            {canStop && (
              <Button
                size="sm"
                variant="ghost"
                icon="stop"
                disabled={busy}
                loading={act.isPending && act.variables.action === "stop"}
                onClick={() => act.mutate({ action: "stop" })}
              >
                {t("issues.work.stop")}
              </Button>
            )}
          </div>
        </div>
      )}
      {error && (
        <div role="alert" className="coding-side__error small danger">
          {errorText(t, error, i18n.language)}
        </div>
      )}
    </>
  );
}
