import { type CodingFile, linesOf, type SentNote } from "@agenteschat/client";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, Disclosure, Icon, ItemRows, RADIUS, RowPressable, Text } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { useColors } from "../../shared/hooks";
import { splitPath } from "../logic";
import { shownFiles } from "./flow";
import { LineCounts } from "./SessionParts";

/** What a session changed, a row per file. A tap opens the file's change on a screen of its own. */
export function FileRows({
  files,
  total,
  notes,
  onOpen,
}: {
  files: readonly CodingFile[];
  total: number;
  notes: ReadonlyMap<string, SentNote[]>;
  onOpen: (path: string) => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const [every, setEvery] = useState(false);
  const { shown, more } = shownFiles(files, total, every);
  return (
    <View style={styles.section}>
      <View style={styles.head} accessibilityRole="header">
        <Text variant="cardTitle">{t("coding.session.changed", { count: total })}</Text>
        <LineCounts {...linesOf(files)} />
      </View>
      <View style={[styles.card, { borderColor: c.line2 }]}>
        <ItemRows>
          {shown.map((file) => (
            <FileRow key={file.path} file={file} notes={notes.get(file.path)?.length ?? 0} onOpen={onOpen} />
          ))}
        </ItemRows>
      </View>
      {more > 0 ? (
        <Button
          variant="text"
          size="sm"
          muted
          label={every ? t("coding.session.fewerFiles") : t("coding.session.moreFiles", { count: more })}
          expanded={every}
          onPress={() => setEvery(!every)}
        />
      ) : null}
    </View>
  );
}

function FileRow({ file, notes, onOpen }: { file: CodingFile; notes: number; onOpen: (path: string) => void }) {
  const { t } = useTranslation();
  const c = useColors();
  const { name, dir } = splitPath(file.path);
  const mark = file.change === "create" ? "created" : file.change === "delete" ? "deleted" : null;
  const under = [dir, mark && t(`coding.session.${mark}`)].filter(Boolean).join(" · ");
  return (
    <RowPressable
      onPress={() => onOpen(file.path)}
      accessibilityRole="button"
      accessibilityLabel={[
        name,
        under,
        `+${file.additions} −${file.deletions}`,
        notes ? t("coding.session.comments", { count: notes }) : "",
      ]
        .filter(Boolean)
        .join(", ")}
      style={styles.row}
    >
      <View style={styles.words}>
        <Text variant="subhead" style={mark === "deleted" ? [styles.gone, { color: c.muted }] : null}>
          {name}
        </Text>
        {under ? <Text variant="footnote">{under}</Text> : null}
      </View>
      {notes > 0 ? (
        <View style={styles.notes}>
          <Icon name="comment" size={14} color={c.muted} />
          <Text variant="footnote">{notes}</Text>
        </View>
      ) : null}
      <LineCounts {...file} />
      <Disclosure />
    </RowPressable>
  );
}

const styles = StyleSheet.create({
  section: { gap: SPACE[2] },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
  card: { borderRadius: RADIUS.lg, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[3],
    paddingHorizontal: SPACE[4],
    paddingVertical: SPACE[3],
  },
  words: { flex: 1, minWidth: 0 },
  notes: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  gone: { textDecorationLine: "line-through" },
});
