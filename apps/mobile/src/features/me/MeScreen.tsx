import {
  useApi,
  useArchivedChannels,
  useAuthConfig,
  useIssues,
  useMe,
  useOverview,
  useSurfaceLinks,
} from "@agenteschat/client";
import { showsAbout } from "@agenteschat/client/lib/about";
import { can } from "@agenteschat/client/lib/permissions";
import { linksShown } from "@agenteschat/client/lib/surface-links";
import { isPersonal, modeKey } from "@agenteschat/client/lib/workspace-mode";
import { changelogUrl, docsUrl } from "@agenteschat/i18n/docs";
import { appLocale, isAppLocale, localeInfo } from "@agenteschat/i18n/locale";
import { useMutation } from "@tanstack/react-query";
import Constants from "expo-constants";
import { useHeaderHeight } from "expo-router/react-navigation";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { Easing, FadeInUp, useAnimatedRef } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { signOut } from "@/features/account";
import { useStageScroll } from "@/features/preview/stage";
import { useOrg } from "@/providers/org";
import { WorkspaceSky } from "@/sky/Sky";
import {
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Icon,
  PersonAvatar,
  PressScale,
  SCREEN_X,
  Text,
  useTheme,
  useToast,
  WithPresence,
} from "@/ui";
import { CoverBarBackdrop, CoverParallax, useCoverScroll } from "@/ui/cover";
import { ROW_TILE } from "@/ui/IconTile";
import { router } from "@/ui/navigation";
import { useReadableSide } from "@/ui/pane";
import { openPage } from "../ai/parts";
import { confirmAction, Uploading } from "../settings/parts";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory, useMeId, useOwnsAgent } from "../shared/hooks";
import { FocusLive, goBack, MentionCount, PushedHeader, UnreadDot } from "../shared/parts";
import { usePersonPhoto } from "../shared/photo";
import { useTasksUnreadMarks, useThreadMarks } from "../shared/queries";
import { RowWorkingLine } from "../shared/RowWorkingLine";
import { PageSplitScreen, type SplitPages, useLitPage, useOpenPage } from "../shared/SplitPanes";
import { useMyPerson, usePresenceOf } from "../status/hooks";
import { personLine } from "../status/logic";
import { StatusScreen } from "../status/StatusScreen";
import { YouSkyCover } from "../you-sky/YouSkyCover";
import { AboutPage } from "./AboutPage";
import { AccountPage } from "./AccountPage";
import { AppearancePage } from "./AppearanceScreen";
import {
  type HelpRow,
  helpRows,
  offersReferrals,
  openIssuesWithMe,
  type WorkRow,
  workRows,
  workspacesBeyond,
} from "./logic";
import {
  ActivityPage,
  LanguagePage,
  NotificationsPage,
  StartPage,
  usePushSwitch,
  useStartLabel,
} from "./PreferencePages";
import { useChangePhoto } from "./parts";
import { useMePickers } from "./pickers";
import { LinkedAccountsPage } from "./SurfaceLink";
import { ME_FALLBACK, type MePageHref, meSplit } from "./split";
import { SUPPORT_CHAT_ROUTE } from "./support-chat";
import { useWorkspacesAcross, WorkspaceMark } from "./WorkspacesPages";

/** Opens a screen over this page with the platform's push (back comes here), in either size. */
const pushScreen = (href: string) => router.push(href as never);

/** A bar's word that opens a screen ("Editar") is Material's edit icon button on Android. */
const EDIT_ICON = Platform.OS === "android";

/**
 * Você's own pages as their routes draw them (`app/(app)/(main,sheet)/me/*`), so each can stand beside the list on a
 * large screen (ADR 0212; `ME_PAGES` names them).
 */
const ME_PAGE_VIEWS = {
  "/me/status": () => <StatusScreen />,
  "/me/notifications": () => <NotificationsPage />,
  "/me/linked-accounts": () => <LinkedAccountsPage />,
  "/me/start": () => <StartPage />,
  "/me/appearance": () => <AppearancePage />,
  "/me/activity": () => <ActivityPage />,
  "/me/language": () => <LanguagePage />,
  "/me/about": () => <AboutPage />,
  "/me/account": () => <AccountPage />,
} satisfies SplitPages & Record<MePageHref, () => ReactNode>;

