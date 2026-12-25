import type { SearchHit } from "@agenteschat/client";
import { hitText } from "@agenteschat/client/lib/media";
import { markTerms } from "@agenteschat/client/lib/search-filters";
import { memo, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { LIST_PREVIEW, ListRow, SectionHeader, Text, useRowSize, weights } from "@/ui";
import { Face } from "../shared/Face";
import { useWhen } from "../shared/hooks";
import { previewOf } from "../shared/logic";
import { Tile } from "../shared/parts";
import { resultPage, searchPreview } from "./logic";

/** The words looked for stand in the ink in a quiet line, as what is new does in the lists of conversations. */
function LitWords({ text, terms }: { text: string; terms: readonly string[] }) {
  if (terms.length === 0) return text;
  return markTerms(text, terms).map((part, k) =>
    part.mark ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: segments of one fixed text
      <Text key={k} variant="small" tone="ink" style={[LIST_PREVIEW, styles.lit]}>
        {part.text}
      </Text>
    ) : (
      part.text
    ),
  );
}

interface Target {
  onPress: () => void;
  onWarm?: () => void;
}

export interface NamedResult extends Target {
  key: string;
  leading: ReactNode;
  label: string;
  hint?: string;
}

interface HitResult extends Target {
  hit: SearchHit;
  /** A filtered search already names the conversation in its section heading. */
  channel?: string;
}

interface GroupProps {
  title: string;
  query: string;
  terms: readonly string[];
  items: (NamedResult | HitResult)[];
}

/**
 * A group's first rows and its header, with how many it has and, past `limit`, what opens it whole; a new search folds
 * it again. No header with nothing found.
 */
export function useFolded<T>(title: string, query: string, items: T[], limit?: number) {
  const { t } = useTranslation();
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  if (expandedFor !== null && expandedFor !== query) setExpandedFor(null);
  const expanded = expandedFor === query;
  const { shown, folds } = resultPage(items, expanded, limit);
  const header = items.length ? (
    <SectionHeader
      title={title}
      count={items.length}
      action={
        folds
          ? {
              label: expanded ? t("folded.less") : t("mobile.activity.more"),
              chevron: false,
              expanded,
              onPress: () => setExpandedFor(expanded ? null : query),
            }
          : null
      }
    />
  ) : null;
  return { shown, header };
}

/** Every category uses the same full-width row. Only its own disclosure opens and a new search closes it. */
export const ResultGroup = memo(function ResultGroup({ title, query, items, terms }: GroupProps) {
  const { t } = useTranslation();
  const when = useWhen();
  const { avatar } = useRowSize();
  const { shown, header } = useFolded(title, query, items);
  if (!header) return null;
  return (
    <View>
      {header}
      {shown.map((item, i) => {
        const row = {
          divider: i > 0,
          onTouchStart: item.onWarm,
          onPress: item.onPress,
          accessibilityRole: "button" as const,
        };
        if (!("hit" in item)) {
          return (
            <ListRow
              {...row}
              key={item.key}
              leading={item.leading}
              title={item.label}
              sub={item.hint}
              subLines={1}
              accessibilityLabel={[item.label, item.hint].filter(Boolean).join(", ")}
            />
          );
        }
        // The same columns for a file, a message or a team action. The match has both lines below the time.
        const { hit, channel } = item;
        const file = hit.kind === "file";
        const author = hit.author?.name;
        const where = channel ? `#${channel}` : null;
        const who = author && where ? `${author} ${t("mobile.chats.waitIn", { where })}` : author || where;
        const context = who || (file ? t("mobile.chat.file") : t("channel.unknownPerson"));
        const time = when.short(hit.createdAt);
        const preview = file
          ? { text: hit.title || t("mobile.chat.file"), marks: terms }
          : searchPreview(hitText(t, hit) || previewOf(hit.title), terms);
        return (
          <ListRow
            {...row}
            key={hit.sourceId}
            leading={
              file ? (
                <Tile icon="doc" size={avatar} />
              ) : hit.author ? (
                <Face who={hit.author} size={avatar} live={false} />
              ) : (
                <Tile icon={hit.kind === "action" ? "reply" : "chat"} size={avatar} />
              )
            }
            title={context}
            time={time}
            sub={
              <Text variant="small" tone="muted" numberOfLines={2} style={LIST_PREVIEW}>
                <LitWords text={preview.text} terms={preview.marks} />
              </Text>
            }
            accessibilityLabel={[context, time, preview.text].filter(Boolean).join(", ")}
          />
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  lit: { fontWeight: weights.semibold },
});
