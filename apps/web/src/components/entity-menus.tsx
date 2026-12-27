import type { Agent, AgentCopy, Channel } from "@agenteschat/client";
import {
  useArchiveChannel,
  useDms,
  useDuplicateAgent,
  useDuplicateChannel,
  useMarkChannelRead,
  useMarkChannelUnread,
  useMuteChannel,
  usePeople,
  useRoles,
  useUnarchiveChannel,
} from "@agenteschat/client";
import { hidesAgentPage } from "@agenteschat/client/lib/agent-facts";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { duplicatesAgent, editsAgent, managesAgent, startsDm } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import { joinNames } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { leavesChannel, managesChannel } from "@agenteschat/client/lib/permissions";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { leaves, removes } from "@agenteschat/client/lib/roles";
import { othersWroteLast } from "@agenteschat/client/lib/unread";
import { isPersonal, modeKey } from "@agenteschat/client/lib/workspace-mode";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useDirectory } from "@/hooks/useDirectory";
import { useMyRoleIds } from "@/hooks/useMyRoleIds";
import { useSidebarFavorites } from "@/hooks/useSidebarPins";
import { requestChannelDetails } from "@/lib/channel-details";
import { copyText, type MenuEntry } from "@/lib/context-menu";
import { publicOrigin } from "@/lib/public-origin";
import { useToast } from "@/lib/toast";
import { useLiveStore } from "@/realtime/context";
import { useArchiveAgentDialog } from "./ArchiveAgentDialog";
import { useOpenAgentPanel } from "./agent-panel-context";
import { useChannelActions } from "./channel-actions";
import { useDeleteAgentDialog } from "./DeleteAgentDialog";
import { useLeaveChannelWithUndo } from "./LeaveChannelDialog";
import { useOrg } from "./org-context";
import { useRemoveMemberDialog } from "./RemoveMember";
import { isStoppable, useStopRun } from "./StopRun";

/*
 * One list of actions per entity, for its right click (`entityMenu`, lib/entity-menu.ts) and, where it has one, its
 * "…": a channel, an agent, a person. Each lists only what the app does and what the viewer may do.
 */

// The address people open, also from the desktop app's own server at its loopback address (ADR 0265 §5).
const linkTo = (path: string) => `${publicOrigin()}${path}`;

/** An archived channel back as it was (the archive's Desfazer, Canais arquivados' Restaurar): it opens again. */
export function useRestoreChannel() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const navigate = useNavigate();
  const unarchive = useUnarchiveChannel(org.id);
  // Back in the channels at once (`useUnarchiveChannel`), so its page opens now and the answer comes as a toast. The
  // call's own promise, not a mutation's callbacks: Desfazer runs after the screen that archived it closed. A refusal
  // puts the lists back and says so once, from the app's own handler.
  const run = (channel: Pick<Channel, "id" | "name">, onDone?: () => void) => {
    onDone?.();
    void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId: channel.id } });
    void unarchive.mutateAsync(channel.id).then(
      () => toast.show(t(modeKey(org, "channel.restored"), { channel: channel.name })),
      () => undefined,
    );
  };
  return { run, pending: unarchive.isPending };
}

/** "Arquivar canal" with "Desfazer" in its toast; leaves the channel's page when it was open. */
export function useArchiveChannelWithUndo() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const navigate = useNavigate();
  const router = useRouter();
  const archive = useArchiveChannel(org.id);
  const restore = useRestoreChannel();
  const run = (channel: Pick<Channel, "id" | "name">, onDone?: () => void) => {
    // It leaves the lists at once, so its page goes now too. The call's own promise, not a mutation callback: the
    // screen that archived it may be gone when the answer comes.
    onDone?.();
    if (router.state.location.pathname.includes(`/c/${channel.id}`))
      void navigate({ to: "/org/$orgId", params: { orgId: org.id } });
    void archive.mutateAsync(channel.id).then(
      () =>
        toast.show(t(modeKey(org, "channel.archived"), { channel: channel.name }), "info", {
          label: t("channelCategories.undo"),
          run: () => restore.run(channel),
        }),
      // A refusal puts the channel back and says so once, from the app's own handler.
      () => undefined,
    );
  };
  return { run, pending: archive.isPending };
}

