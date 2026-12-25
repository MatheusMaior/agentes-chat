import { formatBytes } from "@agenteschat/client/lib/files";
import { factsLine, fileType } from "@agenteschat/ui/file-name";
import { Image } from "expo-image";
import {
  type ComponentRef,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import Animated, { Easing, FadeIn, FadeOut, LinearTransition } from "react-native-reanimated";
import {
  CHROME_MAX_SCALE,
  COMPOSER_FILE_RADIUS,
  Icon,
  IconButton,
  SideScroll,
  Text,
  TOOL_H,
  TOUCH,
  useFontScale,
  useTheme,
} from "@/ui";
import { withAlpha } from "@/ui/palette";
import { SPACE } from "@/ui/rhythm";
import { variantStyle } from "@/ui/Text";
import { FileNameText } from "../files/FileNameText";
import { FilePaper } from "../files/FilePaper";
import { isLocalPdf, videoClock } from "../files/logic";
import { LocalPdfPage } from "../files/pdf-preview";
import { useStill } from "../files/VideoPlayer";
import type { AttachLanding, Frame } from "./attach/geometry";
import { CARD_H, CARD_PAD, CARD_W, capsDrop, PIC, picRadius } from "./attachment-size";

/** A photo, video or file picked for the next message, waiting in the field until it is sent with the words. */
export interface PendingFile {
  id: string;
  uri: string;
  name: string;
  type: string;
  /** Its size in bytes, when the picker told it (checked against the upload limit as it is picked). */
  size?: number;
  /** A photo's or video's own size in pixels, when the picker told it. */
  width?: number;
  height?: number;
  /** A video's length in seconds. */
  duration?: number;
  /** `sending` while its upload runs, `failed` when it didn't go (it stays, to try again). */
  state: "waiting" | "sending" | "failed";
}

/** How many go in one message. */
export const MAX_PENDING = 10;

const PIC_RADIUS = picRadius(COMPOSER_FILE_RADIUS);
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
const CARD_IN = FadeIn.duration(180).easing(EASE_OUT);
const CARD_OUT = FadeOut.duration(120).easing(EASE_OUT);
const CARD_MOVE = LinearTransition.duration(220).easing(EASE_OUT);
/** The caption's own size and line: the name and what it is are set in it. */
const CAPTION = variantStyle("caption");
/**
 * The air around the ×'s 32 inside its box: none on iOS (the circle is the box, its target grown by slop), 8 a side on
 * Android (laid out in Material's 48 target). Its column takes it back, so its circle sits 8 from the card's edge.
 */
const X_AIR = Platform.OS === "android" ? (TOUCH - TOOL_H) / 2 : 0;

const isImage = (f: PendingFile) => f.type.startsWith("image/");
const isVideo = (f: PendingFile) => f.type.startsWith("video/");

/**
 * What waits to go with the next message, inside the field over the words (the composer's `attachments`), as the web's
 * composer draws it: a row of cards of one size that slides sideways, the next card's start in sight under a fade. Each
 * card shows the file's picture (a photo, a video's still with its play mark, a document's paper or a PDF's first
 * page), its name in two lines at most, cut in the middle to keep its end, what it is under it (type, size, a video's
 * length), and its × in a column of its own. Sending (with a voice take), the picture dims and "Sending…" takes the
 * facts' place; one that didn't go says so in red and stays (send tries it again; the toast said why). While a picker
 * still hands files over (iOS converts a video after its picker closes), a card with a spinner holds their place. A
 * card that leaves fades and the others close the gap. More come from the "+", and the row slides to them.
 */
export function AttachmentStrip({
  files,
  preparing = false,
  onRemove,
  landing,
}: {
  files: readonly PendingFile[];
  /** A picker is still handing files over (iOS converting a video): a card with a spinner holds their place. */
  preparing?: boolean;
  onRemove: (id: string) => void;
  /**
   * Photos flying in from the attachment panel (`AttachPanel`): their cards come in as any other and say where their
   * pictures are, which wait unseen until their copies land on them.
   */
  landing?: AttachLanding;
}) {
  const { t } = useTranslation();
  const { colors: c, reducedMotion } = useTheme();
  const waiting = useSyncExternalStore(landing?.flying.subscribe ?? NO_LISTENING, landing?.flying.get ?? NO_FLIGHTS);
  if (files.length === 0 && !preparing) return null;
  const motion = reducedMotion ? {} : { entering: CARD_IN, exiting: CARD_OUT, layout: CARD_MOVE };
  return (
    <SideScroll
      endOnGrow={files.length > 0}
      fade={c.raised}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.row}
    >
      {files.map((f) => {
        const flying = waiting.has(f.id);
        return (
          <Animated.View key={f.id} {...motion}>
            <Card
              file={f}
              flying={flying}
              onRemove={() => onRemove(f.id)}
              spot={flying && landing ? <LandingSpot id={f.id} onFrame={landing.onFrame} /> : null}
            />
          </Animated.View>
        );
      })}
      {preparing ? (
        <Animated.View key="preparing" {...motion}>
          <View style={[styles.card, { backgroundColor: c.chip }]} accessible>
            <View style={styles.body}>
              <View style={[styles.pic, styles.spin]}>
                <ActivityIndicator color={c.faint} />
              </View>
              <Text variant="caption" tone="muted" style={styles.getting}>
                {t("mobile.chat.attach.preparing")}
              </Text>
            </View>
          </View>
        </Animated.View>
      ) : null}
    </SideScroll>
  );
}

