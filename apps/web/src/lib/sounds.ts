import { RING_EVERY_MS } from "@agenteschat/client/lib/call-sounds";
import {
  DEFAULT_SOUND_VOLUME,
  isSoundVolume,
  SOUND_GROUP_SAMPLE,
  SOUND_VOLUME_GAIN,
  type SoundGroup,
  type SoundName,
  type SoundVolume,
  setSoundPlayer,
  soundGroupOf,
  soundsOffOf,
} from "@agenteschat/client/lib/sounds";
import { DEFAULT_SOUND_STYLE, isSoundStyle, renderSound, SAMPLE_RATE, type SoundStyle } from "@agenteschat/ui/sfx";
import { STORAGE_KEYS, sessionStore, storage } from "./storage";

/**
 * The app's sounds on the web and in the desktop app (ADR 0070): synthesized once per sound, played through
 * Web Audio, low. The choice (a style, or off) belongs to this device, like the theme.
 */
export type SoundChoice = SoundStyle | "off";

const CHANGE_EVENT = "agentes:sounds";
/** A cue under the conversation, never over it. */
const VOLUME = 0.35;
/** The same sound twice this close is one (a burst of events). */
const REPEAT_MS = 150;

const read = (): SoundChoice => {
  const saved = storage.get(STORAGE_KEYS.sounds);
  return saved === "off" || isSoundStyle(saved) ? saved : DEFAULT_SOUND_STYLE;
};
let choice: SoundChoice = read();
const readVolume = (): SoundVolume => {
  const saved = storage.get(STORAGE_KEYS.soundVolume);
  return isSoundVolume(saved) ? saved : DEFAULT_SOUND_VOLUME;
};

/** How loud, and the kinds turned off: one object, the same until it changes (`useSyncExternalStore`). */
export interface SoundPrefs {
  volume: SoundVolume;
  off: readonly SoundGroup[];
}
let prefs: SoundPrefs = { volume: readVolume(), off: soundsOffOf(storage.get(STORAGE_KEYS.soundsOff)) };

export const soundChoice = () => choice;
export const soundPrefs = () => prefs;
export const onSoundChoiceChange = (cb: () => void) => {
  window.addEventListener(CHANGE_EVENT, cb);
  return () => window.removeEventListener(CHANGE_EVENT, cb);
};
/** Saves the choice and lets the person hear the new style. */
export function setSoundChoice(next: SoundChoice) {
  choice = next;
  storage.set(STORAGE_KEYS.sounds, next);
  window.dispatchEvent(new Event(CHANGE_EVENT));
  play("mention");
}

/** Saves how loud the sounds play and lets the person hear it. */
export function setSoundVolume(volume: SoundVolume) {
  prefs = { ...prefs, volume };
  storage.set(STORAGE_KEYS.soundVolume, volume);
  if (out) out.gain.value = VOLUME * SOUND_VOLUME_GAIN[volume];
  window.dispatchEvent(new Event(CHANGE_EVENT));
  play("mention");
}

/** Turns a kind of sound on or off on this device. */
export function setSoundGroupOn(group: SoundGroup, on: boolean) {
  const off = prefs.off.filter((g) => g !== group);
  prefs = { ...prefs, off: on ? off : [...off, group] };
  storage.set(STORAGE_KEYS.soundsOff, prefs.off.join(","));
  window.dispatchEvent(new Event(CHANGE_EVENT));
  if (on) play(SOUND_GROUP_SAMPLE[group]);
}

let ctx: AudioContext | null = null;
let out: GainNode | null = null;
const buffers = new Map<string, AudioBuffer>();
const lastPlayed = new Map<SoundName, number>();
/** A click or a key switched audio on once: from then on the app turns it on by itself to play. */
let unlocked = false;
/**
 * Audio goes off this long after the last sound ends or the last press. Running, a context holds the output device and
 * plays silence into it: on a Mac the device shows as playing for as long as the window is open, and its audio service
 * keeps busy. As long as a ring's period, so a ringing call doesn't put the device to sleep between two rings.
 */
const RELEASE_MS = RING_EVERY_MS;
/**
 * Audio back on, the output device takes a moment to wake (longer on Bluetooth) and drops what plays meanwhile: a sound
 * starts no sooner than this after the context came back, so the device eats silence instead of the sound's attack.
 */
const WAKE_MS = 120;
/** When the context last came back on (`performance.now()`). */
let wokeAt = Number.NEGATIVE_INFINITY;
/** A sound that would start later than this after it was asked for doesn't play (late is worse than none). */
const LATE_MS = 1000;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;
/** When the last sound started ends, on the context's clock (seconds). */
let playingUntil = 0;

