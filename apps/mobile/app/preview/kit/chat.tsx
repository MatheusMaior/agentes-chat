import type { LiveRun } from "@agenteschat/client";
import { useLocalSearchParams } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { type ComponentRef, useMemo, useRef, useState } from "react";
import { Platform, Text as RNText, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ONE_A_SIDE } from "@/features/chat/bar-layout";
import { ChatPeek } from "@/features/chat/ChatPeek";
import { ChatWallpaper } from "@/features/chat/ChatWallpaper";
import { PEEK_AT } from "@/features/chat/peek";
import { backGrows } from "@/features/chat/pill-room";
import { DockBox } from "@/features/chat/screen/ChatDock";
import { MenuBar } from "@/features/chat/screen/ChatHeader";
import { DOCK_SIDE } from "@/features/chat/screen/constants";
import { ChannelPill } from "@/features/chat/screen/pills";
import { useTour } from "@/features/preview/tour";
import { PushedHeader } from "@/features/shared/parts";
import { SheetHostProvider } from "@/features/shared/SheetHost";
import { Composer, SCREEN_X, Text } from "@/ui";
import { BarFade } from "@/ui/BarFade";
import { barFade } from "@/ui/bar-fade";
import { ChatEdgeScope, chatScrollAnchor } from "@/ui/EdgeBlur";
import { ToastAnchorInView } from "@/ui/Toast";
import { useTheme } from "@/ui/theme";

/**
 * Measuring builds only: a conversation's page reduced to its bar and its foot: the system's bar with the name, a few
 * lines standing for messages, and the composer at the foot as a conversation docks it.
 */
export default function PreviewKitChat() {
  const { v } = useLocalSearchParams<{ v?: string }>();
  return v === "edge" && Platform.OS === "ios" ? <HeaderPreview /> : <DockPreview />;
}

const noop = () => {};
const NO_RUNS: LiveRun[] = [];
/** One item a side, the back button's count beside its arrow. */
const SIDES = { ...ONE_A_SIDE, back: backGrows("3") };
const sample = [
  "No resumo da manhã, separei os gráficos por região e coloquei a evolução das vendas logo abaixo.",
  "Podemos abrir a apresentação com os resultados do trimestre e deixar as perguntas para o final.",
  "As imagens e os dados de cada equipe já estão na pasta compartilhada.",
  "Perfeito, vou revisar a versão final agora. Quando terminar, te aviso por aqui.",
];

/** `preview/kit?page=chat&v=edge` on the iOS runner. Check a flat background and text passing under the glass. */
function HeaderPreview() {
  const { colors } = useTheme();
  const safe = useSafeAreaInsets();
  const bar = useHeaderHeight();
  const { width, height: screen } = useWindowDimensions();
  const pull = useSharedValue(0);
  const boxHeight = useSharedValue(0);
  const keyboardAt = { height: useSharedValue(0), progress: useSharedValue(0) };
  const [paper, setPaper] = useState(false);
  const [largeGroup, setLargeGroup] = useState(false);
  const wallpaper = { kind: "drawings", color: "mist" } as const;
  const { band } = barFade(bar);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  useTour([
    { name: "header-rest", ms: 500 },
    { name: "header-text", ms: 500, run: () => scroll.current?.scrollTo({ y: band, animated: false }) },
    {
      name: "peek-on-paper",
      ms: 700,
      run: () => {
        setPaper(true);
        pull.set(PEEK_AT);
      },
    },
    { name: "large-group", ms: 500, run: () => setLargeGroup(true) },
    { name: "done", ms: 0 },
  ]);
  const pill = useMemo(
    () => (
      <ChannelPill
        title={largeGroup ? "Planejamento de campanhas e parcerias" : "Equipe"}
        locked={largeGroup}
        face={{
          agentIds: largeGroup
            ? ["preview-agent", "preview-two", "preview-three", "preview-four"]
            : ["preview-agent", "preview-two", "preview-three"],
          personIds: [],
          count: largeGroup ? 7 : 3,
        }}
        runs={NO_RUNS}
        inView
        label="Equipe"
        extraActions={0}
        leadRoom={0}
        sides={SIDES}
        onPress={noop}
        onHold={noop}
        holdHint="Opções"
      />
    ),
    [largeGroup],
  );
  return (
    <SheetHostProvider>
      <ChatEdgeScope style={[styles.fill, { backgroundColor: colors.bg }]}>
        {paper ? (
          <ChatWallpaper wallpaper={wallpaper} width={width} height={screen} style={StyleSheet.absoluteFill} />
        ) : null}
        <MenuBar
          title="Equipe"
          pill={pill}
          back="3"
          label="Opções"
          work={[]}
          waiting={0}
          onPress={noop}
          options={{ kind: "conversation", channelId: "preview-channel", onPins: noop, onSearch: noop }}
        />
        <ScrollView
          ref={scroll}
          contentInsetAdjustmentBehavior="never"
          contentContainerStyle={[styles.history, { paddingTop: band, minHeight: screen + band }]}
        >
          {chatScrollAnchor}
          <View style={[styles.message, { backgroundColor: colors.plate }]}>
            {sample.map((line) => (
              <Text key={line}>{line}</Text>
            ))}
          </View>
        </ScrollView>
        <DockBox
          hasField
          bottomPad={Math.max(safe.bottom, 10)}
          wall={paper ? { wallpaper, strength: 1, size: { width, height: screen } } : null}
          boxHeight={boxHeight}
          onLayout={(event) => boxHeight.set(event.nativeEvent.layout.height)}
          keyboardAt={keyboardAt}
          lift={0}
        >
          <ChatPeek agentId="preview-agent" pull={pull} />
          <Composer liquid placeholder="Mensagem em Equipe" onSend={noop} onPlus={noop} />
        </DockBox>
        <BarFade color={colors.bg} bar={bar} />
      </ChatEdgeScope>
    </SheetHostProvider>
  );
}

function DockPreview() {
  const { colors } = useTheme();
  const safe = useSafeAreaInsets();
  // The dock's height, which Android's snackbar keeps over, as the conversation publishes it (ChatScreen's DockRoom).
  const [dock, setDock] = useState(0);
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg }]}>
      <PushedHeader title="Atlas" />
      <View style={styles.messages}>
        {["Bom dia! O relatório de vendas está no Drive.", "Quer que eu mande para o time?"].map((line) => (
          <View key={line} style={[styles.bubble, { backgroundColor: colors.plate }]}>
            <RNText style={{ color: colors.ink, fontSize: 16 }}>{line}</RNText>
          </View>
        ))}
      </View>
      <KeyboardStickyView>
        {/* Inset from the sides and the foot as the conversation's dock does (ChatDock's `composer`, ChatScreen's
            `bottomPad`): the bar has no side inset of its own. */}
        <View
          style={[styles.dock, { paddingBottom: Math.max(safe.bottom, 10) }]}
          onLayout={(e) => setDock(Math.round(e.nativeEvent.layout.height))}
        >
          <Composer placeholder="Mensagem" onSend={() => {}} onPlus={() => {}} />
        </View>
        {Platform.OS === "android" ? <ToastAnchorInView height={dock} ridesKeyboard /> : null}
      </KeyboardStickyView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  history: { paddingHorizontal: SCREEN_X },
  message: { padding: 16, gap: 12, borderRadius: 16 },
  messages: { flex: 1, justifyContent: "flex-end", gap: 8, paddingHorizontal: SCREEN_X, paddingBottom: 12 },
  dock: { paddingHorizontal: DOCK_SIDE, paddingTop: 6 },
  bubble: { alignSelf: "flex-start", borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10, maxWidth: "80%" },
});
