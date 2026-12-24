import {
  type Agent,
  type AgentAudience,
  type ForeignMailbox,
  type Message,
  useAddChannelMember,
  useAgentCallChannel,
  useChannelName,
  useWidenAudience,
} from "@agenteschat/client";
import {
  audienceWith,
  audienceWithMe,
  canEditAudience,
  modeOf,
  opensOthersPlan,
  widenQuestion,
} from "@agenteschat/client/lib/audience";
import { firstName } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { can } from "@agenteschat/client/lib/permissions";
import { type ReachEntry, reachKey, reachOpens } from "@agenteschat/client/lib/reach";
import { joinsChannels } from "@agenteschat/client/lib/right-hand";
import { Button, Dialog, DialogFooter, EventPill, EventPillAction, Icon, Tip } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { type SyntheticEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentTalkLine } from "@/chat/AgentTalkLine";
import { ConsultPairRow, useConsultById } from "@/components/ConsultGroup";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useMyRoleIds } from "@/hooks/useMyRoleIds";
import { Trans } from "@/i18n/Trans";
import { useToast } from "@/lib/toast";
import "@/chat/agent-talk.css";

/**
 * Under an agent's message, every agent it @named that its mention didn't wake (`meta.reach`), so nothing is silent:
 * one outside the conversation got it by direct message (the two agents' talk line, opening their conversation; who
 * manages channels may add it), or wasn't forwarded from a private one, one it couldn't call says why, and the agent's
 * owner can let that person talk to it. Each is a conversation's automatic line (`EventPill`), its detail in a tip.
 */
export function ReachLines({ message, list }: { message: Message; list: ReachEntry[] }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const channelName = useChannelName(org.id, message.channelId);
  // A DM isn't in the channel list: "in this conversation", and nobody can be added to it.
  const place = channelName !== undefined ? t("reach.inChannel", { name: channelName }) : t("reach.inHere");
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset
    <div className="ag-lines" role="group" aria-label={t("reach.group")}>
      {list.map((e) => (
        <ReachRow
          key={e.agentId}
          entry={e}
          authorId={message.author.id ?? ""}
          channelId={message.channelId}
          place={place}
          addable={channelName !== undefined}
        />
      ))}
    </div>
  );
}

