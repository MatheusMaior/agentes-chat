import { type ComponentRef, type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import type { View } from "react-native";
import { makeMutable, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { AgentLookInput } from "@/agent/looks";
import { framedLayout } from "@/agent/poses";
import { usePane } from "@/ui/pane";
import { FOLDED, foldTick, type Stand, UNFOLDED } from "./logic";

/**
 * What the opening's sky folds into (`LaunchSplash`): Conversas, drawn under it, tells where its own sky stands and where
 * the right hand's face is in its field, and moves what is its own by the fold's clock.
 */

/** ms into the fold (`./logic`), under zero until the first one. The splash runs it, and the home follows. */
export const foldClock = makeMutable(-1);

/** Runs it, frame by frame on the UI thread (`foldTick`), with the splash's own (`fold`), and says when it is over. */
export function runFold(fold: SharedValue<number>, done: () => void): void {
  "worklet";
  let tick = UNFOLDED;
  let last = 0;
  const frame = (now: number) => {
    if (last > 0) tick = foldTick(tick, now - last);
    last = now;
    if (tick.f >= 0) {
      fold.set(tick.f);
      foldClock.set(tick.f);
    }
    if (tick.f < FOLDED) globalThis.requestAnimationFrame(frame);
    else scheduleOnRN(done);
  };
  globalThis.requestAnimationFrame(frame);
}

/** The home's sky: its bar's height, and how tall what stands under it over the sky is. */
export interface HomeSkyPlace {
  bar: number;
  head: SharedValue<number>;
}

type Node = RefObject<ComponentRef<typeof View> | null>;

let drawn = false;
/** With the view it is drawn in, whose corner is the screen's while the page rests. */
let sky: { place: HomeSkyPlace; root: Node } | null = null;
/** The right hand's face in its field, where the agent leaps to: a tile, and who stands in it. */
let face: { look: AgentLookInput; tile: Node } | null = null;
const waiting = new Set<() => void>();

/** Conversas is drawn, whatever it has to show: the splash over it may go. */
export function useTellsDrawn(): void {
  useEffect(() => {
    drawn = true;
    for (const run of [...waiting]) run();
    return () => {
      drawn = false;
    };
  }, []);
}

/** The home's sky, for the view it is drawn in. Not one beside another screen (ADR 0212): the opening's lifts off that. */
export function useTellsSky({ bar, head }: HomeSkyPlace): Node {
  const root = useRef<ComponentRef<typeof View>>(null);
  const beside = usePane() !== null;
  useLayoutEffect(() => {
    if (beside) return;
    const here = { place: { bar, head }, root };
    sky = here;
    return () => {
      if (sky === here) sky = null;
    };
  }, [beside, bar, head]);
  return root;
}

/** The right hand's face, for the view that holds its tile. */
export function useTellsFace(look: AgentLookInput): Node {
  const tile = useRef<ComponentRef<typeof View>>(null);
  useLayoutEffect(() => {
    const here = { look, tile };
    face = here;
    return () => {
      if (face === here) face = null;
    };
  }, [look]);
  return tile;
}

/** Runs `run` once Conversas is drawn, or `most` ms from now if it still isn't. The returned function takes it back. */
export function whenHomeDrawn(run: () => void, most: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const once = () => {
    forget();
    run();
  };
  const forget = () => {
    clearTimeout(timer);
    waiting.delete(once);
  };
  if (drawn) run();
  else {
    waiting.add(once);
    timer = setTimeout(once, most);
  }
  return forget;
}

/** Where the opening goes: into the home's sky and the right hand's field, or, with none told, off the screen. */
export interface Landing {
  sky: HomeSkyPlace | null;
  face: { look: AgentLookInput; stand: Stand } | null;
}

export const NOWHERE: Landing = { sky: null, face: null };

/** Where the home has it go, as it stands now. */
export function homeLanding(): Landing {
  if (!sky) return NOWHERE;
  const stand = face && standIn(face.tile, sky.root, face.look);
  return { sky: sky.place, face: face && stand ? { look: face.look, stand } : null };
}

/**
 * Where an agent stands in its tile, from the corner of the page. Both are measured in the window, for the way between
 * them: a list just drawn may not have told yet how far it is scrolled.
 */
function standIn(tile: Node, page: Node, { accessory }: AgentLookInput): Stand | null {
  const corner = boxOf(page);
  const box = boxOf(tile);
  if (!corner || !box || box.side === 0) return null;
  const body = framedLayout(box.side, accessory !== undefined && accessory !== "none");
  return {
    x: box.x - corner.x + box.side / 2,
    feet: box.y - corner.y + body.y + body.inner,
    size: body.inner,
  };
}

/** Told at once, or not at all (the tests' views have no place). */
function boxOf(node: Node): { x: number; y: number; side: number } | null {
  let box: { x: number; y: number; side: number } | null = null;
  node.current?.measureInWindow?.((x, y, side) => {
    box = { x, y, side };
  });
  return box;
}
