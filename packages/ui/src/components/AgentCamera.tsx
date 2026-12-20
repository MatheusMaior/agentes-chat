import { useEffect, useLayoutEffect, useRef } from "react";
import type { AgentColorName, EyeStyle } from "../agent/engine.js";
import type { CameraFrame, CameraMode } from "../camera/draw";
import { type HandMotion, handAfter } from "../camera/hand";
import { watchCamera } from "../camera/live";
import { type OfficeView, wakeOnOffice } from "../camera/office";
import { cx } from "../cx";

export interface AgentCameraProps {
  /** A room id of `CAMERA_SCENES`. */
  scene: string;
  color: AgentColorName;
  eyes?: EyeStyle;
  mode?: CameraMode;
  /** A number per agent (its id's), so two cameras never move in step. */
  seed?: number;
  /** The agent's voice level, 0..1, read every frame while it speaks. */
  level?: { current: number };
  gaze?: readonly [number, number] | null;
  /** Grows by one per nod its worker sends: each new value plays one nod. */
  nodKey?: number;
  nodAmp?: number;
  /** The reaction to play, also on mount: a new `key` plays it again. Pass it only while it is new. */
  reaction?: { id: string; key: number } | null;
  /** Its hand is raised: the pixel hand comes up beside its head, and goes down when this turns false. */
  handUp?: boolean;
  /** It sits in a shared office with others in the call (`camera/office.ts`). */
  office?: OfficeView | null;
  /** A still frame, never animated (a long list of previews). */
  still?: boolean;
  /** Device pixels per CSS pixel (1 by default: the art is 160×90). */
  res?: number;
  /** What the camera shows, for screen readers ("Ada's camera: Café"). */
  label: string;
  className?: string;
}

const seedOf = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 997;
  return h / 97;
};
const now = () => performance.now() / 1000;

/**
 * An agent's camera in a call: its room, drawn in pixels with a slow parallax, and its real face in it, lit by the
 * room, reacting to the call (`reaction`) and nodding when its worker says. One canvas, drawn by one shared loop at
 * about 15 frames a second, paused off screen and in a hidden tab; reduced motion shows a still frame.
 */
export function AgentCamera({
  scene,
  color,
  eyes,
  mode = "listening",
  seed,
  level,
  gaze = null,
  nodKey = 0,
  nodAmp = 0.15,
  reaction = null,
  handUp = false,
  office = null,
  still = false,
  res,
  label,
  className,
}: AgentCameraProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const frame = useRef<CameraFrame>({ scene, color, mode, seed: seed ?? seedOf(scene) });
  const watch = useRef<ReturnType<typeof watchCamera> | null>(null);
  const nod = useRef<{ key: number; at?: { t0: number; amp: number } }>({ key: nodKey });
  if (nodKey !== nod.current.key) nod.current = { key: nodKey, at: { t0: now(), amp: nodAmp } };
  const played = useRef<{ key: number; at?: { id: string; t0: number } }>({ key: Number.NaN });
  if (reaction && reaction.key !== played.current.key)
    played.current = { key: reaction.key, at: { id: reaction.id, t0: now() } };
  const hand = useRef<HandMotion | null | undefined>(undefined);
  hand.current = handAfter(hand.current, handUp, performance.now());
  frame.current = {
    scene,
    color,
    eyes,
    mode,
    seed: seed ?? seedOf(scene),
    level,
    gaze,
    nod: nod.current.at,
    react: played.current.at,
    hand: hand.current,
    office,
  };
  useLayoutEffect(() => {
    watch.current?.changed();
  });
  // A camera drawn only on change (reduced motion) still owes the office's timed changes: a walk starting, a stay ending.
  useEffect(() => (office ? wakeOnOffice(office, () => watch.current?.changed()) : undefined), [office]);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const w = watchCamera(canvas, () => frame.current, { still, res });
    watch.current = w;
    const resized = typeof ResizeObserver === "function" ? new ResizeObserver(() => w.changed()) : null;
    resized?.observe(canvas);
    return () => {
      resized?.disconnect();
      w.stop();
      watch.current = null;
    };
  }, [still, res]);
  return <canvas ref={ref} className={cx("ac-agent-camera", className)} role="img" aria-label={label} />;
}
