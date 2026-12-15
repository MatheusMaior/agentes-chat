import { type ApiClient, ApiProvider, keys } from "@agenteschat/client";
import { isAppLocale } from "@agenteschat/i18n/locale";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { type ComponentRef, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AskStore } from "@/features/chat/ask-store";
import { AskStoreProvider } from "@/features/chat/asks";
import { DatePill } from "@/features/chat/DatePill";
import { RowLookContext, useConversationLook } from "@/features/chat/look";
import { MessageRow } from "@/features/chat/MessageRow";
import { ConversationRowData, WorkspaceRowData } from "@/features/chat/row-data";
import { MenuBar } from "@/features/chat/screen/ChatHeader";
import { ThreadPill } from "@/features/chat/screen/pills";
import {
  PREVIEW_AGENT_ROW,
  PREVIEW_CATALOG,
  PREVIEW_CHANNEL,
  PREVIEW_ME,
  PREVIEW_ME_ROW,
  PREVIEW_MEMBER,
  PREVIEW_ROLES,
} from "@/features/preview/approval-states";
import { previewRows } from "@/features/preview/message-rows";
import {
  PREVIEW_HELPER_ROW,
  PREVIEW_THREAD_ANSWER,
  PREVIEW_THREAD_BACKGROUND,
  PREVIEW_THREAD_CHANNEL,
  PREVIEW_THREAD_HANDED,
  PREVIEW_THREAD_QUESTION,
  PREVIEW_THREAD_TITLE,
} from "@/features/preview/thread-stand-in";
import { useTour } from "@/features/preview/tour";
import { SheetHostProvider } from "@/features/shared/SheetHost";
import { i18n, setLocale } from "@/providers/i18n";
import { useOrgId } from "@/providers/org";
import { useTheme } from "@/ui/theme";

/** How long each part stays in view: the pictures' script waits 1.5 s after a step, then takes one. */
const STEP_MS = 6000;
/** The conversation's own room under its last row (`ChatScreen`'s `LIST_END_AIR`). */
const END_AIR = 22;
/** Android's conversation bar is an opaque band in the bars' tone (`ChatScreen`'s `OPAQUE_BAR`). */
const OPAQUE_BAR = Platform.OS === "android";
/** iOS's bar stands the pill in the middle: back · pill · "…", one item a side (`ChatHeader`'s `sides`). */
const SIDES = Platform.OS === "ios" ? { left: 1, right: 1 } : undefined;
const WORKS = [PREVIEW_THREAD_HANDED];
const noop = () => {};

/**
 * Measuring builds only: a channel's thread as the conversation draws it, its parts the app's own: the bar with the
 * thread's long first words as its title and the channel under them (`MenuBar`, `ThreadPill`), the floating day over
 * the rows (`DatePill`, shown), a person's question and an agent's long answer in bubbles (`MessageRow`), and under
 * the answer the card of the work it handed to another agent, at work. On stand-in agents and words; nothing reaches
 * the server. It walks itself (`useTour`): the thread from its top, then scrolled to the card. Opened from the kit's
 * root (`preview/kit?page=thread`) it has the system's back button, as a thread does. `?lang=en` draws it in another of
 * the app's languages (Portuguese by default: the stand-in words are).
 */
export default function PreviewKitThread() {
  const params = useLocalSearchParams<{ lang?: string }>();
  const orgId = useOrgId();
  const [cache] = useState(() => previewCache(orgId));
  const [api] = useState(silentApi);
  // The stand-in words' language unless the link asks for another, while the screen is up (each walk is a launch).
  const lang = params.lang ?? "pt-BR";
  useEffect(() => {
    const before = i18n.language;
    if (!isAppLocale(lang) || lang === before) return;
    setLocale(lang);
    return () => {
      if (isAppLocale(before)) setLocale(before);
    };
  }, [lang]);
  useEffect(() => () => cache.clear(), [cache]);
  return (
    <QueryClientProvider client={cache}>
      <ApiProvider client={api}>
        <WorkspaceRowData>
          <ConversationRowData channelId={PREVIEW_CHANNEL}>
            <SheetHostProvider>
              <Thread />
            </SheetHostProvider>
          </ConversationRowData>
        </WorkspaceRowData>
      </ApiProvider>
    </QueryClientProvider>
  );
}

