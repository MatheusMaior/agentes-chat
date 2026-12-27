import {
  type NoticeCategory,
  type StartPage as StartPageId,
  useApi,
  useChannels,
  useDms,
  useNoticePrefs,
  useSetAgentStyle,
  useSetNoticePref,
  useSetShowActivity,
  useSetStart,
} from "@agenteschat/client";
import { type AppLocale, readyLocales } from "@agenteschat/i18n/locale";
import type { SoundStyle } from "@agenteschat/ui/sfx";
import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, Platform, StyleSheet, View } from "react-native";
import { fullScreenHeld, openFullScreenSettings } from "@/features/calls/system-ring";
import { setLiveActivityOn, useLiveActivityOn } from "@/features/live-activity/switch";
import { pushPermission, unregisterPush } from "@/lib/push";
import { readValue, STORED } from "@/lib/storage";
import { useAppActive } from "@/lib/useAppActive";
import { deviceLocale, readLocaleState, rememberLocale, setLocale } from "@/providers/i18n";
import { useOrg } from "@/providers/org";
import { usePush } from "@/providers/push";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, type IconName, SkeletonList, useToast } from "@/ui";
import { LoadFailed } from "../shared/FirstUse";
import { Page } from "./parts";

/**
 * Você's smaller screens, each pushed from its row: Notificações, Ao abrir o app, Respostas dos agentes, Como os
 * agentes falam com você and Idioma (Sons and Aparência change in their row; Ícone do app is AppIconPage.tsx).
 */

const SOUND_LABELS: Record<SoundStyle, string> = {
  tactile: "mobile.me.soundTactile",
  sky: "mobile.me.soundSky",
  pixel: "mobile.me.soundPixel",
};

/** A sound style's name ("Tato"). */
export function useSoundLabel() {
  const { t } = useTranslation();
  return (style: SoundStyle) => t(SOUND_LABELS[style]);
}

/**
 * The phone's notifications as Você shows them: on when allowed and registered (read again each time the screen
 * shows, so the row is right after Notificações), and the switch.
 */
export function usePushSwitch() {
  const { t } = useTranslation();
  const toast = useToast();
  const { ask } = usePush();
  const [on, setOn] = useState<boolean | null>(null);
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      void Promise.all([pushPermission(), readValue(STORED.pushToken)]).then(([permission, token]) => {
        if (alive) setOn(permission === "granted" && Boolean(token));
      });
      return () => {
        alive = false;
      };
    }, []),
  );
  const set = async (next: boolean) => {
    setOn(next);
    if (next) {
      // Through the provider, so Conversas knows the phone was asked (our sheet won't open after this).
      const ok = await ask();
      setOn(ok);
      if (!ok)
        toast({
          title: t("mobile.me.pushOff"),
          subtitle: t("mobile.me.pushOffSub"),
          icon: "bell",
          action: { label: t("mobile.common.openSettings"), onPress: () => void Linking.openSettings() },
        });
    } else await unregisterPush();
  };
  return { on, set };
}

const NOTICE_ICONS: Record<NoticeCategory, IconName> = {
  waiting: "wait",
  waitingEmail: "mail",
  replies: "reply",
  mentions: "chat",
  agentMentions: "agent",
  agentCalls: "call",
  threads: "replyTo",
  tasks: "issue",
  routines: "clock",
  computers: "laptop",
  reactions: "smile",
};

/**
 * Notificações: this phone's switch, then what notifies me in this workspace (ADR 0071 §8), the same choices as
 * the web's Configurações › Notificações (kept on the server, for every device). Off on this phone, the kinds stay as
 * they are, never dimmed: they still decide the browser and the Mac app, and the phone's switch says it is off.
 */
