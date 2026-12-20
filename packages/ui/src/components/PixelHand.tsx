import type { ReactNode } from "react";
import type { AgentColorName } from "../agent/engine.js";
import { HAND_COLS, HAND_ROWS, handCells } from "../camera/hand";
import { cx } from "../cx";

/**
 * The agent's raised hand as a picture: the camera's pixel hand (`camera/hand.ts`) in an agent's tones, one path per
 * ink so no seams show between cells. People's hands take amber.
 */
export function PixelHand({ color = "amber", className }: { color?: AgentColorName; className?: string }) {
  return (
    <svg
      className={className}
      viewBox={`0 0 ${HAND_COLS} ${HAND_ROWS}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      {handCells(color).map(({ ink, cells }) => (
        <path key={ink} d={cells.map(([x, y]) => `M${x} ${y}h1v1h-1z`).join("")} fill={ink} />
      ))}
    </svg>
  );
}

/**
 * A raised hand's mark: a white chip with the pixel hand in its owner's tones and its place in the line of raised
 * hands, the same on a call tile's corner and in a call roster's row. `label` says it ("Ada raised a hand, first").
 */
export function HandChip({
  place,
  color,
  label,
  size = "md",
  className,
}: {
  place?: number;
  color?: AgentColorName;
  label: string;
  /** `sm`: a roster row's, at its other marks' height. */
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <span
      className={cx("ac-hand-chip", className)}
      data-size={size === "sm" ? "sm" : undefined}
      role="img"
      aria-label={label}
      title={label}
    >
      <PixelHand color={color} className="ac-hand-chip__hand" />
      {place ? <span className="ac-hand-chip__place">{place}</span> : null}
    </span>
  );
}

/**
 * A live face with the pixel hand coming up from behind it while `up`, the face's own tones: the camera-off tile's
 * raised hand, the same as in the agent's camera. It rises and bobs, and holds still with reduced motion.
 */
export function HandFace({ up, color, children }: { up: boolean; color?: AgentColorName; children: ReactNode }) {
  return (
    <span className="ac-hand-face" data-up={up ? "" : undefined}>
      <PixelHand color={color} className="ac-hand-face__hand" />
      {children}
    </span>
  );
}
