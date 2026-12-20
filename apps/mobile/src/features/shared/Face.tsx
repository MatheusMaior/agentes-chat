import { opensDetails } from "@agenteschat/client/lib/audience";
import { isOutOfOffice } from "@agenteschat/client/lib/presence";
import { splitAtNames } from "@agenteschat/client/lib/text";
import type { Expression } from "@agenteschat/ui/agent/engine";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text as RNText, StyleSheet, View } from "react-native";
import type { Gaze } from "@/agent/AgentAvatar";
import { AuraFace } from "@/agent/AuraFace";
import type { AgentLookInput } from "@/agent/looks";
import { type AgentMode, agentLayout, framedByDefault, memberLayout } from "@/agent/poses";
import { AgentAvatar, type BadgePresence, PersonAvatar, WithPresence } from "@/ui";
import { router } from "@/ui/navigation";
import { os } from "@/ui/Text";
import { weightOn, weights } from "@/ui/type-scale";
import { useRowDirectory } from "../chat/row-data";
import { useAgentPresence, usePersonPresence } from "../status/hooks";
import { agentLook } from "./logic";
import { usePersonPhoto } from "./photo";
import { useSheetIfAny } from "./SheetHost";

/** Whether a tile with this corner is a circle (its corner half its side): its aura and its badge follow the curve. */
const isRound = (size: number, radius: number | undefined) => radius !== undefined && radius * 2 >= size;

/**
 * A person's or an agent's face. Agents are living bodies; long lists pass
 * `live={false}` (a still frame). `presence`: its badge on the corner (ADR 0084), ringed in `ring` (the surface
 * behind; default the page's color). In a conversation the directory is the one its rows share (`useRowDirectory`).
 */
export function Face({
  who,
  size,
  height,
  mode = "idle",
  live = true,
  framed,
  presence = false,
  ring,
  radius,
}: {
  who: { type: string; id: string | null } | null | undefined;
  size: number;
  /** A person's column in a group tile. */
  height?: number;
  mode?: AgentMode;
  live?: boolean;
  /** Agents only: the sky tile (default by size, see AgentAvatar). */
  framed?: boolean;
  presence?: boolean;
  ring?: string;
  /** The tile's corner (default 30% of the side, see AgentAvatar). */
  radius?: number | undefined;
}) {
  const dir = useRowDirectory();
  const member = who?.type !== "agent" && who?.id ? dir.memberById.get(who.id) : undefined;
  const photo = usePersonPhoto(member ? (member.avatarUrl ?? member.image) : null);
  if (who?.type === "agent")
    return (
      <AgentFace
        agentId={who.id}
        size={size}
        mode={mode}
        live={live}
        framed={framed}
        presence={presence}
        ring={ring}
        radius={radius}
      />
    );
  const face = <PersonAvatar name={dir.nameOf(who) || "?"} size={size} height={height} photo={photo} radius={radius} />;
  if (!presence || !who?.id) return face;
  return (
    <PresentPersonFace userId={who.id} size={size} ring={ring} round={isRound(size, radius)}>
      {face}
    </PresentPersonFace>
  );
}

/** A person's face with their presence on the corner, drawn again only when theirs changes. */
function PresentPersonFace({
  userId,
  size,
  ring,
  round,
  children,
}: {
  userId: string;
  size: number;
  ring: string | undefined;
  round: boolean;
  children: ReactNode;
}) {
  const presence = usePersonPresence(userId)?.presence;
  return (
    <Badged presence={presence} size={size} ring={ring} inset={0} round={round}>
      {children}
    </Badged>
  );
}

/**
 * An agent's picture on a surface about it: a tap opens its profile and the sheet it sits on gives way. Plain for who
 * has no details to reach (`opensDetails`).
 */
export function OpensAgent({ agentId, children }: { agentId: string; children: ReactNode }) {
  const { t } = useTranslation();
  const dir = useRowDirectory();
  const sheet = useSheetIfAny();
  const agent = dir.anyAgent(agentId);
  if (!agent || !opensDetails(agent)) return <>{children}</>;
  return (
    <Pressable
      onPress={() => {
        sheet?.close();
        router.push(`/agent/${agentId}`);
      }}
      accessibilityRole="button"
      accessibilityLabel={t("profile.of", { name: agent.name })}
      hitSlop={8}
      style={({ pressed }) => pressed && whoStyles.pressed}
    >
      {children}
    </Pressable>
  );
}

/**
 * `face` in its aura while `aura` (`AuraFace`), round with a round tile. Sized for it (`auraSize`: the conversation's
 * pill, whose aura comes and goes with its agent's work) it always stands in its frame, drawn only while `aura`, so it
 * keeps its parent and is never made anew (a blink, its animation started over); elsewhere it stands bare while it
 * wears none.
 */
