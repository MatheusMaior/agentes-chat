import type { Agent } from "@agenteschat/client";
import { useAgentAi, useAgents, useAiStatus } from "@agenteschat/client";
import { namesText } from "@agenteschat/client/lib/format";
import { aiStateOf, maySetAgentAi } from "@agenteschat/client/lib/no-ai";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { WHO_SEARCH_FROM } from "@agenteschat/client/lib/who-uses";
import {
  BulkBar,
  Button,
  Card,
  Checkbox,
  Icon,
  List,
  ProviderLogo,
  SearchField,
  Toolbar,
  useSelection,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { softBreaks } from "@/lib/soft-breaks";
import { workArea } from "@/lib/work-area";
import { AgentsAiDialog } from "../team/AgentsBulk";
import "./ai-hub.css";

/**
 * IA e uso › Agentes: each agent with the AI it thinks with on a button that changes it, a check per agent and "Selecionar
 * todos" to change several at once. The team's right hand thinks with each person's own AI: its row is the viewer's.
 */
export function AgentsAiTab() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const agents = useAgents(org.id);
  const status = useAiStatus(org.id);
  const aiOf = useAgentAi(org.id);
  const [q, setQ] = useState("");
  const [changing, setChanging] = useState<readonly Agent[] | null>(null);
  const all = (agents.data ?? []).filter((a) => a.listed !== false);
  const query = q.trim().toLowerCase();
  const shown = all.filter((a) => !query || a.name.toLowerCase().includes(query));
  const may = (a: Agent) => !isRightHand(a) && maySetAgentAi(a, me.user.id, org);
  const selection = useSelection(shown.filter(may).map((a) => a.id));
  const free = shown.filter(may);
  if (agents.isPending || status.isPending)
    return (
      <Card>
        <LoadingList count={4} trailing />
      </Card>
    );
  if (!agents.data)
    return (
      <Card>
        <ErrorState error={agents.error} onRetry={() => void agents.refetch()} />
      </Card>
    );
  const picked = free.filter((a) => selection.has(a.id));
  const row = (a: Agent) => {
    const hand = isRightHand(a);
    const idle = aiStateOf(status.data, a.id) === "no_ai";
    const ai = aiOf(t, a);
    const label = idle ? t("aiFlow.choose") : ai.name;
    const can = hand || may(a);
    const mark = !idle && ai.mark && <ProviderLogo id={ai.mark} size="xs" />;
    const id = `aa-${a.id}`;
    const words = (
      <>
        <b>{a.name}</b>
        {hand && <span className="small muted">{t("aiFlow.onlyYou")}</span>}
      </>
    );
    return (
      <div key={a.id} className="ac-list__row ai-row">
        <span className="ai-row__lead">
          {free.length > 1 && (
            <Checkbox
              id={id}
              aria-label={t("team.list.bulk.pick", { name: a.name })}
              checked={selection.has(a.id)}
              disabled={!may(a)}
              onCheckedChange={(on) => selection.toggle(a.id, on === true)}
            />
          )}
          <AgentAvatar agentId={a.id} name={a.name} size="sm" />
        </span>
        <span className="ai-row__line ac-actline ac-actline--middle">
          {free.length > 1 && may(a) ? (
            <label htmlFor={id} className="ai-row__text">
              {words}
            </label>
          ) : (
            <span className="ai-row__text">{words}</span>
          )}
          {can ? (
            <Button
              size="sm"
              wrap
              className="ai-uses"
              aria-haspopup="dialog"
              aria-label={t("aiFlow.changeOf", { name: a.name, ai: idle ? t("aiFlow.none") : label })}
              onClick={() => setChanging([a])}
            >
              {mark}
              {idle && <Icon name="plug" size={14} />}
              <span>{softBreaks(label, "@.")}</span>
            </Button>
          ) : (
            <span className="ai-row__ai small muted">
              {mark}
              <span>{softBreaks(idle ? t("aiFlow.none") : ai.name, "@.")}</span>
            </span>
          )}
        </span>
      </div>
    );
  };
  return (
    <section className="ai-agents ac-bulkbar-room" aria-label={t("aiFlow.tabs.agents")}>
      {all.length >= WHO_SEARCH_FROM && (
        <Toolbar
          search={
            <SearchField
              aria-label={t("agentPage.work.brain.copy.search")}
              placeholder={t("agentPage.work.brain.copy.search")}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onClear={() => setQ("")}
              clearLabel={t("filters.clearSearch")}
            />
          }
        />
      )}
      {shown.length === 0 ? (
        <p className="plan-empty">{query ? t("agentPage.work.brain.copy.noMatch", { q }) : t("aiFlow.noAgents")}</p>
      ) : (
        <List className="ai-rows">
          {free.length > 1 && (
            <label htmlFor="aa-all" className="ac-list__row ai-row ai-row--all">
              <Checkbox id="aa-all" checked={selection.all} onCheckedChange={selection.toggleAll} />
              <span className="ai-row__text">{t("aiFlow.selectAll")}</span>
              <span className="who-list__count">{t("aiFlow.of", { count: selection.count, total: free.length })}</span>
            </label>
          )}
          {shown.map(row)}
        </List>
      )}
      {picked.length > 0 && !changing && (
        <BulkBar
          label={t("team.list.bulk.label")}
          count={t("aiFlow.agents", { count: picked.length })}
          clear={{ label: t("team.list.bulk.clear"), onClear: selection.clear }}
          container={workArea()}
        >
          <Button size="sm" variant="primary" onClick={() => setChanging(picked)}>
            {t("team.list.bulk.ai")}
          </Button>
        </BulkBar>
      )}
      {changing && (
        <AgentsAiDialog
          picked={changing}
          names={namesText(
            t,
            changing.map((a) => a.name),
            3,
          )}
          onClose={() => setChanging(null)}
          onReopen={() => setChanging(changing)}
          onDone={selection.clear}
        />
      )}
    </section>
  );
}
