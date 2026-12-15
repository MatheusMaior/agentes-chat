import type { SearchHit } from "@agenteschat/client";
import { hitText } from "@agenteschat/client/lib/media";
import { markTerms } from "@agenteschat/client/lib/search-filters";
import { memo, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { LIST_AVATAR, LIST_PREVIEW, LIST_TITLE_VARIANT, ListRow, SectionHeader, Text, type TextVariant } from "@/ui";
import { withAlpha } from "@/ui/palette";
import { Face } from "../shared/Face";
import { useColors, useWhen } from "../shared/hooks";
import { previewOf } from "../shared/logic";
import { Tile } from "../shared/parts";
import { resultPage, searchPreview } from "./logic";

/** Search hits and matching names use the same highlight, in the surrounding line's type. */
function MarkedTerms({ text, terms, variant }: { text: string; terms: readonly string[]; variant: TextVariant }) {
  const c = useColors();
  if (terms.length === 0) return text;
  const mark = { backgroundColor: withAlpha(c.info, 0.22) };
  return markTerms(text, terms).map((part, k) =>
    part.mark ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: segments of one fixed text
      <Text key={k} variant={variant} tone="ink" style={mark}>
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

/** Every category uses the same full-width row. Only its own disclosure opens and a new search closes it. */
export const ResultGroup = memo(function ResultGroup({ title, query, items, terms }: GroupProps) {
  const { t } = useTranslation();
  const when = useWhen();
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  if (expandedFor !== null && expandedFor !== query) setExpandedFor(null);
  if (!items.length) return null;
  const expanded = expandedFor === query;
  const { shown, folds } = resultPage(items, expanded);
  return (
    <View>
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
              title={
                <Text variant={LIST_TITLE_VARIANT} numberOfLines={1}>
                  <MarkedTerms text={item.label} terms={terms} variant={LIST_TITLE_VARIANT} />
                </Text>
              }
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
                <Tile icon="doc" size={LIST_AVATAR} />
              ) : hit.author ? (
                <Face who={hit.author} size={LIST_AVATAR} live={false} />
              ) : (
                <Tile icon={hit.kind === "action" ? "reply" : "chat"} size={LIST_AVATAR} />
              )
            }
            title={context}
            time={time}
            sub={
              <Text variant="small" tone="muted" numberOfLines={2} style={LIST_PREVIEW}>
                <MarkedTerms text={preview.text} terms={preview.marks} variant="small" />
              </Text>
            }
            accessibilityLabel={[context, time, preview.text].filter(Boolean).join(", ")}
          />
        );
      })}
    </View>
  );
});
