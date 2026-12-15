import { expect, test } from "bun:test";
import { WALLPAPER_LIFT } from "@agenteschat/ui/sky/wallpaper";
import { askKey, cardMaterial, incomingFill } from "../../src/features/chat/logic";
import { appColors } from "../../src/ui/palette";

// ADR 0259 and ADR 0273, addenda of 2026-12-14 (the second round): in bubbles the bubbles' own material, in the other
// looks a white card with a ring.

test("in bubbles a card in a message is someone else's bubble's gray, with no line, in both themes", () => {
  for (const scheme of ["light", "dark"] as const) {
    const colors = appColors(scheme);
    const card = cardMaterial("bubbles", colors, scheme);
    expect([scheme, card.fill]).toEqual([scheme, incomingFill(colors, scheme)]);
    expect([scheme, card.line]).toEqual([scheme, false]);
    // What it holds stands on wells of the page's color, never on a second gray.
    expect([scheme, card.well]).toEqual([scheme, colors.bg]);
    expect([scheme, card.well === card.fill]).toEqual([scheme, false]);
  }
  expect(cardMaterial("bubbles", appColors("light"), "light").fill).toBe("#f2f2f5");
  expect(cardMaterial("bubbles", appColors("dark"), "dark").fill).toBe("#242423");
});

test("over a background a bubble's card is lifted as the bubbles are", () => {
  for (const scheme of ["light", "dark"] as const)
    expect(cardMaterial("bubbles", appColors(scheme), scheme, true).fill).toBe(WALLPAPER_LIFT[scheme]);
});

test("in the looks without bubbles a message's card is a white card with a ring, its wells the plate's gray", () => {
  for (const scheme of ["light", "dark"] as const) {
    const colors = appColors(scheme);
    expect(cardMaterial("lines", colors, scheme)).toEqual({ fill: colors.raised2, well: colors.plate, line: true });
  }
  expect(cardMaterial("lines", appColors("light"), "light").fill).toBe("#ffffff");
});

test("away from a message a card stays the app's raised card, its wells the sunken gray", () => {
  for (const scheme of ["light", "dark"] as const) {
    const colors = appColors(scheme);
    expect(cardMaterial("away", colors, scheme)).toEqual({ fill: colors.raised, well: colors.sunken, line: true });
  }
});

test("on the agent's bubble a request's second button and its options are keys, flat on a white card", () => {
  const light = appColors("light");
  const dark = appColors("dark");
  // White and lifted off the gray in light; a lighter plate in dark, where no shadow reads.
  expect(askKey("bubbles", light, "light").fill).toBe("#ffffff");
  expect(askKey("bubbles", light, "light").lift).not.toBeNull();
  expect(askKey("bubbles", dark, "dark")).toEqual({ fill: dark.msgKey, lift: null });
  // Android's lift has no ring, as its elevations.
  expect(askKey("bubbles", light, "light", "android").lift).not.toContain("0.5px");
  // On a white card, and away from a message, the plate's gray with no lift.
  for (const place of ["lines", "away"] as const)
    expect(askKey(place, light, "light")).toEqual({ fill: light.plate, lift: null });
});
