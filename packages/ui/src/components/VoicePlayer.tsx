import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cx } from "../cx";
import { Icon } from "../icons/Icon";
import { claimPlayback, joinSound, soundElement, soundFailed, soundOf, stopPlayback } from "./media-playback";
import { steadyClock } from "./voice-bars";
import { drawVoiceWave, useWaveRepaint, waveAt } from "./voice-wave";

export interface VoicePlayerLabels {
  play: string;
  pause: string;
  /** The wave as a slider. */
  seek: string;
  /** The speed button's name, for "1.5". */
  speed: (speed: number) => string;
  expired: string;
  /** Under it when it couldn't play ("Não deu para tocar o áudio."), before `retry`. */
  cantPlay: string;
  retry: string;
  /** The chevron's name beside words longer than their fold ("Ver mais"), and once opened ("Mostrar menos"). */
  more: string;
  less: string;
}

export interface VoicePlayerProps {
  /** Where it plays from. */
  src: string;
  /** The wave, from 0 to 1. */
  peaks: readonly number[];
  /** 0 when not known yet: read from the sound once it loads. */
  durationMs: number;
  labels: VoicePlayerLabels;
  /** Its date passed: nothing plays, and the words can still be opened. */
  expired?: boolean;
  /** Asked when it fails to play: true when the recording is gone. */
  isGone?: () => Promise<boolean>;
  /**
   * What it says, under the wave as the message's words: its first lines fading out, and the rest behind a chevron at
   * their right when there is more at this width. Null or empty: there are none.
   */
  words?: string | null;
  /** Under the player ("Vai assim que a conexão voltar"). */
  note?: ReactNode;
  /** The speed, when its caller shares one between players; without it each player keeps its own, from 1x. */
  speed?: number;
  /** The speed button picked `speed`. */
  onSpeed?: (speed: number) => void;
  /** Given: a sound that can't play hands its place back (a file's tile) instead of offering to try again. */
  onFailed?: () => void;
  /** `lg`: a sound file on its own (a file's viewer), the same player on a larger card, a bigger play and wave. */
  size?: "md" | "lg";
  /**
   * In its message's bubble (`MessageText`): the bubble is its card, its words the bubble's, so the bubble is as wide
   * as the player or its words, whichever is wider.
   */
  bubble?: boolean;
  className?: string;
}

/** Mirrors `VOICE_SPEEDS` in @agenteschat/client/lib/voice (the kit doesn't depend on it). */
const SPEEDS = [1, 1.5, 2];
const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Called by anything else about to make sound (listening back to a recording): stops a voice message or a video. */
export const stopVoicePlayback = stopPlayback;

/**
 * A voice message: play, wave, time and speed, a click or a drag on the wave moves through it. What it says is under
 * the wave, as the message's words (ADR 0100, addendum of 2026-12-14), as wide as the wave, folded to its first three
 * lines fading out with one chevron at their right when it runs longer. An expired one shows its wave dimmed, and
 * doesn't play.
 */
