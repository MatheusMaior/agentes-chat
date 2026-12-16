import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contrastRatio } from "../../src/lib/nav";
import { composerSurface, fieldEdges } from "../../src/ui/field-surface";
import { appColors, sheetColors } from "../../src/ui/palette";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

describe("the message field is one raised capsule on both systems", () => {
  test("light keeps the iOS hairline and the Android outline", () => {
    const ios = appColors("light");
    const android = appColors("light", "android");
    const edges = fieldEdges("light");
    expect(edges).toBeNull();
    expect(composerSurface(ios, edges, "ios").boxShadow).toContain(ios.separator);
    expect(composerSurface(android, edges, "android")).toEqual({
      backgroundColor: android.raised,
      outlineColor: android.separator,
      outlineStyle: "solid",
      outlineWidth: 1,
    });
  });

  test("dark fields draw one rim, with a highlight inside and shade underneath, on a page or sheet", () => {
    const edges = fieldEdges("dark");
    if (!edges) throw new Error("Missing dark field edges");
    const { border: bordered, shadow: floating } = edges;
    for (const os of ["ios", "android"] as const) {
      const colors = appColors("dark", os);
      expect(bordered).toMatchObject({ borderColor: colors.fieldLine });
      expect(bordered.boxShadow).not.toContain(colors.fieldLine);
      expect(floating.boxShadow).toContain(colors.fieldLine);
      expect(floating.boxShadow).toContain(bordered.boxShadow);
      expect(bordered.boxShadow).toContain(colors.fieldHighlight);
      expect(bordered.boxShadow).toContain(colors.fieldShade);
      for (const page of [colors, sheetColors(colors, "dark")]) {
        const surface = composerSurface(page, edges, os);
        expect(surface.backgroundColor).toBe(page.raised);
        expect(surface.boxShadow).toContain(floating.boxShadow);
        expect(surface.outlineWidth).toBeUndefined();
      }
    }
  });

  test("increased contrast strengthens the rim on the field, the page and a sheet", () => {
    const edges = fieldEdges("dark", true);
    if (!edges) throw new Error("Missing high-contrast field edges");
    const line = edges.border.borderColor;
    for (const os of ["ios", "android"] as const) {
      const page = appColors("dark", os);
      for (const colors of [page, sheetColors(page, "dark")]) {
        expect(contrastRatio(line, colors.bg)).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(line, colors.raised)).toBeGreaterThanOrEqual(3);
        expect(composerSurface(colors, edges, os).boxShadow).toContain(line);
      }
    }
  });

  test("the formatting bar floats over the opaque field", () => {
    const composer = src("ui/Composer.tsx");
    // The glass read through the words passing behind and lost the field's edge on a busy background: gone, with
    // the blur that went under it and the hook that switched it on.
    expect(composer).not.toMatch(/useFieldGlass|FieldGlass|liquidHere|BlurView|<Glass\b/);
    expect(composer).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the component's source, as written
      "style={[styles.format, { backgroundColor: colors.raised, boxShadow: `${shadows.e1}, ${shadows.top}` }]}",
    );
  });

  test("the quiet buttons sit on the neutral fill, and the one filled circle is the mic, send or stop", () => {
    const composer = src("ui/Composer.tsx");
    const voice = src("features/voice/useVoiceComposer.tsx");
    // The "+" and the stickers.
    expect(composer.match(/style=\{\[styles\.media, \{ backgroundColor: colors\.chip \}\]\}/g)).toHaveLength(2);
    // Send and stop, and the mic at rest in their place: in ink, or in a conversation with an agent its action tone.
    expect(composer).toContain("const fill = accent ?? colors.ink;");
    expect(composer.match(/style=\{\[styles\.send, \{ backgroundColor: fill \}/g)).toHaveLength(2);
    expect(voice).toContain("const micFill = accent ?? c.ink;");
    expect(voice).toContain("style={[styles.button, { backgroundColor: micFill }, micStyle]}");
    // Each keeps its finger's target and its label.
    const media = composer.slice(composer.indexOf("{mediaButton ? ("), composer.indexOf("{button ? ("));
    expect(media).toContain("hitSlop={INSET}");
    expect(media).toContain("accessibilityLabel={mediaButton.label}");
    expect(voice).toContain("hitSlop={MIC_SLOP}");
    expect(voice).toContain('accessibilityLabel={t("voice.holdToRecord")}');
  });

  test("a take held stands on the field's own surface, over parts that stay as they are", () => {
    const composer = src("ui/Composer.tsx");
    const voice = src("features/voice/useVoiceComposer.tsx");
    expect(voice).toContain("const surface = c.raised;");
    expect(voice).toContain("style={[styles.overlay, styles.overlayLive, { backgroundColor: surface }]}");
    // Nothing under it fades out to make room: the take's surface covers the field.
    expect(composer).not.toMatch(/useVeil|veil\.style|VEIL_IN/);
    expect(voice).toMatch(
      /const overlay = holding \? \(\s*<Animated\.View\s+entering=\{reducedMotion \? undefined : FADE_IN\}\s+exiting=\{reducedMotion \? undefined : FADE_OUT\}/,
    );
  });

  test("what stands by the field has a plain surface of its own: the way back, a line over it, a waiting file", () => {
    expect(src("features/chat/screen/parts.tsx")).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the component's source, as written
      "style={[styles.jump, { backgroundColor: colors.raised, boxShadow: `${shadows.e2}, ${shadows.top}` }]}",
    );
    expect(src("features/chat/QuoteLine.tsx")).toContain(
      "<View style={[styles.bar, ANDROID && styles.barTall, { backgroundColor: c.sunken }]}>",
    );
    // A quiet notice is a hairline with no fill; a failure stands on its tint.
    expect(src("ui/Notice.tsx")).toContain("? { backgroundColor: withAlpha(colors.danger, 0.09) }");
    expect(src("ui/Notice.tsx")).toContain(": { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line2 },");
    expect(src("features/chat/SelectingWords.tsx")).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the component's source, as written
      "<View style={[styles.bar, { backgroundColor: colors.raised, boxShadow: `${shadows.e2}, ${shadows.top}` }]}>",
    );
    // A waiting file: a card on the field's quiet tray (the web's), a document's paper or its picture in it.
    const strip = src("features/chat/AttachmentStrip.tsx");
    expect(strip).toContain("<View style={[styles.card, { backgroundColor: c.chip }]}>");
    expect(strip).toContain("ground={[c.raised, c.chip]}");
    // A plain send until it acts.
    const widget = src("features/dashboards/WidgetScreen.tsx");
    expect(widget).toContain("style={[styles.send, { backgroundColor: ready ? c.ink : c.plate }]}");
    expect(widget).toContain('accessibilityLabel={t("widgets.panel.send")}');
    for (const file of [
      "features/chat/screen/parts.tsx",
      "features/chat/QuoteLine.tsx",
      "ui/Notice.tsx",
      "features/chat/SelectingWords.tsx",
      "features/chat/AttachmentStrip.tsx",
      "features/dashboards/WidgetScreen.tsx",
    ])
      expect(src(file)).not.toMatch(/useFieldGlass|FieldGlass|linePlate/);
  });
});

describe("the conversation fades under the box from its top", () => {
  test("the box's ground starts at its top: no field to measure, no ground moving with it", () => {
    expect(src("features/chat/screen/ChatDock.tsx")).not.toMatch(/dockGroundTop|onFieldHeight|fieldRow/);
    expect(src("features/chat/dock-height.ts")).not.toContain("dockGroundTop");
    expect(src("ui/Composer.tsx")).not.toContain("onFieldHeight");
    // The list still ends where the box starts: nothing about following the end, the place or the keyboard changes.
    expect(src("features/chat/ChatScreen.tsx")).toContain(
      "useListEnd({ keyboard: keyboardAt, box: boxHeight, lift, freeze })",
    );
    expect(src("features/chat/screen/ChatList.tsx")).toContain("contentInsetEndAdjustment={listEnd}");
  });
});
