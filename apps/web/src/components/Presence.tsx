import type { AgentStatusIcon } from "@agenteschat/client/lib/presence";
import { cx, Icon, type IconName } from "@agenteschat/ui";
import { personLine, usePersonPresence } from "@/hooks/usePresence";
import "./presence.css";

/*
 * How a written status shows (ADR 0084): a person's emoji beside their name, with its words on hover, or emoji (an agent's:
 * our icon) and words on a muted line of their own. The data comes from `hooks/usePresence.ts`; the badge is `Avatar`'s `presence`.
 */

/**
 * Emoji and words, muted, on one line ("📅 Em reunião"); `empty` draws a placeholder fainter. Cut short, the row's tip
 * says them whole, or `whole` in their place (the longer form its row's title says, so the tip says it once).
 */
export function StatusLine({
  emoji,
  icon,
  text,
  empty,
  className,
  whole,
}: {
  emoji?: string | null;
  /** In place of the emoji: an agent's line leads with our icon (`agentStatusText`), a person's with their emoji. */
  icon?: AgentStatusIcon | IconName | null | undefined;
  text: string;
  empty?: boolean;
  className?: string;
  whole?: string;
}) {
  return (
    <span className={cx("status-line", empty && "status-line--empty", icon && "ac-iconline", className)}>
      {icon ? (
        <Icon name={icon} size={14} className="status-line__icon" />
      ) : (
        emoji && (
          <span className="status-line__emoji" aria-hidden="true">
            {emoji}
          </span>
        )
      )}
      <span className="status-line__text" data-tip-whole={whole ?? ""}>
        {text}
      </span>
    </span>
  );
}

/** A person's written status beside their name on a message: its emoji. An agent's says itself where its words fit. */
export function AuthorStatus({ userId }: { userId: string }) {
  const status = usePersonPresence(userId)?.status;
  const line = status ? personLine(status) : null;
  if (!line) return null;
  return (
    <span className="status-emoji msg-status" role="img" aria-label={line.text} title={line.text}>
      {line.emoji}
    </span>
  );
}
