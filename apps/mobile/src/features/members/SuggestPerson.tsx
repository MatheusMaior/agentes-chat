import { useAuthConfig, usePeople, useRoles, useSuggestPerson } from "@agenteschat/client";
import { errorCode, knownErrorText } from "@agenteschat/client/lib/errors";
import { namesText } from "@agenteschat/client/lib/format";
import { JOIN_NOTE_MAX, sendsEmail } from "@agenteschat/client/lib/join-requests";
import { isEmail } from "@agenteschat/client/lib/text";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, type TextInputInstance, View } from "react-native";
import { useOrg } from "@/providers/org";
import { fieldText, GROUPED_ROW, GroupedFooter, GroupedHeader, GroupedList, Text, useToast } from "@/ui";
import { Page } from "../me/parts";
import { useUnsavedGuard } from "../settings/parts";
import { useColors } from "../shared/hooks";
import { goBack, successHaptic } from "../shared/parts";
import { overLimit, TextArea } from "../shared/TextArea";
import { invitersOf, suggestRefusal } from "./logic";

const NOTE_LIMIT = { max: JOIN_NOTE_MAX };
/**
 * Sugerir pessoa, for a member who may not invite (ADR 0090 §7): an address and, if they like, who it is, which reach
 * the people who invite as a request. "Mandar" in the bar; refusals said under the address, in our words.
 */
export function SuggestPersonScreen() {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const c = useColors();
  const toast = useToast();
  const people = usePeople(orgId).data ?? [];
  const roles = useRoles(orgId).data?.roles ?? [];
  const suggest = useSuggestPerson(orgId);
  // Where no email goes out, whoever approves hands the person the link instead.
  const emails = sendsEmail(useAuthConfig().data);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const leave = useUnsavedGuard(email.trim() !== "" || note.trim() !== "");
  const noteField = useRef<TextInputInstance | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (overLimit(note, NOTE_LIMIT)) return;
    const address = email.trim().toLowerCase();
    if (!isEmail(address)) return setError(t("members.suggest.refused.invalid"));
    setError(null);
    try {
      await suggest.mutateAsync({ email: address, ...(note.trim() ? { note: note.trim() } : {}) });
      const inviters = invitersOf(people, roles);
      successHaptic();
      toast({
        title: inviters.length
          ? t("members.suggest.sent", { count: inviters.length, names: namesText(t, inviters, 2) })
          : t("members.suggest.sentNoNames"),
      });
      leave();
      goBack();
    } catch (e) {
      const refusal = suggestRefusal(errorCode(e));
      setError(
        refusal
          ? t(`members.suggest.refused.${refusal}`, { email: address, org: org?.name ?? "" })
          : (knownErrorText(t, e, i18n.language) ?? t("mobile.app.failed")),
      );
    }
  };

  return (
    <Page
      title={t("members.suggest.button")}
      action={{
        label: t("mobile.invitePeople.send"),
        disabled: suggest.isPending || !email.trim() || overLimit(note, NOTE_LIMIT),
        onPress: () => void submit(),
      }}
      locked={suggest.isPending}
    >
      <GroupedHeader>{t("members.suggest.email")}</GroupedHeader>
      <GroupedList>
        <View style={styles.field}>
          <TextInput
            value={email}
            onChangeText={(next) => {
              setEmail(next);
              setError(null);
            }}
            placeholder={t("members.emailsPlaceholder")}
            placeholderTextColor={c.faint}
            keyboardType="email-address"
            textContentType="emailAddress"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            spellCheck={false}
            // Next goes on to who it is, the keyboard staying up between the two.
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => noteField.current?.focus()}
            accessibilityLabel={t("members.suggest.email")}
            style={[fieldText("callout"), styles.input, { color: c.ink }]}
          />
        </View>
      </GroupedList>
      {/* Under the address, as the forms' footers: in red, read out as it comes. */}
      {error ? (
        <GroupedFooter>
          <Text variant="footnote" tone="danger" accessibilityLiveRegion="polite">
            {error}
          </Text>
        </GroupedFooter>
      ) : null}
      <GroupedHeader>
        {t("common.joinSentences", { a: t("members.suggest.who"), b: t("members.dialog.optional") })}
      </GroupedHeader>
      <TextArea
        ref={noteField}
        value={note}
        onChangeText={setNote}
        placeholder={t("members.suggest.whoPlaceholder")}
        accessibilityLabel={t("members.suggest.who")}
        limit={NOTE_LIMIT}
      />
      <GroupedFooter>{t(emails ? "members.suggest.dialogText" : "members.suggest.dialogTextNoEmail")}</GroupedFooter>
    </Page>
  );
}

const styles = StyleSheet.create({
  field: { minHeight: GROUPED_ROW.minHeight, paddingHorizontal: GROUPED_ROW.padX, justifyContent: "center" },
  input: { paddingVertical: GROUPED_ROW.tallPadY, paddingHorizontal: 0 },
});
