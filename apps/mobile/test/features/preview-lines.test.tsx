import { beforeEach, expect, mock, test } from "bun:test";
import type { ApiClient, Artifact, ArtifactContent } from "@agenteschat/client";
import { type ComponentType, useEffect, useRef } from "react";
import type { TextProps, ViewProps } from "react-native";
import { settle, show } from "../render";

const lines: TextProps[] = [];
const native = await import("react-native");
const [Text, View] = [native.Text, native.View] as unknown as [ComponentType<TextProps>, ComponentType<ViewProps>];
mock.module("react-native", () => ({
  ...native,
  Text: (props: TextProps) => {
    if (props.numberOfLines === 1) lines.push(props);
    return <Text {...props} />;
  },
  /** Told its size, as the grid needs to know which cells to draw. */
  View: ({ onLayout, ...props }: ViewProps) => {
    // biome-ignore lint/correctness/useExhaustiveDependencies: once, as it mounts
    useEffect(() => {
      onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } } as never);
    }, []);
    return <View {...props} />;
  },
}));
const reanimated = await import("react-native-reanimated");
mock.module("react-native-reanimated", () => ({
  ...reanimated,
  /** What the grid draws follows its camera: read again after each drawing. */
  useAnimatedReaction: (read: () => unknown, react: (now: unknown, before: unknown) => void) => {
    const before = useRef<unknown>(null);
    useEffect(() => {
      const now = read();
      react(now, before.current);
      before.current = now;
    });
  },
}));
beforeEach(() => void lines.splice(0));
const { DriveCard } = await import("../../src/features/drive/DriveCard");
const { WorkbookView } = await import("../../src/features/live-files/spreadsheet/WorkbookView");

const LONG = "if (!cart.items.length) return";
/** The Drive's card of a file of mine with this in it. */
const card = (content: ArtifactContent) => {
  const author = { type: "person", id: "u-walter" } as const;
  const when = "2026-01-05T12:00:00.000Z";
  const file: Artifact = {
    id: "file",
    kind: content.kind,
    title: "File",
    version: 1,
    channelId: null,
    threadId: null,
    createdBy: author,
    updatedBy: author,
    createdAt: when,
    updatedAt: when,
    canEdit: true,
    untrusted: false,
    audience: { kind: "workspace" },
  };
  return {
    ui: <DriveCard artifact={file} wide />,
    server: (api: ApiClient) => {
      api.artifacts.get = async () => ({ ...file, shownVersion: 1, content });
    },
  };
};
const sheet = { sheet: "A", sheets: 1, rows: [[LONG]], widths: [100], bold: [[false]] };
const cells = [{ r: 0, c: 0, v: LONG }];

test.each([
  ["a document's card", card({ kind: "document", markdown: `Notes\n\n${LONG}` })],
  ["a table's card", card({ kind: "table", columns: ["Line"], rows: [[LONG]] })],
  ["a change's card", card({ kind: "diff", files: [{ path: "cart.ts", patch: `@@ -0,0 +1 @@\n+${LONG}` }] })],
  ["a spreadsheet's card", card({ kind: "spreadsheet", preview: sheet } as never)],
  ["a spreadsheet's cell", { ui: <WorkbookView workbook={{ sheets: [{ name: "A", rows: 5, cols: 3, cells }] }} /> }],
])(
  "%s cuts a long line at its box's edge, never at a whole word or with an ellipsis",
  async (_what, { ui, ...how }) => {
    await show(ui, how);
    await settle();
    const drawn = lines
      .filter((p) => [p.children].flat().includes(LONG))
      .map((p) => ({ width: native.StyleSheet.flatten(p.style)?.width, mode: p.ellipsizeMode }));
    // Far wider than any box here: one line with an `ellipsizeMode` dropped the words that didn't fit on Android.
    expect(drawn).toContainEqual({ width: 4000, mode: undefined });
  },
);