function Thread() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const look = useConversationLook(false, undefined, PREVIEW_CHANNEL);
  const rows = useMemo(
    () => previewRows([PREVIEW_THREAD_QUESTION, PREVIEW_THREAD_BACKGROUND, PREVIEW_THREAD_ANSWER], look.style),
    [look.style],
  );
  const headerHeight = useHeaderHeight();
  const safe = useSafeAreaInsets();
  const [asks] = useState(() => new AskStore());
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const shown = useSharedValue(1);
  const [today] = useState(() => new Date().toISOString());
  useTour([
    { name: "thread", ms: STEP_MS },
    { name: "thread-end", ms: STEP_MS, run: () => scroll.current?.scrollToEnd({ animated: false }) },
    { name: "done", ms: 0 },
  ]);
  const subtitle = t("mobile.chat.threadIn", { channel: PREVIEW_THREAD_CHANNEL });
  const pill = (
    <ThreadPill
      title={PREVIEW_THREAD_TITLE}
      subtitle={subtitle}
      onPress={noop}
      extraActions={0}
      leadRoom={0}
      sides={SIDES}
      onHold={noop}
      holdHint={t("mobile.chat.switchHint")}
      label={PREVIEW_THREAD_TITLE}
    />
  );
  return (
    <AskStoreProvider store={asks}>
      <RowLookContext.Provider value={look}>
        <View style={[styles.fill, { backgroundColor: colors.bg }]}>
          <MenuBar
            title={PREVIEW_THREAD_TITLE}
            pill={pill}
            label={t("mobile.chat.options")}
            work={[]}
            options={{ kind: "conversation", channelId: PREVIEW_CHANNEL, onPins: noop, onSearch: noop }}
            waiting={0}
            onPress={noop}
          />
          <ScrollView
            ref={scroll}
            style={styles.fill}
            contentInsetAdjustmentBehavior="never"
            automaticallyAdjustContentInsets={false}
            contentContainerStyle={{ paddingTop: headerHeight + 8, paddingBottom: safe.bottom + END_AIR }}
          >
            {rows.map((row) => (
              <MessageRow
                key={row.message.id}
                {...row}
                meId={PREVIEW_ME}
                readOnly
                inThread
                works={row.message.id === PREVIEW_THREAD_ANSWER.id ? WORKS : undefined}
              />
            ))}
          </ScrollView>
          {OPAQUE_BAR ? (
            <View
              pointerEvents="none"
              style={[styles.band, { height: headerHeight, backgroundColor: colors.chrome }]}
            />
          ) : null}
          <DatePill day={today} shown={shown} top={headerHeight + 8} />
        </View>
      </RowLookContext.Provider>
    </AskStoreProvider>
  );
}

/** The screen's own cache: who the rows name, never read again from the server. */
function previewCache(orgId: string): QueryClient {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false } },
  });
  cache.setQueryData(keys.me, PREVIEW_ME_ROW);
  cache.setQueryData(keys.agents(orgId), [PREVIEW_AGENT_ROW, PREVIEW_HELPER_ROW]);
  cache.setQueryData(keys.formerAgents(orgId), []);
  cache.setQueryData(keys.members(orgId), [PREVIEW_MEMBER]);
  cache.setQueryData(keys.roles(orgId), PREVIEW_ROLES);
  cache.setQueryData(keys.machines(orgId), []);
  cache.setQueryData(keys.consultations(orgId, PREVIEW_CHANNEL), []);
  cache.setQueryData(keys.catalog, PREVIEW_CATALOG);
  return cache;
}

/** An API whose every call waits for good: what the cache doesn't hold stays as it is while loading. */
function silentApi(): ApiClient {
  const waits = () => new Promise<never>(() => {});
  const call: unknown = new Proxy(waits, {
    // Not a promise itself (`then`), nor a value to print: any other name is another call.
    get: (_target, key) => (typeof key === "symbol" || key === "then" ? undefined : call),
    apply: waits,
  });
  return call as ApiClient;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  band: { position: "absolute", top: 0, left: 0, right: 0 },
});
