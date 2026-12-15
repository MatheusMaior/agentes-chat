import type { ArtifactDetail } from "@agenteschat/client";
import { useQuery } from "@tanstack/react-query";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FlatList, StyleSheet, View } from "react-native";
import { PdfUtil, PdfView } from "react-native-pdf-light";
import { type SharedValue, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PressScale, SCREEN_X, sidesPastFold, useFoldRoom, useReducedMotion } from "@/ui";
import { useContentWidth } from "@/ui/pane";
import { useMediaPins, useOpenFileTalk, useRevealHere } from "../live-files/talk/hooks";
import { commentSelection, draftPin, type MediaPin, pagePins, pinUnder, pointMark } from "../live-files/talk/logic";
import { PicturePins } from "../live-files/talk/PicturePins";
import { useTalkAbout } from "../live-files/talk/store";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useMeId, useOrgId } from "../shared/hooks";
import { pdfCopyKey } from "./logic";
import { PageBones } from "./PageBones";
import { PDF_GAP, type PdfLanding, type PdfSheet, pageTarget, pdfLayout, readablePages, readingPage } from "./pdf";
import { usePdfCopy } from "./pdf-preview";
import { ViewerToolbar } from "./ViewerToolbar";

/**
 * A PDF on its screen (ADR 0208): its pages one under the other on the grouped gray, each a white page as wide as the
 * screen less its sides, drawn by the system's own PDF renderer (CGPDFDocument on iOS, PdfRenderer on Android, through
 * `react-native-pdf-light`) from a copy in the cache, read once per version. Each page's open comments are pinned on
 * it (a tap on one opens its message). A touch held on a page marks that page and that point: the conversation is
 * pushed over the PDF about it ("About page 3 of the PDF" over the composer), the person's pin left on the spot while
 * the comment is unsent. A message's line about a page scrolls to it. No pinch zoom: the pins stand on the page as
 * laid out, and a zoom of the system's would draw over them.
 */
