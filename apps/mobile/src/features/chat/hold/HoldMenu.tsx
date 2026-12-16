import type { RefObject } from "react";
import { type NativeView, useHeld, useHoldHost } from "./store";

/**
 * Where a held message is lifted (ADR 0310), over every screen like the lightbox. Nothing is drawn while no message
 * is held, and its views load on the first hold: the app's start doesn't evaluate them. `behind` is the app's own
 * view under it: Android blurs a picture of it (iOS blurs the screen live).
 */
export function HoldMenu({ behind }: { behind?: RefObject<NativeView | null> }) {
  const host = useHoldHost();
  const held = useHeld();
  const mine = held && held.host === host ? held : null;
  if (!mine) return null;
  const { HoldView } = require("./HoldView") as typeof import("./HoldView");
  return <HoldView key={mine.id} held={mine} behind={behind ?? null} />;
}
