import type { Message, MessageVoice } from "@agenteschat/client";
import { VOICE_WAITING, voiceLocalUrl } from "@agenteschat/client";
import { voiceAudioGone, voiceAudioUrl, voiceExpired, voiceParts } from "@agenteschat/client/lib/voice";
import { Icon, VoicePlayer, type VoicePlayerLabels } from "@agenteschat/ui";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { setVoiceSpeed, useVoiceSpeed } from "@/lib/voice-speed";

/**
 * A voice message (ADR 0100): the recording's player, with its words alone (the text typed beside it shows above it,
 * as the message's text), whole under the wave. One still on its way plays from this device. An expired one says so,
 * by its date or by the server's 410. `bubble`: it stands in its message's bubble, which is its card.
 */
export function ChatVoice({ message, voice, bubble }: { message: Message; voice: MessageVoice; bubble?: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  // This tab's own copy while it has one, also once the server's message took the bubble's place: a take played as it
  // was sent goes on in the same element (one per `src`), where the server's address would start another.
  const own = voiceLocalUrl(message.clientId);
  const url = own ?? (voicePlays(message) ? voiceAudioUrl(org.id, voice.clipId) : undefined);
  const speed = useVoiceSpeed();
  const labels = useVoiceLabels();
  const isGone = useCallback(() => (url ? voiceAudioGone(url) : Promise.resolve(false)), [url]);
  if (!url) return null;
  return (
    <VoicePlayer
      src={url}
      peaks={voice.peaks}
      durationMs={voice.durationMs}
      expired={voiceExpired(voice)}
      isGone={own ? undefined : isGone}
      words={voiceParts(message).words}
      speed={speed}
      onSpeed={setVoiceSpeed}
      note={
        message.meta?.[VOICE_WAITING] === true ? (
          <>
            <Icon name="clock" size={14} /> {t("voice.waiting")}
          </>
        ) : undefined
      }
      labels={labels}
      bubble={bubble}
    />
  );
}

/** Whether this device has the recording to play: its own copy, or the server's once the message is there. */
export function voicePlays(message: Message): boolean {
  return Boolean(voiceLocalUrl(message.clientId)) || !message.local;
}

/** The voice-message player's words, shared by every player of a sound (a voice message, an audio file). */
export function useVoiceLabels(): VoicePlayerLabels {
  const { t } = useTranslation();
  return {
    play: t("voice.play"),
    pause: t("voice.pausePlay"),
    seek: t("voice.seek"),
    speed: (speed) => t("voice.speedAt", { speed }),
    expired: t("voice.expired"),
    cantPlay: t("voice.cantPlay"),
    retry: t("common.retry"),
  };
}
