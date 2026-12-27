import { useAgentGroups } from "@agenteschat/client";
import { NO_GROUP } from "@agenteschat/client/lib/agent-groups";
import { can } from "@agenteschat/client/lib/permissions";
import { Chip, RoleMark, Select } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useOrg } from "./org-context";

/** The last row, for who manages agents: opens Equipe › Setores instead of choosing. */
const MANAGE = "manage-sectors";

/**
 * A channel's or an agent's sector (ADR 0240): "Sem setor" or one of the workspace's, each with its mark, and for who
 * manages agents a last row to the page where sectors are renamed, merged and deleted (`manage` off in a form that
 * leaving would throw away).
 */
export function SectorSelect({
  value,
  onChange,
  id,
  manage = true,
}: {
  value: string | null;
  onChange: (groupId: string | null) => void;
  id?: string;
  manage?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const groups = useAgentGroups(org.id).data ?? [];
  return (
    <Select
      id={id}
      value={value ?? NO_GROUP}
      onValueChange={(v) => {
        if (v === MANAGE)
          return void navigate({ to: "/org/$orgId/team", params: { orgId: org.id }, search: { view: "sectors" } });
        onChange(v === NO_GROUP ? null : v);
      }}
      options={[
        { value: NO_GROUP, label: t("agentGroups.none") },
        ...groups.map((g) => ({
          value: g.id,
          label: g.name,
          leading: <RoleMark color={g.color ?? "graphite"} icon={g.icon ?? "person"} size={16} />,
        })),
        ...(manage && can(org, "manage_agents")
          ? [{ value: MANAGE, label: t("agentGroups.manage"), action: true }]
          : []),
      ]}
    />
  );
}

/** The sector an agent comes to (`ImportItemResult.department`): the workspace's own with its mark, else a new one's name. */
export function SectorChip({ orgId, name, className }: { orgId: string; name: string; className?: string }) {
  const { t } = useTranslation();
  const group = useAgentGroups(orgId).data?.find((g) => g.name === name);
  return (
    <Chip
      className={className}
      lead={group && <RoleMark color={group.color ?? "graphite"} icon={group.icon ?? "person"} size={14} />}
    >
      <span className="ac-visually-hidden">{t("agentGroups.group")}: </span>
      {name}
    </Chip>
  );
}
