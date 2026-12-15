/**
 * A face pile's geometry, as the web's `.ac-avatar-stack`: each face goes 6 over the one before it (4 at 20 and
 * under), ringed 2 (1.5) in the surface under it, the ring drawn outside the face so the pile takes the faces' room
 * alone. Pure (no React Native import), so it is unit-tested; `FacePile` draws it.
 */
export const facePileOverlap = (size: number) => (size <= 20 ? 4 : 6);
export const facePileRing = (size: number) => (size <= 20 ? 1.5 : 2);

/** The ring around the face at `index` (0 first), and how far it goes back over the one before it. */
export function facePileFace<C>(size: number, ground: C, index: number) {
  const ring = facePileRing(size);
  const face = { borderWidth: ring, borderColor: ground, borderRadius: size * 0.3 + ring, margin: -ring };
  return index > 0 ? { ...face, marginLeft: -(facePileOverlap(size) + ring) } : face;
}