/** "Marcar como lida" for a channel or DM with unread messages (nothing otherwise). */
function useMarkRead() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const mark = useMarkChannelRead(org.id);
  const unmark = useMarkChannelUnread(org.id);
  /** `othersWrote`: its newest message is someone else's, so there is something to mark unread. */
  return (channelId: string | undefined, unread: number, othersWrote: boolean): MenuEntry[] =>
    !channelId
      ? []
      : unread > 0
        ? [
            {
              kind: "item",
              id: "mark-read",
              label: t("contextMenu.markRead"),
              icon: "check",
              run: () => mark.mutate(channelId),
            },
          ]
        : othersWrote
          ? [
              {
                kind: "item",
                id: "mark-unread",
                label: t("contextMenu.markUnread"),
                icon: "unreads",
                run: () => unmark.mutate(channelId, { onError: (e) => toast.show(errorText(t, e), "error") }),
              },
            ]
          : [];
}

/** "Copiar @handle". */
function useCopyHandle() {
  const { t } = useTranslation();
  const toast = useToast();
  return (handle: string | undefined): MenuEntry[] =>
    handle
      ? [
          {
            kind: "item",
            id: "copy-handle",
            label: t("contextMenu.copyHandle", { handle }),
            icon: "at",
            run: () => void copyText(`@${handle}`, () => toast.show(t("contextMenu.handleCopied"))),
          },
        ]
      : [];
}

/** "Copiar ID", last in its menu, as in Discord. */
function useCopyId() {
  const { t } = useTranslation();
  const toast = useToast();
  return (id: string): MenuEntry[] => [
    { kind: "separator" },
    {
      kind: "item",
      id: "copy-id",
      label: t("contextMenu.copyId"),
      icon: "copy",
      run: () => void copyText(id, () => toast.show(t("contextMenu.idCopied"))),
    },
  ];
}

/** "Mencionar": `@handle` in the composer, inside a conversation only. */
function useMention() {
  const { t } = useTranslation();
  const actions = useChannelActions();
  return (handle: string | undefined): MenuEntry[] =>
    actions && handle
      ? [
          {
            kind: "item",
            id: "mention",
            label: t("contextMenu.mention"),
            icon: "reply",
            run: () => actions.insertMention(handle),
          },
        ]
      : [];
}

/**
 * A channel (sidebar row, channel header): mark read, its details (edit for who manages it), `extra` (the sidebar's
 * Mudar de setor), copy link, archive.
 */
