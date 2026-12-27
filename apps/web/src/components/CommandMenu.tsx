import {
  useAgentGroups,
  useAuthConfig,
  useChannels,
  useLinksShown,
  useOverview,
  useRecents,
  useSidebarItems,
  useWikiTree,
} from "@agenteschat/client";
import { AGENT_SECTIONS, AGENT_TABS, agentSectionKey } from "@agenteschat/client/lib/agent-edit";
import { groupOf } from "@agenteschat/client/lib/agent-groups";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import {
  canTalk,
  listsAgent,
  managesAgent,
  readsAgentEmail,
  startsDm,
  writesDm,
} from "@agenteschat/client/lib/audience";
import { joinable } from "@agenteschat/client/lib/channel-access";
import { setDraftFor } from "@agenteschat/client/lib/drafts";
import { listTime } from "@agenteschat/client/lib/format";
import { can, makesAgents } from "@agenteschat/client/lib/permissions";
import { settingsSectionNameKey } from "@agenteschat/client/lib/personal-view";
import { recentFace, recentName, recentTarget, recentWhere } from "@agenteschat/client/lib/recents";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { offersCode } from "@agenteschat/client/lib/sidebar-items";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { Avatar, CommandPalette, Icon, type PaletteItem } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCalls } from "@/calls/CallProvider";
import { ActorAvatar, AgentAvatar } from "@/components/AgentAvatar";
import { useAppStore } from "@/components/app-store-context";
import { useHelpItems } from "@/components/Help";
import { useInviteDialog } from "@/components/invite/InviteDialog";
import { NewChannelDialog } from "@/components/NewChannelDialog";
import { goToTarget } from "@/components/NotificationOpen";
import { useNewAgent } from "@/components/new-agent/new-agent-context";
import { useOrg } from "@/components/org-context";
import { MyFace } from "@/components/ProfilePhoto";
import { useDirectory } from "@/hooks/useDirectory";
import { RECENT_ICON } from "@/lib/recents";
import { type ThemePreference, useTheme } from "@/lib/theme";
import { SETTINGS_SECTIONS } from "@/pages/settings-sections";
import { isPaletteShortcut } from "./palette";

/** The places ⌘K opens on, before everything else (the concept's eight). */
const PALETTE_RECENTS = 8;

/**
 * The ⌘K palette: where I was on any device first (⌘K ↵ takes me back), then go to any channel, agent, person, page
 * or settings section,
 * change something (the theme, a new channel or agent), or ask an agent (opens
 * its DM with the text in the composer). Typing also finds each agent's own
 * options: its tabs, its settings and "Change AI model".
 */
export function CommandMenu() {
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isPaletteShortcut(e)) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("agentes:palette", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("agentes:palette", onOpen);
    };
  }, []);

  return (
    <>
      {creatingChannel && <NewChannelDialog open={creatingChannel} onOpenChange={setCreatingChannel} />}
      {open && <CommandMenuOpen onOpenChange={setOpen} setCreatingChannel={setCreatingChannel} />}
    </>
  );
}

