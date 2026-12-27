#!/usr/bin/env bash
# Pictures of the phone app's preview screens on the Android emulator (android.yml, `screens`), with nobody at the
# screen: each link of $TOURS is opened with an intent, the screen walks itself and says each step in the log
# (`[perf] previewStep "<name>"`, src/lib/perf-bench.ts), and a picture is taken after each, in the light and the dark
# theme. Steps named `f-…` are frames of a change, taken at once. `rings`, `calls`, `call-sound` and `call-page` among
# them are no links: they are the walks of a call that rings with the app closed (android-rings.sh), of one that goes on,
# of where one sounds (android-calls.sh) and of its page and bar (android-call-page.sh), the last three once each, whose
# failures fail the run.
set -uo pipefail
apk="$1"
out="$2"
pkg="$3"
mkdir -p "$out"
adb wait-for-device
until [ "$(adb shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
# A cold emulator is slow for a while after it boots: its launcher answers late and the system asks whether to close
# it, over whatever is on the screen. Let it settle, and keep such dialogs away from the pictures.
sleep 25
adb shell settings put global hide_error_dialogs 1 > /dev/null 2>&1 || true
adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null 2>&1 || true
adb install -r -g "$apk" > "$out/install.txt" 2>&1 || { cat "$out/install.txt"; exit 1; }
# `-g` also grants drawing over other apps, with which Android lets the app open a screen at any time: nobody gave it.
adb shell appops set "$pkg" SYSTEM_ALERT_WINDOW ignore
adb shell settings put global window_animation_scale 1
adb shell settings put global transition_animation_scale 1
adb shell settings put global animator_duration_scale 1
adb shell wm size > "$out/display.txt"
adb shell wm density >> "$out/display.txt"
failed=0
for look in light dark; do
  if [ "$look" = dark ]; then adb shell cmd uimode night yes; else adb shell cmd uimode night no; fi
  sleep 2
  for tour in $TOURS; do
    if [ "$tour" = rings ]; then
      bash "$(dirname "$0")/android-rings.sh" "$out" "$pkg" "$look"
      continue
    fi
    if [ "$tour" = calls ] || [ "$tour" = call-sound ]; then
      [ "$look" = light ] && { bash "$(dirname "$0")/android-calls.sh" "$out" "$pkg" "${tour#call-}" || failed=1; }
      continue
    fi
    if [ "$tour" = call-page ]; then
      [ "$look" = light ] && { bash "$(dirname "$0")/android-call-page.sh" "$out" "$pkg" || failed=1; }
      continue
    fi
    label="$look-$(echo "$tour" | tr -cd 'A-Za-z0-9')"
    adb shell am force-stop "$pkg"
    adb logcat -c
    adb shell "am start -W -a android.intent.action.VIEW -d 'agenteschat://$tour' $pkg" > /dev/null
    seen=0
    start=$SECONDS
    # A tour's steps each wait for the app's JS thread to go quiet (`useTour`): a long tour on a cold emulator takes
    # close to four minutes.
    while [ $((SECONDS - start)) -lt 360 ]; do
      steps=$(adb logcat -d -s ReactNativeJS:V 2> /dev/null | grep -o 'previewStep "[A-Za-z0-9-]*"' | cut -d'"' -f2 || true)
      count=$(printf '%s' "$steps" | grep -c . || true)
      if [ "$count" -gt "$seen" ]; then
        seen=$((seen + 1))
        step=$(printf '%s\n' "$steps" | sed -n "${seen}p")
        if [ "$step" = done ]; then break; fi
        case "$step" in f-*) ;; *) sleep 1.5 ;; esac
        adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null 2>&1 || true
        adb exec-out screencap -p > "$out/$label-$(printf '%02d' "$seen")-$step.png"
      else
        sleep 0.2
        if [ "$seen" = 0 ] && [ $((SECONDS - start)) -gt 40 ]; then
          adb exec-out screencap -p > "$out/$label-00-silent.png"
          adb logcat -d > "$out/$label-logcat.txt" 2>&1
          break
        fi
      fi
    done
    # What the app and the system said during the walk (warnings and errors, and the app's own lines).
    adb logcat -d -v brief '*:W' ReactNativeJS:V > "$out/$label-log.txt" 2>&1 || true
  done
done
adb logcat -d -s ReactNativeJS:V > "$out/js-log.txt" 2>&1 || true
ls -la "$out"
exit "$failed"
