import { namesText } from "@agenteschat/client/lib/format";
import { type AgentTalkState, talkSideParts } from "@agenteschat/client/lib/talk-line";
import { agentGradient, cx, EventPill, Icon, Tip } from "@agenteschat/ui";
import { type CSSProperties, Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AgentWho } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { colorOf } from "@/components/Sky";
import { useDirectory } from "@/hooks/useDirectory";
import "./agent-talk.css";

/**
 * One agent asking another, the one way it shows in a conversation: "[face] Theo ⇄ [face] Atlas", each face right
 * before its own name, centred, with no verb, subject, place, time, preview or hairlines (`talk-line.ts`). The arrows
 * carry the state while it isn't done: the working agent's colour with a pulse, amber waiting on you, red failed; the
 * two that need the reader are said in words after the names, and every state in the line's tip and its label. The
 * whole line is one button: it opens the two agents' conversation (`onOpen`). `tip`: what the line leaves out (the
 * question, why it failed), on hover.
 */
export function AgentTalkLine({
  askers,
  asked,
  state,
  onOpen,
  pressed,
  expanded,
  tip,
  messageId,
  handoff,
  below,
}: {
  askers: readonly string[];
  asked: readonly string[];
  state: AgentTalkState | null;
  onOpen?: () => void;
  /** Its conversation is open over the page. */
  pressed?: boolean;
  /** It opens what it stands for under itself instead (an old question with no conversation of its own). */
  expanded?: boolean;
  tip?: string | null;
  messageId?: string;
  /** The hand-off it stands for: the bar over the composer leaves out what is on screen. */
  handoff?: string;
  below?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const nameOf = (id: string) => dir.agentById.get(id)?.name ?? t("channel.unknownAgent");
  const from = namesText(t, askers.map(nameOf), 2);
  const to = namesText(t, asked.map(nameOf), 2);
  const talking = t("agentTalk.talking", { from, to });
  const words = state ? t(state.key as "chat.consultPair.asking", state.values) : null;
  const label = [talking, words].filter(Boolean).join(", ");
  const side = (ids: readonly string[]) =>
    talkSideParts(i18n.language, ids, (count) => t("notifications.namesMore", { count })).map((p, k) =>
      typeof p === "string" ? (
        // biome-ignore lint/suspicious/noArrayIndexKey: a list's words have no identity of their own
        <Fragment key={k}>{p}</Fragment>
      ) : (
        <AgentWho key={p.agentId} agentId={p.agentId} name={nameOf(p.agentId)} />
      ),
    );
  // The names are for the eye; the arrows say the whole line, its state too, to a screen reader.
  const sentence = (
    <>
      <span aria-hidden>{side(askers)}</span>
      <Icon
        name="swap"
        size={16}
        inline
        label={label}
        className={cx("talk-line__arrows", state && `talk-line__arrows--${state.tone}`)}
      />
      <span aria-hidden>{side(asked)}</span>
      {state && state.tone !== "working" && (
        <span aria-hidden className={`talk-line__state talk-line__state--${state.tone}`}>
          {` · ${words}`}
        </span>
      )}
    </>
  );
  // The arrows at work in the colour of the agent at work.
  const worker = dir.agentById.get(asked[0] ?? "");
  const tone =
    state?.tone === "working" && worker
      ? ({ "--agent-tone": agentGradient(colorOf(worker))[1] } as CSSProperties)
      : undefined;
  const tipShown = words ? (
    <>
      <b>{words}</b>
      {tip && <span>{tip}</span>}
    </>
  ) : (
    tip
  );
  const open = onOpen && (
    <button
      type="button"
      className="talk-line__open"
      aria-label={label}
      aria-pressed={expanded === undefined ? pressed : undefined}
      aria-expanded={expanded}
      aria-description={tip || undefined}
      onClick={onOpen}
    >
      {sentence}
    </button>
  );
  const text = open ? (
    tipShown ? (
      <Tip button look="ac-msg__tip tm-tip" tip={tipShown}>
        {open}
      </Tip>
    ) : (
      open
    )
  ) : tipShown ? (
    <Tip look="ac-msg__tip tm-tip" tip={tipShown} tabIndex={0} aria-description={tip || undefined}>
      {sentence}
    </Tip>
  ) : (
    sentence
  );
  return (
    <EventPill
      className={cx("talk-line", onOpen && "talk-line--opens")}
      style={tone}
      data-message-id={messageId}
      data-handoff={handoff}
      below={below}
    >
      {text}
    </EventPill>
  );
}