function inAura(
  face: ReactNode,
  color: string,
  size: number,
  aura: boolean,
  auraSize: number | undefined,
  round: boolean,
) {
  return aura || auraSize !== undefined ? (
    <AuraFace color={color} size={size} side={auraSize} round={round} on={aura}>
      {face}
    </AuraFace>
  ) : (
    face
  );
}

/**
 * An agent by id (its look from the directory); with `presence`, asleep while it is out of office. At work (`mode`
 * "run" or "think", or `aura` given) it wears its aura (`AuraFace`, the web's `AgentAura`), the one sign of an agent at
 * work everywhere, and its "working" badge goes: the aura says it.
 */
export function AgentFace({
  agentId,
  size,
  mode = "idle",
  live = true,
  framed,
  presence = false,
  ring,
  gaze,
  expression,
  bodyless,
  radius,
  aura = mode === "run" || mode === "think",
  auraSize,
  ground,
  nodKey,
  nodAmp,
}: {
  agentId: string | null | undefined;
  size: number;
  mode?: AgentMode;
  live?: boolean;
  /** The sky tile (default by size, see AgentAvatar). */
  framed?: boolean;
  /** Its presence badge on the corner (ADR 0084). */
  presence?: boolean;
  /** The surface behind the badge (default the page's color). */
  ring?: string;
  /** Where it looks for a moment (see `AgentAvatar`). */
  gaze?: Gaze | undefined;
  /** A face it holds for a moment (a hello, a cheer). */
  expression?: Expression | undefined;
  /** Only its sky in the frame: away on a routine. */
  bodyless?: boolean | undefined;
  /** The tile's corner (default 30% of the side, see AgentAvatar). */
  radius?: number | undefined;
  /** At work: its aura around it (by default while its `mode` is at work, "run" or "think"). */
  aura?: boolean;
  /**
   * The side its aura is drawn for, when something round around it clips it (`AuraFace`'s `side`). Given, the face and
   * its badge keep their frame as the aura comes and goes (`inAura`).
   */
  auraSize?: number | undefined;
  /** Unframed, what it stands on when that is not the screen (see `AgentAvatar`). */
  ground?: "light" | "dark" | undefined;
  /** A call's nods (see `AgentAvatar`). */
  nodKey?: number | undefined;
  nodAmp?: number | undefined;
}) {
  const dir = useRowDirectory();
  const look = agentLook(agentId ? dir.anyAgent(agentId) : undefined);
  const moment = { gaze, expression, bodyless, radius, ground };
  if (presence && agentId)
    return (
      <PresentAgentFace
        agentId={agentId}
        look={look}
        size={size}
        mode={mode}
        live={live}
        framed={framed}
        ring={ring}
        moment={moment}
        aura={aura}
        auraSize={auraSize}
      />
    );
  const face = (
    <AgentAvatar
      agent={look}
      size={size}
      mode={mode}
      live={live}
      framed={framed}
      {...(gaze ? { gaze } : {})}
      {...(expression ? { expression } : {})}
      {...(bodyless ? { bodyless } : {})}
      {...(ground ? { ground } : {})}
      {...(nodKey ? { nodKey, ...(nodAmp ? { nodAmp } : {}) } : {})}
      radius={radius}
    />
  );
  return inAura(face, look.color, size, aura, auraSize, isRound(size, radius));
}

/** A channel or group member stands on its own, with its work aura only while it is busy. */
export function AgentPortrait({
  look,
  size,
  working = false,
}: {
  look: AgentLookInput;
  size: number;
  working?: boolean;
}) {
  const face = <AgentAvatar agent={look} size={size} framed={false} portrait live={false} />;
  if (!working) return face;
  return (
    <AuraFace color={look.color} size={size} body={memberLayout(size, look.accessory)}>
      {face}
    </AuraFace>
  );
}