export function useChannelMenu() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const navigate = useNavigate();
  const markRead = useMarkRead();
  const mute = useMuteChannel(org.id);
  const archive = useArchiveChannelWithUndo();
  const leave = useLeaveChannelWithUndo();
  const favorites = useSidebarFavorites();
  const duplicate = useDuplicateChannel(org.id);
  return (c: Channel, extra: MenuEntry[] = []): MenuEntry[] => {
    const manages = managesChannel(c, me.user.id, org);
    return [
      // A personal workspace's group conversation goes by its name as written (ADR 0159).
      { kind: "header", label: isPersonal(org) ? c.name : `#${c.name}` },
      ...markRead(c.id, c.unreadCount ?? 0, c.isMember && !c.muted && othersWroteLast(c.lastMessage, me.user.id)),
      // Muted, it never looks unread to me (a mention of me still counts).
      ...(c.isMember
        ? [
            {
              kind: "item" as const,
              id: "mute",
              label: c.muted ? t("contextMenu.unmuteChannel") : t("contextMenu.muteChannel"),
              icon: c.muted ? ("eye" as const) : ("eyeOff" as const),
              run: () =>
                mute.mutate(
                  { channelId: c.id, muted: !c.muted },
                  { onError: (e) => toast.show(errorText(t, e), "error") },
                ),
            },
          ]
        : []),
      {
        kind: "item",
        id: "edit",
        label: manages ? t("channelCategories.editChannel") : t("channel.details"),
        icon: manages ? "edit" : "info",
        run: () => {
          requestChannelDetails(c.id);
          void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId: c.id } });
        },
      },
      // A new channel with its settings, people and agents, never its messages; it opens on its details to rename it.
      ...(manages
        ? ([
            {
              kind: "item",
              id: "duplicate",
              label: t("channel.duplicate"),
              icon: "copy",
              run: () =>
                duplicate.mutate(c.id, {
                  onSuccess: ({ channel: copy, left }) => {
                    const said = t(modeKey(org, "channel.duplicated"), { channel: copy.name });
                    toast.show(left > 0 ? `${said} ${t("channel.duplicatedLeft", { count: left })}` : said);
                    requestChannelDetails(copy.id);
                    void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId: copy.id } });
                  },
                  onError: (e) => toast.show(errorText(t, e), "error"),
                }),
            },
          ] satisfies MenuEntry[])
        : []),
      ...(c.isMember || c.visibility === "public" ? [favorites.entry("channel", c.id)] : []),
      ...extra,
      { kind: "separator" },
      {
        kind: "item",
        id: "copy-link",
        label: t("contextMenu.copyLink"),
        icon: "link",
        run: () => void copyText(linkTo(`/org/${org.id}/c/${c.id}`), () => toast.show(t("contextMenu.linkCopied"))),
      },
      ...(leavesChannel(c) || (manages && c.name !== "general") ? ([{ kind: "separator" }] satisfies MenuEntry[]) : []),
      ...(leavesChannel(c)
        ? ([
            { kind: "item", id: "leave", label: t("channel.leave"), icon: "arrowRight", run: () => leave.run(c) },
          ] satisfies MenuEntry[])
        : []),
      ...(manages && c.name !== "general"
        ? ([
            {
              kind: "item",
              id: "archive",
              label: t("channel.archive"),
              icon: "archive",
              danger: true,
              run: () => archive.run(c),
            },
          ] satisfies MenuEntry[])
        : []),
    ];
  };
}

/** The most characters an agent's name takes (`AgentFields` on the server). */
const AGENT_NAME_MAX = 80;

/** What a copy may go without, as the app calls each. */
const COPY_PART = {
  group: "agentPage.fields.group",
  reports_to: "team.reportsTo.label",
  mailbox: "mail.routine.mailbox",
  database: "database.name",
  computer: "agentPage.fields.machine",
  ai: "rightHand.field.ai_account",
} as const satisfies Record<AgentCopy["left"][number], string>;

/** "Duplicar" in an agent's menus: the copy's page opens, where its person names it. */
export function useAgentCopy() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const navigate = useNavigate();
  const myRoleIds = useMyRoleIds();
  const duplicate = useDuplicateAgent(org.id);
  return {
    allowed: (a: Parameters<typeof duplicatesAgent>[1]) => duplicatesAgent(org, a, me.user.id, myRoleIds),
    pending: duplicate.isPending,
    run: (a: Pick<Agent, "id" | "name">) => {
      const room = AGENT_NAME_MAX - t("rolesPage.copyName", { name: "" }).length;
      // Not `mutate`'s callbacks: they are dropped with the component, and an agent's card closes as its menu runs this.
      duplicate
        .mutateAsync({ agentId: a.id, name: t("rolesPage.copyName", { name: a.name.slice(0, room).trimEnd() }) })
        .then(
          ({ agent: copy, left }) => {
            if (left.length > 0) {
              const what = joinNames(
                left.map((part) => t(COPY_PART[part])),
                t,
              );
              toast.show(t("agentPage.duplicateLeft", { what }), "neutral");
            }
            void navigate({ to: "/org/$orgId/agents/$agentId", params: { orgId: org.id, agentId: copy.id } });
          },
          (e) => toast.show(errorText(t, e), "error"),
        );
    },
  };
}

/**
 * An agent (sidebar row, its face or name in a message, its card's ⋯): talk (where its DM opens for me, `startsDm`), its
 * profile, its computer (`openComputer`, where the caller knows this person may open it), mention, copy @, mark its DM
 * read, edit (who edits it), duplicate (`useAgentCopy`), its link, stop while it works, archive and delete (who manages
 * it, never the right hand), its id.
 */