const NO_FLIGHTS = (): ReadonlySet<string> => NOTHING_FLYING;
const NOTHING_FLYING: ReadonlySet<string> = new Set();
const NO_LISTENING = () => () => {};

/**
 * Where a card's picture sits in the window, for the copy flying to it: measured as it is laid out, and again as the
 * field grows to its new row, the dock settles under it and the row slides to its new cards.
 */
function LandingSpot({ id, onFrame }: { id: string; onFrame: (id: string, frame: Frame) => void }) {
  const spot = useRef<ComponentRef<typeof View>>(null);
  const measure = useCallback(() => {
    spot.current?.measureInWindow((x, y, w, h) => {
      if (w > 0 && h > 0) onFrame(id, { x, y, w, h });
    });
  }, [id, onFrame]);
  useEffect(() => {
    const again = [setTimeout(measure, 120), setTimeout(measure, 260), setTimeout(measure, 420)];
    return () => {
      for (const timer of again) clearTimeout(timer);
    };
  }, [measure]);
  return (
    <View ref={spot} collapsable={false} onLayout={measure} pointerEvents="none" style={StyleSheet.absoluteFill} />
  );
}

/**
 * A waiting file's card, on the field's quiet tray (the web's `--tray`). `flying`: its photo is on its way from the
 * panel, its picture unseen until the copy lands on it (`spot` says where).
 */
