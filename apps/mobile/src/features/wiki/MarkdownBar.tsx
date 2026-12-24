import { prefixLines, wrapSelection } from "@agenteschat/client/lib/wiki";
import { useTranslation } from "react-i18next";
import { Keyboard, Pressable, StyleSheet, View } from "react-native";
import { Icon, type IconName, Text } from "@/ui";
import { useColors } from "../shared/hooks";

/** A selection in a text field. */
export type Sel = { start: number; end: number };

/**
 * The bar over the keyboard while writing Markdown (a wiki page, a task's description): negrito, itálico, título,
 * lista, tarefa, `[[link]]` (`link`), código, and hiding the keyboard. Each tool hands `apply` the text and selection
 * it makes.
 */
export function MarkdownBar({
  body,
  sel,
  apply,
  link = true,
}: {
  body: string;
  sel: Sel;
  apply: (r: { text: string; start: number; end: number }) => void;
  link?: boolean;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const tools: { key: string; label: string; icon?: IconName; text?: string; run: () => void }[] = [
    {
      key: "bold",
      label: t("wiki.editor.bold"),
      text: "B",
      run: () => apply(wrapSelection(body, sel.start, sel.end, "**", "**", t("wiki.editor.boldText"))),
    },
    {
      key: "italic",
      label: t("wiki.editor.italic"),
      text: "I",
      run: () => apply(wrapSelection(body, sel.start, sel.end, "_", "_", t("wiki.editor.italicText"))),
    },
    {
      key: "heading",
      label: t("wiki.editor.heading"),
      text: "H",
      run: () => apply(prefixLines(body, sel.start, sel.end, "## ")),
    },
    {
      key: "list",
      label: t("wiki.editor.list"),
      icon: "list",
      run: () => apply(prefixLines(body, sel.start, sel.end, "- ")),
    },
    {
      key: "task",
      label: t("wiki.editor.task"),
      icon: "checkc",
      run: () => apply(prefixLines(body, sel.start, sel.end, "- [ ] ")),
    },
    ...(link
      ? [
          {
            key: "link",
            label: t("wiki.editor.link"),
            text: "[[ ]]",
            run: () => apply(wrapSelection(body, sel.start, sel.end, "[[", "]]", "")),
          },
        ]
      : []),
    {
      key: "code",
      label: t("wiki.editor.code"),
      icon: "code",
      run: () => apply(wrapSelection(body, sel.start, sel.end, "`", "`", t("wiki.editor.codeSample"))),
    },
  ];
  return (
    <View style={[styles.bar, { borderTopColor: c.line2, paddingBottom: 6 }]}>
      {tools.map((tool) => (
        <Pressable
          key={tool.key}
          accessibilityRole="button"
          accessibilityLabel={tool.label}
          onPress={tool.run}
          hitSlop={4}
          style={({ pressed }) => [styles.tool, pressed && { backgroundColor: c.sunken }]}
        >
          {tool.icon ? (
            <Icon name={tool.icon} size={20} color={c.ink2} />
          ) : (
            <Text
              variant="callout"
              style={[styles.toolText, { color: c.ink2 }, tool.key === "italic" && styles.italic]}
            >
              {tool.text}
            </Text>
          )}
        </Pressable>
      ))}
      <View style={styles.grow} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("mobile.wiki.hideKeyboard")}
        onPress={() => Keyboard.dismiss()}
        hitSlop={4}
        style={({ pressed }) => [styles.tool, pressed && { backgroundColor: c.sunken }]}
      >
        <Icon name="keyboard" size={20} color={c.ink2} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingHorizontal: 8,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  tool: {
    minWidth: 38,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  toolText: { fontWeight: "700" },
  italic: { fontStyle: "italic", fontWeight: "500" },
});
