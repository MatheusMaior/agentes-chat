import { memberLayout } from "../../agent/poses";

/** A portrait is drawn in a transparent square. Keep the bodies level even when a hat needs room above one. */
export function portraitBox(width: number, height: number, pair: boolean, accessory?: string) {
  const unit = memberLayout(1, accessory);
  // A tall column has room for the hat without shrinking the body to the size of one in a square cell.
  const size = pair
    ? Math.min(width * 1.32, (width * 0.97) / unit.inner)
    : height > width
      ? (width * 0.82) / unit.inner
      : width * (unit.withAccessory ? 0.92 : 0.76);
  const top = pair ? height * (unit.withAccessory ? 0.6 : 0.5) - (unit.y + unit.inner / 2) * size : (height - size) / 2;
  return { size, left: (width - size) / 2, top };
}

/**
 * The list's count straddles the bottom edge, between the last two faces. The name covers that edge on the iPhone,
 * so the count moves to the top right there. Keep it clear of the initials and the unread count on a pinned face.
 */
export function moreBadge(size: number, label: string, header: boolean) {
  const font = Math.min(14, Math.max(8, Math.round(size * 0.275)));
  const height = Math.round(font * 1.45);
  const width = Math.ceil(font * (label.length > 2 ? 2.5 : 2));
  const bottom = Math.min(8, Math.round(height * 0.5));
  const lift = header ? 0 : Math.min(2, Math.round(size * 0.05));
  return {
    font,
    width,
    height,
    lift,
    left: header ? size - 4 : (size - width) / 2,
    top: header ? -4 : size + bottom - height,
  };
}

/** A roster can interleave agents and people, including two with the same id. Match the actual picture, in order. */
export function portraitMembers<T extends { type: string; id: string }>(
  roster: readonly T[],
  me: string,
  shown: readonly { type: string; id: string }[],
) {
  const pictured = shown.flatMap((face) => {
    const member = roster.find((m) => m.type === face.type && m.id === face.id);
    return member ? [member] : [];
  });
  const others = roster.filter((m) => !(m.type === "person" && m.id === me) && !pictured.includes(m));
  return { pictured, others };
}
