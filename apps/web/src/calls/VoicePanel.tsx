import { callQualityOf } from "@agenteschat/client/lib/call-audio";
import { Button, VoiceConnection, type VoiceDevice, VoiceToggle } from "@agenteschat/ui";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCallState, useCalls } from "./CallProvider";
import { useConversationName, useOpenCall } from "./conversation";
import { outputPickSupported, screenShareSupported } from "./media";

/** How often the connection's round trip is read while connected (ms). */
const RTT_EVERY_MS = 5_000;
/** Ids the browser gives its own stand-ins for the system's device, which "System default" already is. */
const SYSTEM_IDS = new Set(["", "default", "communications"]);

/** The microphones or the speakers this browser lists, again on `refresh` and whenever one is plugged in or out. */
function useDevices(kind: "audioinput" | "audiooutput") {
  const [list, setList] = useState<MediaDeviceInfo[]>([]);
  const refresh = useCallback(() => {
    void navigator.mediaDevices
      ?.enumerateDevices?.()
      .then((all) => setList(all.filter((d) => d.kind === kind && !SYSTEM_IDS.has(d.deviceId))))
      .catch(() => {});
  }, [kind]);
  useEffect(() => {
    refresh();
    navigator.mediaDevices?.addEventListener?.("devicechange", refresh);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", refresh);
  }, [refresh]);
  return { list, refresh };
}

/**
 * The person's own call audio at the sidebar's foot, in a call or out of one: the microphone and what they hear, each
 * with its devices behind a chevron. Out of a call it is what the next call starts with.
 */
export function VoiceToggles() {
  return useCalls()?.available ? <Toggles /> : null;
}

function Toggles() {
  const { t } = useTranslation();
  const calls = useCalls();
  const micOn = useCallState((s) => s.micOn);
  const audio = useCallState((s) => s.audio);
  const inputs = useDevices("audioinput");
  const outputs = useDevices("audiooutput");
  if (!calls) return null;
  const options = (list: MediaDeviceInfo[], unnamed: "call.voice.micN" | "call.voice.speakerN"): VoiceDevice[] => [
    { id: null, label: t("call.voice.systemDefault") },
    ...list.map((d, i) => ({ id: d.deviceId, label: d.label || t(unnamed, { n: i + 1 }) })),
  ];
  const canPickOutput = outputPickSupported();
  return (
    <>
      <VoiceToggle
        icon="mic"
        offIcon="micOff"
        off={!micOn}
        label={t("call.mute")}
        onToggle={calls.toggleMic}
        moreLabel={t("call.voice.micOptions")}
        heading={t("call.voice.input")}
        devices={options(inputs.list, "call.voice.micN")}
        device={audio.input}
        onDevice={(id) => calls.setDevice("audioinput", id)}
        onOpen={inputs.refresh}
      />
      <VoiceToggle
        icon="headphones"
        offIcon="headphonesOff"
        off={audio.deafened}
        label={t("call.voice.deafen")}
        onToggle={calls.toggleDeafen}
        moreLabel={t("call.voice.soundOptions")}
        heading={t("call.voice.output")}
        devices={canPickOutput ? options(outputs.list, "call.voice.speakerN") : options([], "call.voice.speakerN")}
        device={canPickOutput ? audio.output : null}
        onDevice={(id) => calls.setDevice("audiooutput", id)}
        onOpen={outputs.refresh}
        note={canPickOutput ? undefined : t("call.voice.outputSystemOnly")}
      />
    </>
  );
}

/** The connection's round trip, read every few seconds while connected. */
function useRtt(connected: boolean) {
  const calls = useCalls();
  const [rtt, setRtt] = useState<number | null>(null);
  useEffect(() => {
    if (!connected || !calls) return setRtt(null);
    let on = true;
    const read = () =>
      void calls.rtt().then(
        (ms) => on && setRtt(ms),
        () => {},
      );
    read();
    const timer = setInterval(read, RTT_EVERY_MS);
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, [calls, connected]);
  return rtt;
}

/**
 * Over the voice panel while this tab is in a call or joining one: the connection's state as it moves (Connecting…,
 * Connected, Reconnecting…) and its strength (the round trip in its tip), where the call is (which opens it), Leave, then
 * the camera and sharing the screen.
 */
export function VoiceConnectionPanel() {
  const calls = useCalls();
  const channelId = useCallState((s) => (s.callId || s.status === "connecting" ? s.channelId : null));
  if (!calls || !channelId) return null;
  return <Connection channelId={channelId} />;
}

function Connection({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const calls = useCalls();
  const status = useCallState((s) => s.status);
  const cameraOn = useCallState((s) => s.cameraOn);
  const screenOn = useCallState((s) => s.screenOn);
  const hasAgent = useCallState((s) => s.members.some((m) => m.kind === "agent"));
  const place = useConversationName()(channelId);
  const openCall = useOpenCall();
  const rtt = useRtt(status === "connected");
  if (!calls) return null;
  const state = status === "connected" || status === "reconnecting" || status === "lost" ? status : "connecting";
  const quality = callQualityOf(rtt);
  const stateText = {
    connecting: t("call.voice.connecting"),
    connected: t("call.voice.connected"),
    reconnecting: t("call.drop.title"),
    lost: t("call.drop.lost"),
  }[state];
  const share = hasAgent ? t("call.shareWithAgents") : t("call.shareOn");
  const live = state === "connected";
  return (
    <VoiceConnection
      card
      label={t("call.page.inCall")}
      state={state}
      stateText={stateText}
      quality={live ? quality : null}
      qualityText={live && quality && rtt !== null ? t(`call.voice.quality.${quality}`, { ms: rtt }) : stateText}
      place={place}
      placeLabel={t("call.expand")}
      onPlace={() => openCall(channelId)}
      leaveLabel={t("call.leave")}
      onLeave={() => calls.leave()}
    >
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        icon={cameraOn ? "camera" : "cameraOff"}
        aria-pressed={cameraOn}
        aria-label={t("call.voice.camera")}
        title={t("call.voice.camera")}
        disabled={!live}
        onClick={calls.toggleCamera}
      />
      {screenShareSupported() && (
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="screenShare"
          aria-pressed={screenOn}
          aria-label={share}
          title={share}
          disabled={!live}
          onClick={calls.toggleScreen}
        />
      )}
    </VoiceConnection>
  );
}
