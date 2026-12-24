import { type UsageOverview, useChannels, useDms } from "@agenteschat/client";
import { writesDm } from "@agenteschat/client/lib/audience";
import { posterAlt, posterData, posterFile } from "@agenteschat/client/lib/usage-parts";
import {
  POSTER_SIZES,
  type PosterData,
  type PosterFormat,
  type PosterId,
  postersOf,
} from "@agenteschat/ui/usage/posters";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import {
  Button,
  GroupedList,
  GroupedRow,
  haptics,
  PressScale,
  Segmented,
  SHEET_X,
  Sheet,
  SheetBar,
  Text,
  useReducedMotion,
  useTheme,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { madeFile, shareMade } from "../files/source";
import { chatHref } from "../links/logic";
import { handShare } from "../share/handoff";
import { useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { type PickLeading, pickOne } from "../shared/PickerSheet";
import { Dusk } from "./Dusk";
import { fitPoster } from "./logic";
import { type PosterShot, posterPicture, usePosterImage } from "./pictures";

const FORMATS = ["post", "story", "wide"] as const satisfies readonly PosterFormat[];
const PNG = "image/png";

/** How tall the picture stands in the sheet, and the small ones to pick from. */
const STAGE = 264;
const SMALL = { width: 64, height: 80 };
/** The sheet opens by day for this long, then the night falls. */
const DAY_MS = 550;
const DUSK_MS = 900;
/** Pixels to a point: sharper than this helps nobody, and every picture is drawn by the phone. */
const SHARP = 2;

/** What the pictures say of a view, in the person's language. */
export function usePosterData(view: UsageOverview | undefined): PosterData | null {
  const { t, i18n } = useTranslation();
  const name = useOrg().org?.name ?? "";
  const dir = useDirectory();
  return useMemo(
    () => (view ? posterData(t, i18n.language, view, name, (id) => agentLook(dir.anyAgent(id))) : null),
    [t, i18n.language, view, name, dir],
  );
}

/**
 * The period as a picture to share, the web's dialog on a sheet: which one, for where, by day or at night and what it
 * tells of the workspace. Drawn on the phone; it leaves by the person's hand alone.
 */
export function UsageShare({
  view,
  picture,
  onClose,
}: {
  view: UsageOverview;
  /** The one it opens on; null: closed. */
  picture: PosterId | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const data = usePosterData(view);
  return (
    <Sheet
      open={picture !== null}
      onClose={onClose}
      header={<SheetBar title={t("usageShare.title")} onClose={onClose} />}
    >
      {picture && data ? <Choices view={view} data={data} first={picture} onClose={onClose} /> : null}
    </Sheet>
  );
}

function Choices({
  view,
  data,
  first,
  onClose,
}: {
  view: UsageOverview;
  data: PosterData;
  first: PosterId;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [id, setId] = useState(first);
  const [format, setFormat] = useState<PosterFormat>("post");
  const [night, setNight] = useState(true);
  const [workspace, setWorkspace] = useState(true);
  const [names, setNames] = useState(true);
  const [cost, setCost] = useState(false);
  const [busy, setBusy] = useState<"share" | "chat" | null>(null);
  const pickPlace = usePlacePicker();
  // The answers given in the night are always at night.
  const dark = night || id === "night";
  const shot: PosterShot = { id, format, data, look: { night: dark, workspace, names, cost } };
  const make = async (what: "share" | "chat", then: (png: Uint8Array, name: string) => Promise<void> | void) => {
    if (busy) return;
    setBusy(what);
    try {
      await then(await posterPicture.png(shot), posterFile(view, id));
    } catch {
      toast({ title: t("usageShare.failed"), icon: "x" });
    } finally {
      setBusy(null);
    }
  };
  const share = () => make("share", (png, name) => shareMade(name, png, PNG));
  const send = async () => {
    const channelId = await pickPlace();
    if (!channelId) return;
    await make("chat", (png, name) => {
      handShare({ channelId, files: [{ uri: madeFile(name, png), name, type: PNG }], text: "" });
      onClose();
      router.push(chatHref(channelId));
    });
  };
  return (
    <View style={styles.body}>
      <Stage shot={shot} night={dark} />
      <View style={styles.pictures} accessibilityRole="radiogroup" accessibilityLabel={t("usageShare.picture")}>
        {postersOf(data).map((p) => (
          <Small
            key={p}
            shot={{ id: p, format: "post", data, look: { ...shot.look, night: night || p === "night" } }}
            picked={p === id}
            onPick={() => setId(p)}
          />
        ))}
      </View>
      <Segmented
        wide
        items={FORMATS.map((key) => ({ key, label: t(`usageShare.formats.${key}`) }))}
        value={format}
        onChange={(key) => setFormat(key as PosterFormat)}
      />
      <View style={styles.acts}>
        <Button
          variant="primary"
          wide
          label={t("usageShare.title")}
          loading={busy === "share"}
          disabled={busy !== null}
          onPress={() => void share()}
        />
        <Button
          variant="secondary"
          wide
          label={t("usageShare.toChat")}
          loading={busy === "chat"}
          disabled={busy !== null}
          onPress={() => void send()}
        />
      </View>
      <GroupedList>
        <GroupedRow
          label={t("usageShare.dark")}
          toggle={dark}
          disabled={id === "night"}
          onPress={() => setNight((v) => !v)}
        />
        <GroupedRow label={t("usageShare.workspace")} toggle={workspace} onPress={() => setWorkspace((v) => !v)} />
        {data.agents.length > 0 ? (
          <GroupedRow label={t("usageShare.names")} toggle={names} onPress={() => setNames((v) => !v)} />
        ) : null}
        {data.words.cost ? (
          <GroupedRow label={t("usageShare.cost")} toggle={cost} onPress={() => setCost((v) => !v)} />
        ) : null}
      </GroupedList>
    </View>
  );
}

/** The picture picked, as large as the sheet has room for. The night falls over it, and lifts from it. */
function Stage({ shot, night }: { shot: PosterShot; night: boolean }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const reduced = useReducedMotion();
  const window = useWindowDimensions();
  const { width, height } = fitPoster(POSTER_SIZES[shot.format], window.width - 2 * SHEET_X, STAGE);
  const day = usePosterImage({ ...shot, look: { ...shot.look, night: false } }, width * SHARP);
  const dark = usePosterImage({ ...shot, look: { ...shot.look, night: true } }, width * SHARP);
  const k = useSharedValue(reduced && night ? 1 : 0);
  const opened = useRef(false);
  const ready = day && dark;
  useEffect(() => {
    if (!ready) return;
    const to = night ? 1 : 0;
    const fall = withTiming(to, { duration: DUSK_MS });
    k.value = reduced ? to : opened.current ? fall : withDelay(DAY_MS, fall);
    opened.current = true;
  }, [night, ready, reduced, k]);
  return (
    <View
      style={styles.stage}
      accessible
      accessibilityRole="image"
      accessibilityLabel={posterAlt(t, shot.data, shot.id, shot.look.names)}
    >
      <View style={[styles.poster, { width, height, backgroundColor: c.plate }]}>
        <Dusk before={day} after={dark} k={k} width={width} height={height} />
      </View>
    </View>
  );
}

function Small({ shot, picked, onPick }: { shot: PosterShot; picked: boolean; onPick: () => void }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const image = usePosterImage(shot, SMALL.width * SHARP);
  const still = useSharedValue(1);
  const label = t(`usageShare.pictures.${shot.id}`);
  return (
    <PressScale
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: picked }}
      onPress={() => {
        if (!picked) haptics.selection();
        onPick();
      }}
      style={[styles.small, picked ? { backgroundColor: c.plate } : null]}
      contentStyle={styles.smallContent}
    >
      <View style={[styles.thumb, { backgroundColor: c.plate }]}>
        <Dusk before={null} after={image} k={still} {...SMALL} />
      </View>
      <Text variant="caption" tone={picked ? "ink" : "muted"} style={picked ? styles.picked : null}>
        {label}
      </Text>
    </PressScale>
  );
}

/** Asks which conversation: the person's channels and direct ones they may write to, the latest first. */
function usePlacePicker() {
  const { t } = useTranslation();
  const { org, orgId } = useOrg();
  const dir = useDirectory();
  const channels = useChannels(orgId).data ?? [];
  const dms = useDms(orgId).data ?? [];
  return () => {
    const places = [
      ...channels
        .filter((c) => c.isMember && c.can?.post !== false)
        .map((c) => ({
          key: c.id,
          label: c.name,
          leading: { kind: "icon", name: "hash" } as PickLeading,
          at: c.lastMessage?.createdAt ?? "",
        })),
      ...dms
        .filter((d) => d.with.type === "person" || writesDm(org, dir.anyAgent(d.with.id)))
        .map((d) => ({
          key: d.channelId,
          label: d.with.name,
          leading: (d.with.type === "agent"
            ? { kind: "agent", agentId: d.with.id }
            : { kind: "person", userId: d.with.id }) as PickLeading,
          at: d.lastMessage?.createdAt ?? "",
        })),
    ];
    places.sort((x, y) => y.at.localeCompare(x.at));
    return pickOne({ title: t("usageShare.toChat"), options: places });
  };
}

const styles = StyleSheet.create({
  body: { gap: 16 },
  stage: { height: STAGE, alignItems: "center", justifyContent: "center" },
  poster: { borderRadius: 12, overflow: "hidden" },
  pictures: { flexDirection: "row", justifyContent: "center", gap: 8 },
  small: { borderRadius: 12 },
  smallContent: { alignItems: "center", gap: 4, padding: 4 },
  thumb: { ...SMALL, borderRadius: 8, overflow: "hidden" },
  picked: { fontWeight: "600" },
  acts: { gap: 8 },
});
