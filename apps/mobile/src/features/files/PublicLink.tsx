import { type DriveLinkTarget, useDriveLink } from "@agenteschat/client";
import { errorText, knownErrorText } from "@agenteschat/client/lib/errors";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, GroupedFooter, GroupedHeader, IconButton, Locked, SkeletonList, Text, Toggle, useToast } from "@/ui";
import { confirmAction } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useOrgId } from "../shared/hooks";
import { copyText, successHaptic } from "../shared/parts";

export function PublicLink({ artifactId }: DriveLinkTarget) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const { inspection, pending, publicUrl, neverExpires, setNeverExpires, publish, renew, revoke } = useDriveLink(
    useOrgId(),
    { artifactId },
    {
      onSuccess: (event) => {
        successHaptic();
        toast({ title: t(`publicLink.${event}`) });
      },
      onError: (e) => toast({ title: errorText(t, e, i18n.language), icon: "x" }),
    },
  );
  const data = inspection.data;
  const link = data?.link;
  if (inspection.isError)
    return (
      <LoadFailed
        title={knownErrorText(t, inspection.error, i18n.language) ?? t("publicLink.failed")}
        onRetry={() => void inspection.refetch()}
      />
    );
  if (!data) return <SkeletonList rows={2} />;
  return (
    <Locked style={styles.fields} when={pending !== null}>
      <GroupedHeader>{t("publicLink.title")}</GroupedHeader>
      <GroupedFooter>{t("publicLink.file")}</GroupedFooter>
      <Toggle label={t("publicLink.never")} value={neverExpires} onChange={setNeverExpires} />
      {link ? (
        <>
          {link.expiresAt && (
            <GroupedFooter>
              {t("publicLink.expiry", {
                when: new Date(link.expiresAt).toLocaleString(i18n.language, {
                  dateStyle: "medium",
                  timeStyle: "short",
                }),
              })}
            </GroupedFooter>
          )}
          <View style={styles.address}>
            {/* Selectable text on Android can wrap at the slash even with a one-line limit. Copy the full URL below. */}
            <Text
              variant="subhead"
              accessibilityLabel={publicUrl}
              numberOfLines={1}
              ellipsizeMode="middle"
              style={styles.url}
            >
              {publicUrl}
            </Text>
            <IconButton
              icon="copy"
              label={t("publicLink.copy")}
              onPress={async () => {
                const ok = await copyText(publicUrl, {
                  confirm: () => toast({ title: t("publicLink.copied"), icon: "link" }),
                });
                if (ok) successHaptic();
                else toast({ title: t("mobile.app.failed"), icon: "x" });
              }}
            />
          </View>
          {!neverExpires && (
            <Button
              variant="secondary"
              wide
              disabled={inspection.isFetching}
              loading={pending === "change"}
              label={t("publicLink.renew")}
              onPress={renew}
            />
          )}
          <Button
            variant="text"
            danger
            wide
            label={t("publicLink.revoke")}
            loading={pending === "revoke"}
            onPress={() =>
              confirmAction({
                title: t("publicLink.revokeTitle"),
                text: t("publicLink.revokeText"),
                action: t("publicLink.revoke"),
                cancel: t("common.cancel"),
                onConfirm: revoke,
              })
            }
          />
        </>
      ) : (
        <Button
          variant="secondary"
          wide
          disabled={inspection.isFetching}
          loading={pending === "publish"}
          label={t(neverExpires ? "publicLink.create" : "publicLink.createDay")}
          onPress={publish}
        />
      )}
    </Locked>
  );
}
const styles = StyleSheet.create({
  fields: { gap: 12 },
  address: { flexDirection: "row", alignItems: "center", gap: 8 },
  url: { flex: 1, writingDirection: "ltr" },
});
