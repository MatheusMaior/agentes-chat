import { type Message, usePinMessage } from "@agenteschat/client";
import { canForward } from "@agenteschat/client/lib/forward";
import { mayDelete, mayEdit } from "@agenteschat/client/lib/message-changes";
import { messagePath } from "@agenteschat/client/lib/message-links";
import { can } from "@agenteschat/client/lib/permissions";
import { listedText } from "@agenteschat/client/lib/voice";
import { Button, EmojiPickerPopover, MessageBarTime, MoreMenu } from "@agenteschat/ui";
import { chartBlocksOf, chartBlockToWidgetSpec } from "@agenteschat/ui/widgets/spec";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChannelActions } from "@/components/channel-actions";
import { MenuEntries } from "@/components/DesktopMenus";
import { ResolveButton } from "@/components/live/media/ResolveBits";
import { useOrg } from "@/components/org-context";
import { PinToDashboard } from "@/components/widgets/PinToDashboard";
import {
  contextMenuHandler,
  copyText,
  type MenuEntry,
  QUICK_REACTIONS,
  selectedTextAt,
  tidy,
} from "@/lib/context-menu";
import { publicOrigin } from "@/lib/public-origin";
import { useToast } from "@/lib/toast";
import { ForwardDialog } from "./ForwardDialog";
import { CorrectionDialog } from "./MessageFeedback";
import { selectionSource } from "./QuoteSelection";
import { DOWN, type MessageReactionState, ReactButton, reactionOf } from "./Reactions";
import { SaveToWikiDialog } from "./SaveToWiki";
import { useFollowToggle } from "./threads/ThreadBits";
import { useChannelThread } from "./threads/ThreadLines";

/** A message's address (`messagePath`): its conversation, or a reply's thread, with `?m=` (it scrolls to it). */
export const messageLink = (
  origin: string,
  orgId: string,
  m: Pick<Message, "id" | "channelId"> & { threadId?: string | null },
) => `${origin}${messagePath(orgId, m)}`;

type MessageEntries = (() => MenuEntry[]) | null;

/** "…" on any message: the same list as its right click (`useMessageMenu`'s `more`). */
export function MessageMoreMenu({ entries }: { entries: MessageEntries }) {
  const { t } = useTranslation();
  if (!entries) return null;
  return (
    <MoreMenu label={t("channel.more")}>
      <MenuEntries entries={entries} />
    </MoreMenu>
  );
}

/** The default reply action. Work offers a separate, deliberate thread action in the menu. */
export function ReplyButton({ message }: { message: Message }) {
  const { t } = useTranslation();
  const actions = useChannelActions();
  if (!actions?.reply || message.local) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      iconOnly
      icon="reply"
      aria-label={t("channel.reply")}
      title={t("channel.reply")}
      onClick={() => actions.reply?.(message)}
    />
  );
}

/** People's messages: the same glass bar as agents': Reagir, Responder and "…". */
export function PersonMessageActions({
  message,
  authorName,
  reactions,
  more,
}: {
  message: Message;
  authorName: string;
  reactions: MessageReactionState;
  more: MessageEntries;
}) {
  const { t } = useTranslation();
  return (
    <div className="ac-msg__actions" role="toolbar" aria-label={t("channel.actions", { name: authorName })}>
      <MessageBarTime />
      <ReactButton reactions={reactions} />
      <ReplyButton message={message} />
      <ResolveButton message={message} />
      <MessageMoreMenu entries={more} />
    </div>
  );
}

/**
 * A message's menu (lib/context-menu.ts), one list for its right click and its "…" (`more`): reactions with every
 * emoji, Responder, Editar mensagem (mine), Seguir thread (on a thread's root), Encaminhar, Copiar texto, Copiar link,
 * Fixar mensagem, Salvar na wiki, Apagar mensagem (`mayDelete`). With text selected in it, the selection's own menu
 * (Copiar, Citar, Responder; Salvar na wiki saves the selection). `touch` is the same menu for a long press on touch, where it
 * stands in for the bar, so an agent's reply (`feedback`) also has the bar's Não ajudou and Corrigir resposta. `dialog`
 * goes with the message. Fixar needs `post` (the server's rule) and a conversation that isn't read only.
 */