/** The agents of yours Você lists before "Ver todos". */
const AGENTS_SHOWN = 3;
/** Your photo on the cover, unframed (framed faces stop at 52). */
const PHOTO = 96;
/** The photo badge on its top corner and its glyph; its center sits on the photo's ring at 45°. */
const PHOTO_BADGE = 30;
const PHOTO_BADGE_ICON = 14;
const PHOTO_BADGE_AT = ((PHOTO + 6) / 2) * (1 - Math.SQRT1_2) - PHOTO_BADGE / 2;
/** How far the photo hangs below the sky. */
const PHOTO_OVERLAP = 48;
/** Your agents on the sky's horizon beside your photo: two on each side, unframed (the 24 size). */
const HORIZON = 4;
const HORIZON_FACE = 24;
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
/**
 * Each agent's rise onto the horizon, the nearest first, 40 ms apart: under 300 ms each, built once (never while
 * rendering). The moment is rare (once a session), so it may delight.
 */
const HORIZON_RISE = Array.from({ length: HORIZON }, (_, i) =>
  FadeInUp.duration(280)
    .delay(120 + i * 40)
    .easing(EASE_OUT)
    .withInitialValues({ opacity: 0, transform: [{ translateY: 8 }] }),
);
/** They rise onto the horizon once a session (the first Você opened), then simply stand there. */
let horizonArrived = false;

/**
 * Você, pushed from your avatar, as the phone's own settings: the bar reads "Você" with Editar on the right, and the
 * magnifier beside it finds any setting by name, yours or the workspace's (`SettingsSearchScreen`); the
 * workspace's sky as a band with your photo hanging from it (a tap changes it), your name, your @ and workspace; then
 * grouped lists on the grouped gray, one value per row. Status first (ADR 0084), then Help. The workspace as one row: where you
 * are, how many more and the unread elsewhere, opening the list by server (ADR 0154), with the workspace's settings
 * under it. Your agents, alive (a working one says what it does), "Ver todos" to the Agentes tab. Your work includes
 * Calendar and its routines. Drive has its own tab. The rest of the workspace lives in Settings. The
 * preferences; Sons and Aparência (a few fixed choices) change in their row through the app's short menu, Idioma (one of
 * many) on its own pushed list. Sair alone in red; the version and build at the foot. Opened many times a day,
 * so nothing here animates beyond the presses and the platform's push, but for your agents rising onto the horizon the
 * first time it opens in a session. A personal workspace
 * (ADR 0159) is yours: no workspace name after your @, your face as its mark, and its work led by what its sidebar
 * keeps in sight, starting with Calendar, with Team (no row in Agents) in it. Its sky and your
 * agents hold still while a screen it opened is over it. On a large screen (ADR 0212: the iPhone Duo's inner display)
 * the list stands on the left with the way back in its bar, and the page a row opens stands on the right, the row lit
 * (`PageSplitScreen`); Notificações there while none is chosen. Rows that open anything else push it, as before.
 */
export function MeScreen() {
  return (
    <FocusLive>
      <PageSplitScreen
        store={meSplit}
        pages={ME_PAGE_VIEWS}
        fallback={ME_FALLBACK}
        list={<MePage />}
        testID="me-split"
      />
    </FocusLive>
  );
}

