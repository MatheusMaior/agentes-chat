import { useArtifact } from "@agenteschat/client";
import { Image } from "expo-image";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Icon } from "@/ui";
import { openMedia } from "../lightbox/open";
import { useColors, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { ActionList } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";
import { type FileRef, fileFacts, makesSmall, mediaViewOf } from "./logic";
import type { MessageFile } from "./MessageFiles";
import { useOpenFile } from "./open";
import { useTilePicture } from "./source";

/** The list preserves the sender's order. Only pictures and videos participate in horizontal paging. */
export function AlbumSheet({ files, media }: { files: MessageFile[]; media: FileRef[] }) {
  const { t, i18n } = useTranslation();
  const sheet = useSheet();
  const openOne = useOpenFile();
  const byId = new Map(media.map((m) => [m.id, m]));
  return (
    <>
      <SheetTitle title={t("artifacts.files", { count: files.length })} />
      <ActionList
        items={files.map((file, index) => {
          const item = byId.get(file.id);
          const kind = item && mediaViewOf(item);
          const label = file.title || file.name || t("artifacts.files", { count: 1 });
          const hint = fileFacts(file.name || label, file.size, i18n.language);
          return {
            key: file.id,
            label,
            ...(hint && hint !== label ? { hint } : {}),
            avatar: true,
            leading: <FilePreview file={file} kind={kind} preview={index < 12} />,
            onPress: () => sheet.close(() => (item ? openMedia(item, media) : void openOne(file, media))),
          };
        })}
      />
    </>
  );
}

// A small thumbnail helps distinguish similarly named photos. Bound requests even for a batch of hundreds.
// No video players or PDF readers live in this sheet.
function FilePreview({
  file,
  kind,
  preview,
}: {
  file: MessageFile;
  kind: ReturnType<typeof mediaViewOf>;
  preview: boolean;
}) {
  const c = useColors();
  const org = useOrgId();
  const { data } = useArtifact(org, preview && kind === "image" ? file.id : null);
  const small = makesSmall(data, file.name || file.title);
  const picture = useTilePicture(org, data && small ? file.id : null, data?.shownVersion, { points: 36, small: true });
  return (
    <View style={[styles.preview, { backgroundColor: c.sunken }]}>
      {picture.source && !picture.failed ? (
        <Image
          source={picture.source}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          accessible={false}
          onError={picture.onError}
        />
      ) : (
        <Icon name={kind === "video" ? "play" : kind === "image" ? "image" : "doc"} size={18} color={c.muted} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  preview: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
});
