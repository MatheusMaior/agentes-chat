import {
  type PluginField,
  type PluginInstall,
  type PluginRecipe,
  type PluginStep,
  useFinishXSignIn,
  useInstallPlugin,
  usePlugin,
  usePluginCatalog,
  useRemovePlugin,
  useRestartPlugin,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import {
  drivenSteps,
  keyOnComputer,
  pairingCode,
  pluginErrorText,
  pluginFieldLabel,
  pluginName,
  pluginWords,
  serviceAccountEmail,
} from "@agenteschat/client/lib/plugins";
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as WebBrowser from "expo-web-browser";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Linking, StyleSheet, TextInput, View } from "react-native";
import { Button, fieldText, Icon, type IconName, Text, useToast } from "@/ui";
import { boldParts } from "../auth/links";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { copyText, errorHaptic, MONO, successHaptic } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";
import { ConnectorIcon } from "./ConnectorIcon";
import { doneFinishing, markFinishing, stateOf } from "./logic";
import { Problem } from "./Problem";
import { deviceStage, pluginMarkOf, X_RETURN_URL, xReturnSearch } from "./plugins";

/**
 * A plugin's install on the phone (ADR 0280), in a sheet over its page or Conectores, as the web's flow: what the
 * person gives first (keys, a key file, a bot's token; WhatsApp's number, since the phone that reads a code is this
 * one) as a form; then the server's steps on the agent's computer as the agent at work with the service's mark and the
 * steps as dashes; and the person's own part where it comes (a code to type in WhatsApp, X's sign-in page, an
 * invitation in Play Console, a code to type on the service's own page). The sheet follows the install as the server
 * moves it on, in place: closing it leaves the install going (Conectores shows it). `installId`: the install it picks
 * up again; none, it starts from the form, or at once for a plugin with nothing to ask (HeyGen). `fromPackage`: Lodi's
 * card of the .agentes package that asked for it (its message), so the install also turns on Run code (ADR 0301).
 */
export function PluginSheet({
  plugin,
  agentId,
  installId = null,
  fromPackage,
}: {
  plugin: PluginRecipe["id"];
  agentId: string;
  installId?: string | null;
  fromPackage?: string;
}) {
  const orgId = useOrgId();
  const catalog = usePluginCatalog(orgId);
  const recipe = catalog.data?.plugins.find((r) => r.id === plugin);
  if (!recipe) return <Spinning />;
  return (
    <Flow
      recipe={recipe}
      agentId={agentId}
      startId={installId}
      fromPackage={fromPackage}
      xCallbackUrl={catalog.data?.xCallbackUrl ?? ""}
    />
  );
}

