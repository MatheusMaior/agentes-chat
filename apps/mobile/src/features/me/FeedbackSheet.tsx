import { newClientId, useApi, useAuthConfig, useMe } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { useMutation } from "@tanstack/react-query";
import Constants from "expo-constants";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { useOrgMaybe } from "@/providers/org";
import { Button, SheetScreen, Text, useTheme, useToast } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { SheetHeader } from "../new/parts";
import { useKeptText } from "../shared/kept-text";
import { goBack } from "../shared/parts";
import { TextArea, type TextLimit } from "../shared/TextArea";
import { FEEDBACK_MAX, feedbackReady, phoneFeedbackFacts } from "./logic";

const LIMIT: TextLimit = { max: FEEDBACK_MAX };

/**
 * Send feedback (ADR 0160) on the phone: the web's form in words alone, by email to whoever reads this server's
 * feedback (the agentes.chat team on its own servers), with what the app knows of the phone. Sent, it thanks and says
 * where an answer comes. Pictures and videos stay the web's.
 */
export function FeedbackSheet() {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const toast = useToast();
  const me = useMe().data;
  const orgId = useOrgMaybe()?.orgId;
  const { scheme } = useTheme();
  const config = useAuthConfig().data;
  const team = config?.cloud === true || config?.feedbackRelay === true;
  const { text, write, forget } = useKeptText("feedback");
  const [sent, setSent] = useState(false);
  // One id per feedback: sent again after a failure, the server sends it once.
  const id = useRef(newClientId());
  const send = useMutation({
    meta: { silent: true },
    mutationFn: () =>
      api.system.sendFeedback({
        id: id.current,
        text: text.trim(),
        ...(orgId ? { orgId } : {}),
        where: "/me",
        app: Platform.OS,
        facts: phoneFeedbackFacts({
          app: Constants.expoConfig?.version ?? "",
          os: `${Platform.OS} ${Platform.Version}`,
          language: i18n.language,
          theme: scheme,
          zone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? "",
        }),
      }),
    onError: (error) => toast({ title: errorText(t, error, i18n.language), icon: "x" }),
    onSuccess: () => {
      id.current = newClientId();
      forget();
      setSent(true);
    },
  });
  const ready = feedbackReady(text, send.isPending);

  if (sent)
    return (
      <SheetScreen fit>
        <SheetHeader title={t("feedback.open")} />
        <View style={styles.sent} accessibilityLiveRegion="polite">
          <Text variant="title3">{t("feedback.thanks")}</Text>
          <Text variant="body" tone="muted">
            {t("feedback.reply", { email: me?.user.email ?? "" })}
          </Text>
        </View>
        <View style={styles.buttons}>
          <Button variant="primary" wide label={t("mobile.common.close")} onPress={() => goBack()} />
          <Button
            variant="ghost"
            wide
            label={t("feedback.another")}
            onPress={() => {
              write("");
              setSent(false);
            }}
          />
        </View>
      </SheetScreen>
    );

  return (
    <SheetScreen fit>
      <SheetHeader title={t("feedback.open")} />
      <View>
        <TextArea
          value={text}
          onChangeText={write}
          placeholder={t("feedback.ask")}
          accessibilityLabel={t("feedback.ask")}
          editable={!send.isPending}
          limit={LIMIT}
          minHeight={132}
        />
        <Text variant="footnote" tone="muted" style={styles.note}>
          {t(team ? "feedback.goesCloud" : "feedback.goesServer")}
        </Text>
      </View>
      <Button
        variant="primary"
        wide
        label={t("feedback.send")}
        loading={send.isPending}
        disabled={!ready}
        onPress={() => send.mutate()}
      />
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  sent: { gap: SPACE[1] },
  buttons: { gap: SPACE[2] },
  // Under the field's words, as far in as they are (the field's own lines under it start there too).
  note: { paddingHorizontal: SPACE[4], paddingTop: SPACE[2] },
});
