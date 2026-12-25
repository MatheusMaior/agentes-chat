import type { AgentQuestion, MemoryUpdate, Proposal, SecretRequest, SecretToVaultInput } from "@agenteschat/client";
import {
  useApplyProposal,
  useCardProposals,
  useModelLabel,
  useSavedForSecret,
  useSaveSecretToVault,
  useUndoProposal,
} from "@agenteschat/client";
import { questionWaitsOn } from "@agenteschat/client/lib/agent-questions";
import { formatTime, whenAt } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { MAX_MESSAGE_LENGTH } from "@agenteschat/client/lib/message-length";
import { messagePath } from "@agenteschat/client/lib/message-links";
import { accessLines, appLabel, cardProposalIds, settingLineText } from "@agenteschat/client/lib/proposals";
import { sealSecret, secretAad } from "@agenteschat/client/lib/secret-box";
import {
  asksUsername,
  CODE_DIGITS,
  codeSendable,
  latestSecret,
  secretClosedBy,
  secretLabel,
  secretRefusalKey,
  secretValueProblem,
} from "@agenteschat/client/lib/secret-requests";
import { secretAsksAgain, secretEndedAt, secretOutcome } from "@agenteschat/client/lib/secret-words";
import { Button, Chip, CodeInput, Icon, Input, overLimit, Textarea } from "@agenteschat/ui";
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useDirectory } from "@/hooks/useDirectory";
import { useTextLimit } from "@/hooks/useTextLimit";
import { TYPED_VALUES } from "@/i18n";
import { Trans } from "@/i18n/Trans";
import { inlineWords } from "@/lib/markdown";
import { inPlaceClick } from "@/lib/navigate";
import { useToast } from "@/lib/toast";
import { useLive, useLiveStore } from "@/realtime/context";
import { useOpenAgentPanel } from "./agent-panel-context";
import { SiteIcon } from "./browser/SiteIcon";
import { ChangeInChat } from "./ChangeLine";
import { useOrg } from "./org-context";
import { AnswerWords, type RequestAnswer, RequestCard, RequestChoices, showRequest, useExpired } from "./RequestCard";
import { SecretInput } from "./SecretInput";
import { AskSecretAgain } from "./SecretItemsCard";
import { savesToVault, VaultSaveLine, vaultSaveInput } from "./vault/VaultSave";
import "./proposals.css";

/** How long a failed "Save to the Vault" keeps the typed value for Retry (ADR 0144), at most. */
const VAULT_RETRY_MS = 2 * 60_000;

/** The host of a site the request names (`https://host`), or null. */
const hostOf = (site: string | null | undefined) => {
  if (!site) return null;
  try {
    return new URL(site).host || null;
  } catch {
    return null;
  }
};

/**
 * "Memória atualizada" in the chat (`memory.updated`): what the agent
 * remembered, forgot or updated because a person asked, a link to what it
 * knows (its page's Memória tab in the panel beside the conversation), and "Desfazer"
 * (`POST …/memories/{id}/revert`) for who may still undo it. A proposed change shows the proposal inline instead.
 */
export function MemoryChangeCard({ update, agentId }: { update: MemoryUpdate; agentId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const openPanel = useOpenAgentPanel();
  if (update.action === "proposed") {
    const ids = cardProposalIds(update);
    if (ids.length > 1) return <ProposalGroup proposalIds={ids} />;
    return ids[0] ? <InlineProposal proposalId={ids[0]} /> : null;
  }
  const name = dir.anyAgent(agentId)?.name ?? t("channel.unknownAgent");
  const g = agentGrammar(name);

  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset
    <div
      className="ac-approval ac-approval--done ac-memory-card"
      role="group"
      aria-label={t("memoryCard.group", { name })}
    >
      <div className="ac-approval__head ac-tailrow">
        <span className="ac-approval__who">
          <b>{t(`memoryCard.${update.action}`, { name })}</b>
        </span>
        <Chip icon="check" className="ac-tail">
          {t("memoryCard.chip")}
        </Chip>
      </div>
      <p className={update.action === "forgot" ? "ac-approval__title struck" : "ac-approval__title"}>{update.text}</p>
      {update.action === "updated" && update.previousText && (
        <p className="small muted" style={{ margin: 0 }}>
          {t("memoryCard.was", { text: update.previousText })}
        </p>
      )}
      {/* The memory itself, where it is fixed or forgotten. */}
      <div className="ac-approval__actions ac-acts">
        <Button asChild variant="ghost" size="sm">
          <Link
            to="/org/$orgId/agents/$agentId/memory"
            params={{ orgId: org.id, agentId }}
            search={{ item: update.itemId }}
            onClick={openPanel ? (e) => inPlaceClick(e, () => openPanel(agentId, "memory", update.itemId)) : undefined}
          >
            {t("memoryCard.open", g)}
          </Link>
        </Button>
      </div>
    </div>
  );
}