export function VoicePlayer({
  src,
  peaks,
  labels,
  expired,
  isGone,
  words,
  note,
  speed: shared,
  onSpeed,
  onFailed,
  size = "md",
  bubble = false,
  className,
  durationMs: givenMs,
}: VoicePlayerProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef(0);
  const pos = useRef(0);
  // The one element every copy of this sound on screen shares (made on the first press of any of them).
  const [audio, setAudio] = useState<HTMLAudioElement | null>(() => soundOf(src));
  const [on, setOn] = useState(false);
  const [gone, setGone] = useState(false);
  const [broken, setBroken] = useState(false);
  const [time, setTime] = useState(0);
  const [own, setOwn] = useState(1);
  const [loadedMs, setLoadedMs] = useState(0);
  const durationMs = givenMs > 0 ? givenMs : loadedMs;
  const speed = shared ?? own;
  const dead = Boolean(expired) || gone;
  const hasWords = Boolean(words?.trim());
  const wordsBox = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  // Whether the fold hides any of them at this width, again when they change; kept while open, so "Mostrar menos" stays.
  useLayoutEffect(() => {
    const el = wordsBox.current;
    if (!el || !words?.trim() || open) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const size = new ResizeObserver(measure);
    size.observe(el);
    return () => size.disconnect();
  }, [open, words]);

  const paint = useCallback(
    () => drawVoiceWave(canvas.current, peaks, { progress: pos.current, handle: !dead }),
    [peaks, dead],
  );
  useWaveRepaint(canvas, paint);
  const failedHere = useRef(() => {});
  failedHere.current = () => {
    setOn(false);
    if (onFailed) {
      onFailed();
      return;
    }
    void (isGone?.() ?? Promise.resolve(false)).then((yes) => (yes ? setGone(true) : setBroken(true)));
  };
  useEffect(() => {
    setAudio(soundOf(src));
    return joinSound(src, { change: setAudio, failed: () => failedHere.current() });
  }, [src]);
  // A speed picked on another player reaches this one while it plays, without starting over. Set only when it differs:
  // setting the rate again makes some browsers cut the sound for a moment.
  useEffect(() => {
    const a = soundOf(src);
    if (a && a.playbackRate !== speed) a.playbackRate = speed;
  }, [speed, src]);

  // A length not given: the sound's own, read from its first bytes, so the clock says it before a press.
  useEffect(() => {
    if (givenMs > 0 || typeof Audio === "undefined") return;
    const probe = new Audio();
    probe.preload = "metadata";
    probe.onloadedmetadata = () => {
      if (Number.isFinite(probe.duration) && probe.duration > 0) setLoadedMs(probe.duration * 1000);
    };
    probe.src = src;
    return () => {
      probe.onloadedmetadata = null;
      probe.removeAttribute("src");
    };
  }, [givenMs, src]);
  const to = useCallback(
    (next: number) => {
      pos.current = next;
      setTime(next * durationMs);
      paint();
    },
    [durationMs, paint],
  );
  // Follows the shared element, whichever copy moved it: a copy opened while it plays (its thread) shows it playing,
  // where it is. Before paint, so that copy never shows it stopped at 0:00 first.
  useLayoutEffect(() => {
    if (!audio) {
      setOn(false);
      return;
    }
    const at = () => {
      // From the element: a length learnt after the press isn't in `durationMs`.
      const total = durationMs > 0 ? durationMs : audio.duration * 1000;
      if (!(total > 0) || !Number.isFinite(total)) return;
      pos.current = Math.min(1, (audio.currentTime * 1000) / total);
      setTime(Math.min(total, audio.currentTime * 1000));
      paint();
    };
    const tick = () => {
      at();
      frame.current = requestAnimationFrame(tick);
    };
    const playing = () => {
      setOn(true);
      cancelAnimationFrame(frame.current);
      tick();
    };
    const paused = () => {
      cancelAnimationFrame(frame.current);
      setOn(false);
      at();
    };
    const ended = () => {
      cancelAnimationFrame(frame.current);
      setOn(false);
      to(0);
    };
    const moved = () => audio.paused && at();
    audio.addEventListener("play", playing);
    audio.addEventListener("pause", paused);
    audio.addEventListener("ended", ended);
    audio.addEventListener("seeked", moved);
    if (!audio.paused) playing();
    else if (audio.currentTime > 0) at();
    return () => {
      cancelAnimationFrame(frame.current);
      audio.removeEventListener("play", playing);
      audio.removeEventListener("pause", paused);
      audio.removeEventListener("ended", ended);
      audio.removeEventListener("seeked", moved);
    };
  }, [audio, durationMs, paint, to]);

  const play = () => {
    if (dead) return;
    if (on) {
      audio?.pause();
      setOn(false);
      return;
    }
    setBroken(false);
    const { audio: a, made, stop } = soundElement(src);
    claimPlayback(stop);
    if (a.playbackRate !== speed) a.playbackRate = speed;
    // A new element starts where this copy's wave was moved to; a shared one is already there.
    if (made && pos.current > 0) a.currentTime = (pos.current * durationMs) / 1000;
    // A pause before it started rejects with AbortError: not a failure.
    a.play().catch((error: unknown) => {
      if ((error as { name?: string } | null)?.name !== "AbortError") soundFailed(src, a);
    });
    setOn(true);
  };

  const seek = (next: number) => {
    if (durationMs <= 0) return;
    const clamped = Math.max(0, Math.min(0.999, next));
    to(clamped);
    if (audio) audio.currentTime = (clamped * durationMs) / 1000;
  };
  const grab = (e: PointerEvent<HTMLCanvasElement>) => {
    if (dead) return;
    e.preventDefault();
    const el = e.currentTarget;
    seek(waveAt(el, e.clientX));
    const move = (ev: globalThis.PointerEvent) => seek(waveAt(el, ev.clientX));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const keys = (e: KeyboardEvent<HTMLCanvasElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    seek(pos.current + (step * 5000) / durationMs);
  };

  return (
    <div
      className={cx("ac-voice", size === "lg" && "ac-voice--lg", bubble && "ac-voice--bubble", className)}
      data-expired={dead || undefined}
    >
      <div className={cx("ac-voice__card", !bubble && "ac-msgcard")}>
        <div className="ac-voice__bar">
          {dead ? (
            <span className="ac-voice__play" aria-hidden="true">
              <Icon name="play" size={14} />
            </span>
          ) : (
            <button
              type="button"
              className="ac-voice__play"
              aria-label={on ? labels.pause : labels.play}
              onClick={play}
            >
              <Icon name={on ? "pause" : "play"} size={14} />
            </button>
          )}
          <canvas
            ref={canvas}
            className="ac-voice__wave"
            {...(dead
              ? { "aria-hidden": true }
              : {
                  role: "slider",
                  tabIndex: 0,
                  "aria-label": labels.seek,
                  "aria-valuemin": 0,
                  "aria-valuemax": Math.round(durationMs / 1000),
                  "aria-valuenow": Math.round(time / 1000),
                  "aria-valuetext": clock(time),
                  onPointerDown: grab,
                  onKeyDown: keys,
                })}
          />
          {dead ? (
            <span className="ac-voice__expired">{labels.expired}</span>
          ) : (
            <>
              <span className="ac-voice__time">
                {steadyClock(clock(on || time > 0 ? time : durationMs), clock(durationMs))}
              </span>
              <button
                type="button"
                className="ac-voice__speed"
                aria-label={labels.speed(speed)}
                onClick={() => {
                  const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length] ?? 1;
                  setOwn(next);
                  onSpeed?.(next);
                }}
              >
                {speed}×
              </button>
            </>
          )}
        </div>
        {hasWords && (
          <div className="ac-voice__said" data-cut={cut || undefined}>
            <p ref={wordsBox} className="ac-voice__words" data-open={open || undefined}>
              {words}
            </p>
            {cut && (
              <button
                type="button"
                className="ac-voice__more"
                aria-label={open ? labels.less : labels.more}
                title={open ? labels.less : labels.more}
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                <Icon name={open ? "chevronUp" : "chevronDown"} size={16} />
              </button>
            )}
          </div>
        )}
      </div>
      {broken && (
        <div className="ac-msg__unsent" role="alert">
          <p className="ac-msg__error ac-iconline">
            <Icon name="alert" size={16} />
            <span>{labels.cantPlay}</span>
          </p>
          <button type="button" className="ac-link" onClick={play}>
            {labels.retry}
          </button>
        </div>
      )}
      {note && <span className="ac-voice__note">{note}</span>}
    </div>
  );
}
