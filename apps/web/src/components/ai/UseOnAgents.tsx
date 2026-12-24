import type { Agent, AgentSetup, AgentSetupResult, CommandApproval } from "@agenteschat/client";
import {
  aiLists,
  useAgentAi,
  useAgents,
  useAgentsBulk,
  useAiChoice,
  useApi,
  useSetupPreview,
} from "@agenteschat/client";
import {
  autonomyName,
  changes,
  setupOutcome,
  setupResultLine,
  sortedResults,
  takers,
} from "@agenteschat/client/lib/agent-setup";
import { setupsBefore } from "@agenteschat/client/lib/agents-bulk";
import { type AiChoice, aiChoiceSetup } from "@agenteschat/client/lib/ai-choice";
import { firstName } from "@agenteschat/client/lib/format";
import { WHO_SEARCH_FROM } from "@agenteschat/client/lib/who-uses";
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogSearchList,
  Locked,
  SettingNote,
  SettingRow,
  Switch,
} from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { useUndoToast } from "../team/bulk-toast";
import { AiChoiceFields, rowInLine, rowOfChoice } from "./AiChoice";
import { PlanAnswers } from "./PlanReplies";
import { SelectAllRow } from "./WhoUses";

/**
 * "Usar em outros agentes" (ADR 0094): a whole setup, with its model and effort, for several agents: an agent's own from
 * its "Mais opções", or a reply's stand-in model. Only an account or a key goes to many in "Quem usa?" (`WhoUses.tsx`).
 * The AI on top is the one picker, starting on `initial`; under it every agent with what the setup would do to it (the
 * server's preview), those that can take it first, "Selecionar todos" over them. `exclude`: the agent it comes from,
 * whose own is already saved. `agentIds`: only these agents ("Mudar IA" on the ones picked in a list). Desfazer in the
 * toast after puts each agent back on what it had.
 */