function ReachRow({
  entry: e,
  authorId,
  channelId,
  place,
  addable,
}: {
  entry: ReachEntry;
  /** The agent whose message @named it. */
  authorId: string;
  channelId: string;
  place: string;
  addable: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const add = useAddChannelMember(org.id);
  const agent = dir.agentById.get(e.agentId);
  const g = agentGrammar(agent?.name ?? `@${e.handle}`);
  const values = { ...g, place };
  const handed = Boolean(e.consultationId);
  const talk = useConsultById(channelId, reachOpens(e) ? e.consultationId : undefined);
  const detail = [
    !handed && e.outside ? t("reach.outside", { place }) : null,
    e.routine ? t("reach.routine", { name: e.routine.name }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // The right hand joins no channel, and an @mention reaches it in any of them.
  const addButton = ((handed && e.reason === "not_in_channel") || e.private) &&
    addable &&
    (!agent || joinsChannels(agent)) &&
    can(org, "manage_channels") && (
      <EventPillAction
        disabled={add.isPending || add.isSuccess}
        onClick={() =>
          // No toast: the conversation's own line says who joined, for everyone.
          add.mutate({ channelId, member: { agentId: e.agentId } })
        }
      >
        {t("reach.add")}
      </EventPillAction>
    );
  // Handed to it by direct message: the two agents talking, as the one talk line, which opens their conversation once
  // the list has it.
  if (handed)
    return (
      <div className="reach-talk">
        {talk ? (
          <ConsultPairRow askerId={authorId} items={[talk]} />
        ) : (
          <AgentTalkLine askers={[authorId]} asked={[e.agentId]} state={null} />
        )}
        {addButton && <span className="ac-eventpill__actions ac-acts">{addButton}</span>}
      </div>
    );
  const allow = agent && e.userId && <AllowTalkButton agent={agent} userId={e.userId} pill />;
  return (
    <EventPill
      className="cn-pill cn-pill--part ac-eventpill--start"
      mark={<Icon name="info" size={14} />}
      actions={
        addButton || allow ? (
          <>
            {addButton}
            {allow}
          </>
        ) : undefined
      }
    >
      {detail ? (
        <Tip look="ac-msg__tip tm-tip" tip={detail} tabIndex={0} aria-description={detail}>
          <Trans i18nKey={reachKey(e) as "reach.handed"} values={values} components={{ b: <b /> }} />
        </Tip>
      ) : (
        <Trans i18nKey={reachKey(e) as "reach.handed"} values={values} components={{ b: <b /> }} />
      )}
    </EventPill>
  );
}

/**
 * "Deixar Ana falar com ele": lets `userId` talk to the agent, for its owner and who manages agents, when its
 * audience keeps them out (a routine's creator it couldn't reach). Nothing otherwise.
 */
export function AllowTalkButton({
  agent,
  userId,
  className,
  pill = false,
}: {
  agent: Agent;
  userId: string;
  className?: string;
  /** An action of a conversation's automatic line (`EventPill`): its words. */
  pill?: boolean;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const save = useWidenAudience(org.id, agent.id);
  const asks = useWidenAsk(agent);
  const person = dir.memberById.get(userId)?.name;
  const audience = audienceWith(agent, userId);
  const mine = canEditAudience(org, agent, me.user.id, dir.rolesOf(me.user.id));
  if (!person || !audience || modeOf(agent) === "everyone" || !mine) return null;
  const g = agentGrammar(agent.name);
  const Press = pill ? EventPillAction : "button";
  return (
    <>
      <Press
        type="button"
        className={className}
        disabled={save.busy || save.done}
        onClick={(ev) => {
          ev.stopPropagation();
          save.widen(audience, asks.ask(audience), () => toast.show(t("reach.allowed", { person, name: g.name })));
        }}
      >
        {t("reach.allow", { person, context: g.context })}
      </Press>
      {asks.dialog}
    </>
  );
}

/**
 * In place of the composer, in the DM a teammate's agent that doesn't answer me wrote me in (ADR 0085 addendum of
 * 2026-11-29): whose it is, and the way to its owner. Looks like an archived thread's note.
 */
export function WorksForNote({ agent, owner }: { agent: Agent; owner: { userId: string; name: string } }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const name = firstName(owner.name);
  return (
    <div className="agent-owner-note" role="note">
      <span>{t("audience.worksFor", { ...agentGrammar(agent.name), owner: name })}</span>
      <Button
        size="sm"
        variant="primary"
        icon="message"
        onClick={() =>
          void navigate({ to: "/org/$orgId/dm/person/$userId", params: { orgId: org.id, userId: owner.userId } })
        }
      >
        {t("audience.messageOwner", { owner: name })}
      </Button>
    </div>
  );
}

/**
 * In place of the composer, in a DM with an agent my roles don't write to (`audience.no_dm`, ADR 0085 addendum of
 * 2026-12-02): why, and the channel to call it in. The history above stays readable.
 */
export function NoDmNote({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const channel = useAgentCallChannel(org.id, agent.id);
  return (
    <div className="agent-owner-note" role="note">
      <span>{t("audience.notice.noDm", agentGrammar(agent.name))}</span>
      {channel && (
        <Button
          size="sm"
          variant="primary"
          icon="channel"
          onClick={() =>
            void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId: channel.id } })
          }
        >
          {t("audience.goToChannel", { channel: channel.name })}
        </Button>
      )}
    </div>
  );
}

/**
 * "Quero falar com ele": who manages agents (or owns it) lets themselves into an agent that keeps them out. Nothing
 * when it answers them already. On someone else's plan it asks first (`useWidenAsk`).
 */
export function LetMeTalkButton({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const myRoleIds = useMyRoleIds();
  const toast = useToast();
  const save = useWidenAudience(org.id, agent.id);
  const asks = useWidenAsk(agent);
  const audience = audienceWithMe(org, agent, me.user.id, myRoleIds);
  if (!audience) return null;
  const g = agentGrammar(agent.name);
  return (
    <>
      <Button
        size="sm"
        variant="primary"
        icon="message"
        disabled={save.busy || save.done}
        onClick={() => save.widen(audience, asks.ask(audience), () => toast.show(t("reach.allowedMe", g)))}
      >
        {t("reach.allowMe", g)}
      </Button>
      {asks.dialog}
    </>
  );
}

/**
 * The one question before a wider audience (`widenQuestion`): on someone else's plan, that it uses their plan and
 * they get an email, and the mailboxes other people gave the agent that it loses. `ask(next)` answers whether to go
 * on, at once when there is nothing to ask. Every save that widens an agent's audience goes through it.
 */
export function useWidenAsk(agent: Agent) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const [asking, setAsking] = useState<{
    question: { title: string; description: string };
    answer: (yes: boolean) => void;
  } | null>(null);
  /** Asks `question` (none: yes at once). */
  const confirm = (question: { title: string; description: string } | null): Promise<boolean> =>
    question ? new Promise((answer) => setAsking({ question, answer })) : Promise.resolve(true);
  const ask =
    (next: AgentAudience) =>
    (mailboxes: ForeignMailbox[]): Promise<boolean> => {
      const owner = opensOthersPlan(agent, next, me.user.id)
        ? (dir.memberById.get(agent.ownerUserId ?? "")?.name ?? t("channel.unknownPerson"))
        : null;
      return confirm(widenQuestion(t, agent, owner, mailboxes));
    };
  const answer = (yes: boolean) => {
    asking?.answer(yes);
    setAsking(null);
  };
  const stop = (e: SyntheticEvent) => e.stopPropagation();
  const dialog = asking && (
    // No box of its own: beside a label it would take a place in the row (an "Edit" pushed off the row's end).
    // biome-ignore lint/a11y/noStaticElementInteractions: the dialog's clicks and keys bubble through React to the row around the button (an inbox row opens on click)
    <span style={{ display: "contents" }} onClick={stop} onKeyDown={stop}>
      <Dialog
        open
        onOpenChange={(open) => !open && answer(false)}
        title={asking.question.title}
        description={asking.question.description}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button type="button" onClick={() => answer(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => answer(true)}>
            {t("common.continue")}
          </Button>
        </DialogFooter>
      </Dialog>
    </span>
  );
  return { ask, confirm, dialog };
}
