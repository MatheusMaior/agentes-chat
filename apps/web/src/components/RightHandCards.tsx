import type {
  AgentAction,
  AppNotification,
  CardDelegate,
  Message,
  Proposal,
  WorkspaceActionCard,
} from "@agenteschat/client";
import {
  CardVia,
  useActionCard,
  useAgentProposal,
  useAskedMeansApproved,
  useAuthConfig,
  useCardProposals,
  useChangeRole,
  useChannels,
  useDecideActionCard,
  useDecideProposals,
  useLinksShown,
  useMembers,
  useModelLabel,
  useRoles,
  useSendDm,
  useSetMemberRoles,
} from "@agenteschat/client";
import {
  actionCardApplyKey,
  actionCardDestroys,
  actionCardDetail,
  actionCardKey,
  actionCardMark,
  actionCardSaysDone,
  actionCardWords,
  type MemberChangeRow,
  type MemberChangesCard,
  mayApplyCard,
  memberRowDone,
  memberRowNeeds,
  memberRowsBlocked,
  memberRowText,
  type OpenPageCard,
  openPageWords,
  type RuleChoiceCard,
  rolesAfter,
  ruleChoiceDecision,
  ruleChoicePicked,
  ruleChoiceQuestion,
  type SettingsProposalCard,
} from "@agenteschat/client/lib/action-cards";
import { APP_PAGES, appPagePath } from "@agenteschat/client/lib/app-pages";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatTime, joinNames } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { can } from "@agenteschat/client/lib/permissions";
import { settingsSectionNameKey } from "@agenteschat/client/lib/personal-view";
import { changeView, proposalWhy, removalOf, reviewWords, settingLineText } from "@agenteschat/client/lib/proposals";
import { Button, Icon, RoleMark } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentProposalCardView } from "@/components/ActionCard";
import { ActorWho, AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { ChangeInChat } from "@/components/ChangeLine";
import {
  isReviewing,
  ProposalAction,
  proposalEndedAt,
  proposalOutcome,
  proposalsOutcome,
} from "@/components/ChatCards";
import { useOrg } from "@/components/org-context";
import { RemoveMemberDialog } from "@/components/RemoveMember";
import { type RequestAnswer, RequestCard, RequestNote } from "@/components/RequestCard";
import { DelegateNote, DelegateUndo, useDelegateLine } from "@/components/RightHandDelegate";
import { useDirectory } from "@/hooks/useDirectory";
import { Trans } from "@/i18n/Trans";
import { inlineWords } from "@/lib/markdown";
import { useToast } from "@/lib/toast";
import { SETTINGS_SECTIONS } from "@/pages/settings-sections";
import "./proposals.css";

/**
 * The right hand's card of a teammate's settings (ADR 0137): a request per row (one agent, one decider), each applied
 * as whoever clicks.
 */
export function SettingsProposalCardView({ card }: { card: SettingsProposalCard }) {
  const { org } = useOrg();
  const rows = useCardProposals(org.id, card.proposalIds);
  if (!card.delegate && changeView(rows) !== "card") return <ChangeInChat rows={rows} />;
  const removal = removalOf(rows);
  if (removal) return <RemovalCard rows={rows} removal={removal} />;
  return (
    <>
      {rows.map((p, i) => (
        <SettingsRow key={p.id} p={p} delegate={card.delegate} first={i === 0} />
      ))}
    </>
  );
}

/**
 * The right hand's card of a rule for every agent, or of agents' instructions that disagree (with what each
 * agent's say): a question with a button per choice for the person it is for, nothing
 * applied before they pick. Picked, how it ended and Undo while what it applied can go back.
 */
export function RuleChoiceCardView({ message, card }: { message: Message; card: RuleChoiceCard }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const rows = useCardProposals(org.id, card.proposalIds);
  const decide = useDecideProposals(org.id);
  if (rows.length < card.proposalIds.length) return null;
  const nameOf = (id: string) => dir.anyAgent(id)?.name ?? t("channel.unknownAgent");
  const names = (ids: string[]) => joinNames(ids.map(nameOf), t);
  const wordsOf = (c: RuleChoiceCard["choices"][number]) =>
    c.key === "all"
      ? t("rightHand.rules.applyAll")
      : c.key === "just"
        ? t("rightHand.rules.justAgent", { agent: names(c.agentIds) })
        : c.label;
  const conflict = card.choices.some((c) => c.key === "line");
  const label = t(conflict ? "rightHand.rules.conflictTitle" : "rightHand.rules.spreadTitle");
  const failed = (e: unknown) => toast.show(errorText(t, e), "error");
  const pending = rows.some((p) => p.status === "pending");
  const picked = card.choices[ruleChoicePicked(card, rows)];

  let answer: RequestAnswer | undefined;
  if (!pending) {
    const applied = rows.filter((p) => picked?.accept.includes(p.id));
    const undone = applied.length > 0 && applied.every((p) => p.status === "undone");
    const outcome = !picked
      ? t("proposals.stale")
      : picked.key === "all"
        ? t("rightHand.rules.appliedAll")
        : picked.key === "just"
          ? t("rightHand.rules.keptFor", { agent: names(picked.agentIds) })
          : t("rightHand.rules.picked", { label: picked.label });
    const at = rows.map(proposalEndedAt).filter(Boolean).sort().at(-1);
    const undoable = applied.length > 0 && applied.every((p) => p.undoable);
    answer = {
      done: !!picked && picked.accept.length > 0 && !undone,
      text: undone ? `${outcome} · ${t("rightHand.card.undone")}` : outcome,
      time: at ? formatTime(i18n.language, at) : undefined,
      action: undoable ? (
        <Button
          size="sm"
          variant="ghost"
          loading={decide.isPending}
          onClick={() => decide.mutate({ undo: applied.map((p) => p.id) }, { onError: failed })}
        >
          {t("proposals.undo")}
        </Button>
      ) : undefined,
    };
  }
  const mine = card.forUserId === me.user.id;
  return (
    <RequestCard
      id={card.proposalIds[0] as string}
      kind="question"
      agent={dir.anyAgent(message.author.id ?? "")}
      label={label}
      mine={mine}
      answer={answer}
      lead={ruleChoiceQuestion(t, message, card, names(card.choices.flatMap((c) => c.agentIds)))}
      body={
        conflict && (
          <ul className="proposal-rows">
            {card.choices.map((c) => (
              <li key={c.line} className="proposal-row">
                <span className="proposal-row__who">
                  {c.agentIds.map((id) => (
                    <span key={id}>
                      <ActorWho actor={{ type: "agent", id }} name={nameOf(id)} size="sm" />
                    </span>
                  ))}
                </span>
                <span className="proposal-change">{inlineWords(c.line, "rule")}</span>
              </li>
            ))}
          </ul>
        )
      }
      actions={
        mine &&
        card.choices.map((c) => (
          <Button
            key={`${c.key}:${c.line}`}
            size="sm"
            // A rule for every agent is the card's one main action. Versions that disagree weigh the same: keys of one
            // look, as a question's choices, none of them the one strong button (ADR 0273, addendum's second round).
            variant={c.key === "all" ? "primary" : "default"}
            disabled={decide.isPending}
            onClick={() => decide.mutate(ruleChoiceDecision(card, c), { onError: failed })}
          >
            {wordsOf(c)}
          </Button>
        ))
      }
      what={label}
    />
  );
}

/**
 * "Archive 5 agents?" (`propose_remove_agents`): the agents listed, each saying how it ended. Nobody decides it here
 * (ADR 0219): the agent's review archives each as someone who may, or leaves it out with why. All of them made, it is
 * their lines (`ChangeInChat`); a delete waits there for a person's click.
 */
function RemovalCard({ rows, removal }: { rows: Proposal[]; removal: "archive" | "delete" }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const [first] = rows;
  if (!first) return null;
  const del = removal === "delete";
  const nameOf = (p: Proposal) => dir.anyAgent(p.agentId)?.name ?? t("channel.unknownAgent");
  const label = t(del ? "rightHand.remove.deleteTitle" : "rightHand.remove.archiveTitle", { count: rows.length });
  const reviewing = rows.some(isReviewing);
  const at = proposalEndedAt(first);
  const answer: RequestAnswer | undefined = reviewing
    ? undefined
    : {
        done: rows.some((p) => p.status === "accepted" && !p.stale),
        text: proposalsOutcome(t, rows, me.user.id),
        time: at ? formatTime(i18n.language, at) : undefined,
      };

  return (
    <RequestCard
      id={first.id}
      kind="proposal"
      agent={dir.anyAgent(first.proposedByAgentId ?? first.agentId)}
      label={label}
      mine={false}
      waitingFor={reviewing ? proposalsOutcome(t, rows, me.user.id) : undefined}
      answer={answer}
      lead={del && !answer ? `${proposalWhy(t, first)} ${t("rightHand.remove.deleteHelp")}` : proposalWhy(t, first)}
      body={
        <ul className="proposal-rows">
          {rows.map((p) => {
            const agent = dir.anyAgent(p.agentId);
            const name = nameOf(p);
            const why = reviewWords(t, p);
            return (
              <li key={p.id} className="proposal-row ac-mediarow ac-mediarow--row">
                <span className="ac-mediarow__face">
                  <AgentAvatar agentId={p.agentId} size="sm" name={name} />
                </span>
                <span className="ac-mediarow__head">
                  <b className="proposal-row__name">{name}</b>
                  {agent && (
                    <span className="ac-mediarow__meta">
                      {[`@${agent.handle}`, agent.role].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </span>
                {/* How it ended and Undo drop under the row's words in a narrow card (the list is the size container). */}
                <span className="ac-mediarow__end ac-mediarow__end--wrap ac-acts">
                  <span className="proposal-row__status">{proposalOutcome(t, p, me.user.id)}</span>
                  {p.reviewed && <ProposalAction p={p} />}
                </span>
                {why && (
                  <span className="ac-mediarow__body">
                    <span className="proposal-change">{why}</span>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      }
      what={label}
    />
  );
}

/**
 * One row: "Proposes a change", the agent in the well, "Model: Haiku → Sonnet" a line each. Nobody decides it here
 * (ADR 0219): while the agent's review weighs it the header says so; then one line with how it ended, the review's why
 * under it and Undo while it may be put back.
 */
function SettingsRow({
  p,
  delegate,
  first = true,
}: {
  p: Proposal;
  /** The right hand looked at the card for the person it is for (ADR 0139): one decision, Desfazer on the first row. */
  delegate?: CardDelegate | null;
  first?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const modelLabel = useModelLabel();
  const channels = useChannels(org.id).data ?? [];
  const redo = useSendDm(org.id);
  const toast = useToast();
  const agent = dir.anyAgent(p.agentId);
  const proposer = dir.anyAgent(p.proposedByAgentId ?? p.agentId);
  const name = agent?.name ?? t("channel.unknownAgent");
  const g = agentGrammar(name);
  const lines = (p.settings ?? []).map((l) =>
    settingLineText(t, i18n.language, l, {
      model: (id) => modelLabel(id) ?? id,
      person: (id) => dir.memberById.get(id)?.name,
      channel: (id) => channels.find((c) => c.id === id)?.name,
      role: dir.roleName,
    }),
  );
  const failed = (e: unknown) => toast.show(errorText(t, e), "error");
  const mine = p.requestedBy?.userId === me.user.id;
  const label = t("proposals.titleSettings", g);
  const delegated = useDelegateLine(delegate);
  const byRightHand = delegated && (delegate?.state === "approved" || delegate?.state === "undone");

  // Decided: the same card, the lines it changed still there, and how it ended, when and Undo in the footer.
  let answer: RequestAnswer | undefined;
  if (p.status !== "pending") {
    // The agent's review decided it, or it was put back since: its why, and its own Undo (ADR 0219).
    const reviewed = !byRightHand && (p.reviewed || p.status === "undone");
    const who = byRightHand ? delegated : proposalOutcome(t, p, me.user.id);
    const at = proposalEndedAt(p);
    answer = {
      done: p.status === "accepted" && delegate?.state !== "undone",
      text: who,
      note: byRightHand && delegate?.reason ? inlineWords(delegate.reason) : reviewed ? reviewWords(t, p) : undefined,
      time: at ? formatTime(i18n.language, at) : undefined,
      action: byRightHand ? (
        (first && <DelegateUndo d={delegate} agentId={p.agentId} />) || undefined
      ) : (
        <ProposalAction p={p} />
      ),
    };
  }

  // Nobody decides it here (ADR 0219): while the agent's review weighs it, the header says so. Out of date, the person
  // who asked may have the right hand redo it.
  const state = p.stale
    ? t("rightHand.card.stale")
    : p.status === "pending"
      ? proposalOutcome(t, p, me.user.id)
      : undefined;
  const decision = p.stale && mine && proposer && (
    <Button
      size="sm"
      variant="primary"
      icon="refresh"
      loading={redo.isPending}
      onClick={() =>
        redo.mutate(
          { agentId: proposer.id, body: t("rightHand.card.redoMessage", g), untyped: true },
          { onError: failed },
        )
      }
    >
      {t("rightHand.card.redo")}
    </Button>
  );
  return (
    <RequestCard
      id={p.id}
      kind="proposal"
      agent={proposer}
      label={label}
      mine={false}
      waitingFor={state}
      answer={answer}
      lead={p.stale && !answer ? t("rightHand.card.staleHelp", g) : proposalWhy(t, p)}
      object={{
        logo: <AgentAvatar agentId={p.agentId} name={name} size="md" />,
        title: t("rightHand.card.settings", { name }),
        detail: [agent?.handle ? `@${agent.handle}` : null, agent?.role].filter(Boolean).join(" · "),
      }}
      body={
        ((delegated && !answer) || lines.length > 0) && (
          <>
            {first && !answer && <DelegateNote d={delegate} />}
            {lines.length > 0 && (
              <dl className="rq__settings">
                {lines.map((l) => (
                  <div key={`${l.field}:${l.to}`} className="rq__setting">
                    <dt>{l.field}</dt>
                    <dd>
                      <s>{l.from}</s>
                      <Icon name="arrowRight" size={14} label={t("rightHand.card.to")} />
                      <b>{l.to}</b>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </>
        )
      }
      actions={(!answer && decision) || undefined}
      what={label}
      locked={redo.isPending}
    />
  );
}

/**
 * "Ask an admin" in the inbox of whoever may decide it (`change_request`): the same card. A settings row says how its
 * review ended (ADR 0219); a new agent's is created as them from here. `say`, the request's reason, shows only where no
 * card leads with it: a card gone, or a change already made.
 */
export function ChangeRequestCard({ n, say }: { n: AppNotification; say: ReactNode }) {
  if (n.source.action && n.source.messageId)
    return <InboxActionCard messageId={n.source.messageId} agentId={n.source.agentId ?? null} say={say} />;
  return <ChangeRequestProposal n={n} say={say} />;
}

/** A card of a workspace change sent to this person's inbox: read on its own, decided here as them. */
function InboxActionCard({ messageId, agentId, say }: { messageId: string; agentId: string | null; say: ReactNode }) {
  const { org } = useOrg();
  const view = useActionCard(org.id, messageId).data;
  if (!view) return say;
  return (
    <WorkspaceActionCardView
      where={{ messageId: view.messageId, channelId: view.channelId }}
      agentId={agentId}
      card={view.card}
    />
  );
}

function ChangeRequestProposal({ n, say }: { n: AppNotification; say: ReactNode }) {
  const { org } = useOrg();
  const proposalId = n.source.proposalId;
  const rows = useCardProposals(org.id, proposalId ? [proposalId] : []);
  const agentCard = useAgentProposal(org.id, proposalId ? null : (n.source.messageId ?? null)).data;
  const [p] = rows;
  if (p && changeView(rows) !== "card")
    return (
      <>
        {say}
        <ChangeInChat rows={rows} />
      </>
    );
  const removal = removalOf(rows);
  if (p && removal) return <RemovalCard rows={rows} removal={removal} />;
  if (p) return <SettingsRow p={p} />;
  if (!agentCard) return say;
  return (
    <AgentProposalCardView messageId={agentCard.messageId} proposerId={agentCard.proposedByAgentId} card={agentCard} />
  );
}

/**
 * The right hand's people card (`propose_member_changes`): a row per person and change ("Ganha Dono", "Perde Vendas",
 * "Remover do workspace"), each applied with the members screen's own call as whoever clicks, removal through its
 * confirmation. Who can't reads who may. Done from the members list.
 */
export function MemberChangesCardView({ message, card }: { message: Message; card: MemberChangesCard }) {
  return (
    <CardVia messageId={message.id}>
      <MemberChanges message={message} card={card} />
    </CardVia>
  );
}

function MemberChanges({ message, card }: { message: Message; card: MemberChangesCard }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const members = useMembers(org.id);
  const known = useRoles(org.id);
  const roles = known.data?.roles ?? [];
  const change = useChangeRole(org.id);
  const setRoles = useSetMemberRoles(org.id);
  const toast = useToast();
  const [removing, setRemoving] = useState<{ userId: string; name: string } | null>(null);
  const people = members.data ?? [];
  const title = t("rightHand.people.title");
  const what = (r: MemberChangeRow) => memberRowText(t, r, (id) => roles.find((x) => x.id === id)?.name);
  const may = (r: MemberChangeRow) => can(org, memberRowNeeds(r, people));
  const done = (r: MemberChangeRow) => members.isSuccess && memberRowDone(r, people);
  const failed = (e: unknown) => toast.show(errorText(t, e), "error");
  const apply = (r: MemberChangeRow) => {
    if ("remove" in r) return setRemoving({ userId: r.userId, name: r.name });
    if ("role" in r) return change.mutate({ userId: r.userId, role: r.role }, { onError: failed });
    // Roles are set whole: from their roles as listed now, never from a list not loaded yet (that would drop the rest).
    const now = people.find((p) => p.userId === r.userId)?.roleIds;
    if (now) setRoles.mutate({ userId: r.userId, roleIds: rolesAfter(r, now) }, { onError: failed });
  };
  // Every row done: the same card, each row saying so, and no footer.
  const over = members.isSuccess && card.rows.every(done);
  const open = card.rows.filter((r) => !done(r));
  const mine = open.some(may);
  const blocked = memberRowsBlocked(open, may);
  return (
    <>
      <RemoveMemberDialog person={removing} onClose={() => setRemoving(null)} />
      <RequestCard
        id={message.id}
        kind="proposal"
        agent={dir.anyAgent(message.author.id ?? "")}
        label={title}
        mine={mine}
        ended={over}
        waitingFor={mine ? undefined : t(blocked)}
        lead={card.why}
        body={
          <ul className="proposal-rows">
            {card.rows.map((r) => (
              <li key={`${r.userId}:${what(r)}`} className="proposal-row ac-mediarow ac-mediarow--row">
                <span className="ac-mediarow__face">
                  <PersonAvatar id={r.userId} name={r.name} size="sm" />
                </span>
                {/* Their email too: a display name alone can be anyone's (the card may follow what someone else wrote). */}
                <span className="ac-mediarow__head">
                  <b className="proposal-row__name">{r.name}</b>
                  <span className="ac-mediarow__meta">{people.find((p) => p.userId === r.userId)?.email}</span>
                </span>
                <span className="ac-mediarow__body">{what(r)}</span>
                <span className="ac-mediarow__end ac-mediarow__end--wrap">
                  {done(r) ? (
                    <span className="proposal-row__status">{t("rightHand.people.done")}</span>
                  ) : (
                    members.isSuccess &&
                    // A row offers its button only once it can name the roles it gives or takes.
                    known.isSuccess &&
                    may(r) && (
                      <Button
                        size="sm"
                        variant={"remove" in r ? "danger" : "primary"}
                        loading={
                          (change.isPending && change.variables?.userId === r.userId) ||
                          (setRoles.isPending && setRoles.variables?.userId === r.userId)
                        }
                        onClick={() => apply(r)}
                      >
                        {"remove" in r ? t("members.remove.item") : t("rightHand.card.apply")}
                      </Button>
                    )
                  )}
                </span>
              </li>
            ))}
          </ul>
        }
        what={title}
        locked={change.isPending || setRoles.isPending}
      />
    </>
  );
}

/**
 * The right hand's offer to open a screen (`offer_open_page`), in its turn as one of its messages: the step the person
 * takes there in its words (`openPageWords`), then a button that names where it goes. The screen asks what it always
 * asks (a deletion's code and typed name, Stripe, our key dialogs) and checks who may: who can't reads whom to ask in
 * the button's place.
 */
export function OpenPageCardView({ message, card }: { message: Message; card: OpenPageCard }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const channels = useChannels(org.id);
  const server = useAuthConfig().data;
  const navigate = useNavigate();
  const page = APP_PAGES[card.page];
  const links = useLinksShown();
  const section = SETTINGS_SECTIONS.find(
    (s) => page.web === `/settings/${s.id}` || page.web.startsWith(`/settings/${s.id}?`),
  );
  // A settings section by the name the settings list shows (a personal workspace's About you, ADR 0159).
  const named =
    section && page.label === `settings.section.${section.id}`
      ? t(settingsSectionNameKey(org, section.id))
      : t(page.label as never);
  const screen =
    card.page === "agent"
      ? (dir.anyAgent(card.agentId ?? "")?.name ?? t("channel.unknownAgent"))
      : card.page === "channel"
        ? (channels.data?.find((c) => c.id === card.channelId)?.name ?? "")
        : named;
  const path = appPagePath(page.web, card);
  const allowed = section
    ? section.allowed(org, server) && (section.id !== "links" || links !== false) && (!page.may || can(org, page.may))
    : !page.may || can(org, page.may);
  const go = allowed && path ? () => void navigate({ href: `/org/${org.id}${path}` }) : undefined;
  const { lead, button } = openPageWords(t, card, message, {
    screen,
    locale: i18n.language,
  });
  return (
    <RequestNote
      label={t("chat.body.action_open_page")}
      lead={lead}
      actions={
        go && (
          <Button size="sm" variant="primary" wrap onClick={go}>
            {button}
          </Button>
        )
      }
    >
      {!go && t("rightHand.open.notAllowed", { screen })}
    </RequestNote>
  );
}

/**
 * The right hand's card of a change in the workspace (`workspace_action`): what it does in the app's own words (never
 * only the agent's), applied as whoever clicks with the permissions its screen checks; Descartar for the person it was
 * for or whoever may. Who can't reads who may, and the person it was for sends it to them. Decided, one line with who
 * did it and when.
 */
export function WorkspaceActionCardView({
  where,
  agentId,
  card,
  actions,
}: {
  where: { messageId: string; channelId: string };
  agentId: string | null;
  card: WorkspaceActionCard;
  /** The card message's receipts: whether it was undone. */
  actions?: AgentAction[];
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const decide = useDecideActionCard(org.id, { ...where, action: card.params.action });
  // Why a tap was refused, on the card itself: the field and the way out, never only a toast that fades.
  const [refusal, setRefusal] = useState<string | null>(null);
  const failed = (e: unknown) => setRefusal(errorText(t, e));
  const act = (what: "apply" | "dismiss" | "ask") => {
    setRefusal(null);
    decide.mutate(what, { onError: failed });
  };
  const label = t("rightHand.action.title");
  const sentence = (
    <Trans
      i18nKey={actionCardKey(card) as "rightHand.action.other"}
      values={actionCardWords(card, t)}
      components={{ b: <b /> }}
    />
  );
  // The answer to their own tap says more than the card everyone reads (an address that already held an invitation).
  const asked = useAskedMeansApproved();
  const own = decide.data?.card;
  const detail = actionCardDetail(own?.state === "applied" ? own : card, t, i18n.language, asked);
  const may = mayApplyCard(card, { userId: me.user.id, may: (key) => can(org, key) });
  const mine = card.forUserId === me.user.id;
  // Whoever applies it for someone else reads who asked, in the conversation and in their inbox.
  const asker = mine ? undefined : dir.memberById.get(card.forUserId)?.name;
  // Decided: the same card, and who did it and when where the buttons were.
  let answer: RequestAnswer | undefined;
  if (card.state !== "pending") {
    const receipt = actions?.find((a) => a.kind === "workspace.changed");
    const byMe = card.decidedByUserId === me.user.id;
    const name = dir.memberById.get(card.decidedByUserId ?? "")?.name ?? "";
    const who = card.params.stale
      ? t("rightHand.card.alreadySo")
      : card.state === "applied"
        ? byMe
          ? t("rightHand.card.appliedByYou")
          : t("rightHand.card.appliedBy", { name })
        : byMe
          ? t("rightHand.card.declinedByYou")
          : t("rightHand.card.declinedBy", { name });
    answer = {
      done: card.state === "applied" && !receipt?.undoneAt,
      text: receipt?.undoneAt ? `${who} · ${t("rightHand.card.undone")}` : who,
      time: card.decidedAt ? formatTime(i18n.language, card.decidedAt) : undefined,
    };
  }
  const decision = may ? (
    <>
      <Button
        size="sm"
        variant={actionCardDestroys(card) ? "danger" : "primary"}
        disabled={decide.isPending}
        loading={decide.isPending && decide.variables === "apply"}
        onClick={() => act("apply")}
      >
        {t(actionCardApplyKey(card))}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={decide.isPending}
        loading={decide.isPending && decide.variables === "dismiss"}
        onClick={() => act("dismiss")}
      >
        {t(mine ? "rightHand.card.dismiss" : "rightHand.card.decline")}
      </Button>
    </>
  ) : card.askedAt ? (
    <span className="rq__sent ac-iconline">
      <Icon name="arrowUp" size={14} />
      <span>{t("rightHand.card.sentToAny", { when: formatTime(i18n.language, card.askedAt) })}</span>
    </span>
  ) : (
    mine && (
      <Button size="sm" variant="primary" loading={decide.isPending} onClick={() => act("ask")}>
        {t("rightHand.action.ask")}
      </Button>
    )
  );
  return (
    <RequestCard
      id={where.messageId}
      kind="proposal"
      agent={dir.anyAgent(agentId ?? "")}
      label={label}
      mine={may}
      headless={actionCardSaysDone(card)}
      waitingFor={may ? undefined : t("rightHand.action.only")}
      source={asker ? t("audit.behind.person", { name: asker }) : undefined}
      answer={answer}
      lead={card.params.why || sentence}
      object={{
        logo: card.params.words.icon ? (
          <RoleMark color={card.params.words.color ?? "graphite"} icon={card.params.words.icon} size={20} />
        ) : (
          <Icon name={actionCardMark(card)} size={20} />
        ),
        title: sentence,
        ...(detail ? { detail } : {}),
      }}
      body={
        !answer && refusal ? (
          <p className="rq__error" role="alert">
            {refusal}
          </p>
        ) : undefined
      }
      actions={(!answer && decision) || undefined}
      what={label}
      locked={decide.isPending}
    />
  );
}
