import type { Message, TeamCheck } from "@agenteschat/client";
import { relativeTime } from "@agenteschat/client/lib/format";
import { targetKind, teamChecksOf } from "@agenteschat/client/lib/team-checks";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { EventPill, EventPillAction, Icon, type IconName, Tip, useMorph } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Trans } from "@/i18n/Trans";
import { useOrg } from "./org-context";
import "@/chat/agent-talk.css";

const ICONS: Record<ReturnType<typeof targetKind>, IconName> = {
  email: "mail",
  phone: "phone",
  code: "pullRequest",
  url: "globe",
  other: "repeat",
};

/**
 * Team actions (ADR 0064): under an agent's reply, what it didn't do because the team already had (the same address,
 * number, page or pull request), and whose action it found, with Ver where it happened. A conversation's automatic
 * line (`EventPill`), what it found and where in a tip.
 */
export function TeamChecks({ message }: { message: Message }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  useMorph(box);
  const list = teamChecksOf(message.meta, message.author.id);
  if (message.author.type !== "agent" || list.length === 0) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset
    <div ref={box} className="ag-lines" role="group" aria-label={t("teamChecks.group")}>
      {list.map((c) => (
        <TeamCheckRow key={c.id} check={c} />
      ))}
    </div>
  );
}

function TeamCheckRow({ check }: { check: TeamCheck }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const match = check.matches[0];
  const target = check.targets[0] ?? "";
  if (!match) return null;
  const when = relativeTime(t, i18n.language, match.at);
  const values = { target, when, who: match.agentName ?? "" };
  // Whoever it was can't be shown: a personal workspace (ADR 0159) has no team to name.
  const key = !match.agentId ? modeKey(org, "teamChecks.someone") : "teamChecks.teammate";
  const detail = [match.summary, match.channelName ? t("teamChecks.inChannel", { channel: match.channelName }) : null]
    .filter(Boolean)
    .join(" · ");
  const sentence = <Trans i18nKey={key as "teamChecks.teammate"} values={values} components={{ b: <b /> }} />;
  return (
    <EventPill
      className="cn-pill cn-pill--part ac-eventpill--start"
      mark={<Icon name={ICONS[targetKind(target)]} size={14} />}
      actions={
        match.channelId ? (
          <EventPillAction asChild>
            <Link to="/org/$orgId/c/$channelId" params={{ orgId: org.id, channelId: match.channelId }}>
              {t("teamChecks.open")}
            </Link>
          </EventPillAction>
        ) : undefined
      }
    >
      {detail ? (
        <Tip look="ac-msg__tip tm-tip" tip={detail} tabIndex={0} aria-description={detail}>
          {sentence}
        </Tip>
      ) : (
        sentence
      )}
    </EventPill>
  );
}
