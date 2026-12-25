import { type Agent, type ApiClient, ApiProvider, keys, type Message } from "@agenteschat/client";
import type { Wallpaper } from "@agenteschat/client/lib/wallpaper";
import { wallpaperStrength } from "@agenteschat/ui/sky/wallpaper";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LinearGradient } from "expo-linear-gradient";
import { useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { type ComponentProps, type ComponentRef, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, ScrollView, StyleSheet, View } from "react-native";
import { KeyboardStickyView, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AttachmentStrip, type PendingFile } from "@/features/chat/AttachmentStrip";
import { AskStore } from "@/features/chat/ask-store";
import { AskBar, AskStoreProvider } from "@/features/chat/asks";
import { ChatWallpaper, WallpaperBand } from "@/features/chat/ChatWallpaper";
import { DockPillRow } from "@/features/chat/DockPill";
import { jumpRise, LIST_END_AIR } from "@/features/chat/dock-height";
import { TypingLine } from "@/features/chat/LiveRows";
import { groupsWith } from "@/features/chat/logic";
import { RowLookContext, useConversationLook } from "@/features/chat/look";
import { MentionPicker } from "@/features/chat/MentionPicker";
import { MessageRow } from "@/features/chat/MessageRow";
import { insertRef, refQuery } from "@/features/chat/mentions";
import { NoAiBanner } from "@/features/chat/NoAiBanner";
import { ReplyQuote } from "@/features/chat/QuoteLine";
import { AgentLocked } from "@/features/chat/ReachLines";
import { ConversationRowData, WorkspaceRowData } from "@/features/chat/row-data";
import { DockBox } from "@/features/chat/screen/ChatDock";
import { DOCK_REST, DOCK_SIDE, JUMP_AT, JUMP_END } from "@/features/chat/screen/constants";
import { ChatComposer, ToLatest } from "@/features/chat/screen/parts";
import { withOpacity } from "@/features/chat/turn";
import {
  PREVIEW_AGENT,
  PREVIEW_AGENT_ROW,
  PREVIEW_CATALOG,
  PREVIEW_ME,
  PREVIEW_ME_ROW,
  PREVIEW_MEMBER,
  PREVIEW_OTHER_MEMBER,
  PREVIEW_ROLES,
} from "@/features/preview/approval-states";
import { useTour } from "@/features/preview/tour";
import { PushedHeader } from "@/features/shared/parts";
import { SheetHostProvider } from "@/features/shared/SheetHost";
import { useOrgId } from "@/providers/org";
import { ComposerFloat, type ComposerProps, createComposerFloat } from "@/ui/Composer";
import { ChatEdgeScope, chatScrollAnchor } from "@/ui/EdgeBlur";
import { useTheme } from "@/ui/theme";

/** The stand-in channel (its name in the bar) and the stand-in DM with the agent. */
const CHANNEL = "preview-dock";
/**
 * How long each step stays in view: the pictures' script waits 1.5 s after a step, then takes one. `?ms=` holds each
 * longer where pictures come slowly (a Simulator busy with the keyboard and the moving marks took one late, so its file
 * showed the next step): `preview/kit?page=dock&v=sky&ms=25000`, or the link straight to the page.
 */
const STEP_MS = 6000;
/** The conversation's dock insets (`ChatScreen`'s). */
const KEYBOARD_GAP = 8;
/** Scrolled up this far from the end, the last rows pass under the dock. */
const UNDER = 170;
/** Leave the tail of the list below the screen so the same bubble crosses the whole field and the home indicator. */
const LIST_TAIL = 48;
/** Typed in the field: three lines of it on a phone. */
const TYPED =
  "Pode mandar a lista para o time de vendas hoje? Quero revisar os dez maiores antes da reunião de amanhã cedo.";
const noop = () => {};
const notNow = () => false;
const nothingToSend = () => Promise.resolve(null);

/** Today at this hour on the phone's clock. */
function today(hour: number, minute: number): string {
  const at = new Date();
  at.setHours(hour, minute, 0, 0);
  return at.toISOString();
}

/** Who says what, in turn: the agent, the person reading and, in the channel, another person. */
const TURNS: readonly [who: "agent" | "me" | "other", words: string][] = [
  ["me", "Bom dia! Como ficou o relatório de vendas de novembro?"],
  ["agent", "Bom dia, Ana! Terminei agora: as vendas subiram 12% sobre outubro, puxadas pelo plano anual."],
  ["agent", "Deixei a planilha no Drive, com um gráfico por região."],
  ["other", "Ótimo. Dá para separar o Sul do Sudeste? Na reunião de ontem pediram isso."],
  ["agent", "Dá sim. Separei as duas regiões e mandei o resumo para o time de vendas."],
  ["me", "Perfeito. E os clientes que cancelaram em novembro?"],
  ["agent", "Foram 18 cancelamentos. A maioria cita o preço do plano mensal; listei cada um na aba Cancelamentos."],
  ["other", "Vale ligar para os maiores antes do fim do mês."],
  ["agent", "Combinado. Preparo a lista com os dez maiores e os contatos de cada um."],
  ["me", "Obrigada! Manda quando estiver pronta."],
  ["agent", "Pronto: a lista está no Drive, ordenada pelo valor do contrato."],
];

/** A long incoming message for the scrolled chat, even on the largest phone. */
const CONTRACTS = `Os dez maiores contratos de novembro foram estes.

- Ateliê Lagoa · R$ 9.300,00
- Mercado do Cais · R$ 8.820,00
- Café da Vila · R$ 8.100,00
- Livraria Ipê · R$ 7.250,00
- Estúdio Colina · R$ 7.045,00
- Oficina Cedro · R$ 6.870,00
- Papelaria Nuvem · R$ 6.450,00
- Padaria do Vale · R$ 5.780,00
- Casa do Sol · R$ 5.120,00
- Empório Maré · R$ 4.930,00`;

function messagesOf(dm: boolean, withList: boolean): Message[] {
  const turns = TURNS.filter(([who]) => !dm || who !== "other");
  return turns.map(([who, words], i) => ({
    id: `preview-dock-${i}`,
    channelId: CHANNEL,
    threadId: null,
    author:
      who === "agent"
        ? { type: "agent", id: PREVIEW_AGENT }
        : { type: "person", id: who === "me" ? PREVIEW_ME : PREVIEW_OTHER_MEMBER.userId },
    body: withList && i === turns.length - 1 ? CONTRACTS : words,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: today(9, i * 3),
  }));
}

/** The agent as someone it doesn't answer sees it: another person's own, only they talk to it. */
const LOCKED: Agent = {
  ...PREVIEW_AGENT_ROW,
  canTalk: false,
  audienceMode: "owner",
  ownerUserId: PREVIEW_OTHER_MEMBER.userId,
  owns: false,
};

/** A spreadsheet waiting to go with the message (no picture to read from the phone). */
const WAITING: PendingFile[] = [
  {
    id: "preview-file",
    uri: "file:///preview/vendas-novembro.xlsx",
    name: "vendas-novembro.xlsx",
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size: 48_000,
    state: "waiting",
  },
];

/** A request further down than what is read, with one more after it. */
const AWAY: ComponentProps<typeof AskBar>["away"] = {
  ask: {
    id: "preview-ask",
    kind: "approval",
    agentId: PREVIEW_AGENT,
    what: "",
    messageId: "preview-dock-10",
    order: 10,
  },
  more: 1,
};

type Step = "end" | "under" | "text" | "reply" | "mention" | "waiting" | "working" | "noai" | "locked";
/** The walk, in order (the DM's ends on `locked`). */
const WALK: readonly Step[] = ["end", "under", "text", "reply", "mention", "waiting", "working", "noai"];
/** What a step types in the field: words enough for three lines, the rows passing behind every one; the "@" picker. */
const TYPES: Partial<Record<Step, string>> = { text: TYPED, mention: "Combinado, @a" };

/**
 * Measuring builds only: a conversation's foot over its rows, as the conversation draws it: the stand-in rows by the
 * conversation's own row (`MessageRow`) in a list whose end room is the dock's height, the dock's box
 * (`DockBox`, the conversation's own, its ground included) with the conversation's field (`ChatComposer`: the "+",
 * the stickers, the mic, send) and the way back to the latest messages. `?v=sky`: a channel over its sky; `?v=dm`: a
 * DM with an agent, no background. It walks itself: at the end, then scrolled up so rows pass under the dock, then
 * the field's states over them (words typed, a reply with a file and someone typing, the "@" picker, a request waiting
 * out of view beside the way back, an agent at work, no AI) and, in the DM, the line that stands in the field's place for an agent that doesn't answer the reader.
 * `?only=reply,mention` walks those steps alone, each as the whole walk shows it: a Simulator slow to picture a step
 * holds each one longer within the time the pictures give a walk.
 */
export default function PreviewKitDock() {
  const { v, ms, only } = useLocalSearchParams<{ v?: string; ms?: string; only?: string }>();
  const orgId = useOrgId();
  const [cache] = useState(() => previewCache(orgId));
  const [api] = useState(silentApi);
  useEffect(() => () => cache.clear(), [cache]);
  return (
    <QueryClientProvider client={cache}>
      <ApiProvider client={api}>
        <WorkspaceRowData>
          <ConversationRowData channelId={CHANNEL}>
            <SheetHostProvider>
              <Dock dm={v === "dm"} step={Number(ms) > 0 ? Number(ms) : STEP_MS} only={only ? only.split(",") : null} />
            </SheetHostProvider>
          </ConversationRowData>
        </WorkspaceRowData>
      </ApiProvider>
    </QueryClientProvider>
  );
}

function Dock({ dm, step: stepMs, only }: { dm: boolean; step: number; only: string[] | null }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const orgId = useOrgId();
  const headerHeight = useHeaderHeight();
  const safe = useSafeAreaInsets();
  const keyboardAt = useReanimatedKeyboardAnimation();
  const look = useConversationLook(dm, dm ? "violet" : undefined, CHANNEL);
  // The channel over the workspace's sky (a channel's background as the person chooses it); the DM over none.
  const wallpaper = useMemo<Wallpaper | null>(() => (dm ? null : { kind: "sky", color: "sky" }), [dm]);
  const rows = useMemo(() => ({ ...look, wallpaper: wallpaper !== null }), [look, wallpaper]);
  const strength = wallpaperStrength(look.style === "bubbles");
  const [asks] = useState(() => new AskStore());
  const [float] = useState(createComposerFloat);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [dockHeight, setDockHeight] = useState(0);
  const boxHeight = useSharedValue(0);
  const bottomPad = Math.max(safe.bottom, 10);
  const lift = Math.max(0, bottomPad - KEYBOARD_GAP);
  const capsuleRest = useAnimatedStyle(() => ({ marginHorizontal: DOCK_REST * (1 - keyboardAt.progress.get()) }));
  const floatRest = useAnimatedStyle(() => ({
    paddingHorizontal: DOCK_SIDE + DOCK_REST * (1 - keyboardAt.progress.get()),
  }));
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const [contentHeight, setContentHeight] = useState(0);
  const [viewport, setViewport] = useState(0);
  const [step, setStep] = useState<{ name: Step; prefill: ComposerProps["prefill"] }>({ name: "end", prefill: null });
  const s = step.name;
  const scrolled = s !== "end";
  const withList = s === "under" || s === "reply" || s === "text" || s === "noai" || s === "locked";
  const messages = useMemo(() => messagesOf(dm, withList), [dm, withList]);
  // Reposition after the incoming list and the reply tray have actually been laid out, including on a direct tour.
  const offset = withList ? dockHeight + LIST_END_AIR + LIST_TAIL : scrolled ? UNDER : 0;
  useEffect(() => {
    if (viewport && contentHeight)
      list.current?.scrollTo({ y: Math.max(0, contentHeight - viewport - offset), animated: false });
  }, [contentHeight, viewport, offset]);
  const tag = dm ? "dm" : "sky";
  // In the DM, last, an agent that doesn't answer the reader: the box holds no field.
  const walk = (dm ? [...WALK, "locked" as const] : WALK).filter((name) => !only || only.includes(name));
  const show = (name: Step) => {
    const text = TYPES[name];
    setStep({ name, prefill: text ? { text, at: Date.now() } : null });
  };
  useTour([
    ...walk.map((name) => ({ name: `dock-${tag}-${name}`, ms: stepMs, run: () => show(name) })),
    { name: "done", ms: 0 },
  ]);
  const onBox = (e: LayoutChangeEvent) => {
    const height = e.nativeEvent.layout.height;
    boxHeight.set(height);
    setDockHeight(height);
  };
  const composer: Omit<ComposerProps, "voice"> = {
    placeholder: dm
      ? t("mobile.chat.messageTo", { name: PREVIEW_AGENT_ROW.name })
      : t("mobile.chat.messageIn", { channel: "produto" }),
    onSend: noop,
    onPlus: noop,
    media: { label: t("media.picker.send"), onPress: noop },
    float,
    mentionAt: refQuery,
    insertMention: insertRef,
    prefill: step.prefill,
    ...(s === "reply"
      ? {
          quote: (
            <ReplyQuote name={dm ? PREVIEW_AGENT_ROW.name : PREVIEW_OTHER_MEMBER.name} words={TYPED} onCancel={noop} />
          ),
          attachments: <AttachmentStrip files={WAITING} onRemove={noop} />,
          sendEmpty: true,
        }
      : {}),
    ...(s === "mention"
      ? {
          mention: ({ query, sigil, pick }) =>
            sigil === "#" ? null : (
              <MentionPicker query={query} pick={pick} channelId={CHANNEL} members={null} everyone={!dm} />
            ),
        }
      : {}),
    working:
      s === "working"
        ? {
            stop: {
              label: t("mobile.chat.stopAgent", { name: PREVIEW_AGENT_ROW.name, context: "female" }),
              onStop: noop,
            },
          }
        : null,
  };
  return (
    <AskStoreProvider store={asks}>
      <RowLookContext.Provider value={rows}>
        <ChatEdgeScope
          style={[styles.fill, { backgroundColor: colors.bg }]}
          onLayout={(e) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
        >
          {wallpaper && size ? (
            <ChatWallpaper
              wallpaper={wallpaper}
              strength={strength}
              width={size.width}
              height={size.height}
              style={styles.wallpaper}
            />
          ) : null}
          <PushedHeader title={dm ? PREVIEW_AGENT_ROW.name : "produto"} plate />
          <ScrollView
            ref={list}
            style={styles.fill}
            contentInsetAdjustmentBehavior="never"
            automaticallyAdjustContentInsets={false}
            contentContainerStyle={{ paddingTop: headerHeight + 8, paddingBottom: dockHeight + LIST_END_AIR }}
            onLayout={(e) => setViewport(e.nativeEvent.layout.height)}
            onContentSizeChange={(_, height) => setContentHeight(height)}
          >
            {chatScrollAnchor}
            {messages.map((m, i) => (
              <MessageRow key={m.id} message={m} grouped={groupsWith(messages[i - 1], m)} meId={PREVIEW_ME} readOnly />
            ))}
          </ScrollView>
          {/* Under the clear bar, as the conversation's top: the background itself, or the page's fade. */}
          {wallpaper && size ? (
            <WallpaperBand
              wallpaper={wallpaper}
              strength={strength}
              width={size.width}
              height={size.height}
              band={headerHeight + 28}
              solid={Math.min(1, headerHeight / (headerHeight + 28))}
            />
          ) : (
            <LinearGradient
              pointerEvents="none"
              colors={[colors.bg, colors.bg, withOpacity(colors.bg, 0)]}
              locations={[0, Math.min(1, headerHeight / (headerHeight + 28)), 1]}
              style={[styles.top, { height: headerHeight + 28 }]}
            />
          )}
          <KeyboardStickyView offset={{ opened: lift }} style={styles.dock} pointerEvents="box-none">
            {scrolled ? (
              <View style={[styles.jumpAt, s === "waiting" && styles.jumpBeside]} pointerEvents="box-none">
                <ToLatest
                  unseen={{
                    messages: 2,
                    firstKey: null,
                    authors: [`agent:${PREVIEW_AGENT}`],
                    working: [],
                    mentionsMe: false,
                  }}
                  onPress={noop}
                />
              </View>
            ) : null}
            <Animated.View style={floatRest} pointerEvents="box-none">
              <ComposerFloat slot={float} />
            </Animated.View>
            <DockBox
              onLayout={onBox}
              hasField={s !== "locked"}
              bottomPad={bottomPad}
              wall={wallpaper && size ? { wallpaper, strength, size } : null}
              boxHeight={boxHeight}
              keyboardAt={keyboardAt}
              lift={lift}
            >
              {s === "waiting" ? (
                <Animated.View style={capsuleRest}>
                  <DockPillRow leaving={false} there>
                    <AskBar away={AWAY} onSee={noop} runs={[]} consults={[]} canStop={notNow} onStop={noop} />
                  </DockPillRow>
                </Animated.View>
              ) : null}
              {s === "noai" ? <NoAiBanner banner={{ kind: "agent", agentId: PREVIEW_AGENT }} /> : null}
              {s === "reply" && !dm ? (
                <TypingLine typing={[{ id: PREVIEW_OTHER_MEMBER.userId, kind: "typing" }]} />
              ) : null}
              {s === "locked" ? (
                <AgentLocked agent={LOCKED} />
              ) : (
                <Animated.View style={capsuleRest}>
                  <ChatComposer
                    key={s}
                    {...composer}
                    orgId={orgId}
                    channelId={CHANNEL}
                    threadId={null}
                    agentId={dm ? PREVIEW_AGENT : null}
                    replyTo={null}
                    authorId={PREVIEW_ME}
                    voiceOn
                    onVoiceSent={noop}
                    prepareVoice={nothingToSend}
                    voiceAsk={notNow}
                    onRecording={noop}
                  />
                </Animated.View>
              )}
            </DockBox>
          </KeyboardStickyView>
        </ChatEdgeScope>
      </RowLookContext.Provider>
    </AskStoreProvider>
  );
}

/** The screen's own cache: who the stand-ins are, never read again from the server. */
function previewCache(orgId: string): QueryClient {
  const cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, refetchOnWindowFocus: false } },
  });
  cache.setQueryData(keys.me, PREVIEW_ME_ROW);
  cache.setQueryData(keys.agents(orgId), [PREVIEW_AGENT_ROW]);
  cache.setQueryData(keys.formerAgents(orgId), []);
  cache.setQueryData(keys.members(orgId), [PREVIEW_MEMBER, PREVIEW_OTHER_MEMBER]);
  cache.setQueryData(keys.roles(orgId), PREVIEW_ROLES);
  cache.setQueryData(keys.machines(orgId), []);
  cache.setQueryData(keys.consultations(orgId, CHANNEL), []);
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
  wallpaper: { position: "absolute", top: 0, left: 0 },
  top: { position: "absolute", top: 0, left: 0, right: 0 },
  dock: { position: "absolute", left: 0, right: 0, bottom: 0 },
  // Over the capsule's last button, as the conversation's (`ChatDock`'s `jumpAt`, at rest).
  jumpAt: {
    alignSelf: "flex-end",
    marginRight: DOCK_SIDE + JUMP_END + DOCK_REST,
    marginBottom: jumpRise({ ...JUMP_AT, pill: false }),
  },
  jumpBeside: { marginBottom: jumpRise({ ...JUMP_AT, pill: true }), zIndex: 1 },
});
