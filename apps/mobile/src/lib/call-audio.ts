import { requireOptionalNativeModule } from "expo";

/**
 * Where a call's sound can go and where it is, from the phone itself, whether another call has the phone, and the
 * proximity sensor (modules/call-audio). Optional for the tests alone, which run with no native module.
 */

/** The phone's own two outputs, or what is connected: by a wire, or by Bluetooth. */
export type SoundKind = "earpiece" | "speaker" | "headset" | "bluetooth";

export interface Sound {
  /** At most one of each kind; `name` is a Bluetooth device's own. */
  outputs: { kind: SoundKind; name?: string }[];
  now: SoundKind;
}

interface CallAudioNative {
  sound(): Sound;
  /** The phone is on a call that isn't ours. */
  otherCall(): boolean;
  nearEar(on: boolean): void;
  /** Android: a sound file played as the call's own signalling. */
  play?(uri: string, volume: number): boolean;
  /** iPhone: the system's list of outputs. */
  pickOutput?(): void;
  addListener(event: "onSound", listener: (sound: Sound) => void): { remove(): void };
  addListener(event: "onOtherCall", listener: (event: { on: boolean }) => void): { remove(): void };
}

const native = requireOptionalNativeModule<CallAudioNative>("CallAudio");

const attempt = <T>(run: () => T, otherwise: T): T => {
  try {
    return run();
  } catch {
    return otherwise;
  }
};

export const phoneSound = () => attempt(() => native?.sound() ?? null, null);

/** Hears each change of it, until the returned function runs. */
export function watchPhoneSound(hear: (sound: Sound) => void): () => void {
  const watching = attempt(() => native?.addListener("onSound", hear), undefined);
  return () => watching?.remove();
}

/** Says whether the phone is on a call that isn't ours, now and at each change, until the returned function runs. */
export function watchOtherCall(hear: (on: boolean) => void): () => void {
  const watching = attempt(() => native?.addListener("onOtherCall", ({ on }) => hear(on)), undefined);
  if (attempt(() => native?.otherCall() ?? false, false)) hear(true);
  return () => watching?.remove();
}

/** The screen goes dark while something is close to the phone's front. */
export const setNearEar = (on: boolean) => attempt(() => native?.nearEar(on), undefined);

/** One of the app's sounds as part of the call, on Android: where its voices are, at the ear too. False: play it. */
export const playInCall = (uri: string, volume: number) => attempt(() => native?.play?.(uri, volume) ?? false, false);

export const pickSystemOutput = () => attempt(() => native?.pickOutput?.(), undefined);
