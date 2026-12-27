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
import {
  DEFAULT_SOUND_STYLE,
  isSoundStyle,
  renderSound,
  SOUNDS,
  type SoundStyle,
  wavBytes,
  withLeadIn,
} from "@agenteschat/ui/sfx";
import { type AudioPlayer, createAudioPlayer } from "expo-audio";
import { File, Paths } from "expo-file-system";
import { useEffect, useSyncExternalStore } from "react";
import { afterLaunch } from "./after-launch";
import { appAudio, inCall } from "./audio-mode";
import { playInCall } from "./call-audio";
import { readValueSync, STORED, writeValue } from "./storage";
import { playSystemSound, systemSounds } from "./voice-session";

/**
 * The app's sounds on the phone (ADR 0070): synthesized by `@agenteschat/ui/sfx` into WAV files in the cache
 * (made once per style, again only if the system clears them), played low, mixed with the person's music and
 * silent in silent mode. The choice (a style, or off) belongs to this phone.
 */
export type SoundChoice = SoundStyle | "off";

/** Bump when the synth changes: new files instead of the old sounds. */
const VERSION = 2;
/**
 * Silence before each sound in its file. Playing after a quiet spell, the phone turns its audio session and output
 * back on as the sound starts (longer on Bluetooth) and drops what plays meanwhile: that is silence, not the attack.
 */
const LEAD_IN_S = 0.04;
const VOLUME = 0.45;
const REPEAT_MS = 150;

const read = (): SoundChoice => {
  const saved = readValueSync(STORED.sounds);
  return saved === "off" || isSoundStyle(saved) ? saved : DEFAULT_SOUND_STYLE;
};
let choice: SoundChoice = read();

/** How loud, and the kinds turned off: one object, the same until it changes (`useSyncExternalStore`). */
export interface SoundPrefs {
  volume: SoundVolume;
  off: readonly SoundGroup[];
}
const savedVolume = readValueSync(STORED.soundVolume);
let prefs: SoundPrefs = {
  volume: isSoundVolume(savedVolume) ? savedVolume : DEFAULT_SOUND_VOLUME,
  off: soundsOffOf(readValueSync(STORED.soundsOff)),
};
const volumeNow = () => VOLUME * SOUND_VOLUME_GAIN[prefs.volume];
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const current = () => choice;

export const useSoundChoice = () => useSyncExternalStore(subscribe, current, current);
const currentPrefs = () => prefs;
export const useSoundPrefs = () => useSyncExternalStore(subscribe, currentPrefs, currentPrefs);

/** Saves how loud the sounds play and lets the person hear it. */
export function setSoundVolume(volume: SoundVolume) {
  prefs = { ...prefs, volume };
  void writeValue(STORED.soundVolume, volume);
  for (const player of players.values()) player.volume = volumeNow();
  for (const cb of listeners) cb();
  play("mention");
}

/** Turns a kind of sound on or off on this phone; turned on, it plays once. */
export function setSoundGroupOn(group: SoundGroup, on: boolean) {
  const off = prefs.off.filter((g) => g !== group);
  prefs = { ...prefs, off: on ? off : [...off, group] };
  void writeValue(STORED.soundsOff, prefs.off.join(","));
  for (const cb of listeners) cb();
  if (on) play(SOUND_GROUP_SAMPLE[group]);
}

/** Saves the choice and lets the person hear the new style. */
export function setSoundChoice(next: SoundChoice) {
  choice = next;
  void writeValue(STORED.sounds, next);
  for (const cb of listeners) cb();
  if (next !== "off") {
    play("mention");
    warm(next);
  }
}

const players = new Map<string, AudioPlayer>();
const lastPlayed = new Map<SoundName, number>();

/**
 * Played as the phone's voice takes the session to record (ADR 0100): on iOS as a system sound, which keeps to the
 * ringer switch where the session now plays in silent mode. Its file carries the volume the player would set.
 */