/** Switches audio off once the sounds playing end and nothing new came for `RELEASE_MS`. */
function releaseLater(c: AudioContext) {
  clearTimeout(releaseTimer);
  const left = Math.max(0, playingUntil - c.currentTime) * 1000;
  releaseTimer = setTimeout(() => {
    releaseTimer = undefined;
    if (c.state === "running") c.suspend().catch(() => {});
  }, left + RELEASE_MS);
}

/** Audio on, noting when it came back on (`WAKE_MS`). */
function wake(c: AudioContext): Promise<void> {
  if (c.state === "running") return Promise.resolve();
  return c.resume().then(() => {
    wokeAt = performance.now();
  });
}

function audio(): AudioContext | null {
  if (ctx) return ctx;
  if (typeof AudioContext === "undefined") return null;
  ctx = new AudioContext();
  out = ctx.createGain();
  out.gain.value = VOLUME * SOUND_VOLUME_GAIN[prefs.volume];
  out.connect(ctx.destination);
  return ctx;
}

function buffer(c: AudioContext, style: SoundStyle, name: SoundName) {
  const key = `${style}/${name}`;
  let b = buffers.get(key);
  if (!b) {
    const samples = renderSound(style, name);
    b = c.createBuffer(1, samples.length, SAMPLE_RATE);
    b.getChannelData(0).set(samples);
    buffers.set(key, b);
  }
  return b;
}

function play(name: SoundName) {
  if (choice === "off" || prefs.off.includes(soundGroupOf(name))) return;
  const c = audio();
  if (!c || !out) return;
  // Before the first click or key the browser keeps audio off: nothing plays (late is worse than none). A ring tries
  // anyway: a tab that reloaded in the background (an update) has had no click yet, and the browser still lets audio
  // start for a site the person often hears sound from.
  if (!unlocked && name !== "ring") return;
  const now = performance.now();
  if (now - (lastPlayed.get(name) ?? -Infinity) < REPEAT_MS) return;
  lastPlayed.set(name, now);
  const sound = buffer(c, choice, name);
  const start = () => {
    if (!out || c.state !== "running" || performance.now() - now > LATE_MS) return;
    const source = c.createBufferSource();
    source.buffer = sound;
    source.connect(out);
    const at = c.currentTime + Math.max(0, WAKE_MS - (performance.now() - wokeAt)) / 1000;
    source.start(at);
    playingUntil = Math.max(playingUntil, at + sound.duration);
    releaseLater(c);
  };
  // Switched off after the last sound (`releaseLater`): on again first, which takes a moment.
  if (c.state === "running") start();
  else wake(c).then(start, () => {});
}

/**
 * The tab that had the person last: with the app open in several tabs, only that one plays what arrives while
 * hidden (each tab gets the same events).
 */
const TAB_ID = sessionStore.get(STORAGE_KEYS.soundTab) ?? Math.random().toString(36).slice(2);
sessionStore.set(STORAGE_KEYS.soundTab, TAB_ID);
const markActive = () => {
  if (document.visibilityState === "visible") storage.set(STORAGE_KEYS.soundTab, TAB_ID);
};

/** Whether a notification's sound is this tab's to play, and with the window behind others (`background`). */
export function notificationAudience(): { mine: boolean; background: boolean } {
  const background = document.visibilityState !== "visible" || !document.hasFocus();
  return { mine: document.visibilityState === "visible" || storage.get(STORAGE_KEYS.soundTab) === TAB_ID, background };
}

/**
 * Once at start: the player for the shared code, and audio switched on by the person's first gesture. Later presses
 * (any click or key) switch it on again ahead of the sound they may bring, so the device is awake by the time the sound
 * plays. Any key, not just Enter: the send sound plays in Enter's own keydown, before a resume started there is done,
 * so typing has to keep the device awake.
 */
export function installSounds() {
  setSoundPlayer(play);
  markActive();
  document.addEventListener("visibilitychange", markActive);
  window.addEventListener("focus", markActive);
  const press = () => {
    if (unlocked && choice === "off") return;
    const c = audio();
    if (!c) return;
    wake(c)
      .then(() => {
        if (c.state !== "running") return;
        unlocked = true;
        // Nothing to play yet: off again unless a sound comes.
        releaseLater(c);
      })
      .catch(() => {});
  };
  window.addEventListener("pointerdown", press, true);
  window.addEventListener("keydown", press, true);
}
