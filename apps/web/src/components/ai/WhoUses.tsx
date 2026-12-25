import { useAgentAi, useWhoUses } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { firstName } from "@agenteschat/client/lib/format";
import {
  type AiSource,
  WHO_SEARCH_FROM,
  type WhoRow,
  type WhoStart,
  whoAction,
  whoLine,
  whoName,
  whoSaid,
} from "@agenteschat/client/lib/who-uses";
import { Checkbox, Locked, SearchField, SettingNote } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { useUndoToast } from "../team/bulk-toast";
import "./ai-choice.css";

/**
 * "Quem usa esta IA?" on the web: the shared list (`useWhoUses`) with this screen's toasts and its button's words.
 * `finish` saves and says how it went with one Desfazer; false: it failed, which it said.
 */
export function useWhoList(source: AiSource | null, start: WhoStart = "none") {
  const { t } = useTranslation();
  const { org } = useOrg();
  const who = useWhoUses(org.id, source, { start });
  const toast = useToast();
  const undoToast = useUndoToast();
  const name = who.ai ? whoName(t, who.ai).inline : "";
  const count = who.added.length + who.removed.length;
  const finish = async () => {
    const { removed } = who;
    try {
      const r = await who.save();
      const said = whoSaid(t, { ...r, removed, name });
      if (said.done) undoToast(said.done, r.undo);
      if (said.missed) toast.show(said.missed, "error");
      return true;
    } catch (e) {
      toast.show(errorText(t, e), "error");
      return false;
    }
  };
  return { ...who, name, count, action: whoAction(t, who), finish };
}

export type WhoListState = ReturnType<typeof useWhoList>;

/** "Selecionar todos" over a list with a check per agent: its own check and how many of those it reaches are checked. */
export function SelectAllRow({
  id,
  count,
  total,
  disabled = false,
  onChange,
}: {
  id: string;
  count: number;
  total: number;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const checked = count === total ? true : count > 0 ? "indeterminate" : false;
  return (
    <label htmlFor={id} className="scope-row who-list__all" data-off={disabled || undefined}>
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={() => onChange(checked !== true)} />
      <span className="scope-row__text">{t("aiFlow.selectAll")}</span>
      <span className="who-list__count">{t("aiFlow.of", { count, total })}</span>
    </label>
  );
}

/** One agent of a list to pick from; `line`: the words under its name. */
export interface PickableAgent {
  agent: { id: string; name: string };
  checked: boolean;
  fixed?: boolean;
}

/**
 * Agents with a check each, "Select all" over them with how many are checked; many get a search, and "Select all" is
 * then for the ones it shows (`all`: how many of those it reaches, and whether any can change).
 */
export function AgentCheckList<R extends PickableAgent>({
  rows,
  label,
  line,
  all,
  onToggle,
  onAll,
}: {
  rows: readonly R[];
  /** What the list asks, for a screen reader. */
  label?: string;
  line?: (row: R) => string;
  all: (shown: R[]) => { count: number; total: number; free: boolean };
  onToggle: (agentId: string, on: boolean) => void;
  onAll: (shown: R[], on: boolean) => void;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const shown = rows.filter((r) => !query || r.agent.name.toLowerCase().includes(query));
  const reach = all(shown);
  return (
    <div className="who-list" {...(label ? { role: "group", "aria-label": label } : {})}>
      {rows.length >= WHO_SEARCH_FROM && (
        <SearchField
          size="sm"
          aria-label={t("agentPage.work.brain.copy.search")}
          placeholder={t("agentPage.work.brain.copy.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      )}
      {shown.length === 0 ? (
        <p className="plan-empty">{t("common.noMatch", { q })}</p>
      ) : (
        <div className="who-list__rows">
          {reach.total > 1 && (
            <SelectAllRow
              id="who-all"
              count={reach.count}
              total={reach.total}
              disabled={!reach.free}
              onChange={(on) => onAll(shown, on)}
            />
          )}
          {shown.map((r) => {
            const id = `who-${r.agent.id}`;
            const under = line?.(r);
            return (
              <label key={r.agent.id} htmlFor={id} className="scope-row" data-off={r.fixed || undefined}>
                <Checkbox
                  id={id}
                  checked={r.checked}
                  disabled={r.fixed}
                  onCheckedChange={(on) => onToggle(r.agent.id, on === true)}
                />
                <AgentAvatar agentId={r.agent.id} name={r.agent.name} size="sm" />
                <span className="scope-row__text">
                  <span>{r.agent.name}</span>
                  {under && <span className="small muted">{under}</span>}
                </span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Who uses an AI, to check and uncheck (`AgentCheckList`): those that use it first,
 * then those that start checked, the others that can and, dimmed with why, those that can't (`whoRows`). Under each name
 * what it thinks with now, or where it goes once unchecked. `uses`: an agent's line while it stays on it (its part of
 * the account's week).
 */
export function WhoList({ who, uses }: { who: WhoListState; uses?: (agentId: string) => string | undefined }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const aiOf = useAgentAi(org.id);
  if (who.loading)
    return (
      <div className="who-list" aria-busy>
        <LoadingLine width={220} />
      </div>
    );
  if (who.error) return <SettingNote icon="alert">{errorText(t, who.error)}</SettingNote>;
  if (who.rows.length === 0) return <p className="plan-empty">{t("aiFlow.noAgents")}</p>;
  const line = (r: WhoRow) => {
    const a = r.agent;
    const owner = a.ownerUserId ? dir.memberById.get(a.ownerUserId)?.name : undefined;
    const now = aiOf(t, a);
    return whoLine(t, r, {
      now: now.none ? now.name : t("agentPage.work.brain.copy.now", { brain: now.text }),
      hand: who.hand,
      owner: owner ? firstName(owner) : undefined,
      uses: uses?.(a.id),
    });
  };
  return (
    <Locked when={who.saving}>
      <AgentCheckList rows={who.rows} line={line} all={who.all} onToggle={who.toggle} onAll={who.setAll} />
    </Locked>
  );
}
