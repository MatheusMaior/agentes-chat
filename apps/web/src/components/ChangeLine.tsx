import type { Proposal } from "@agenteschat/client";
import { useDecideProposals } from "@agenteschat/client";
import { boldRuns } from "@agenteschat/client/lib/actions";
import { lowerFirst, upperFirst } from "@agenteschat/client/lib/format";
import {
  addedWords,
  type ChangeState,
  changeAskWhat,
  changeSentence,
  changeState,
  proposalSections,
  proposalTarget,
  proposerOf,
  removalOf,
  reviewWords,
} from "@agenteschat/client/lib/proposals";
import { Button, cx, diffLines } from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { proposalOutcome, SettingChange } from "@/components/ChatCards";
import { useDirectory } from "@/hooks/useDirectory";
import { inlineWords } from "@/lib/markdown";
import { useOrg } from "./org-context";
import { ProseDiff } from "./ProseDiff";
import { RequestCard, RequestMore, useWaitsOnViewer } from "./RequestCard";
import { useRequestDock } from "./RequestDock";
import "./change-in-chat.css";

/*
 * A change an agent made or proposed in a conversation (ADR 0092 §5, ADR 0219): one of its bubbles, in its words, in
 * every state, whether a card brought it or its receipt did (`AgentActionReceipts`). Its sentence ("Fixed the skill
 * <b>reports</b>", "Proposed changing the role of <b>Ada</b>", "Should I change the apps of <b>Ada</b>?"), what changes
 * under it (the new words, two lines at most, the new role or the apps), then one quiet line: the one button when the
 * viewer may make it, how it stands, "See the change" and Undo. While it waits for the viewer's click it is a request
 * like any other: the bar over the composer says so once it scrolls away, and where requests dock over the composer
 * (`chatPrefs.dockRequests`) it docks there, a stub in its place, back here once made.
 */

const hasText = (p: Proposal) =>
  p.target.type === "agent_instructions" || p.target.type === "org_context" || p.target.type === "skill";

const Change = ({ p, label }: { p: Proposal; label: string }) => (
  <ProseDiff label={label} lines={diffLines(p.before.split("\n"), p.after.split("\n"))} />
);

/** A change's rows in a conversation: one bubble for those already settled, one question for those the viewer may make. */
export function ChangeInChat({ rows }: { rows: Proposal[] }) {
  const ask = rows.filter((p) => p.applicable);
  const rest = rows.filter((p) => !p.applicable);
  return (
    <div className="ag-chgs">
      {rest.length > 0 && <ChangeBubble rows={rest} />}
      {ask.length > 0 && <ChangeBubble rows={ask} />}
    </div>
  );
}

/**
 * How one row stands, in words, or null when its sentence says it all (made, or the viewer's to make): "Reviewing…",
 * "Waiting for an admin", "Left out: <the review's why>", "Stale: the text changed first", "Undone by you".
 */
function stateWords(t: TFunction, locale: string, p: Proposal, state: ChangeState, meId: string): string | null {
  if (state === "made" || state === "ask") return null;
  if (state === "stale") return t(hasText(p) ? "proposals.line.stale" : "proposals.line.staleAgent");
  const why = state === "leftOut" ? reviewWords(t, p) : null;
  return why
    ? t("proposals.line.leftOut", { why: lowerFirst(why, p.reviewLocale ?? locale) })
    : proposalOutcome(t, p, meId);
}

