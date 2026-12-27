import { checkServer, normalizeServer, serverHost } from "@agenteschat/client/lib/server";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { API_URL } from "@/config";
import { Quiet } from "@/features/auth/sign-in-parts";
import { addressProblem, connectToServer, problemText } from "@/features/server";
import { ALLOW_HTTP, serverUrl } from "@/lib/server";
import { AuthField } from "@/ui/auth/AuthField";
import { AuthLink } from "@/ui/auth/AuthLink";
import { AuthScaffold, CENTER } from "@/ui/auth/AuthScaffold";
import { Button } from "@/ui/Button";
import { haptics } from "@/ui/haptics";
import { Locked } from "@/ui/Locked";
import { router } from "@/ui/navigation";
import { Text } from "@/ui/Text";
import { useToast } from "@/ui/Toast";

/**
 * "Onde fica o seu agentes.chat?": the team's own server (self-hosted, usually on Tailscale), by address (the URL
 * keyboard once the field is tapped, never on its own as the screen opens, its return key as the action), or by the
 * QR code the web app shows. The server is checked before anything changes. `onDone` leaves it once the server changed
 * (back to the sign-in under it, or closing the window it was opened in). Pushed, the system's back leaves it; opened
 * over the waiting splash, where nothing can be pushed, it is a window of its own: no camera (`scan` off), and Cancel
 * closes it (`onCancel`).
 */
export function ServerAddress({
  onDone,
  onCancel,
  scan = true,
}: {
  onDone: () => void;
  onCancel?: () => void;
  scan?: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const custom = serverUrl() !== API_URL;
  const [address, setAddress] = useState(custom ? serverHost(serverUrl()) : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const switchTo = async (server: string) => {
    setBusy(true);
    await connectToServer({ server });
    toast({ title: t("mobile.auth.server.now", { host: serverHost(server) }) });
    onDone();
  };

  const submit = async () => {
    if (busy || !address.trim()) return;
    const server = normalizeServer(address, { allowHttp: ALLOW_HTTP });
    if (!server) {
      const refused = addressProblem(address);
      return setError(t(refused.text, { host: refused.host }));
    }
    setBusy(true);
    setError(null);
    const check = await checkServer(server);
    if (check.ok) return switchTo(check.server);
    haptics.warning();
    const host = serverHost(check.server);
    setError(t(problemText(check.problem, check.server, true), { host }));
    setBusy(false);
  };

  return (
    <AuthScaffold
      title={t("mobile.auth.server.title")}
      subtitle={t("mobile.auth.server.subtitle")}
      agentMode={busy ? "run" : "idle"}
      footer={
        custom && !busy ? (
          <AuthLink
            label={t("mobile.auth.server.backTo", { host: serverHost(API_URL) })}
            onPress={() => void switchTo(API_URL)}
          />
        ) : null
      }
    >
      <Locked when={busy} keepKeyboard>
        <AuthField
          value={address}
          onChangeText={(value) => {
            setAddress(value);
            setError(null);
          }}
          placeholder={t("mobile.auth.server.placeholder")}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          textContentType="URL"
          // The keyboard's blue key says "ir"; gray until an address is typed.
          returnKeyType="go"
          enablesReturnKeyAutomatically
          onSubmitEditing={() => void submit()}
          accessibilityLabel={t("mobile.auth.server.label")}
        />
      </Locked>
      {error ? (
        <Text tone="danger" variant="small" style={CENTER}>
          {error}
        </Text>
      ) : null}
      {/* The two buttons 8 apart, as the kit's plated buttons are; the form's 16 is above them. */}
      <View style={{ gap: 8 }}>
        <Button
          variant="primary"
          wide
          label={busy ? t("mobile.auth.server.checking") : t("mobile.auth.server.use")}
          loading={busy}
          disabled={!address.trim()}
          onPress={() => void submit()}
        />
        {scan ? (
          <Button
            variant="secondary"
            wide
            label={t("mobile.auth.server.scan")}
            disabled={busy}
            onPress={() => router.push("/scan")}
          />
        ) : null}
      </View>
      {onCancel && !busy ? <Quiet label={t("mobile.common.cancel")} onPress={onCancel} /> : null}
    </AuthScaffold>
  );
}
