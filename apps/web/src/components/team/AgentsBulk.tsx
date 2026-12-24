import type { Agent, AgentGroup, TeamAgent } from "@agenteschat/client";
import { useAgentsBulk, useAiHub } from "@agenteschat/client";
import { groupOf, NO_GROUP } from "@agenteschat/client/lib/agent-groups";
import { ownerPatchOf, ownerValueOf } from "@agenteschat/client/lib/agent-owner";
import {
  type AgentsBulkResult,
  ownerSaid,
  ownersBack,
  ownersBefore,
  sectorsBefore,
  sectorToStart,
  splitByRight,
} from "@agenteschat/client/lib/agents-bulk";
import { aiChoiceStart } from "@agenteschat/client/lib/ai-choice";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { BulkBar, Button, Dialog, DialogBody, DialogFooter, Field, Locked, Select, SettingNote } from "@agenteschat/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { NO_OWNER, OwnerSelect } from "@/components/AgentFields";
import { useOpenAgentPanel } from "@/components/agent-panel-context";
import { AiChoiceDialog } from "@/components/ai/AiChoiceDialog";
import { UseOnAgentsDialog } from "@/components/ai/UseOnAgents";
import { useConnectAi } from "@/components/connect-ai-context";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { workArea } from "@/lib/work-area";
import { useUndoToast } from "./bulk-toast";

/*
 * Equipe › Lista with agents picked: one bar with Mudar IA, Mudar setor and Mudar
 * responsável. Each opens the picker the agent's own page uses and applies to every picked agent at once, by each
 * one's rules: the AI as "Usar em outros agentes" (the server says per agent what it takes); the sector and who
 * answers for it only where the viewer manages the agent, the others named in the dialog with why. One toast after,
 * with one Desfazer that puts every agent back.
 */

type Open = "ai" | "sector" | "owner";

