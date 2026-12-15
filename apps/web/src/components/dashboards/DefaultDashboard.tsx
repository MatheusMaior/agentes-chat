import {
  canSetDefaultDashboard,
  type DashboardList,
  type DashboardSummary,
  useSetDefaultDashboard,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Button, Dialog, DialogFooter } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/** The same confirmation from Home's picker and a dashboard's menu. An admin changes the whole workspace here. */
export function useDefaultDashboardAction(board: DashboardSummary | undefined, list: DashboardList | undefined) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const save = useSetDefaultDashboard(org.id);
  const [request, setRequest] = useState<{ boardId: string; previousId: string | null } | null>(null);
  const previousId = list?.defaultDashboardId;
  const eligible = board && previousId !== undefined && canSetDefaultDashboard(org, board);
  // The list can change live while an admin reads the confirmation. Never retarget an open dialog.
  if (request && (!eligible || request.boardId !== board.id || request.previousId !== previousId)) {
    setRequest(null);
  }
  if (!eligible) return null;
  const clear = previousId === board.id;
  const label = t(clear ? "dashboards.clearDefault" : "dashboards.makeDefault");
  return {
    label,
    ask: () => setRequest({ boardId: board.id, previousId }),
    dialog: (
      <Dialog
        open={!!request}
        onOpenChange={(open) => !open && setRequest(null)}
        title={board.title}
        closeLabel={t("common.close")}
        description={t(clear ? "dashboards.clearDefaultHint" : "dashboards.defaultHint")}
        size="sm"
      >
        <DialogFooter>
          <Button onClick={() => setRequest(null)}>{t("common.cancel")}</Button>
          <Button
            variant="primary"
            loading={save.isPending}
            onClick={() =>
              save.mutate(clear ? null : board.id, {
                onSuccess: () => {
                  setRequest(null);
                  toast.show(t("common.saved"));
                },
                onError: (error) => toast.show(errorText(t, error), "error"),
              })
            }
          >
            {label}
          </Button>
        </DialogFooter>
      </Dialog>
    ),
  };
}