/** What a role or access proposal changes: "Função: Dev → Revisora", or a chip per app turned on or off. */
export function SettingChange({ p }: { p: Proposal }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const modelLabel = useModelLabel();
  if (p.target.type === "agent_role")
    return <span className="proposal-change">{t("proposals.roleLine", { from: p.before, to: p.after })}</span>;
  // The right hand's settings (ADR 0137): "Modelo: Haiku → Sonnet", a line each.
  if (p.target.type === "agent_settings")
    return (
      <span className="proposal-change">
        {(p.settings ?? [])
          .map((l) => {
            const line = settingLineText(t, i18n.language, l, {
              model: (id) => modelLabel(id) ?? id,
              person: (id) => dir.memberById.get(id)?.name,
              channel: () => undefined,
              role: dir.roleName,
            });
            return `${line.field}: ${line.from} → ${line.to}`;
          })
          .join(" · ")}
      </span>
    );
  return (
    <span className="proposal-change proposal-change--apps">
      {accessLines(p.access).map((l) => (
        <Chip key={l.id} icon={l.on ? "plus" : "dash"}>
          {t(l.on ? "proposals.accessOn" : "proposals.accessOff", { app: appLabel(t, l) })}
        </Chip>
      ))}
    </span>
  );
}

export const isText = (p: Proposal) => p.target.type === "agent_instructions" || p.target.type === "org_context";

/** Still being weighed by the agent's review (ADR 0219): nothing is applied yet, for a few seconds. */
export const isReviewing = (p: Pick<Proposal, "status" | "stale">) => p.status === "pending" && !p.stale;

/**
 * How a proposal ended, in words (ADR 0219): the agent's review applied it ("Applied by Ada", or automatically for a
 * workspace-wide lesson no agent holds) or left it out, someone put it back, or a person decided it. While the review
 * weighs it, "Reviewing…"; sent to who can make it, that it waits for them.
 */
export function proposalOutcome(t: TFunction, p: Proposal, meId: string): string {
  if (p.stale) return t("proposals.stale");
  if (p.status === "pending") return t(p.askedAt ? "proposals.waitingAdmin" : "proposals.reviewing");
  if (p.status === "undone") {
    if (!p.undoneBy) return t("rightHand.card.undone");
    return p.undoneBy.userId === meId ? t("proposals.undoneByYou") : t("proposals.undoneBy", { name: p.undoneBy.name });
  }
  const agent = p.decidedByAgent ? p.decidedByAgent.name || t("channel.unknownAgent") : null;
  if (p.reviewed) {
    if (p.status === "accepted")
      return agent ? t("proposals.appliedByAgent", agentGrammar(agent)) : t("proposals.appliedAuto");
    return agent ? t("proposals.leftOutBy", agentGrammar(agent)) : t("proposals.leftOut");
  }
  const by = p.decidedBy;
  if (!by) return t(p.status === "accepted" ? "proposals.accepted" : "proposals.refused");
  const mine = by.userId === meId;
  if (p.status === "accepted")
    return mine ? t("rightHand.card.appliedByYou") : t("rightHand.card.appliedBy", { name: by.name });
  return mine ? t("rightHand.card.declinedByYou") : t("rightHand.card.declinedBy", { name: by.name });
}

/** A card's rows in one line: how they ended when they all read the same, else how many were applied. */
export function proposalsOutcome(t: TFunction, rows: Proposal[], meId: string): string {
  const words = [...new Set(rows.map((p) => proposalOutcome(t, p, meId)))];
  if (words.length === 1 && words[0]) return words[0];
  const done = rows.filter((p) => p.status === "accepted" && !p.stale).length;
  return t("proposals.appliedSome", { done, total: rows.length });
}

/** When it ended: put back, else decided. */
export const proposalEndedAt = (p: Pick<Proposal, "undoneAt" | "decidedAt">) => p.undoneAt ?? p.decidedAt;

/**
 * The one action on a decided change, for whoever may make it: "Undo" on one that was applied (ADR 0219), put back as
 * them; "Make the change" on one not made yet, made as them. The row then reads undone or applied by them. A
 * failure (it changed since) is the app's toast in their words. Nothing when neither applies.
 */
