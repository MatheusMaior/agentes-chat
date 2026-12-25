import {
  type Agent,
  CALL_LOOKS,
  CALL_PACES,
  CALL_VOICE_WORDS,
  type CallLook,
  type CallPace,
  useApi,
  useCallVoices,
  useUpdateAgent,
} from "@agenteschat/client";
import { listedVoiceId, voiceNames } from "@agenteschat/client/lib/call-card";
import {
  Button,
  Card,
  CardHeader,
  RadioCard,
  RadioGroup,
  Segmented,
  SettingRow,
  stopVoicePlayback,
} from "@agenteschat/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useCalls } from "./CallProvider";

/** The sample's language: the reader's when the voices speak it, else English. */
const previewLang = (language: string) => (language.startsWith("pt") ? "pt" : language.startsWith("es") ? "es" : "en");

/**
 * Settings › Voice and calls (ADR 0297): the agent's voice, with a sample of each, how fast it speaks and how much its
 * face reacts in calls. Saves at once. Shown only where calls are on.
 */
export function VoiceCallsCard({ agent, editable }: { agent: Agent; editable: boolean }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const calls = useCalls();
  const on = Boolean(calls?.available);
  const voices = useCallVoices(org.id, on);
  const update = useUpdateAgent(org.id, agent.id);
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const names = useMemo(() => voiceNames(voices.data ?? [], CALL_VOICE_WORDS), [voices.data]);
  useEffect(() => () => audio.current?.pause(), []);
  const pace: CallPace = agent.callPace ?? "normal";
  // A sample plays at one pace: another one chosen stops it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on a new pace alone.
  useEffect(() => {
    audio.current?.pause();
    setPlaying(null);
  }, [pace]);
  if (!on) return null;
  const current = listedVoiceId(voices.data ?? [], agent.voiceId);
  const label = (id: string) => {
    const v = names.get(id);
    if (!v) return "";
    const word = t(`call.voiceWords.${v.word as (typeof CALL_VOICE_WORDS)[number]}`);
    return v.n === null ? word : t("call.voiceNumbered", { word, n: v.n });
  };
  const play = (id: string) => {
    audio.current?.pause();
    if (playing === id) return setPlaying(null);
    stopVoicePlayback();
    const el = new Audio(api.calls.voicePreviewUrl(org.id, id, previewLang(i18n.language), pace));
    el.onended = () => setPlaying(null);
    el.onerror = () => setPlaying(null);
    audio.current = el;
    setPlaying(id);
    void el.play().catch(() => setPlaying(null));
  };
  const look: CallLook = agent.callLook ?? "calm";
  return (
    <Card className="agp-card agp-sec" aria-labelledby="agp-h-voice">
      <CardHeader
        id="agp-h-voice"
        icon={"volume"}
        title={t("agentPage.voice.title")}
        subtitle={t("agentPage.voice.sub", { name: agent.name })}
      />
      <SettingRow title={t("agentPage.voice.look")}>
        <Segmented
          size="sm"
          label={t("agentPage.voice.look")}
          value={look}
          disabled={!editable || update.isPending}
          onValueChange={(callLook) => update.mutate({ callLook })}
          options={CALL_LOOKS.map((value) => ({ value, label: t(`agentPage.voice.looks.${value}`) }))}
        />
      </SettingRow>
      <SettingRow title={t("agentPage.voice.pace")}>
        <Segmented
          size="sm"
          label={t("agentPage.voice.pace")}
          value={pace}
          disabled={!editable || update.isPending}
          onValueChange={(callPace) => update.mutate({ callPace })}
          options={CALL_PACES.map((value) => ({ value, label: t(`agentPage.voice.paces.${value}`) }))}
        />
      </SettingRow>
      <SettingRow
        title={t("agentPage.voice.voice")}
        under={
          voices.isPending ? (
            <LoadingList />
          ) : voices.isError && !voices.data ? (
            <ErrorState error={voices.error} onRetry={() => void voices.refetch()} />
          ) : (
            <RadioGroup
              className="call-voices"
              aria-label={t("agentPage.voice.voice")}
              value={current ?? ""}
              onValueChange={(voiceId) => update.mutate({ voiceId })}
            >
              {(voices.data ?? []).map((v) => (
                <RadioCard
                  key={v.id}
                  id={`voice-${v.id}`}
                  value={v.id}
                  checked={current === v.id}
                  disabled={!editable || update.isPending}
                  title={label(v.id)}
                  aside={
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon={playing === v.id ? "pause" : "play"}
                      aria-label={
                        playing === v.id ? t("agentPage.voice.stop") : t("agentPage.voice.play", { word: label(v.id) })
                      }
                      title={
                        playing === v.id ? t("agentPage.voice.stop") : t("agentPage.voice.play", { word: label(v.id) })
                      }
                      aria-pressed={playing === v.id}
                      onClick={(e) => {
                        e.preventDefault();
                        play(v.id);
                      }}
                    />
                  }
                />
              ))}
            </RadioGroup>
          )
        }
      />
    </Card>
  );
}
