import type { OrgRole } from "@agenteschat/client";
import { Checkbox, RoleMark } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";

/**
 * Roles to tick, each with its mark and how many hold it: an agent's audience, a channel's (ADR 0125) and the "Quem…"
 * dialogs. `fixed`: why a role can't be ticked or unticked here, and how it shows; none, it can.
 */
export function RoleChecklist({
  roles,
  picked,
  onToggle,
  idPrefix,
  fixed,
}: {
  roles: readonly OrgRole[];
  picked: ReadonlySet<string>;
  onToggle: (roleId: string, on: boolean) => void;
  idPrefix: string;
  fixed?: (role: OrgRole) => { on: boolean; note: string } | null;
}) {
  const { t } = useTranslation();
  return roles.map((r) => {
    const id = `${idPrefix}-r-${r.id}`;
    const f = fixed?.(r);
    return (
      <label key={r.id} htmlFor={id} className="scope-row" data-off={f ? "" : undefined}>
        <Checkbox
          id={id}
          checked={f ? f.on : picked.has(r.id)}
          disabled={Boolean(f)}
          onCheckedChange={(on) => onToggle(r.id, on)}
        />
        <RoleMark color={r.color} icon={r.icon} size={24} />
        <span className="scope-row__text">
          <span>{r.name}</span>
          <span className="small muted">{t("audience.roleMembers", { count: r.people })}</span>
        </span>
        {f?.note && <span className="roles-tick__note">{f.note}</span>}
      </label>
    );
  });
}