const AS_SYSTEM: ReadonlySet<SoundName> = new Set(["record"]);

function fileFor(style: SoundStyle, name: SoundName, system = false) {
  const file = new File(Paths.cache, `sound-${VERSION}-${style}-${name}${system ? "-system" : ""}.wav`);
  if (!file.exists) {
    const samples = withLeadIn(renderSound(style, name), LEAD_IN_S);
    file.write(wavBytes(system ? samples.map((v) => v * VOLUME) : samples));
  }
  return file;
}

/** Files for the system sounds as well, on a phone that plays them so. */
const filesOf = (style: SoundStyle, name: SoundName) => {
  fileFor(style, name);
  if (systemSounds && AS_SYSTEM.has(name)) fileFor(style, name, true);
};

/**
 * In a call the audio session is the call's: a player that lets the session go once its sound ends (the default on
 * iOS) would stop the call's microphone and speaker with the call's first sound, both ways at once. During a call
 * the sounds play on players that keep it.
 */
function playerFor(style: SoundStyle, name: SoundName) {
  const calling = inCall();
  const key = `${style}/${name}${calling ? "/call" : ""}`;
  let player = players.get(key);
  if (!player) {
    player = createAudioPlayer({ uri: fileFor(style, name).uri }, { keepAudioSessionActive: calling });
    player.volume = volumeNow();
    players.set(key, player);
  }
  return player;
}

/**
 * The app's sounds own the audio session (`appAudio`: mixed with the music, silent in silent mode), set once the app is
 * in view, or before a sound that comes first: a sound in the system's default session would stop the person's music.
 */
let session: Promise<void> | null = null;
const audioSession = () => {
  session ??= appAudio();
  return session;
};

function play(name: SoundName) {
  if (choice === "off" || prefs.off.includes(soundGroupOf(name))) return;
  const now = Date.now();
  if (now - (lastPlayed.get(name) ?? 0) < REPEAT_MS) return;
  lastPlayed.set(name, now);
  if (!session) {
    void audioSession().then(() => playNow(name));
    return;
  }
  playNow(name);
}

function playNow(name: SoundName) {
  if (choice === "off") return;
  try {
    // On iOS, never through the voice's session: it rings in silent mode.
    if (systemSounds && AS_SYSTEM.has(name)) {
      playSystemSound(fileFor(choice, name, true).uri);
      return;
    }
    if (inCall() && playInCall(fileFor(choice, name).uri, volumeNow())) return;
    const player = playerFor(choice, name);
    // Back at the start before it plays, never both at once: `seekTo` lands later (it is async) and, landing after the
    // sound began, played its start a second time, heard as the sound twice. A player that never played is there.
    if (player.currentTime > 0) {
      const start = () => player.play();
      void player.seekTo(0).then(start, start);
    } else player.play();
  } catch {
    // No file or no audio: silence, never an error.
  }
}

/** The style's files made ahead, one per tick, so the first sound of each isn't late. */
function warm(style: SoundStyle) {
  let i = 0;
  const next = () => {
    const name = SOUNDS[i++];
    if (!name || choice !== style) return;
    try {
      filesOf(style, name);
    } catch {
      return;
    }
    setTimeout(next, 0);
  };
  setTimeout(next, 0);
}

/** The call's sounds play with none of the app's screens up too: a call answered over the lock screen (`useSounds`). */
export const playSoundsInCall = () => setSoundPlayer(play);

/**
 * In the signed-in app: the player for the shared code at once; the audio session and the files once the app is in
 * view, out of the launch's way.
 */
export function useSounds() {
  useEffect(() => {
    setSoundPlayer(play);
    const stopSession = afterLaunch(() => void audioSession());
    const timer = setTimeout(() => {
      if (choice !== "off") warm(choice);
    }, 3000);
    return () => {
      stopSession();
      clearTimeout(timer);
      setSoundPlayer(null);
    };
  }, []);
}
