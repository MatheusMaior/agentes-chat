import { type ApiClient, ApiProvider, keys } from "@agenteschat/client";
import { isAppLocale } from "@agenteschat/i18n/locale";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { type ComponentRef, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AskStore } from "@/features/chat/ask-store";
import { AskStoreProvider } from "@/features/chat/asks";
import { RowLookContext, useConversationLook } from "@/features/chat/look";
import { MessageRow } from "@/features/chat/MessageRow";
import { ConversationRowData, WorkspaceRowData } from "@/features/chat/row-data";
import {
  type ApprovalState,
  messageOf,
  PREVIEW_AGENT_LONG_ROW,
  PREVIEW_AGENT_ROW,
  PREVIEW_APPROVALS,
  PREVIEW_CATALOG,
  PREVIEW_CHANNEL,
  PREVIEW_ME,
  PREVIEW_ME_ROW,
  PREVIEW_MEMBER,
  PREVIEW_OTHER_MEMBER,
  PREVIEW_ROLES,
  statesIn,
} from "@/features/preview/approval-states";
import { previewRows } from "@/features/preview/message-rows";
import { useTour } from "@/features/preview/tour";
import { PushedHeader } from "@/features/shared/parts";
import { SheetHostProvider } from "@/features/shared/SheetHost";
import { i18n, setLocale } from "@/providers/i18n";
import { useOrgId } from "@/providers/org";
import { useTheme } from "@/ui/theme";

/** How long each card stays in view: the pictures' script waits 1.5 s after a step, then takes one. */
const STEP_MS = 3000;
/** The conversation's own room under its last row (`ChatScreen`'s `LIST_END_AIR`). */
const END_AIR = 22;

/**
 * Measuring builds only: approval cards in a channel, each state the card has (`approval-states.ts`), drawn by the
 * conversation's own rows (`MessageRow`, its bubble, its name line and its face, the request card inside) on the
 * conversation's look and room, over stand-in requests of stand-in agents. Nothing reaches the server: the screen has a
 * cache of its own with those requests in it, and an API that never answers.
 *
 * `?s=1-3` (or `4-7`, or `8-9`, or `5`) draws only those states; with none, all of them. It walks itself (`useTour`): a
 * step per card, each scrolled to the top, so the pictures of one card before and after a change compare one to one.
 * `?lang=en` draws it in another of the app's languages (Portuguese by default: the stand-in words are).
 */
export default function PreviewKitApproval() {
  const params = useLocalSearchParams<{ s?: string; lang?: string }>();
  const orgId = useOrgId();
  const [shown] = useState(() => statesIn(params.s));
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
              <Conversation shown={shown} />
            </SheetHostProvider>
          </ConversationRowData>
        </WorkspaceRowData>
      </ApiProvider>
    </QueryClientProvider>
  );
}

/** The channel's rows, as its list lays them out: the bar's room on top, a turn between rows, its air at the foot. */
function Conversation({ shown }: { shown: readonly ApprovalState[] }) {
  const { colors } = useTheme();
  const look = useConversationLook(false, undefined, PREVIEW_CHANNEL);
  const rows = useMemo(() => {
    const messages = shown.map((s) => messageOf(s.approval));
    const names = new Map(shown.map((s) => [s.approval.id, s.name]));
    return previewRows(messages, look.style).map((row) => ({
      row,
      name: names.get(String(row.message.meta?.approvalId)) ?? row.message.id,
    }));
  }, [shown, look.style]);
  const headerHeight = useHeaderHeight();
  const safe = useSafeAreaInsets();
  const [asks] = useState(() => new AskStore());
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  // Where each row starts in the list: a step scrolls its card to where the first one stands.
  const tops = useRef(new Map<string, number>());
  const first = shown[0]?.name ?? "";
  const toTop = (name: string) => {
    const at = tops.current.get(name);
    const start = tops.current.get(first);
    if (at === undefined || start === undefined) return;
    scroll.current?.scrollTo({ y: Math.max(0, at - start), animated: false });
  };
  useTour([
    ...shown.map((s, i) => ({ name: s.name, ms: STEP_MS, ...(i > 0 ? { run: () => toTop(s.name) } : {}) })),
    { name: "done", ms: 0 },
  ]);
  return (
    <AskStoreProvider store={asks}>
      <RowLookContext.Provider value={look}>
        <View style={[styles.fill, { backgroundColor: colors.bg }]}>
          <PushedHeader title="produto" />
          <ScrollView
            ref={scroll}
            style={styles.fill}
            contentInsetAdjustmentBehavior="never"
            automaticallyAdjustContentInsets={false}
            contentContainerStyle={{ paddingTop: headerHeight + 8, paddingBottom: safe.bottom + END_AIR }}
          >
            {rows.map(({ name, row }) => (
              <View
                key={name}
                onLayout={(e) => {
                  tops.current.set(name, e.nativeEvent.layout.y);
                }}
              >
                <MessageRow {...row} meId={PREVIEW_ME} readOnly />
              </View>
            ))}
          </ScrollView>
        </View>
      </RowLookContext.Provider>
    </AskStoreProvider>
  );
}

/** The screen's own cache, holding the requests and who they involve, never read again from the server. */
function previewCache(orgId: string): QueryClient {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false } },
  });
  const approvals = PREVIEW_APPROVALS;
  cache.setQueryData(keys.me, PREVIEW_ME_ROW);
  cache.setQueryData(keys.agents(orgId), [PREVIEW_AGENT_ROW, PREVIEW_AGENT_LONG_ROW]);
  cache.setQueryData(keys.formerAgents(orgId), []);
  cache.setQueryData(keys.members(orgId), [PREVIEW_MEMBER, PREVIEW_OTHER_MEMBER]);
  cache.setQueryData(keys.roles(orgId), PREVIEW_ROLES);
  cache.setQueryData(keys.machines(orgId), []);
  cache.setQueryData(keys.consultations(orgId, PREVIEW_CHANNEL), []);
  cache.setQueryData(keys.catalog, PREVIEW_CATALOG);
  cache.setQueryData(keys.approvals(orgId), approvals);
  for (const a of approvals) cache.setQueryData(keys.approval(orgId, a.id), a);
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
});
