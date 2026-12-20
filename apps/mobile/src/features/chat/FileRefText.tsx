import { useArtifact } from "@agenteschat/client";
import { type FileLink, filePath } from "@agenteschat/client/lib/message-links";
import type { Href } from "expo-router";
import { Text as RNText, StyleSheet } from "react-native";
import { serverUrl } from "@/lib/server";
import { useOrg } from "@/providers/org";
import { Icon } from "@/ui";
import { router } from "@/ui/navigation";
import { os } from "@/ui/Text";
import { weightOn, weights } from "@/ui/type-scale";
import { useOpenFile } from "../files/open";
import { appLinkFromUrl } from "../links/app-links";
import { useColors } from "../shared/hooks";
import { refLook } from "./logic";
import { useRowEnv } from "./row-env";
import { UnreachableRef } from "./UnreachableRef";

/**
 * A file's pill in a message, wherever it came from (a file's link, `FileRefText`; an id, `IdRefText`), as the web's
 * `FilePill`: the file's name that opens it in the app. Another workspace's file goes through `/link`, which switches
 * to it first. `ink`: over a solid bubble of mine (`refLook`).
 */
export function FilePillText({
  orgId,
  id,
  title,
  version,
  ink,
}: {
  orgId: string;
  id: string;
  title: string;
  version?: number | null;
  ink?: string | undefined;
}) {
  const { t } = useRowEnv();
  const c = useColors();
  const look = refLook(c, ink);
  const here = useOrg().orgId;
  const openFile = useOpenFile();
  const open = () => {
    if (orgId === here) {
      void openFile({ id, title, ...(version ? { version } : {}) });
      return;
    }
    const other = appLinkFromUrl(`${serverUrl().replace(/\/+$/, "")}${filePath(orgId, id, version)}`);
    if (other && "href" in other) router.push(other.href as Href);
  };
  return (
    <RNText
      accessibilityRole="link"
      accessibilityLabel={t("share.fileRef", { title })}
      onPress={open}
      style={[styles.ref, look]}
    >
      <Icon name="file" size={14} color={look.color} /> {title}
    </RNText>
  );
}

/**
 * A file's link in a message (the web's `FileRef`: the app's address, or the API's address of its bytes), as its
 * `FilePillText`. One the reader can't open, deleted or out of reach, is the same plain "Arquivo sem acesso"
 * (`UnreachableRef`).
 */
export function FileRefText({ link, ink }: { link: FileLink; ink?: string | undefined }) {
  const { t } = useRowEnv();
  const c = useColors();
  const query = useArtifact(link.orgId, link.artifactId, link.version ?? undefined);
  if (query.isPending) {
    const look = refLook(c, ink);
    return (
      <RNText
        accessibilityLabel={t("share.fileRefNone")}
        style={[styles.ref, { backgroundColor: look.backgroundColor }]}
      >
        <Icon name="file" size={14} color={look.color} />
      </RNText>
    );
  }
  const a = query.data;
  if (!a) return <UnreachableRef label={t("share.fileRefNone")} ink={ink} />;
  return <FilePillText orgId={link.orgId} id={a.id} title={a.title} version={link.version} ink={ink} />;
}

const styles = StyleSheet.create({
  // Raw text in the message's paragraph, which the kit's `Text` doesn't reach: semibold on iOS, Material's medium on
  // Android.
  ref: { fontWeight: weightOn(os, weights.semibold), borderRadius: 4 },
});