export function ProposalAction({
  p,
  variant = "ghost",
  className,
}: {
  p: Proposal;
  variant?: "ghost" | "link";
  className?: string;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const undo = useUndoProposal(org.id);
  const apply = useApplyProposal(org.id);
  const act = p.undoable ? undo : p.applicable ? apply : null;
  if (!act) return null;
  return (
    <Button
      size="sm"
      variant={variant}
      className={className}
      loading={act.isPending}
      disabled={undo.isPending || apply.isPending}
      onClick={() => act.mutate(p.id)}
    >
      {t(p.undoable ? "proposals.undo" : "proposals.makeChange")}
    </Button>
  );
}

/**
 * A change an agent proposed in the chat (`message.meta.proposalId`, or a card of one), and how it stands: nobody
 * decides it here (ADR 0219). It is the agent's bubble of a change (`ChangeInChat`) in every state.
 */
export function InlineProposal({ proposalId }: { proposalId: string }) {
  const { org } = useOrg();
  const rows = useCardProposals(org.id, [proposalId]);
  return rows.length > 0 ? <ChangeInChat rows={rows} /> : null;
}

/** One change proposed for several agents (or several changes for one): the same bubble, each change said once. */
export function ProposalGroup({ proposalIds }: { proposalIds: string[] }) {
  const { org } = useOrg();
  const rows = useCardProposals(org.id, proposalIds);
  return rows.length > 0 ? <ChangeInChat rows={rows} /> : null;
}

/**
 * An agent's question (`meta.question`): one asked in words (`ask_user`, with the agent's `why` from `meta.why`), or
 * one for the person's location (`ask_location`, `kind: "location"`).
 */
export function QuestionCard({ question, asker, why }: { question: AgentQuestion; asker?: string; why?: string }) {
  return question.kind === "location" ? (
    <LocationCard question={question} asker={asker} />
  ) : (
    <WordsQuestionCard question={question} asker={asker} why={why} />
  );
}

/**
 * An agent's question (`ask_user`): neutral card in the thread with the
 * choices as a list, one a line with its number key, and "Outra resposta" (or
 * "Responder" without choices) opening a field in the card. The field answers this question wherever the card shows (a thread
 * in the panel, a consultation, a channel whose composer posts elsewhere), so
 * it never depends on which composer is on screen. While it waits, the agent's `why` stands whole under the question:
 * what it found, or what it asks about, may be there alone.
 */
function WordsQuestionCard({ question, asker, why }: { question: AgentQuestion; asker?: string; why?: string }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const dir = useDirectory(org.id);
  const live = useLiveStore();
  const fresh = useLive((s) => s.questions[question.id]);
  const current = fresh?.status === "open" && question.status !== "open" ? question : (fresh ?? question);
  const [error, setError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const limit = useTextLimit(MAX_MESSAGE_LENGTH, "choices.tooLongFix");
  const tooLong = overLimit(text, limit);
  const reopen = useRef<HTMLButtonElement>(null);
  // Refused because it ended (someone answered, its run stopped): the card closes here, even if no event came.
  const [ended, setEnded] = useState(false);
  // `base`: the question as it was before this answer showed.
  const refused = (
    err: unknown,
    fallback: "question.failed" | "question.skipFailed",
    base: AgentQuestion = current,
  ) => {
    if ((err as { status?: number }).status !== 409) return setError(t(fallback));
    setText("");
    setEnded(true);
    live.answered({ ...base, status: "answered", answer: null, answeredByUserId: null });
  };
  // The card shows the answer (or the skip) at once; a refusal opens the question again, said on the card.
  const settle = (patch: Pick<AgentQuestion, "answer"> & Partial<AgentQuestion>) => {
    setError(null);
    const before = current;
    live.answered({
      ...current,
      ...patch,
      status: "answered",
      answeredByUserId: me.user.id,
      answeredAt: new Date().toISOString(),
    });
    return { before };
  };
  const answer = useMutation({
    mutationFn: (input: { choice: string } | { text: string }) => api.questions.answer(org.id, question.id, input),
    // Errors are explained on the card.
    meta: { silent: true },
    onMutate: (input) => settle({ answer: "choice" in input ? input.choice : input.text }),
    onSuccess: (res, input) =>
      live.answered({ ...res, answer: res.answer ?? ("choice" in input ? input.choice : input.text) }),
    onError: (err, _input, context) => {
      if (context) live.answered(context.before);
      refused(err, "question.failed", context?.before);
    },
  });
  const skip = useMutation({
    mutationFn: () => api.questions.dismiss(org.id, question.id),
    meta: { silent: true },
    onMutate: () => settle({ answer: null, dismissed: true }),
    onSuccess: (res) => live.answered(res),
    onError: (err, _input, context) => {
      if (context) live.answered(context.before);
      refused(err, "question.skipFailed", context?.before);
    },
  });
  const busy = answer.isPending || skip.isPending;
  const agent = dir.anyAgent(question.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const done = current.status === "answered";
  const who = current.answeredByUserId === me.user.id ? null : dir.memberById.get(current.answeredByUserId ?? "")?.name;
  // Answered, or closed with no answer (its run stopped, it expired): the same card, the question still its words,
  // and who answered what, and when, where the choices and the footer were.
  const answerText = current.answer ?? "";
  const how: RequestAnswer | undefined = done
    ? {
        done: current.answer !== null && !current.withdrawn && !current.dismissed,
        text: current.withdrawn ? (
          t("question.withdrawn", agentGrammar(name))
        ) : current.dismissed ? (
          who ? (
            t("question.dismissed", { name: who })
          ) : (
            t("question.dismissedByYou")
          )
        ) : current.answer === null ? (
          t(ended ? "question.alreadyAnswered" : "question.closed")
        ) : who ? (
          <Trans
            i18nKey="question.answered"
            values={{ name: who, answer: answerText }}
            components={{ b: <AnswerWords text={answerText} /> }}
            {...TYPED_VALUES}
          />
        ) : (
          <Trans
            i18nKey="question.answeredByYou"
            values={{ answer: answerText }}
            components={{ b: <AnswerWords text={answerText} /> }}
            {...TYPED_VALUES}
          />
        ),
        time: current.answeredAt ? whenAt(t, i18n.language, current.answeredAt) : undefined,
      }
    : undefined;
  // Open: a request card, the choices a list in its body, each with its number key, and "Outra resposta" the list's
  // last line, opening a field to write one. For someone else, it says who it waits for and nothing else.
  const mine = !done && questionWaitsOn(current, me.user.id);
  const choices = current.choices ?? [];
  const send = () => {
    if (text.trim() && !tooLong && !busy) answer.mutate({ text: text.trim() });
  };
  const pick = (choice: string | undefined) => {
    if (choice !== undefined && !busy) answer.mutate({ choice });
  };
  const picking = (choice: string) =>
    answer.isPending && "choice" in answer.variables && answer.variables.choice === choice;
  const errorLine = error ? (
    <p className="rq__error" role="alert">
      {error}
    </p>
  ) : null;
  const reason = why?.trim() && !done ? <p className="rq__why rq__why--whole">{inlineWords(why, "rq-w")}</p> : null;
  const field = writing && (
    <div className="rq__field">
      <Textarea
        rows={2}
        autoGrow
        autoFocus
        value={text}
        limit={limit}
        placeholder={t("question.placeholder")}
        aria-label={t("question.placeholder")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
      />
    </div>
  );
  return (
    <RequestCard
      id={question.id}
      kind="question"
      agent={agent}
      asker={asker}
      runId={question.runId ?? null}
      label={t("question.group", { agent: name })}
      mine={mine}
      waitingFor={t("ask.waitingFor", {
        name: dir.memberById.get(current.requestedForUserId ?? "")?.name ?? t("channel.unknownPerson"),
      })}
      lead={current.text}
      answer={how}
      receipt={how?.text}
      body={
        reason || (mine && choices.length > 0) || (mine && field) || errorLine ? (
          <>
            {reason}
            {mine && choices.length > 0 && (
              <RequestChoices
                choices={choices.map((label) => ({ label, busy: picking(label) }))}
                onPick={(i) => pick(choices[i])}
                disabled={busy}
                other={
                  writing ? undefined : { label: t("ask.otherAnswer"), onClick: () => setWriting(true), ref: reopen }
                }
              />
            )}
            {mine && field}
            {errorLine}
          </>
        ) : undefined
      }
      actions={
        mine &&
        (writing ? (
          <>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={
                !text.trim() || tooLong || skip.isPending || (answer.isPending && !("text" in answer.variables))
              }
              loading={answer.isPending && "text" in answer.variables}
            >
              {t("channel.send")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setWriting(false);
                setText("");
                setError(null);
                // The button leaves with the field: focus goes back to the one that opened it.
                requestAnimationFrame(() => reopen.current?.focus());
              }}
            >
              {t("common.cancel")}
            </Button>
          </>
        ) : choices.length === 0 ? (
          <Button ref={reopen} variant="primary" size="sm" onClick={() => setWriting(true)}>
            {t("question.answer")}
          </Button>
        ) : undefined)
      }
      end={
        mine && (
          <Button variant="ghost" size="sm" disabled={busy} loading={skip.isPending} onClick={() => skip.mutate()}>
            {t("question.skip")}
          </Button>
        )
      }
      what={current.text}
      onSubmit={writing ? send : undefined}
      locked={busy}
    />
  );
}

/** How long the browser may look for the person's location, and how old a location it may give back. */
const LOCATION_TIMEOUT_MS = 15_000;
const LOCATION_MAX_AGE_MS = 60_000;
/** `GeolocationPositionError.PERMISSION_DENIED`. */
const LOCATION_DENIED = 1;

/** Why the browser gave no location: it is blocked for this site (or can't be asked here), or none came in time. */
type LocationProblem = "blocked" | "unavailable";

const locationError = (problem: LocationProblem) => Object.assign(new Error(problem), { locationProblem: problem });

/**
 * The person's location, asked of the browser once. Without a secure page or the browser's geolocation the person
 * can't allow it here, so that reads as blocked.
 */
function currentLocation(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (window.isSecureContext === false || !("geolocation" in navigator)) {
      reject(locationError("blocked"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      resolve,
      (err) => reject(locationError(err.code === LOCATION_DENIED ? "blocked" : "unavailable")),
      { enableHighAccuracy: true, timeout: LOCATION_TIMEOUT_MS, maximumAge: LOCATION_MAX_AGE_MS },
    );
  });
}

/**
 * An agent asks for the person's location (`ask_location`): a request card with the agent's words and, for the one
 * person asked, Share and Decline. Share asks the browser for the location once and sends it
 * (`questions.shareLocation`; the web names no address); Decline skips it (`questions.dismiss`). A browser that blocks
 * it or can't find it says so on the card, in one line. Shared, the card keeps the place when the person's device named
 * it; answered in words in the conversation, it says so. Anyone else reads who it waits for, with no buttons.
 */
function LocationCard({ question, asker }: { question: AgentQuestion; asker?: string }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const dir = useDirectory(org.id);
  const live = useLiveStore();
  const fresh = useLive((s) => s.questions[question.id]);
  const current = fresh?.status === "open" && question.status !== "open" ? question : (fresh ?? question);
  const [error, setError] = useState<string | null>(null);
  // Refused because it ended (shared on another device, its run stopped): the card closes here, even if no event came.
  const [ended, setEnded] = useState(false);
  // `base`: the question as it was before this decision showed.
  const refused = (
    err: unknown,
    fallback: "question.location.failed" | "question.location.declineFailed",
    base: AgentQuestion = current,
  ) => {
    if ((err as { status?: number }).status !== 409) return setError(t(fallback));
    setEnded(true);
    live.answered({ ...base, status: "answered", answer: null, answeredByUserId: null });
  };
  // Shown once the server has it: what the device found is never drawn as shared before it is.
  const share = useMutation({
    mutationFn: async () => {
      const { coords } = await currentLocation();
      return api.questions.shareLocation(org.id, question.id, {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy,
      });
    },
    // Errors are explained on the card.
    meta: { silent: true },
    onMutate: () => setError(null),
    onSuccess: (res) => live.answered(res),
    onError: (err) => {
      const problem = (err as { locationProblem?: LocationProblem }).locationProblem;
      if (problem === "blocked") return setError(t("question.location.blocked"));
      if (problem === "unavailable") return setError(t("question.location.unavailable"));
      refused(err, "question.location.failed");
    },
  });
  // Declined at once, as a question's Skip; a refusal opens it again, said on the card.
  const decline = useMutation({
    mutationFn: () => api.questions.dismiss(org.id, question.id),
    meta: { silent: true },
    onMutate: () => {
      setError(null);
      const before = current;
      live.answered({
        ...current,
        status: "answered",
        answer: null,
        dismissed: true,
        answeredByUserId: me.user.id,
        answeredAt: new Date().toISOString(),
      });
      return { before };
    },
    onSuccess: (res) => live.answered(res),
    onError: (err, _input, context) => {
      if (context) live.answered(context.before);
      refused(err, "question.location.declineFailed", context?.before);
    },
  });
  const busy = share.isPending || decline.isPending;
  const agent = dir.anyAgent(question.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const done = current.status === "answered";
  // Asked of this person (or of anyone in the conversation): the card says it asks them, and only they decide.
  const forMe = questionWaitsOn(current, me.user.id);
  const mine = !done && forMe;
  const by = current.answeredByUserId === me.user.id ? null : dir.memberById.get(current.answeredByUserId ?? "")?.name;
  const place = current.sharedLocation;
  const sharedWords = () =>
    [
      by ? t("question.location.sharedBy", { name: by }) : t("question.location.shared"),
      place?.approximate ? t("question.location.approximate") : null,
    ]
      .filter(Boolean)
      .join(" · ");
  // Decided: what was asked stays (the place, when the device named it), and how it ended where the buttons were.
  const outcome: Omit<RequestAnswer, "time"> = current.withdrawn
    ? { done: false, text: t("question.withdrawn", agentGrammar(name)) }
    : current.dismissed
      ? {
          done: false,
          refused: true,
          text: by ? t("question.location.declined", { name: by }) : t("question.location.declinedByYou"),
        }
      : place
        ? { done: true, text: sharedWords() }
        : ended
          ? { done: false, text: t("question.alreadyAnswered") }
          : { done: true, text: t("question.location.answeredInChat") };
  const how: RequestAnswer | undefined = done
    ? { ...outcome, time: current.answeredAt ? whenAt(t, i18n.language, current.answeredAt) : undefined }
    : undefined;
  return (
    <RequestCard
      id={question.id}
      kind="location"
      agent={agent}
      asker={asker}
      runId={question.runId ?? null}
      label={t("question.location.group", { agent: name })}
      mine={forMe}
      waitingFor={t("ask.waitingFor", {
        name: dir.memberById.get(current.requestedForUserId ?? "")?.name ?? t("channel.unknownPerson"),
      })}
      // The agent's words while it asks; decided, the place it was given, when its device named one.
      lead={done ? (place?.address ?? undefined) : current.text}
      answer={how}
      body={
        error ? (
          <p className="rq__error" role="alert">
            {error}
          </p>
        ) : undefined
      }
      actions={
        mine ? (
          <>
            <Button
              variant="primary"
              size="sm"
              loading={share.isPending}
              disabled={decline.isPending}
              onClick={() => share.mutate()}
            >
              {t("question.location.share")}
            </Button>
            <Button size="sm" loading={decline.isPending} disabled={share.isPending} onClick={() => decline.mutate()}>
              {t("question.location.decline")}
            </Button>
          </>
        ) : undefined
      }
      what={current.text}
      locked={busy}
    />
  );
}

/**
 * An agent asks for a secret for its computer (`request_secret`, ADR 0027).
 * Only the person asked sees the field; the value is sealed here, in the
 * browser, to the key the computer made, so it never reaches our server, the
 * chat or the agent. Everyone else sees who was asked.
 */
export function SecretCard({
  request,
  runId = null,
}: {
  request: SecretRequest;
  /** The run that asked (its message's). */
  runId?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const live = useLiveStore();
  const current = latestSecret(
    useLive((s) => s.secrets[request.id]),
    request,
  );
  const navigate = useNavigate();
  const [value, setValue] = useState("");
  const [username, setUsername] = useState("");
  const [error, setError] = useState<string | null>(null);
  // "Save to the Vault" (ADR 0144): a site's password or a variable, saved after it went to the computer.
  const [keep, setKeep] = useState(true);
  // How the save went: saved, failed (Retry while the value is kept), or dropped (failed, and the value is gone).
  const [vaultSave, setVaultSave] = useState<"saved" | "failed" | "dropped" | null>(null);
  const store = useSaveSecretToVault(org.id);
  // A save that failed keeps what it sent, for Retry, while the card is on screen and for two minutes at most. The
  // mutations themselves forget the typed value as soon as they end (`reset`, `gcTime: 0`).
  const retryable = useRef<SecretToVaultInput | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      retryable.current = null;
      clearTimeout(retryTimer.current);
    },
    [],
  );
  const codeDigits = current.codeDigits ?? null;
  const agent = dir.anyAgent(request.agentId);
  const agentName = agent?.name ?? t("channel.unknownAgent");
  const mine = current.requestedForUserId === me.user.id;
  const person = dir.memberById.get(current.requestedForUserId)?.name ?? t("channel.unknownPerson");
  // Past its deadline it closes as expired, even before the server's event says so.
  const expired = useExpired(current.status === "pending" ? current.expiresAt : null);
  const pending = current.status === "pending" && !expired;
  // It ended (an event, its deadline, a refusal): what was typed goes with the field.
  useEffect(() => {
    if (pending) return;
    setValue("");
    setUsername("");
  }, [pending]);
  const savable = mine && savesToVault(current);
  // What they already keep in the Vault for it: shared in one press, before any field (ADR 0144 §6).
  const { saved, loading: looking } = useSavedForSecret(org.id, current.id, savable && pending);
  const [another, setAnother] = useState(false);
  const typing = saved.length === 0 || another;
  const withUsername = asksUsername(current);
  // Refused: the computer can't take it now and the card goes on, or the request ended and the card says how.
  const failed = async (err: unknown) => {
    const away = secretRefusalKey(err);
    if (away) return setError(t(away, { agent: agentName, time: formatTime(i18n.language, current.expiresAt) }));
    if ((err as { status?: number }).status !== 409) return setError(t("secret.failed", { agent: agentName }));
    const fresh = await api.secrets.get(org.id, current.id).catch(() => null);
    const closed = secretClosedBy(err, current, fresh);
    if (closed) return live.secretAnswered(closed);
    if (fresh) live.secretAnswered(fresh);
    setError(t(fresh ? "secret.changed" : "secret.failed", { agent: agentName }));
  };
  // The newer card, when this conversation shows it; else where it is.
  const showNewer = async () => {
    const id = current.supersededBy;
    if (!id) return;
    if (document.querySelector(`[data-ask-id="${id}"]`)) return showRequest(document.body, id, true);
    const newer = await api.secrets.get(org.id, id).catch(() => null);
    if (newer?.messageId) {
      await navigate({ href: messagePath(org.id, { ...newer, id: newer.messageId }) });
    }
  };
  const forgetRetry = () => {
    retryable.current = null;
    clearTimeout(retryTimer.current);
  };
  // Delivered but not saved: the value went where it was asked, so the toast says only the Vault failed, and retries.
  function saveToVault(input: SecretToVaultInput) {
    store.mutate(
      { ...input, requestId: current.id },
      {
        onSuccess: () => {
          forgetRetry();
          setVaultSave("saved");
        },
        onError: () => {
          if (!retryable.current) {
            retryable.current = input;
            retryTimer.current = setTimeout(() => {
              forgetRetry();
              setVaultSave((v) => (v === "failed" ? "dropped" : v));
            }, VAULT_RETRY_MS);
          }
          setVaultSave("failed");
          toast.show(t("vault.card.notSaved"), "warning", { label: t("common.retry"), run: retrySave });
        },
        onSettled: () => store.reset(),
      },
    );
  }
  function retrySave() {
    if (retryable.current) saveToVault(retryable.current);
  }
  const deliver = useMutation({
    meta: { silent: true },
    gcTime: 0,
    mutationFn: async ({ text, user }: { text: string; user: string; keep: boolean }) => {
      if (!current.publicKey) throw Object.assign(new Error("closed"), { status: 409 });
      const aad = secretAad({ requestId: current.id, orgId: org.id, name: current.name, target: current.target });
      const box = await sealSecret(current.publicKey, text, aad);
      return user ? api.secrets.deliver(org.id, current.id, box, user) : api.secrets.deliver(org.id, current.id, box);
    },
    onMutate: () => setError(null),
    onSuccess: (res, { text, keep }) => {
      setValue("");
      live.secretAnswered(res);
      if (keep) saveToVault(vaultSaveInput(current, text));
    },
    onError: failed,
  });
  const share = useMutation({
    meta: { silent: true },
    mutationFn: async (itemId: string) => {
      if (!api.secrets.share) throw new Error("This server has no Vault");
      return api.secrets.share(org.id, current.id, itemId);
    },
    onMutate: () => setError(null),
    onSuccess: (res) => live.secretAnswered(res),
    onError: failed,
  });
  const decline = useMutation({
    meta: { silent: true },
    mutationFn: () => api.secrets.decline(org.id, current.id),
    onMutate: () => setError(null),
    onSuccess: (res) => live.secretAnswered(res),
    onError: failed,
  });
  const busy = deliver.isPending || share.isPending || decline.isPending;
  const submit = () => {
    if (!typing || looking) return;
    const problem = secretValueProblem(value);
    if (problem) return setError(t(problem));
    if (codeDigits && !codeSendable(value)) return setError(t("vault.card.codeShort", { count: codeDigits }));
    // Sent (or refused): the typed value leaves the mutation at once.
    const user = withUsername ? username.trim() : "";
    deliver.mutate({ text: value, user, keep: savable && keep }, { onSettled: () => deliver.reset() });
  };
  const label = secretLabel(t, current, agentName);
  // A request card; only the person asked gets the field (the whole card is its form). Closed, the same card: how it
  // ended and when where the field and the buttons were, never its value.
  const ended = secretEndedAt(current);
  const how: RequestAnswer | undefined = pending
    ? undefined
    : {
        done: current.status === "delivered",
        refused: current.status === "declined",
        text: (
          <>
            {secretOutcome(t, current, mine, person, agentName)}
            {vaultSave === "saved" && ` · ${t("vault.card.saved")}`}
          </>
        ),
        time: ended ? whenAt(t, i18n.language, ended) : undefined,
        action: current.supersededBy ? (
          <Button size="sm" variant="ghost" onClick={() => void showNewer()}>
            {t("secret.seeNewer")}
          </Button>
        ) : secretAsksAgain(current, mine) ? (
          <AskSecretAgain request={current} title={label} />
        ) : undefined,
      };
  const host = hostOf(current.site);
  return (
    <>
      <RequestCard
        id={current.id}
        kind="secret"
        agent={agent}
        runId={runId}
        label={t("secret.group", { agent: agentName })}
        mine={mine}
        waitingFor={t("ask.waitingFor", { name: person })}
        answer={how}
        // The agent's words while it's asked; closed, the card keeps what it was and how it ended.
        lead={pending ? current.purpose : undefined}
        // What it is, and where it's typed only when that's a place the person knows (a site, a file): nothing about
        // how it travels or that it's encrypted (ADR 0273).
        // The site's mark at the text's size before where it's typed; no icon beside the title.
        heading={{
          mark: host ? <SiteIcon host={host} /> : undefined,
          title: label,
          where:
            [
              host,
              current.target.kind === "file" ? current.target.path : null,
              current.username ? t("secret.accountShort", { username: current.username }) : null,
            ]
              .filter(Boolean)
              .join(" · ") || undefined,
        }}
        body={
          mine && pending ? (
            <>
              {saved.length > 0 && (
                <>
                  <p className="rq__note">{t("vault.card.already", { agent: agentName })}</p>
                  <RequestChoices
                    choices={saved.map((s) => ({
                      id: s.id,
                      label: s.username || s.title,
                      description: s.username && s.title !== host ? s.title : undefined,
                      busy: share.isPending && share.variables === s.id,
                    }))}
                    onPick={(i) => saved[i] && share.mutate(saved[i].id)}
                    disabled={busy}
                    other={another ? undefined : { label: t("vault.card.another"), onClick: () => setAnother(true) }}
                  />
                </>
              )}
              {typing && (
                <div className="rq__field">
                  {withUsername && (
                    <Input
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={username}
                      maxLength={200}
                      placeholder={t("vault.field.usernamePlaceholder")}
                      aria-label={t("vault.field.usernamePlaceholder")}
                      disabled={looking}
                      onChange={(e) => setUsername(e.target.value)}
                      data-1p-ignore
                    />
                  )}
                  {codeDigits ? (
                    // A verification code (ADR 0144): one box per digit, typed by the agent's browser, never saved.
                    <CodeInput
                      length={codeDigits}
                      max={CODE_DIGITS.max}
                      value={value}
                      onChange={setValue}
                      label={label}
                      boxLabel={(n, total) => t("vault.card.codeBox", { n, total })}
                      invalid={Boolean(error)}
                      disabled={deliver.isPending}
                    />
                  ) : (
                    <SecretInput
                      value={value}
                      placeholder={t(withUsername ? "vault.field.password" : "secret.placeholder")}
                      aria-label={label}
                      invalid={Boolean(error)}
                      disabled={looking}
                      onValue={setValue}
                      data-1p-ignore
                      lines={current.target.kind === "file"}
                    />
                  )}
                </div>
              )}
              {error && (
                <p className="rq__error" role="alert">
                  {error}
                </p>
              )}
              {savable && typing && (
                <VaultSaveLine request={current} checked={keep} onCheckedChange={setKeep} disabled={busy || looking} />
              )}
            </>
          ) : undefined
        }
        actions={
          mine && pending ? (
            <>
              {typing && (
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={deliver.isPending}
                  disabled={decline.isPending || share.isPending || looking}
                >
                  {t("secret.send")}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                loading={decline.isPending}
                disabled={deliver.isPending || share.isPending}
                onClick={() => decline.mutate()}
              >
                {t("secret.decline")}
              </Button>
            </>
          ) : undefined
        }
        what={label}
        onSubmit={mine && pending ? submit : undefined}
        locked={busy}
      />
      {(vaultSave === "failed" || vaultSave === "dropped") && (
        <div className="vlt-save__failed">
          <p className="rq__note ac-iconline">
            <Icon name="alert" size={14} />
            <span>{t("vault.card.notSaved")}</span>
          </p>
          {vaultSave === "failed" && (
            <Button size="sm" variant="ghost" loading={store.isPending} onClick={retrySave}>
              {t("common.retry")}
            </Button>
          )}
        </div>
      )}
      {!pending && error && (
        <p className="rq__error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
