import { type RecentPlace, usePrefetchConversation } from "@agenteschat/client";
import { listTime } from "@agenteschat/client/lib/format";
import { previewBody } from "@agenteschat/client/lib/message-body";
import { recentDid, recentFace, recentName, recentWhere } from "@agenteschat/client/lib/recents";
import { useTranslation } from "react-i18next";
import { ListRow, Text, useRowSize } from "@/ui";
import { router } from "@/ui/navigation";
import { recentHref } from "../links/logic";
import { Face } from "../shared/Face";
import { useDirectory, useNow, useOrgId } from "../shared/hooks";
import { ChannelTile, Tile } from "../shared/parts";
import { chatPress, openChatRow } from "./push";
import { useChatOpener } from "./split";

const KIND_ICON = { task: "issue", file: "file", code: "code", dm: "message" } as const;

/**
 * A place I was, on any device (`GET …/recents`), in the list's own row: its face (the DM's other one, else whoever
 * else wrote there last; else the channel's faces or the kind's tile), its name and when I was there, where it lives
 * and what I did, and its last line. Unread when someone wrote after me. Beside an open conversation (ADR 0212) a
 * conversation opens in the split's pane; a task, a file or a code session on its own screen. `roomy`: over a list of
 * conversations, in their own row's measures (unsaid, its page's).
 */
export function RecentPlaceRow({
  place: p,
  divider,
  roomy,
}: {
  place: RecentPlace;
  divider?: boolean;
  roomy?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const now = useNow(60_000);
  const { open, inPane } = useOpenRecent();
  const prefetch = usePrefetchConversation(useOrgId());
  const face = recentFace(p);
  const last = p.lastMessage;
  const line = last ? previewBody(t, last.excerpt, last.meta, last.mediaKind) : null;
  const lead = last && !last.mine && last.author.type !== "app" ? dir.nameOf(last.author) : null;
  const where = `${recentWhere(t, p)} · ${recentDid(t, p, now)}`;
  const size = useRowSize(roomy).avatar;
  const leading = face ? (
    <Face who={face} size={size} live={false} />
  ) : p.kind === "channel" || p.kind === "thread" ? (
    <ChannelTile channelId={p.channelId} size={size} />
  ) : (
    <Tile icon={KIND_ICON[p.kind]} size={size} />
  );
  return (
    <ListRow
      roomy={roomy}
      divider={divider}
      unread={p.unread}
      leading={leading}
      title={recentName(p)}
      time={listTime(t, i18n.language, p.at, new Date(now))}
      over={
        <Text variant="footnote" tone="faint" numberOfLines={1}>
          {where}
        </Text>
      }
      {...(line ? { sub: lead ? t("threads.lastLine", { name: lead, text: line }) : line, subLines: 1 } : {})}
      accessibilityRole="button"
      accessibilityLabel={[recentName(p), where, p.unread ? t("recents.unread") : null].filter(Boolean).join(", ")}
      opens={!inPane(p)}
      {...chatPress}
      onTouchStart={isChat(p) ? () => prefetch(p.channelId, p.threadId) : undefined}
      onPress={() => open(p)}
    />
  );
}

const isChat = (p: RecentPlace) => p.kind === "channel" || p.kind === "dm" || p.kind === "thread";

/** Opens a place I was: a conversation in the split's pane beside the list (ADR 0212), anything else on its screen. */
export function useOpenRecent() {
  const opener = useChatOpener();
  const inPane = (p: RecentPlace) => Boolean(opener && isChat(p));
  const open = (p: RecentPlace) => {
    if (opener && isChat(p)) return opener.open({ channelId: p.channelId, threadId: p.threadId });
    const follow = () => router.push(recentHref(p));
    // Resume the same conversation as its regular row. Deep links to a thread, a task, a file or
    // a coding session still carry the full destination.
    if ((p.kind === "dm" || p.kind === "channel") && !p.threadId) return openChatRow(p.channelId, follow);
    follow();
  };
  return { open, inPane };
}