export function useAgentMenu() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const navigate = useNavigate();
  const openPanel = useOpenAgentPanel();
  const live = useLiveStore();
  const runs = useStopRun();
  const dms = useDms(org.id).data;
  const markRead = useMarkRead();
  const copyHandle = useCopyHandle();
  const copyId = useCopyId();
  const mention = useMention();
  const favorites = useSidebarFavorites();
  const myRoleIds = useMyRoleIds();
  const dir = useDirectory(org.id);
  const copy = useAgentCopy();
  const archiveDialog = useArchiveAgentDialog();
  const deleteDialog = useDeleteAgentDialog();
  /** `extra`: the caller's own items (a section to move to). `inList`: its row in the sidebar, which hides it from there. */
  return (
    a: Pick<
      Agent,
      "id" | "name" | "handle" | "ownerUserId" | "ownerRoleId" | "builtin" | "canTalk" | "canManage" | "canEdit"
    >,
    extra: MenuEntry[] = [],
    openComputer?: () => void,
    inList = false,
  ): MenuEntry[] => {
    const dm = dms?.find((d) => d.with.id === a.id);
    // Its owner and who manages it land on its settings; who only edits how it works (its "Quem pode editar", ADR 0085
    // addendum of 2026-11-17) on its instructions.
    // Its owner: the person, or whoever holds the role that answers for it (ADR 0085, addendum of 2026-11-21).
    const settles = managesAgent(a) || ownsAgentAs(a, me.user.id, myRoleIds);
    const edits = settles || editsAgent(a);
    const working = Object.values(live.get().streams.runs).filter(
      (r) => r.agentId === a.id && isStoppable(r) && runs.canStop(r),
    );
    const page = (tab?: "settings" | "instructions") =>
      void navigate({
        to: "/org/$orgId/agents/$agentId",
        params: { orgId: org.id, agentId: a.id },
        search: tab ? { tab } : {},
      });
    return [
      { kind: "header", label: a.name },
      // Its DM only where the server opens it for me to write: someone's private agent, or one I only edit, would refuse
      // it (ADR 0085 addendum of 2026-11-17), and so would my roles without `dm_agents`.
      ...(startsDm(org, a)
        ? ([
            {
              kind: "item",
              id: "dm",
              label: t("profile.dm"),
              icon: "message",
              run: () =>
                void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: a.id } }),
            },
          ] satisfies MenuEntry[])
        : []),
      // A teammate's private agent whose page doesn't open for me: no way to a page that isn't there.
      ...(hidesAgentPage(dir.agentById.get(a.id))
        ? []
        : ([
            {
              kind: "item",
              id: "profile",
              label: t("profile.viewProfile"),
              icon: "agent",
              run: () => (openPanel ? openPanel(a.id) : page()),
            },
          ] satisfies MenuEntry[])),
      ...(openComputer
        ? ([
            {
              kind: "item",
              id: "computer",
              label: t("contextMenu.openComputer"),
              icon: "computer",
              run: openComputer,
            },
          ] satisfies MenuEntry[])
        : []),
      // The right hand has its own row on top of the sidebar.
      ...(isRightHand(a) ? [] : [favorites.entry("agent", a.id), ...favorites.hiddenEntry(a.id, inList)]),
      ...mention(a.handle),
      ...copyHandle(a.handle),
      ...markRead(dm?.channelId, dm?.unread ?? 0, othersWroteLast(dm?.lastMessage, me.user.id)),
      ...extra,
      { kind: "separator" },
      ...(edits
        ? ([
            {
              kind: "item",
              id: "edit",
              label: t("contextMenu.editAgent"),
              icon: "edit",
              run: () => page(settles ? "settings" : "instructions"),
            },
          ] satisfies MenuEntry[])
        : []),
      ...(copy.allowed(a)
        ? ([
            {
              kind: "item",
              id: "duplicate",
              label: t("agentPage.duplicate", agentGrammar(a.name)),
              icon: "copy",
              disabled: copy.pending,
              run: () => copy.run(a),
            },
          ] satisfies MenuEntry[])
        : []),
      {
        kind: "item",
        id: "copy-link",
        label: t("contextMenu.copyLink"),
        icon: "link",
        run: () =>
          void copyText(linkTo(`/org/${org.id}/dm/agent/${a.id}`), () => toast.show(t("contextMenu.linkCopied"))),
      },
      ...(working.length
        ? ([
            { kind: "separator" },
            {
              kind: "item",
              id: "stop",
              label: t("run.stopAgent", agentGrammar(a.name)),
              icon: "stop",
              danger: true,
              run: () => {
                for (const r of working) runs.stop(r);
              },
            },
          ] satisfies MenuEntry[])
        : []),
      // Out of the team, as its page's Arquivar and Apagar: who manages it (`requireAgentManager`); the right hand stays.
      ...(managesAgent(a) && !isRightHand(a)
        ? ([
            { kind: "separator" },
            ...(archiveDialog
              ? ([
                  {
                    kind: "item",
                    id: "archive",
                    label: t("contextMenu.archiveAgent"),
                    icon: "archiveBox",
                    run: () => archiveDialog(a),
                  },
                ] satisfies MenuEntry[])
              : []),
            ...(deleteDialog
              ? ([
                  {
                    kind: "item",
                    id: "delete",
                    label: t("contextMenu.deleteAgent"),
                    icon: "trash",
                    danger: true,
                    run: () => deleteDialog({ id: a.id, name: a.name }),
                  },
                ] satisfies MenuEntry[])
              : []),
          ] satisfies MenuEntry[])
        : []),
      ...copyId(a.id),
    ];
  };
}

