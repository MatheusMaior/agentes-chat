import type { Message } from "@agenteschat/client";
import { useCalendarProposal } from "@agenteschat/client";
import type { CalendarProposalCard } from "@agenteschat/client/lib/action-cards";
import { slotText } from "@agenteschat/client/lib/calendar";
import { errorText } from "@agenteschat/client/lib/errors";
import { joinNames } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { Button } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useActors } from "@/components/actors";
import { useOrg } from "@/components/org-context";
import { RequestCard, RequestDone } from "@/components/RequestCard";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";

/**
 * An agent's event proposal in its conversation (`propose_event`): the chat's request card, kind `event`, read as every
 * request is (ADR 0273, addendum of 2026-12-14): the event's title, when it is and who goes under it, the agent's note,
 * and the decision. Who asked (or who configures the workspace) confirms it there, which creates the event and invites
 * the people, or asks for another time; anyone else reads who confirms it at the first line's end. Decided, one line
 * says how it ended.
 */
export function CalendarProposalCardView({ message, card }: { message: Message; card: CalendarProposalCard }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const actors = useActors();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const decide = useCalendarProposal(org.id, { channelId: message.channelId, messageId: message.id });
  const p = card.proposal;
  const label = t("chat.body.calendar_proposal", { title: p.title });
  // The same key on both, so the card glides into the line that takes its place.
  const key = `cal:${message.id}`;
  if (p.status !== "pending") {
    return (
      <RequestDone morphKey={key} done={p.status === "confirmed"} label={label}>
        <b>{p.title}</b> · {t(p.status === "confirmed" ? "calendar.confirmed" : "calendar.proposalDismissed")}
      </RequestDone>
    );
  }
  const mine = p.requesterUserId === me.user.id || can(org, "configure");
  const run = (decision: "confirm" | "dismiss") =>
    decide.mutate(
      { proposal: p, decision },
      { onError: (error) => toast.show(errorText(t, error, i18n.language), "error") },
    );
  const requester = p.requesterUserId ? actors.name({ type: "person", id: p.requesterUserId }) : "";
  const confirming = decide.isPending && decide.variables?.decision === "confirm";
  return (
    <RequestCard
      id={key}
      kind="event"
      agent={dir.anyAgent(p.agentId)}
      runId={message.agentRunId}
      label={label}
      mine={mine}
      waitingFor={requester ? t("ask.waitingFor", { name: requester }) : undefined}
      what={p.title}
      heading={{
        title: p.title,
        where: t("calendar.proposalDetail", {
          when: slotText(i18n.language, p.start, p.end),
          people: joinNames(p.participants.map(actors.name), t),
        }),
      }}
      lead={p.note ?? undefined}
      locked={decide.isPending}
      actions={
        mine && (
          <>
            <Button variant="primary" size="sm" loading={confirming} onClick={() => run("confirm")}>
              {t("calendar.confirm")}
            </Button>
            <Button size="sm" onClick={() => run("dismiss")}>
              {t("calendar.otherTime")}
            </Button>
          </>
        )
      }
    />
  );
}
