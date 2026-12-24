import { useAgentGroupAction, useChannelName } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput } from "react-native";
import { GroupedField, GroupedList, useFieldText, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { Gap, SettingsPage } from "../settings/parts";
import { useColors, useOrgId } from "../shared/hooks";
import { successHaptic } from "../shared/parts";

/** The web's name field (the server takes up to this many characters). */
const NAME_MAX = 80;

/**
 * A setor from the phone: its name is all it needs, and a channel's Setor brings that channel along (`channelId`, ADR
 * 0240). Its color, icon and lead are set on the web. The field waits for the person's tap: a screen that opens never
 * raises the keyboard by itself.
 */
export function NewSectorScreen({ channelId }: { channelId?: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const words = useFieldText("body");
  const toast = useToast();
  const orgId = useOrgId();
  const action = useAgentGroupAction(orgId);
  const channelName = useChannelName(orgId, channelId);
  const [name, setName] = useState("");
  const save = () => {
    if (!name.trim() || action.isPending) return;
    action.mutate(
      { type: "create", name: name.trim(), ...(channelId ? { channelIds: [channelId] } : {}) },
      {
        onSuccess: () => {
          successHaptic();
          router.back();
        },
        onError: (e) => toast({ title: errorText(t, e), icon: "x" }),
      },
    );
  };
  return (
    <SettingsPage
      title={t("agentGroups.newGroup")}
      {...(channelId ? { subtitle: `#${channelName ?? ""}` } : {})}
      // The bar's word short ("Create"): "Create department" squeezed the title into "New departme…".
      action={{ label: t("mobile.new.create"), onPress: save, disabled: action.isPending || !name.trim() }}
    >
      <Gap />
      <GroupedList>
        <GroupedField label={t("agentGroups.nameLabel")}>
          <TextInput
            value={name}
            onChangeText={setName}
            accessibilityLabel={t("agentGroups.nameLabel")}
            placeholder={t("agentGroups.namePlaceholder")}
            placeholderTextColor={c.faint}
            maxLength={NAME_MAX}
            editable={!action.isPending}
            autoCapitalize="words"
            returnKeyType="done"
            onSubmitEditing={save}
            style={[styles.input, words, { color: c.ink }]}
          />
        </GroupedField>
      </GroupedList>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  input: { flex: 1, paddingVertical: 12, paddingHorizontal: 0 },
});
