import { type Agent, type AgentGroup, useAgentsBulk } from "@agenteschat/client";
import { groupOf, NO_GROUP } from "@agenteschat/client/lib/agent-groups";
import {
  ownerPatchOf,
  ownerRoles,
  ownerValueOf,
  ownsAgentAs,
  roleOwnerValue,
} from "@agenteschat/client/lib/agent-owner";
import {
  type AgentsBulkResult,
  ownerSaid,
  ownersBack,
  ownersBefore,
  sectorsBefore,
  splitByRight,
} from "@agenteschat/client/lib/agents-bulk";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { createContext, useCallback, useContext } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, RoleMark, Text, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { openAgentAi } from "../ai/AgentAiScreen";
import { openAgentsAi } from "../ai/AgentSetupScreen";
import { closeOptionPick, openOptionPick, type PickChoice } from "../dashboards/option-pick";
import { chooseAction } from "../settings/parts";
import { Face } from "../shared/Face";
import { useDirectory, useMeId, useMyRoleIds, useOrgId, useOwnerRoles } from "../shared/hooks";
import { useBulkToast } from "./bulk-toast";

/*
 * Agentes with agents picked (as on the web's Equipe › Lista): "Selecionar" in the bar turns
 * the rows into checks, and a strip over the list changes the picked agents' AI, sector or owner at once. Each goes
 * through the picker the app has for it, by each agent's rules (the sector and the owner only where I manage the
 * agent, the others named), and one toast says what changed with one Desfazer.
 */

/** The owner pick's "nobody" (the admins answer). */
const NOBODY = "none";

/**
 * Who may be picked: who manages the agent or answers for it (its AI is theirs to change). One function while who I am
 * and my roles stay: the rows are told who may be picked, and a new answer each time drew every one of them again.
 */
export function usePickable() {
  const meId = useMeId();
  const roleIds = useMyRoleIds();
  return useCallback(
    (a: Agent) => managesAgent(a) || (meId !== null && ownsAgentAs(a, meId, roleIds)),
    [meId, roleIds],
  );
}

interface Picking {
  picked: ReadonlySet<string>;
  /** The agents I may pick. */
  can: ReadonlySet<string>;
  toggle: (agentId: string) => void;
}

/** A row's own menu (a long press): the agents I may change, and the same Mudar sheet for one. */
export const AgentMenuContext = createContext<{ can: ReadonlySet<string>; open: (agent: Agent) => void } | null>(null);

/** Null outside "Selecionar": the rows open their agent as always. */
export const PickingContext = createContext<Picking | null>(null);
export const usePicking = () => useContext(PickingContext);

/**
 * Mudar IA, Setor and Responsável for `picked` (several from the strip, one from a row's menu), in one sheet: the strip
 * stays one line whatever the language.
 */
