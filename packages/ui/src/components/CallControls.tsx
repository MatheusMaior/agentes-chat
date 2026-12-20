import type { ReactNode } from "react";
import { cx } from "../cx";
import { Button } from "./Button";

/** The call bar's words, from the app. Each toggle keeps its words: `aria-pressed` says whether it is on. */
export interface CallControlsWords {
  /** The microphone toggle, pressed while muted ("Mute"). */
  mute: string;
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
  /** Leaving: the leave button spins and every control waits. */
  leaving?: boolean;
  /** What sits at the bar's start (the call's time). */
  start?: ReactNode;
  /** What sits after leave, in the same row (open the call). */
  end?: ReactNode;
  /** `sm`: a bar's controls (over a conversation, the mini window), 32 tall, icons only, always one row. */
  size?: "md" | "sm";
  className?: string;
}

/**
 * The call's bar: the microphone, the camera, share the screen, captions, record, invite an agent, and leave at the end. Each
 * toggle's icon says its state (a crossed microphone or camera while off) and its plate stays while it is on.
 */
export function CallControls({
  words,
  muted,
  onMute,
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
  leaving,
  start,
  end,
  size = "md",
  className,
}: CallControlsProps) {
  const toggle = { size, iconOnly: true, disabled: leaving } as const;
  const compact = size === "sm";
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
  return (
    <div className={cx("ac-call-controls", compact && "ac-call-controls--sm", className)}>
      <div className="ac-call-controls__row">
        {start !== undefined && <div className="ac-call-controls__start">{start}</div>}
        {/* biome-ignore lint/a11y/useSemanticElements: a group of the call's controls, not a form's fieldset */}
        <div className="ac-call-controls__main" role="group">
          <Button
            {...toggle}
            icon={muted ? "micOff" : "mic"}
            aria-pressed={muted}
            aria-label={words.mute}
            title={words.mute}
            data-off={muted ? "" : undefined}
            onClick={onMute}
          />
          {onCamera && afterCamera ? (
            <div className="ac-split ac-call-controls__split">
              {camera}
              {afterCamera}
            </div>
          ) : (
            camera
          )}
          {onShare && (
            <Button
              {...toggle}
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
              icon="hand"
              aria-pressed={!!hand}
              aria-label={words.hand}
              title={words.hand}
              onClick={onHand}
            />
          )}
          {onRecord && recording && words.record && (
            <Button
              {...toggle}
              icon="recordCall"
              aria-pressed={recording === "on"}
              aria-label={recording === "on" ? (words.stopRecording ?? words.record) : words.record}
              title={recording === "on" ? (words.stopRecording ?? words.record) : words.record}
              data-recording={recording === "on" ? "" : undefined}
              loading={recording === "starting"}
              disabled={leaving || recording === "starting"}
              onClick={onRecord}
            />
          )}
          {onInvite && (
            <Button
              size={size}
              iconOnly={compact}
              icon="plus"
              className="ac-call-controls__icon-narrow"
              aria-label={words.invite}
              title={compact ? words.invite : undefined}
              disabled={leaving}
              onClick={onInvite}
            >
              {words.invite}
            </Button>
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
            loading={leaving}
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
