import type { ReactNode } from "react";
import { cx } from "../cx";
import { reserveRoom } from "./BulkBar";
import { Button } from "./Button";
import { MenuCheckboxItem, MenuItem, MoreMenu } from "./Menu";

/** The call bar's words, from the app. Each toggle keeps its words: `aria-pressed` says whether it is on. */
export interface CallControlsWords {
  /** The microphone toggle, pressed while muted ("Mute"). */
  mute: string;
  /** What I hear, pressed while it is off ("Mute what you hear"). */
  deafen?: string;
  /** The camera toggle, pressed while it is off ("Turn off camera"). */
  cameraOff: string;
  /** Pressed while the screen is shared ("Share your screen"). */
  share: string;
  /** Pressed while captions show ("Captions"). */
  captions: string;
  /** Pressed while my hand is raised ("Raise your hand"). */
  hand?: string;
  /** Starts recording the call ("Record"). */
  record?: string;
  /** Stops it, shown while it records ("Stop recording"). */
  stopRecording?: string;
  invite: string;
  leave: string;
}

export interface CallControlsProps {
  words: CallControlsWords;
  muted: boolean;
  onMute: () => void;
  /** The microphone's chevron, the app's own control (its panel of devices, level and noise suppression). */
  afterMic?: ReactNode;
  /** Left out: no button for what I hear. On: the call's voices are silent on this device. */
  deafened?: boolean;
  onDeafen?: () => void;
  /** Left out: no camera button (a call where cameras are off). */
  cameraOff?: boolean;
  onCamera?: () => void;
  /**
   * The camera's chevron, a control of the app's own (its panel of preview, device and background): joined to the
   * camera button as one split control, as a desktop meeting app's camera.
   */
  afterCamera?: ReactNode;
  /** Left out: no share button (a device that cannot share its screen). */
  sharing?: boolean;
  onShare?: () => void;
  /** Left out: no captions button (only shown while an agent is in the call). */
  captions?: boolean;
  onCaptions?: () => void;
  /** Left out: no hand button. */
  hand?: boolean;
  onHand?: () => void;
  /** The call's recording: `starting` waits for the recorder (the button spins). Left out: no record button. */
  recording?: "off" | "starting" | "on";
  onRecord?: () => void;
  /** Left out: no invite button (no agent may be invited). */
  onInvite?: () => void;
  onLeave: () => void;
  /** On the way into the call: every control waits but Leave, the way out of a join that never ends. */
  connecting?: boolean;
  /** What sits at the bar's start (the call's time). */
  start?: ReactNode;
  /** What sits after leave, in the same row (open the call). */
  end?: ReactNode;
  /** `sm`: a bar's controls (over a conversation, the mini window), 32 tall, icons only, always one row. */
  size?: "md" | "sm";
  className?: string;
}

/**
 * The call's bar: the microphone, what I hear, the camera, share the screen, captions, record, invite an agent, and leave at the end. Each
 * toggle's icon says its state (a crossed microphone or camera while off) and its plate stays while it is on. One row
 * at any width: a narrow bar keeps the microphone, the camera and leave, the rest behind its ⋯. Both are always there
 * and the bar's own width picks (components.css), so nothing is measured.
 */
