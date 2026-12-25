import type { Issue } from "@agenteschat/client";
import { useIssue, useIssueAction } from "@agenteschat/client";
import { canDeleteIssue, deleteIssueText } from "@agenteschat/client/lib/issues";
import { Button, Dialog, DialogFooter, MenuItem, MoreMenu } from "@agenteschat/ui";
import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActors } from "@/components/actors";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

const AskDelete = createContext<(issue: Issue) => void>(() => {});

/** How to ask for a task's deletion (`IssueDeleteProvider` confirms it), and whether I may. */
export function useIssueDeleting() {
  const { org, me } = useOrg();
  const ask = useContext(AskDelete);
  return { ask, mayDelete: (issue: Issue) => canDeleteIssue(org, issue, me.user.id) };
}

/** The task's own page: "Excluir tarefa" behind ⋯, as in its dialog, for who may. */
export function IssueDeleteMore({ issue }: { issue: Issue }) {
  const { t } = useTranslation();
  const { ask, mayDelete } = useIssueDeleting();
  if (!mayDelete(issue)) return null;
  return (
    <MoreMenu label={t("issues.moreOptions")}>
      <MenuItem icon="trash" danger onSelect={() => ask(issue)}>
        {t("issues.delete.action")}
      </MenuItem>
    </MoreMenu>
  );
}

/** "Excluir tarefa" for what's under it, one confirmation for the whole board (`onDeleted`: where the page goes next). */
export function IssueDeleteProvider({ children, onDeleted }: { children: ReactNode; onDeleted: () => void }) {
  const [asked, setAsked] = useState<Issue | null>(null);
  const close = useCallback(() => setAsked(null), []);
  return (
    <AskDelete.Provider value={setAsked}>
      {children}
      {asked && <ConfirmDelete issue={asked} onClose={close} onDeleted={onDeleted} />}
    </AskDelete.Provider>
  );
}

function ConfirmDelete({ issue, onClose, onDeleted }: { issue: Issue; onClose: () => void; onDeleted: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const actors = useActors();
  const action = useIssueAction(org.id);
  // The board's row doesn't carry its steps: the task's own read does.
  const full = useIssue(org.id, issue.number).data ?? issue;
  const working =
    issue.work && issue.work.state !== "stalled" ? actors.name({ type: "agent", id: issue.work.agentId }) : null;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !action.isPending && onClose()}
      title={t("issues.delete.title", { number: issue.number })}
      description={deleteIssueText(t, full, working)}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogFooter>
        <Button disabled={action.isPending} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="danger"
          loading={action.isPending}
          onClick={() => {
            // The task leaves the board at once, so the dialog and its page go now. The call's own promise: this
            // dialog is gone when the answer comes (a refusal brings the task back, and its toast says why).
            onClose();
            onDeleted();
            void action.mutateAsync({ type: "delete", id: issue.id }).then(
              () => toast.show(t("issues.delete.done", { number: issue.number })),
              () => undefined,
            );
          }}
        >
          {t("issues.delete.confirm")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
