/** Every room's drawing, by id (the phone records their still layers; the web's camera chunk draws them live). */
import { HOME_SCENES } from "./home";
import type { Scene } from "./kit";
import { MORE_SCENES } from "./more";
import { SCENES } from "./rooms";

export { H, type Layers, M, type Scene, W } from "./kit";
export const SCENE_DRAWINGS: readonly Scene[] = [...SCENES, ...MORE_SCENES, ...HOME_SCENES];
const BY_ID = new Map(SCENE_DRAWINGS.map((s) => [s.id, s]));
/** A room's drawing; an unknown id draws the first room. */
export const sceneDrawing = (id: string): Scene => BY_ID.get(id) ?? (SCENES[0] as Scene);
