import { type AppNotification, useApi } from "@agenteschat/client";
import { stretchPauseMessageOf } from "@agenteschat/client/lib/action-cards";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { Button } from "@/ui";
import { useFailed } from "../routines/hooks";

/**
 * The web inbox's Continuar on a row that tells of a pause card (ADR 0089): the agents go on without opening the
 * conversation. The row is done once they do (the server resolves it), so the button leaves with it.
 */
export function StretchContinueNotice({ n }: { n: AppNotification }) {
  const { t } = useTranslation();
  const api = useApi();
  const { orgId } = useOrg();
  const failed = useFailed();
  const [pending, setPending] = useState(false);
  const messageId = stretchPauseMessageOf(n);
  if (!messageId) return null;
  const go = async () => {
    setPending(true);
    try {
      await api.chat.answerNow(orgId, messageId);
    } catch (error) {
      failed(error);
    } finally {
      setPending(false);
    }
  };
  return (
    <Button variant="primary" size="sm" label={t("run.continueRun")} loading={pending} onPress={() => void go()} />
  );
}
