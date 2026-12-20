import { type CodeSessionNotice, type Message, useCodeSessionLink } from "@agenteschat/client";
import { Button, cx, Icon, Skeleton } from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { NoticeLine } from "@/components/ChatNotices";
import { MissionHead } from "@/components/missions/MissionBits";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { StatCount, statShown } from "./CodeList";
import "./code-state.css";

/**
 * A code session's card in the conversation it was opened from (ADR 0215 §11), as a row of that conversation, in place
 * of the newest milestone it told there (§8): its title and project, the size of its change and its state in words, in
 * the state's color. Who is in the session, while it is open, opens it from here; anyone else who reads this
 * conversation sees where it got to. Its pull request opens on its host. When the card can't be read (the session is
 * gone, or this reader may not see it), the milestone's own line.
 */
export function CodeSessionLinkCard({ message, notice }: { message: Message; notice: CodeSessionNotice }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const navigate = useNavigate();
  const link = useCodeSessionLink(org.id, notice.sessionId, notice.messageId);
  const s = link.data;
  if (!s) {
    if (!link.isPending) return <NoticeLine message={message} />;
    return (
      <div className="mi-linkrow" data-message-id={message.id}>
        <div className="mi-card ac-msgcard mi-linkcard" aria-hidden="true">
          <Skeleton width="55%" height={18} />
        </div>
      </div>
    );
  }
  const session = { to: "/org/$orgId/code/$sessionId" as const, params: { orgId: org.id, sessionId: s.sessionId } };
  // Opened on its host, the way the session's header opens it.
  const prUrl = s.pr?.url;
  const pr = s.pr && prUrl ? { number: s.pr.number, url: prUrl } : null;
  // Its pull request open or merged reads as done; still at work or closed, in the quiet color.
  const done = s.state === "pr" || s.state === "merged";
  return (
    <div className="mi-linkrow" data-message-id={message.id}>
      <section className="mi-card ac-msgcard mi-linkcard" aria-label={t("codeSessions.link.label", { title: s.title })}>
        <MissionHead
          agentId={s.agentId}
          agentName={dir.anyAgent(s.agentId)?.name ?? t("channel.unknownAgent")}
          title={s.member ? <Link {...session}>{s.title}</Link> : s.title}
          meta={[s.repo, statShown(s) ? <StatCount key="stat" session={s} /> : null]}
          right={
            <span className={cx("code-st", done && "code-st--ok")}>
              {done && <Icon name="check" size={14} />}
              <span>{t(`codeSessions.link.state.${s.state}`)}</span>
            </span>
          }
        />
        {(s.member || pr) && (
          <div className="mi-linkcard__foot">
            {s.member && (
              <Button size="sm" variant="primary" icon="code" onClick={() => void navigate(session)}>
                {t("codeSessions.suggestion.see")}
              </Button>
            )}
            {pr && (
              <Button size="sm" icon="external" onClick={() => window.open(pr.url, "_blank", "noopener")}>
                {t("codeSessions.view.openPr", { number: pr.number })}
              </Button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