export function useMessageMenu(
  message: Message,
  channelName: string,
  options: {
    reactions: MessageReactionState;
    feedback?: boolean;
    agentName?: string;
    readOnly?: boolean;
    replyInThread?: boolean;
  },
) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const actions = useChannelActions();
  const { reactions } = options;
  // What Salvar na wiki saves: the selection when it was asked, else the whole message.
  const [saving, setSaving] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [forwarding, setForwarding] = useState(false);
  const pin = usePinMessage(org.id);
  // A thread's root in the channel: whether I follow its thread (undefined: no thread under it).
  const following = useChannelThread((view) => view?.byId.get(message.id)?.following);
  const setFollowing = useFollowToggle();
  const changes = options.readOnly ? null : actions;
  // An agent's chart can go on a board as a widget (ADR 0135): the first one the message has that reads as one.
  // Fast guard: skip markdown fence scanning on the ~99% of messages that contain no fenced code block.
  const chart = useMemo(
    () =>
      message.author.type === "agent" &&
      message.author.id &&
      !message.local &&
      !options.readOnly &&
      message.body.includes("```")
        ? (chartBlocksOf(message.body).find((b) => chartBlockToWidgetSpec(b) !== null) ?? null)
        : null,
    [message.author.type, message.author.id, message.local, message.body, options.readOnly],
  );
  const [pinningChart, setPinningChart] = useState(false);
  const entries = (selected: string, touch = false): MenuEntry[] => {
    if (message.local || message.deleted) return [];
    const copy = (text: string, id: string, label: string): MenuEntry => ({
      kind: "item",
      id,
      label,
      icon: "copy",
      run: () => void copyText(text, () => toast.show(t("contextMenu.textCopied"))),
    });
    const reply: MenuEntry[] = actions?.reply
      ? [
          {
            kind: "item",
            id: "reply",
            label: t("contextMenu.reply"),
            icon: "reply",
            run: () => actions.reply?.(message),
          },
        ]
      : [];
    if (options.replyInThread && actions?.reply && actions.openThread)
      reply.push({
        kind: "item",
        id: "reply-in-thread",
        label: t("threads.view.composer"),
        icon: "reply",
        run: () => actions.reply?.(message, "thread"),
      });
    // Not over a recording under way: the box it is in would close on it.
    const editEntry: MenuEntry[] =
      changes?.edit && mayEdit(message, me.user.id) && !document.querySelector(".ac-composer[data-voice]")
        ? [
            {
              kind: "item",
              id: "edit",
              label: t("contextMenu.edit"),
              icon: "edit",
              run: () => changes.edit?.(message),
            },
          ]
        : [];
    const forward: MenuEntry[] = canForward(message)
      ? [
          {
            kind: "item",
            id: "forward",
            label: t("forward.action"),
            icon: "forward",
            run: () => setForwarding(true),
          },
        ]
      : [];
    const follow: MenuEntry[] =
      following === undefined
        ? []
        : [
            {
              kind: "item",
              id: "follow",
              label: t(following ? "threads.actions.unfollow" : "threads.actions.follow"),
              icon: "bell",
              run: () => setFollowing(message.id, !following),
            },
          ];
    const copyLink: MenuEntry = {
      kind: "item",
      id: "copy-link",
      label: t("messageRefs.copy"),
      icon: "link",
      run: () =>
        void copyText(messageLink(publicOrigin(), org.id, message), () => toast.show(t("contextMenu.linkCopied"))),
    };
    const wiki = (text: string): MenuEntry => ({
      kind: "item",
      id: "wiki",
      label: t("contextMenu.saveToWiki"),
      icon: "book",
      run: () => setSaving(text),
    });
    if (selected) {
      // "Citar": the selected words into the composer, as a quote (the Q key does the same).
      const source = selectionSource(message.id);
      const quote: MenuEntry[] = actions?.quote
        ? [
            {
              kind: "item",
              id: "quote",
              label: t("contextMenu.quote"),
              icon: "quote",
              run: () => actions.quote?.(selected, source),
            },
          ]
        : [];
      return [
        copy(selected, "copy", t("contextMenu.copy")),
        ...quote,
        ...reply,
        { kind: "separator" },
        copyLink,
        wiki(selected),
      ];
    }
    // A file with no words has no text to copy or save; a voice message only what was typed beside it.
    const text = listedText(message.body, message.meta);
    const words = text.trim() !== "";
    const pinned = Boolean(message.pinned);
    const pinEntry: MenuEntry | null =
      options.readOnly || !can(org, "post")
        ? null
        : {
            kind: "item",
            id: "pin",
            label: t(pinned ? "contextMenu.unpin" : "contextMenu.pin"),
            icon: "pin",
            run: () =>
              pin.mutate(
                { channelId: message.channelId, messageId: message.id, pinned: !pinned },
                { onSuccess: () => toast.show(t(pinned ? "contextMenu.unpinned" : "contextMenu.pinned")) },
              ),
          };
    return [
      {
        kind: "reactions",
        label: t("contextMenu.react"),
        emojis: QUICK_REACTIONS,
        pick: (emoji) => reactions.toggle(reactionOf(emoji)),
        more: { label: t("reactions.add"), run: () => setPicking(true) },
      },
      ...reply,
      ...editEntry,
      ...follow,
      ...forward,
      ...(touch && options.feedback
        ? ([
            {
              kind: "item",
              id: "not-helpful",
              label: t("channel.notHelpful"),
              icon: "thumbDown",
              run: () => reactions.toggle(DOWN),
            },
            { kind: "item", id: "correct", label: t("channel.correct"), icon: "edit", run: () => setCorrecting(true) },
          ] satisfies MenuEntry[])
        : []),
      { kind: "separator" },
      ...(words ? [copy(text, "copy-text", t("contextMenu.copyText"))] : []),
      copyLink,
      { kind: "separator" },
      ...(pinEntry ? [pinEntry] : []),
      ...(chart
        ? ([
            {
              kind: "item",
              id: "pin-widget",
              label: t("widgets.pin.label"),
              icon: "grid",
              run: () => setPinningChart(true),
            },
          ] satisfies MenuEntry[])
        : []),
      ...(words ? [wiki(text)] : []),
      ...(changes?.remove &&
      mayDelete(message, {
        userId: me.user.id,
        administrator: can(org, "administrator"),
        kind: changes.kind ?? "dm",
      })
        ? ([
            { kind: "separator" },
            {
              kind: "item",
              id: "delete",
              label: t("contextMenu.delete"),
              icon: "trash",
              danger: true,
              run: () => changes.remove?.(message),
            },
          ] satisfies MenuEntry[])
        : []),
    ];
  };
  const onContextMenu = contextMenuHandler((e) => entries(selectedTextAt(e.target)));
  // Every posted message has reactions and a link. Only local drafts have no menu. Leave translation,
  // extracting the copyable text and allocating actions to the one open menu.
  const more = message.local || message.deleted ? null : () => tidy(entries(""));
  const touch = more && options.feedback ? () => tidy(entries("", true)) : more;
  const dialog = (
    <>
      {saving !== null && (
        <SaveToWikiDialog
          open
          onClose={() => setSaving(null)}
          text={saving}
          source={{ kind: "message", channelId: message.channelId, messageId: message.id }}
          from={t("wiki.fromMessage", { channel: channelName })}
        />
      )}
      {forwarding && <ForwardDialog message={message} onClose={() => setForwarding(false)} />}
      {pinningChart && chart && message.author.id && (
        <PinToDashboard
          orgId={org.id}
          messageId={message.id}
          agentId={message.author.id}
          block={chart}
          onClose={() => setPinningChart(false)}
        />
      )}
      {correcting && (
        <CorrectionDialog
          open
          onOpenChange={setCorrecting}
          messageId={message.id}
          agentName={options.agentName ?? ""}
        />
      )}
      {picking && (
        <EmojiPickerPopover
          open
          onOpenChange={setPicking}
          labels={reactions.labels}
          onPick={(emoji) => reactions.toggle(reactionOf(emoji))}
          side="bottom"
          align="end"
          // The whole row's box (`.ac-msg` is positioned): the picker opens beside the row, as its menu did.
          trigger={<span aria-hidden="true" style={{ position: "absolute", inset: 0, pointerEvents: "none" }} />}
        />
      )}
    </>
  );
  return { onContextMenu, touch, more, dialog };
}
