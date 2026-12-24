import { workAuraWidth } from "@agenteschat/ui/agent/aura";

/**
 * A face pile's geometry, as the web's `.ac-avatar-stack`: each face goes 6 over the one before it (4 at 20 and
 * under), ringed 2 (1.5) in the surface under it, the ring drawn outside the face so the pile takes the faces' room
 * alone. `atWork`: whether each face wears its aura, which is part of it here: the overlap goes from aura to aura and
 * the ring starts past it, so no light runs over another face.
 * Pure (no React Native import), so it is unit-tested; `FacePile` draws it.
 */
export const facePileOverlap = (size: number) => (size <= 20 ? 4 : 6);
export const facePileRing = (size: number) => (size <= 20 ? 1.5 : 2);

/** The ring around the face at `index` and how far it goes back over the one before it. The first (0) has none to cut. */
export function facePileFace<C>(size: number, ground: C, index: number, atWork: readonly boolean[] = []) {
  if (index === 0) return undefined;
  const aura = (at: number) => (atWork[at] ? workAuraWidth(size) : 0);
  const ring = facePileRing(size) + aura(index);
  return {
    borderWidth: ring,
    borderColor: ground,
    borderRadius: size * 0.3 + ring,
    margin: -ring,
    marginLeft: aura(index - 1) + aura(index) - facePileOverlap(size) - ring,
  };
}
