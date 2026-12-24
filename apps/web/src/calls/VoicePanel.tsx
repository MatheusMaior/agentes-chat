import {
  callQualityOf,
  type MicTrouble,
  NOISE_SUPPRESSIONS,
  type NoiseSuppression,
} from "@agenteschat/client/lib/call-audio";
import {
  Button,
  CloseButton,
  Field,
  MenuNote,
  MenuRadioGroup,
  MenuSeparator,
  Popover,
  Segmented,
  Select,
  VoiceConnection,
  type VoiceDevice,
  VoiceLevel,
  VoiceToggle,
} from "@agenteschat/ui";
import { useRouterState } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useCallState, useCalls } from "./CallProvider";
import { useCallSeats } from "./CallStage";
import { CameraPanel } from "./CameraPanel";
import { useConversationName, useOpenCall } from "./conversation";
import { cameraSupported, outputPickSupported, screenShareSupported, strongNoiseSupported } from "./media";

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

/** The noise suppression choices this browser has (strong needs an audio worklet). */
const noiseChoices = (t: TFunction) =>
  NOISE_SUPPRESSIONS.filter((n) => n !== "strong" || strongNoiseSupported()).map((n) => ({
    value: n,
    label: t(`call.voice.noise.${n}`),
  }));

/** My microphone's level while I'm in a call: what the call hears of me. */
function MyLevel() {
  const { t } = useTranslation();
  const calls = useCalls();
  const me = `u:${useOrg().me.user.id}`;
  const inCall = useCallState((s) => s.status === "connected" || s.status === "reconnecting");
  if (!calls || !inCall) return null;
  return <VoiceLevel level={calls.level(me)} label={t("call.voice.level")} />;
}

/**
 * The person's own call audio, on the call's card: the microphone and what they hear, each with its devices behind a
 * chevron, the microphone's level and noise suppression with them. Kept for the next call as they were left.
 */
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
      >
        <MenuNote>
          <MyLevel />
        </MenuNote>
        <MenuSeparator />
        <MenuRadioGroup
          label={t("call.voice.noise.title")}
          value={audio.noise}
          onValueChange={(v) => calls.setNoise(v as NoiseSuppression)}
          options={noiseChoices(t)}
        />
      </VoiceToggle>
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
 * At the sidebar's foot while this tab is in a call or joining one, and only then: the connection's state as it moves
 * (Connecting…, Connected, Reconnecting…) and its strength (the round trip in its tip), where the call is (which opens
 * it), Leave, then the microphone and the sound, the camera and sharing the screen. Not while that call's own page
 * shows: its bar has every one of these.
 */
export function VoiceConnectionPanel() {
  const calls = useCalls();
  const channelId = useCallState((s) => (s.callId || s.status === "connecting" ? s.channelId : null));
  const onCallPage = useRouterState({
    select: (r) =>
      channelId !== null &&
      r.matches.some(
        (m) =>
          m.routeId === "/org/$orgId/call/$channelId" && (m.params as { channelId?: string }).channelId === channelId,
      ),
  });
  if (!calls || !channelId || onCallPage) return null;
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
  const { ringing } = useCallSeats(channelId);
  if (!calls) return null;
  const state = status === "connected" || status === "reconnecting" || status === "lost" ? status : "connecting";
  const quality = callQualityOf(rtt);
  const stateText = {
    connecting: t("call.voice.connecting"),
    connected: t(ringing ? "call.ringing" : "call.voice.connected"),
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
      <Toggles />
      {/* The call bar's split control: the camera, and its chevron's preview, device and backgrounds. */}
      <div className="ac-voice-toggle ac-split" data-off={cameraOn ? undefined : ""}>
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
        {live && cameraSupported() && <CameraPanel size="sm" />}
      </div>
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

const SYSTEM = "system";

/** Which device this one's calls use, the system's default first. */
function DeviceSelect({
  kind,
  devices,
  label,
  size,
}: {
  kind: "audioinput" | "audiooutput";
  devices: MediaDeviceInfo[];
  /** Its name where no field gives it one. */
  label?: string;
  size?: "sm";
}) {
  const { t } = useTranslation();
  const calls = useCalls();
  const id = useCallState((s) => (kind === "audioinput" ? s.audio.input : s.audio.output));
  const unnamed = kind === "audioinput" ? "call.voice.micN" : "call.voice.speakerN";
  return (
    <Select
      size={size}
      aria-label={label}
      value={id && devices.some((d) => d.deviceId === id) ? id : SYSTEM}
      onValueChange={(v) => calls?.setDevice(kind, v === SYSTEM ? null : v)}
      options={[
        { value: SYSTEM, label: t("call.voice.systemDefault") },
        ...devices.map((d, i) => ({ value: d.deviceId, label: d.label || t(unnamed, { n: i + 1 }) })),
      ]}
    />
  );
}

/** Nobody hears me well though my microphone is on: said over the call, with the microphones to pick another from. */
export function MicTroubleNotice() {
  const trouble = useCallState((s) => (s.status === "connected" ? s.micTrouble : null));
  return trouble ? <MicTroubleCard trouble={trouble} /> : null;
}

function MicTroubleCard({ trouble }: { trouble: MicTrouble }) {
  const { t } = useTranslation();
  const calls = useCalls();
  const inputs = useDevices("audioinput");
  return (
    <div className="call-notice" role="alert">
      <p>
        <b>{t(`call.micTrouble.${trouble}`)}</b> {t("call.micTrouble.body")}
      </p>
      <div className="call-notice__acts">
        <div className="call-notice__pick">
          <DeviceSelect kind="audioinput" devices={inputs.list} label={t("call.voice.input")} size="sm" />
        </div>
        <CloseButton onClick={calls?.dismissMicTrouble} />
      </div>
    </div>
  );
}

/**
 * The microphone's chevron on the call's bar, as a meeting app's audio settings: which microphone (with its level, so
 * a quiet headset shows before anyone says so), which speaker, and how much noise it takes out.
 */
export function MicPanel() {
  const { t } = useTranslation();
  const calls = useCalls();
  const audio = useCallState((s) => s.audio);
  const [open, setOpen] = useState(false);
  const inputs = useDevices("audioinput");
  const outputs = useDevices("audiooutput");
  if (!calls) return null;
  return (
    <Popover
      label={t("call.voice.micSettings")}
      className="call-mic"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          inputs.refresh();
          outputs.refresh();
        }
      }}
      align="center"
      trigger={
        <Button
          iconOnly
          icon={open ? "chevronDown" : "chevronUp"}
          aria-label={t("call.voice.micSettings")}
          title={t("call.voice.micSettings")}
        />
      }
    >
      <Field label={t("call.voice.input")}>
        <DeviceSelect kind="audioinput" devices={inputs.list} />
      </Field>
      <MyLevel />
      {outputPickSupported() && (
        <Field label={t("call.voice.output")}>
          <DeviceSelect kind="audiooutput" devices={outputs.list} />
        </Field>
      )}
      <Field label={t("call.voice.noise.title")} group>
        <Segmented
          label={t("call.voice.noise.title")}
          value={audio.noise}
          onValueChange={(v) => calls.setNoise(v)}
          options={noiseChoices(t)}
        />
      </Field>
    </Popover>
  );
}