export function AgentsBulkBar({
  picked,
  groups,
  onClear,
}: {
  /** The picked agents, in the table's order. */
  picked: TeamAgent[];
  groups: AgentGroup[];
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const toast = useUndoToast();
  const [open, setOpen] = useState<Open | null>(null);
  const button = (key: Open, icon: "bulb" | "members" | "person") => (
    <Button size="sm" variant="ghost" icon={icon} onClick={() => setOpen(key)}>
      {t(`team.list.bulk.${key}`)}
    </Button>
  );
  const names = toast.names(picked.map((a) => a.id));
  return (
    <>
      <BulkBar
        label={t("team.list.bulk.label")}
        count={t("team.agents", { count: picked.length })}
        clear={{ label: t("team.list.bulk.clear"), onClear }}
        container={workArea()}
      >
        {button("ai", "bulb")}
        {groups.length > 0 && button("sector", "members")}
        {button("owner", "person")}
      </BulkBar>
      {open === "ai" && (
        <AgentsAiDialog picked={picked} names={names} onClose={() => setOpen(null)} onReopen={() => setOpen("ai")} />
      )}
      {open === "sector" && (
        <SectorDialog picked={picked} groups={groups} names={names} onClose={() => setOpen(null)} />
      )}
      {open === "owner" && <OwnerDialog picked={picked} names={names} onClose={() => setOpen(null)} />}
    </>
  );
}

/**
 * Mudar IA for the agents picked: one agent gets the one "Quem pensa" dialog every other place opens for it (the team's
 * right hand: the viewer's own AI for it, ADR 0137 §11); several get the setup for all of them at once, named by how
 * many. `onReopen`: this dialog again, where "Adicionar IA" goes Back to. `onDone`: several agents changed.
 */
export function AgentsAiDialog({
  picked,
  names,
  onClose,
  onReopen,
  onDone,
}: {
  picked: readonly Pick<Agent, "id" | "name" | "builtin">[];
  names: string;
  onClose: () => void;
  onReopen: () => void;
  onDone?: () => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const connect = useConnectAi();
  const { hub, loading } = useAiHub(org.id);
  const openPanel = useOpenAgentPanel();
  const [one] = picked;
  const add = connect
    ? () => {
        onClose();
        connect.open({ account: true, agentIds: picked.map((a) => a.id), onBack: onReopen });
      }
    : undefined;
  if (picked.length === 1 && one && isRightHand(one))
    return (
      <AiChoiceDialog
        open
        onClose={onClose}
        agent={one}
        target={{ kind: "lodi", agentId: one.id, scope: "mine" }}
        title={t("rightHand.settings.mineTitle", agentGrammar(one.name))}
        {...(add ? { onAdd: add } : {})}
      />
    );
  if (picked.length === 1 && one)
    return (
      <AiChoiceDialog
        open
        onClose={onClose}
        agent={one}
        target={{ kind: "agent", agentId: one.id }}
        title={t("agentPage.work.brain.v2.title", agentGrammar(one.name))}
        note={t("brain.picker.applies")}
        {...(add ? { onAdd: add } : {})}
        links={
          openPanel
            ? [
                {
                  label: t("brain.picker.more"),
                  onOpen: () => {
                    onClose();
                    openPanel(one.id, "settings", "brain:more");
                  },
                },
              ]
            : []
        }
      />
    );
  if (loading) return null;
  return (
    <UseOnAgentsDialog
      initial={aiChoiceStart(hub, me.user.id)}
      {...(add ? { onAdd: add } : {})}
      agentIds={picked.map((a) => a.id)}
      title={t("agentsBulk.aiFor", { count: picked.length })}
      description={names}
      {...(onDone ? { onDone } : {})}
      onClose={onClose}
    />
  );
}

/** The dialog both changes share: the picker, who stays as they are and why, and Aplicar for the others. */
function BulkDialog({
  title,
  names,
  cannot,
  cannotKey,
  can,
  count,
  pending,
  onApply,
  onClose,
  children,
}: {
  title: string;
  names: string;
  cannot: TeamAgent[];
  cannotKey: "cannotSector" | "cannotOwner";
  /** How many it may change, and how many the pick changes (the others already have it). */
  can: number;
  count: number;
  pending: boolean;
  onApply: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const toast = useUndoToast();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !pending && onClose()}
      title={title}
      description={names}
      closeLabel={t("common.close")}
      size="sm"
    >
      <form
        style={{ display: "contents" }}
        onSubmit={(e) => {
          e.preventDefault();
          if (count > 0 && !pending) onApply();
        }}
      >
        <Locked when={pending}>
          <DialogBody>
            {can > 0 && children}
            {cannot.length > 0 && (
              <SettingNote icon="lock">
                {t(`team.list.bulk.${cannotKey}`, {
                  count: cannot.length,
                  names: toast.names(cannot.map((a) => a.id)),
                })}
              </SettingNote>
            )}
          </DialogBody>
        </Locked>
        <DialogFooter>
          <Button type="button" disabled={pending} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          {can > 0 && (
            <Button type="submit" variant="primary" disabled={pending || count === 0} loading={pending}>
              {count > 0 ? t("team.list.bulk.apply", { count }) : t("team.sectors.apply")}
            </Button>
          )}
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/**
 * Runs a change on `ids` (none: nothing to change, it only closes), then says what it did with Desfazer for the
 * agents it reached, and names the ones it didn't with why.
 */
function useRun(onClose: () => void) {
  const toast = useUndoToast();
  return (
    ids: string[],
    run: () => Promise<AgentsBulkResult>,
    said: (r: AgentsBulkResult) => string,
    undo: (r: AgentsBulkResult) => Promise<AgentsBulkResult>,
    undone?: (done: string[]) => string,
  ) => {
    if (ids.length === 0) return onClose();
    void run().then(
      (r) => {
        onClose();
        if (r.done.length > 0) toast(said(r), () => undo(r), undone);
        if (r.failed.length > 0) toast.failed(r.failed, r.error);
      },
      (e) => toast.failed(ids, e),
    );
  };
}

function SectorDialog({
  picked,
  groups,
  names,
  onClose,
}: {
  picked: TeamAgent[];
  groups: AgentGroup[];
  names: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const bulk = useAgentsBulk(org.id);
  const run = useRun(onClose);
  const toast = useUndoToast();
  const { can, cannot } = splitByRight(picked, managesAgent);
  // Starts where the picked agents already are: Apply waits for a change.
  const [group, setGroup] = useState(() =>
    sectorToStart(
      groups,
      can.map((a) => a.id),
      NO_GROUP,
    ),
  );
  const groupId = group === NO_GROUP ? null : group;
  // Already there: moving it again would only send it to the end of its sector.
  const ids = can.map((a) => a.id).filter((id) => (groupOf(groups, id)?.id ?? null) !== groupId);
  const apply = () => {
    const before = sectorsBefore(groups, ids);
    const name = groups.find((g) => g.id === groupId)?.name ?? "";
    run(
      ids,
      () => bulk.mutateAsync({ type: "sector", changes: ids.map((agentId) => ({ agentId, groupId })) }),
      ({ done }) =>
        t(groupId ? "team.list.bulk.movedTo" : "team.list.bulk.movedOut", {
          count: done.length,
          names: toast.names(done),
          sector: name,
        }),
      ({ done }) => bulk.mutateAsync({ type: "sector", changes: before.filter((b) => done.includes(b.agentId)) }),
    );
  };
  return (
    <BulkDialog
      title={t("team.list.bulk.sector")}
      names={names}
      cannot={cannot}
      cannotKey="cannotSector"
      can={can.length}
      count={ids.length}
      pending={bulk.isPending}
      onApply={apply}
      onClose={onClose}
    >
      <Field label={t("agentPage.fields.group")} id="bulk-sector">
        <Select
          value={group}
          onValueChange={setGroup}
          options={[
            ...groups.map((g) => ({ value: g.id, label: g.name })),
            { value: NO_GROUP, label: t("agentGroups.none") },
          ]}
        />
      </Field>
    </BulkDialog>
  );
}

/** Mudar responsável for the agents picked (a row's ⋯: one). */
export function OwnerDialog({ picked, names, onClose }: { picked: TeamAgent[]; names: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const bulk = useAgentsBulk(org.id);
  const run = useRun(onClose);
  const toast = useUndoToast();
  const { can, cannot } = splitByRight(picked, managesAgent);
  // One agent starts on whoever answers for it now; several on me.
  const [owner, setOwner] = useState(() =>
    picked.length === 1 && picked[0] ? ownerValueOf(picked[0], NO_OWNER) : me.user.id,
  );
  const changing = can.filter((a) => ownerValueOf(a, NO_OWNER) !== owner);
  const ids = changing.map((a) => a.id);
  const apply = () => {
    const patch = ownerPatchOf(owner, NO_OWNER);
    const before = ownersBefore(changing);
    const who = patch.ownerRoleId
      ? dir.roleName(patch.ownerRoleId)
      : patch.ownerUserId
        ? dir.memberById.get(patch.ownerUserId)?.name
        : null;
    run(
      ids,
      () => bulk.mutateAsync({ type: "owner", changes: ids.map((agentId) => ({ agentId, ...patch })) }),
      (r) => ownerSaid(t, r, who, toast.names),
      (r) => bulk.mutateAsync(ownersBack(before, r)),
      (done) => t("team.list.bulk.ownerUndone", { count: done.length, names: toast.names(done) }),
    );
  };
  return (
    <BulkDialog
      title={t("team.list.bulk.owner")}
      names={names}
      cannot={cannot}
      cannotKey="cannotOwner"
      can={can.length}
      count={ids.length}
      pending={bulk.isPending}
      onApply={apply}
      onClose={onClose}
    >
      <Field label={t("newAgent.owner")} id="bulk-owner">
        <OwnerSelect value={owner} onChange={setOwner} members={dir.members} meId={me.user.id} />
      </Field>
    </BulkDialog>
  );
}
