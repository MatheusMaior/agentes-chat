import type { ArtifactDetail } from "@agenteschat/client";
import { type ReactNode, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useScreenReaderOn } from "@/lib/screen-reader";
import type { IconName } from "@/ui";
import { HAS_SYSTEM_MENU, type MenuItem, SystemMenu, SystemMenuActions, useMenuClose } from "@/ui/SystemMenu";
import { useHoldParts } from "../chat/hold/store";
import { chooseAction } from "../settings/parts";
import { useFileActions } from "./actions";
import { type FileHoldKey, type FileRef, fileHoldKeys, fileInfo } from "./logic";
import { openFile } from "./open";

interface HeldFile {
  file: FileRef & { title: string };
  detail: ArtifactDetail | undefined;
  /** A photo or video can open in place, among its siblings. */
  onOpen?: () => void;
}

type HoldProps = HeldFile & { children: (onHold: (() => void) | undefined) => ReactNode };
type FileChoice = MenuItem & { glyph: IconName };

function useFileChoices({ file, detail, onOpen }: HeldFile): FileChoice[] {
  const { t } = useTranslation();
  const actions = useFileActions(detail);
  const choice: Record<FileHoldKey, Omit<FileChoice, "key">> = {
    open: {
      label: t("contextMenu.open"),
      icon: "eye",
      glyph: "eye",
      onPress: onOpen ?? (() => openFile({ ...file, detail })),
    },
    download: {
      label: t("artifacts.download"),
      icon: "arrow.down.to.line",
      glyph: "down",
      onPress: () => void actions.download(file),
    },
    copy: {
      label: t("mobile.files.sendCopy"),
      icon: "square.and.arrow.up",
      glyph: "share",
      onPress: () => void actions.share(),
    },
    photos: {
      label: t("mobile.files.savePhotos"),
      icon: "photo.on.rectangle",
      glyph: "photos",
      onPress: () => void actions.savePhotos(),
    },
    share: { label: t("share.button"), icon: "person.badge.plus", glyph: "person", onPress: actions.shareSheet },
    drive: { label: t("mobile.files.drive"), icon: "folder", glyph: "drive", onPress: actions.drive },
  };
  const keys = fileHoldKeys(detail ? fileInfo(detail).view : null, detail?.inDrive !== false);
  return keys.map((key) => ({ key, ...choice[key] }));
}

/**
 * The system lifts just the held attachment on iOS. Elsewhere the file's own press opens the same actions. In a
 * conversation's message a hold is the message's (ADR 0310): it lifts the message with its album's actions, and a
 * file's own actions are on its screen.
 */
export function FileHold(props: HoldProps) {
  const inMessage = useHoldParts() !== null;
  if (inMessage) return <>{props.children(undefined)}</>;
  return HAS_SYSTEM_MENU ? <FileMenu {...props} /> : <FileList {...props} />;
}

function FileMenu({ children, ...held }: HoldProps) {
  const reader = useScreenReaderOn();
  const [touched, setTouched] = useState(false);
  const arm = useCallback(() => setTouched(true), []);
  const armed = reader || touched;
  const { after, closed } = useMenuClose();
  return (
    <SystemMenu
      nested
      actions={armed ? <FileMenuActions held={held} after={after} /> : null}
      onArm={armed ? undefined : arm}
      onClosed={closed}
    >
      {children(undefined)}
    </SystemMenu>
  );
}

function FileMenuActions({ held, after }: { held: HeldFile; after: (action: () => void) => void }) {
  const choices = useFileChoices(held).map((choice) => ({ ...choice, onPress: () => after(choice.onPress) }));
  return <SystemMenuActions groups={[choices.slice(0, 1), choices.slice(1)]} />;
}

function FileList({ children, ...held }: HoldProps) {
  const { t } = useTranslation();
  const choices = useFileChoices(held);
  const hold = () => {
    chooseAction(
      held.detail?.title || held.file.title,
      choices.map((c) => ({ label: c.label, icon: c.glyph, onPress: c.onPress })),
      t("mobile.common.cancel"),
    );
  };
  return <>{children(hold)}</>;
}
