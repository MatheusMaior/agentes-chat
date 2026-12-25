import { expect, test } from "bun:test";
import { contrastOf } from "@agenteschat/ui/agent/engine";
import { WALLPAPER_LIFT } from "@agenteschat/ui/sky/wallpaper";
import { askKey, cardMaterial, incomingFill } from "../../src/features/chat/logic";
import { appColors } from "../../src/ui/palette";

// ADR 0259 (addenda of 2026-12-14 and 2026-12-22) and ADR 0273: in bubbles the bubbles' own material, on a page and in
// Compact a quiet tone with no line, away from a message the app's raised card.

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
});

test("over a background a bubble's card is lifted as the bubbles are", () => {
  for (const scheme of ["light", "dark"] as const)
    expect(cardMaterial("bubbles", appColors(scheme), scheme, true).fill).toBe(WALLPAPER_LIFT[scheme]);
});

test("in the looks without bubbles a message's card is a quiet tone off the page, with no line, its wells a step on", () => {
  for (const scheme of ["light", "dark"] as const) {
    const colors = appColors(scheme);
    const card = cardMaterial("lines", colors, scheme);
    expect([scheme, card.line]).toEqual([scheme, false]);
    // It reads as a card by its tone alone, and what it holds reads apart from it.
    expect([scheme, card.fill === colors.bg]).toEqual([scheme, false]);
    expect([scheme, card.well === card.fill]).toEqual([scheme, false]);
    // Its words, muted ones too, are AA on it.
    for (const words of [colors.ink, colors.muted])
      expect([scheme, contrastOf(words, card.fill) >= 4.5]).toEqual([scheme, true]);
  }
});

test("away from a message a card stays the app's raised card, its wells the sunken gray", () => {
  for (const scheme of ["light", "dark"] as const) {
    const colors = appColors(scheme);
    expect(cardMaterial("away", colors, scheme)).toEqual({ fill: colors.raised, well: colors.sunken, line: true });
  }
});

test("in a message a request's second button and its options are keys, flat on a white card away from one", () => {
  const light = appColors("light");
  const dark = appColors("dark");
  // White and lifted off the card's gray in light; a lighter plate in dark, where no shadow reads.
  for (const place of ["bubbles", "lines"] as const) {
    expect(askKey(place, light, "light").fill).toBe("#ffffff");
    expect(askKey(place, light, "light").lift).not.toBeNull();
    expect(askKey(place, dark, "dark")).toEqual({ fill: dark.msgKey, lift: null });
  }
  // Android's lift has no ring, as its elevations.
  expect(askKey("bubbles", light, "light", "android").lift).not.toContain("0.5px");
  // Away from a message its card is white: the plate's gray with no lift.
  expect(askKey("away", light, "light")).toEqual({ fill: light.plate, lift: null });
});
