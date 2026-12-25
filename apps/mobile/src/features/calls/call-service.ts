import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

/**
 * The call's ongoing notification on Android (modules/call-service): a foreground service that keeps the microphone,
 * and the camera while it is on, open with the app in the background. iOS keeps a call's audio through its background
 * audio mode, so there it is nothing; so is a build without the module.
 */
interface CallServiceNative {
  start(callId: string, text: string, place: string, since: number, mic: boolean, camera: boolean): boolean;
  stop(): void;
  addListener(event: "onHangUp", listener: (event: { callId: string }) => void): unknown;
}

export interface OngoingCall {
  /** A tap opens it; Hang up names it. */
  callId: string;
  /** Its channel's name in the phone's settings. */
  text: string;
  /** Where the call is, in words: its title, never empty. */
  place: string;
  /** Its clock counts from here (ms since the epoch); 0 while it rings and has none. */
  since: number;
  mic: boolean;
  camera: boolean;
}

const native = Platform.OS === "android" ? requireOptionalNativeModule<CallServiceNative>("CallService") : null;

/** Hears its Hang up button, pressed with the app behind too. */
export function onCallHangUp(hear: (callId: string) => void) {
  native?.addListener("onHangUp", ({ callId }) => hear(callId));
}

export function startCallService(c: OngoingCall) {
  try {
    native?.start(c.callId, c.text, c.place, c.since, c.mic, c.camera);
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
