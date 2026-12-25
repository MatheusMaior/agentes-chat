import { ApiError, keys, useApi } from "@agenteschat/client";
import { formatTimeLeft } from "@agenteschat/client/lib/actions";
import { deviceSignInLimitText } from "@agenteschat/client/lib/errors";
import { isLoopback, serverHost, signInLink } from "@agenteschat/client/lib/server";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Share, StyleSheet, View } from "react-native";
import { Button, fonts, GroupedFooter, Text } from "@/ui";
import { useNow } from "../shared/hooks";
import { Page } from "./parts";

/** A new code this long before the one on screen expires, so typing never meets an expired one. */
const RENEW_BEFORE_MS = 20_000;

/**
 * "Sign in on a computer" (Conta): the one-time sign-in of the web's Open on another device › Computer, made with
 * this phone's session. The code to type at "Have a code?" on the server's sign-in page, and Share for its link.
 * Each works once for a few minutes, and a new one takes its place while the page shows.
 */
export function ComputerSignInPage() {
  const { t } = useTranslation();
  const api = useApi();
  const code = useQuery({
    queryKey: [...keys.phoneSignIn, "computer"],
    // When it runs out by the phone's clock, counted from its arrival: the server's clock may differ.
    queryFn: async () => {
      const minted = await api.account.phoneSignIn();
      return { ...minted, endsAt: Date.now() + minted.expiresIn * 1000 };
    },
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    refetchInterval: (q) =>
      q.state.data && !q.state.error ? Math.max(1000, q.state.data.endsAt - RENEW_BEFORE_MS - Date.now()) : false,
  });
  const now = useNow(1000);
  const data = code.data;
  const localOnly =
    (code.error instanceof ApiError && code.error.code === "phone.local_only") ||
    (data !== undefined && isLoopback(data.server));
  // Past the hourly cap a retry fails the same way: when a new one can be made, and no button.
  const limited = deviceSignInLimitText(t, code.error);

  return (
    <Page title={t("mobile.me.computerSignIn.title")}>
      {localOnly ? (
        <GroupedFooter>
          {t("common.joinSentences", { a: t("openOnPhone.localOnlyComputer"), b: t("openOnPhone.localOnlyHow") })}
        </GroupedFooter>
      ) : code.isError ? (
        <View style={styles.box}>
          <Text variant="callout" tone="danger" accessibilityLiveRegion="polite">
            {limited ?? t("openOnPhone.failed")}
          </Text>
          {!limited && (
            <Button variant="secondary" centered label={t("common.retry")} onPress={() => void code.refetch()} />
          )}
        </View>
      ) : !data ? (
        <View style={styles.box}>
          <Text variant="callout" tone="faint">
            {t("openOnPhone.making")}
          </Text>
        </View>
      ) : (
        <View style={styles.box}>
          {data.code ? (
            <Text variant="title2" selectable style={styles.code} accessibilityLabel={data.code.split("").join(" ")}>
              {data.code}
            </Text>
          ) : null}
          <Text variant="footnote" tone="faint">
            {t("openOnPhone.validFor", { time: formatTimeLeft(Math.max(0, data.endsAt - now)) })}
          </Text>
          <View style={styles.steps}>
            <Text variant="callout">
              {`1. ${t("mobile.me.computerSignIn.stepOpen", { server: serverHost(data.server) })}`}
            </Text>
            <Text variant="callout">
              {`2. ${
                data.code
                  ? t("mobile.me.computerSignIn.stepCode", { ask: t("auth.code.ask") })
                  : t("mobile.me.computerSignIn.stepLink")
              }`}
            </Text>
          </View>
          <Button
            variant="primary"
            wide
            label={t("mobile.me.computerSignIn.share")}
            onPress={() => void Share.share({ message: signInLink(data.server, data.token) }).catch(() => undefined)}
          />
          <Text variant="footnote" tone="faint">
            {t("openOnPhone.privateComputer")}
          </Text>
        </View>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: "center", gap: 16, paddingHorizontal: 16, paddingTop: 24 },
  code: { fontFamily: fonts.mono, letterSpacing: 3 },
  steps: { alignSelf: "stretch", gap: 8 },
});