function ChangeBubble({ rows }: { rows: Proposal[] }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const decide = useDecideProposals(org.id);
  const undo = useDecideProposals(org.id);
  const dock = useRequestDock();
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const agentName = (id: string) => dir.anyAgent(id)?.name ?? t("channel.unknownAgent");
  const first = rows[0] as Proposal;
  const states = rows.map(changeState);
  const asking = states.every((s) => s === "ask");
  const made = states.every((s) => s === "made" || s === "undone");
  const sentence = changeSentence(t, i18n.language, rows, agentName, asking ? "ask" : made ? "made" : "proposed");
  const runs = boldRuns(sentence);
  const said = runs.map((r) => r.text).join("");
  const deleting = asking && removalOf(rows) === "delete";
  const texts = proposalSections(rows).flatMap((g) => (g.kind === "text" ? [g] : []));
  const words = addedWords(texts[0]?.lines);
  const settings = rows.filter((p) => !hasText(p));
  const stands = rows.map((p, i) => stateWords(t, i18n.language, p, states[i] as ChangeState, me.user.id));
  // A line per row when they ended apart, or when each changes a setting of its own.
  const each = rows.length > 1 && (stands.some((w) => w !== stands[0]) || (settings.length > 0 && !deleting));
  // On its own line a made row says who made it.
  const rowSaid = rows.map((p, i) => stands[i] ?? (states[i] === "made" ? proposalOutcome(t, p, me.user.id) : null));
  const undoable = rows.filter((p) => p.undoable);
  const kinds = new Set(rows.map((p) => p.target.type)).size;
  const rowName = (p: Proposal) =>
    kinds > 1
      ? upperFirst(proposalTarget(t, p, agentName, org), i18n.language)
      : p.target.type === "skill"
        ? p.target.name
        : agentName(p.agentId);
  // What waits for the viewer here, as the bar and a docked stub say it: what it changes ("Configurações da Ada").
  const what = changeAskWhat(t, i18n.language, rows, agentName, org);
  const proposer = dir.anyAgent(proposerOf(first));
  const docks = asking && dock !== null;
  // Waiting for the viewer in the conversation (the docked request registers itself).
  useWaitsOnViewer(
    root,
    asking && !docks ? { id: first.id, kind: "proposal", agentId: proposer?.id ?? "", runId: null, what } : null,
  );
  const sentenceRuns = runs.map((r, i) =>
    r.bold ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: a sentence's runs never move
      <b key={i}>{r.text}</b>
    ) : (
      r.text
    ),
  );
  // What changes, under the sentence: the new words, the agents each on a line, or the settings' values.
  const changes = (
    <>
      {words && <p className={cx("ag-chg__words", words.gone && "is-gone")}>{inlineWords(words.text)}</p>}
      {deleting && <p className="ag-chg__words">{t("rightHand.remove.deleteHelp")}</p>}
      {!each && !deleting && settings.length > 0 && (
        <div className="ag-chg__set">
          {settings.map((p) => (
            <SettingChange key={p.id} p={p} />
          ))}
        </div>
      )}
      {each && (
        <ul className="ag-chg__rows">
          {rows.map((p, i) => (
            <li key={p.id} className={cx("ag-chg__row", `is-${states[i]}`)}>
              <span className="ag-chg__row-line">
                <b>{rowName(p)}</b>
                {rowSaid[i] && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="ag-chg__row-state">{rowSaid[i]}</span>
                  </>
                )}
                {p.undoable && <span aria-hidden="true">·</span>}
                {p.undoable && (
                  <Button
                    variant="link"
                    className="ag-chg__undo"
                    loading={undo.isPending && undo.variables?.undo?.[0] === p.id}
                    disabled={undo.isPending}
                    onClick={() => undo.mutate({ undo: [p.id] })}
                  >
                    {t("proposals.undo")}
                  </Button>
                )}
              </span>
              {!hasText(p) && !deleting && <SettingChange p={p} />}
            </li>
          ))}
        </ul>
      )}
    </>
  );
  const seeChange = texts.length > 0 && (
    <RequestMore open={open} onClick={() => setOpen(!open)}>
      {t("ask.seeChange")}
    </RequestMore>
  );
  const diff = open && (
    <div className="ag-chg__diff">
      {texts.map((g) => {
        const p = g.rows[0] as Proposal;
        return <Change key={p.id} p={p} label={t("proposals.changeLabel")} />;
      })}
    </div>
  );
  // The agent asking a person, as every request: its one button the kit's own, the bubble's one strong button, and
  // "Not now" beside it, so a change nobody wants never stays waiting on them.
  const make = asking && (
    <>
      <Button
        size="sm"
        variant="primary"
        loading={decide.isPending && Boolean(decide.variables?.accept)}
        disabled={decide.isPending}
        onClick={() => decide.mutate({ accept: rows.map((p) => p.id) })}
      >
        {t(deleting ? "rightHand.remove.deleteNow" : "proposals.makeChange")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        loading={decide.isPending && Boolean(decide.variables?.refuse)}
        disabled={decide.isPending}
        onClick={() => decide.mutate({ refuse: rows.map((p) => p.id) })}
      >
        {t("rightHand.card.dismiss")}
      </Button>
    </>
  );
  if (docks)
    return (
      <RequestCard
        id={first.id}
        kind="proposal"
        agent={proposer}
        label={said}
        mine
        lead={sentenceRuns}
        body={
          <div className="ag-chg__what">
            {changes}
            {seeChange}
            {diff}
          </div>
        }
        actions={make || undefined}
        what={what}
        locked={decide.isPending}
      />
    );
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset
    <div
      ref={root}
      className={cx("ag-chg ac-msgcard", states.every((s) => s === "undone") && "is-undone")}
      role="group"
      aria-label={said}
      data-ask-id={asking ? first.id : undefined}
      data-ask-kind={asking ? "proposal" : undefined}
      data-ask-mine={asking ? "" : undefined}
    >
      <p className="ag-chg__sentence">{sentenceRuns}</p>
      {changes}
      <div className="ag-chg__foot ac-acts">
        {make}
        {!each && stands[0] && <span className="ag-chg__state">{stands[0]}</span>}
        {seeChange}
        {!each && undoable.length > 0 && (
          <Button
            variant="link"
            className="ag-chg__undo"
            loading={undo.isPending}
            onClick={() => undo.mutate({ undo: undoable.map((p) => p.id) })}
          >
            {t("proposals.undo")}
          </Button>
        )}
      </div>
      {diff}
    </div>
  );
}