function MePage() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const meId = useMeId();
  const org = useOrg();
  const personal = isPersonal(org.org);
  const { groups, elsewhere } = useWorkspacesAcross();
  const theme = useTheme();
  const dir = useDirectory();
  const owns = useOwnsAgent();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  // On a large screen the lists keep to the readable column under the sky, which runs edge to edge (ADR 0212).
  const side = useReadableSide();
  // A screen over this page with the platform's push (back comes here); on a large screen (ADR 0212) one of Você's own
  // pages opens beside the list instead, its row lit while it shows.
  const open = useOpenPage();
  const lit = useLitPage();
  // The bar is clear over the sky and becomes its own once the page scrolls under it (as an agent's page).
  const { y, onScroll } = useCoverScroll();
  // A measuring build's preview takes the page under the bar (`useStageScroll`); nothing in any other build.
  const list = useAnimatedRef<Animated.ScrollView>();
  useStageScroll(list);
  // The sky's band: from the screen's top (behind the status bar and the clear bar) to the photo's middle. It reaches
  // `PULL_ROOM` higher, out of sight, so a pull down shows more sky (it clips its foot, where the photo hangs).
  const band = insets.top + 62 + PHOTO_OVERLAP;
  // Only the count of tasks with me: no 10 s look while agents work, which this tab, always mounted, kept going.
  const issues = useIssues(org.orgId, "", "", { poll: false });
  const overview = useOverview(org.orgId).data;
  const archived = useArchivedChannels(org.orgId).data?.length ?? 0;
  const push = usePushSwitch().on;
  const surfaceLinks = useSurfaceLinks().data;
  const server = useAuthConfig().data;
  const about = showsAbout(server);
  const toast = useToast();
  const api = useApi();
  // Minted on the tap and opened at once: the link lasts minutes and opens once (ADR 0192).
  const referrals = useMutation({
    mutationFn: () => api.account.referralsLink(),
    onSuccess: ({ url }) => openPage(url),
    onError: () => toast({ title: t("referrals.failed"), tone: "danger" }),
    meta: { silent: true },
  });
  const mine = meId ? dir.memberById.get(meId) : undefined;
  // How you appear (to yourself: hidden stays hidden), on your photo's corner (ADR 0084).
  const myPresence = useMyPerson()?.presence;
  const name = me.data?.user.name ?? "";
  const photo = usePersonPhoto(mine?.avatarUrl ?? mine?.image ?? me.data?.user.image);
  const { changePhoto, uploading } = useChangePhoto();
  const startLabel = useStartLabel();
  const withMe = openIssuesWithMe(issues.data, meId);
  // Mentions of me not read in a task's conversation: the red badge before the value, as on Conversas.
  const tasksUnread = useTasksUnreadMarks();
  // Threads and missions waiting on me: red on their row, as on the web's Threads entry; only unread replies, a dot.
  const threadMarks = useThreadMarks();
  // The app's version and its build ("0.1.0 (104)"): what someone reporting a problem reads out.
  const build =
    Platform.OS === "ios" ? Constants.expoConfig?.ios?.buildNumber : Constants.expoConfig?.android?.versionCode;
  const version = [Constants.expoConfig?.version, build ? `(${build})` : null].filter(Boolean).join(" ");
  // Mine: its owner, or holding the role that answers for it (ADR 0085, addendum of 2026-11-21).
  const myAgents = dir.agents.filter((a) => owns(a));
  const handle = mine?.handle ? `@${mine.handle}` : null;
  // A personal workspace's name ("Personal") says nothing after your @.
  const headline = [handle, personal ? null : org.org?.name].filter(Boolean).join(" · ");
  const role = org.org ? t(modeKey(org.org, `mobile.me.role.${org.org.role}`)) : "";
  const beyond = workspacesBeyond(groups, org.orgId);
  const workspaceSub =
    beyond.others === 0
      ? role
      : beyond.servers === 0
        ? t("mobile.me.workspaceMore", { count: beyond.others })
        : beyond.servers === 1
          ? t("mobile.me.workspaceMoreElsewhere", { count: beyond.others })
          : t("mobile.me.workspaceMoreServers", { count: beyond.others });
  // The workspace mode determines the order of the rows.
  const work: Record<WorkRow, ReactNode> = {
    issues: (
      <GroupedRow
        key="issues"
        icon="checkc"
        label={t("mobile.me.issues")}
        {...(withMe > 0 ? { value: t("mobile.me.issuesWithMe", { count: withMe }) } : {})}
        {...(tasksUnread.mentions > 0 ? { valueLeading: <MentionCount count={tasksUnread.mentions} /> } : {})}
        chevron
        onPress={() => open("/issues")}
      />
    ),
    // The agents' routines, reminders, the tasks due and the events, day by day (the web's Calendário).
    calendar: (
      <GroupedRow
        key="calendar"
        icon="calendar"
        label={t("calendar.title")}
        chevron
        onPress={() => open("/calendar")}
      />
    ),
    // The same screens Settings opens, with Settings' icons.
    members: (
      <GroupedRow key="members" icon="members" label={t("members.title")} chevron onPress={() => open("/me/members")} />
    ),
    // The app store (ADR 0016 addendum of 2026-12-13), as the web's sidebar row under the inbox: Apps, what is
    // connected, is in Settings and one tap inside the store.
    store: (
      <GroupedRow
        key="store"
        icon="apps"
        label={t("appStore.title")}
        chevron
        onPress={() => open("/connectors/store")}
      />
    ),
    skills: can(org.org, "read") ? (
      <GroupedRow
        key="skills"
        icon="sparkle"
        label={t("skills.title")}
        chevron
        onPress={() => open("/settings/skills")}
      />
    ) : null,
    // As in the web sidebar, keep access to existing sessions for their participants.
    code: overview?.code ? (
      <GroupedRow key="code" icon="code" label={t("shell.code")} chevron onPress={() => open("/coding")} />
    ) : null,
    wiki: <GroupedRow key="wiki" icon="file" label={t("wiki.title")} chevron onPress={() => open("/wiki")} />,
    dashboards: (
      <GroupedRow
        key="dashboards"
        icon="chart"
        label={t("mobile.me.dashboards")}
        chevron
        onPress={() => open("/dashboards")}
      />
    ),
    memory: (
      <GroupedRow key="memory" icon="brain" label={t("mobile.memory.title")} chevron onPress={() => open("/memory")} />
    ),
    // Threads and missions, pushed (no tab: the bar has the Drive), in either workspace.
    threads: (
      <GroupedRow
        key="threads"
        icon="reply"
        label={t("mobile.threads.title")}
        {...(threadMarks.waiting > 0
          ? {
              valueLeading: (
                <MentionCount
                  count={threadMarks.waiting}
                  said={t("notifications.summaryWaiting", { count: threadMarks.waiting })}
                />
              ),
            }
          : threadMarks.unread > 0
            ? { valueLeading: <UnreadDot said={t("shell.unreadThreads", { count: threadMarks.unread })} /> }
            : {})}
        chevron
        onPress={() => open("/conversations/threads")}
      />
    ),
    team: <GroupedRow key="team" icon="members" label={t("team.title")} chevron onPress={() => open("/team")} />,
    archived:
      archived > 0 ? (
        <GroupedRow
          key="archived"
          icon="archive"
          label={t("channel.archivedTitle")}
          value={String(archived)}
          chevron
          onPress={() => open("/archived-channels")}
        />
      ) : null,
  };
  // The site's pages in the app's language; the support chat and the feedback form are sheets over this page.
  const siteLocale = appLocale([i18n.language], true) ?? "en";
  const help: Record<HelpRow, ReactNode> = {
    contact: (
      <GroupedRow
        key="contact"
        icon="comment"
        label={t("supportChat.open")}
        chevron
        onPress={() => pushScreen(SUPPORT_CHAT_ROUTE)}
      />
    ),
    docs: (
      <GroupedRow
        key="docs"
        icon="book"
        label={t("mobile.me.helpCenter")}
        chevron
        onPress={() => openPage(docsUrl(siteLocale))}
      />
    ),
    feedback: (
      <GroupedRow
        key="feedback"
        icon="message"
        label={t("feedback.open")}
        chevron
        onPress={() => pushScreen("/feedback")}
      />
    ),
    news: (
      <GroupedRow
        key="news"
        icon="sparkle"
        label={t("mobile.me.whatsNew")}
        chevron
        onPress={() => openPage(changelogUrl(siteLocale))}
      />
    ),
  };
  // Sons and Aparência, a few fixed choices, change in their row through the app's picker (the one in use checked);
  // Idioma, one of many, is a pushed list of its own.
  const { themeValue } = useMePickers();
  const confirmSignOut = () =>
    confirmAction({
      title: t("mobile.me.signOutConfirm"),
      text: t("mobile.me.signOutConfirmText"),
      action: t("mobile.me.signOut"),
      cancel: t("mobile.common.cancel"),
      onConfirm: () => {
        goBack();
        void signOut();
      },
    });

  return (
    <View style={[styles.fill, { backgroundColor: c.grouped }]}>
      <PushedHeader
        title={t("mobile.me.title")}
        plate
        solid={false}
        grouped
        // "Editar" opens your account: the bar's word on iOS, Material's edit icon button on Android (a word there only
        // saves).
        {...(EDIT_ICON
          ? {}
          : { action: { label: t("mobile.me.edit"), onPress: () => open("/me/account"), opens: true } })}
        // Your settings and the workspace's, found by name: a screen of its own, pushed in either size.
        actions={[
          {
            icon: "search",
            sf: "magnifyingglass",
            label: t("mobile.settingsSearch.open"),
            onPress: () => pushScreen("/me/search"),
          },
          ...(EDIT_ICON
            ? [
                {
                  icon: "pen" as const,
                  sf: "pencil" as const,
                  label: t("mobile.me.edit"),
                  onPress: () => open("/me/account"),
                },
              ]
            : []),
        ]}
      />
      <Animated.ScrollView
        ref={list}
        style={styles.fill}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentInsetAdjustmentBehavior="never"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {/* The workspace's sky as a band under the clear bar, your photo hanging from its bottom edge. It lags behind
            the list and stretches into a pull, as an agent's cover does. */}
        <View style={[styles.band, { height: band + PULL_ROOM, marginTop: -PULL_ROOM }]}>
          <CoverParallax y={y} style={StyleSheet.absoluteFill}>
            <WorkspaceSky fade={0.4} style={StyleSheet.absoluteFill} />
          </CoverParallax>
          <HorizonTeam ids={myAgents.slice(0, HORIZON).map((a) => a.id)} />
        </View>
        <View style={styles.cover}>
          {/* The design system's press (it gives a little under the finger, with its haptic), as every tappable face;
              on Android a ripple as round as the photo. */}
          <PressScale
            onPress={changePhoto}
            disabled={uploading}
            fill={false}
            ripple={{ borderless: true, radius: PHOTO / 2 }}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.me.account.changePhoto")}
            accessibilityState={{ disabled: uploading, busy: uploading }}
          >
            <WithPresence size={PHOTO + 6} presence={myPresence} ring={c.grouped}>
              <View style={[styles.ring, { borderColor: c.grouped }]}>
                <PersonAvatar name={name || "?"} size={PHOTO} photo={photo} />
                {uploading ? <Uploading style={styles.photoBusy} /> : null}
              </View>
            </WithPresence>
            {/* A touch screen has no hover: the photo badge says the face changes it (presence keeps its corner). */}
            <View
              style={[styles.photoBadge, { backgroundColor: c.action, borderColor: c.grouped }]}
              pointerEvents="none"
            >
              <Icon name="image" size={PHOTO_BADGE_ICON} color={c.onAction} />
            </View>
          </PressScale>
          <Text variant="display2" style={styles.center}>
            {name}
          </Text>
          {headline ? (
            <Text variant="subhead" tone="muted" style={styles.center}>
              {headline}
            </Text>
          ) : null}
        </View>

        <View style={[styles.groups, side > 0 ? { paddingHorizontal: SCREEN_X + side } : null]}>
          <GroupedHeader>{t("mobile.me.status")}</GroupedHeader>
          <GroupedList>
            <StatusRow />
          </GroupedList>

          {/* Help near the top, in words: where to reach the team and read up, never at the list's foot. */}
          <GroupedHeader>{t("mobile.me.help")}</GroupedHeader>
          <GroupedList>{helpRows(server).map((key) => help[key])}</GroupedList>

          <GroupedHeader>{t("mobile.me.workspace")}</GroupedHeader>
          <GroupedList>
            {org.org ? (
              <GroupedRow
                key="workspace"
                // The size of the other rows' tiles, so the workspace's mark lines up with them.
                leading={<WorkspaceMark org={org.org} size={ROW_TILE} />}
                label={org.org.name}
                sub={workspaceSub}
                // What's unread in the other workspaces (ADR 0154).
                {...(elsewhere > 0 ? { value: String(elsewhere) } : {})}
                chevron
                onPress={() => open("/me/workspaces")}
              />
            ) : null}
            <GroupedRow
              key="settings"
              icon="home"
              label={t("settings.title")}
              chevron
              onPress={() => open("/settings")}
            />
          </GroupedList>

          {myAgents.length > 0 ? (
            <>
              <GroupedHeader>{`${t("mobile.me.yourAgents")} · ${myAgents.length}`}</GroupedHeader>
              <GroupedList>
                {myAgents.slice(0, AGENTS_SHOWN).map((a) => (
                  <AgentRow key={a.id} agentId={a.id} name={a.name} role={a.role} />
                ))}
                {myAgents.length > AGENTS_SHOWN ? (
                  <GroupedRow
                    key="all"
                    icon="list"
                    label={t("mobile.me.allAgents")}
                    chevron
                    onPress={() => router.navigate("/agents" as never)}
                  />
                ) : null}
              </GroupedList>
            </>
          ) : null}

          <GroupedHeader>{t("mobile.me.work")}</GroupedHeader>
          <GroupedList>{workRows(personal).map((key) => work[key])}</GroupedList>

          <GroupedHeader>{t("mobile.me.preferences")}</GroupedHeader>
          <GroupedList>
            <GroupedRow
              key="notifications"
              icon="bell"
              label={t("mobile.me.notifications")}
              {...(push === null ? {} : { value: push ? t("mobile.me.on") : t("mobile.me.off") })}
              {...lit("/me/notifications")}
              chevron
              onPress={() => open("/me/notifications")}
            />
            {/* The outside apps linked to the account (ADR 0187, ADR 0322), for one some bridged surface lets link. */}
            {linksShown(surfaceLinks) ? (
              <GroupedRow
                key="links"
                icon="link"
                label={t("settings.section.links")}
                {...lit("/me/linked-accounts")}
                chevron
                onPress={() => open("/me/linked-accounts")}
              />
            ) : null}
            {org.org ? (
              <GroupedRow
                key="start"
                icon="home"
                label={t("mobile.me.start")}
                value={startLabel}
                {...lit("/me/start")}
                chevron
                onPress={() => open("/me/start")}
              />
            ) : null}
            {org.org ? (
              <GroupedRow
                key="activity"
                icon="eye"
                label={t("mobile.me.activity")}
                value={org.org.showActivity ? t("mobile.me.on") : t("mobile.me.off")}
                {...lit("/me/activity")}
                chevron
                onPress={() => open("/me/activity")}
              />
            ) : null}
            {/* How the app looks and sounds, and how conversations read: one page (theme, icon, chat and agent style,
                Conversas' layout, sounds). */}
            <GroupedRow
              key="appearance"
              icon={theme.scheme === "dark" ? "moon" : "sun"}
              label={t("mobile.me.appearance")}
              value={themeValue}
              {...lit("/me/appearance")}
              chevron
              onPress={() => open("/me/appearance")}
            />
            <GroupedRow
              key="language"
              icon="globe"
              label={t("mobile.me.language")}
              value={isAppLocale(i18n.language) ? localeInfo(i18n.language).native : i18n.language}
              {...lit("/me/language")}
              chevron
              onPress={() => open("/me/language")}
            />
            {offersReferrals(server) ? (
              <GroupedRow
                key="referrals"
                icon="wallet"
                label={t("referrals.open")}
                chevron
                disabled={referrals.isPending}
                onPress={() => referrals.mutate()}
              />
            ) : null}
            {about ? (
              <GroupedRow
                key="about"
                icon="info"
                label={t("settings.section.about")}
                {...lit("/me/about")}
                chevron
                onPress={() => open("/me/about")}
              />
            ) : null}
          </GroupedList>

          <View style={styles.gapBig} />
          <GroupedList>
            <GroupedRow key="signOut" label={t("mobile.me.signOut")} danger onPress={confirmSignOut} />
          </GroupedList>
          {/* At the menu's foot, always (Sobre says it too): the first place anyone looks for it. */}
          {version ? <GroupedFooter>{t("mobile.me.version", { version })}</GroupedFooter> : null}
        </View>
      </Animated.ScrollView>
      {/* The bar takes the page's gray only once the sky has gone from under it: over the sky it stays clear. */}
      <CoverBarBackdrop y={y} from={band - headerHeight - 24} to={band - headerHeight} height={headerHeight} />
      {/* Opened by the swipe on Chats: the sky that covered it lifts into the band above (ADR 0035). */}
      <YouSkyCover band={band} room={PULL_ROOM} />
    </View>
  );
}

