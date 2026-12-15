import {
  useChannels,
  useDms,
  useDuplicateChannel,
  useMarkChannelRead,
  useMarkChannelUnread,
  useMuteChannel,
} from "@agenteschat/client";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import { managesChannel } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { ArchiveAgentSheet } from "../agents/ArchiveAgentSheet";
import { openAgentDelete } from "../agents/DeleteAgentScreen";
import type { ConversationRow } from "../chats/logic";
import { usePins } from "../chats/pins";
import { chatHref } from "../links/logic";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { ActionList, ChannelTile } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";
import { readAction, sectorHref } from "./logic";

const NO_CHANNELS: never[] = [];
const NO_DMS: never[] = [];

/** One of a row's long press actions: the app's sheet shows `icon`, iOS's own menu the SF Symbol `symbol`. */
export interface RowAction {
  key: "read" | "pin" | "mute" | "move" | "duplicate" | "archive" | "delete";
  icon: "check" | "circle" | "star" | "mute" | "list" | "copy" | "archive" | "trash";
  symbol:
    | "checkmark.message"
    | "message.badge"
    | "star"
    | "star.slash"
    | "speaker.slash"
    | "folder"
    | "plus.square.on.square"
    | "archivebox"
    | "trash";
  label: string;
  /** Red, in the sheet and in iOS's menu: Apagar agente. */
  danger?: boolean;
  run: () => void;
}

/**
 * The long press of a conversation on the home (its row, or its face on the strip of Favoritos), as a short sheet:
 * "Marcar como lida" while unread, "Marcar como não lida" once read when someone else wrote last, as the web's right
 * click; "Adicionar aos favoritos" or "Tirar dos favoritos" (a channel, an agent's or a person's DM), a channel's
 * "Mute" or "Unmute", a channel's "Mover para a seção", the person's own sections (ADR 0260), "Duplicar canal" for who
 * manages it, and an agent's "Arquivar agente" (with Desfazer) and "Apagar agente" for who manages it, never the right
 * hand, as the web's right click. The same actions fill iOS's own menu under the conversation's preview.
 */
