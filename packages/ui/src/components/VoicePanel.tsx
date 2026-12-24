import { type ReactNode, useEffect, useRef } from "react";
import { cx } from "../cx";
import { Icon, type IconName } from "../icons/Icon";
import { Button } from "./Button";
import { Menu, MenuNote, MenuRadioGroup } from "./Menu";

/** One device in a toggle's menu; `id` null is the system's own. */
export interface VoiceDevice {
  id: string | null;
  label: string;
}

export interface VoiceToggleProps {
  icon: IconName;
  /** The icon while off (struck through). */
  offIcon: IconName;
  /** Off: the toggle in the danger colour, its plate kept. */
  off: boolean;
  /** The toggle's words, the same on and off (`aria-pressed` says which). */
  label: string;
  onToggle: () => void;
  /** The chevron's words ("Microphone options") and its menu's heading ("Input device"). */
  moreLabel: string;
  heading: string;
  devices: VoiceDevice[];
  device: string | null;
  onDevice: (id: string | null) => void;
  /** As the chevron is pressed: the caller lists the devices again (names show once the browser may tell them). */
  onOpen?: () => void;
  /** A line under the devices (why there is no choice here). */
  note?: ReactNode;
  /** More of the menu under the devices: the microphone's level and its noise suppression. */
  children?: ReactNode;
}

/**
 * A toggle of the person's own call audio (the microphone, or what they hear) with its devices behind a chevron: one
 * plate, two buttons, as the voice panel at the sidebar's foot has them.
 */
export function VoiceToggle({
  icon,
  offIcon,
  off,
  label,
  onToggle,
  moreLabel,
  heading,
  devices,
  device,
  onDevice,
  onOpen,
  note,
  children,
}: VoiceToggleProps) {
  return (
    <div className="ac-voice-toggle ac-split" data-off={off ? "" : undefined}>
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        icon={off ? offIcon : icon}
        aria-pressed={off}
        aria-label={label}
        title={label}
        onClick={onToggle}
      />
      <Menu
        side="top"
        align="end"
        label={heading}
        trigger={
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="chevronDown"
            className="ac-voice-toggle__more"
            aria-label={moreLabel}
            title={moreLabel}
            onPointerDown={onOpen}
            onKeyDown={onOpen}
          />
        }
      >
        <MenuRadioGroup
          label={heading}
          value={device ?? ""}
          onValueChange={(v) => onDevice(v || null)}
          options={devices.map((d) => ({ value: d.id ?? "", label: d.label }))}
        />
        {note && <MenuNote>{note}</MenuNote>}
        {children}
      </Menu>
    </div>
  );
}

/** How often the meter shows the level (ms): the call measures it as often. */
export const VOICE_LEVEL_MS = 50;

/**
 * A microphone's level as a thin bar, so a person sees their voice reach it before anyone says they can't hear them.
 * Read from `level` every `VOICE_LEVEL_MS` and drawn straight to the bar: never React state.
 */

export function VoiceLevel({ level, label }: { level: { current: number }; label: string }) {
  const bar = useRef<HTMLSpanElement>(null);
  // At the pace the level is measured, and only when it moved: a style written on every display frame keeps the
  // page restyling and compositing for a bar that reads the same.
  useEffect(() => {
    let shown = "";
    const timer = setInterval(() => {
      const next = Math.max(0, Math.min(1, level.current)).toFixed(2);
      if (next === shown) return;
      shown = next;
      bar.current?.style.setProperty("--level", next);
    }, VOICE_LEVEL_MS);
    return () => clearInterval(timer);
  }, [level]);
  return (
    <span className="ac-voice-level" role="img" aria-label={label} title={label}>
      <span ref={bar} className="ac-voice-level__fill" />
    </span>
  );
}

export type VoiceConnectionState = "connecting" | "connected" | "reconnecting" | "lost";

export interface VoiceConnectionProps {
  state: VoiceConnectionState;
  /** "Connected", "Connecting…", "Reconnecting…", "Couldn't reconnect". */
  stateText: string;
  /** From the round trip; null before one is measured. */
  quality: "good" | "fair" | "poor" | null;
  /** The quality and the round trip in words, in the bars' tip ("Good connection, 42 ms round trip"). */
  qualityText: string;
  /** Where the call is (the channel's or the person's name): pressed, it opens the call. */
  place: string;
  placeLabel: string;
  onPlace: () => void;
  leaveLabel: string;
  onLeave: () => void;
  /** The row of buttons under it (camera, share the screen). */
  children?: ReactNode;
  label: string;
  /** A raised card of its own (padding, corner, shadow), as over the person's card at the sidebar's foot. */
  card?: boolean;
  className?: string;
}

/**
 * The call this device is in, over the voice panel: its connection's state and strength, where it is (which opens it),
 * Leave, and a row of the person's own buttons.
 */
export function VoiceConnection({
  state,
  stateText,
  quality,
  qualityText,
  place,
  placeLabel,
  onPlace,
  leaveLabel,
  onLeave,
  children,
  label,
  card = false,
  className,
}: VoiceConnectionProps) {
  return (
    <section
      className={cx("ac-voice-conn", card && "ac-voice-conn--card", className)}
      aria-label={label}
      data-state={state}
    >
      <div className="ac-voice-conn__head">
        <span
          className="ac-voice-conn__signal"
          data-quality={quality ?? undefined}
          role="img"
          aria-label={qualityText}
          title={qualityText}
        >
          <Icon name="signal" />
        </span>
        <div className="ac-voice-conn__words">
          <span className="ac-voice-conn__state" role="status">
            {stateText}
          </span>
          <button type="button" className="ac-voice-conn__place" title={placeLabel} onClick={onPlace}>
            {place}
          </button>
        </div>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="leave"
          className="ac-voice-conn__leave"
          aria-label={leaveLabel}
          title={leaveLabel}
          onClick={onLeave}
        />
      </div>
      {children && <div className="ac-voice-conn__acts">{children}</div>}
    </section>
  );
}