/**
 * Your status as a row (ADR 0084): "Definir status" or how you appear, with when it clears; a tap pushes Status (beside
 * the list on a large screen, ADR 0212).
 */
function StatusRow() {
  const { t, i18n } = useTranslation();
  const me = useMyPerson();
  const open = useOpenPage();
  const lit = useLitPage();
  const presence = me?.presence ?? "offline";
  const status = me?.status ?? null;
  const label = status
    ? personLine(t, i18n.language || "en", status)
    : presence === "online"
      ? t("presence.setStatus")
      : t(`presence.${presence}`);
  return <GroupedRow icon="smile" label={label} {...lit("/me/status")} chevron onPress={() => open("/me/status")} />;
}

/**
 * Your agents standing on the sky's horizon, either side of your photo, alive (blinking, looking around, the one at
 * work running): the page is yours and so are they. The first time Você opens in a session they rise onto it in one
 * wave (the nearest first), a rare moment; after that, and with reduced motion, they are just there.
 */
function HorizonTeam({ ids }: { ids: string[] }) {
  const { reducedMotion } = useTheme();
  const presence = usePresenceOf();
  const [rise] = useState(() => !horizonArrived);
  useEffect(() => {
    horizonArrived = true;
  }, []);
  if (ids.length === 0) return null;
  // Alternate sides from the photo outward: 0 and 1 nearest, 2 and 3 beyond them.
  const left = ids.filter((_, i) => i % 2 === 0).reverse();
  const right = ids.filter((_, i) => i % 2 === 1);
  const enter = (i: number) => (!rise || reducedMotion ? undefined : HORIZON_RISE[i]);
  const face = (id: string) => (
    <Animated.View key={id} entering={enter(ids.indexOf(id))}>
      <AgentFace
        agentId={id}
        size={HORIZON_FACE}
        framed={false}
        mode={presence.agent(id)?.presence === "working" ? "run" : "idle"}
      />
    </Animated.View>
  );
  return (
    <View
      style={styles.horizon}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={[styles.side, styles.sideLeft]}>{left.map(face)}</View>
      <View style={styles.photoGap} />
      <View style={styles.side}>{right.map(face)}</View>
    </View>
  );
}