/**
 * A person (sidebar row, Members, their face or name in a message, their card's ⋯): DM, their card (`openCard`),
 * mention, copy @, mark read, Remover do workspace for who may (Sair do workspace on one's own), their id.
 */
export function usePersonMenu() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const navigate = useNavigate();
  const dms = useDms(org.id).data;
  const people = usePeople(org.id).data ?? [];
  const roles = useRoles(org.id).data?.roles ?? [];
  const remove = useRemoveMemberDialog();
  const markRead = useMarkRead();
  const copyHandle = useCopyHandle();
  const copyId = useCopyId();
  const mention = useMention();
  const favorites = useSidebarFavorites();
  const viewer = { role: org.role, rank: org.rank, userId: me.user.id, permissions: org.permissions };
  return (p: { userId: string; name: string; handle?: string | null }, openCard?: () => void): MenuEntry[] => {
    const dm = dms?.find((d) => d.with.id === p.userId);
    const handle = p.handle ?? undefined;
    const mine = p.userId === me.user.id;
    const person = people.find((x) => x.userId === p.userId);
    const out = remove && person && (mine ? leaves(org, people) : removes(viewer, person, roles));
    return [
      { kind: "header", label: p.name },
      ...(p.userId !== me.user.id
        ? ([
            {
              kind: "item",
              id: "dm",
              label: t("profile.dm"),
              icon: "message",
              run: () =>
                void navigate({ to: "/org/$orgId/dm/person/$userId", params: { orgId: org.id, userId: p.userId } }),
            },
          ] satisfies MenuEntry[])
        : []),
      ...(openCard
        ? ([
            { kind: "item", id: "profile", label: t("profile.viewProfile"), icon: "person", run: openCard },
          ] satisfies MenuEntry[])
        : []),
      ...(mine ? [] : [favorites.entry("person", p.userId)]),
      ...mention(handle),
      ...copyHandle(handle),
      ...markRead(dm?.channelId, dm?.unread ?? 0, othersWroteLast(dm?.lastMessage, me.user.id)),
      ...(out
        ? ([
            { kind: "separator" },
            {
              kind: "item",
              id: "remove",
              label: mine ? t("members.remove.leave") : t("members.remove.item"),
              icon: mine ? "arrowRight" : "trash",
              danger: true,
              run: () => remove(p),
            },
          ] satisfies MenuEntry[])
        : []),
      ...copyId(p.userId),
    ];
  };
}
