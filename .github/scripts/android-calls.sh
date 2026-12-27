#!/usr/bin/env bash
# A call that goes on away from the app, walked on the emulator from android-screens.sh with the made-up workspace
# (apps/mobile/pictures/calls.ts: a call's id is its script). Each row says what it saw and what must be true in
# calls.txt, one that isn't fails the walk, and a picture is taken where there is something to look at. "Beats" are the
# call's heartbeats, one every 10 s: the voice service lets go of a phone it doesn't hear for 30.
set -uo pipefail
out="$1"
pkg="$2"
said="$out/calls.txt"
north=00000000-0000-4000-8000-000000000002
acme=00000000-0000-4000-8000-000000000001
launch=00000000-0000-4000-8000-0000000000c9
ada=00000000-0000-4000-8000-0000000000a1
gestures=com.android.internal.systemui.navbar.gestural
failures=0

# Android 10 may never say that the app is up.
open() { timeout 30 adb shell "am start -W -a android.intent.action.VIEW -d 'agenteschat://$1' $pkg" > /dev/null; }
key() { adb shell input keyevent "$1"; }
shot() { adb exec-out screencap -p > "$out/calls-$1.png"; }
lines() { adb logcat -d -s ReactNativeJS:V 2> /dev/null | grep "\[call\] $1 " || true; }
beats() { lines state | wc -l | tr -d ' '; }
service() { adb shell dumpsys activity services "$pkg" | grep -c 'ServiceRecord.*CallService' || true; }
recording() { adb shell dumpsys audio | sed -n '/RecordActivityMonitor/,/^$/p' | grep -c "pack:$pkg" || true; }
awake() { adb shell dumpsys power | grep -c "PARTIAL_WAKE_LOCK.*$pkg:call" || true; }
# row <what it is> <what was seen> <test's operator> <what must be>
row() {
  verdict=ok
  test "$2" "$3" "$4" || { verdict=FAILED; failures=$((failures + 1)); }
  echo "$verdict  $1: $2 (must be $3 $4)" | tee -a "$said"
}
# A press on the call's notification, in the open shade or on the locked phone: `hangup`, `mute`, its `body`, or the
# notification `under` it. Its clock ticks every second and uiautomator reads only a screen that holds still, so
# Android's own red button is found in the picture, the others from there. Before Android 12, whose notification has no
# such button, what each press sends is sent.
red() {
  adb exec-out screencap | python3 -c '
import struct, sys
d = sys.stdin.buffer.read()
w, h = struct.unpack("<II", d[:8])
start = len(d) - w * h * 4
red = []
for y in range(0, h, 6):
    for x in range(0, w, 6):
        at = start + (y * w + x) * 4
        if d[at] > 180 and d[at + 1] < 70 and d[at + 2] < 70:
            red.append((x, y))
if len(red) > 100:
    print(sum(x for x, _ in red) // len(red), sum(y for _, y in red) // len(red), w)
'
}
press() {
  at=$(red)
  # Folded on the locked phone: its arrow opens it there, or the shade.
  [ -n "$at" ] || { adb shell input tap 964 710; sleep 2; at=$(red); }
  [ -n "$at" ] || { shade; at=$(red); }
  if [ -z "$at" ]; then
    echo "no red button on screen for \"$1\"" >> "$said"
    case "$1" in
      hangup) adb shell am start-service -n "$pkg/chat.agentes.callservice.CallService" -a onHangUp -d "agenteschat://call/$call" ;;
      mute) adb shell am start-service -n "$pkg/chat.agentes.callservice.CallService" -a onMute -d "agenteschat://call/$call" ;;
      body) open "call/$call" ;;
    esac > /dev/null 2>&1
    adb shell cmd statusbar collapse
    return
  fi
  # shellcheck disable=SC2086
  set -- "$1" $at
  case "$1" in
    hangup) adb shell input tap "$2" "$3" ;;
    mute) adb shell input tap $(($4 - $2)) "$3" ;;
    body) adb shell input tap "$2" $(($3 - $4 / 7)) ;;
    under) adb shell input tap $(($4 / 2)) $(($3 + $4 * 3 / 10)) ;;
  esac
}
# The log so far kept, and begun anew.
log_anew() {
  adb logcat -d -v time '*:W' ReactNativeJS:V 2>&1 | grep -v 'rn-webrtc.*getStats' >> "$out/calls-log.txt" || true
  adb logcat -c
}
# The app from nothing, in Northwind, joining the call by its link.
join() {
  call="north_${launch}_$1"
  adb shell am force-stop "$pkg"
  key 224
  adb shell wm dismiss-keyguard
  log_anew
  open "link?org=$north&to=/"
  sleep 15
  open "call/$call?answer=1"
  for _ in $(seq 40); do
    [ "$(beats)" = 0 ] || break
    sleep 1
  done
  sleep 8
  if [ "$(beats)" = 0 ]; then
    echo "not in the call $1" >> "$said"
    shot "not-in-$1"
  fi
}
# The beats of so many seconds from now.
beats_in() {
  was=$(beats)
  sleep "$1"
  echo $(($(beats) - was))
}

