import {
  type Agent,
  type Approval,
  type ApprovalsLevel,
  useAgents,
  useAskedMeansApproved,
  useChangeWhenAsks,
  useSettings,
  useSetWorkspaceApprovalsLevel,
  useUndoWhenAsks,
} from "@agenteschat/client";
import {
  APPROVALS_LEVELS,
  approvalsLevelOf,
  approvalsLevelText,
  changesWhenAsks,
  ownApprovalsCount,
} from "@agenteschat/client/lib/approvals-level";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, Checkbox, Dialog, DialogBody, HintLine, OptionList, SettingRow } from "@agenteschat/ui";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/**
 * The three approvals levels in a dialog (ADR 0173): an agent's page, Settings' workspace row and an approval's
 * "Mudar quando perguntar" all choose here. A choice saves at once; `children` go under the choices. With no `value`
 * none is chosen, so every one of them saves. `agentName`: the agent a choice changes, under the title; the workspace's
 * dialog has none.
 */
export function ApprovalsLevelDialog({
  open,
  onOpenChange,
  agentName,
  value,
  saving,
  onChoose,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentName?: string;
  value: ApprovalsLevel | null;
  saving: boolean;
  onChoose: (level: ApprovalsLevel) => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const asked = useAskedMeansApproved();
  const title = t("approvalsLevel.title");
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={agentName}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogBody>
        <OptionList<ApprovalsLevel | "">
          aria-label={title}
          value={value ?? ""}
          disabled={saving}
          onValueChange={(level) => level && onChoose(level)}
          options={APPROVALS_LEVELS.map((level) => ({
            value: level,
            title: t(`approvalsLevel.${level}.title`),
            description: level === "never" ? t("approvalsLevel.never.short") : approvalsLevelText(t, level, asked),
          }))}
        />
        <HintLine
          className="small muted"
          name={t("approvalsLevel.never.exceptionLine")}
          hint={t("approvalsLevel.never.exception")}
        >
          {t("approvalsLevel.never.exceptionLine")}
        </HintLine>
        {children}
      </DialogBody>
    </Dialog>
  );
}

/**
 * "Mudar quando perguntar" on a waiting approval, for who decides it and may set its agent's level: an entry of the
 * card's ⋯ (`ApprovalMore`) that opens the agent's three choices in place. Choosing approves nothing. Who may set the
 * workspace's level also gets "Para todos os agentes do workspace", which sets it and clears every agent's own choice.
 * A toast says the new choice, with Desfazer. `value`: the choice now, in a word or two, for the entry's end.
 */
export function useWhenAsksChoice(approval: Approval | undefined, agent: Agent | undefined) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const change = useChangeWhenAsks(org.id);
  const undo = useUndoWhenAsks(org.id);
  const [open, setOpen] = useState(false);
  const [everyAgent, setEveryAgent] = useState(false);
  const boxId = useId();
  const shown = Boolean(approval && agent && changesWhenAsks(agent, approval));
  const choose = (level: ApprovalsLevel) => {
    if (!agent) return;
    const all = everyAgent;
    change.mutate(
      { agentId: agent.id, level, everyAgent: all },
      {
        onSuccess: (before) => {
          setOpen(false);
          const words = t(`approvalsLevel.${level}.title`);
          toast.show(
            all
              ? t("approvalsLevel.nowEveryAgent", { level: words })
              : t("approvalsLevel.now", { name: agent.name, level: words }),
            "info",
            { label: t("approvalsLevel.undo"), run: () => undo.mutate({ before, everyAgent: all }) },
          );
        },
      },
    );
  };
  const saving = change.isPending || undo.isPending;
  const level = (change.isPending ? change.variables?.level : undefined) ?? approvalsLevelOf(agent);
  const dialog =
    shown && agent ? (
      <ApprovalsLevelDialog
        open={open}
        onOpenChange={setOpen}
        agentName={agent.name}
        // For every agent, the agent's own level is no answer: each choice, its level too, sets the workspace's.
        value={
          (change.isPending ? change.variables?.level : undefined) ?? (everyAgent ? null : approvalsLevelOf(agent))
        }
        saving={saving}
        onChoose={choose}
      >
        {/* The workspace's level reaches private agents too: owners and administrators only (ADR 0085 addendum of
            2026-11-17, the server's `setWorkspaceApprovalsLevel`). */}
        {can(org, "administrator") && (
          <label htmlFor={boxId} className="scope-row">
            <Checkbox id={boxId} checked={everyAgent} onCheckedChange={setEveryAgent} disabled={saving} />
            <span className="scope-row__text">{t("approvalsLevel.everyAgent")}</span>
          </label>
        )}
      </ApprovalsLevelDialog>
    ) : null;
  return {
    shown,
    saving,
    value: t(`approvalsLevel.${level}.when`),
    open: () => {
      setEveryAgent(false);
      setOpen(true);
    },
    dialog,
  };
}

/**
 * Settings → Aprovações (ADR 0173 addendum 2026-11-15), for who may set every agent's level, private ones included
 * (owners and administrators, ADR 0085 addendum of 2026-11-17): the workspace's level, which every agent without its
 * own choice follows. The dialog says how many agents keep their own.
 */
export function WorkspaceApprovalsRow() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const settings = useSettings(org.id);
  const agents = useAgents(org.id).data ?? [];
  const set = useSetWorkspaceApprovalsLevel(org.id);
  const [open, setOpen] = useState(false);
  if (!can(org, "administrator")) return null;
  const title = t("approvalsLevel.title");
  const level = (set.isPending ? set.variables?.level : undefined) ?? settings.data?.approvalsLevel ?? "risky";
  const own = ownApprovalsCount(agents);
  return (
    <>
      <SettingRow title={title} hint={t("approvalsLevel.workspaceHelp")} value={t(`approvalsLevel.${level}.title`)}>
        <Button size="sm" type="button" disabled={!settings.data} onClick={() => setOpen(true)}>
          {t("approvalsLevel.edit")}
        </Button>
      </SettingRow>
      <ApprovalsLevelDialog
        open={open}
        onOpenChange={setOpen}
        value={level}
        saving={set.isPending}
        onChoose={(next) => {
          // The workspace and its agents show the level at once; a refusal puts it back.
          set.mutate({ level: next });
          setOpen(false);
        }}
      >
        {own > 0 && <p className="small muted">{t("approvalsLevel.ownAgents", { count: own })}</p>}
      </ApprovalsLevelDialog>
    </>
  );
}
