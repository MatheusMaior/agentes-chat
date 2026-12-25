import type { Actor } from "@agenteschat/client";
import { agentStateIn } from "@agenteschat/client";
import { type AgentFace, agentFaceWord, isOutOfOffice } from "@agenteschat/client/lib/presence";
import { splitAtNames } from "@agenteschat/client/lib/text";
import { type AgentAppearance, type AgentState, Avatar, type AvatarProps, PixelSpinner } from "@agenteschat/ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useAgentPresence, usePersonPresence } from "@/hooks/usePresence";
import { opensItsBlock } from "@/lib/inline";
import { lookOf } from "@/lib/look";
import { useStreams } from "@/realtime/context";

type AgentAvatarProps = Omit<AvatarProps, "kind" | "running" | "state" | "appearance" | "presence"> & {
  /** A real agent: its look from the directory, its live state from the run store. */
  agentId?: string;
  /** An agent object at hand (an onboarding preset, the customizer's draft). */
  agent?: { id?: string; appearance?: unknown } | null;
  /** Overrides the look (the customizer's preview and choices). */
  appearance?: AgentAppearance;
  channelId?: string;
  state?: AgentState;
  /** Shows the "running" halo (a preview without a live run). */
  running?: boolean;
  /** Out of office (its plan or budget is spent): asleep while none of its runs works. */
  asleep?: boolean;
  /**
   * Its presence badge (ADR 0084): `true` reads it live (from its work, offline with no AI), a value draws that one.
   * Only where presence matters (the sidebar, member lists, profile cards, messages), never on the tiny receipts.
   */
  presence?: boolean | AgentFace | null;
};

/**
 * The only way `apps/web` draws an agent: the living symbol with the agent's
 * appearance (color, eyes, accessory) and, for a real agent, the live run
 * state (looks around while it thinks, dash eyes while words arrive).
 * `channelId` limits the state to one conversation; `state` overrides it.
 */
export function AgentAvatar(props: AgentAvatarProps) {
  const id = props.agentId ?? props.agent?.id;
  if (id && props.presence === true) return <PresentAgentAvatar {...props} agentId={id} />;
  const given = typeof props.presence === "string" ? props.presence : null;
  if (id) return <LiveAgentAvatar {...props} presence={given} agentId={id} />;
  const { agent, appearance, state, running, asleep: _s, channelId: _c, agentId: _a, presence: _p, ...rest } = props;
  return (
    <Avatar
      kind="agent"
      appearance={appearance ?? lookOf(agent)}
      state={state ?? (running ? "thinking" : undefined)}
      presence={given}
      {...rest}
    />
  );
}

/** An agent named in a line of text: its face at the text's size, then its name (`.ac-who`). */
export function AgentWho({
  agentId,
  name,
  appearance,
  state,
}: {
  agentId?: string;
  name: string;
  appearance?: AgentAppearance;
  state?: AgentState;
}) {
  return (
    <span className="ac-who" ref={markLead}>
      <AgentAvatar agentId={agentId} size="xs" name={name} appearance={appearance} state={state} />
      <b>{name}</b>
    </span>
  );
}

/** A person named in a line of text outside the workspace's directory (a toast): their photo or initials, their name. */
export function PersonWho({ name, image }: { name: string; image?: string | null }) {
  return (
    <span className="ac-who" ref={markLead}>
      <Avatar kind="person" name={name} imageUrl={image} size="xs" />
      <b>{name}</b>
    </span>
  );
}

/**
 * Anyone named in a line of text: an agent's face or a person's, at the text's size, then their name (`.ac-who`).
 * `faceOnly` where the words after it say who, or say what it is (a calendar item's title after its owner's face).
 * `size` draws a face larger than the text (`--who-face` sets its box); an agent at `work` moves, or rests stopped.
 */
export function ActorWho({
  actor,
  name,
  faceOnly,
  size = "xs",
  work,
}: {
  actor: Actor;
  name: string;
  faceOnly?: boolean;
  size?: "xs" | "sm";
  work?: "running" | "stalled";
}) {
  return (
    <span className="ac-who" ref={markLead}>
      {actor.type === "agent" && work ? (
        <AgentAvatar
          agentId={actor.id}
          size={size}
          name={name}
          running={work === "running"}
          state={work === "running" ? "writing" : undefined}
          expression={work === "stalled" ? "closed" : undefined}
        />
      ) : (
        <ActorAvatar actor={actor} size={size} name={name} />
      )}
      {!faceOnly && <b>{name}</b>}
    </span>
  );
}

const markLead = (el: HTMLElement | null) => {
  el?.toggleAttribute("data-lead", opensItsBlock(el));
};

/** `text` with the agent's name, where it first stands as a word, drawn as `AgentWho`. */
export function withAgentFace(text: string, name: string, agentId?: string): ReactNode {
  return withAgentFaces(text, [{ name, agentId }]);
}

/** `text` with each agent's name, where it first stands as a word, drawn as `AgentWho` ("Atlas respondeu à Ada"). */
export function withAgentFaces(text: string, who: { name: string; agentId?: string }[]): ReactNode {
  const parts = splitAtNames(
    text,
    who.map((w) => w.name),
  );
  if (parts.every((p) => typeof p === "string")) return text;
  return (
    <>
      {parts.map((p, i) => {
        if (typeof p === "string") return p;
        const w = who[p];
        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
        return <AgentWho key={i} agentId={w?.agentId} name={w?.name ?? ""} />;
      })}
    </>
  );
}