function PresentAgentFace({
  agentId,
  look,
  size,
  mode,
  live,
  framed,
  ring,
  moment,
  aura,
  auraSize,
}: {
  agentId: string;
  look: AgentLookInput;
  size: number;
  mode: AgentMode;
  live: boolean;
  framed: boolean | undefined;
  ring: string | undefined;
  aura: boolean;
  auraSize: number | undefined;
  moment: {
    gaze?: Gaze | undefined;
    expression?: Expression | undefined;
    bodyless?: boolean | undefined;
    radius?: number | undefined;
    ground?: "light" | "dark" | undefined;
  };
}) {
  // Its own row of the statuses: the face draws again when this agent changes, not when any other does.
  const shown = useAgentPresence(agentId);
  const asleep = mode === "idle" && isOutOfOffice(shown?.status?.status);
  const face = (
    <AgentAvatar
      agent={look}
      size={size}
      mode={asleep ? "sleep" : mode}
      live={live}
      framed={framed}
      {...(moment.gaze ? { gaze: moment.gaze } : {})}
      {...(moment.expression ? { expression: moment.expression } : {})}
      {...(moment.bodyless ? { bodyless: true } : {})}
      {...(moment.ground ? { ground: moment.ground } : {})}
      radius={moment.radius}
    />
  );
  // Wearing its aura, its "working" badge goes (as on the web): one sign of work on the face, never two. A face sized
  // for its aura keeps the badge's frame as it comes and goes too.
  const presence = aura && shown?.presence === "working" ? undefined : shown?.presence;
  return (
    <Badged
      presence={presence}
      size={size}
      ring={ring}
      inset={agentBadgeInset(look, size, framed)}
      keep={auraSize !== undefined}
      round={isRound(size, moment.radius)}
    >
      {inAura(face, look.color, size, aura, auraSize, isRound(size, moment.radius))}
    </Badged>
  );
}

/**
 * Where an agent's badge sits in from its box's right edge: in a tile, at the tile's corner; standing on its own
 * (the tiny faces, the big hero), at its body's (`agentLayout`), narrower than the box.
 */
export function agentBadgeInset(look: AgentLookInput, size: number, framed?: boolean): number {
  if (framed ?? framedByDefault(size)) return 0;
  const accessory = Boolean(look.accessory && look.accessory !== "none");
  return Math.round((size - agentLayout(size, accessory).inner) / 2);
}

/**
 * A face with its presence: an agent's says free, at work, waiting on you, out or offline (ADR 0084 addendum); a
 * person's, theirs. None while it loads.
 */
function Badged({
  presence,
  size,
  ring,
  inset,
  keep = false,
  round = false,
  children,
}: {
  presence: BadgePresence | undefined;
  size: number;
  ring: string | undefined;
  inset: number;
  /** In its frame with no presence too (`WithPresence`'s `keep`). */
  keep?: boolean;
  /** A round avatar: the badge on its curve (`WithPresence`'s `round`). */
  round?: boolean;
  children: ReactNode;
}) {
  return (
    <WithPresence
      size={size}
      presence={presence}
      inset={inset}
      keep={keep}
      round={round}
      {...(ring !== undefined ? { ring } : {})}
    >
      {children}
    </WithPresence>
  );
}

/**
 * An agent named in a line of text: its still face, the text's size, then its name (the web's `.ac-who`). A child of a
 * `<Text>`; the face is an inline view lifted onto the capitals. A space plus 0.2 of the size before it, 0.4 after, as
 * on the web; `lead` (it opens the text) drops the one before.
 */
export function AgentWho({
  agentId,
  name,
  size = 14,
  lead = false,
}: {
  agentId: string | null | undefined;
  name: string;
  size?: number;
  lead?: boolean;
}) {
  // A view inside a line of text sits on the baseline and iOS drops its margins, so the face touched the name: the
  // room around it is text (a narrow space before, unless it opens the line, and after), and it is lowered to sit on
  // the words' middle (its bottom on the baseline put it a little high next to lowercase text).
  // In its sky tile, standing in its middle: bare, the body sits at its box's foot under the room kept for a hat, so
  // the face read as sunk under the words and smaller than it is.
  return (
    <RNText style={whoStyles.who}>
      {lead ? "" : NARROW}
      <View style={{ width: size, height: size, transform: [{ translateY: Math.round(size * 0.2) }] }}>
        <AgentFace agentId={agentId} size={size} live={false} framed />
      </View>
      {NARROW}
      {name}
    </RNText>
  );
}

/** `text` with each agent's name, where it first stands as a word, drawn as `AgentWho`: children for a `<Text>`. */
export function withAgentFaces(
  text: string,
  who: { name: string; agentId: string | null | undefined }[],
  size?: number,
) {
  const parts = splitAtNames(
    text,
    who.map((w) => w.name),
  );
  if (parts.every((p) => typeof p === "string")) return text;
  return parts.map((p, i) =>
    typeof p === "string" ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
      <Fragment key={i}>{p}</Fragment>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: same
      <AgentWho key={i} agentId={who[p]?.agentId} name={who[p]?.name ?? ""} size={size} lead={i === 0} />
    ),
  );
}

/** A narrow no-break space: the gap between an inline face and its name, as text. */
const NARROW = "\u202F";

const whoStyles = StyleSheet.create({
  // Semibold on iOS; Material 3's medium (500) on Android, as the kit's text maps it.
  who: { fontWeight: weightOn(os, weights.semibold) },
  pressed: { opacity: 0.6 },
});
