import { drawOfficeLive, type OfficeView, type Walk } from "@agenteschat/ui/camera/office";
import type { Scene } from "@agenteschat/ui/camera/scenes";
import { type CompiledOp, compile, RecordingContext } from "@/agent/recorder";

/** A camera's still layers as drawing commands: what is behind the agent, and the desk in front of it. */
export type Layers = { back: CompiledOp[]; front: CompiledOp[] };
const recorded = new Map<string, Layers>();

/** A room's still layers; `between` draws on the far layer before the middle one. */
function record(scene: Scene, between?: (g: CanvasRenderingContext2D) => void): Layers {
  const back = new RecordingContext();
  const g = back as unknown as CanvasRenderingContext2D;
  scene.far(g);
  between?.(g);
  scene.mid(g);
  const front = new RecordingContext();
  scene.front(front as unknown as CanvasRenderingContext2D);
  return { back: compile(back.commands), front: compile(front.commands) };
}

function once(id: string, make: () => Layers): Layers {
  let l = recorded.get(id);
  if (!l) {
    l = make();
    recorded.set(id, l);
  }
  return l;
}

/**
 * A camera's layers: a room's are recorded once; a shared office's, from desk `who`, once per office and desk while
 * everyone sits, and again for each moment only while a walk is on.
 */
export function cameraLayers(
  scene: Scene,
  office?: { view: OfficeView; who: string; walk: Walk | null; now: number },
): Layers {
  if (!office) return once(scene.id, () => record(scene));
  const { view, who, walk, now } = office;
  const draw = (g: CanvasRenderingContext2D) => drawOfficeLive(g, view.office, who, walk, now, 0, view.speaking);
  if (walk) return record(scene, draw);
  return once(`${scene.id}|${who}|${view.office.desks.map((d) => `${d.who}:${d.color}`).join(",")}`, () =>
    record(scene, draw),
  );
}