/** A real agent with its live presence badge; out of office, asleep while nothing of its runs. */
function PresentAgentAvatar(props: AgentAvatarProps & { agentId: string }) {
  const { t } = useTranslation();
  const shown = useAgentPresence(props.agentId);
  return (
    <LiveAgentAvatar
      {...props}
      asleep={props.asleep ?? isOutOfOffice(shown?.line)}
      presence={shown?.presence ?? null}
      presenceLabel={shown ? agentFaceWord(t, shown.presence) : undefined}
    />
  );
}

type LiveAvatarProps = Omit<AgentAvatarProps, "presence"> & { agentId: string; presence: AgentFace | null };

function LiveAgentAvatar(props: LiveAvatarProps) {
  // Explicit state (e.g. historical timeline messages with `state="idle"`) skips the `useStreams` subscription completely.
  if (props.state !== undefined) return <StaticAgentAvatar {...props} resolvedState={props.state} />;
  return <StreamingAgentAvatar {...props} />;
}

function StreamingAgentAvatar({ agentId, channelId, running, asleep, ...rest }: LiveAvatarProps) {
  const live = useStreams((s) => agentStateIn(s, agentId, channelId));
  const idle = running ? "thinking" : asleep ? "sleeping" : "idle";
  return (
    <StaticAgentAvatar
      agentId={agentId}
      channelId={channelId}
      running={running}
      asleep={asleep}
      resolvedState={live === "idle" ? idle : live}
      {...rest}
    />
  );
}

function StaticAgentAvatar({
  agentId,
  agent,
  appearance,
  channelId: _channelId,
  state: _state,
  running: _running,
  presence,
  asleep: _asleep,
  resolvedState,
  ...rest
}: LiveAvatarProps & { resolvedState: NonNullable<AgentAvatarProps["state"]> }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const known = dir.anyAgent(agentId);
  return (
    <Avatar
      kind="agent"
      state={resolvedState}
      appearance={appearance ?? lookOf(known ?? agent)}
      initials={dir.agentInitials(agentId)}
      presence={presence}
      {...rest}
    />
  );
}

/**
 * An agent's work as a mark beside words (a task's, a mission's, a thread's state): its small face at work, in its
 * aura, where a spinner in its tones stood (ADR 0084 §26). Decoration unless `label` names it. With no agent known,
 * the neutral loader. Where the agent's own face already sits beside the words, that face says it instead.
 */
export function WorkingFace({ agentId, label }: { agentId: string | null | undefined; label?: string | undefined }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  if (!agentId) return <PixelSpinner size={14} label={label} />;
  return (
    <AgentAvatar
      agentId={agentId}
      name={label ?? dir.anyAgent(agentId)?.name ?? ""}
      size="xs"
      framed
      state="thinking"
      labelled={Boolean(label)}
    />
  );
}

/**
 * An author or participant identifies who is there. Only a caller showing presence or work in this
 * particular conversation should animate the agent, even when that agent is busy elsewhere.
 */
export function ActorAvatar({
  actor,
  name,
  running,
  ...rest
}: Omit<AvatarProps, "kind" | "running" | "state" | "imageUrl" | "appearance" | "presence"> & {
  actor: { type: "agent" | "person"; id: string };
  /** The live presence badge (ADR 0084). */
  presence?: boolean;
  /** An agent at work: its face in its aura (ADR 0084 §26). A person's face has none. */
  running?: boolean;
}) {
  if (actor.type === "agent") {
    const state = running === undefined && rest.presence ? undefined : running ? "thinking" : "idle";
    return <AgentAvatar agentId={actor.id} name={name} state={state} {...rest} />;
  }
  return <PersonAvatar id={actor.id} name={name} {...rest} />;
}

/** Whoever wrote a message, by its `author`: their face, or a plain one for an app or someone unknown. */
export function AuthorFace({
  author,
  running,
  ...rest
}: Omit<Parameters<typeof ActorAvatar>[0], "actor" | "presence"> & { author: { type: string; id: string | null } }) {
  return (author.type === "person" || author.type === "agent") && author.id ? (
    <ActorAvatar actor={{ type: author.type, id: author.id }} running={running} {...rest} />
  ) : (
    <Avatar {...rest} />
  );
}

type PersonAvatarProps = Omit<AvatarProps, "kind" | "imageUrl" | "presence"> & {
  id: string;
  /** The live presence badge (ADR 0084): as others see them (a hidden person reads offline), yours as you chose. */
  presence?: boolean;
};

/** A workspace member's face: the uploaded photo (or the sign-in one) or initials. */
export function PersonAvatar({ id, presence, ...rest }: PersonAvatarProps) {
  if (presence) return <PresentPersonAvatar id={id} {...rest} />;
  return <MemberAvatar id={id} presence={null} {...rest} />;
}

function PresentPersonAvatar({ id, ...rest }: Omit<PersonAvatarProps, "presence">) {
  const { t } = useTranslation();
  const shown = usePersonPresence(id);
  return (
    <MemberAvatar
      id={id}
      presence={shown?.presence ?? null}
      presenceLabel={shown ? t(`presence.${shown.presence}`) : undefined}
      {...rest}
    />
  );
}

function MemberAvatar({ id, name, ...rest }: Omit<AvatarProps, "kind" | "imageUrl"> & { id: string }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  return <Avatar kind="person" name={name} imageUrl={dir.memberById.get(id)?.image} {...rest} />;
}
