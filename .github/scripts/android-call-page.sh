#!/usr/bin/env bash
# The call's page and its bar, pressed as a person presses them, on the emulator from android-screens.sh with the
# made-up workspace (apps/mobile/pictures/calls.ts: a call's id is its script). Each row says what it saw and what must
# be true in call-page.txt, and one that isn't fails the walk. The bar's clock ticks, so uiautomator can't read a page
# with a call on: the bar is found by its green at the top of the picture, and pressed from there.
set -uo pipefail
out="$1"
pkg="$2"
said="$out/call-page.txt"
north=00000000-0000-4000-8000-000000000002
launch=00000000-0000-4000-8000-0000000000c9
ada=00000000-0000-4000-8000-0000000000a1
call="north_${launch}_ada_rings"
failures=0
n=0

open() { adb shell "am start -W -a android.intent.action.VIEW -d 'agenteschat://$1' $pkg" > /dev/null; sleep "${2:-5}"; }
lines() { adb logcat -d -s ReactNativeJS:V 2> /dev/null | grep "\[call\] $1 " | wc -l | tr -d ' '; }
recording() { adb shell dumpsys audio | sed -n '/RecordActivityMonitor/,/^$/p' | grep -c "pack:$pkg" || true; }
row() {
  verdict=ok
  test "$2" "$3" "$4" || { verdict=FAILED; failures=$((failures + 1)); }
  echo "$verdict  $1: $2 (must be $3 $4)" | tee -a "$said"
}
shot() {
  n=$((n + 1))
  adb exec-out screencap -p > "$out/call-page-$(printf '%02d' "$n")-$1.png"
}
# How tall the bar is at the top of the screen, the status bar's room with it, in pixels; 0 without one.
bar() {
  adb exec-out screencap | python3 -c '
import struct, sys
d = sys.stdin.buffer.read()
w, h = struct.unpack("<II", d[:8])
start = len(d) - w * h * 4
tall = 0
while tall < h and all(abs(a - b) < 6 for a, b in zip(d[start + (tall * w + 4) * 4 :][:3], (0x1f, 0x7a, 0x45))):
    tall += 1
print(tall)
'
}
on() { shot "$1"; row "$1: the bar" "$(bar)" -gt 100; }
off() { shot "$1"; row "$1: no bar" "$(bar)" -eq 0; }
px() { echo $(($1 * density / 160)); }
# A press on the bar: its `words`, `mic` or `leave`.
press() {
  tall=$(bar)
  y=$((tall - $(px 24)))
  case "$1" in
    words) adb shell input tap $((width / 4)) "$y" ;;
    mic) adb shell input tap $((width - $(px 80))) "$y" ;;
    leave) adb shell input tap $((width - $(px 32))) "$y" ;;
  esac
  sleep "${2:-4}"
}

size=$(adb shell wm size | tail -1 | grep -oE '[0-9]+x[0-9]+')
width=${size%x*}
height=${size#*x}
density=$(adb shell wm density | tail -1 | grep -oE '[0-9]+')
adb shell am force-stop "$pkg"
adb logcat -c
open "link?org=$north&to=/" 15
open "call/$call?answer=1" 20
off joined
row 'joined' "$(lines open)" -eq 1

# Its camera button, the second of the row over the system's bar.
nav=$(adb shell dumpsys window | grep -oE 'type=navigationBars[^]]*\]\[[0-9]+,[0-9]+\]' | head -1 | grep -oE '\[[0-9]+,[0-9]+\]' | head -1 | tr -d '[]' | cut -d, -f2)
adb shell input tap $((width * 3 / 8)) $((${nav:-$height} - $(px 78)))
sleep 6
shot camera
row 'the camera on' "$(adb shell dumpsys media.camera | grep -c "Client package.*$pkg\|package.*$pkg" || true)" -ge 1
row 'on the loudspeaker' "$(adb shell dumpsys audio | grep -c 'Active communication device.*[sS]peaker' || true)" -ge 1

adb shell input keyevent 4
sleep 4
on home
open "chat/$launch"
on chat
open settings
on settings
open "agent/$ada"
on agent
open file/file-first
on file
open "invite/abcdefgh12345678abcdefgh12345678"
on invitation
press words 6
off 'pressed on the invitation, the call'
open "call/$call"
off 'opened again by its link'
# Its link once more as the page goes away: a page of its own, which stays.
adb shell "input keyevent 4; sleep 0.2; am start -a android.intent.action.VIEW -d 'agenteschat://call/$call' $pkg" > /dev/null
sleep 6
off 'asked for as it goes'
adb shell input keyevent 4
sleep 4
on 'back once'
press mic
row 'the microphone pressed: closed' "$(recording)" -eq 0
press mic
row 'and again: open' "$(recording)" -ge 1
press words
off 'pressed at home, the call'
adb shell input keyevent 4
adb shell settings put system font_scale 2.0
sleep 6
open "chat/$launch"
on 'largest text'
adb shell settings put system font_scale 1.0
sleep 6
row 'joined once in all of it' "$(lines open)" -eq 1
press leave
off left
row 'Leave pressed: the server told' "$(lines leave)" -eq 1

adb shell am force-stop "$pkg"
adb logcat -d -v time '*:W' ReactNativeJS:V > "$out/call-page-log.txt" 2>&1 || true
exit $((failures > 0))
