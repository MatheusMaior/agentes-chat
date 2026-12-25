import { Icon, Switch } from "@agenteschat/ui";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useDirectory } from "@/hooks/useDirectory";
import { softBreaks } from "@/lib/soft-breaks";
import { AgentAvatar } from "./AgentAvatar";
import { useOrg } from "./org-context";

/**
 * Which agents may use something (a browser profile, a Vault item, ADR 0144): the workspace's agents, each on or off,
 * the main choice raised on top.
 *
 * Without `all`, that top row turns every agent on or off. With it, the top row is its own choice, every agent now
 * and the ones added later (a Vault item's "all agents"): while it is on, the agents' own switches show on and can't
 * be turned off one by one.
 */
export function AgentSwitches({
  value,
  onChange,
  all,
  detail,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  all?: { checked: boolean; onChange: (on: boolean) => void; label: string; detail?: string };
  /** Quiet words beside an agent's name (its address, for the switches of their email). */
  detail?: (agentId: string) => string | undefined;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agents = dir.agents;
  const every = agents.length > 0 && agents.every((a) => value.includes(a.id));
  const topLabel = all?.label ?? t("browser.profiles.everyone");
  // Each name is its switch's label: a press on it toggles the switch.
  const ids = useId();
  return (
    <div>
      {(all || agents.length > 1) && (
        <div className="cflow-agent cflow-agent--all">
          <span className="cflow-agent__all-icon" aria-hidden="true">
            <Icon name="members" size={16} />
          </span>
          <label className="cflow-agent__name" htmlFor={`${ids}-all`}>
            <span>{topLabel}</span>
            {all?.detail && <span className="small muted">{all.detail}</span>}
          </label>
          <Switch
            id={`${ids}-all`}
            checked={all ? all.checked : every}
            aria-label={topLabel}
            onCheckedChange={(on) => (all ? all.onChange(on) : onChange(on ? agents.map((a) => a.id) : []))}
          />
        </div>
      )}
      <ul className="cflow-agents">
        {agents.map((a) => {
          const face = <AgentAvatar agentId={a.id} name={a.name} size="sm" />;
          const toggle = (
            <Switch
              id={`${ids}-${a.id}`}
              checked={all?.checked || value.includes(a.id)}
              disabled={all?.checked}
              aria-label={a.name}
              onCheckedChange={(on) => onChange(on ? [...value, a.id] : value.filter((id) => id !== a.id))}
            />
          );
          // One markup for every row, with words beside its name or not: a row whose words come or go keeps its switch.
          if (detail) {
            const beside = detail(a.id);
            return (
              <li key={a.id} className="ac-mediarow ac-mediarow--dense cflow-agent-line">
                <span className="ac-mediarow__face">{face}</span>
                <label className="ac-mediarow__head" htmlFor={`${ids}-${a.id}`}>
                  <b>{a.name}</b>
                  {beside && <span className="ac-mediarow__meta">{softBreaks(beside, "@.")}</span>}
                </label>
                <span className="ac-mediarow__end">{toggle}</span>
              </li>
            );
          }
          return (
            <li key={a.id} className="cflow-agent">
              {face}
              <label className="cflow-agent__name" htmlFor={`${ids}-${a.id}`}>
                <span>{a.name}</span>
                {all && a.role && <span className="small muted">{a.role}</span>}
              </label>
              {toggle}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