/** Mounted only while ⌘K is open so unread/channel/directory updates never rebuild palette items while closed. */
function CommandMenuOpen({
  onOpenChange,
  setCreatingChannel,
}: {
  onOpenChange: (open: boolean) => void;
  setCreatingChannel: (open: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const calls = useCalls()?.available;
  const dir = useDirectory(org.id);
  const channels = useChannels(org.id);
  const sectors = useAgentGroups(org.id).data;
  const server = useAuthConfig().data;
  // Linked accounts only for who has anything there, as in the settings list.
  const links = useLinksShown() === true;
  // Code only where it has anything for me, as in the sidebar (ADR 0215 §12).
  const code = offersCode(useOverview(org.id).data?.code, useSidebarItems(org.id).data);
  const navigate = useNavigate();
  const invite = useInviteDialog();
  const newAgent = useNewAgent();
  const appStore = useAppStore();
  const theme = useTheme();
  const wiki = useWikiTree(org.id, true);
  const recents = useRecents(org.id, true);
  const help = useHelpItems();

  const goTo = t("palette.goTo");
  const items = useMemo<PaletteItem[]>(() => {
    const orgId = org.id;
    const list: PaletteItem[] = [];
    const wereGroup = t("recents.palette");
    const now = new Date();
    for (const p of (recents.data ?? []).slice(0, PALETTE_RECENTS)) {
      const face = recentFace(p);
      const name = face ? dir.authorName(face) : "";
      list.push({
        key: `r:${p.channelId}:${p.threadId ?? ""}`,
        group: wereGroup,
        label: recentName(p),
        sub: recentWhere(t, p),
        trail: listTime(t, i18n.language, p.at, now),
        mark: face ? <ActorAvatar actor={face} name={name} size="sm" /> : <Icon name={RECENT_ICON[p.kind]} size={16} />,
        onSelect: () => goToTarget(navigate, orgId, recentTarget(p)),
      });
    }
    for (const c of channels.data ?? []) {
      if (!c.isMember && !joinable(c)) continue;
      list.push({
        key: `c:${c.id}`,
        group: goTo,
        label: `#${c.name}`,
        // A personal workspace calls its channels group conversations (ADR 0159).
        sub: t(modeKey(org, "palette.channel")),
        mark: <Icon name="channel" size={16} />,
        onSelect: () => void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId, channelId: c.id } }),
      });
    }
    // An agent goes to its DM: only one whose DM opens for me to write (`startsDm`, ADR 0085 addendum of 2026-11-17).
    // One I only edit is among its own options below, on its page.
    for (const a of dir.agents) {
      if (!startsDm(org, a)) continue;
      list.push({
        key: `a:${a.id}`,
        group: goTo,
        label: a.name,
        // Its department is among its words: typing one finds its agents.
        sub: [a.role ? t("palette.agentRole", { role: a.role }) : t("palette.agent"), groupOf(sectors, a.id)?.name]
          .filter(Boolean)
          .join(" · "),
        keywords: a.handle,
        mark: <AgentAvatar agentId={a.id} size="sm" name={a.name} />,
        onSelect: () => void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId, agentId: a.id } }),
      });
    }
    for (const m of dir.members) {
      if (m.userId === me.user.id) continue;
      list.push({
        key: `p:${m.userId}`,
        group: goTo,
        label: m.name,
        sub: t("palette.person"),
        keywords: `${m.handle} ${m.email}`,
        mark: <Avatar size="sm" name={m.name} imageUrl={m.image} />,
        onSelect: () => void navigate({ to: "/org/$orgId/dm/person/$userId", params: { orgId, userId: m.userId } }),
      });
    }
    const pages = [
      { key: "home", to: "/org/$orgId/home", icon: "home", label: t("shell.home") },
      { key: "dashboards", to: "/org/$orgId/dashboards", icon: "chart", label: t("dashboards.title") },
      { key: "waiting", to: "/org/$orgId/notifications", icon: "inbox", label: t("shell.waiting") },
      { key: "unreads", to: "/org/$orgId/unreads", icon: "unreads", label: t("unreads.title") },
      { key: "threads", to: "/org/$orgId/threads", icon: "thread", label: t("shell.threads") },
      { key: "issues", to: "/org/$orgId/issues", icon: "issues", label: t("shell.issues") },
      { key: "routines", to: "/org/$orgId/routines", icon: "routines", label: t("shell.routines") },
      { key: "task-manager", to: "/org/$orgId/task-manager", icon: "stageProgress", label: t("taskManager.title") },
      { key: "code", to: "/org/$orgId/code", icon: "code", label: t("shell.code") },
      { key: "calendar", to: "/org/$orgId/calendar", icon: "calendar", label: t("shell.calendar") },
      { key: "wiki", to: "/org/$orgId/wiki", icon: "book", label: t("shell.wiki") },
      { key: "drive", to: "/org/$orgId/drive", icon: "drive", label: t("shell.drive") },
      { key: "team", to: "/org/$orgId/team", icon: "agent", label: t("shell.team") },
      // Skills is a page of its own (ADR 0020, amendment of 2026-11-25), no longer a settings section to find here.
      { key: "skills", to: "/org/$orgId/skills", icon: "bolt", label: t("shell.skills") },
      { key: "members", to: "/org/$orgId/members", icon: "members", label: t("settings.section.membersPersonal") },
      { key: "search", to: "/org/$orgId/search", icon: "search", label: t("shell.searchWorkspace") },
    ] as const;
    for (const p of pages) {
      if (p.key === "code" && !code) continue;
      list.push({
        key: `g:${p.key}`,
        group: goTo,
        label: p.label,
        sub: t("palette.page"),
        mark: <Icon name={p.icon} size={16} />,
        // Every page here takes only the org id.
        onSelect: () => void navigate({ to: p.to as "/org/$orgId/issues", params: { orgId } }),
      });
    }
    for (const p of wiki.data ?? []) {
      list.push({
        key: `w:${p.slug}`,
        group: goTo,
        label: p.title,
        sub: p.folder ? `${t("palette.wikiPage")} · ${p.folder}` : t("palette.wikiPage"),
        keywords: p.tags.join(" "),
        mark: <Icon name="book" size={16} />,
        onSelect: () => void navigate({ to: "/org/$orgId/wiki/$slug", params: { orgId, slug: p.slug } }),
      });
    }
    if (can(org, "edit_wiki"))
      list.push({
        key: "w:new",
        group: goTo,
        label: t("palette.wikiNew"),
        sub: t("shell.wiki"),
        keywords: t("palette.newWikiKeywords"),
        mark: <Icon name="plus" size={16} />,
        onSelect: () => void navigate({ to: "/org/$orgId/wiki", params: { orgId }, search: { new: "" } }),
      });
    // Before the agents' options: a section's name an agent's tab shares ("Aplicativos") finds the section first.
    const settingsGroup = t("palette.settingsGroup");
    for (const s of SETTINGS_SECTIONS) {
      if (!s.allowed(org, server) || (s.id === "links" && !links)) continue;
      // Every section, by the name its settings list shows (a personal workspace's About you, ADR 0159), found by its
      // usual name too, and by what it holds ("time zone", "key").
      const label = t(settingsSectionNameKey(org, s.id));
      const usual = t(`settings.section.${s.id}`);
      list.push({
        key: `s:${s.id}`,
        group: settingsGroup,
        label,
        keywords: [
          s.id,
          label === usual ? "" : usual,
          t("palette.settingsKeywords"),
          t(`settings.sectionText.${s.id}`, { defaultValue: "" }),
          s.id === "usage" ? t("palette.keysKeywords") : "",
          s.id === "account" ? t("palette.accountKeywords") : "",
          s.id === "vault" ? t("palette.vaultKeywords") : "",
          s.id === "links" ? t("meetingGoogle.none") : "",
          s.id === "devices" || s.id === "apps" ? t("palette.extensionKeywords") : "",
        ].join(" "),
        mark: s.id === "account" ? <MyFace size="xs" /> : <Icon name={s.icon} size={16} />,
        onSelect: () => void navigate({ to: "/org/$orgId/settings/$section", params: { orgId, section: s.id } }),
      });
    }
    // The theme, changed right here (the one not in use now).
    const themes: [ThemePreference, string][] = [
      ["system", t("shell.themeSystem")],
      ["light", t("shell.themeLight")],
      ["dark", t("shell.themeDark")],
    ];
    for (const [value, name] of themes) {
      if (value === theme.preference) continue;
      list.push({
        key: `th:${value}`,
        group: settingsGroup,
        label: t("palette.themeOption", { theme: name }),
        keywords: [t("palette.themeKeywords"), t("palette.settingsKeywords")].join(" "),
        mark: <Icon name="bulb" size={16} />,
        onSelect: () => theme.setPreference(value),
      });
    }
    // Each agent's own options, only for a typed query ("ada model", "instructions").
    const agentsGroup = t("palette.agents");
    // "advanced" is an older address, not a place to name.
    const tabs = AGENT_TABS.filter((tab) => tab !== "advanced");
    // The roles I hold: an agent one of them answers for is mine too (ADR 0085, addendum of 2026-11-21).
    const myRoleIds = dir.members.find((m) => m.userId === me.user.id)?.roleIds ?? [];
    for (const a of dir.agents) {
      if (!listsAgent(org, a)) continue;
      const mark = <AgentAvatar agentId={a.id} size="sm" name={a.name} />;
      const keywords = [a.handle, t("palette.agentKeywords")].join(" ");
      // The agent's name alone finds its conversation; a word past it finds the rest, never a dozen "Ada ·" rows.
      const subject = `${a.name} ${a.handle}`;
      const params = { orgId, agentId: a.id };
      // Who manages the agent changes everything; its owner who thinks, its look, audience and computer (the server's
      // rules, per agent: ADR 0085 addendum of 2026-11-17).
      const manages = managesAgent(a);
      const edits = manages || ownsAgentAs(a, me.user.id, myRoleIds);
      if (edits)
        list.push({
          key: `am:${a.id}`,
          group: agentsGroup,
          label: t("palette.agentOption", { name: a.name, what: t("palette.changeModel") }),
          keywords: [keywords, t("palette.changeModelKeywords")].join(" "),
          mark,
          searchOnly: true,
          subject,
          // "Quem pensa" opens from the address (`?sec=brain`).
          onSelect: () => void navigate({ to: "/org/$orgId/agents/$agentId", params, search: { sec: "brain" } }),
        });
      for (const tab of tabs) {
        if (tab === "email" && !readsAgentEmail(a)) continue;
        list.push({
          key: `at:${a.id}:${tab}`,
          group: agentsGroup,
          label: t("palette.agentOption", {
            name: a.name,
            what: tab === "overview" ? t("palette.agentPage") : t(`agentPage.tabs.${tab}`),
          }),
          // Someone it can't be written to has no conversation row: the page is then what its name and its department
          // find.
          ...(tab === "overview" && !startsDm(org, a)
            ? { keywords: [keywords, groupOf(sectors, a.id)?.name].filter(Boolean).join(" ") }
            : { keywords, subject }),
          mark,
          searchOnly: true,
          onSelect: () =>
            void navigate({
              to: "/org/$orgId/agents/$agentId",
              params,
              search: { tab: tab === "overview" ? undefined : tab },
            }),
        });
      }
      if (!edits) continue;
      for (const sec of AGENT_SECTIONS) {
        // "Quem pensa" is the model item above; archiving is for who manages the agent; the right hand's page has no
        // "Quem pode editar": who manages agents edits it (ADR 0137). Its voice and camera, where calls are on.
        if (
          (sec === "calls" && !calls) ||
          sec === "brain" ||
          (sec === "danger" && !manages) ||
          (sec === "editors" && isRightHand(a))
        )
          continue;
        list.push({
          key: `as:${a.id}:${sec}`,
          group: agentsGroup,
          label: t("palette.agentOption", { name: a.name, what: t(agentSectionKey(sec)) }),
          keywords,
          mark,
          searchOnly: true,
          subject,
          onSelect: () =>
            void navigate({ to: "/org/$orgId/agents/$agentId", params, search: { tab: "settings", sec } }),
        });
      }
    }
    // Things to make: a channel, an agent.
    if (can(org, "create_channels"))
      list.push({
        key: "do:channel",
        group: t("palette.actions"),
        label: t("palette.newChannel"),
        keywords: [t(modeKey(org, "palette.channel")), t("palette.createKeywords")].join(" "),
        mark: <Icon name="plus" size={16} />,
        onSelect: () => setCreatingChannel(true),
      });
    if (makesAgents(org))
      list.push({
        key: "do:agent",
        group: t("palette.actions"),
        label: t("shell.createAgent"),
        keywords: [t("palette.agent"), t("palette.createKeywords")].join(" "),
        mark: <Icon name="plus" size={16} />,
        // One dialog for every way in (ADR 0164); outside the shell, the full form.
        onSelect: () =>
          newAgent ? newAgent.open() : void navigate({ to: "/org/$orgId/agents/new", params: { orgId } }),
      });
    // The app store over the page (ADR 0016 addendum of 2026-12-13): an app to find and connect.
    if (appStore)
      list.push({
        key: "do:apps",
        group: t("palette.actions"),
        label: t("appStore.title"),
        keywords: t("palette.appsKeywords"),
        mark: <Icon name="apps" size={16} />,
        onSelect: () => appStore(),
      });
    // Things to do, not places: the workspace's invite dialog (ADR 0090).
    if (invite && can(org, "invite_people"))
      list.push({
        key: "do:invite",
        group: t("palette.actions"),
        label: t("shell.invite"),
        sub: t("palette.inviteSub"),
        keywords: t("palette.inviteKeywords"),
        mark: <Icon name="plus" size={16} />,
        onSelect: () => invite.open(),
      });
    // Cargos' "Criar cargo" (ADR 0085), for who manages them.
    if (can(org, "manage_roles"))
      list.push({
        key: "do:role",
        group: t("palette.actions"),
        label: t("rolesPage.create"),
        sub: t("settings.section.roles"),
        keywords: t("palette.roleKeywords"),
        mark: <Icon name="plus" size={16} />,
        onSelect: () =>
          void navigate({
            to: "/org/$orgId/settings/$section",
            params: { orgId, section: "roles" },
            search: { create: 1 },
          }),
      });
    // The Help menu's ways to reach us and the docs, found by "help", "support", "contact"…
    for (const a of help)
      list.push({
        key: `help:${a.key}`,
        group: t("help.title"),
        label: a.label,
        keywords: t("help.keywords"),
        mark: <Icon name={a.icon} size={16} />,
        searchOnly: true,
        onSelect: a.run,
      });
    return list;
  }, [
    help,
    calls,
    channels.data,
    sectors,
    recents.data,
    dir.authorName,
    wiki.data,
    dir.agents,
    dir.members,
    me.user.id,
    org,
    server,
    links,
    code,
    navigate,
    t,
    goTo,
    i18n.language,
    invite,
    newAgent,
    appStore,
    theme,
    setCreatingChannel,
  ]);

  // "Pedir a um agente": the agents I can talk to, with what was typed.
  const askable = useMemo(() => dir.agents.filter((a) => canTalk(a) && writesDm(org, a)), [dir.agents, org]);
  const extra = useCallback(
    (q: string): PaletteItem[] => {
      const text = q.trim();
      if (!text) return [];
      // "theo, resume a semana" → just Theo, whose name alone is its conversation's row; otherwise the first three.
      const named = askable.filter((a) => text.toLowerCase().startsWith(a.name.toLowerCase()));
      const targets = (named.length > 0 ? named : askable).slice(0, 3);
      return targets.flatMap((a) => {
        const body = named.length > 0 ? text.slice(a.name.length).replace(/^[\s,:]+/, "") : text;
        if (!body) return [];
        return {
          key: `ask:${a.id}`,
          group: t("palette.ask"),
          label: t("palette.askLabel", { name: a.name, text: body }),
          sub: t("palette.newConversation"),
          mark: <AgentAvatar agentId={a.id} size="sm" name={a.name} />,
          onSelect: () => {
            setDraftFor(`agent:${a.id}`, body);
            void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: a.id } });
          },
        };
      });
    },
    [askable, navigate, org.id, t],
  );

  return (
    <CommandPalette
      open
      onOpenChange={onOpenChange}
      items={items}
      extra={extra}
      label={t("palette.open")}
      placeholder={t("palette.placeholder")}
      listLabel={t("palette.results")}
      emptyText={(q) => t("common.noMatch", { q })}
    />
  );
}
