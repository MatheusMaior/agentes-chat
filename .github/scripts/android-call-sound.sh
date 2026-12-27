#!/usr/bin/env bash
# Where a call sounds, walked on the emulator by android-calls.sh, whose helpers these rows use: at the ear, the screen
# dark there, with the network gone, and through a phone call in the middle.
# shellcheck disable=SC2154

# Where the phone plays a call now: `earpiece` or `speaker`. Before Android 12 it is read off the last change.
heard_at() {
  now=$(adb shell dumpsys audio | grep 'Active communication device' | grep -oE 'type:[a-z_]+' | cut -d: -f2)
  [ -n "$now" ] || case "$(adb shell dumpsys audio | grep 'setForceUse(FOR_COMMUNICATION' | tail -1)" in
    *FORCE_SPEAKER*) now=speaker ;;
    *) now=earpiece ;;
  esac
  echo "$now"
}
# Where it was in each of so many seconds, each place once.
heard_for() {
  for _ in $(seq "$1"); do
    heard_at
    sleep 1
  done | sort -u | tr '\n' ' ' | sed 's/ $//'
}
# The phone's audio mode now, or, on an older Android, the one last chosen.
mode() {
  dump=$(adb shell dumpsys audio)
  { grep mAudioModeOwner <<< "$dump" || grep -oE 'selected mode=[A-Z_]+' <<< "$dump"; } | tail -1 | grep -oE 'MODE_[A-Z_]+'
}
sensor() { adb shell dumpsys power | grep -c 'PROXIMITY_SCREEN_OFF_WAKE_LOCK.*agentes:ear' || true; }
display() { adb shell dumpsys display | grep -oE 'mActualState=[A-Z]+' | head -1 | cut -d= -f2; }
# What the media was last told of my microphone.
mic_told() { lines mic | tail -1 | grep -oE '(on|off)$'; }
# How many times the screen says exactly this, on a screen that holds still: 0 where a clock ticks.
on_screen() {
  adb shell "rm -f /sdcard/w.xml; uiautomator dump /sdcard/w.xml" > /dev/null 2>&1
  adb exec-out cat /sdcard/w.xml | tr '>' '\n' | grep -cE "(text|content-desc)=\"$1\"" || true
}
near() { adb emu sensor set proximity 0 > /dev/null; sleep 3; }
far() { adb emu sensor set proximity 1 > /dev/null; sleep 3; }

# The emulator's phone has no earpiece: its audio policy gets one, which sounds where its loudspeaker does.
adb shell setenforce 0
for file in $(adb shell "grep -lr AUDIO_DEVICE_OUT_SPEAKER /vendor/etc /vendor/apex 2>/dev/null" | tr -d '\r' | grep '\.xml$'); do
  base=$(basename "$file")
  adb exec-out cat "$file" | python3 -c '
import copy, sys
import xml.etree.ElementTree as ET
tree = ET.parse(sys.stdin.buffer)
for module in tree.getroot().iter("module"):
    if module.get("name") != "primary":
        continue
    ports = module.find("devicePorts")
    speaker = next(p for p in ports if p.get("type") == "AUDIO_DEVICE_OUT_SPEAKER")
    ET.SubElement(module.find("attachedDevices"), "item").text = "Earpiece"
    ear = copy.deepcopy(speaker)
    ear.set("tagName", "Earpiece")
    ear.set("type", "AUDIO_DEVICE_OUT_EARPIECE")
    ports.append(ear)
    routes = module.find("routes")
    for route in [r for r in routes if r.get("sink") == speaker.get("tagName")]:
        other = copy.deepcopy(route)
        other.set("sink", "Earpiece")
        routes.append(other)
tree.write(sys.argv[1], encoding="UTF-8", xml_declaration=True)
' "$out/$base" || continue
  adb push "$out/$base" "/data/local/tmp/$base" > /dev/null
  adb shell "chmod 644 /data/local/tmp/$base; chcon --reference=$file /data/local/tmp/$base; mount -o bind /data/local/tmp/$base $file"
done
# The media server's first player after the audio server restarts fails, so it starts over too.
adb shell "stop audioserver; for s in \$(getprop | grep -oE 'init.svc.[a-z.-]*audio[a-z0-9.-]*' | sed 's/init.svc.//' | sort -u); do stop \$s; start \$s; done; start audioserver"
sleep 12
adb shell "stop media; start media"
sleep 3
far