export function PdfPages({ detail, talkFile }: { detail: ArtifactDetail; talkFile: ArtifactDetail | undefined }) {
  const { t } = useTranslation();
  const c = useColors();
  const width = useContentWidth();
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const sides = sidesPastFold(insets, useFoldRoom());
  const paddingLeft = SCREEN_X + sides.left;
  const paddingRight = SCREEN_X + sides.right;
  // The copy its cards' first page was drawn from, when one was (`usePdfCopy`): one download for both.
  const copy = usePdfCopy(detail);
  const orgId = useOrgId();
  const path = copy.data?.path;
  // Only opening the document reads every page. On Android this holds the native PDF lock until it finishes.
  const pages = useQuery({
    queryKey: [...pdfCopyKey(orgId, detail.id, detail.shownVersion), "sizes"],
    queryFn: async () => {
      if (!path) throw new Error("no PDF");
      const sizes = await PdfUtil.getPageSizes(path);
      if (!readablePages(sizes)) throw new Error("invalid PDF pages");
      return sizes;
    },
    enabled: !!path,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const retry = async () => {
    // The system may have removed the cached file since a card first showed it.
    const fresh = await copy.refetch();
    if (fresh.isSuccess && pages.isError) await pages.refetch();
  };
  const pageWidth = Math.max(1, width - SCREEN_X * 2);
  const sheets = useMemo(() => pdfLayout(pages.data ?? [], pageWidth), [pages.data, pageWidth]);
  const count = sheets.length;

  // ── Its conversation (ADR 0208) ──
  const pins = useMediaPins(talkFile);
  const openTalk = useOpenFileTalk(talkFile);
  const meId = useMeId();
  // The comment being written about a point of it: its pin stays there while the comment is unsent.
  const about = useTalkAbout(talkFile?.conversation?.channelId ?? "");
  const draft = useMemo(
    () => draftPin(about, detail.id, meId ? { type: "user", id: meId } : null),
    [about, detail.id, meId],
  );
  const zoom = useSharedValue(1);
  const onPin = useCallback((messageId: string) => openTalk({ messageId, selection: null }), [openTalk]);
  const onMark = useCallback(
    (page: number, mark: NonNullable<ReturnType<typeof pointMark>>) => {
      openTalk({ selection: commentSelection(pins, { mark, page }, detail.shownVersion) });
    },
    [openTalk, pins, detail.shownVersion],
  );
  // A page button and a link from the conversation both go straight to the requested page. If several short
  // pages fit at the end, keep the one the reader chose until they scroll by hand.
  const list = useRef<FlatList<PdfSheet>>(null);
  const [index, setIndex] = useState(0);
  const [viewport, setViewport] = useState(0);
  const landing = useRef<PdfLanding | null>(null);
  const offset = useRef(0);
  const turn = (to: number, markY?: number) => {
    const target = pageTarget(sheets, to, viewport, markY);
    if (!target) return;
    landing.current = { ...target, moving: !reduced && Math.abs(offset.current - target.offset) >= 1 };
    setIndex(to);
    list.current?.scrollToOffset({ offset: target.offset, animated: !reduced });
  };
  useRevealHere(detail.id, count > 0 && viewport > 0 && !!path, (selection) => {
    if (selection.page) turn(selection.page - 1, selection.mark?.y);
  });
  const failed = copy.isError || pages.isError;
  const reader = () => {
    if (failed)
      return (
        <View style={[styles.middle, { backgroundColor: c.grouped }]}>
          <LoadFailed title={t("mobile.files.talk.pdfFailed")} onRetry={() => void retry()} />
        </View>
      );
    if (!copy.data) return <PageBones />;
    if (!pages.data || !path) return <PageBones />;
    return (
      <FlatList
        ref={list}
        key={pageWidth}
        data={sheets}
        initialScrollIndex={index}
        onLayout={(e) => setViewport(e.nativeEvent.layout.height)}
        onScrollBeginDrag={() => {
          landing.current = null;
        }}
        scrollEventThrottle={64}
        onScroll={({ nativeEvent }) => {
          const y = nativeEvent.contentOffset.y;
          offset.current = y;
          const target = landing.current;
          if (target && Math.abs(y - target.offset) < 1) target.moving = false;
          setIndex(readingPage(sheets, y, nativeEvent.layoutMeasurement.height, target));
        }}
        keyExtractor={(_, i) => String(i)}
        style={[styles.fill, { backgroundColor: c.grouped }]}
        // The line under the screen keeps the bottom's room.
        contentContainerStyle={styles.pages}
        getItemLayout={(_, i) => sheets[i]}
        initialNumToRender={2}
        maxToRenderPerBatch={2}
        windowSize={5}
        showsVerticalScrollIndicator
        renderItem={({ item, index }) => (
          <PdfPage
            path={path}
            page={index + 1}
            count={count}
            width={pageWidth}
            height={item.height}
            pins={pins}
            draft={draft?.selection.page === index + 1 ? draft : null}
            zoom={zoom}
            onRetry={copy.refetch}
            canTalk={!!talkFile}
            onPin={onPin}
            onMark={onMark}
          />
        )}
      />
    );
  };
  return (
    <View style={styles.fill}>
      <View style={styles.fill}>{reader()}</View>
      <View
        style={{
          backgroundColor: c.grouped,
          paddingLeft,
          paddingRight,
          paddingTop: (!failed && count > 1) || talkFile ? 8 : 0,
          paddingBottom: Math.max(insets.bottom, 12),
        }}
      >
        <ViewerToolbar
          width={width - paddingLeft - paddingRight}
          file={talkFile}
          index={index}
          count={failed ? 0 : count}
          onTurn={turn}
        />
      </View>
    </View>
  );
}

/** One page: white, its comments' pins over it, a tap reading a pin, a held touch marking a point there. */
const PdfPage = memo(function PdfPage({
  path,
  page,
  count,
  width,
  height,
  pins,
  draft,
  zoom,
  onRetry,
  canTalk,
  onPin,
  onMark,
}: {
  path: string;
  /** From 1. */
  page: number;
  count: number;
  width: number;
  height: number;
  pins: readonly MediaPin[];
  draft: MediaPin | null;
  zoom: SharedValue<number>;
  onRetry: () => Promise<unknown>;
  canTalk: boolean;
  onPin: (messageId: string) => void;
  onMark: (page: number, mark: NonNullable<ReturnType<typeof pointMark>>) => void;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const here = useMemo(() => pagePins(pins, page), [pins, page]);
  const spot = (x: number, y: number) => ({ x: x / width, y: y / height, width, height });
  const tap = (x: number, y: number) => {
    const pin = pinUnder(here, spot(x, y));
    if (pin) onPin(pin.messageId);
  };
  const hold = (x: number, y: number) => {
    const mark = pointMark(spot(x, y));
    if (mark) onMark(page, mark);
  };
  if (failed)
    return (
      <View style={[styles.failed, { width, height }]}>
        <LoadFailed
          title={t("mobile.files.talk.pdfFailed")}
          onRetry={() => void onRetry().then(() => setFailed(false))}
        />
      </View>
    );
  return (
    <PressScale
      disabled={!canTalk}
      to={1}
      haptic={false}
      onPress={(e) => tap(e.nativeEvent.locationX, e.nativeEvent.locationY)}
      onLongPress={(e) => hold(e.nativeEvent.locationX, e.nativeEvent.locationY)}
      // The system's own press and hold; a finger that scrolls the pages instead cancels it.
      delayLongPress={450}
      accessibilityLabel={t("mobile.files.talk.pdfPage", { page, count })}
      accessibilityHint={canTalk ? t("mobile.files.talk.hint.pdf") : undefined}
      style={[styles.page, { width, height }]}
    >
      <PdfView
        source={path}
        page={page - 1}
        resizeMode="contain"
        style={{ width, height }}
        onError={() => setFailed(true)}
      />
      {here.length > 0 || draft ? <PicturePins pins={here} zoom={zoom} draft={draft} /> : null}
    </PressScale>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  pages: { paddingTop: PDF_GAP },
  middle: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: SCREEN_X },
  // A page as paper reads: white whatever the theme, on the gray between pages.
  page: { alignSelf: "center", marginBottom: PDF_GAP, backgroundColor: "#fff" },
  failed: { alignSelf: "center", marginBottom: PDF_GAP, alignItems: "center", justifyContent: "center" },
});