export function useRowMenus() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const sheet = useSheet();
  const channels = useChannels(orgId).data ?? NO_CHANNELS;
  // Every row asks for its channel: by id, made once per list.
  const channelsById = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels]);
  const dms = useDms(orgId).data ?? NO_DMS;
  const dmsById = useMemo(() => new Map(dms.map((d) => [d.channelId, d])), [dms]);
  const dir = useDirectory();
  const pins = usePins();
  const { org } = useOrg();
  const meId = useMeId();
  const toast = useToast();
  const duplicate = useDuplicateChannel(orgId);
  const { mutate: muteChannel } = useMuteChannel(orgId);
  const { mutate: markRead } = useMarkChannelRead(orgId);
  const { mutate: markUnread } = useMarkChannelUnread(orgId);
  // An agent's DM: Arquivar agente asks first, in its sheet (what depends on the agent and who takes it over).
  const archiveAgent = (agent: { id: string; name: string }) =>
    sheet.open(<ArchiveAgentSheet agent={agent} onDone={() => sheet.close()} />);
  // What a row pins or takes off (a channel, an agent's or a person's DM); null for one that has no pin, or a channel
  // not in the list.
  const pinOf = (r: ConversationRow) => {
    if (r.kind === "channel")
      return channelsById.has(r.channelId) ? { kind: "channels" as const, id: r.channelId } : null;
    if (r.kind === "dm")
      return { kind: r.with.type === "agent" ? ("agents" as const) : ("people" as const), id: r.with.id };
    return null;
  };
  // What a row's long press offers: add it to Favoritos or take it off, mute a channel or move it to another
  // section. Include mute for VoiceOver too: a swipe's hidden pane is not a separate focus stop.
  const rowActions = (r: ConversationRow): RowAction[] => {
    const channel = r.kind === "channel" ? channelsById.get(r.channelId) : undefined;
    // Who manages the agent takes it out of the team from here, as from its page; the right hand stays.
    const agent = r.kind === "dm" && r.with.type === "agent" ? dir.agentById.get(r.with.id) : undefined;
    const leaves = agent && managesAgent(agent) && !isRightHand(agent) ? agent : undefined;
    const pin = pinOf(r);
    if (!pin) return [];
    const pinned = pins.isPinned(pin.kind, pin.id);
    const muted = r.kind === "channel" && r.muted === true;
    const last = r.kind === "dm" ? dmsById.get(r.channelId)?.lastMessage : channel?.lastMessage;
    const marks = readAction(r.unread, last, meId, muted);
    const read: RowAction[] =
      marks === "read"
        ? [
            {
              key: "read",
              icon: "check",
              symbol: "checkmark.message",
              label: t("contextMenu.markRead"),
              run: () => markRead(r.channelId),
            },
          ]
        : marks === "unread"
          ? [
              {
                key: "read",
                icon: "circle",
                symbol: "message.badge",
                label: t("contextMenu.markUnread"),
                run: () => markUnread(r.channelId),
              },
            ]
          : [];
    return [
      ...read,
      {
        key: "pin",
        icon: "star",
        symbol: pinned ? "star.slash" : "star",
        label: pinned ? t("sidebarFavorites.remove") : t("sidebarFavorites.add"),
        run: () => pins.toggle(pin.kind, pin.id),
      },
      ...(channel
        ? [
            {
              key: "mute" as const,
              icon: "mute" as const,
              symbol: "speaker.slash" as const,
              label: t(muted ? "mobile.chats.swipe.unmute" : "mobile.chats.swipe.mute"),
              run: () => muteChannel({ channelId: channel.id, muted: !muted }),
            },
          ]
        : []),
      ...(channel
        ? [
            {
              key: "move" as const,
              icon: "list" as const,
              symbol: "folder" as const,
              label: t("sidebarSections.moveTo"),
              run: () => router.push(sectorHref(channel.id)),
            },
          ]
        : []),
      ...(channel && managesChannel(channel, meId, org)
        ? [
            {
              key: "duplicate" as const,
              icon: "copy" as const,
              symbol: "plus.square.on.square" as const,
              label: t("channel.duplicate"),
              run: () =>
                duplicate.mutate(channel.id, {
                  onSuccess: ({ channel: copy, left }) => {
                    toast({
                      title: t(modeKey(org, "channel.duplicated"), { channel: copy.name }),
                      ...(left > 0 ? { subtitle: t("channel.duplicatedLeft", { count: left }) } : {}),
                    });
                    router.push(chatHref(copy.id));
                  },
                  onError: (e) => toast({ title: errorText(t, e), icon: "x" }),
                }),
            },
          ]
        : []),
      ...(leaves
        ? [
            {
              key: "archive" as const,
              icon: "archive" as const,
              symbol: "archivebox" as const,
              label: t("contextMenu.archiveAgent"),
              run: () => archiveAgent(leaves),
            },
            {
              key: "delete" as const,
              icon: "trash" as const,
              symbol: "trash" as const,
              label: t("contextMenu.deleteAgent"),
              danger: true,
              run: () => openAgentDelete(leaves.id),
            },
          ]
        : []),
    ];
  };
  const rowMenu = (r: ConversationRow) => {
    const actions = rowActions(r);
    if (actions.length === 0) return;
    const channel = r.kind === "channel" ? channelsById.get(r.channelId) : undefined;
    sheet.open(
      <>
        <SheetTitle
          {...(channel ? { leading: <ChannelTile channelId={channel.id} size={40} /> } : {})}
          title={channel ? `#${channel.name}` : r.kind === "dm" ? dir.nameOf(r.with) : ""}
        />
        <ActionList
          items={actions.map((a) => ({
            key: a.key,
            icon: a.icon,
            label: a.label,
            ...(a.danger ? { danger: true } : {}),
            onPress: () => {
              sheet.close();
              a.run();
            },
          }))}
        />
      </>,
    );
  };
  // One function for every render (the rows are memoized), always running the latest menu.
  const latest = useRef({ rowMenu, rowActions });
  latest.current = { rowMenu, rowActions };
  const openRowMenu = useCallback((r: ConversationRow) => latest.current.rowMenu(r), []);
  const rowActionsOf = useCallback((r: ConversationRow) => latest.current.rowActions(r), []);
  // The swipe's words for a row: its menu's pin action's, without making the whole menu; null: none.
  const pinLabelOf = (r: ConversationRow) => {
    const pin = pinOf(r);
    if (!pin) return null;
    return pins.isPinned(pin.kind, pin.id) ? t("sidebarFavorites.remove") : t("sidebarFavorites.add");
  };
  return { openRowMenu, rowActionsOf, pinLabelOf };
}

/** Whether I may change this channel (its ⋯ sheet shows "reply in threads" then): who manages it, its creator. */
export function useMovesChannel(channelId: string) {
  const orgId = useOrgId();
  const { org } = useOrg();
  const meId = useMeId();
  const channel = useChannels(orgId).data?.find((c) => c.id === channelId);
  return channel ? managesChannel(channel, meId, org) : false;
}
