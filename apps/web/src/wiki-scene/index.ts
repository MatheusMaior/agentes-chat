import type { WikiScene, WikiView } from "@agenteschat/client/lib/wiki-scene";
import { brain } from "./brain";
import { Stage, type StageOptions } from "./core";
import { lines } from "./lines";
import { shelves } from "./shelves";
import { town } from "./town";

export type SceneKind = Exclude<WikiView, "graph">;
const VIEWS = { brain, town, lines, shelves } as const;

export interface SceneHandle {
  setScene(scene: WikiScene): void;
  setFocus(slug: string | null): void;
  setIsolate(folder: number): void;
  setPaused(paused: boolean): void;
  /** Back to the start view. */
  reset(): void;
  resize(): void;
  destroy(): void;
}

/** Draws `scene` as `kind` on `canvas`, until `destroy`. */
export function mountWikiScene(
  kind: SceneKind,
  canvas: HTMLCanvasElement,
  scene: WikiScene,
  opts: StageOptions,
): SceneHandle {
  const stage = new Stage(canvas, opts);
  stage.view = VIEWS[kind](stage);
  stage.setScene(scene);
  stage.start();
  return {
    setScene: (s) => stage.setScene(s),
    setFocus: (slug) => stage.setFocus(slug),
    setIsolate: (f) => stage.setIsolate(f),
    setPaused: (p) => stage.setPaused(p),
    reset: () => stage.reset(),
    resize: () => stage.resize(),
    destroy: () => stage.destroy(),
  };
}
