import { elapsedClock } from "@agenteschat/client";
import {
  type ActivityEntry,
  barAsking,
  barFaces,
  barWords,
  markedPieces,
  markFaced,
  markInk,
} from "@agenteschat/client/lib/activity";
import { Avatar } from "@agenteschat/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar, AgentWho } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";

/**
 * The working line's pieces: the
 * stacked live mini bodies of who is on it, the sentence with names in ink
 * ("Theo e mais 2 estão trabalhando · Marina está digitando…", "Dev está
 * perguntando ao Infra…", "Rui está gravando áudio…") and the clock of a
 * question that is out.
 */

/** A marked sentence as plain text (what the leaving phrase reads). */
const plainText = (text: string) =>
  markedPieces(text)
    .map((p) => p.text)
    .join("");

/** Splits a marked sentence into text, bold names and faced names. */
export function boldNames(text: string): ReactNode[] {
  return markedPieces(text).map((p, i) =>
    p.agentId ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
      <AgentWho key={i} agentId={p.agentId} name={p.text} />
    ) : p.bold ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: same
      <b key={i}>{p.text}</b>
    ) : (
      p.text
    ),
  );
}

/**
 * The phrase: one agent on its own is just its name (its row in the conversation says what it does), several the
 * sentence. People (the line above the composer) come in pieces that keep their width (`barWords`): who types, then who
 * records a voice message, after their mark. While both are at it, each verb is a group with its own mark, and the
 * second takes a line of its own when one is short of room. No faces: their words say who.
 */
export function BarPhrase({ entries }: { entries: ActivityEntry[] }) {
  const { t } = useTranslation();
  const [agents, sep, typers, typing, voiceSep, recorders, recording] = barWords(t, entries, markInk, markFaced);
  const people = (names: string, doing: string, after = "") => (
    <span className="ac-typing__people">
      <span className="ac-typing__typers">{boldNames(names)}</span>
      {doing}
      {after}
    </span>
  );
  return (
    <>
      {agents && (
        <span className="ac-typing__agents">
          <TurnText text={agents} />
          {sep && <span className="ac-typing__and">{sep}</span>}
        </span>
      )}
      {typing &&
        (recording ? (
          <span className="ac-typing__group">
            <TypingMark />
            {people(typers, typing, voiceSep)}
          </span>
        ) : (
          people(typers, typing)
        ))}
      {recording && (
        <span className="ac-typing__group">
          <RecordingMark />
          {people(recorders, recording)}
        </span>
      )}
    </>
  );
}

/** Three dots rising in turn while someone types (still with reduced motion). */
export function TypingMark() {
  return (
    <span className="ac-typing__dots" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

/** Three bars rising and falling, in the voice wave's look, where the dots are for typing (still with reduced motion). */
export function RecordingMark() {
  return (
    <span className="ac-typing__bars" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

/**
 * One agent at work: its name and its step ("Nina consultando o Email · 2 min"). The step is as wide as its words, its
 * time right after them; short of room it gives way first, cut with "…" (the whole step stays for screen readers and
 * as the tip). Its controls (the globe, "Ver código") stand at the line's end, so a turning step never moves them.
 */
export function BarStep({ name, step }: { name: string; step: string }) {
  return (
    <span className="ac-typing__agents">
      <b>{name}</b>{" "}
      <span className="ac-typing__step" title={step}>
        <TurnText text={step} />
      </span>
    </span>
  );
}

/**
 * A new phrase comes up from below while the old one leaves upward (just a swap with reduced motion).
 * The one leaving is drawn from an attribute, so the text on the page is only the phrase now.
 */
export function TurnText({ text }: { text: string }) {
  const [shown, setShown] = useState({ now: text, was: null as string | null, n: 0 });
  if (shown.now !== text) setShown({ now: text, was: shown.now, n: shown.n + 1 });
  return (
    <span className="ac-turn">
      {shown.was !== null && (
        <span
          key={`was-${shown.n}`}
          className="ac-turn__out"
          aria-hidden="true"
          data-text={plainText(shown.was)}
          onAnimationEnd={() => setShown((s) => (s.n === shown.n ? { ...s, was: null } : s))}
        />
      )}
      <span key={`now-${shown.n}`} className="ac-turn__in" data-first={shown.n === 0 || undefined}>
        {boldNames(shown.now)}
      </span>
    </span>
  );
}

/**
 * The faces of who is on it, a few at most (`barFaces`, or the `faces` given). Agents stand in their tile, as the one
 * in the row's face column, side by side so each one's aura (an agent at work) shows whole; people stack on a plate so
 * overlaps stay readable. `small`: agents at the size of a look's small face too (Compacta's line). Nothing when there
 * is no face.
 */
export function WorkingStack({
  entries,
  faces = barFaces(entries),
  small = false,
}: {
  entries: ActivityEntry[];
  faces?: ActivityEntry[];
  small?: boolean;
}) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  if (faces.length === 0) return null;
  const tok = (key: string, node: ReactNode, agent = true) => (
    <span key={key} className="ac-typing__tok" data-agent={agent || undefined}>
      {node}
    </span>
  );
  return (
    <span className="ac-typing__avatars" aria-hidden="true">
      {faces.map((e) => {
        if (e.type === "person")
          return tok(`p:${e.id}`, <Avatar size="xs" name={e.name} imageUrl={dir.memberById.get(e.id)?.image} />, false);
        return tok(
          `a:${e.id}`,
          <AgentAvatar agentId={e.id} size={small ? "xs" : "sm"} name={e.name} state="writing" />,
        );
      })}
    </span>
  );
}

/**
 * "0:41" right after the question the line tells while its colleague is at it, in the look of a hand-off's time
 * (`ac-typing__elapsed`); null when it tells none (`barAsking`), or tells work handed off or a wait (they carry their
 * own time, `barConsultTime`).
 */
export function ConsultClock({ entries, now }: { entries: ActivityEntry[]; now: number }) {
  const { t } = useTranslation();
  const asking = barAsking(entries);
  if (!asking || asking.kind === "note" || asking.wait || asking.yours) return null;
  const time = elapsedClock(now - asking.since);
  return (
    <span
      className="ac-typing__elapsed ac-typing__clock ac-num"
      role="timer"
      aria-label={t("chat.consult.clock", { time })}
    >
      {time}
    </span>
  );
}
