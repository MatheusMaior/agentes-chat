import type { Agent } from "@agenteschat/client";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { listedVoiceId } from "@agenteschat/client/lib/call-card";
import { type AudioPlayer, createAudioPlayer } from "expo-audio";
import type { TFunction } from "i18next";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { inCall, releaseVoiceAudio, voiceAudio } from "@/lib/audio-mode";
import { appHeaders, lastCookie } from "@/lib/auth";
import { EmptyState, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, SkeletonList, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { useFailed } from "../routines/hooks";
import { SettingsPage } from "../settings/parts";
import { useDirectory, useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { stopPlayback } from "../voice/playback";
import { isVoiceWord, previewLang, voiceLabels } from "./logic";
import { useCalls, useCallsAvailable, useSetAgentVoice, useVoices } from "./queries";
import type { CallLook, VoiceOption } from "./types";

const LOOKS: readonly CallLook[] = ["calm", "natural", "expressive"];

/** An agent's call settings as the server sends them on the agent (absent from a server without calls). */
const voiceOf = (agent: Agent) => {
  const a = agent as Agent & { voiceId?: string | null; callLook?: CallLook };
  return { voiceId: a.voiceId ?? null, look: a.callLook ?? "calm" };
};

/** A voice's word in the person's language, numbered when two share one ("Warm 2"). */
function voiceName(t: TFunction, label: { word: string; nth: number | null }) {
  const word = isVoiceWord(label.word) ? t(`mobile.phoneCall.voiceWords.${label.word}`) : label.word;
  return label.nth ? `${word} ${label.nth}` : word;
}

/**
 * "Voice and calls" on an agent's page (ADR 0297), where calls are on: its voice (picked, with a sample of each, on a
 * screen of its own) and how it reacts on camera (calm, natural, expressive). Who manages the agent changes them.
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
      uri: calls.previewUrl(orgId, v.id, previewLang(i18n.language)),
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
