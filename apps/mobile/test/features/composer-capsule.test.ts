import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chatScreenSource } from "./chat-screen-source";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

test("the '+' at the capsule's start and the quiet buttons inside it on the neutral fill, on both systems", () => {
  const composer = src("ui/Composer.tsx");
  // In the capsule, before the words, the field's start inset as at its end; no circle beside the field on Android.
  const field = composer.slice(composer.indexOf("styles.field,"), composer.indexOf("{mediaButton ? ("));
  expect(field).toContain("{stacked ? null : plus}");
  expect(field).toContain(
    "{ paddingLeft: onPlus ? INSET : 16, paddingRight: button || mediaButton || mic ? INSET : 14 },",
  );
  expect(composer).not.toContain("styles.row");
  expect(composer).not.toContain("plus: {");
  // The "+" and the stickers: the send button's size on the neutral fill, their glyphs quiet.
  expect(composer.match(/style=\{\[styles\.media, \{ backgroundColor: colors\.chip \}\]\}/g)).toHaveLength(2);
  expect(composer).toContain("media: { width: SEND, height: SEND, borderRadius: SEND / 2 },");
  // One line: the words and the buttons on one center line, the capsule as round as it is tall.
  expect(composer).toContain("minHeight: FIELD,");
  expect(composer).toContain("borderRadius: FIELD / 2,");
});

test("the capsule is 50 tall on iOS around 34-point buttons, 52 on Android around Material's 40dp ones", () => {
  const composer = src("ui/Composer.tsx");
  expect(composer).toContain("const FIELD = ANDROID ? 52 : 50;");
  expect(composer).toContain("const SEND = ANDROID ? 40 : 34;");
  expect(composer).toContain("const INSET = (FIELD - SEND) / 2;");
  expect(composer).toContain("const FIELD_GAP = 8;");
  // One line of words fills the same 34 as the buttons on iOS (6 over and under the line).
  expect(composer).toContain("const IOS_PAD_V = 6;");
  // What lines up with the field reads its columns: the working line over it, a take's words.
  expect(composer).toContain("export const FIELD_COLUMNS = { inset: INSET, button: SEND, gap: FIELD_GAP } as const;");
  const voice = src("features/voice/useVoiceComposer.tsx");
  expect(voice).toContain("const MIC = FIELD_COLUMNS.button;");
  expect(voice).toContain("const LEAD = COMPOSER_FIELD;");
  expect(voice).toContain("const INSET = FIELD_COLUMNS.inset;");
  expect(voice).toContain("paddingLeft: FIELD_COLUMNS.inset + FIELD_COLUMNS.button + FIELD_COLUMNS.gap,");
});

test("on Android the capsule uses Material's icon buttons", () => {
  const composer = src("ui/Composer.tsx");
  // 24dp glyphs in the 40dp buttons: send, the stickers, the "+" and the formatting bar's.
  expect(composer).toContain("const ANDROID_GLYPH = 24;");
  // The send glyph is Google's paper plane there (the icon table's `send`).
  expect(composer).toContain('<Icon name="send" size={ANDROID ? ANDROID_GLYPH : 18} color={onFill} />');
  expect(composer).toContain('<Icon name="sticker" size={ANDROID ? ANDROID_GLYPH : 20} color={colors.muted} />');
  expect(composer).toContain('<Icon name="plus" size={ANDROID ? ANDROID_GLYPH : 20} color={colors.ink2} />');
  expect(composer).toContain("<Icon name={kind} size={ANDROID ? ANDROID_GLYPH : 20} color={colors.ink2} />");
  // The send button's press: Material's state layer in its glyph's color, kept in the circle.
  expect(composer).toContain("android_ripple={rippleOf(withAlpha(onFill, 0.2), { foreground: true })}");
  // The mic: the same 24.
  expect(src("features/voice/useVoiceComposer.tsx")).toContain("const GLYPH = ANDROID ? 24 : 20;");
  // The way back to the latest messages: Material's 24dp glyph.
  expect(src("features/chat/screen/parts.tsx")).toContain(
    '<Icon name="down" size={ANDROID ? 24 : 20} color={colors.ink2} />',
  );
});

test("on Android each control's own box holds its slop: a touch outside a view's box never reaches inside it there", () => {
  const composer = src("ui/Composer.tsx");
  // The send button's, the stickers' and the mic's boxes in the field; the "+" reaches the field's edge with its own.
  expect(composer).toContain("const BOX_SLOP = ANDROID ? INSET : undefined;");
  expect(composer.match(/hitSlop=\{BOX_SLOP\}/g)).toHaveLength(3);
  const plus = composer.slice(composer.indexOf("const PlusButton = memo("), composer.indexOf("function HoldRing("));
  expect(plus).toContain("hitSlop={INSET}");
  // The formatting bar: 40dp buttons 8 apart in a 48dp bar, each a 48dp target of its own.
  expect(composer).toContain("const FORMAT_GAP = ANDROID ? 8 : 2;");
  expect(composer).toContain("const FORMAT_SLOP = ANDROID ? 4 : { top: 4, bottom: 4 };");
  expect(composer).toContain("const FORMAT_BUTTON = ANDROID ? 40 : 36;");
  // "Enviar como arquivo": its line in a 48dp box of its own, with Material's press.
  expect(composer).toContain("hitSlop={ANDROID ? undefined : 13}");
  expect(composer).toContain("asFile: { paddingVertical: AS_FILE_PAD },");
  // The way back: a 48 box around its 40 circle, the layout keeping the 40.
  const parts = src("features/chat/screen/parts.tsx");
  expect(parts).toContain("style={ANDROID ? styles.jumpBox : undefined}");
  expect(parts).toContain("margin: -JUMP_SLOP,");
  // A waiting file's ×: in Material's 48 target, whose air its column takes back, so its circle sits 8 from the edge.
  expect(src("features/chat/AttachmentStrip.tsx")).toContain(
    'const X_AIR = Platform.OS === "android" ? (TOUCH - TOOL_H) / 2 : 0;',
  );
});

test("the hold's ring on Android is plain vector drawing, never a Skia texture view", () => {
  const composer = src("ui/Composer.tsx");
  expect(composer).toMatch(
    /\{ANDROID \? \(\s*<HoldRing ring=\{ring\} track=\{colors\.line2\} ink=\{fill\} \/>\s*\) : \(\s*<Canvas style=\{styles\.ring\}/,
  );
  const ring = composer.slice(composer.indexOf("function HoldRing("), composer.indexOf("const SendButton = memo("));
  expect(ring).toContain("strokeDashoffset: RING_LENGTH * (1 - ring.value),");
  expect(ring).not.toContain("<Canvas");
  // Around the button, 4 past it on every side, on both.
  expect(composer).toContain("const RING = SEND + 8;");
});

test("the capsule sits 16 from the screen's sides, and what lines up with it follows", () => {
  const chat = chatScreenSource();
  expect(chat).toContain("const DOCK_SIDE = 16;");
  expect(chat).toContain("composer: { paddingHorizontal: DOCK_SIDE, paddingTop: BOX_TOP },");
  expect(chat).toContain("float: { paddingHorizontal: DOCK_SIDE },");
  // The way back to the latest messages, centered over the capsule's last button: 5 in on iOS (8 + (34 − 40) / 2),
  // 6 on Android (6 + (40 − 40) / 2).
  expect(chat).toContain('jumpAt: { alignSelf: "flex-end", marginRight: DOCK_SIDE + JUMP_END, marginBottom: 10 },');
  expect(chat).toContain("export const JUMP_END = FIELD_COLUMNS.inset + (FIELD_COLUMNS.button - JUMP) / 2;");
});