function Flow({
  recipe,
  agentId,
  startId,
  fromPackage,
  xCallbackUrl,
}: {
  recipe: PluginRecipe;
  agentId: string;
  startId: string | null;
  fromPackage?: string;
  xCallbackUrl: string;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const sheet = useSheet();
  const dir = useDirectory();
  const agentName = dir.anyAgent(agentId)?.name ?? "";
  const g = agentGrammar(agentName);
  const name = pluginName(t, recipe.id);
  const install = useInstallPlugin(orgId);
  const remove = useRemovePlugin(orgId);
  const [installId, setInstallId] = useState<string | null>(startId);
  // Sent from this sheet just now: X's sign-in page opens by itself once it's ready, as on the web.
  const [sent, setSent] = useState(false);
  const read = usePlugin(orgId, installId);
  const row = installId ? (read.data ?? null) : null;
  const send = (input: { values?: Record<string, string>; phone?: string }) =>
    install.mutate(
      { plugin: recipe.id, agentId, ...input, ...(fromPackage ? { fromPackage } : {}) },
      {
        onSuccess: (made) => {
          setInstallId(made.id);
          setSent(true);
        },
        onError: () => errorHaptic(),
      },
    );
  // Nothing to ask first (HeyGen; WhatsApp asks for its number here): it starts on the press that opened this, once
  // per try.
  const asksFirst = recipe.fields.length > 0 || pluginWords(recipe.id) === "whatsapp";
  const [attempt, setAttempt] = useState(0);
  const started = useRef(-1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per try, never again for a new `send`
  useEffect(() => {
    if (asksFirst || installId || started.current === attempt) return;
    started.current = attempt;
    send({});
  }, [attempt, asksFirst, installId]);
  const retry = () => {
    install.reset();
    setInstallId(null);
    setSent(false);
    setAttempt((n) => n + 1);
  };
  const cancel = () => {
    if (row && row.status !== "ready") remove.mutate(row.id);
    sheet.close();
  };
  const done = row?.status === "ready";
  const title = done ? t("plugins.flow.doneTitle", { plugin: name }) : t("plugins.flow.title", { ...g, plugin: name });
  const sentError = install.error ? errorText(t, install.error, i18n.language) : null;
  // Done lands with the system's own success.
  const landed = useRef(false);
  useEffect(() => {
    if (!done || landed.current) return;
    landed.current = true;
    successHaptic();
  }, [done]);

  let body: ReactNode;
  if (!installId && !asksFirst) {
    // On its way to the server, or refused before there was an install.
    body = sentError ? (
      <>
        <Problem key={sentError} text={sentError} />
        <Button variant="primary" wide label={t("plugins.flow.tryAgain")} onPress={retry} />
        <Button variant="secondary" wide label={t("common.cancel")} onPress={sheet.close} />
      </>
    ) : (
      <Waiting recipe={recipe} agentId={agentId} step={drivenSteps(recipe)[0] ?? "program"} />
    );
  } else if (!installId) {
    body = (
      <PluginForm
        recipe={recipe}
        agentName={agentName}
        xCallbackUrl={xCallbackUrl}
        busy={install.isPending}
        error={sentError}
        onSend={send}
      />
    );
  } else if (!row) {
    body = <Waiting recipe={recipe} agentId={agentId} step={drivenSteps(recipe)[0] ?? "program"} />;
  } else if (row.status === "ready") {
    body = <Done recipe={recipe} row={row} agentName={agentName} onClose={sheet.close} />;
  } else if (row.status === "failed" || row.status === "broken") {
    body = <Stopped row={row} onRetry={retry} />;
  } else {
    body = (
      <Underway
        recipe={recipe}
        row={row}
        agentId={agentId}
        agentName={agentName}
        sent={sent}
        onOpened={() => setSent(false)}
        onCancel={cancel}
      />
    );
  }
  return (
    <View style={styles.body}>
      <SheetTitle
        leading={<ConnectorIcon def={pluginMarkOf(recipe)} label={name} size={52} check={done} />}
        title={title}
      />
      {body}
    </View>
  );
}

/** The catalog on its way: the sheet's place held. */
function Spinning() {
  const c = useColors();
  return (
    <View style={styles.spinning}>
      <ActivityIndicator color={c.muted} />
    </View>
  );
}

/** The agent at work, the service's mark on its corner. */
function WorkingFace({ recipe, agentId }: { recipe: PluginRecipe; agentId: string }) {
  const c = useColors();
  return (
    <View style={styles.face} accessible={false}>
      <AgentFace agentId={agentId} size={FACE} mode="think" />
      <View style={[styles.faceMark, { borderColor: c.bg, borderRadius: Math.round(FACE_MARK * 0.3) + 2 }]}>
        <ConnectorIcon def={pluginMarkOf(recipe)} label="" size={FACE_MARK} />
      </View>
    </View>
  );
}

/** The steps as dashes, "Passo 2 de 3 · Instalando no computador" under them. */
function StepBars({ recipe, step }: { recipe: PluginRecipe; step: PluginStep }) {
  const { t } = useTranslation();
  const c = useColors();
  const steps = drivenSteps(recipe);
  const at = Math.max(0, steps.indexOf(step));
  const words = t(`plugins.flow.step.${steps[at] ?? "program"}`);
  const said = t("plugins.flow.stepOf", { n: at + 1, total: steps.length, step: words });
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={said} style={styles.steps}>
      <View style={styles.dashes}>
        {steps.map((s, i) => (
          <View key={s} style={[styles.dash, { backgroundColor: i <= at ? c.ink : c.line2 }]} />
        ))}
      </View>
      <Text variant="footnote" tone="faint" style={styles.bold}>
        {said}
      </Text>
    </View>
  );
}

/** The server at work: the face, the steps under it, and what the person can do meanwhile. */
function Waiting({
  recipe,
  agentId,
  step,
  children,
}: {
  recipe: PluginRecipe;
  agentId: string;
  step: PluginStep;
  children?: ReactNode;
}) {
  return (
    <View style={styles.stack}>
      <WorkingFace recipe={recipe} agentId={agentId} />
      <StepBars recipe={recipe} step={step} />
      {children}
    </View>
  );
}

/** A line under the step's actions: what happens next, by itself. */
function After({ text }: { text: string }) {
  return (
    <Text variant="footnote" tone="faint" style={styles.center}>
      {text}
    </Text>
  );
}

/** Steps to follow, numbered, each with its bold parts (`<b>…</b>`). */
function NumberedSteps({ lines }: { lines: string[] }) {
  return (
    <View style={styles.list}>
      {lines.map((line, i) => (
        <Text key={line} variant="small" tone="muted">
          {`${i + 1}. `}
          <Bolded text={line} />
        </Text>
      ))}
    </View>
  );
}

/** A sentence with its bold parts drawn bold. */
function Bolded({ text }: { text: string }) {
  return (
    <>
      {boldParts(text).map((part, i) =>
        part.bold ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed sentence, in order
          <Text key={i} variant="small" style={styles.bold}>
            {part.text}
          </Text>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

/** An install under way: the server's steps, or the person's part where it has come. */
function Underway({
  recipe,
  row,
  agentId,
  agentName,
  sent,
  onOpened,
  onCancel,
}: {
  recipe: PluginRecipe;
  row: PluginInstall;
  agentId: string;
  agentName: string;
  sent: boolean;
  onOpened: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const step = row.step ?? "program";
  const waiting = row.status === "waiting";
  if (waiting && step === "scan") return <PhoneCode row={row} onCancel={onCancel} />;
  if (waiting && step === "signIn")
    return <SignIn recipe={recipe} row={row} agentId={agentId} sent={sent} onOpened={onOpened} onCancel={onCancel} />;
  if (waiting && step === "ask")
    return <Invite recipe={recipe} row={row} agentId={agentId} agentName={agentName} onCancel={onCancel} />;
  if (waiting && step === "device")
    return <DeviceSignIn recipe={recipe} row={row} agentId={agentId} agentName={agentName} onCancel={onCancel} />;
  // A code comes after the program: where to type it shows already, to open WhatsApp meanwhile.
  const beforeCode = recipe.steps.includes("scan") && step === "program";
  const linked = step === "scan" && row.detail.linked === true;
  return (
    <>
      <Waiting recipe={recipe} agentId={agentId} step={linked ? "check" : step}>
        {linked ? (
          <Text variant="small" tone="muted" style={styles.center}>
            {t("plugins.whatsappFlow.linked")}
          </Text>
        ) : null}
        {beforeCode ? (
          <View style={styles.list}>
            <Text variant="small" tone="muted">
              {t("plugins.whatsappFlow.meanwhile")}
            </Text>
            <NumberedSteps lines={[t("plugins.whatsappFlow.codeStep1")]} />
          </View>
        ) : null}
      </Waiting>
      <Button variant="secondary" wide label={t("common.cancel")} onPress={onCancel} />
      <After text={beforeCode ? t("plugins.flow.codeSoon") : t("plugins.flow.goesOn")} />
    </>
  );
}

/**
 * WhatsApp on the phone: the code to type in WhatsApp (this phone is the one that would read a code on a screen),
 * copied in one tap (Copy); a new one once it runs out. Started elsewhere with a code to scan, it asks for the number
 * first.
 */
function PhoneCode({ row, onCancel }: { row: PluginInstall; onCancel: () => void }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const restart = useRestartPlugin(orgId);
  const error = restart.error ? errorText(t, restart.error, i18n.language) : null;
  const phone = typeof row.detail.phone === "string" ? row.detail.phone : null;
  const again = (withPhone: string | null) =>
    restart.mutate({ id: row.id, ...(withPhone ? { phone: withPhone } : {}) }, { onError: () => errorHaptic() });
  if (row.detail.expired) {
    return (
      <>
        <Text variant="body">{t("plugins.whatsappFlow.expired")}</Text>
        <Button
          variant="primary"
          wide
          label={t("plugins.whatsappFlow.newCode")}
          loading={restart.isPending}
          onPress={() => again(phone)}
        />
        <Button variant="text" size="sm" label={t("common.cancel")} onPress={onCancel} />
        {error ? <Problem key={error} text={error} /> : null}
      </>
    );
  }
  if (!phone) {
    return (
      <>
        <PhoneForm busy={restart.isPending} error={error} onSend={again} />
        <Button variant="text" size="sm" label={t("common.cancel")} onPress={onCancel} />
      </>
    );
  }
  const code = pairingCode(row.detail.code);
  if (!code) {
    return (
      <>
        <View style={styles.line} accessibilityRole="progressbar">
          <ActivityIndicator size="small" />
          <Text variant="small" tone="muted">
            {t("plugins.flow.step.scan")}
          </Text>
        </View>
        <Button variant="secondary" wide label={t("common.cancel")} onPress={onCancel} />
      </>
    );
  }
  return (
    <>
      <CodeShown code={code} label={t("plugins.whatsappFlow.codeLabel")} />
      <NumberedSteps lines={[t("plugins.whatsappFlow.codeStep1"), t("plugins.whatsappFlow.codeStep2")]} />
      <Button variant="secondary" wide label={t("common.cancel")} onPress={onCancel} />
      <After text={t("plugins.flow.whenAccepted")} />
    </>
  );
}

/** WhatsApp's number, to make the code to type there. */
function PhoneForm({ busy, error, onSend }: { busy: boolean; error: string | null; onSend: (phone: string) => void }) {
  const { t } = useTranslation();
  const [phone, setPhone] = useState("");
  const send = () => {
    if (phone.trim() && !busy) onSend(phone.trim());
  };
  return (
    <>
      <Text variant="small" tone="muted">
        {t("plugins.whatsappFlow.phoneText")}
      </Text>
      <Field label={t("plugins.whatsappFlow.phoneLabel")}>
        <Input
          value={phone}
          onChangeText={setPhone}
          placeholder={t("plugins.whatsappFlow.phonePlaceholder")}
          keyboardType="phone-pad"
          textContentType="telephoneNumber"
          autoComplete="tel"
          label={t("plugins.whatsappFlow.phoneLabel")}
          onSubmit={send}
        />
      </Field>
      <Button
        variant="primary"
        wide
        label={t("plugins.whatsappFlow.makeCode")}
        loading={busy}
        disabled={!phone.trim()}
        onPress={send}
      />
      {error ? <Problem key={error} text={error} /> : null}
    </>
  );
}

/**
 * A code to type, in two halves as it's read (WhatsApp's boxes, HeyGen's page), and Copy. `copy`: the code as its
 * service wrote it, when that isn't the code shown (HeyGen's, with its dash).
 */
function CodeShown({ code, label, copy = code }: { code: string; label: string; copy?: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const toast = useToast();
  return (
    <View style={[styles.code, { borderColor: c.line, backgroundColor: c.raised }]}>
      <Text
        variant="title"
        style={styles.codeText}
        accessibilityLabel={`${label}: ${code.split("").join(" ")}`}
        selectable
      >
        {`${code.slice(0, 4)} – ${code.slice(4)}`}
      </Text>
      <Button
        variant="secondary"
        size="sm"
        label={t("common.copy")}
        onPress={() =>
          void copyText(copy, { sensitive: true, confirm: () => toast({ title: t("common.copied"), icon: "copy" }) })
        }
      />
    </View>
  );
}

/**
 * X's sign-in page, in the system's sign-in browser: it opens by itself when the person just sent the keys from this
 * sheet, and stays a button for whoever comes back to it; a new one once it runs out. X's return comes back to the app
 * (the server knows the app opened it), which finishes it with its own session.
 */
function SignIn({
  recipe,
  row,
  agentId,
  sent,
  onOpened,
  onCancel,
}: {
  recipe: PluginRecipe;
  row: PluginInstall;
  agentId: string;
  sent: boolean;
  onOpened: () => void;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const restart = useRestartPlugin(orgId);
  const finish = useFinishXSignIn(orgId);
  const [open, setOpen] = useState(false);
  const url = row.detail.url;
  const signIn = async () => {
    if (!url || open) return;
    setOpen(true);
    // The link route leaves a sign-in this sheet finishes alone (Android also opens the app with it).
    const state = stateOf(url);
    if (state) markFinishing(state);
    try {
      const result = await WebBrowser.openAuthSessionAsync(url, X_RETURN_URL);
      const search = result.type === "success" ? xReturnSearch(result.url) : null;
      if (search) finish.mutate(search, { onError: () => errorHaptic() });
    } finally {
      if (state) doneFinishing(state);
      setOpen(false);
    }
  };
  const openNow = useRef(signIn);
  openNow.current = signIn;
  useEffect(() => {
    if (!sent || !url || row.detail.expired) return;
    onOpened();
    void openNow.current();
  }, [sent, url, row.detail.expired, onOpened]);
  const failed = restart.error ?? finish.error;
  const error = failed ? errorText(t, failed, i18n.language) : null;
  if (row.detail.expired) {
    return (
      <>
        <Text variant="body">{t("plugins.xFlow.expired")}</Text>
        <Button
          variant="primary"
          wide
          label={t("plugins.xFlow.again")}
          loading={restart.isPending}
          onPress={() => restart.mutate({ id: row.id }, { onError: () => errorHaptic() })}
        />
        <Button variant="text" size="sm" label={t("common.cancel")} onPress={onCancel} />
        {error ? <Problem key={error} text={error} /> : null}
      </>
    );
  }
  if (!url) {
    return (
      <>
        <Waiting recipe={recipe} agentId={agentId} step="signIn" />
        <Button variant="secondary" wide label={t("common.cancel")} onPress={onCancel} />
        <After text={t("plugins.flow.goesOn")} />
      </>
    );
  }
  return (
    <>
      <Text variant="small" tone="muted">
        {t("plugins.xFlow.signInText")}
      </Text>
      <Button
        variant="primary"
        wide
        label={t("plugins.xFlow.continue")}
        loading={open || finish.isPending}
        onPress={() => void signIn()}
      />
      <Button variant="text" size="sm" label={t("common.cancel")} onPress={onCancel} />
      <After text={t("plugins.flow.whenAllowed")} />
      {error ? <Problem key={error} text={error} /> : null}
    </>
  );
}

/** Google Play's invitation: the address to invite in Play Console, checked by itself until access comes. */
function Invite({
  recipe,
  row,
  agentId,
  agentName,
  onCancel,
}: {
  recipe: PluginRecipe;
  row: PluginInstall;
  agentId: string;
  agentName: string;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const g = agentGrammar(agentName);
  const api = row.detail.need === "api";
  const apiLink = row.detail.apiLink;
  return (
    <>
      {api ? (
        <>
          <Text variant="small" tone="muted">
            {t("plugins.playFlow.apiText")}
          </Text>
          {apiLink ? (
            <Button
              variant="secondary"
              wide
              label={t("plugins.playFlow.openApi")}
              onPress={() => void WebBrowser.openBrowserAsync(apiLink)}
            />
          ) : null}
        </>
      ) : row.detail.email ? (
        <InviteLine email={row.detail.email} agentName={agentName} />
      ) : null}
      <View style={styles.line} accessibilityRole="progressbar">
        <AgentFace agentId={agentId} size={20} mode="think" />
        <Text variant="small" tone="muted" style={styles.grow}>
          {t(api ? "plugins.playFlow.waitingApi" : "plugins.playFlow.waiting", g)}
        </Text>
      </View>
      <LockLine recipe={recipe} agentName={agentName} />
      <Button variant="secondary" wide label={t("common.cancel")} onPress={onCancel} />
      <After text={t(api ? "plugins.flow.whenApiOn" : "plugins.flow.whenInvited")} />
    </>
  );
}

/**
 * A sign-in with a code typed on the service's own page (HeyGen's), as the web's: its program on the agent's computer
 * asks for the code and waits, and the person opens the page, signs in to the account the agent will use and types the
 * code there. The page covers the app, so opening it copies the code too, to paste there. Until the code comes, the
 * agent at work; once it runs out, a new one.
 */
function DeviceSignIn({
  recipe,
  row,
  agentId,
  agentName,
  onCancel,
}: {
  recipe: PluginRecipe;
  row: PluginInstall;
  agentId: string;
  agentName: string;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const restart = useRestartPlugin(orgId);
  const error = restart.error ? errorText(t, restart.error, i18n.language) : null;
  const plugin = pluginName(t, recipe.id);
  const stage = deviceStage(row.detail);
  if (stage === "expired") {
    return (
      <>
        <Text variant="body">{t("plugins.deviceFlow.expired")}</Text>
        <Button
          variant="primary"
          wide
          label={t("plugins.deviceFlow.newCode")}
          loading={restart.isPending}
          onPress={() => restart.mutate({ id: row.id }, { onError: () => errorHaptic() })}
        />
        <Button variant="text" size="sm" label={t("common.cancel")} onPress={onCancel} />
        {error ? <Problem key={error} text={error} /> : null}
      </>
    );
  }
  if (stage === "waiting") {
    return (
      <>
        <Waiting recipe={recipe} agentId={agentId} step="device" />
        <Button variant="secondary" wide label={t("common.cancel")} onPress={onCancel} />
        <After text={t("plugins.flow.codeSoon")} />
      </>
    );
  }
  const written = row.detail.code ?? "";
  const url = row.detail.url;
  return (
    <>
      <Text variant="small" tone="muted">
        {t("plugins.deviceFlow.text", { ...agentGrammar(agentName), plugin })}
      </Text>
      <CodeShown code={pairingCode(written)} copy={written} label={t("plugins.deviceFlow.code", { plugin })} />
      {url ? (
        <Button
          variant="primary"
          wide
          label={t("plugins.deviceFlow.open", { plugin })}
          onPress={() => {
            void copyText(written, { sensitive: true });
            void WebBrowser.openBrowserAsync(url);
          }}
        />
      ) : null}
      <Button variant="secondary" wide label={t("common.cancel")} onPress={onCancel} />
      <After text={t("plugins.flow.whenTyped")} />
    </>
  );
}

/** The address to invite, to copy, and where Play Console takes it. */
function InviteLine({ email, agentName }: { email: string; agentName: string }) {
  const { t } = useTranslation();
  const g = agentGrammar(agentName);
  return (
    <Field label={t("plugins.playFlow.invite")}>
      <CopyLine value={email} />
      <Text variant="footnote" tone="faint">
        <Bolded text={t("plugins.playFlow.inviteHow", g)} />
      </Text>
    </Field>
  );
}

/** A value to copy as it is (an address, a link): whole, on its line, Copy beside it. */
function CopyLine({ value }: { value: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const toast = useToast();
  return (
    <View style={[styles.copy, { borderColor: c.line, backgroundColor: c.raised }]}>
      <Text variant="small" numberOfLines={1} ellipsizeMode="middle" selectable style={styles.grow}>
        {value}
      </Text>
      <Button
        variant="secondary"
        size="sm"
        label={t("common.copy")}
        onPress={() => void copyText(value, { confirm: () => toast({ title: t("common.copied"), icon: "copy" }) })}
      />
    </View>
  );
}

/** Where the person's key goes: the Vault, and the computer only where the program needs it there. */
function LockLine({ recipe, agentName }: { recipe: PluginRecipe; agentName: string }) {
  const { t } = useTranslation();
  const c = useColors();
  return (
    <View style={styles.line}>
      <Icon name="lock" size={15} color={c.faint} />
      <Text variant="footnote" tone="faint" style={styles.grow}>
        {keyOnComputer(recipe) ? t("plugins.flow.lockComputer", agentGrammar(agentName)) : t("plugins.flow.lockVault")}
      </Text>
    </View>
  );
}

/** A key file as the form holds it: its text goes to the server as it is. */
interface KeyFile {
  name: string;
  text: string;
}

/**
 * What the person gives first, by the recipe's fields: X's app keys (with the address its app must allow), a bot's
 * token, Apple's key and its ids, Google's service account (with the address to invite as soon as it's read);
 * WhatsApp's number, for the code to type there.
 */
function PluginForm({
  recipe,
  agentName,
  xCallbackUrl,
  busy,
  error,
  onSend,
}: {
  recipe: PluginRecipe;
  agentName: string;
  xCallbackUrl: string;
  busy: boolean;
  error: string | null;
  onSend: (input: { values?: Record<string, string>; phone?: string }) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, KeyFile | null>>({});
  const [fileError, setFileError] = useState<string | null>(null);
  const words = pluginWords(recipe.id);
  if (words === "whatsapp") return <PhoneForm busy={busy} error={error} onSend={(phone) => onSend({ phone })} />;
  const fieldValue = (f: PluginField) => (f.kind === "file" ? (files[f.id]?.text ?? "") : (text[f.id] ?? "").trim());
  const ready = recipe.fields.every((f) => fieldValue(f) !== "");
  const account = files.serviceAccount ? serviceAccountEmail(files.serviceAccount.text) : null;
  const submit = () => {
    if (!ready || busy) return;
    onSend({ values: Object.fromEntries(recipe.fields.map((f) => [f.id, fieldValue(f)])) });
  };
  return (
    <>
      {words === "xApi" ? (
        <>
          <Text variant="small" tone="muted">
            {t("plugins.xFlow.text")}
          </Text>
          <Field label={t("plugins.xFlow.callback")}>
            <CopyLine value={xCallbackUrl} />
          </Field>
        </>
      ) : null}
      {words === "telegram" ? (
        <>
          <Text variant="small" tone="muted">
            {t("plugins.telegramFlow.text")}
          </Text>
          <NumberedSteps
            lines={[t("plugins.telegramFlow.step1"), t("plugins.telegramFlow.step2"), t("plugins.telegramFlow.step3")]}
          />
          <Button
            variant="secondary"
            wide
            label={t("plugins.telegramFlow.open")}
            onPress={() => void Linking.openURL("https://t.me/BotFather")}
          />
        </>
      ) : null}
      {words === "appStoreConnect" ? (
        <Text variant="small" tone="muted">
          <Bolded text={t("plugins.ascFlow.text")} />
        </Text>
      ) : null}
      {words === "googlePlay" ? (
        <Text variant="small" tone="muted">
          {t("plugins.playFlow.text")}
        </Text>
      ) : null}
      {recipe.fields.map((f) =>
        f.kind === "file" ? (
          <KeyFileField
            key={f.id}
            field={f}
            label={pluginFieldLabel(t, recipe.id, f)}
            file={files[f.id] ?? null}
            onPick={(file) => {
              setFileError(null);
              setFiles((all) => ({ ...all, [f.id]: file }));
            }}
            onRefuse={(why) => {
              errorHaptic();
              setFileError(why);
            }}
          />
        ) : (
          <Field key={f.id} label={pluginFieldLabel(t, recipe.id, f)}>
            <Input
              value={text[f.id] ?? ""}
              onChangeText={(v) => setText((all) => ({ ...all, [f.id]: v }))}
              secret={f.kind === "secret"}
              label={pluginFieldLabel(t, recipe.id, f)}
            />
          </Field>
        ),
      )}
      {account ? <InviteLine email={account} agentName={agentName} /> : null}
      <LockLine recipe={recipe} agentName={agentName} />
      <Button
        variant="primary"
        wide
        label={
          words === "xApi"
            ? t("plugins.xFlow.continue")
            : words === "googlePlay"
              ? t("plugins.flow.continue")
              : t("plugins.flow.connect")
        }
        loading={busy}
        disabled={!ready}
        onPress={submit}
      />
      {fileError ? <Problem key={fileError} text={fileError} /> : null}
      {error ? <Problem key={error} text={error} /> : null}
    </>
  );
}

/** A label over what it names, as the connect screen's fields. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={styles.field}>
      <Text variant="footnote" tone="faint">
        {label}
      </Text>
      {children}
    </View>
  );
}

/** One line to type in, as the connect screen's; a secret one is hidden and takes a paste in one tap. */
function Input({
  value,
  onChangeText,
  label,
  secret = false,
  placeholder,
  keyboardType,
  textContentType,
  autoComplete,
  onSubmit,
}: {
  value: string;
  onChangeText: (v: string) => void;
  label: string;
  secret?: boolean;
  placeholder?: string;
  keyboardType?: "phone-pad";
  textContentType?: "telephoneNumber";
  autoComplete?: "tel";
  onSubmit?: () => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const input = (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      secureTextEntry={secret}
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      placeholder={placeholder}
      placeholderTextColor={c.faint}
      {...(keyboardType ? { keyboardType } : {})}
      {...(textContentType ? { textContentType } : {})}
      {...(autoComplete ? { autoComplete } : {})}
      {...(onSubmit ? { onSubmitEditing: onSubmit, returnKeyType: "go" as const } : {})}
      accessibilityLabel={label}
      style={[styles.input, { backgroundColor: c.raised, color: c.ink, borderColor: c.line }, secret && styles.grow]}
    />
  );
  if (!secret) return input;
  return (
    <View style={styles.row}>
      {input}
      <Button
        variant="secondary"
        size="sm"
        label={t("mobile.connectors.paste")}
        onPress={() => void Clipboard.getStringAsync().then((v) => onChangeText(v.trim()))}
      />
    </View>
  );
}

/** A key file: "Choose file", then its name with "Change". Read as text on the phone, never uploaded as a file. */
function KeyFileField({
  field,
  label,
  file,
  onPick,
  onRefuse,
}: {
  field: PluginField;
  label: string;
  file: KeyFile | null;
  onPick: (file: KeyFile) => void;
  onRefuse: (why: string) => void;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const pick = async () => {
    const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
    const picked = res.canceled ? null : res.assets[0];
    if (!picked) return;
    if (field.maxBytes && (picked.size ?? 0) > field.maxBytes) return onRefuse(t("plugins.error.file_too_large"));
    try {
      onPick({ name: picked.name, text: await new File(picked.uri).text() });
    } catch {
      onRefuse(t("plugins.error.file_wrong"));
    }
  };
  return (
    <Field label={label}>
      {file ? (
        <View style={[styles.copy, { borderColor: c.line, backgroundColor: c.raised }]}>
          <Icon name="file" size={16} color={c.muted} />
          <Text variant="small" numberOfLines={1} ellipsizeMode="middle" style={styles.grow}>
            {file.name}
          </Text>
          <Button variant="secondary" size="sm" label={t("plugins.flow.changeFile")} onPress={() => void pick()} />
        </View>
      ) : (
        <Button variant="secondary" wide label={t("plugins.flow.chooseFile")} onPress={() => void pick()} />
      )}
    </Field>
  );
}

/** Stopped: why, in the person's words, what the program said under it, and "Try again". */
function Stopped({ row, onRetry }: { row: PluginInstall; onRetry: () => void }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const [said, setSaid] = useState(false);
  return (
    <>
      <Problem text={pluginErrorText(t, (key) => i18n.exists(key), row)} />
      {row.detail.said ? (
        <>
          <Button variant="text" size="sm" label={t("plugins.flow.said")} onPress={() => setSaid((v) => !v)} />
          {said ? (
            <Text variant="footnote" tone="muted" selectable style={[styles.said, { backgroundColor: c.sunken }]}>
              {row.detail.said}
            </Text>
          ) : null}
        </>
      ) : null}
      <Button variant="primary" wide label={t("plugins.flow.tryAgain")} onPress={onRetry} />
    </>
  );
}

/** Done: what the agent does with it now, as who; a bot's link to share. */
function Done({
  recipe,
  row,
  agentName,
  onClose,
}: {
  recipe: PluginRecipe;
  row: PluginInstall;
  agentName: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const words = pluginWords(recipe.id);
  const account = row.account ?? pluginName(t, recipe.id);
  const link = row.detail.link;
  return (
    <>
      <Text variant="body">{t(`plugins.${words}.done`, { ...agentGrammar(agentName), account })}</Text>
      {link ? (
        <Field label={t("plugins.telegramFlow.link")}>
          <CopyLine value={link} />
        </Field>
      ) : null}
      <Button variant="primary" wide label={t("plugins.flow.done")} onPress={onClose} />
    </>
  );
}

/** The agent's face while it works, and the service's mark on its corner. */
const FACE = 88;
const FACE_MARK = 34;

const ICONS: Record<"paid" | "unofficial", IconName> = { paid: "wallet", unofficial: "info" };

/** The notice's icon, by what it says (the person's account pays, or it isn't the service's own app). */
export const noticeIcon = (notice: "paid" | "unofficial") => ICONS[notice];

const styles = StyleSheet.create({
  body: { gap: 16 },
  stack: { gap: 16, alignItems: "stretch" },
  spinning: { minHeight: 160, alignItems: "center", justifyContent: "center" },
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  center: { textAlign: "center" },
  face: { alignSelf: "center", width: FACE, height: FACE, marginVertical: 8 },
  faceMark: { position: "absolute", right: -8, bottom: -8, borderWidth: 2 },
  steps: { gap: 8 },
  dashes: { flexDirection: "row", gap: 4 },
  dash: { flex: 1, height: 3, borderRadius: 999 },
  list: { gap: 4 },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  field: { gap: 4 },
  input: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 12,
    ...fieldText("body"),
  },
  copy: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 12,
    paddingRight: 4,
    paddingVertical: 4,
  },
  code: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 12,
  },
  codeText: { fontFamily: MONO, letterSpacing: 2 },
  said: { fontFamily: MONO, padding: 12, borderRadius: 10, overflow: "hidden" },
});