export function UseOnAgentsDialog({
  initial,
  extra,
  exclude,
  autonomy,
  allPicked = false,
  agentIds,
  title,
  description,
  onAdd,
  onDone,
  onClose,
}: {
  initial: AiChoice;
  /** What else the agent it comes from carries (its speed, its context window). */
  extra?: Pick<AgentSetup, "speed" | "contextTokens">;
  exclude?: string;
  /** The agent it comes from's Autonomia: "Levar a autonomia" over the list, on by default. */
  autonomy?: CommandApproval | undefined;
  /** Every agent that can take it starts picked. */
  allPicked?: boolean;
  /** Only these agents, in this order. */
  agentIds?: readonly string[];
  title?: string;
  description?: string;
  /** "Adicionar IA", at the account list's foot. */
  onAdd?: () => void;
  /** Applied, before it closes. */
  onDone?: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const agents = useAgents(org.id);
  const aiOf = useAgentAi(org.id);
  const dir = useDirectory(org.id);
  const all = agents.data ?? [];
  const others = agentIds
    ? agentIds.flatMap((id) => all.find((a) => a.id === id) ?? [])
    : all.filter((a) => a.id !== exclude);
  const bulk = useAgentsBulk(org.id);
  const undoToast = useUndoToast();
  const ids = others.map((a) => a.id);
  const state = useAiChoice(org.id, { kind: "agents", agentIds: ids });
  const [choice, setChoice] = useState<AiChoice>(initial);
  const [withAutonomy, setWithAutonomy] = useState(true);
  const setup: AgentSetup = {
    ...aiChoiceSetup(choice),
    ...extra,
    ...(withAutonomy && autonomy ? { autonomy } : {}),
  };
  // The agent it comes from first, as its own setup is what the others take: a sign-in made for it is its own then.
  const preview = useSetupPreview(org.id, setup, exclude ? [exclude, ...ids] : ids);
  const results = sortedResults((preview.data ?? []).filter((r) => r.agentId !== exclude));
  const can = takers(results);
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const chosenSet = picked ?? new Set(allPicked ? can : []);
  const chosen = can.filter((id) => chosenSet.has(id));
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const query = q.trim().toLowerCase();
  const byId = new Map(others.map((a) => [a.id, a]));
  const shown = results.filter((r) => !query || byId.get(r.agentId)?.name.toLowerCase().includes(query));
  const row = rowOfChoice(state.rows, choice);
  const aiName = row ? rowInLine(t, row) : "";
  /** What an agent thinks with now and what the setup would do to it. */
  const lineOf = (a: Agent, r: AgentSetupResult) => {
    const owner = a.ownerUserId ? dir.memberById.get(a.ownerUserId)?.name : undefined;
    return setupResultLine(t, r, { now: aiOf(t, a).text, owner: owner ? firstName(owner) : undefined });
  };
  const toggle = (id: string, on: boolean) => {
    const next = new Set(chosenSet);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  const use = async (ids: readonly string[]) => {
    setBusy(true);
    try {
      const done = await api.agents.applySetup(org.id, { setup, agentIds: [...ids] });
      const outcome = setupOutcome(done, ids.length);
      const back = setupsBefore(done);
      const undo = back.length > 0 ? () => bulk.mutateAsync({ type: "setups", changes: back }) : null;
      // One Desfazer, on the first toast: it puts back the AI and the Autonomia alike.
      if (outcome.done > 0)
        undoToast(t("agentPage.work.brain.copy.done", { count: outcome.done, setup: aiName }), undo);
      if (outcome.autonomyOnly > 0)
        undoToast(
          t("agentPage.work.brain.copy.autonomyOnly", { count: outcome.autonomyOnly }),
          outcome.done > 0 ? null : undo,
        );
      if (outcome.missed > 0) toast.show(t("agentPage.work.brain.copy.missed", { count: outcome.missed }), "error");
      for (const key of aiLists(org.id)) void qc.invalidateQueries({ queryKey: key });
      onDone?.();
      onClose();
    } catch {
      toast.show(t("agentPage.work.failed"), "error");
    } finally {
      setBusy(false);
    }
  };
  const autonomyRow = autonomy && (
    <SettingRow
      title={t("agentPage.work.brain.copy.withAutonomy")}
      sub={t("agentPage.work.brain.copy.withAutonomyLine", { value: autonomyName(t, autonomy) })}
      htmlFor="setup-autonomy"
    >
      <Switch id="setup-autonomy" checked={withAutonomy} disabled={busy} onCheckedChange={setWithAutonomy} />
    </SettingRow>
  );
  const fields = (
    <>
      <AiChoiceFields
        state={state}
        value={choice}
        {...(onAdd ? { onAdd } : {})}
        onChange={(next) => {
          setChoice(next);
          setPicked(null);
        }}
      />
      {row?.account && (
        <PlanAnswers
          key={row.key}
          ai={{ account: row.account }}
          agents={(agentIds ? can : chosen).flatMap((id) => byId.get(id) ?? [])}
          busy={busy}
        />
      )}
    </>
  );
  // Another model's preview is on its way: the last one stays, dimmed, and Usar waits for the new one.
  const stale = preview.isPlaceholderData;
  if (agentIds) {
    // The agents picked elsewhere (Equipe): no list to pick from again, only who stays as it is and why.
    const stays = preview.data ? results.filter((r) => !changes(r)) : [];
    const count = preview.data ? can.length : others.length;
    return (
      <Dialog
        open
        onOpenChange={(o) => !o && !busy && onClose()}
        title={title ?? t("agentPage.work.brain.copy.title")}
        description={description ?? t("aiHub.bulk.sub")}
        closeLabel={t("common.close")}
        size="sm"
      >
        <Locked when={busy}>
          <DialogBody>
            {fields}
            {autonomyRow}
            {preview.isError ? (
              <SettingNote icon="alert">{t("agentPage.work.failed")}</SettingNote>
            ) : (
              stays.length > 0 && (
                <ul className="aa-stays" aria-label={t("agentsBulk.stays")} aria-busy={stale || undefined}>
                  {stays.map((r) => {
                    const a = byId.get(r.agentId);
                    if (!a) return null;
                    return (
                      <li key={a.id} className="aa-stay ac-iconline">
                        <AgentAvatar agentId={a.id} name={a.name} size="sm" />
                        <span className="aa-stay__text">
                          <span>{a.name}</span>
                          <span className="small muted">{lineOf(a, r)}</span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )
            )}
          </DialogBody>
        </Locked>
        <DialogFooter>
          <Button disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={!preview.data || stale || can.length === 0 || busy}
            loading={busy}
            onClick={() => void use(can)}
          >
            {count > 0 ? t("team.list.bulk.apply", { count }) : t("team.sectors.apply")}
          </Button>
        </DialogFooter>
      </Dialog>
    );
  }
  // Over the agents shown: a search narrows what it reaches. One agent is its own choice.
  const reach = shown.filter(changes).map((r) => r.agentId);
  const allRow = reach.length > 1 && (
    <SelectAllRow
      id="setup-all"
      count={reach.filter((id) => chosenSet.has(id)).length}
      total={reach.length}
      onChange={(on) => setPicked(new Set([...chosenSet].filter((id) => !reach.includes(id)).concat(on ? reach : [])))}
    />
  );
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={title ?? t("agentPage.work.brain.copy.title")}
      description={description ?? t("aiHub.bulk.sub")}
      closeLabel={t("common.close")}
      className="agp-copydialog"
    >
      <Locked when={busy}>
        <div className="ac-dialog__tools">
          <div className="aa-bulk">
            {fields}
            {autonomyRow}
          </div>
        </div>
        {preview.isPending ? (
          <div className="ac-dialog__body">
            <LoadingLine width={220} />
          </div>
        ) : preview.isError ? (
          <p className="ac-dialog__empty">{t("agentPage.work.failed")}</p>
        ) : (
          <DialogSearchList
            query={q}
            onQueryChange={setQ}
            search={others.length >= WHO_SEARCH_FROM}
            searchLabel={t("agentPage.work.brain.copy.search")}
            searchPlaceholder={t("agentPage.work.brain.copy.search")}
            listLabel={t("agentPage.work.brain.copy.title")}
            isEmpty={shown.length === 0}
            emptyText={
              can.length === 0 && !query
                ? t("agentPage.work.brain.copy.none")
                : t("agentPage.work.brain.copy.noMatch", { q })
            }
          >
            <div className="aa-stays-list" aria-busy={stale || undefined}>
              {allRow}
              {shown.map((r) => {
                const a = byId.get(r.agentId);
                if (!a) return null;
                const id = `setup-${a.id}`;
                const off = !changes(r);
                return (
                  <label key={a.id} htmlFor={id} className="scope-row" data-off={off || undefined}>
                    <Checkbox
                      id={id}
                      checked={!off && chosenSet.has(a.id)}
                      disabled={off}
                      onCheckedChange={(on) => toggle(a.id, on)}
                    />
                    <AgentAvatar agentId={a.id} name={a.name} size="sm" />
                    <span className="scope-row__text">
                      <span>{a.name}</span>
                      <span className="small muted">{lineOf(a, r)}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </DialogSearchList>
        )}
      </Locked>
      <DialogFooter bar>
        <Button disabled={busy} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="primary"
          disabled={chosen.length === 0 || stale || busy}
          loading={busy}
          onClick={() => void use(chosen)}
        >
          {chosen.length === 0
            ? t("agentPage.work.brain.copy.pick")
            : t("agentPage.work.brain.copy.use", { count: chosen.length })}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
