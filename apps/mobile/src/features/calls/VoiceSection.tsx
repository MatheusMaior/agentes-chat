import { type Agent, CALL_PACES, type CallPace } from "@agenteschat/client";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { listedVoiceId } from "@agenteschat/client/lib/call-card";
import { cameraSceneName } from "@agenteschat/client/lib/camera";
import { CAMERA_KINDS, cameraRoomIndex, cameraRooms, cameraSceneMeta } from "@agenteschat/ui/camera/catalog";
import { type AudioPlayer, createAudioPlayer } from "expo-audio";
import type { TFunction } from "i18next";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { inCall, releaseVoiceAudio, voiceAudio } from "@/lib/audio-mode";
import { appHeaders, lastCookie } from "@/lib/auth";
import {
  Button,
  EmptyState,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  PictureCarousel,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { firstArrival } from "@/ui/picture-carousel";
import { SPACE } from "@/ui/rhythm";
import { useFailed } from "../routines/hooks";
import { SettingsPage } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { stopPlayback } from "../voice/playback";
import { AgentCamera } from "./AgentCamera";
import { isVoiceWord, previewLang, voiceLabels } from "./logic";
import { useCalls, useCallsAvailable, useSetAgentVoice, useVoices } from "./queries";
import type { CallLook, VoiceOption } from "./types";

const LOOKS: readonly CallLook[] = ["calm", "natural", "expressive"];

/** An agent's call settings as the server sends them on the agent (absent from a server without calls). */
const voiceOf = (agent: Agent) => {
  const a = agent as Agent & { voiceId?: string | null; callLook?: CallLook };
  return {
    voiceId: a.voiceId ?? null,
    pace: agent.callPace ?? "normal",
    look: a.callLook ?? "calm",
    scene: cameraSceneMeta(agent.cameraScene)?.id ?? null,
  };
};

/** A voice's word in the person's language, numbered when two share one ("Warm 2"). */
function voiceName(t: TFunction, label: { word: string; nth: number | null }) {
  const word = isVoiceWord(label.word) ? t(`mobile.phoneCall.voiceWords.${label.word}`) : label.word;
  return label.nth ? `${word} ${label.nth}` : word;
}

/**
 * "Voice and calls" on an agent's page (ADR 0297), where calls are on: its voice (picked, with a sample of each, on a
 * screen of its own), how fast it speaks and how it reacts on camera (calm, natural, expressive). Who manages the agent changes them.
 */
export function VoiceSection({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const available = useCallsAvailable();
  const voices = useVoices(available);
  const set = useSetAgentVoice(agent.id);
  const failed = useFailed();
  if (!available) return null;
  const editable = managesAgent(agent);
  const now = voiceOf(agent);
  const look = set.isPending ? (set.variables?.callLook ?? now.look) : now.look;
  const pace = set.isPending ? (set.variables?.callPace ?? now.pace) : now.pace;
  const current = listedVoiceId(voices.data ?? [], set.variables?.voiceId ?? now.voiceId);
  const label = voiceLabels(voices.data ?? []).find((v) => v.id === current);
  const pickLook = () =>
    void pickOne({
      title: t("mobile.phoneCall.voice.reacts"),
      value: look,
      options: LOOKS.map((key) => ({ key, label: t(`mobile.phoneCall.voice.look.${key}`) })),
    }).then((key) => {
      if (key && key !== look) set.mutate({ callLook: key as CallLook }, { onError: failed });
    });
  const pickPace = () =>
    void pickOne({
      title: t("agentPage.voice.pace"),
      value: pace,
      options: CALL_PACES.map((key) => ({ key, label: t(`agentPage.voice.paces.${key}`) })),
    }).then((key) => {
      if (key && key !== pace) set.mutate({ callPace: key as CallPace }, { onError: failed });
    });
  return (
    <>
      <GroupedHeader>{t("mobile.phoneCall.voice.title")}</GroupedHeader>
      <GroupedList>
        <GroupedRow
          icon="sound"
          label={t("mobile.phoneCall.voice.voice")}
          value={label ? voiceName(t, label) : now.voiceId ? "" : t("mobile.phoneCall.voice.notYet")}
          {...(editable ? { chevron: true, onPress: () => router.push(`/agent-voice/${agent.id}`) } : {})}
        />
        <GroupedRow
          icon="clock"
          label={t("agentPage.voice.pace")}
          value={t(`agentPage.voice.paces.${pace}`)}
          {...(editable ? { menu: true, onPress: pickPace } : {})}
        />
        <GroupedRow
          icon="image"
          label={t("agentPage.camera.title")}
          value={now.scene ? cameraSceneName(t, now.scene) : ""}
          {...(editable ? { chevron: true, onPress: () => router.push(`/agent-camera/${agent.id}`) } : {})}
        />
        <GroupedRow
          icon="video"
          label={t("mobile.phoneCall.voice.reacts")}
          value={t(`mobile.phoneCall.voice.look.${look}`)}
          {...(editable ? { menu: true, onPress: pickLook } : {})}
        />
      </GroupedList>
      <GroupedFooter>{t("mobile.phoneCall.voice.note", { name: agent.name })}</GroupedFooter>
    </>
  );
}

/** The voices, each with a sample to hear, the agent's own checked; a tap saves it at once. */
export function VoicePickScreen({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const orgId = useOrgId();
  const calls = useCalls();
  const toast = useToast();
  const failed = useFailed();
  const agent = dir.agentById.get(agentId);
  const voices = useVoices(true);
  const set = useSetAgentVoice(agentId);
  const player = useRef<AudioPlayer | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(
    () => () => {
      if (player.current) releaseVoiceAudio();
      player.current?.remove();
      player.current = null;
    },
    [],
  );
  const title = t("mobile.phoneCall.voice.pickTitle", { name: agent?.name ?? "" });
  const chosen = listedVoiceId(
    voices.data ?? [],
    set.isPending ? (set.variables?.voiceId ?? null) : agent ? voiceOf(agent).voiceId : null,
  );
  const play = async (v: VoiceOption) => {
    if (inCall()) {
      toast({ title: t("mobile.phoneCall.voiceNoteWaits"), icon: "x" });
      return;
    }
    player.current?.remove();
    player.current = null;
    if (playing === v.id) {
      setPlaying(null);
      releaseVoiceAudio();
      return;
    }
    // A sample is a voice like a message's: heard in silent mode, and never over a message playing.
    stopPlayback();
    await voiceAudio(false).catch(() => undefined);
    const p = createAudioPlayer({
      uri: calls.previewUrl(orgId, v.id, previewLang(i18n.language), agent ? voiceOf(agent).pace : "normal"),
      headers: appHeaders(lastCookie()),
    });
    p.addListener("playbackStatusUpdate", (s) => {
      if (!s.didJustFinish) return;
      setPlaying((id) => (id === v.id ? null : id));
      if (player.current === p) releaseVoiceAudio();
    });
    p.play();
    player.current = p;
    setPlaying(v.id);
  };
  return (
    <SettingsPage title={title}>
      {voices.isPending ? (
        <SkeletonList rows={8} />
      ) : voices.isError && !voices.data ? (
        <LoadFailed onRetry={() => void voices.refetch()} />
      ) : !voices.data?.length ? (
        <EmptyState icon="sound" title={t("mobile.phoneCall.voice.none")} />
      ) : (
        <GroupedList>
          {voiceLabels(voices.data).map((label) => {
            const v = voices.data.find((x) => x.id === label.id) as VoiceOption;
            const name = voiceName(t, label);
            return (
              <GroupedRow
                key={v.id}
                label={name}
                checked={chosen === v.id}
                disabled={set.isPending}
                onPress={() => {
                  if (chosen !== v.id) set.mutate({ voiceId: v.id }, { onError: failed });
                }}
                action={{
                  label: t(playing === v.id ? "mobile.phoneCall.voice.stop" : "mobile.phoneCall.voice.play"),
                  said: t("mobile.phoneCall.voice.playSaid", { voice: name }),
                  onPress: () => void play(v),
                }}
              />
            );
          })}
        </GroupedList>
      )}
    </SettingsPage>
  );
}

/**
 * The room an agent's camera shows in calls: one room at a time with the agent in it (`PictureCarousel`), starting at
 * the one in use, its name and place among them under it, and "Use this room"; a kind's row jumps to its first room.
 * Then whether it shares an office with teammates. The phone draws the room still and the face live (`AgentCamera`).
 */
export function CameraPickScreen({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const failed = useFailed();
  const agent = dir.agentById.get(agentId);
  const set = useSetAgentVoice(agentId);
  const rooms = cameraRooms();
  const current = set.isPending ? (set.variables?.cameraScene ?? null) : agent ? voiceOf(agent).scene : null;
  const [index, setIndex] = useState(() => cameraRoomIndex(current));
  const [arrived, setArrived] = useState(current);
  if (firstArrival(arrived, current)) {
    setArrived(current);
    setIndex(cameraRoomIndex(current));
  }
  const sharing = (set.isPending ? set.variables?.shareOffice : undefined) ?? agent?.shareOffice !== false;
  const shown = rooms[index] ?? (rooms[0] as (typeof rooms)[number]);
  const inUse = shown.id === current;
  const pickKind = () =>
    void pickOne({
      title: t("agentPage.camera.kind"),
      value: shown.kind,
      options: CAMERA_KINDS.map((key) => ({ key, label: t(`agentPage.camera.kinds.${key}`) })),
    }).then((kind) => {
      if (kind) setIndex(rooms.findIndex((s) => s.kind === kind));
    });
  return (
    <SettingsPage title={t("agentPage.camera.title")}>
      <View style={styles.pick}>
        <PictureCarousel
          label={t("agentPage.camera.title")}
          previousLabel={t("agentPage.camera.previous")}
          nextLabel={t("agentPage.camera.next")}
          count={rooms.length}
          index={index}
          onIndex={setIndex}
          slide={(i, near, width, height) => {
            const s = rooms[i];
            return s && near ? (
              <AgentCamera
                agentId={agentId}
                scene={s.id}
                width={width}
                height={height}
                thinking={false}
                gaze={undefined}
                expression={undefined}
              />
            ) : null;
          }}
        />
        <View
          style={styles.about}
          accessible
          accessibilityLiveRegion="polite"
          accessibilityLabel={t("call.cameraOf", { name: agent?.name ?? "", scene: cameraSceneName(t, shown.id) })}
        >
          <Text variant="title" style={styles.center}>
            {cameraSceneName(t, shown.id)}
          </Text>
          <Text variant="footnote" tone="muted" style={styles.center}>
            {t("agentPage.camera.position", { n: index + 1, total: rooms.length })}
          </Text>
        </View>
        <Button
          variant="primary"
          wide
          label={inUse ? t("agentPage.camera.inUse") : t("agentPage.camera.use")}
          disabled={inUse || set.isPending}
          loading={set.isPending && set.variables?.cameraScene === shown.id}
          onPress={() => set.mutate({ cameraScene: shown.id }, { onError: failed })}
        />
      </View>
      <GroupedList>
        <GroupedRow
          icon="image"
          label={t("agentPage.camera.kind")}
          value={t(`agentPage.camera.kinds.${shown.kind}`)}
          menu
          onPress={pickKind}
        />
      </GroupedList>
      <GroupedFooter>{t("agentPage.camera.sub", { name: agent?.name ?? "" })}</GroupedFooter>
      <GroupedList>
        <GroupedRow
          label={t("agentPage.camera.shareOffice")}
          labelLines={2}
          toggle={sharing}
          disabled={set.isPending}
          onPress={() => set.mutate({ shareOffice: !sharing }, { onError: failed })}
        />
      </GroupedList>
      <GroupedFooter>{t("agentPage.camera.shareOfficeSub", { name: agent?.name ?? "" })}</GroupedFooter>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  pick: { gap: SPACE[3], marginBottom: SPACE[6] },
  about: { gap: SPACE[1] },
  center: { textAlign: "center" },
});