export function NotificationsPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const { orgId } = useOrg();
  const push = usePushSwitch();
  // The agents at work in the Dynamic Island (ADR 0210): this phone's own switch.
  const liveActivityOn = useLiveActivityOn();
  const prefs = useNoticePrefs(orgId);
  const set = useSetNoticePref(orgId);
  const on = push.on ?? false;
  // Asked again as the person comes back from the phone's settings.
  const active = useAppActive();
  const heldBack = useMemo(() => active && fullScreenHeld(), [active]);
  return (
    <Page title={t("mobile.me.notifications")}>
      <View style={styles.gap} />
      <GroupedList>
        <GroupedRow
          label={t("mobile.me.notificationsPhone")}
          hint={{
            name: t("common.about", { label: t("mobile.me.notificationsPhone") }),
            text: on ? t("mobile.me.notificationsOnHint") : t("mobile.me.notificationsOffHint"),
          }}
          toggle={on}
          onPress={() => void push.set(!on)}
        />
        {Platform.OS === "ios" ? (
          <GroupedRow
            label={t("mobile.me.liveActivity")}
            hint={{
              name: t("common.about", { label: t("mobile.me.liveActivity") }),
              text: t("mobile.me.liveActivityHint"),
            }}
            toggle={liveActivityOn}
            onPress={() => setLiveActivityOn(!liveActivityOn)}
          />
        ) : null}
        {heldBack ? (
          <GroupedRow
            label={t("mobile.phoneCall.fullScreen")}
            hint={{
              name: t("common.about", { label: t("mobile.phoneCall.fullScreen") }),
              text: t("mobile.phoneCall.fullScreenHint"),
            }}
            onPress={openFullScreenSettings}
          />
        ) : null}
      </GroupedList>
      {prefs.isLoading ? (
        <>
          <View style={styles.gap} />
          <SkeletonList rows={4} />
        </>
      ) : prefs.isError && !prefs.data ? (
        <LoadFailed onRetry={() => void prefs.refetch()} />
      ) : null}
      {prefs.data ? (
        <>
          <GroupedHeader
            hint={{
              name: t("common.about", { label: t("noticePrefs.whatTitle") }),
              text: t("mobile.me.notificationsKindsHint"),
            }}
          >
            {t("noticePrefs.whatTitle")}
          </GroupedHeader>
          <GroupedList>
            {prefs.data.categories.map((c) => (
              <GroupedRow
                key={c.id}
                icon={NOTICE_ICONS[c.id]}
                label={t(`noticePrefs.category.${c.id}.title`)}
                labelLines={0}
                hint={{
                  name: t("common.about", { label: t(`noticePrefs.category.${c.id}.title`) }),
                  text: t(`noticePrefs.category.${c.id}.help`),
                }}
                toggle={c.on}
                onPress={() =>
                  set.mutate(
                    { category: c.id, on: !c.on },
                    { onError: () => toast({ title: t("noticePrefs.failed"), icon: "x" }) },
                  )
                }
              />
            ))}
          </GroupedList>
        </>
      ) : null}
    </Page>
  );
}

/** My channels (not DMs), and what opens when the app starts among Conversas, where I left off and one of them. */
function useStartChoice() {
  const { orgId, org } = useOrg();
  const channels = useChannels(orgId);
  const dms = useDms(orgId);
  const dmIds = new Set((dms.data ?? []).map((d) => d.channelId));
  const mine = (channels.data ?? []).filter((c) => c.isMember && !dmIds.has(c.id));
  const start = org?.start;
  // A channel I'm no longer in opens Conversas: the choice says so.
  const channel = start?.page === "channel" ? mine.find((c) => c.id === start.channelId) : undefined;
  const page: StartPageId = start?.page === "last" ? "last" : channel ? "channel" : "home";
  return { mine, page, channel };
}

/** "Ao abrir o app"'s value on Você's row. */
export function useStartLabel() {
  const { t } = useTranslation();
  const { page, channel } = useStartChoice();
  if (channel) return `#${channel.name}`;
  return page === "last" ? t("mobile.me.startLast") : t("mobile.me.startHome");
}

