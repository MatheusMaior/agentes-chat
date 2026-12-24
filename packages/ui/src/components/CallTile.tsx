import {
  type ComponentPropsWithRef,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { workAuraColors } from "../agent/aura";
import type { AgentColorName } from "../agent/engine.js";
import { cx } from "../cx";
import { Icon, type IconName } from "../icons/Icon";
import { AgentAura } from "./Aura";
import { HandChip } from "./PixelHand";
import { PixelSpinner } from "./PixelSpinner";
import { Skeleton } from "./Skeleton";

/**
 * What an agent in a call is doing, for its chip and its aura: people in it get none. `working`: a longer job it took
 * on from the call is running. `ringing`: a person or an agent the call rings, not in it yet: rings go out from the
 * face. `connecting`: one that placed the call, on its way in.
 */
export type CallTileState = "listening" | "thinking" | "working" | "speaking" | "ringing" | "connecting";

/** After the ringing the face stays this long under the camera fading in over it (`ac-call-camera-in`). */
const ARRIVE_MS = 300;

export interface CallTileProps extends HTMLAttributes<HTMLDivElement> {
  /** The name at the tile's foot (the app adds "(you)" to its own). */
  name: string;
  /** Who it is isn't known yet: a bar stands in the name's place. */
  naming?: boolean;
  /** The face: an `Avatar` with `size="fill"` (an agent's live face, a person's portrait or initials). */
  face: ReactNode;
  /** What fills the tile behind the face: the agent's sky, a person's. */
  backdrop?: ReactNode;
  /** A camera or a shared screen (a `video` element): it covers the face and the backdrop. */
  video?: ReactNode;
  /** The video is still opening (or can't show to this viewer): kept mounted out of sight, the face shown instead. */
  videoHidden?: boolean;
  /**
   * Where the name, the marks and the chip sit: `over` the tile's foot, or in a band `under` the video, for a shared
   * screen, whose own foot they would cover.
   */
  foot?: "over" | "under";
  /** An agent's state, for its chip's mark and the ringing look. */
  state?: CallTileState;
  /** The chip's words ("Thinking", "Ringing"). */
  chip?: string;
  /** Why an agent can't answer now (`CallTileNotice`), in the chip's place. */
  notice?: ReactNode;
  /** Who is in control of the computer it shows ("Ana is in control"), in the chip's place. */
  control?: string;
  /** Their tiny face before those words, all that is left of them on a small tile; a person's mark without it. */
  controlFace?: ReactNode;
  /** At the end of the band under a shared screen (`foot="under"`), which grows to hold it: one small button. */
  footAction?: ReactNode;
  /** Speaking now: a ring round the tile in `color`'s tones. */
  speaking?: boolean;
  /** The speaking ring's tones: an agent's own color; left out, the sky's. */
  color?: AgentColorName | string;
  /** Muted: the mark beside the name, with these words as its tip (why, when the voice time is used up). */
  muted?: string;
  /** The camera is on (a person's own, an agent's drawn one): a camera mark beside the name, these words its tip. */
  camera?: string;
  /**
   * This device lost the call's connection: the tile dims under a mark with these words, the kit's loader while it
   * reconnects (`trying`), the alert once it gave up.
   */
  dropped?: { words: string; trying: boolean };
  /** Someone else's connection is weak: a signal mark with one bar lit beside the name, these words its tip. */
  weak?: string;
  /** Turned down on this device only ("Mute for me"): a speaker-off mark beside the name, these words its tip. */
  silenced?: string;
  /**
   * A raised hand: the hand's mark at the tile's top and a ring round the tile in the hand's tones, these words its
   * name ("Hand raised, first"). Speaking, the speaking ring shows instead.
   */
  hand?: string;
  /** The raised hand's place in line, on its mark. */
  handPlace?: number;
  /** The hand's tones: an agent's own color; left out, a person's amber. */
  handColor?: AgentColorName;
  /** What sits in the tile's top corner: its ⋯ (shown on hover and focus, always on a touch screen). */
  actions?: ReactNode;
  /**
   * The whole tile pressed pins it to the stage's main place, or lets it go (`pressed`): a button under the tile's
   * marks and ⋯, over its face or video. `label` names what pressing it does, with whose tile it is.
   */
  pick?: { label: string; pressed: boolean; onPick: () => void };
}

/**
 * A tile's `notice`: an icon and a few words, the icon alone on a narrow tile. A button, for the details it opens;
 * `plain`, words alone with the whole of them as their tip, where nothing can open.
 */
export function CallTileNotice({
  icon,
  words,
  plain = false,
  ...rest
}: { icon: IconName; words: string; plain?: boolean } & Omit<ComponentPropsWithRef<"button">, "children">) {
  const inside = (
    <>
      <Icon name={icon} size={16} />
      <span className="ac-call-tile__words">{words}</span>
    </>
  );
  return plain ? (
    <span className="ac-call-tile__chip" data-notice="" title={words}>
      {inside}
    </span>
  ) : (
    <button type="button" className="ac-call-tile__chip" data-notice="" {...rest}>
      {inside}
    </button>
  );
}

/**
 * One person or agent in a call: a tile the size its grid gives, with the face (or a camera) in the middle and the
 * name, a muted mark and the agent's state chip at its foot (`foot`). Speaking, a ring in the speaker's own tones goes
 * round it. The face moves by itself (`Avatar`'s `level` and `gaze`); with reduced motion the ring just shows.
 */
export function CallTile({
  name,
  naming = false,
  face,
  backdrop,
  video,
  videoHidden = false,
  foot = "over",
  state,
  chip,
  notice,
  control,
  controlFace,
  footAction,
  speaking,
  color,
  muted,
  camera,
  dropped,
  weak,
  silenced,
  hand,
  handPlace,
  handColor,
  actions,
  pick,
  className,
  style,
  ...rest
}: CallTileProps) {
  const atWork = state === "thinking" || state === "working";
  const ringing = state === "ringing";
  const [rang, setRang] = useState(ringing);
  if (ringing && !rang) setRang(true);
  const arriving = rang && !ringing;
  // The sky it rang on stays too, or the camera would fade in from a bare tile.
  const rangOn = useRef<ReactNode>(null);
  if (ringing) rangOn.current = backdrop;
  const behind = backdrop ?? (arriving ? rangOn.current : null);
  useEffect(() => {
    if (!arriving) return;
    const timer = setTimeout(() => setRang(false), ARRIVE_MS);
    return () => clearTimeout(timer);
  }, [arriving]);
  const ring = {
    "--call-ring-l": workAuraColors(color).glow,
    "--call-ring-d": workAuraColors(color, true).mid,
    "--call-hand-l": workAuraColors(handColor ?? "amber").glow,
    "--call-hand-d": workAuraColors(handColor ?? "amber", true).mid,
  } as CSSProperties;
  return (
    <div
      className={cx("ac-call-tile", className)}
      data-state={state}
      data-speaking={speaking ? "" : undefined}
      data-hand={hand ? "" : undefined}
      data-video={video && !videoHidden ? "" : undefined}
      data-foot={foot === "under" ? foot : undefined}
      data-foot-action={footAction ? "" : undefined}
      data-dropped={dropped ? "" : undefined}
      data-arriving={arriving ? "" : undefined}
      style={{ ...ring, ...style }}
      {...rest}
    >
      {behind && <div className="ac-call-tile__backdrop">{behind}</div>}
      {video && (
        <div className="ac-call-tile__video" data-hidden={videoHidden ? "" : undefined}>
          {video}
        </div>
      )}
      {(!video || videoHidden || arriving) && (
        <div className={cx("ac-call-tile__face", ringing && "ac-ring-out")}>{face}</div>
      )}
      {pick && (
        <button
          type="button"
          className="ac-call-tile__pick"
          aria-label={pick.label}
          title={pick.label}
          aria-pressed={pick.pressed}
          onClick={pick.onPick}
        />
      )}
      {dropped && (
        <span className="ac-call-tile__dropped" role="img" aria-label={dropped.words} title={dropped.words}>
          {dropped.trying ? <PixelSpinner size={24} /> : <Icon name="alert" size={20} />}
        </span>
      )}
      {/* At work, the agent's aura runs round the whole tile in its own tones: seen from across the room, not only the
          chip's words by its name. With reduced motion only its line stays. */}
      {atWork && (
        <span className="ac-call-tile__aura">
          <AgentAura color={color} />
        </span>
      )}
      {(hand || actions) && (
        <div className="ac-call-tile__top">
          {hand ? <HandChip label={hand} place={handPlace} color={handColor} /> : <span />}
          {actions && <span className="ac-call-tile__actions">{actions}</span>}
        </div>
      )}
      <div className="ac-call-tile__foot">
        <span className="ac-call-tile__name" title={naming ? undefined : name}>
          {silenced && (
            <span className="ac-call-tile__silenced" role="img" aria-label={silenced} title={silenced}>
              <Icon name="mute" size={16} />
            </span>
          )}
          {muted && (
            // Focusable so its tip reaches the keyboard too: at the voice limit it carries the why.
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a mark whose tip says why it is there
            <span className="ac-call-tile__muted" role="img" aria-label={muted} title={muted} tabIndex={0}>
              <Icon name="micOff" size={16} />
            </span>
          )}
          {camera && (
            <span className="ac-call-tile__camera" role="img" aria-label={camera} title={camera}>
              <Icon name="camera" size={16} />
            </span>
          )}
          {weak && (
            // biome-ignore lint/a11y/noNoninteractiveTabindex: focusable so its tip reaches the keyboard too
            <span className="ac-call-tile__weak" role="img" aria-label={weak} title={weak} tabIndex={0}>
              <Icon name="signal" size={16} />
            </span>
          )}
          {naming ? <Skeleton width="8ch" height={12} /> : <span className="ac-call-tile__who">{name}</span>}
        </span>
        {control ? (
          <span className="ac-call-tile__chip" data-control="" role="status" title={control}>
            {controlFace ?? <Icon name="person" size={16} />}
            <span className="ac-call-tile__control">{control}</span>
          </span>
        ) : (
          (notice ??
          (chip && (
            <span className="ac-call-tile__chip">
              {atWork && <PixelSpinner size={14} />}
              {chip}
            </span>
          )))
        )}
        {footAction && <span className="ac-call-tile__act">{footAction}</span>}
      </div>
    </div>
  );
}
