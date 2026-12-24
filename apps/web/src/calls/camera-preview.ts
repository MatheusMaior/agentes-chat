import type { CallBackground } from "@agenteschat/client/lib/call-backgrounds";
import { createLocalVideoTrack } from "livekit-client";
import type { CameraTrack } from "./backgrounds";

/** My camera for my own eyes while it is off in the call: a track of this device's that is never published. */
export interface CameraPreview {
  /** The camera's own picture, before any background. */
  plain(): MediaStreamTrack;
  setBackground(background: CallBackground): Promise<void>;
  setDevice(deviceId: string): Promise<void>;
  stop(): void;
}

/** Opens the preview in `el` on `deviceId` (this device's default when null), with `background` behind me. */
export async function openCameraPreview(
  el: HTMLVideoElement,
  deviceId: string | null,
  background: CallBackground,
): Promise<CameraPreview> {
  const track = await createLocalVideoTrack({
    ...(deviceId ? { deviceId } : {}),
    resolution: { width: 640, height: 360 },
  });
  track.attach(el);
  const setBackground = async (next: CallBackground) => {
    if (next.kind === "off" && !track.getProcessor()) return;
    const { applyBackground } = await import("./backgrounds");
    await applyBackground(track as unknown as CameraTrack, next);
  };
  // A cut-out that can't start leaves the preview plain: the call's own camera says so when it turns on.
  await setBackground(background).catch(() => {});
  return {
    // `mediaStreamTrack` is the cut-out's while one runs; the camera's own is protected, open only by its key.
    // biome-ignore lint/complexity/useLiteralKeys: see above
    plain: () => track["_mediaStreamTrack"],
    setBackground,
    setDevice: (id) => track.restartTrack({ deviceId: id }),
    stop: () => {
      track.detach(el);
      void track.stopProcessor().catch(() => {});
      track.stop();
    },
  };
}
