import { clockHour } from "@agenteschat/client/lib/format";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  type SharedValue,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { Button, GroupedList, GroupedRow, SHEET_X, SheetBar, useTheme } from "@/ui";
import { SheetLists } from "@/ui/Grouped";
import { SHEET_TOP } from "@/ui/Sheet";
import { ChannelsArt, ComputerArt, HelloArt, LockArt, MemoryArt, ReadyArt, type TourWords, WikiArt } from "./art";
import { TOUR_PAGES, type TourPage } from "./logic";
import { Head } from "./parts";
import { SkyPage } from "./SkyPage";
import { RowMark, type WelcomeRow } from "./WelcomeView";

/**
 * The sky over a page's words, under the grabber's room; the last page's is shorter, its list needs the room. Tall
 * enough for the tallest picture (the lock screen: its date, its clock and two notifications) to stand clear of the
 * grabber: at 232 it rose under it.
 */
const ART = 288;
const READY_ART = 144;

const ANDROID = Platform.OS === "android";

/**
 * The tour (ADR 0160, addendum of 2026-11-26, on the phone): seven pages in a pager the finger swipes, each one idea
 * with its picture on the sky (the right hand's hello, an agent's computer and its live line, the channels, the wiki,
 * the memories, the lock screen with a routine and a request, everything ready with what is left), dots that follow the
 * finger, × to leave, Next and, on the last, Start. The sheet fits it: the pager is as tall as its tallest page, and
 * the others, stretched to it, give the rest to their sky (`SkyPage`), so no page leaves an empty band over the dots.
 * Only words and taps: the sheet (`ArrivalTourSheet`) and the preview hand it what it shows. `page` is the parent's: it
 * opens there and Next moves it.
 */
