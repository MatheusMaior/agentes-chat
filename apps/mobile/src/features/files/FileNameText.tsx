import { cutShape, nameShape } from "@agenteschat/ui/file-name";
import { useState } from "react";
import { StyleSheet, type TextLayoutEvent, View } from "react-native";
import { Text, type TextProps } from "@/ui";
import { type CutSearch, cutSearch, measuredCut, nameText, nextCut } from "./logic";

/** Unseen, and never read by a screen reader: the copy laid out to measure. */
const HIDDEN = {
  pointerEvents: "none",
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const;

interface Trial extends CutSearch {
  /** The name, its lines and the width it was measured for. */
  of: string;
  /** The cut measured now (the letters it keeps, `cutShape`); null: the whole name. Once done, the one shown. */
  keep: number | null;
  done: boolean;
}

const fresh = (of: string): Trial => ({ of, keep: null, fit: 0, over: 0, done: false });

/**
 * A file's name in at most `lines` lines, as the web's card draws it (the kit's `FileName`): whole when it fits, else
 * cut in the middle with its end and extension kept (`cutShape`), the longest cut that fits. Measured off screen at its
 * own width as the web's is: the whole name first, then cuts halving what is left (`nextCut`). Until then the whole
 * name, cut at its end by the system. A screen reader has the whole name from the card.
 */
export function FileNameText({
  name,
  lines,
  ...props
}: Omit<TextProps, "children" | "numberOfLines"> & { name: string; lines: number }) {
  const [width, setWidth] = useState(0);
  const of = `${lines}:${width}:${name}`;
  const [trial, setTrial] = useState<Trial>(() => fresh(of));
  // The last name drawn whole or cut, shown while a new width or line count is measured.
  const [shown, setShown] = useState<{ name: string; text: string } | null>(null);
  const now = trial.of === of ? trial : fresh(of);
  const tried = nameText(now.keep === null ? nameShape(name) : cutShape(name, now.keep));
  const text = now.done ? tried : shown?.name === name ? shown.text : nameText(nameShape(name));
  const measured = (e: TextLayoutEvent) => {
    if (now.done || width <= 0) return;
    const fits = e.nativeEvent.lines.length <= lines;
    if (now.keep === null && fits) {
      setTrial({ ...now, done: true });
      setShown({ name, text: tried });
      return;
    }
    const search = now.keep === null ? cutSearch(name) : measuredCut(now, now.keep, fits);
    const keep = nextCut(search);
    if (keep !== null) return setTrial({ ...now, ...search, keep });
    setTrial({ ...now, ...search, keep: search.fit, done: true });
    setShown({ name, text: nameText(cutShape(name, search.fit)) });
  };
  return (
    <View>
      <Text
        {...props}
        numberOfLines={lines}
        onLayout={(e) => {
          const next = Math.round(e.nativeEvent.layout.width);
          if (next !== width) setWidth(next);
        }}
      >
        {text}
      </Text>
      {width > 0 && !now.done ? (
        <View style={styles.probe} {...HIDDEN}>
          {/* Laid out anew for each cut: two cuts can read the same (their ends trimmed), and a text that didn't change
              isn't laid out again, which would leave the search waiting. */}
          <Text key={`${now.of}|${now.keep}`} {...props} onTextLayout={measured}>
            {tried}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  probe: { position: "absolute", top: 0, left: 0, right: 0, opacity: 0 },
});
