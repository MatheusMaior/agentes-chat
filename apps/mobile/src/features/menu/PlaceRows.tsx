import { useArchivedChannels, useIssues, useOverview } from "@agenteschat/client";
import { can } from "@agenteschat/client/lib/permissions";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import type { Href } from "expo-router";
import { type ReactNode, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, View } from "react-native";
import Animated, { Keyframe, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import { Count, haptics, Icon, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { motion } from "@/ui/theme";
import { openIssuesWithMe, type WorkRow } from "../me/logic";
import { useMeId } from "../shared/hooks";
import { UnreadDot } from "../shared/parts";
import { useTasksUnreadMarks, useThreadMarks } from "../shared/queries";
import { menuPlaces, PLACES } from "./logic";
import { END_ICON, EndWords, Lagged, MenuRow, PlaceIcon, type Way } from "./rows";

/** "More" unfolded, folded, or on its way back: its rows fade while the list comes up, then leave. */
export type Unfold = "closed" | "open" | "closing";
/** How long its rows stay once folded: past the list's own way up. */
export const FOLD_MS = 320;
const FADE_MS = 160;
/** Its rows come down from under it one after the other. */
const STAGGER_MS = 24;
const UNFOLDS = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: -10 }] },
  100: { opacity: 1, transform: [{ translateY: 0 }], easing: motion.easeOut },
});

/** Nothing left out: the places in sight are always there, whatever the workspace holds. */
const NONE: ReadonlySet<WorkRow> = new Set();

/**
 * The places of the workspace you are in, the most opened first, with what each holds now in quiet words; the rest unfold
 * under "More". What they hold is read from the first touch that may open the menu (`live`), by the ends alone, so a new
 * count never draws the menu again.
 */
export function PlaceRows({
  x,
  width,
  lag,
  live,
  close,
  unfold,
  onUnfold,
  onMoreLayout,
}: Way & {
  lag: number;
  live: boolean;
  close: () => void;
  unfold: Unfold;
  onUnfold: () => void;
  /** How tall the rows under "More" are, for the way back up. */
  onMoreLayout: (e: LayoutChangeEvent) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { first } = menuPlaces({ personal: isPersonal(org), gone: NONE });
  const row = (place: WorkRow) => (
    <MenuRow
      look="place"
      lead={<PlaceIcon name={PLACES[place].icon} />}
      label={t(PLACES[place].label)}
      end={live ? <PlaceEnd place={place} /> : null}
      onPress={() => {
        haptics.light();
        close();
        router.push(PLACES[place].href as Href);
      }}
    />
  );
  return (
    <View>
      {first.map((place, i) => (
        <Lagged key={place} x={x} width={width} lag={lag + i}>
          {row(place)}
        </Lagged>
      ))}
      <Lagged x={x} width={width} lag={lag + first.length}>
        <MenuRow
          look="place"
          lead={<PlaceIcon name="more" />}
          label={t("mobile.menu.more")}
          end={<Arrow up={unfold === "open"} />}
          accessibilityState={{ expanded: unfold === "open" }}
          onPress={onUnfold}
        />
      </Lagged>
      {unfold === "closed" ? null : (
        <Lagged x={x} width={width} lag={lag + first.length + 1}>
          <MoreRows leaving={unfold === "closing"} onLayout={onMoreLayout} row={row} />
        </Lagged>
      )}
      {live ? <MoreAhead /> : null}
    </View>
  );
}

/** The places under "More", without the ones there is nothing in for this person (no archived channel, no code). */
function MoreRows({
  leaving,
  onLayout,
  row,
}: {
  leaving: boolean;
  onLayout: (e: LayoutChangeEvent) => void;
  row: (place: WorkRow) => ReactNode;
}) {
  const { reducedMotion } = useTheme();
  const { org, orgId } = useOrg();
  const reads = can(org, "read");
  const code = Boolean(useOverview(orgId).data?.code);
  const archived = (useArchivedChannels(orgId).data?.length ?? 0) > 0;
  const more = useMemo(() => {
    const gone = new Set<WorkRow>();
    if (!reads) gone.add("skills");
    if (!code) gone.add("code");
    if (!archived) gone.add("archived");
    return menuPlaces({ personal: isPersonal(org), gone }).more;
  }, [org, reads, code, archived]);
  const shown = useSharedValue(1);
  useEffect(() => {
    shown.set(withTiming(leaving ? 0 : 1, { duration: FADE_MS }));
  }, [leaving, shown]);
  const fade = useAnimatedStyle(() => ({ opacity: shown.get() }));
  return (
    <Animated.View onLayout={onLayout} style={fade}>
      {more.map((place, i) => (
        <Animated.View
          key={place}
          {...(reducedMotion ? {} : { entering: UNFOLDS.duration(motion.unfold).delay(i * STAGGER_MS) })}
        >
          {row(place)}
        </Animated.View>
      ))}
    </Animated.View>
  );
}

/** What decides which places "More" has, read ahead in a leaf that draws nothing: unfolded, it has them at once. */
function MoreAhead() {
  const { orgId } = useOrg();
  useOverview(orgId);
  useArchivedChannels(orgId);
  return null;
}

function Arrow({ up }: { up: boolean }) {
  const { colors, motion: m, reducedMotion } = useTheme();
  const k = useSharedValue(up ? 1 : 0);
  useEffect(() => {
    const to = up ? 1 : 0;
    k.set(reducedMotion ? to : withTiming(to, { duration: m.unfold, easing: m.easeOut }));
  }, [up, k, reducedMotion, m]);
  const turn = useAnimatedStyle(() => ({ transform: [{ rotate: `${k.get() * 180}deg` }] }));
  return (
    <Animated.View style={turn}>
      <Icon name="chev" size={END_ICON} weight="medium" color={colors.muted} />
    </Animated.View>
  );
}

/** What a place holds now, each read where it is shown. */
function PlaceEnd({ place }: { place: WorkRow }) {
  if (place === "issues") return <IssuesEnd />;
  if (place === "threads") return <ThreadsEnd />;
  if (place === "archived") return <ArchivedEnd />;
  return null;
}

/** How many things call for you there, said in words to a screen reader. */
function CallsEnd({ count, said }: { count: number; said: string }) {
  if (count <= 0) return null;
  return (
    <View accessible accessibilityLabel={said}>
      <Count value={count} max={99} inverted inRow />
    </View>
  );
}

function IssuesEnd() {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const meId = useMeId();
  const mentions = useTasksUnreadMarks().mentions;
  const withMe = openIssuesWithMe(useIssues(orgId, "", "", { poll: false }).data, meId);
  if (mentions > 0) return <CallsEnd count={mentions} said={t("shell.unreadMentions", { count: mentions })} />;
  return withMe > 0 ? <EndWords>{t("mobile.me.issuesWithMe", { count: withMe })}</EndWords> : null;
}

function ThreadsEnd() {
  const { t } = useTranslation();
  const { waiting, unread } = useThreadMarks();
  if (waiting > 0) return <CallsEnd count={waiting} said={t("notifications.summaryWaiting", { count: waiting })} />;
  return unread > 0 ? <UnreadDot said={t("shell.unreadThreads", { count: unread })} /> : null;
}

function ArchivedEnd() {
  const { orgId } = useOrg();
  const count = useArchivedChannels(orgId).data?.length ?? 0;
  return count > 0 ? <EndWords>{String(count)}</EndWords> : null;
}
