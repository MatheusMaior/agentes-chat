import type { AgentColorName, Expression } from "@agenteschat/ui/agent/engine";
import { type OfficeView, officeMoment, officeScene, presence, wakeOnOffice } from "@agenteschat/ui/camera/office";
import { H, sceneDrawing, W } from "@agenteschat/ui/camera/scenes";
import { Canvas, createPicture, Picture, type SkPicture } from "@shopify/react-native-skia";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { Gaze } from "@/agent/AgentAvatar";
import type { CompiledOp } from "@/agent/recorder";
import { replay } from "@/agent/skia-ctx";
import { useReducedMotion } from "@/ui";
import { AgentFace } from "../shared/Face";
import { cameraLayers } from "./camera-layers";
import { HandFace } from "./hand";
import { faceGaze } from "./logic";

/**
 * An agent's camera on the phone: its room as two still pictures (what is behind it, and the desk in front) with its
 * live face between them, so it nods, looks and reacts as on every tile. The web draws the room alive on a canvas; here
 * the room holds still and only the face moves, which keeps a call light on a phone.
 */

/** Grid rows of the agent's body (46 of the room's 90), as the web's camera. */
const BODY = 46;

/** How often a shared office is drawn again while someone walks across it: a light 8 frames a second. */
const WALK_FRAME_MS = 125;

/** The room scaled to cover `width` × `height` (cut at the sides or the top and bottom, never letterboxed). */
export function cameraFit(width: number, height: number, seat = 80) {
  const k = Math.max(width / W, height / H);
  const ox = (width - W * k) / 2;
  const oy = (height - H * k) / 2;
  return { k, ox, oy, face: { left: ox + (W / 2 - BODY / 2) * k, top: oy + (seat - BODY) * k, size: BODY * k } };
}

function pictureOf(ops: CompiledOp[], width: number, height: number, k: number, ox: number, oy: number): SkPicture {
  return createPicture(
    (canvas) => {
      canvas.translate(ox, oy);
      canvas.scale(k, k);
      replay(canvas, ops);
    },
    { width, height },
  );
}

/** A reaction the face can hold for a moment: the phone's room stays still, so the face carries it. */
const REACTION_FACE: Record<string, Expression> = {
  smile: "happy",
  laugh: "happy",
  chuckle: "happy",
  excited: "happy",
  proud: "happy",
  relieved: "happy",
  hello: "happy",
  goodbye: "happy",
  thumbs: "happy",
  clap: "happy",
  celebrate: "star",
  impressed: "star",
  idea: "star",
  surprised: "surprised",
  mindblown: "surprised",
  confused: "dizzy",
  hurt: "closed",
  sad: "closed",
  sympathetic: "closed",
  sleepy: "closed",
  yawn: "closed",
  embarrassed: "wink",
};
export const reactionFace = (id: string | undefined) => (id ? REACTION_FACE[id] : undefined);

export function AgentCamera({
  agentId,
  scene,
  width,
  height,
  thinking,
  gaze,
  expression,
  handUp = false,
  color,
  office = null,
  nodKey,
  nodAmp,
}: {
  agentId: string;
  scene: string;
  width: number;
  height: number;
  thinking: boolean;
  gaze: Gaze | undefined;
  expression: Expression | undefined;
  /** Its hand is up: the pixel hand beside its head, as on the web's camera. */
  handUp?: boolean;
  /** Its colour, for its hand's tones. */
  color?: AgentColorName;
  /** It sits in a shared office: drawn from its desk there, the others behind it, walks as they happen. */
  office?: OfficeView | null;
  /** Its call's nods: the one it gives as it is picked to answer plays before it looks up to think. */
  nodKey?: number | undefined;
  nodAmp?: number | undefined;
}) {
  const still = useReducedMotion();
  const [frame, setFrame] = useState(0);
  const officeScn = office ? officeScene(office.office, office.desk) : null;
  const drawing = officeScn ?? sceneDrawing(scene);
  const fit = cameraFit(width, height, drawing.seat);
  const who = office?.office.desks[office.desk]?.who;
  // The room's pictures, and where the agent is in its office: drawn again on each frame of a walk (`frame`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `frame` is what draws a walk's next moment
  const drawn = useMemo(() => {
    if (width <= 0 || height <= 0) return null;
    const { k, ox, oy } = cameraFit(width, height);
    const moment = office ? officeMoment(office.office, office.walks, Date.now(), still) : null;
    const l = cameraLayers(
      drawing,
      office && who && moment ? { view: office, who, walk: moment.walk, now: moment.now } : undefined,
    );
    const there: { rise: number; look?: number } =
      office && who && moment ? presence(office.office, who, moment.walk, moment.now) : { rise: 0 };
    return {
      back: pictureOf(l.back, width, height, k, ox, oy),
      front: pictureOf(l.front, width, height, k, ox, oy),
      there,
      walking: Boolean(moment?.walk) && !still,
    };
  }, [drawing.id, officeScn, width, height, office, who, still, frame]);
  const walking = drawn?.walking ?? false;
  useEffect(() => {
    if (!walking) return;
    const id = setInterval(() => setFrame((n) => n + 1), WALK_FRAME_MS);
    return () => clearInterval(id);
  }, [walking]);
  // A walk whose start is still ahead (this clock behind the worker's), or a stay that ends with no word: draw then.
  useEffect(() => (office ? wakeOnOffice(office, () => setFrame((n) => n + 1)) : undefined), [office]);
  if (!drawn) return null;
  const pictures = drawn;
  const there = drawn.there;
  const gone = there.rise >= 1;
  const look: Gaze | undefined = there.look !== undefined ? "aside" : faceGaze(handUp, false, gaze);
  return (
    <View style={[StyleSheet.absoluteFill, styles.room]} pointerEvents="none">
      <Canvas style={StyleSheet.absoluteFill}>
        <Picture picture={pictures.back} />
      </Canvas>
      {gone ? null : (
        <View
          style={[
            styles.face,
            { left: fit.face.left, top: fit.face.top - there.rise * ((drawing.seat ?? 80) + 4) * fit.k },
          ]}
        >
          <HandFace up={handUp} color={color} size={Math.round(fit.face.size)}>
            <AgentFace
              agentId={agentId}
              size={Math.round(fit.face.size)}
              framed={false}
              aura={false}
              mode={thinking ? "think" : "idle"}
              gaze={look}
              expression={expression}
              nodKey={nodKey}
              nodAmp={nodAmp}
            />
          </HandFace>
        </View>
      )}
      <Canvas style={StyleSheet.absoluteFill}>
        <Picture picture={pictures.front} />
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  room: { overflow: "hidden" },
  face: { position: "absolute" },
});