export function useAgentsChange(groups: AgentGroup[]) {
  const { t } = useTranslation();
  const bulk = useAgentsBulk(useOrgId());
  const run = useRun();
  const dir = useDirectory();
  const roles = useOwnerRoles();
  const meId = useMeId();
  const toast = useToast();
  const names = useBulkToast().names;
  return (picked: readonly Agent[], title: string) => {
    const { can, cannot } = splitByRight([...picked], managesAgent);
    const note = (key: "cannotSector" | "cannotOwner") =>
      cannot.length > 0
        ? t(`team.list.bulk.${key}`, { count: cannot.length, names: names(cannot.map((a) => a.id)) })
        : undefined;
    // Nobody here it may change: why, instead of an empty list.
    const pick = (key: "cannotSector" | "cannotOwner", open: () => void) =>
      can.length === 0 ? toast({ title: note(key) ?? "", icon: "lock" }) : open();

    const sector = () =>
      pick("cannotSector", () => {
        openOptionPick({
          title: t("team.list.bulk.sector"),
          value: null,
          note: note("cannotSector"),
          options: [
            ...groups.map((g) => ({ key: g.id, label: g.name })),
            { key: NO_GROUP, label: t("agentGroups.none") },
          ],
          apply: (key) => {
            closeOptionPick();
            const groupId = key === NO_GROUP ? null : key;
            const ids = can.map((a) => a.id).filter((id) => (groupOf(groups, id)?.id ?? null) !== groupId);
            const before = sectorsBefore(groups, ids);
            const name = groups.find((g) => g.id === groupId)?.name ?? "";
            run(
              ids,
              () => bulk.mutateAsync({ type: "sector", changes: ids.map((agentId) => ({ agentId, groupId })) }),
              ({ done }) =>
                t(groupId ? "team.list.bulk.movedTo" : "team.list.bulk.movedOut", {
                  count: done.length,
                  names: names(done),
                  sector: name,
                }),
              ({ done }) =>
                bulk.mutateAsync({ type: "sector", changes: before.filter((b) => done.includes(b.agentId)) }),
            );
          },
        });
        router.push("/option-pick");
      });

    const owner = () =>
      pick("cannotOwner", () => {
        const roleOptions: PickChoice[] = ownerRoles(roles ?? []).map((r) => ({
          key: roleOwnerValue(r.id),
          label: r.name,
          leading: <RoleMark color={r.color} icon={r.icon} size={32} />,
          group: t("audience.roles"),
        }));
        const people: PickChoice[] = [...dir.memberById.values()].map((m) => ({
          key: m.userId,
          label: m.userId === meId ? t("newAgent.you", { name: m.name }) : m.name,
          leading: <Face who={{ type: "person", id: m.userId }} size={32} live={false} />,
          ...(roleOptions.length > 0 ? { group: t("audience.people") } : {}),
        }));
        openOptionPick({
          title: t("team.list.bulk.owner"),
          value: null,
          note: note("cannotOwner"),
          options: [
            ...roleOptions,
            ...people,
            { key: NOBODY, label: t("newAgent.noOwnerOption"), sub: t("newAgent.noOwnerShort"), icon: "members" },
          ],
          apply: (key) => {
            closeOptionPick();
            const patch = ownerPatchOf(key, NOBODY);
            const changing = can.filter((a) => ownerValueOf(a, NOBODY) !== key);
            const ids = changing.map((a) => a.id);
            const before = ownersBefore(changing);
            const who = patch.ownerRoleId
              ? roles?.find((r) => r.id === patch.ownerRoleId)?.name
              : patch.ownerUserId
                ? dir.memberById.get(patch.ownerUserId)?.name
                : null;
            run(
              ids,
              () => bulk.mutateAsync({ type: "owner", changes: ids.map((agentId) => ({ agentId, ...patch })) }),
              (r) => ownerSaid(t, r, who, names),
              (r) => bulk.mutateAsync(ownersBack(before, r)),
              (done) => t("team.list.bulk.ownerUndone", { count: done.length, names: names(done) }),
            );
          },
        });
        router.push("/option-pick");
      });

    chooseAction(
      title,
      [
        {
          icon: "bulb",
          label: t("team.list.bulk.ai"),
          // One agent: its own AI, as every other way to it.
          onPress: () =>
            picked.length === 1 && picked[0] ? openAgentAi(picked[0].id) : openAgentsAi(picked.map((a) => a.id)),
        },
        ...(groups.length > 0
          ? [{ icon: "members" as const, label: t("team.list.bulk.sector"), onPress: sector }]
          : []),
        { icon: "person", label: t("team.list.bulk.owner"), onPress: owner },
      ],
      t("common.cancel"),
    );
  };
}

/** The strip over the list while picking: how many, and one Mudar that offers IA, Setor and Responsável. */
export function AgentsBulkStrip({ picked, groups }: { picked: Agent[]; groups: AgentGroup[] }) {
  const { t } = useTranslation();
  const change = useAgentsChange(groups);
  const pending = useAgentsBulk(useOrgId()).isPending;
  const count = t("team.agents", { count: picked.length });
  return (
    <View style={styles.strip}>
      <Text variant="subhead" tone="muted" style={styles.count} numberOfLines={1}>
        {count}
      </Text>
      <Button
        variant="secondary"
        size="sm"
        label={t("agentsBulk.change")}
        disabled={picked.length === 0 || pending}
        loading={pending}
        onPress={() => change(picked, count)}
      />
    </View>
  );
}

/**
 * Runs a change on `ids` (none: nothing to change), then one toast with Desfazer for the agents it reached, and one
 * naming the ones it didn't with why.
 */
function useRun() {
  const toast = useToast();
  const said = useBulkToast();
  return (
    ids: string[],
    run: () => Promise<AgentsBulkResult>,
    text: (r: AgentsBulkResult) => string,
    undo: (r: AgentsBulkResult) => Promise<AgentsBulkResult>,
    undone?: (done: string[]) => string,
  ) => {
    if (ids.length === 0) return;
    void run().then(
      (r) => {
        if (r.done.length > 0) toast({ title: text(r), action: said.undo(() => undo(r), undone) });
        if (r.failed.length > 0) said.failed(r.failed, r.error);
      },
      (e) => said.failed(ids, e),
    );
  };
}

const styles = StyleSheet.create({
  // Under the large title, on the list's own side margin, as Agentes' rows.
  strip: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 12,
    gap: 12,
  },
  count: { flex: 1, minWidth: 0 },
});