# A ring answered on the locked phone is held to the ear.
adb shell locksettings set-pin 1234 > /dev/null
adb shell am force-stop "$pkg"
log_anew
call="north_${launch}_ada_rings"
answer_locked
sleep 15
shot sound-answered
row 'answered on the locked phone: the phone in a call' "$(mode)" = MODE_IN_COMMUNICATION
row 'answered on the locked phone: heard at' "$(heard_at)" = earpiece
row 'at the ear: the sensor watches' "$(sensor)" -eq 1
near
row 'something close: the display' "$(display)" = OFF
row 'something close: still in the call, the microphone open' "$(recording)" -ge 1
far
row 'taken away: the display' "$(display)" = ON
shot sound-taken-away
shade
press hangup
sleep 4
row 'hung up: the sensor let go' "$(sensor)" -eq 0
near
row 'hung up, something close: the display' "$(display)" = ON
far
row 'hung up: the phone in a call' "$(mode)" != MODE_IN_COMMUNICATION
unlocked

# The network gone for a while, the phone at the ear.
join ada_rings
row 'answered in the app: heard at' "$(heard_at)" = earpiece
row "the person's music waits for the call to end: focus" \
  "$(adb shell dumpsys audio | grep -A4 'Audio Focus stack' | grep "$pkg" | grep -oE 'gain: [A-Z_]+' | head -1)" = 'gain: GAIN_TRANSIENT'
opened=$(lines open | wc -l | tr -d ' ')
adb shell 'svc wifi disable; svc data disable'
row 'no network, 20 s: heard at' "$(heard_for 20)" = earpiece
shot sound-no-network
adb shell 'svc wifi enable; svc data enable'
row 'the network back, 25 s: heard at' "$(heard_for 25)" = earpiece
row 'the network back: in the call again' "$(lines open | wc -l | tr -d ' ')" -gt "$opened"
row 'the network back: the microphone open' "$(recording)" -ge 1
shot sound-network-back

# A phone call in the middle.
opened=$(lines open | wc -l | tr -d ' ')
adb emu gsm call 5550100 > /dev/null
sleep 5
row 'the phone rings: the microphone still open' "$(mic_told)" = on
key 5
sleep 6
shot sound-phone-call
row 'on a phone call: the phone' "$(mode)" = MODE_IN_CALL
row 'on a phone call: the others are told my microphone is' "$(mic_told)" = off
row 'on a phone call: the microphone let go' "$(recording)" -eq 0
row 'on a phone call: no sensor of ours' "$(sensor)" -eq 0
row 'on a phone call, 30 s: beats' "$(beats_in 30)" -ge 2
open "call/$call"
sleep 4
shot sound-on-hold
key 6
adb emu gsm cancel 5550100 > /dev/null
sleep 8
row 'after it: the others are told my microphone is' "$(mic_told)" = on
row 'after it: the microphone open' "$(recording)" -ge 1
row 'after it: the phone in a call' "$(mode)" = MODE_IN_COMMUNICATION
row 'after it: heard at' "$(heard_at)" = earpiece
row 'after it: the sensor watches' "$(sensor)" -eq 1
row 'after it: the same call all along' "$(lines open | wc -l | tr -d ' ')" -eq "$opened"
shot sound-back

# A server that stops answering: two minutes, then the phone is let go of, after Try again as before it.
join ada_joao_rings_hangs20
sleep 170
shot sound-given-up
row 'nobody answers: Try again on screen' "$(on_screen 'Try again')" -ge 1
row 'nobody answers: the sensor let go' "$(sensor)" -eq 0
asked=$(lines token | wc -l | tr -d ' ')
press_words 'Try again'
sleep 15
shot sound-try-again
sleep 160
shot sound-given-up-again
row 'Try again, nobody answers: asked more than once' $(($(lines token | wc -l) - asked)) -ge 2
row 'Try again, nobody answers: Try again on screen again' "$(on_screen 'Try again')" -ge 1

# A channel's call, joined from its page.
adb shell am force-stop "$pkg"
log_anew
open "link?org=$north&to=/"
sleep 12
call="north_${launch}_ada"
open "call/$call"
sleep 5
press_words 'Join the call'
row "a channel's call, its first moments: no sensor" "$(for _ in $(seq 30); do sensor; sleep 0.3; done | sort -rn | head -1)" -eq 0
sleep 5
shot sound-channel
row "a channel's call joined from its page: heard at" "$(heard_at)" = speaker
row "a channel's call: no sensor" "$(sensor)" -eq 0
adb shell am force-stop "$pkg"
sleep 3
row 'the app killed: no sensor' "$(sensor)" -eq 0
log_anew
adb shell dumpsys audio > "$out/calls-audio.txt" 2>&1 || true