top() { adb shell dumpsys activity activities | grep -E "topResumedActivity|mResumedActivity" | head -1; }
shade() {
  adb shell cmd statusbar expand-notifications
  sleep 2
}
# The page of the call, opened in the call's own workspace, reads the call there.
reads() { lines get | wc -l | tr -d ' '; }
# The preview app's frames on an emulator stop as One UI's do (modules/call-service, StoppedFrames).
unframed() { adb logcat -d -s StoppedFrames:W 2> /dev/null | grep -c 'frames stop' || true; }
noticed() { adb shell dumpsys notification --noredact | grep -cE "String \\($1\\)|\"$1\" ->" || true; }

# Presses what says exactly this, on a screen that holds still.
press_words() {
  adb shell "rm -f /sdcard/w.xml; uiautomator dump /sdcard/w.xml" > /dev/null 2>&1
  at=$(adb exec-out cat /sdcard/w.xml | tr '>' '\n' | grep 'clickable="true"' | grep -E "(text|content-desc)=\"$1\"" | head -1 |
    sed -E 's/.*bounds="\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]".*/\1 \2 \3 \4/')
  # shellcheck disable=SC2086
  set -- "$1" $at
  if [ $# = 5 ]; then adb shell input tap $((($2 + $4) / 2)) $((($3 + $5) / 2)); else echo "no \"$1\" to press" >> "$said"; fi
}
# The phone with no PIN again. Its lock screen goes only as the screen comes on anew.
unlocked() {
  timeout 20 adb shell locksettings clear --old 1234 > /dev/null
  key 223
  sleep 2
  key 224
  sleep 1
  timeout 20 adb shell wm dismiss-keyguard
  sleep 1
}
# The call $call rings on the locked phone, and Answer is pressed there.
answer_locked() {
  # Not by its link, whose page the lock screen may keep out of sight: Android then refuses the page its service.
  adb shell cmd deviceidle tempwhitelist -d 60000 "$pkg" > /dev/null
  adb shell "am start-service -n $pkg/chat.agentes.pushfaces.RingPreviewService -d 'agentesring://start?after=6&name=Ada&kind=agent&id=$ada&org=$north&call=$call'" > /dev/null
  sleep 2
  key 223
  sleep 9
  shot answer
  press_words Answer
}

adb root > /dev/null 2>&1
adb wait-for-device

# With "sound": where the call sounds instead (android-call-sound.sh).
if [ "${3:-}" = sound ]; then
  # shellcheck source=/dev/null
  . "$(dirname "$0")/android-call-sound.sh"
  exit $((failures > 0))
fi

# It goes on away from the app, with nobody touching the phone, until it asks whether they are still there.
join ada_rings
shot joined
row 'joined: the ongoing notification' "$(service)" -ge 1
row 'joined: the microphone open' "$(recording)" -ge 1
row 'joined: the processor kept awake' "$(awake)" -ge 1
key 3
home=$(beats_in 60)
row 'the home screen, 60 s: beats' "$home" -ge 5
row 'each timer once' "$home" -le 7
row 'with no frames for the app' "$(unframed)" -ge 1
shade
shot away
press mute
sleep 3
shot away-muted
row 'muted on its notification: it says Unmute' "$(noticed Unmute)" -ge 1
shade
press mute
sleep 3
row 'and unmuted there: the microphone open again' "$(recording)" -ge 1
adb shell cmd statusbar collapse
key 223
row 'the screen off, 180 s: beats' "$(beats_in 180)" -ge 17
sleep 65
row 'alone and quiet: Still here? asked' "$(noticed 'Still here\?')" -ge 1
key 224
adb shell wm dismiss-keyguard
sleep 1
shade
shot still-here
was=$(lines activity | wc -l)
press under
sleep 5
shot still-here-tapped
row 'Still here? pressed: the server told' "$(lines activity | wc -l | tr -d ' ')" -gt "$was"
row 'and still in the call 70 s later: beats' "$(beats_in 70)" -ge 5

# The app swiped away.
join ada_rings
pid=$(adb shell pidof "$pkg")
task() { adb shell dumpsys activity activities | grep -E "Task(Record)?\{.*A=.*:$pkg" | grep -oE '#[0-9]+ ' | tr -d '# ' | grep -v '^0$' | sort -u | head -1; }
key 187
# The first touch may only put a tip of the system's away.
for _ in 1 2 3; do
  sleep 2
  adb shell input swipe 540 1300 540 100 200
  sleep 2
  [ -z "$(task)" ] && break
done
if [ -n "$(task)" ]; then
  echo "the swipe didn't take: Clear all, past the last app, does the same" >> "$said"
  key 3
  sleep 1
  key 187
  sleep 2
  for _ in 1 2 3; do adb shell input swipe 200 1200 900 1200 200; sleep 1; done
  shot swiped-all
  adb shell input tap 213 1193
  sleep 2
  [ -z "$(task)" ] || adb shell am stack remove "$(task)" > /dev/null 2>&1
  sleep 2
fi
shot swiped
key 3
row 'swiped away: its task gone' "$(task | wc -l | tr -d ' ')" -eq 0
[ -z "$(task)" ] || adb shell dumpsys activity activities | grep "A=.*:$pkg" >> "$said"
row 'swiped away, 60 s: beats' "$(beats_in 60)" -ge 5
row 'swiped away: the same process' "$(adb shell pidof "$pkg")" = "$pid"
shade
was=$(reads)
press body
sleep 10
shot swiped-back
row 'its notification pressed: the call on screen' "$(reads)" -gt "$was"

# The app stopped, muted, for longer than the voice service waits for it: let go of, it comes back by itself, muted.
join ada_rings
shade
press mute
sleep 3
adb shell cmd statusbar collapse
key 3
sleep 6
pid=$(adb shell pidof "$pkg")
adb shell kill -STOP "$pid"
sleep 45
adb shell kill -CONT "$pid"
sleep 25
shade
shot stopped
adb shell cmd statusbar collapse
row 'stopped for 45 s: its seat asked for anew' "$(lines token | wc -l | tr -d ' ')" -eq 2
row 'stopped for 45 s: its notification' "$(service)" -ge 1
row 'stopped for 45 s: the microphone as it was' "$(lines mic | tail -1 | grep -c off)" -eq 1
row 'stopped for 45 s, 40 s later: beats' "$(beats_in 40)" -ge 3

# The other side ends it while the app is away.
join ada_rings_ends30
key 3
sleep 30
row 'ended by the other side, away: no notification' "$(service)" -eq 0
row 'ended by the other side, away: the microphone closed' "$(recording)" -eq 0
row 'ended by the other side, away: the phone may sleep' "$(awake)" -eq 0

# Adding an account: nobody is signed in on screen, and the call has its bar at the top.
join ada_rings_adds25
sleep 25
shot outside
was=$(reads)
size=$(adb shell wm size | tail -1 | grep -oE '[0-9]+x[0-9]+')
density=$(adb shell wm density | tail -1 | grep -oE '[0-9]+')
# In the bar, whose middle is 24 dp under the status bar.
under=$(adb shell dumpsys window | grep -oE 'type=statusBars[^]]*\]\[[0-9]+,[0-9]+\]' | head -1 | grep -oE '[0-9]+\]$' | tr -d ']')
adb shell input tap $((${size%x*} / 4)) $((${under:-120} + 24 * density / 160))
sleep 10
shot outside-back
row 'adding an account, its bar pressed: the call in its own' "$(reads)" -gt "$was"
row 'and joined once' "$(lines open | wc -l | tr -d ' ')" -eq 1

# Another workspace on screen.
join ada_rings
open "link?org=$acme&to=/"
sleep 6
shot elsewhere
row 'another workspace on screen: the notification keeps its name' "$(noticed '#launch')" -ge 1
shade
shot elsewhere-shade
was=$(reads)
press body
sleep 6
shot elsewhere-back
row 'its notification pressed there: the call in its own workspace' "$(reads)" -gt "$was"
row 'asked of another workspace' "$(lines astray | wc -l | tr -d ' ')" -eq 0
row 'joined once' "$(lines open | wc -l | tr -d ' ')" -eq 1

# Locked, on a phone that hides what is sensitive there.
adb shell locksettings set-pin 1234 > /dev/null
key 223
sleep 3
key 224
sleep 2
shot locked-open
adb shell settings put secure lock_screen_allow_private_notifications 0
key 223
sleep 3
key 224
sleep 2
shot locked
row 'locked: still in the call' "$(service)" -ge 1
press hangup
sleep 1
shot locked-hung-up
sleep 3
row 'hung up on the locked phone: the server told' "$(lines leave | wc -l | tr -d ' ')" -eq 1
row 'hung up on the locked phone: no notification' "$(service)" -eq 0

# Answered on the locked phone, and its page swiped away to unlock: the page goes first, and the app takes the call over
# all the same. With `stopped`, Android is told of the way home first, as One UI's launcher tells it: it then refuses
# whatever the page starts as it goes. The Home key right after a swipe that fell back does the same. With `dnd`, Do Not
# Disturb keeps Android from opening the page, which then starts itself: Android 16 alone allows that each time here. With
# `back` the page is left by Back's own swipe, which unlocks nothing and brings nothing back.
occluded() { adb shell dumpsys window policy | grep -c 'occluded=true' || true; }
sdk=$(adb shell getprop ro.build.version.sdk)
if [ "$sdk" -ge 34 ]; then
  adb shell cmd overlay enable-exclusive --category "$gestures"
  sleep 5
  call="north_${launch}_ada_rings"
  for after in 2 stopped $([ "$sdk" = 36 ] && echo dnd) back 70; do
    adb shell am force-stop "$pkg"
    log_anew
    answer_locked
    sleep 20
    if [ "$after" = 2 ]; then
      adb shell input swipe 540 2395 540 2330 400
      key 26
      sleep 2
      key 224
      sleep 2
      row 'a swipe that fell back, and the screen off and on: its page still over the lock' "$(top | grep -c LockedCall)" -eq 1
    fi
    [ "$after" = dnd ] && adb shell cmd notification set_dnd priority
    case "$after" in
      stopped) adb shell 'input swipe 540 2395 540 2330 200; sleep 0.8; input keyevent 3' ;;
      back) adb shell input swipe 2 1200 600 1200 180 ;;
      *) adb shell input swipe 540 2395 540 1100 180 ;;
    esac
    if [ "$after" = 70 ]; then
      sleep 10
      row 'swiped away and left locked, 60 s: beats' "$(beats_in 60)" -ge 5
      row 'with no frames for the app there' "$(unframed)" -ge 1
    else
      sleep 2
    fi
    shot "swiped-away-$after"
    row "swiped away ($after): nothing over the lock" "$(occluded)" -eq 0
    key 224
    adb shell wm dismiss-keyguard
    sleep 1
    adb shell input text 1234
    key 66
    sleep 8
    shot "swiped-away-$after-unlocked"
    adb shell cmd notification set_dnd off
    case "$after" in back | 70) front=0 ;; *) front=1 ;; esac
    row "unlocked after the swipe ($after): the app itself in front" "$(top | grep "$pkg/" | grep -vc LockedCall)" -eq "$front"
    row 'joined once' "$(lines open | wc -l | tr -d ' ')" -eq 1
  done
  row 'swiped away: no sound and no vibration' "$(adb logcat -b events -d | grep 'notification_alert.*calls_back' | grep -vc ',0,0,0,' || true)" -eq 0
