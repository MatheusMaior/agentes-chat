import { isWaitingHandoff, useBrowserHandoffMutations } from "@agenteschat/client";
import { entryButton, entryLine, entryState } from "@agenteschat/client/lib/agent-computer";
import { computerName } from "@agenteschat/client/lib/computer";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { Button, Icon, SettingRow } from "@agenteschat/ui";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { stepText } from "@/components/browser/BrowserCard";
import { useAgentComputer } from "@/components/computer/facts";
import { KeptRunningRow } from "@/components/computer/KeptRunning";
import { useOpenComputer } from "@/components/computer/open";
import { useOrg } from "@/components/org-context";
import { useSetupWait, useWaitReader } from "@/components/WorkspaceComputer";
import { useDirectory } from "@/hooks/useDirectory";
import { useNow } from "@/hooks/useNow";
import { ownsOrManages } from "@/lib/agent-edit";
import { useOpenParam } from "@/lib/open-param";
import { useToast } from "@/lib/toast";
import { useAgentEdit } from "./context";
import "@/components/computer/computer.css";

/** Older links to the agent's computer: notifications and the Mac app's tray carry them. */
const OLD_LINKS = ["browser", "desktop", "terminal"] as const;

/**
 * "Computador", a row of the overview's How it works (on its page and in the panel beside its DM): one status line,
 * "Abrir" for the computer dialog, "Ajudar" when a request waits for this person, and what it keeps running there under
 * it. Only for whoever may watch it, the wait included. `?computer=1` opens it (`?browser=1`, `?desktop=1` and
 * `?terminal=1` too: older links). The row never opens a stream.
 */
export function ComputerNow() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const { agent, viewer, g } = useAgentEdit();
  const view = useAgentComputer(agent, { runs: true });
  const openComputer = useOpenComputer();
  const actions = useBrowserHandoffMutations(org.id);
  const [asked, clearAsked] = useOpenParam("computer", OLD_LINKS);
  useEffect(() => {
    if (asked === null) return;
    openComputer(agent.id);
    clearAsked(null);
  }, [asked, clearAsked, openComputer, agent.id]);
  const f = view.facts;
  const reader = useWaitReader();
  const setupWait = useSetupWait(view.setup, reader.held);
  const waiting = Boolean(f?.handoff && isWaitingHandoff(f.handoff));
  // A request's minutes left move on too. While the computer is on its way, the time every other line reads.
  const requestNow = useNow(waiting ? 15_000 : false);
  const now = setupWait.now ?? requestNow;
  // Only for whoever may watch it; nothing while that loads, never one edition's words before the other's.
  if (view.forbidden || !view.ready || !f) return null;
  const state = entryState(f, now);
  // No computer: the row under it that picks one says so ("Trabalha no"), for whoever may pick; anyone else reads the
  // line alone, with nothing to open.
  if (state.kind === "noComputer" && ownsOrManages(viewer)) return null;
  const opens = state.kind !== "noComputer";
  const last = view.steps.at(-1);
  const line = entryLine(t, state, {
    edition: f.edition,
    locale: i18n.language,
    computer: computerName(t, org.name, view.machine, isPersonal(org)),
    lastSeenAt: view.machine?.lastSeenAt ?? null,
    person: (id) => dir.memberById.get(id)?.name ?? t("channel.unknownPerson"),
    step: last ? stepText(t, last, last.screen) : null,
    emailPromised: setupWait.email && reader.owner,
    now: new Date(now),
  });
  const button = entryButton(state);
  const help = () => {
    if (state.kind !== "needsYou") return;
    actions.takeControl.mutate(state.handoff.id, {
      onSuccess: () => openComputer(agent.id),
      onError: (err) =>
        toast.show(
          (err as { status?: number }).status === 409 ? t("browser.card.busy") : t("browser.card.openFailed"),
          "error",
        ),
    });
  };
  const marked = state.kind === "held" || state.kind === "problem" || state.kind === "needsOther";
  const status = (
    // Its icon on the first line's capitals when the words wrap; a request for this person in the warning's ink.
    <span
      className={marked ? "cmp-entry__line ac-iconline" : "cmp-entry__line"}
      data-tone={state.kind === "needsYou" ? "warn" : undefined}
    >
      {state.kind === "held" && <Icon name="pause" size={14} />}
      {state.kind === "problem" && <Icon name="alert" size={14} />}
      {state.kind === "needsOther" && <Icon name="clock" size={14} />}
      <span>{line}</span>
    </span>
  );
  return (
    <>
      <SettingRow id="agent-computer" title={t("agentPage.ficha.computer")} status={status}>
        {/* Plated as Abrir: one row's action among the card's rows, never the card's main one; its line says it waits. */}
        {button === "help" ? (
          <Button size="sm" loading={actions.takeControl.isPending} onClick={help}>
            {t("agentComputer.help")}
          </Button>
        ) : opens ? (
          <Button
            size="sm"
            icon="computer"
            aria-label={t("agentComputer.openOf", g)}
            onClick={() => openComputer(agent.id)}
          >
            {t("agentComputer.open")}
          </Button>
        ) : null}
      </SettingRow>
      {/* What it keeps running there (ADR 0176), for the same people. */}
      <KeptRunningRow agentId={agent.id} />
    </>
  );
}
