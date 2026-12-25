import type { DashboardAudience, DashboardOwner, DashboardSummary, OrgRole } from "@agenteschat/client";
import { useRoles } from "@agenteschat/client";
import { relativeTime } from "@agenteschat/client/lib/format";
import { isEveryone, sortRoles } from "@agenteschat/client/lib/roles";
import { FactLine, type IconName, type LineFact } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useNow } from "@/hooks/useNow";

/** The workspace's own roles (not `everyone`), in their order. */
export function useCustomRoles(orgId: string): OrgRole[] {
  const roles = useRoles(orgId);
  return sortRoles((roles.data?.roles ?? []).filter((r) => !isEveryone(r)));
}

/** The roles' names, in the workspace's order, joined for a sentence ("Sales, Support"). */
export function roleNames(roles: readonly OrgRole[], ids: readonly string[]): string {
  return roles
    .filter((r) => ids.includes(r.id))
    .map((r) => r.name)
    .join(", ");
}

/**
 * Who sees a board, as one icon beside its title (a globe for the whole workspace, a lock for you alone, people for
 * roles): its hint names them, then who made it, how many widgets it holds and when it changed.
 */
export function useBoardInfo(
  board: Pick<DashboardSummary, "audience" | "roleIds" | "owner" | "mine" | "updatedAt">,
  widgets: number,
) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const now = useNow(60_000);
  const roles = useCustomRoles(org.id).filter((r) => board.roleIds.includes(r.id));
  // A `roles` board whose roles are all gone is its owner's alone until shared again (ADR 0135 §8).
  const audience: DashboardAudience =
    board.audience === "workspace" ? "workspace" : board.audience === "roles" && roles.length > 0 ? "roles" : "private";
  const owner = board.owner;
  const lines = [
    audience === "roles" ? roles.map((r) => r.name).join(", ") : t(`dashboards.audience.${audience}`),
    owner
      ? board.mine && owner.kind === "person"
        ? t("dashboards.meta.byYou")
        : t("dashboards.meta.by", { name: owner.name })
      : null,
    t("dashboards.meta.widgets", { count: widgets }),
    t("dashboards.meta.updated", { when: relativeTime(t, i18n.language, board.updatedAt, new Date(now)) }),
  ].filter((l): l is string => Boolean(l));
  return {
    name: t("dashboards.audience.label"),
    icon: AUDIENCE_ICON[audience],
    text: (
      <span className="db-meta">
        {lines.map((l) => (
          <span key={l} className="db-meta__line">
            {l}
          </span>
        ))}
      </span>
    ),
  };
}

/**
 * Who made a board (the agent's or the person's face, "Created by Theo" or "Created by you"), how many widgets it holds
 * and when it changed: the kit's line of facts, which wraps between facts and never leaves a separator behind.
 */
export function BoardFacts({
  owner,
  mine,
  widgets,
  updatedAt,
}: {
  owner: DashboardOwner | null;
  mine: boolean;
  widgets: number;
  updatedAt: string;
}) {
  const { t, i18n } = useTranslation();
  const now = useNow(60_000);
  const facts: LineFact[] = [];
  if (owner)
    facts.push({
      key: "owner",
      icon:
        owner.kind === "agent" ? (
          <AgentAvatar agentId={owner.id} name={owner.name} size="xs" />
        ) : (
          <PersonAvatar id={owner.id} name={owner.name} size="xs" />
        ),
      text:
        mine && owner.kind === "person" ? t("dashboards.meta.byYou") : t("dashboards.meta.by", { name: owner.name }),
    });
  facts.push({ key: "widgets", icon: "grid", text: t("dashboards.meta.widgets", { count: widgets }) });
  facts.push({
    key: "updated",
    icon: "clock",
    text: t("dashboards.meta.updated", { when: relativeTime(t, i18n.language, updatedAt, new Date(now)) }),
  });
  return <FactLine facts={facts} />;
}

const AUDIENCE_ICON: Record<DashboardAudience, IconName> = {
  workspace: "globe",
  roles: "audiencePeople",
  private: "lock",
};
