import {
  type SecretRequest,
  type SecretToVaultInput,
  useApi,
  useSavedForSecret,
  useSaveSecretToVault,
} from "@agenteschat/client";
import { formatTime } from "@agenteschat/client/lib/format";
import { secretAad } from "@agenteschat/client/lib/secret-box";
import {
  asksUsername,
  CODE_DIGITS,
  codeSendable,
  secretClosedBy,
  secretLabel,
  secretRefusalKey,
  secretValueProblem,
  siteHost,
} from "@agenteschat/client/lib/secret-requests";
import { secretEndedAt, secretOutcome } from "@agenteschat/client/lib/secret-words";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, View } from "react-native";
import { sealSecret } from "@/lib/secret-box";
import {
  Button,
  CodeInput,
  fieldText,
  haptics,
  Icon,
  LineIcon,
  Locked,
  Pressable,
  SecretInput,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { chatHref } from "../links/logic";
import { useColors, useOrgId, useWhen } from "../shared/hooks";
import { successHaptic } from "../shared/parts";
import { codeLength, secretToVaultInput, vaultSaveOffered } from "../vault/logic";
import { type AskAnswer, AskButtons, AskCard, AskFoot, useAskStore, useExpired } from "./asks";
import { AskChoices } from "./cards";
import { cacheSecret } from "./live";
import { useRowDirectory, useRowMeId } from "./row-data";

/** How long a failed save keeps the typed value for "Try again" (ADR 0144), at most. */
const RETRY_MS = 2 * 60_000;
/** The Vault's line is 18 points: 13 above and below reach the 44-point target. */
const SAVE_SLOP = { top: 13, bottom: 13 };

/**
 * An agent asks for a secret for its computer (`request_secret`, ADR 0027), as the request card. Only the
 * person asked sees the field; the value is sealed here, on the phone, to the key the computer made, so it
 * never reaches our server, the chat or the agent. Everyone else sees who was asked. The card says only what the
 * person needs (ADR 0273): what it is (its label), where when that's a place they know, the agent's why, the field,
 * one line for the Vault, and Send beside Decline; no deadline counts down on it. Once it ends, it folds to its label
 * and how it ended.
 *
 * ADR 0144 §6: a site's password or a key can also go to the Vault ("Save to the Vault for Ada", on by default), as the
 * person's own, for the agent that asked, with the username it gave; sharing it or fixing the username is done on the
 * Vault afterwards (ADR 0273). Only then does the value reach the server, once, after the box was delivered. A code
 * asked by the site comes in one box per digit and is never saved. A login asked with no account takes its username
 * too, and one the person already keeps in the Vault is a row they press to share, before any field.
 */
export function SecretCard({ request }: { request: SecretRequest }) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const meId = useRowMeId();
  const dir = useRowDirectory();
  const when = useWhen();
  const c = useColors();
  const toast = useToast();
  const qc = useQueryClient();
  const asks = useAskStore();
  const saveToVault = useSaveSecretToVault(orgId);
  // What this phone did to it.
  const [answered, setAnswered] = useState<SecretRequest | null>(null);
  const [value, setValue] = useState("");
  const [username, setUsername] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"send" | "share" | "decline" | null>(null);
  // The conversation's word of it once it ended: the card stays the same one through that, saving it to the Vault.
  const r = request.status === "pending" ? (answered ?? request) : request;
  const code = codeLength(r);
  const offered = vaultSaveOffered(r);
  const [save, setSave] = useState(true);
  // "dropped": it failed and the time to try again is over, so the typed value is gone.
  const [kept, setKept] = useState<"saved" | "failed" | "saving" | "dropped" | null>(null);
  // A save that failed keeps what it sent, for "Try again", while this card is on screen and for two minutes at most.
  // The mutation itself forgets it as soon as it ends (`reset`, `gcTime: 0`).
  const retry = useRef<(SecretToVaultInput & { requestId: string }) | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      retry.current = null;
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );
  // It closes at its expiry even when no event says so (as the line above the composer stops counting it).
  const expired = useExpired(r.expiresAt);
  const agentName = dir.agentById.get(r.agentId)?.name ?? t("channel.unknownAgent");
  const mine = r.requestedForUserId === meId;
  const person = dir.memberById.get(r.requestedForUserId)?.name ?? t("channel.unknownPerson");
  const pending = r.status === "pending" && !expired;
  // It ended (an event, its deadline, a refusal): what was typed goes with the field.
  useEffect(() => {
    if (pending) return;
    setValue("");
    setUsername("");
  }, [pending]);
  // What they already keep in the Vault for it: shared in one press, before any field.
  const { saved, loading: looking } = useSavedForSecret(orgId, r.id, mine && pending && offered);
  const [another, setAnother] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const typing = saved.length === 0 || another;
  const withUsername = asksUsername(r);

  const done = (res: SecretRequest) => {
    asks?.settle(r.id);
    setAnswered(res);
    cacheSecret(qc, orgId, r.channelId, res);
  };
  // Refused: the computer can't take it now and the card goes on, or the request ended and the card says how.
  const failed = async (err: unknown) => {
    const away = secretRefusalKey(err);
    if (away) return setError(t(away, { agent: agentName, time: formatTime(i18n.language, r.expiresAt) }));
    if ((err as { status?: number }).status !== 409) return setError(t("secret.failed", { agent: agentName }));
    const fresh = await api.secrets.get(orgId, r.id).catch(() => null);
    const closed = secretClosedBy(err, r, fresh);
    if (closed) return done(closed);
    if (fresh) setAnswered(fresh);
    setError(t(fresh ? "secret.changed" : "secret.failed", { agent: agentName }));
  };
  const showNewer = async () => {
    const newer = r.supersededBy ? await api.secrets.get(orgId, r.supersededBy).catch(() => null) : null;
    if (newer?.messageId) router.push(chatHref(newer.channelId, newer.threadId, newer.messageId));
  };
  const keep = async (input: SecretToVaultInput & { requestId: string }) => {
    setKept("saving");
    try {
      await saveToVault.mutateAsync(input);
      retry.current = null;
      if (retryTimer.current) clearTimeout(retryTimer.current);
      setKept("saved");
    } catch {
      if (!retry.current) {
        retry.current = input;
        retryTimer.current = setTimeout(() => {
          retry.current = null;
          setKept((k) => (k === "failed" ? "dropped" : k));
        }, RETRY_MS);
      }
      setKept("failed");
      toast({ title: t("mobile.vault.card.notSaved"), icon: "x" });
    } finally {
      saveToVault.reset();
    }
  };
  const send = async () => {
    const problem = code
      ? codeSendable(value)
        ? null
        : "mobile.vault.card.codeIncomplete"
      : secretValueProblem(value);
    if (problem) return setError(t(problem));
    setError(null);
    setBusy("send");
    try {
      if (!r.publicKey) throw Object.assign(new Error("closed"), { status: 409 });
      const aad = secretAad({ requestId: r.id, orgId, name: r.name, target: r.target });
      const box = await sealSecret(r.publicKey, value, aad);
      const user = withUsername ? username.trim() : "";
      const res = await (user ? api.secrets.deliver(orgId, r.id, box, user) : api.secrets.deliver(orgId, r.id, box));
      const sent = value;
      setValue("");
      successHaptic();
      done(res);
      // Delivered first: the Vault keeps it only once the computer has it (the server checks it too).
      if (offered && save) {
        void keep({ requestId: r.id, ...secretToVaultInput(r, sent) });
      }
    } catch (err) {
      await failed(err);
    } finally {
      setBusy(null);
    }
  };
  const share = async (index: number) => {
    const item = saved[index];
    if (!item || !api.secrets.share) return;
    setError(null);
    setBusy("share");
    setPicked(index);
    try {
      const res = await api.secrets.share(orgId, r.id, item.id);
      successHaptic();
      done(res);
    } catch (err) {
      await failed(err);
    } finally {
      setPicked(null);
      setBusy(null);
    }
  };
  const decline = async () => {
    setError(null);
    setBusy("decline");
    try {
      done(await api.secrets.decline(orgId, r.id));
    } catch (err) {
      await failed(err);
    } finally {
      setBusy(null);
    }
  };

  const label = secretLabel(t, r, agentName);
  // What it is and, only where that's a place the person knows, where it's typed: a site, a file, the account. Never
  // how it travels or that it's encrypted (ADR 0273).
  const host = r.site ? siteHost(r.site) : r.target.kind === "site" ? siteHost(r.target.site) : null;
  const where = [
    host,
    r.target.kind === "file" ? r.target.path : null,
    r.username ? t("secret.accountShort", { username: r.username }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // Closed: the same card, how it ended and when where the field and the buttons were, never its value.
  const endedAt = secretEndedAt(r);
  const answer: AskAnswer | null = pending
    ? null
    : {
        done: r.status === "delivered",
        refused: r.status === "declined",
        words: secretOutcome(t, r, mine, person, agentName),
        time: endedAt ? when.short(endedAt) : undefined,
        note: kept === "saved" ? t("mobile.vault.card.saved") : null,
        actions: r.supersededBy ? (
          <Button variant="text" size="card" label={t("secret.seeNewer")} onPress={() => void showNewer()} />
        ) : null,
      };
  // Who will use it is the agent that asked: the line says so, and the card asks nothing more (ADR 0273).
  const saveLine = t("vault.card.saveFor", { agent: agentName });

  return (
    <>
      <AskCard
        id={r.id}
        kind="secret"
        agentId={r.agentId}
        waitsFor={mine ? "you" : t("ask.waitingFor", { name: person })}
        answer={answer}
        // What it is and where, in words: the site's name says the site (no icon on a tile inside the card).
        heading={{ title: label, where: where || null }}
        // The agent's words while it's asked; closed, the card keeps only what it was and how it ended.
        lead={pending ? r.purpose : ""}
        body={
          mine && pending ? (
            <Locked when={busy !== null || looking} style={styles.body}>
              {saved.length > 0 ? (
                <>
                  <Text variant="footnote" tone="muted">
                    {t("vault.card.already", { agent: agentName })}
                  </Text>
                  <AskChoices
                    options={saved.map((s) => ({
                      label: s.username || s.title,
                      detail: s.username && s.title !== host ? s.title : null,
                    }))}
                    picked={picked}
                    busy={busy !== null}
                    onPick={(i) => void share(i)}
                    // Their last line, as the web's: typing another one instead, until its field is open.
                    other={another ? null : { label: t("vault.card.another"), onPress: () => setAnother(true) }}
                  />
                </>
              ) : null}
              {typing && withUsername ? (
                <View style={[styles.field, { backgroundColor: c.raised, borderColor: c.line2 }]}>
                  <TextInput
                    value={username}
                    onChangeText={setUsername}
                    maxLength={200}
                    placeholder={t("vault.field.usernamePlaceholder")}
                    placeholderTextColor={c.faint}
                    accessibilityLabel={t("vault.field.usernamePlaceholder")}
                    style={[styles.input, { color: c.ink }]}
                    keyboardType="email-address"
                    textContentType="none"
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect={false}
                    spellCheck={false}
                    returnKeyType="next"
                  />
                </View>
              ) : null}
              {!typing ? null : code ? (
                <CodeInput
                  length={code}
                  max={CODE_DIGITS.max}
                  value={value}
                  onChange={(v) => {
                    setValue(v);
                    setError(null);
                  }}
                  label={label}
                  error={Boolean(error)}
                  onSubmit={() => void send()}
                />
              ) : (
                <View style={[styles.field, { backgroundColor: c.raised, borderColor: error ? c.danger : c.line2 }]}>
                  <SecretInput
                    value={value}
                    onChangeText={(v) => {
                      setValue(v);
                      setError(null);
                    }}
                    placeholder={t(withUsername ? "vault.field.password" : "secret.placeholder")}
                    placeholderTextColor={c.faint}
                    accessibilityLabel={label}
                    style={[styles.input, { color: c.ink }]}
                    lines={r.target.kind !== "site" && !r.site}
                    returnKeyType="send"
                    onSubmitEditing={() => void send()}
                    submitBehavior="submit"
                  />
                </View>
              )}
              {error ? (
                <Text variant="footnote" tone="danger">
                  {error}
                </Text>
              ) : null}
              {offered && typing ? (
                // "Save to the Vault" in one line naming the agent that asked, the one that will use it: nothing more to
                // choose here (ADR 0273). The box sits on the first line's capitals, as a mark beside words.
                <Pressable
                  onPress={() => {
                    haptics.selection();
                    setSave((s) => !s);
                  }}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: save }}
                  accessibilityLabel={saveLine}
                  // An 18-point line: 13 above and below reach the 44-point target.
                  hitSlop={SAVE_SLOP}
                  style={({ pressed }) => [styles.save, pressed && styles.pressed]}
                >
                  <LineIcon variant="footnote" size={18} mark>
                    {/* A small box, as a task's criteria check: ink when on, an outline when off. */}
                    <View
                      style={[
                        styles.box,
                        save ? { backgroundColor: c.ink } : { borderWidth: 1.5, borderColor: c.line2 },
                      ]}
                    >
                      {save ? <Icon name="check" size={13} color={c.bg} /> : null}
                    </View>
                  </LineIcon>
                  <Text variant="footnote" tone="ink2" style={styles.grow}>
                    {saveLine}
                  </Text>
                </Pressable>
              ) : null}
            </Locked>
          ) : null
        }
        foot={
          <AskFoot>
            {mine ? (
              // The request cards' decision: "Send", the card's one strong button, and "Decline" beside it; with what
              // the Vault keeps to pick from, "Decline" alone.
              <AskButtons
                request
                primary={
                  typing ? (
                    <Button
                      variant="primary"
                      size="ask"
                      label={t("secret.send")}
                      loading={busy === "send"}
                      disabled={busy !== null || looking}
                      onPress={() => void send()}
                    />
                  ) : null
                }
                secondary={
                  <Button
                    variant="ghost"
                    size="ask"
                    muted
                    label={t("secret.decline")}
                    loading={busy === "decline"}
                    disabled={busy !== null}
                    onPress={() => void decline()}
                  />
                }
              />
            ) : (
              <Text variant="small" tone="muted">
                {t("secret.waitingFor", { person })}
              </Text>
            )}
          </AskFoot>
        }
      />
      {!pending && (kept === "failed" || kept === "dropped" || (kept === "saving" && retry.current)) ? (
        <View style={styles.retry}>
          <Icon name="x" size={13} color={c.danger} />
          <Text variant="footnote" tone="muted" style={styles.grow}>
            {t("mobile.vault.card.notSaved")}
          </Text>
          {kept === "dropped" ? null : (
            <Button
              variant="ghost"
              size="sm"
              label={t("common.retry")}
              loading={kept === "saving"}
              onPress={() => {
                if (retry.current) void keep(retry.current);
              }}
            />
          )}
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // The card's body gives its children this gap.
  body: { gap: 8 },
  grow: { flex: 1, minWidth: 0 },
  field: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    minHeight: 44,
    justifyContent: "center",
  },
  input: { ...fieldText("body"), paddingVertical: 10 },
  // "Save to the Vault": one line, its box on the words' first line.
  save: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingTop: 4 },
  box: { width: 18, height: 18, borderRadius: 5, alignItems: "center", justifyContent: "center" },
  retry: { flexDirection: "row", alignItems: "center", gap: 6 },
  pressed: { opacity: 0.6 },
});
