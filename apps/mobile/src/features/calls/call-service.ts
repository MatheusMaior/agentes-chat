import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

/**
 * The call's ongoing notification on Android (modules/call-service): a foreground service that keeps the microphone,
 * and the camera while it is on, open with the app in the background, and the app's timers running there. iOS keeps a
 * call's audio through its background audio mode, so there it is nothing; so is a build without the module.
 */
interface CallServiceNative {
  start(
    callId: string,
    text: string,
    place: string,
    face: string,
    since: number,
    mic: string,
    mute: string,
    camera: boolean,
  ): boolean;
  stop(): void;
  addListener(event: "onHangUp" | "onMute", listener: (event: { callId: string }) => void): unknown;
}

export interface OngoingCall {
  /** A tap opens it; its buttons name it. */
  callId: string;
  /** Its channel's name in the phone's settings. */
  text: string;
  /** Where the call is, in words: its title, never empty. */
  place: string;
  /** The saved face of whoever it is with (a file's address); empty for none. */
  face: string;
  /** Its clock counts from here (ms since the epoch); 0 while it has none. */
  since: number;
  /** The microphone; `blocked`: the person didn't allow it, and there is no button for it. */
  mic: "on" | "off" | "blocked";
  /** What that button says. */
  mute: string;
  camera: boolean;
}

const native = Platform.OS === "android" ? requireOptionalNativeModule<CallServiceNative>("CallService") : null;

/** Hears its buttons, pressed with the app behind too. */
export function onCallHangUp(hear: (callId: string) => void) {
  native?.addListener("onHangUp", ({ callId }) => hear(callId));
}
export function onCallMute(hear: (callId: string) => void) {
  native?.addListener("onMute", ({ callId }) => hear(callId));
}

export function startCallService(c: OngoingCall) {
  try {
    native?.start(c.callId, c.text, c.place, c.face, c.since, c.mic, c.mute, c.camera);
  } catch {
    // Without it the call goes on while the app is in view.
  }
}

export function stopCallService() {
  try {
    native?.stop();
  } catch {
    // Nothing was running.
  }
}
