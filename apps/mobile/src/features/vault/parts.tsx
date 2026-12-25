import { useRoles, type VaultAccess, type VaultScope } from "@agenteschat/client";
import { type Ref, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, type TextInputInstance, type TextInputProps, View } from "react-native";
import {
  fieldText,
  GROUPED_ROW,
  GroupedField,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  rowFace,
  SecretInput,
  Text,
} from "@/ui";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory, useOrgId } from "../shared/hooks";
import { MONO } from "../shared/parts";
import { agentOn, type Names, toggleAgent } from "./logic";

/*
 * What the Vault's screens share (ADR 0144): names for the summaries, a field row, the scope choice, the agents'
 * switches, and a saved value, always behind its dots.
 */

/** Agents', roles' and people's names for the summaries (unknown ones still read as someone). */
export function useVaultNames(): Names {
  const { t } = useTranslation();
  const dir = useDirectory();
  const roles = useRoles(useOrgId()).data?.roles;
  return useMemo(
    () => ({
      agent: (id: string) => dir.anyAgent(id)?.name ?? t("channel.unknownAgent"),
      person: (id: string) => dir.memberById.get(id)?.name ?? t("channel.unknownPerson"),
      role: (id: string) => roles?.find((r) => r.id === id)?.name ?? "",
    }),
    [dir, roles, t],
  );
}

/** The workspace's agents that can be picked (not archived or deleted). */
export function usePickableAgents() {
  const dir = useDirectory();
  return useMemo(() => dir.agents.filter((a) => !a.former), [dir.agents]);
}

/**
 * A labeled field row with its input (read-only as plain text when it can't change). Its return key and `ref` pass
 * through, so a form walks its fields (`NEXT_FIELD`) and focuses one.
 */
export function InputField({
  label,
  value,
  onChange,
  editable = true,
  mono = false,
  hint,
  lines = false,
  ref,
  ...input
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  editable?: boolean;
  /** Code (a variable's name). */
  mono?: boolean;
  /** What the field is for, behind an ⓘ beside its label. */
  hint?: { name: string; text: string };
  /** With `secureTextEntry`: a value that may hold several lines (`SecretInput`). */
  lines?: boolean;
  ref?: Ref<TextInputInstance | null>;
} & Pick<
  TextInputProps,
  | "placeholder"
  | "maxLength"
  | "keyboardType"
  | "autoCapitalize"
  | "secureTextEntry"
  | "textContentType"
  | "autoComplete"
  | "autoFocus"
  | "inputMode"
  | "returnKeyType"
  | "submitBehavior"
  | "onSubmitEditing"
>) {
  const c = useColors();
  const font = mono ? styles.mono : fieldText("callout");
  return (
    <GroupedField label={label} {...(hint ? { hint } : {})}>
      {editable && input.secureTextEntry ? (
        <SecretInput
          ref={ref}
          value={value}
          onChangeText={onChange}
          lines={lines}
          placeholderTextColor={c.faint}
          accessibilityLabel={label}
          style={[font, styles.input, { color: c.ink }]}
          {...input}
        />
      ) : editable ? (
        <TextInput
          ref={ref}
          value={value}
          onChangeText={onChange}
          autoCorrect={false}
          spellCheck={false}
          placeholderTextColor={c.faint}
          accessibilityLabel={label}
          style={[font, styles.input, { color: c.ink }]}
          {...input}
        />
      ) : (
        <Text variant="callout" selectable numberOfLines={2} style={[mono ? styles.mono : null, styles.readOnly]}>
          {value}
        </Text>
      )}
    </GroupedField>
  );
}

/** "Personal" or "Team": the team only for who manages the workspace's keys (`manage_credentials`). */
export function ScopeRows({
  scope,
  onChange,
  canTeam,
}: {
  scope: VaultScope;
  onChange: (scope: VaultScope) => void;
  canTeam: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      {/* What each means behind the header's ⓘ: the two names and their marks say it at a glance. */}
      <GroupedHeader
        hint={{
          name: t("common.about", { label: t("mobile.vault.scope.title") }),
          text: t("common.joinSentences", {
            a: t("mobile.vault.scope.personalText"),
            b: t("mobile.vault.scope.teamText"),
          }),
        }}
      >
        {t("mobile.vault.scope.title")}
      </GroupedHeader>
      <GroupedList>
        <GroupedRow
          icon="lock"
          label={t("mobile.vault.scope.personal")}
          checked={scope === "personal"}
          onPress={() => onChange("personal")}
        />
        <GroupedRow
          icon="members"
          label={t("mobile.vault.scope.team")}
          {...(canTeam ? {} : { sub: t("mobile.vault.scope.teamLocked"), subLines: 2, media: true })}
          checked={scope === "team"}
          disabled={!canTeam}
          faint={!canTeam}
          onPress={() => onChange("team")}
        />
      </GroupedList>
    </>
  );
}

/**
 * The agents that may use it: "All agents" (new ones included), then each agent's own switch, which "All agents"
 * keeps on. Personal items say they're used only when their owner asks.
 */
export function AgentRows({
  scope,
  access,
  onChange,
  disabled = false,
}: {
  scope: VaultScope;
  access: VaultAccess;
  onChange: (access: VaultAccess) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const agents = usePickableAgents();
  return (
    <>
      <GroupedHeader
        hint={{
          name: t("common.about", { label: t("mobile.vault.agents.title") }),
          text: scope === "personal" ? t("mobile.vault.agents.personalHelp") : t("mobile.vault.agents.teamHelp"),
        }}
      >
        {t("mobile.vault.agents.title")}
      </GroupedHeader>
      <GroupedList>
        <GroupedRow
          icon="agent"
          label={t("mobile.vault.access.allAgents")}
          sub={t("mobile.vault.agents.allText")}
          subLines={2}
          media
          toggle={access.allAgents}
          disabled={disabled}
          onPress={() => onChange({ ...access, allAgents: !access.allAgents })}
        />
        {agents.map((a) => (
          <GroupedRow
            key={a.id}
            leading={<AgentFace agentId={a.id} size={rowFace(32)} live={false} />}
            label={a.name}
            {...(a.role ? { sub: a.role } : {})}
            toggle={agentOn(access, a.id)}
            disabled={disabled || access.allAgents}
            onPress={() => onChange(toggleAgent(access, a.id))}
          />
        ))}
      </GroupedList>
    </>
  );
}

/** A saved password or key, always hidden: once saved, it never comes back to a screen (ADR 0144 §2). */
export function SavedValue({ label }: { label: string }) {
  const { t } = useTranslation();
  return (
    <GroupedField label={label}>
      <View style={styles.valueRow}>
        <Text
          variant="callout"
          numberOfLines={1}
          style={styles.grow}
          accessibilityLabel={t("mobile.vault.item.hidden")}
        >
          ••••••••••
        </Text>
        <Text variant="footnote" tone="faint">
          {t("mobile.vault.item.saved")}
        </Text>
      </View>
    </GroupedField>
  );
}

const styles = StyleSheet.create({
  // As every form's field (General's name, an address): 12 over and under its words.
  input: { flex: 1, paddingVertical: 12, paddingHorizontal: 0 },
  readOnly: { paddingVertical: 12 },
  mono: { fontFamily: MONO, fontSize: 14 },
  grow: { flex: 1, minWidth: 0 },
  valueRow: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: GROUPED_ROW.minHeight },
});