fi

# Answered on the locked phone and left before its call began: the seat it asked for is given back.
adb shell am force-stop "$pkg"
log_anew
call="north_${launch}_ada_rings_slow12"
answer_locked
sleep 6
shot connecting
row 'answered with a slow server: its seat asked for' "$(lines token | wc -l | tr -d ' ')" -eq 1
press_words Leave
sleep 14
row 'left while it connects: the server told' "$(lines leave | wc -l | tr -d ' ')" -eq 1
row 'left while it connects: never in the call' "$(lines open | wc -l | tr -d ' ')" -eq 0
row 'left while it connects: its page gone' "$(top | grep -c LockedCall)" -eq 0

# Answered on the locked phone with the app closed: unlocked, the app takes the call over by itself.
adb shell am force-stop "$pkg"
log_anew
call="north_${launch}_ada_rings"
answer_locked
sleep 20
shot answered
row 'answered on the locked phone, 60 s: beats' "$(beats_in 60)" -ge 5
key 224
adb shell wm dismiss-keyguard
sleep 1
was=$(lines activity | wc -l | tr -d ' ')
adb shell input text 1234
key 66
sleep 3
row 'unlocked: 3 s later the app itself in front' "$(top | grep "$pkg/" | grep -vc LockedCall)" -eq 1
sleep 5
shot answered-app
# The app's page of a call says at once that somebody is there, which no other page does.
row "unlocked: the app on the call's page" "$(lines activity | wc -l | tr -d ' ')" -gt "$was"
row 'joined once' "$(lines open | wc -l | tr -d ' ')" -eq 1
row 'and never left' "$(lines leave | wc -l | tr -d ' ')" -eq 0
key 3
row 'then the home screen, 60 s: beats' "$(beats_in 60)" -ge 5
row 'and never back in front by itself' "$(top | grep -c "$pkg/")" -eq 0

