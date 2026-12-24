import {
  AndroidAudioTypePresets,
  type AppleAudioConfiguration,
  AudioSession,
  setupIOSAudioManagement,
} from "@livekit/react-native";
import { Platform } from "react-native";

/**
 * The iPhone's session for a call. WebRTC's audio engine never sets one by itself: left in the app's own category
 * (`appAudio`, which can't record), the microphone never opens and nobody hears this person. So it is set now, and kept
 * by the engine each time it starts or changes.
 */
function appleCallAudio(speaker: boolean) {
  const session: AppleAudioConfiguration = {
    audioCategory: "playAndRecord",
    audioCategoryOptions: speaker ? ["allowBluetooth", "defaultToSpeaker"] : ["allowBluetooth"],
    audioMode: "voiceChat",
  };
  setupIOSAudioManagement(speaker, { recording: session, playout: session });
  return AudioSession.setAppleAudioConfiguration(session);
}

/** The call's audio session: a voice call's mode, Bluetooth and headsets first, the loudspeaker by default. */
export async function startCallAudioSession() {
  await AudioSession.configureAudio({
    android: {
      preferredOutputList: ["bluetooth", "headset", "speaker", "earpiece"],
      audioTypeOptions: AndroidAudioTypePresets.communication,
    },
  });
  if (Platform.OS === "ios") await appleCallAudio(true);
  await AudioSession.startAudioSession();
}

export const stopCallAudioSession = () => AudioSession.stopAudioSession();

export async function routeToSpeaker(on: boolean) {
  if (Platform.OS === "ios") return appleCallAudio(on);
  await AudioSession.selectAudioOutput(on ? "speaker" : "earpiece");
}
