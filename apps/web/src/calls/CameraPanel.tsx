import { CALL_BACKGROUNDS, type CallBackground } from "@agenteschat/client/lib/call-backgrounds";
import { callIdentity } from "@agenteschat/client/lib/call-card";
import { Button, Field, Icon, PictureTile, Popover, Select } from "@agenteschat/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { paintCallArtOn } from "@/lib/call-art-paint";
import { useToast } from "@/lib/toast";
import { useCallState, useCalls } from "./CallProvider";
import { backgroundsSupported, cameraDevices, savedBackground, savedCamera } from "./media";

/** A picture's tile: the camera's picture in its sky pixels, scaled by the box in whole squares. */
function ArtThumb({ background }: { background: Extract<CallBackground, { kind: "art" }> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) paintCallArtOn(ref.current, background.id);
  }, [background]);
  return <canvas ref={ref} className="call-bg__art" />;
}

/**
 * A blur's tile: my own camera blurred that much, over the blur's plain symbol, which is what shows while there is no
 * camera picture (it is starting, blocked or missing).
 */
function BlurThumb() {
  const calls = useCalls();
  const attach = calls?.attachVideo;
  const me = useOrg().me.user.id;
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (video.current) return attach?.(callIdentity("person", me), "plain", video.current);
  }, [attach, me]);
  return <video ref={video} autoPlay playsInline muted aria-hidden className="call-bg__blur" />;
}

/**
 * My camera at the panel's top: what the call sees while it is on, and while it is off a camera of this device's for
 * me alone (nothing is sent), on the camera and with the background picked.
 */
function CameraPreview({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  const calls = useCalls();
  // Read through a ref: the context's value is rebuilt on a ring, and the preview must not close and reopen for it.
  const callsRef = useRef(calls);
  callsRef.current = calls;
  const inCall = Boolean(calls);
  const me = useOrg().me.user.id;
  const cameraOn = useCallState((s) => s.cameraOn);
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Try again opens it once more
  useEffect(() => {
    const el = video.current;
    const calls = callsRef.current;
    if (!el || !inCall || !calls) return;
    if (cameraOn) return calls.attachVideo(callIdentity("person", me), "camera", el);
    let gone = false;
    let stop: (() => void) | null = null;
    setFailed(false);
    calls
      .previewCamera(el)
      .then((s) => {
        if (gone) return s();
        stop = s;
        onOpen();
      })
      .catch(() => {
        if (!gone) setFailed(true);
      });
    return () => {
      gone = true;
      stop?.();
    };
  }, [inCall, cameraOn, me, onOpen, attempt]);
  return (
    <div className="call-cam__preview">
      <video ref={video} autoPlay playsInline muted aria-label={t("call.camera.preview")} />
      {failed ? (
        <div className="call-cam__failed" role="alert">
          <p className="ac-iconline">
            <Icon name="cameraOff" size={16} />
            {t("call.camera.failed")}
          </p>
          <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
            {t("call.problem.tryAgain")}
          </Button>
        </div>
      ) : (
        !cameraOn && <p className="call-cam__over">{t("call.camera.onlyYou")}</p>
      )}
    </div>
  );
}

/**
 * The camera's chevron and its panel, as a meeting app's camera settings: my camera's preview, which camera, then the
 * backgrounds (none, the room blurred, the product's pictures). A pick applies at once, to the preview and to the call's
 * camera while it is on, is kept on this device for the next calls, and holds every tile while it starts; a browser that
 * can't cut a person out says so and keeps the camera plain.
 */
export function CameraPanel({ size = "md" }: { size?: "md" | "sm" }) {
  const { t } = useTranslation();
  const calls = useCalls();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [devices, setDevices] = useState<{ id: string; label: string }[]>([]);
  const [device, setDevice] = useState(savedCamera);
  const [chosen, setChosen] = useState<CallBackground>(savedBackground);
  const [pending, setPending] = useState<string | null>(null);
  const listDevices = useCallback(() => void cameraDevices().then(setDevices), []);
  useEffect(() => {
    if (!open) return;
    listDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", listDevices);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", listDevices);
  }, [open, listDevices]);
  if (!calls) return null;
  const pick = (background: CallBackground) => {
    if (pending || background.id === chosen.id) return;
    setPending(background.id);
    calls
      .setBackground(background)
      .then(() => setChosen(background))
      .catch(() => toast.show(t("call.background.failed"), "error"))
      .finally(() => setPending(null));
  };
  const pickDevice = (id: string) => {
    setDevice(id);
    calls.setCameraDevice(id).catch(() => toast.show(t("call.camera.failed"), "error"));
  };
  const options = devices.map((d, i) => ({ value: d.id, label: d.label || t("call.camera.numbered", { n: i + 1 }) }));
  return (
    <Popover
      label={t("call.camera.settings")}
      className="call-cam"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next && backgroundsSupported())
          void import("./backgrounds").then((b) => b.warmBackgrounds()).catch(() => {});
      }}
      align={size === "sm" ? "start" : "center"}
      trigger={
        <Button
          iconOnly
          size={size}
          variant={size === "sm" ? "ghost" : undefined}
          // Small, it is the chevron of a voice toggle's split plate (`VoiceToggle`), as the sidebar's microphone has.
          className={size === "sm" ? "ac-voice-toggle__more" : undefined}
          icon={open ? "chevronDown" : "chevronUp"}
          aria-label={t("call.camera.settings")}
          title={t("call.camera.settings")}
        />
      }
    >
      <CameraPreview onOpen={listDevices} />
      {options.length > 1 && (
        <Field label={t("call.camera.device")}>
          <Select
            value={options.some((o) => o.value === device) ? (device ?? undefined) : options[0]?.value}
            onValueChange={pickDevice}
            options={options}
          />
        </Field>
      )}
      {backgroundsSupported() && (
        <section className="call-cam__section" aria-label={t("call.background.title")}>
          <h3 className="call-cam__heading">{t("call.background.title")}</h3>
          <div className="call-bg__grid">
            {CALL_BACKGROUNDS.map((b) => {
              const name = t(`call.background.choice.${b.id}`);
              return (
                <PictureTile
                  key={b.id}
                  label={name}
                  className={b.kind === "blur" ? `call-bg__tile--${b.id}` : undefined}
                  pressed={chosen.id === b.id}
                  busy={pending === b.id}
                  disabled={pending !== null}
                  onClick={() => pick(b)}
                >
                  {b.kind === "off" ? (
                    // Its word, not a glyph: a tile of the camera's shape is no icon button.
                    <span className="call-bg__none">{name}</span>
                  ) : b.kind === "blur" ? (
                    <BlurThumb />
                  ) : (
                    <ArtThumb background={b} />
                  )}
                </PictureTile>
              );
            })}
          </div>
        </section>
      )}
    </Popover>
  );
}
