import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import type { SoundKind } from "@/lib/call-audio";
import { GroupedList, GroupedRow, type IconName, Sheet, SheetBar } from "@/ui";
import { chooseInSystemList, chooseSound, routeToSpeaker, useSound } from "./audio-route";
import { RoundControl } from "./parts";
import { isConnected } from "./sound-rules";

/** In the order the list shows them: the phone's own first, whatever order the phone names them in. */
const ICON: Record<SoundKind, IconName> = {
  earpiece: "phone",
  speaker: "speakerphone",
  headset: "headphones",
  bluetooth: "headphones",
};

/**
 * Where the call sounds, among its round controls: the loudspeaker's switch, or, with something connected, where the
 * sound is now by its name, which opens the list (the iPhone's is the system's own). It shows what the phone says, so
 * it changes once the sound did. Nothing where the loudspeaker is all there is (a tablet). Its list is its own sheet,
 * not `pickOne`'s, whose host the lock screen's page has not.
 */
export function SoundControl({ disabled = false }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const { outputs, now } = useSound();
  const [open, setOpen] = useState(false);
  const words: Record<SoundKind, string> = {
    earpiece: t("mobile.phoneCall.earpiece"),
    speaker: t("mobile.phoneCall.speaker"),
    headset: t("mobile.phoneCall.headphones"),
    bluetooth: t("mobile.phoneCall.headphones"),
  };
  const nameOf = (kind: SoundKind) => outputs.find((o) => o.kind === kind)?.name ?? words[kind];
  const listed = (Object.keys(ICON) as SoundKind[]).filter((kind) => outputs.some((o) => o.kind === kind));
  // Off while the call connects: where it will sound isn't known yet.
  const loud = now === "speaker" && !disabled;
  if (!outputs.some((o) => isConnected(o.kind)))
    return outputs.length < 2 ? null : (
      <RoundControl
        icon={ICON.speaker}
        label={words.speaker}
        checked={loud}
        on={loud}
        disabled={disabled}
        onPress={() => void routeToSpeaker(!loud).catch(() => undefined)}
      />
    );
  return (
    <>
      <RoundControl
        icon={ICON[now]}
        label={nameOf(now)}
        hint={t("call.voice.output")}
        on={loud}
        disabled={disabled}
        onPress={() => (Platform.OS === "ios" ? chooseInSystemList() : setOpen(true))}
      />
      <Sheet open={open} onClose={() => setOpen(false)} header={<SheetBar title={t("call.voice.output")} />}>
        <GroupedList>
          {listed.map((kind) => (
            <GroupedRow
              key={kind}
              icon={ICON[kind]}
              label={nameOf(kind)}
              checked={kind === now}
              onPress={() => {
                setOpen(false);
                void chooseSound(kind).catch(() => undefined);
              }}
            />
          ))}
        </GroupedList>
      </Sheet>
    </>
  );
}
