import { workspaceNotes } from "@agenteschat/client/lib/deletion";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import { Count, haptics, Icon, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { useAskAgain, useOpenWorkspaceRow, useWorkspacesAcross, WorkspaceMark } from "../me/WorkspacesPages";
import { meIn, workspaceLabel } from "../me/workspaces-logic";
import { openWorkspace } from "../server";
import { useSurface } from "../shared/parts";
import { useMyFace } from "../shared/tabHeader";
import { type MenuWorkspace, menuWorkspaces, PLATE, placeName, progress, rowShift } from "./logic";
import { END_ICON, EndWords, Lagged, MARK, MenuRow, PlaceIcon, POP_IN, ROWS, type Way } from "./rows";
import { WakingMark } from "./WakingMark";

type Box = { y: number; height: number };

/**
 * Every workspace, one tap away, whatever server or account it is on. One plate stands behind the one open now and slides
 * to the one picked; the home comes back as that one's once it has arrived (`onPick`). The mark of the one open sleeps
 * until letting go would open the menu.
 */
export function WorkspaceRows({
  x,
  width,
  lag,
  awake,
  open,
  live,
  onPick,
  close,
}: Way & {
  lag: number;
  awake: SharedValue<boolean>;
  open: boolean;
  live: boolean;
  onPick: () => void;
  close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const org = useOrg();
  const face = useMyFace();
  const openRow = useOpenWorkspaceRow();
  const askAgain = useAskAgain();
  const { groups } = useWorkspacesAcross(live);
  const { rows, rest, unread, bare, silent } = menuWorkspaces(groups, org.orgId);
  const [boxes, setBoxes] = useState<Record<string, Box>>({});
  const [picked, setPicked] = useState<string | null>(null);
  const here = rows.find((w) => w.here)?.key ?? null;
  // The one picked holds the plate until its home is here, or until the menu closes without it.
  if (picked && (picked === here || !open)) setPicked(null);
  const on = picked ?? here;
  const at = on ? boxes[on] : undefined;
  const plateLag =
    lag +
    Math.max(
      0,
      rows.findIndex((w) => w.key === on),
    );

  const pick = (w: MenuWorkspace) => {
    if (w.here) {
      haptics.light();
      close();
    } else if (w.group.current) {
      haptics.selection();
      setPicked(w.key);
      onPick();
      // A frame later: the plate sets off first, before the whole of the other home is drawn in one go.
      requestAnimationFrame(() => org.setOrgId(w.org.id));
    } else openRow(w.group, w.org);
  };

  return (
    <View>
      {at ? <Plate x={x} width={width} lag={plateLag} at={at} /> : null}
      {rows.map((w, i) => {
        const current = w.key === on;
        const note =
          workspaceNotes(t, i18n.language, w.group.orgs).get(w.org.id) ??
          placeName(w.group, groups.length, t("hosting.badge.cloud"));
        return (
          <View
            key={w.key}
            onLayout={(e) => {
              const { y, height } = e.nativeEvent.layout;
              setBoxes((b) =>
                b[w.key]?.y === y && b[w.key]?.height === height ? b : { ...b, [w.key]: { y, height } },
              );
            }}
          >
            <Lagged x={x} width={width} lag={lag + i}>
              <MenuRow
                look="workspace"
                lead={
                  w.here ? (
                    <WakingMark org={w.org} size={MARK} awake={awake} />
                  ) : (
                    <WorkspaceMark org={w.org} group={w.group} size={MARK} />
                  )
                }
                label={workspaceLabel(w.org, w.group.orgs, meIn(w.group, face.name))}
                note={note}
                strong={current}
                faint={w.group.quiet}
                accessibilityState={{ selected: current }}
                onPress={() => pick(w)}
                end={
                  current ? (
                    <Animated.View key="here" {...(open ? { entering: POP_IN } : {})}>
                      <Icon name="check" size={END_ICON} weight="semibold" color={colors.ink} />
                    </Animated.View>
                  ) : (
                    <Unread key="unread" count={w.org.unread} comes={open} />
                  )
                }
              />
            </Lagged>
          </View>
        );
      })}
      {bare.map((group, i) => (
        <Lagged key={group.place} x={x} width={width} lag={lag + rows.length + i}>
          <MenuRow
            look="workspace"
            lead={<PlaceIcon name="person" />}
            label={group.email ?? group.host}
            note={t("mobile.me.accountNoWorkspace")}
            onPress={() => {
              haptics.light();
              void openWorkspace(group.place, null);
            }}
          />
        </Lagged>
      ))}
      {silent.map((group, i) => (
        <Lagged key={group.place} x={x} width={width} lag={lag + rows.length + bare.length + i}>
          <MenuRow
            look="workspace"
            lead={<PlaceIcon name="wifi" />}
            label={group.host}
            note={t("mobile.me.workspacesUnreachable")}
            faint
            end={
              group.asking ? (
                <ActivityIndicator size="small" color={colors.muted} />
              ) : (
                <Icon name="replay" size={END_ICON} color={colors.muted} />
              )
            }
            onPress={() => askAgain(group)}
          />
        </Lagged>
      ))}
      {rest > 0 ? (
        <Lagged x={x} width={width} lag={lag + rows.length + bare.length + silent.length}>
          <MenuRow
            look="workspace"
            lead={<PlaceIcon name="list" />}
            label={t("mobile.menu.allWorkspaces")}
            end={
              <>
                <EndWords>{`+${rest}`}</EndWords>
                <Unread count={unread} comes={open} />
              </>
            }
            onPress={() => {
              haptics.light();
              router.push("/workspaces-sheet");
            }}
          />
        </Lagged>
      ) : null}
    </View>
  );
}

/** What isn't read there, at the row's end; read out whole ("4 unread"). */
function Unread({ count, comes }: { count: number; comes: boolean }) {
  const { t } = useTranslation();
  if (count <= 0) return null;
  return (
    <Animated.View
      accessible
      accessibilityLabel={t("shell.unread", { count })}
      {...(comes ? { entering: POP_IN } : {})}
    >
      <Count value={count} max={99} inverted inRow />
    </Animated.View>
  );
}

/** The one plate, under the rows: it comes in with the row it stands behind and slides to the next one picked. */
function Plate({ x, width, lag, at }: Way & { lag: number; at: Box }) {
  const { reducedMotion } = useTheme();
  const surface = useSurface();
  const y = useSharedValue(at.y);
  const height = useSharedValue(at.height);
  useEffect(() => {
    y.set(reducedMotion ? at.y : withSpring(at.y, PLATE));
    height.set(reducedMotion ? at.height : withSpring(at.height, PLATE));
  }, [at, y, height, reducedMotion]);
  const place = useAnimatedStyle(() => {
    const p = progress(x.get(), width);
    return {
      opacity: Math.max(0, Math.min(1, p * 1.6 - 0.6)),
      height: height.get(),
      transform: [{ translateX: rowShift(p, lag) }, { translateY: y.get() }],
    };
  });
  return <Animated.View pointerEvents="none" style={[styles.plate, surface, place]} />;
}

const styles = StyleSheet.create({
  plate: { position: "absolute", left: 0, right: 0, top: 0, borderRadius: ROWS.workspace.radius },
});
