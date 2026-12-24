import { ApiError } from "@agenteschat/client";
import { approvalChange, approvalDetail } from "@agenteschat/client/lib/approval-review";
import { approvalTitle } from "@agenteschat/client/lib/approval-words";
import { errorText } from "@agenteschat/client/lib/errors";
import type { ViewApi, ViewApproval } from "@agenteschat/client/lib/surface-view";
import { ApprovalCard, Button } from "@agenteschat/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { TYPED_VALUES } from "@/i18n";
import { Trans } from "@/i18n/Trans";
import { navigateAway } from "@/lib/navigate";
import { Said } from "./Said";

type Decision = "approve" | "refuse";

/**
 * An approval view (ADR 0187 §12): one waiting request as the app's card shows it, approved or refused here by the
 * app's own rule of who decides. The page takes one decision.
 */
export function ApprovalView({ api, onError }: { api: ViewApi; onError: (error: unknown) => void }) {
  const { t } = useTranslation();
  const page = useQuery({ queryKey: ["surface-view", "data", "approval"], queryFn: api.approval, retry: false });
  const [decided, setDecided] = useState<Decision | null>(null);
  const { error } = page;
  useEffect(() => {
    if (error) onError(error);
  }, [error, onError]);

  const data = page.data;
  if (!data) {
    if (!page.isError) return <Said title={t("surface.view.opening")} busy />;
    return (
      <Said title={t("surface.view.failed.title")}>
        <Button variant="primary" size="lg" block onClick={() => void page.refetch()}>
          {t("common.retry")}
        </Button>
      </Said>
    );
  }
  if (decided) {
    return (
      <Said title={t(decided === "approve" ? "approvals.status.approved" : "approvals.status.refused")}>
        {data.backUrl && data.surface ? (
          <Button variant="primary" size="lg" block onClick={() => navigateAway(data.backUrl)}>
            {t("surface.view.secret.back", { surface: data.surface })}
          </Button>
        ) : undefined}
      </Said>
    );
  }
  return <ApprovalForm api={api} data={data} onDecided={setDecided} onError={onError} />;
}

function ApprovalForm({
  api,
  data,
  onDecided,
  onError,
}: {
  api: ViewApi;
  data: ViewApproval;
  onDecided: (decision: Decision) => void;
  onError: (error: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const [problem, setProblem] = useState<string | null>(null);
  const { approval } = data;
  const decide = useMutation({
    meta: { silent: true },
    mutationFn: (decision: Decision) => api.decide({ decision }),
    onSuccess: (_, decision) => onDecided(decision),
    onError: (error) => {
      if (error instanceof ApiError && error.code === "view.gone") return onError(error);
      setProblem(errorText(t, error, i18n.language));
    },
  });
  const title = approvalTitle(t, approval);
  const change = approvalChange(approval);
  const busy = decide.isPending;
  return (
    <Said>
      <ApprovalCard
        status="waiting"
        who={
          <Trans
            i18nKey="approval.asksYou"
            values={{ name: data.agent ?? t("channel.unknownAgent") }}
            components={{ b: <b /> }}
            {...TYPED_VALUES}
          />
        }
        title={title}
        detail={approvalDetail(approval, { t, title }) || undefined}
        action={change ? <p className="sv-approval__change">{change.text}</p> : undefined}
        why={approval.why || undefined}
        actions={
          <>
            <Button
              variant="primary"
              loading={busy && decide.variables === "approve"}
              disabled={busy}
              onClick={() => decide.mutate("approve")}
            >
              {t("approval.approve.other")}
            </Button>
            <Button
              loading={busy && decide.variables === "refuse"}
              disabled={busy}
              onClick={() => decide.mutate("refuse")}
            >
              {t("approval.refuse")}
            </Button>
          </>
        }
      />
      {problem && <p className="sv-secret__note">{problem}</p>}
    </Said>
  );
}