export function CallControls({
  words,
  muted,
  onMute,
  afterMic,
  deafened,
  onDeafen,
  cameraOff,
  onCamera,
  afterCamera,
  sharing,
  onShare,
  captions,
  onCaptions,
  hand,
  onHand,
  recording,
  onRecord,
  onInvite,
  onLeave,
  connecting,
  start,
  end,
  size = "md",
  className,
}: CallControlsProps) {
  const toggle = { size, iconOnly: true, disabled: connecting } as const;
  const compact = size === "sm";
  /** A toggle and its chevron joined as one split control, as a desktop meeting app's microphone and camera. */
  const split = (toggle: ReactNode, after: ReactNode) =>
    after ? (
      <div className="ac-split ac-call-controls__split">
        {toggle}
        {after}
      </div>
    ) : (
      toggle
    );
  const camera = onCamera && (
    <Button
      {...toggle}
      icon={cameraOff ? "cameraOff" : "camera"}
      aria-pressed={!!cameraOff}
      aria-label={words.cameraOff}
      title={words.cameraOff}
      data-off={cameraOff ? "" : undefined}
      onClick={onCamera}
    />
  );
  const recordWords = recording === "on" ? (words.stopRecording ?? words.record) : words.record;
  const toggles = [
    { icon: "screenShare", label: words.share, on: sharing, run: onShare },
    { icon: "hand", label: words.hand, on: hand, run: onHand },
    { icon: "captions", label: words.captions, on: captions, run: onCaptions },
    { icon: "headphones", label: words.deafen, on: deafened, run: onDeafen },
  ] as const;
  const records = onRecord && recording && recordWords;
  const more = !compact && (records || onInvite || toggles.some((x) => x.run && x.label));
  return (
    // The full bar is at the foot of the call's page.
    <div
      ref={compact ? undefined : reserveRoom}
      className={cx("ac-call-controls", compact && "ac-call-controls--sm", className)}
    >
      <div className="ac-call-controls__row">
        {start !== undefined && <div className="ac-call-controls__start">{start}</div>}
        {/* biome-ignore lint/a11y/useSemanticElements: a group of the call's controls, not a form's fieldset */}
        <div className="ac-call-controls__main" role="group">
          {split(
            <Button
              {...toggle}
              icon={muted ? "micOff" : "mic"}
              aria-pressed={muted}
              aria-label={words.mute}
              title={words.mute}
              data-off={muted ? "" : undefined}
              onClick={onMute}
            />,
            afterMic,
          )}
          {onDeafen && words.deafen && (
            <Button
              {...toggle}
              className="ac-call-controls__rest"
              icon={deafened ? "headphonesOff" : "headphones"}
              aria-pressed={!!deafened}
              aria-label={words.deafen}
              title={words.deafen}
              data-off={deafened ? "" : undefined}
              onClick={onDeafen}
            />
          )}
          {camera && split(camera, afterCamera)}
          {onShare && (
            <Button
              {...toggle}
              className="ac-call-controls__rest"
              icon="screenShare"
              aria-pressed={!!sharing}
              aria-label={words.share}
              title={words.share}
              onClick={onShare}
            />
          )}
          {onCaptions && (
            <Button
              {...toggle}
              className="ac-call-controls__rest"
              icon="captions"
              aria-pressed={!!captions}
              aria-label={words.captions}
              title={words.captions}
              onClick={onCaptions}
            />
          )}
          {onHand && words.hand && (
            <Button
              {...toggle}
              className={compact ? undefined : "ac-call-controls__rest"}
              icon="hand"
              aria-pressed={!!hand}
              aria-label={words.hand}
              title={words.hand}
              onClick={onHand}
            />
          )}
          {records && (
            <Button
              {...toggle}
              className="ac-call-controls__rest"
              icon="recordCall"
              aria-pressed={recording === "on"}
              aria-label={recordWords}
              title={recordWords}
              data-recording={recording === "on" ? "" : undefined}
              loading={recording === "starting"}
              disabled={connecting || recording === "starting"}
              onClick={onRecord}
            />
          )}
          {onInvite && (
            <Button
              size={size}
              iconOnly={compact}
              icon="plus"
              className="ac-call-controls__rest ac-call-controls__icon-narrow"
              aria-label={words.invite}
              title={compact ? words.invite : undefined}
              disabled={connecting}
              onClick={onInvite}
            >
              {words.invite}
            </Button>
          )}
          {more && (
            // What I hear is off: the ⋯ that holds it says so, as its own button does on a wide bar.
            <div className="ac-call-controls__more" data-off={deafened ? "" : undefined}>
              <MoreMenu plain side="top" disabled={connecting} loading={recording === "starting"}>
                {toggles.map(
                  (x) =>
                    x.run &&
                    x.label && (
                      <MenuCheckboxItem key={x.icon} closes icon={x.icon} checked={!!x.on} onCheckedChange={x.run}>
                        {x.label}
                      </MenuCheckboxItem>
                    ),
                )}
                {records && (
                  <MenuItem icon="recordCall" disabled={recording === "starting"} onSelect={onRecord}>
                    {recordWords}
                  </MenuItem>
                )}
                {onInvite && (
                  <MenuItem icon="plus" onSelect={onInvite}>
                    {words.invite}
                  </MenuItem>
                )}
              </MoreMenu>
            </div>
          )}
        </div>
        <div className="ac-call-controls__end">
          <Button
            size={size}
            iconOnly={compact}
            className="ac-call-controls__leave ac-call-controls__icon-narrow"
            aria-label={words.leave}
            title={compact ? words.leave : undefined}
            icon="leave"
            onClick={onLeave}
          >
            {words.leave}
          </Button>
          {end}
        </div>
      </div>
    </div>
  );
}