/** One of your agents: its face in its sky at 36 (in its aura at work), its name, what it does now or its role. */
function AgentRow({ agentId, name, role }: { agentId: string; name: string; role: string | null | undefined }) {
  const shown = usePresenceOf().agent(agentId);
  const atWork = shown?.presence === "working";
  const working = atWork && shown?.line ? shown.line.text : null;
  return (
    <GroupedRow
      leading={<AgentFace agentId={agentId} size={36} mode={atWork ? "run" : "idle"} />}
      label={name}
      {...(working ? { below: <RowWorkingLine text={working} /> } : role ? { sub: role } : {})}
      chevron
      onPress={() => pushScreen(`/agent/${agentId}`)}
    />
  );
}

/** Sky above the band's top, seen only while the list is pulled down. */
const PULL_ROOM = 320;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  band: { overflow: "hidden" },
  // The team stands on the band's bottom edge (the horizon), the photo's width (and its ring) kept clear between them.
  horizon: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 0,
    flexDirection: "row",
    alignItems: "flex-end",
  },
  side: { flex: 1, flexDirection: "row", gap: 16 },
  sideLeft: { justifyContent: "flex-end" },
  photoGap: { width: PHOTO + 6 + 40 },
  cover: { alignItems: "center", gap: 6, marginTop: -PHOTO_OVERLAP, paddingHorizontal: 16 },
  // A ring in the page's color lifts the photo off the sky.
  ring: { borderRadius: 999, borderWidth: 3 },
  photoBusy: { width: PHOTO, height: PHOTO, borderRadius: PHOTO / 2 },
  photoBadge: {
    position: "absolute",
    top: PHOTO_BADGE_AT,
    right: PHOTO_BADGE_AT,
    width: PHOTO_BADGE,
    height: PHOTO_BADGE,
    borderRadius: PHOTO_BADGE / 2,
    borderWidth: 3,
    alignItems: "center",
    justifyContent: "center",
  },
  center: { textAlign: "center" },
  groups: { paddingHorizontal: SCREEN_X, paddingTop: 4 },
  gapBig: { height: 24 },
});