export function TourView({
  words,
  ready,
  page,
  onPage,
  onClose,
  onDone,
}: {
  words: TourWords;
  /** The last page's list: what is in place and what is left, each with its way there. */
  ready: readonly WelcomeRow[];
  page: number;
  onPage: (page: number) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation();
  const window = useWindowDimensions();
  const [width, setWidth] = useState(window.width);
  const scroll = useAnimatedRef<Animated.ScrollView>();
  const x = useSharedValue(page * width);
  const onScroll = useAnimatedScrollHandler((e) => {
    x.set(e.contentOffset.x);
  });
  // The page the parent asks for, from Next (or the preview's walk): the pager slides there.
  const shown = useRef(page);
  useEffect(() => {
    if (shown.current === page) return;
    shown.current = page;
    scroll.current?.scrollTo({ x: page * width, animated: true });
  }, [page, width, scroll]);
  const settle = (offset: number) => {
    const at = Math.max(0, Math.min(TOUR_PAGES.length - 1, Math.round(offset / width)));
    shown.current = at;
    if (at !== page) onPage(at);
  };
  const onLayout = (e: LayoutChangeEvent) => {
    const w = Math.round(e.nativeEvent.layout.width);
    if (w > 0 && w !== width) setWidth(w);
  };
  // "Yesterday" as the app's own list says it in its time column.
  const times = useMemo(() => sampleTimes(i18n.language, t("mobile.time.yesterday")), [i18n.language, t]);
  const last = page === TOUR_PAGES.length - 1;
  return (
    <View onLayout={onLayout}>
      <Animated.ScrollView
        ref={scroll}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentOffset={{ x: page * width, y: 0 }}
        onMomentumScrollEnd={(e) => settle(e.nativeEvent.contentOffset.x)}
      >
        {TOUR_PAGES.map((p) => (
          <View key={p} style={{ width }}>
            <TourPageView page={p} words={words} ready={ready} times={times} />
          </View>
        ))}
      </Animated.ScrollView>
      {/* × over the sky, where every sheet has its close. */}
      <View style={styles.bar} pointerEvents="box-none">
        <SheetBar inset onClose={onClose} />
      </View>
      <View style={styles.foot}>
        <Dots x={x} width={width} label={t("arrival.welcome.stepOf", { n: page + 1, total: TOUR_PAGES.length })} />
        <Button
          variant="primary"
          wide
          label={last ? t("arrival.welcome.start") : t("arrival.welcome.next")}
          onPress={last ? onDone : () => onPage(page + 1)}
        />
      </View>
    </View>
  );
}

/** One page: its picture on the sky, its title and its words (the last one, its list too). */
function TourPageView({
  page,
  words,
  ready,
  times,
}: {
  page: TourPage;
  words: TourWords;
  ready: readonly WelcomeRow[];
  times: Times;
}) {
  const { t } = useTranslation();
  const { org, first, personal } = words;
  let title: string;
  let lead: string;
  let art: ReactNode;
  switch (page) {
    case "hello":
      title = personal
        ? first
          ? t("arrival.welcome.hello.titlePersonal", { first })
          : t("arrival.welcome.hello.titleNoNamePersonal")
        : first
          ? t("arrival.welcome.hello.title", { org, first })
          : t("arrival.welcome.hello.titleNoName", { org });
      lead = personal ? t("arrival.welcome.hello.textPersonal") : t("arrival.welcome.hello.text");
      art = <HelloArt words={words} />;
      break;
    case "computer":
      title = t("arrival.welcome.computer.title");
      lead = ANDROID ? t("mobile.arrival.tour.computerTextAndroid") : t("mobile.arrival.tour.computerText");
      art = <ComputerArt words={words} />;
      break;
    case "channels":
      title = personal ? t("arrival.welcome.channels.titlePersonal") : t("arrival.welcome.channels.title");
      lead = personal ? t("arrival.welcome.channels.textPersonal") : t("arrival.welcome.channels.text");
      art = <ChannelsArt words={words} times={times.list} />;
      break;
    case "wiki":
      title = personal ? t("arrival.welcome.wiki.titlePersonal") : t("arrival.welcome.wiki.title", { org });
      lead = personal ? t("arrival.welcome.wiki.textPersonal") : t("arrival.welcome.wiki.text");
      art = <WikiArt words={words} />;
      break;
    case "memory":
      title = t("arrival.welcome.memory.title");
      lead = t("arrival.welcome.memory.text");
      art = <MemoryArt words={words} />;
      break;
    case "routines":
      title = t("arrival.welcome.routines.title");
      lead = t("arrival.welcome.routines.text");
      art = <LockArt words={words} date={times.date} clock={times.clock} nine={times.nine} />;
      break;
    default: {
      const left = ready.filter((r) => r.state !== "done").length;
      title = t("arrival.welcome.ready.title");
      lead = left > 0 ? t("arrival.welcome.ready.left", { count: left }) : "";
      art = <ReadyArt words={words} />;
    }
  }
  return (
    <SkyPage
      art={<View style={page === "hello" || page === "ready" ? styles.stand : styles.cards}>{art}</View>}
      height={page === "ready" ? READY_ART : ART}
    >
      <Head title={title} lead={lead} />
      {page === "ready" && ready.length > 0 ? (
        <SheetLists inset={SHEET_X}>
          <GroupedList>
            {ready.map((row) => (
              <GroupedRow
                key={row.key}
                leading={<RowMark state={row.state} color={words.lead.look.color} />}
                label={row.text}
                labelLines={2}
                {...(row.action ? { action: row.action } : {})}
              />
            ))}
          </GroupedList>
        </SheetLists>
      ) : null}
    </SkyPage>
  );
}

/** The dots under the pages: the one in view full, the others faint, each following the finger between two pages. */
function Dots({ x, width, label }: { x: SharedValue<number>; width: number; label: string }) {
  return (
    <View style={styles.dots} accessible accessibilityRole="text" accessibilityLabel={label}>
      {TOUR_PAGES.map((p, i) => (
        <Dot key={p} i={i} x={x} width={width} />
      ))}
    </View>
  );
}

function Dot({ i, x, width }: { i: number; x: SharedValue<number>; width: number }) {
  const { colors } = useTheme();
  const style = useAnimatedStyle(() => {
    const near = Math.max(0, 1 - Math.abs(x.get() / Math.max(1, width) - i));
    return { opacity: 0.25 + 0.75 * near, transform: [{ scale: 1 + 0.25 * near }] };
  });
  return <Animated.View style={[styles.dot, { backgroundColor: colors.ink }, style]} />;
}

interface Times {
  /** The channels' last messages: this morning, then yesterday. */
  list: [string, string, string, string];
  /** Today as the lock screen says it, its clock, and when the routine ran. */
  date: string;
  clock: string;
  nine: string;
}

/** The pictures' times in the person's language: a morning's hours, "yesterday", today's date. */
function sampleTimes(locale: string, yesterday: string): Times {
  const at = (h: number, m: number) => {
    const d = new Date();
    d.setHours(h, m, 0, 0);
    try {
      return new Intl.DateTimeFormat(locale, { hour: clockHour(locale), minute: "2-digit" }).format(d);
    } catch {
      return `${h}:${String(m).padStart(2, "0")}`;
    }
  };
  let date = "";
  try {
    date = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long" }).format(new Date());
  } catch {
    date = "";
  }
  return { list: [at(8, 42), at(9, 10), yesterday, yesterday], date, clock: at(9, 41), nine: at(9, 0) };
}

const styles = StyleSheet.create({
  // Figures stand on the sky's edge; a picture of the app's parts stands clear of it.
  stand: { width: "100%", flex: 1, alignItems: "center", justifyContent: "flex-end" },
  cards: { width: "100%", flex: 1, alignItems: "center", justifyContent: "flex-end", paddingBottom: 24 },
  bar: { position: "absolute", top: 0, left: 0, right: 0, paddingTop: SHEET_TOP, paddingHorizontal: SHEET_X },
  foot: { paddingHorizontal: SHEET_X, paddingTop: 16, paddingBottom: 24, gap: 16 },
  dots: { flexDirection: "row", justifyContent: "center", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