function Card({
  file: f,
  flying,
  onRemove,
  spot,
}: {
  file: PendingFile;
  flying: boolean;
  onRemove: () => void;
  spot: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { colors: c } = useTheme();
  const k = Math.min(useFontScale(), CHROME_MAX_SCALE);
  const video = isVideo(f);
  const still = useStill(f.uri, video ? { uri: f.uri } : null);
  // What it is takes a second line where one doesn't hold it (a long size beside a video's length, a large text size):
  // the name keeps to one line then, so the card's three lines hold both.
  const [factLines, setFactLines] = useState(1);
  const type = fileType(f.name);
  const length = video ? f.duration || still?.duration || 0 : 0;
  const facts = factsLine([
    type,
    f.size !== undefined ? formatBytes(i18n.language || "en", f.size) : null,
    length > 0 ? videoClock(length) : null,
  ]);
  const sending = f.state === "sending";
  const failed = f.state === "failed";
  const meta = sending ? t("channel.fileUploading") : failed ? t("channel.fileNotSent") : facts;
  const label = t(
    sending ? "mobile.chat.attach.sending" : failed ? "mobile.chat.attach.failed" : "mobile.chat.attach.waiting",
    { name: f.name },
  );
  const rise = capsDrop((CAPTION.fontSize ?? 12) * k, (CAPTION.lineHeight ?? 16) * k);
  const frame = still?.frame ?? null;
  return (
    <View style={[styles.card, { backgroundColor: c.chip }]}>
      <View style={styles.body} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={[styles.pic, sending && styles.dim]}>
          <View style={[StyleSheet.absoluteFill, flying && styles.unseen]}>
            {isImage(f) ? (
              <Image source={{ uri: f.uri }} contentFit="cover" transition={120} style={StyleSheet.absoluteFill} />
            ) : (
              <View style={styles.middle}>
                <FilePaper
                  type={type}
                  page={isLocalPdf(f) && !video ? <LocalPdfPage uri={f.uri} /> : undefined}
                  ground={[c.raised, c.chip]}
                />
              </View>
            )}
            {/* A video's still, once its frame is in, over the paper that said its type until then. */}
            {frame ? (
              <>
                <Image source={frame} contentFit="cover" transition={120} style={StyleSheet.absoluteFill} />
                <View style={[StyleSheet.absoluteFill, { backgroundColor: withAlpha(c.scrim, 0.55) }]} />
                <View style={styles.middle}>
                  <Icon name="play" size={16} color="#fff" />
                </View>
              </>
            ) : null}
            {isImage(f) || frame ? <View style={[styles.edge, { borderColor: c.line }]} /> : null}
          </View>
          {spot}
        </View>
        <View style={[styles.text, { marginTop: -rise }]}>
          <FileNameText name={f.name} lines={factLines > 1 ? 1 : 2} variant="caption" tone="ink" style={styles.name} />
          {meta ? (
            <Text
              variant="caption"
              tone={failed ? "danger" : "muted"}
              style={styles.facts}
              onTextLayout={(e) => setFactLines(Math.max(1, e.nativeEvent.lines.length))}
            >
              {meta}
            </Text>
          ) : null}
        </View>
      </View>
      {failed ? <View pointerEvents="none" style={[styles.ring, { borderColor: withAlpha(c.danger, 0.45) }]} /> : null}
      {/* What a screen reader says of it; its × stays a button of its own. */}
      <View style={StyleSheet.absoluteFill} accessible accessibilityLabel={label} />
      {/* Not while it goes: its column stays, so nothing moves when it comes back. */}
      <View
        style={[styles.x, sending && styles.away]}
        pointerEvents={sending ? "none" : "auto"}
        accessibilityElementsHidden={sending}
        importantForAccessibility={sending ? "no-hide-descendants" : "auto"}
      >
        <IconButton
          icon="x"
          small
          label={t("mobile.chat.attach.remove", { name: f.name })}
          onPress={onRemove}
          disabled={sending}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: SPACE[2] },
  // Its photo is still flying to it.
  unseen: { opacity: 0 },
  card: {
    width: CARD_W,
    minHeight: CARD_H,
    flexDirection: "row",
    alignItems: "center",
    padding: CARD_PAD,
    borderRadius: COMPOSER_FILE_RADIUS,
    borderCurve: "continuous",
  },
  // The picture and the words: the picture at the top, the words beside it.
  body: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: SPACE[3] },
  pic: { width: PIC, height: PIC, borderRadius: PIC_RADIUS, borderCurve: "continuous", overflow: "hidden" },
  middle: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  spin: { alignItems: "center", justifyContent: "center" },
  // A photo or a video's still keeps its edge on the card's grey, whatever colour its own edge is.
  edge: { ...StyleSheet.absoluteFill, borderRadius: PIC_RADIUS, borderWidth: StyleSheet.hairlineWidth },
  // On its way: its picture waits behind a veil.
  dim: { opacity: 0.45 },
  // The name's capitals on the picture's top (`capsDrop`), what it is right under it.
  text: { flex: 1, minWidth: 0 },
  name: { fontWeight: "600" },
  // "Getting the files ready…" beside its spinner, on the picture's middle.
  getting: { flex: 1, minWidth: 0, alignSelf: "center" },
  facts: { fontVariant: ["tabular-nums"] },
  // One that didn't go: a red line inside its edge, drawn over it so nothing in it moves.
  ring: {
    ...StyleSheet.absoluteFill,
    borderRadius: COMPOSER_FILE_RADIUS,
    borderCurve: "continuous",
    borderWidth: 1,
  },
  // The ×'s column: its circle 8 from the card's edge, 4 from the words.
  x: { marginLeft: SPACE[1] - X_AIR, marginRight: -X_AIR },
  away: { opacity: 0 },
});