/** Ao abrir o app (ADR 0108): Conversas, where I left off, or one of my channels, the same on every device. */
export function StartPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const { orgId } = useOrg();
  const set = useSetStart(orgId);
  const { mine, page, channel } = useStartChoice();
  const choose = (next: StartPageId, channelId: string | null = null) =>
    set.mutate({ page: next, channelId }, { onError: () => toast({ title: t("mobile.me.startFailed"), icon: "x" }) });
  return (
    <Page title={t("mobile.me.start")}>
      <View style={styles.gap} />
      <GroupedList>
        <GroupedRow label={t("mobile.me.startHome")} checked={page === "home"} onPress={() => choose("home")} />
        <GroupedRow label={t("mobile.me.startLast")} checked={page === "last"} onPress={() => choose("last")} />
      </GroupedList>
      {mine.length > 0 ? (
        <>
          <GroupedHeader>{t("mobile.me.startChannels")}</GroupedHeader>
          <GroupedList>
            {mine.map((c) => (
              <GroupedRow
                key={c.id}
                icon="hash"
                label={c.name}
                checked={channel?.id === c.id}
                onPress={() => choose("channel", c.id)}
              />
            ))}
          </GroupedList>
        </>
      ) : null}
      <GroupedFooter>{t("mobile.me.startHint")}</GroupedFooter>
    </Page>
  );
}

/** Respostas dos agentes: whether each reply shows what the agent did, the same on every device. */
export function ActivityPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const { orgId, org } = useOrg();
  const set = useSetShowActivity(orgId);
  const on = org?.showActivity === true;
  return (
    <Page title={t("mobile.me.activity")}>
      <View style={styles.gap} />
      <GroupedList>
        <GroupedRow
          label={t("mobile.me.activityShow")}
          labelLines={0}
          hint={{ name: t("common.about", { label: t("mobile.me.activityShow") }), text: t("mobile.me.activityHint") }}
          toggle={on}
          onPress={() => set.mutate(!on, { onError: () => toast({ title: t("mobile.me.activityFailed"), icon: "x" }) })}
        />
      </GroupedList>
    </Page>
  );
}

/** Como os agentes falam com você (ADR 0147): Simples or Técnico, for every agent in this workspace. */
export function AgentStylePage() {
  const { t } = useTranslation();
  const toast = useToast();
  const { orgId, org } = useOrg();
  const set = useSetAgentStyle(orgId);
  const style = org?.agentStyle ?? "simple";
  const pick = (next: "simple" | "technical") =>
    set.mutate(next, { onError: () => toast({ title: t("settings.account.activityFailed"), icon: "x" }) });
  return (
    <Page title={t("settings.account.agentStyle")}>
      <View style={styles.gap} />
      <GroupedList>
        <GroupedRow
          label={t("settings.account.agentStyleSimple")}
          checked={style === "simple"}
          onPress={() => pick("simple")}
        />
        <GroupedRow
          label={t("settings.account.agentStyleTechnical")}
          checked={style === "technical"}
          onPress={() => pick("technical")}
        />
      </GroupedList>
      <GroupedFooter>{t("settings.account.agentStyleHelp")}</GroupedFooter>
    </Page>
  );
}

/**
 * The language in use and how to change it, for the Idioma page and Você's row (the system's list, in place): someone
 * who never picked follows the phone's. Signed out, the pick waits on the phone for the next sign-in (ADR 0122).
 */
export function useLanguageChoice(signedIn = true) {
  const api = useApi();
  const [choice, setChoice] = useState<AppLocale>(() => {
    const { stored } = readLocaleState();
    return stored && stored !== "auto" ? stored : deviceLocale();
  });
  const pick = (next: AppLocale) => {
    setChoice(next);
    rememberLocale(next, !signedIn);
    setLocale(next);
    // Not heard: kept as pending, so the next start sends it.
    if (signedIn) void api.account.updateMe({ locale: next, auto: false }).catch(() => rememberLocale(next, true));
  };
  return { choice, pick };
}

/**
 * Idioma: each language by its own name, the one in use checked. Someone who never picked sees the phone's language
 * checked and keeps following it (ADR 0122). Signed out, the pick waits on the phone for the next sign-in.
 */
export function LanguagePage({ signedIn = true }: { signedIn?: boolean }) {
  const { t } = useTranslation();
  const { choice, pick } = useLanguageChoice(signedIn);
  return (
    <Page title={t("mobile.me.language")}>
      <View style={styles.gap} />
      <GroupedList>
        {readyLocales().map((l) => (
          <GroupedRow key={l.code} label={l.native} checked={choice === l.code} onPress={() => pick(l.code)} />
        ))}
      </GroupedList>
    </Page>
  );
}

const styles = StyleSheet.create({
  gap: { height: 14 },
});
