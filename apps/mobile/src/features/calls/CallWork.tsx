import {
  keys,
  type LiveRoom,
  nextFrame,
  useArtifact,
  useLiveDocVersion,
  useLivePeers,
  useLiveSelector,
} from "@agenteschat/client";
import { stageAgentPeer } from "@agenteschat/client/lib/call-room";
import type { Peer } from "@agenteschat/live/awareness";
import { indexOf, sheetLocale } from "@agenteschat/live/spreadsheet";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, Icon, Text, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { LIVE_ICON, liveRoute } from "../live-files/routes";
import { setFollowing } from "../live-files/shared/follow";
import { usePeerLook } from "../live-files/shared/peers";
import { useLiveDoc } from "../live-files/shared/useLiveDoc";
import { HereIsland } from "../live-files/slides/Island";
import { liveGridLayout, liveGridSource, liveSheetTabs } from "../live-files/spreadsheet/model";
import { GridBones, type GridPeer, type GridSelection, SheetGrid } from "../live-files/spreadsheet/SheetGrid";
import { useDirectory, useOrgId } from "../shared/hooks";
import type { CallWork } from "./types";

/** The work the stage shows: a live file this person may open (one they can't leaves the stage to the tiles). */
export function useStageWork(work: CallWork | null | undefined): CallWork | null {
  const orgId = useOrgId();
  const query = useArtifact(orgId, work?.fileId ?? null);
  if (!work || query.isError) return null;
  return work;
}

const sameTabs = (a: { id: string }[], b: { id: string }[]) =>
  a.length === b.length && a.every((x, i) => x.id === b[i]?.id);

/**
 * An agent's live file on the call's stage (ADR 0298), over the people's strip: its mark, its name and Open the file,
 * then a spreadsheet itself, read-only, following the agent's selection with the live files' island (Stop looks around
 * on one's own). Other kinds open on their own screen from here, following the agent.
 */
export function CallWorkView({ work, onFile }: { work: CallWork; onFile?: () => void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const orgId = useOrgId();
  const dir = useDirectory();
  const qc = useQueryClient();
  const title = useArtifact(orgId, work.fileId).data?.title ?? "";
  const live = useLiveDoc(work.fileId, { kind: work.kind });
  const peers = useLivePeers(live.room);
  const agent = stageAgentPeer(peers, work.agentId);
  const name = dir.anyAgent(work.agentId)?.name ?? "";
  // Closed for good: the file can't be read here any more. Its contents go now, and asking for it again tells the
  // stage, which goes back to the tiles.
  const closed = live.status === "closed";
  useEffect(() => {
    if (closed) void qc.invalidateQueries({ queryKey: keys.artifact(orgId, work.fileId) });
  }, [closed, qc, orgId, work.fileId]);
  const open = () => {
    if (agent) setFollowing(work.fileId, agent.clientId);
    onFile?.();
    router.push(liveRoute(work.kind, work.fileId));
  };
  return (
    <View
      style={[styles.work, { backgroundColor: colors.raised }]}
      accessibilityLabel={t("call.work.label", { name, title })}
    >
      <View style={styles.head}>
        <Icon name={LIVE_ICON[work.kind]} size={16} color={colors.ink} />
        <Text variant="title3" numberOfLines={2} style={styles.title}>
          {title}
        </Text>
        <Button size="sm" variant="secondary" label={t("call.work.open")} onPress={open} />
      </View>
      {work.kind === "spreadsheet" && live.room && live.loaded && !closed ? (
        <CallSheet room={live.room} agent={agent} name={name} />
      ) : (
        <View style={styles.body}>
          <GridBones />
        </View>
      )}
    </View>
  );
}

function CallSheet({ room, agent, name }: { room: LiveRoom; agent: Peer | null; name: string }) {
  const { t, i18n } = useTranslation();
  const doc = room.doc;
  const locale = useMemo(() => sheetLocale(i18n.language || "en"), [i18n.language]);
  const engine = useMemo(() => room.engine(), [room]);
  useEffect(() => engine.setLocale(locale), [engine, locale]);
  const tabs = useLiveSelector(room, liveSheetTabs, sameTabs) ?? [];
  const [stopped, setStopped] = useState(false);
  const followed = stopped ? null : agent;
  const theirSel = followed?.state.sel?.sheet;
  const sheetId =
    (theirSel && tabs.some((x) => x.id === theirSel.sheet) ? theirSel.sheet : null) ?? tabs[0]?.id ?? null;
  const version = useLiveDocVersion(room, nextFrame);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again after every change (`version`)
  const layout = useMemo(() => (sheetId ? liveGridLayout(doc, sheetId) : null), [doc, sheetId, version]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again after every change (`version`)
  const source = useMemo(
    () => (layout && sheetId ? liveGridSource(doc, engine, sheetId, layout, locale) : null),
    [doc, engine, sheetId, layout, locale, version],
  );
  const look = usePeerLook();
  const rings = useMemo<GridPeer[]>(() => {
    if (!layout || !sheetId || !agent) return [];
    const s = agent.state.sel?.sheet;
    if (!s || s.sheet !== sheetId) return [];
    const rows = indexOf(layout.rowIds);
    const cols = indexOf(layout.colIds);
    const r1 = rows.get(s.r1);
    const r2 = rows.get(s.r2);
    const c1 = cols.get(s.c1);
    const c2 = cols.get(s.c2);
    if (r1 === undefined || r2 === undefined || c1 === undefined || c2 === undefined) return [];
    const box = { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
    return [
      {
        key: String(agent.clientId),
        box,
        tint: look(agent.user).tint,
        who: { type: "agent", id: agent.user.id },
        editing: agent.state.mode === "editing",
      },
    ];
  }, [agent, layout, sheetId, look]);
  const ring = rings[0];
  const [selection, setSelection] = useState<GridSelection>({ row: 0, col: 0, box: { r1: 0, c1: 0, r2: 0, c2: 0 } });
  const [reveal, setReveal] = useState<{ box: GridSelection["box"]; n: number } | null>(null);
  const ringKey = ring ? `${ring.box.r1}:${ring.box.c1}:${ring.box.r2}:${ring.box.c2}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per move of theirs (`ringKey`)
  useEffect(() => {
    if (ring && followed) setReveal((r) => ({ box: ring.box, n: (r?.n ?? 0) + 1 }));
  }, [ringKey, followed?.clientId]);
  useEffect(() => {
    room.setLocal({ mode: "viewing", following: followed?.clientId ?? undefined });
  }, [room, followed?.clientId]);
  if (!source || !layout) return <GridBones />;
  return (
    <View style={styles.body}>
      <SheetGrid
        source={source}
        selection={selection}
        onSelect={setSelection}
        onTapCell={() => true}
        peers={rings}
        reveal={reveal}
        onMoved={() => setStopped(true)}
      />
      {followed ? (
        <HereIsland
          who={followed.user}
          words={t("mobile.live.here.followingName", { name })}
          action={t("mobile.live.here.stop")}
          onAction={() => setStopped(true)}
          top={32}
        />
      ) : agent ? (
        <View style={styles.resume}>
          <Button
            size="sm"
            variant="secondary"
            label={t("call.work.follow", { name })}
            onPress={() => setStopped(false)}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  work: { flex: 1, borderRadius: SPACE[4], overflow: "hidden" },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE[2], padding: SPACE[3] },
  title: { flex: 1, minWidth: 0 },
  body: { flex: 1, minHeight: 0 },
  resume: { position: "absolute", top: SPACE[8], alignSelf: "center" },
});
