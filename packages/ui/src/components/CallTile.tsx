import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { workAuraColors } from "../agent/aura";
import type { AgentColorName } from "../agent/engine.js";
import { cx } from "../cx";
import { Icon } from "../icons/Icon";
import { PixelSpinner } from "./PixelSpinner";

/** What an agent in a call is doing, for its chip: people get none. */
export type CallTileState = "listening" | "thinking" | "speaking" | "joining";

export interface CallTileProps extends HTMLAttributes<HTMLDivElement> {
  /** The name at the tile's foot (the app adds "(you)" to its own). */
  name: string;
  /** The face: an `Avatar` with `size="fill"` (an agent's live face, a person's portrait or initials). */
  face: ReactNode;
  /** What fills the tile behind the face: the agent's sky, a person's. */
  backdrop?: ReactNode;
  /** A camera or a shared screen (a `video` element): it covers the face and the backdrop. */
  video?: ReactNode;
  /** An agent's state, for its chip's mark and the joining look (the face waits, dimmed). */
  state?: CallTileState;
  /** The chip's words ("Ada will join in a moment"). */
  chip?: string;
  /** Speaking now: a ring round the tile in `color`'s tones. */
  speaking?: boolean;
  /** The speaking ring's tones: an agent's own color; left out, the sky's. */
  color?: AgentColorName | string;
  /** Muted: the mark beside the name, with these words as its tip (why, when the voice time is used up). */
  muted?: string;
  /**
   * This device lost the call's connection: the tile dims under a mark with these words, the kit's loader while it
   * reconnects (`trying`), the alert once it gave up.
   */
  dropped?: { words: string; trying: boolean };
}

/**
 * One person or agent in a call: a tile the size its grid gives, with the face (or a camera) in the middle and the
 * name, a muted mark and the agent's state chip at its foot. Speaking, a ring in the speaker's own tones goes round it.
 * The face moves by itself (`Avatar`'s `level` and `gaze`); with reduced motion the ring just shows.
 */
export function CallTile({
  name,
  face,
  backdrop,
  video,
  state,
  chip,
  speaking,
  color,
  muted,
  dropped,
  className,
  style,
  ...rest
}: CallTileProps) {
  const ring = {
    "--call-ring-l": workAuraColors(color).glow,
    "--call-ring-d": workAuraColors(color, true).mid,
  } as CSSProperties;
  return (
    <div
      className={cx("ac-call-tile", className)}
      data-state={state}
      data-speaking={speaking ? "" : undefined}
      data-video={video ? "" : undefined}
      data-dropped={dropped ? "" : undefined}
      style={{ ...ring, ...style }}
      {...rest}
    >
      {backdrop && <div className="ac-call-tile__backdrop">{backdrop}</div>}
      {video ? <div className="ac-call-tile__video">{video}</div> : <div className="ac-call-tile__face">{face}</div>}
      {dropped && (
        <span className="ac-call-tile__dropped" role="img" aria-label={dropped.words} title={dropped.words}>
          {dropped.trying ? <PixelSpinner size={24} /> : <Icon name="alert" size={20} />}
        </span>
      )}
      <div className="ac-call-tile__foot">
        <span className="ac-call-tile__name" title={name}>
          {muted && (
            // Focusable so its tip reaches the keyboard too: at the voice limit it carries the why.
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a mark whose tip says why it is there
            <span className="ac-call-tile__muted" role="img" aria-label={muted} title={muted} tabIndex={0}>
              <Icon name="micOff" size={16} />
            </span>
          )}
          <span className="ac-call-tile__who">{name}</span>
        </span>
        {chip && (
          <span className="ac-call-tile__chip">
            {state === "thinking" && <PixelSpinner size={14} />}
            {chip}
          </span>
        )}
      </div>
    </div>
  );
}