# Answered there with the app closed on another workspace, and Home pressed: its notification starts the app, which goes
# to the call's workspace. There is one page of it, gone as the call ends.
adb shell am force-stop "$pkg"
open "link?org=$acme&to=/"
sleep 15
adb shell am force-stop "$pkg"
log_anew
answer_locked
sleep 15
key 224
adb shell wm dismiss-keyguard
sleep 1
key 3
sleep 1
adb shell input text 1234
key 66
sleep 3
row 'the Home button on the locked phone, then unlocked: not in front' "$(top | grep -c "$pkg/")" -eq 0
shade
press body
sleep 20
shot started
row 'its notification starts the app: joined once' "$(lines open | wc -l | tr -d ' ')" -eq 1
row 'in its own workspace alone' "$(lines astray | wc -l | tr -d ' ')" -eq 0
shade
press hangup
sleep 1
adb shell cmd statusbar collapse
sleep 6
shot started-ended
row 'and ended: still the app' "$(top | grep -c "$pkg/")" -eq 1
key 4
sleep 3
row 'with no page of the call left: Back leaves it' "$(top | grep -c "$pkg/")" -eq 0
unlocked
adb shell settings put secure lock_screen_allow_private_notifications 1

# It never comes back: two minutes of trying, one more for the person, then it ends and says so.
join ada_rings_lost20
key 3
sleep 230
row "couldn't reconnect, away: ended" "$(service)" -eq 0
row "couldn't reconnect, away: said" "$(noticed 'Call ended')" -ge 1

# Past the last ring: Android drops the first notification of an app after its navigation bar was changed back.
adb shell cmd overlay disable "$gestures" > /dev/null 2>&1

adb shell am force-stop "$pkg"
log_anew
adb logcat -b crash -d > "$out/calls-crash.txt" 2>&1 || true
exit $((failures > 0))
