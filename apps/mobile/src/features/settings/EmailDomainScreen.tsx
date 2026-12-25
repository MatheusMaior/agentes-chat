import { type EmailDomain, type EmailDomainRecord, useEmailDomain, useEmailDomainMutations } from "@agenteschat/client";
import {
  EMAIL_DOMAIN_EXAMPLE,
  type EmailDomainStage,
  emailDomainLine,
  emailDomainStage,
  missingRecords,
  onlyConflict,
  receivesNothing,
  recordsInOrder,
  suggestedEmailDomain,
} from "@agenteschat/client/lib/agent-email";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { useIsFocused } from "expo-router";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Share, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  GroupedFooter,
  GroupedList,
  GroupedRow,
  GroupedTextField,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { recordNote, recordsMessage } from "../agents/agent-email";
import { Problem } from "../connectors/Problem";
import { useFailed } from "../routines/hooks";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory } from "../shared/hooks";
import { copyText, goBack, successHaptic } from "../shared/parts";
import { confirmAction, Gap, SettingsPage } from "./parts";

/**
 * The workspace's own domain for its agents' email (ADR 0333), one step at a time as the web's dialogs: type it, add
 * its records where the domain is managed (copied one by one, all at once, or shared with who manages it), then move
 * the agents to it. The server keeps checking, so the screen may be closed in between.
 */
export function EmailDomainScreen() {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const failed = useFailed();
  const opens = org?.agentMail?.ownDomain === true && can(org, "configure");
  const watch = useIsFocused();
  const query = useEmailDomain(orgId, { enabled: opens, watch });
  const { add, check, use, remove } = useEmailDomainMutations(orgId);
  const toast = useToast();
  const home = org?.agentMail?.domain ?? "";
  const title = t("agentEmail.workspace.domain");
  if (!opens)
    return (
      <SettingsPage title={title}>
        <EmptyState size="page" icon="globe" title={t("common.gone")} />
      </SettingsPage>
    );
  if (query.data === undefined)
    return (
      <SettingsPage title={title}>
        {query.isError ? <LoadFailed onRetry={() => void query.refetch()} /> : <SkeletonList rows={4} />}
      </SettingsPage>
    );
  const domain = query.data;
  if (!domain) return <AddDomain add={add} />;
  const stage = emailDomainStage(domain);
  const busy = add.isPending || check.isPending || use.isPending || remove.isPending;
  const step = stepOf(t, domain, stage, home);
  // The email provider lost it: what is left of it goes first, and the same name then starts over.
  const startAgain = async () => {
    if (stage !== "lost") return add.mutate(domain.domain, { onError: failed });
    try {
      await remove.mutateAsync();
    } catch (error) {
      return failed(error);
    }
    // With the old one gone the first step is on screen: it says what the add was refused for.
    add.mutate(domain.domain);
  };
  const button =
    stage === "records" || stage === "broken" ? (
      <Button
        variant="primary"
        wide
        label={t("agentEmail.domain.records.check")}
        loading={check.isPending}
        disabled={busy}
        onPress={() =>
          check.mutate(undefined, {
            onError: failed,
            // Ready turns the screen over by itself; still waiting has to answer the press.
            onSuccess: (now) => {
              if (now && now.state === domain.state) toast({ title: emailDomainLine(t, now) });
            },
          })
        }
      />
    ) : stage === "ready" ? (
      <View style={styles.choice}>
        <Button
          variant="primary"
          wide
          wrap
          label={t("agentEmail.domain.ready.move")}
          loading={use.isPending}
          disabled={busy}
          onPress={() => use.mutate(true, { onSuccess: successHaptic, onError: failed })}
        />
        <Button variant="text" wide label={t("agentEmail.domain.ready.later")} disabled={busy} onPress={goBack} />
      </View>
    ) : stage === "expired" || stage === "letGo" || stage === "lost" ? (
      <Button
        variant="primary"
        wide
        wrap
        label={t(stage === "lost" ? "agentEmail.domain.lost.again" : "agentEmail.domain.expired.again")}
        loading={add.isPending || remove.isPending}
        disabled={busy}
        onPress={() => void startAgain()}
      />
    ) : null;
  const records =
    stage === "records" ? (domain.records ?? []) : stage === "broken" ? missingRecords(domain.records ?? []) : [];
  const askRemove = () =>
    confirmAction({
      title: t("agentEmail.domain.removeTitle", { domain: domain.domain }),
      text: domain.inUse
        ? t("agentEmail.domain.removeText", { home })
        : t(domain.wasReady ? "agentEmail.domain.removeIdle" : "agentEmail.domain.removeUnused"),
      action: t("agentEmail.domain.remove"),
      cancel: t("common.cancel"),
      onConfirm: () =>
        remove.mutate(undefined, {
          onSuccess: () => {
            goBack();
            toast({ title: t("agentEmail.domain.removed", { domain: domain.domain }) });
          },
          onError: failed,
        }),
    });
  return (
    <SettingsPage
      title={title}
      locked={busy}
      frozen={settingsFrozen(org, "email")}
      onRefresh={() => query.refetch()}
      {...(button ? { bottom: button } : {})}
    >
      <View style={styles.lead}>
        <Text variant="title3" accessibilityRole="header">
          {step.title}
        </Text>
        <Text variant="body" tone="muted">
          {step.text}
        </Text>
      </View>
      {records.length > 0 ? <Records records={records} missing={stage === "broken"} /> : null}
      {records.length > 0 ? <PassOn text={recordsMessage(t, step, records)} /> : null}
      <Gap />
      <GroupedList>
        {stage === "used" ? (
          <GroupedRow
            label={t("agentEmail.domain.used.stop")}
            labelLines={0}
            accent
            centered
            onPress={() =>
              use.mutate(false, {
                onSuccess: () => {
                  goBack();
                  toast({ title: t("agentEmail.domain.used.stopped", { domain: home }) });
                },
                onError: failed,
              })
            }
          />
        ) : null}
        <GroupedRow label={t("agentEmail.domain.remove")} labelLines={0} danger centered onPress={askRemove} />
      </GroupedList>
    </SettingsPage>
  );
}

/** What the domain is at, and what that means or asks for. `home`: the domain every agent has without one. */
function stepOf(t: TFunction, d: EmailDomain, stage: EmailDomainStage, home: string) {
  const facts = { domain: d.domain, zone: d.zone, home, count: d.moving };
  const say = (title: string, text: string) => ({
    title: t(`agentEmail.domain.${title}`, facts),
    text: t(`agentEmail.domain.${text}`, facts),
  });
  if (stage === "used")
    return { title: d.domain, text: t(`agentEmail.domain.used.${d.moving > 0 ? "moving" : "text"}`, facts) };
  if (stage === "making") return say("records.makingTitle", "records.makingText");
  if (stage === "broken")
    return say(
      "records.brokenTitle",
      receivesNothing(d.records ?? []) ? "records.brokenReceiveText" : "records.brokenText",
    );
  if (stage === "records")
    return onlyConflict(d.records ?? [])
      ? say("records.conflictTitle", "records.conflictText")
      : say("records.title", "records.text");
  if (stage === "letGo") return say("expired.letGoTitle", "expired.letGoText");
  return say(`${stage}.title`, `${stage}.text`);
}

/** The first step: the domain, what an address becomes on it, and the way out when its email already goes elsewhere. */
function AddDomain({ add }: { add: ReturnType<typeof useEmailDomainMutations>["add"] }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const [edited, setTyped] = useState<string | null>(null);
  // Refused, the name asked for stays to be put right, also when it was asked for before this step came.
  const typed = edited ?? add.variables ?? "";
  const name = typed.trim().toLowerCase();
  const example = dir.agents[0] ?? { name: "Ada", handle: "ada" };
  const suggestion = suggestedEmailDomain(add.error);
  const send = (domain: string) => {
    if (domain && !add.isPending) add.mutate(domain, { onSuccess: successHaptic });
  };
  return (
    <SettingsPage
      title={t("agentEmail.domain.use")}
      locked={add.isPending}
      bottom={
        <Button
          variant="primary"
          wide
          label={t("common.continue")}
          disabled={!name.includes(".")}
          loading={add.isPending}
          onPress={() => send(name)}
        />
      }
    >
      <Gap />
      <GroupedList>
        <GroupedTextField
          label={t("agentEmail.domain.field")}
          stacked
          value={typed}
          onChangeText={(text) => {
            setTyped(text);
            if (add.isError) add.reset();
          }}
          placeholder={EMAIL_DOMAIN_EXAMPLE}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          returnKeyType="go"
          onSubmitEditing={() => {
            if (name.includes(".")) send(name);
          }}
        />
      </GroupedList>
      {add.isError ? (
        <View style={styles.refused}>
          <Problem text={errorText(t, add.error)} />
          {suggestion ? (
            <Button
              variant="secondary"
              wide
              wrap
              label={t("agentEmail.domain.useSuggestion", { domain: suggestion })}
              onPress={() => {
                setTyped(suggestion);
                send(suggestion);
              }}
            />
          ) : null}
        </View>
      ) : (
        <>
          <GroupedFooter>
            {t("agentEmail.domain.becomes", {
              name: example.name,
              address: `${example.handle}@${name || EMAIL_DOMAIN_EXAMPLE}`,
            })}
          </GroupedFooter>
          <GroupedFooter>{t("agentEmail.domain.subdomain", { example: EMAIL_DOMAIN_EXAMPLE })}</GroupedFooter>
        </>
      )}
    </SettingsPage>
  );
}

const recordKey = (r: EmailDomainRecord) => `${r.type} ${r.name} ${r.purpose}`;

/**
 * The records as a person goes through them (`recordsInOrder`) when the screen opens. One found while it is open keeps
 * its place.
 */
function Records({ records, missing }: { records: EmailDomainRecord[]; missing: boolean }) {
  const [order] = useState(() => recordsInOrder(records).map(recordKey));
  const place = (r: EmailDomainRecord) => order.indexOf(recordKey(r));
  return [...records]
    .sort((a, b) => place(a) - place(b))
    .map((r) => <RecordGroup key={recordKey(r)} record={r} missing={missing} />);
}

/** One record to add: its type and whether it was found, then its name and value, each to copy. `missing`: it was there. */
function RecordGroup({ record: r, missing }: { record: EmailDomainRecord; missing: boolean }) {
  const { t } = useTranslation();
  const copy = useCopied();
  const found = r.found && !r.conflict;
  const note = recordNote(t, r);
  return (
    <>
      <Gap />
      <GroupedList>
        <GroupedRow
          label={r.type}
          {...(r.optional ? { sub: t("agentEmail.domain.records.optional") } : {})}
          value={t(
            found
              ? "agentEmail.domain.records.found"
              : r.conflict
                ? "agentEmail.domain.attention"
                : missing
                  ? "agentEmail.domain.records.missing"
                  : "agentEmail.domain.records.waiting",
          )}
          {...(found ? { valueTone: "ok" as const } : missing || r.conflict ? { valueTone: "amber" as const } : {})}
        />
        <GroupedRow
          label={t("agentEmail.domain.records.name")}
          sub={r.host}
          subLines={0}
          buttons={[
            {
              icon: "copy",
              label: t("agentEmail.domain.records.copyName", { name: r.host }),
              onPress: () => copy(r.host),
            },
          ]}
        />
        <GroupedRow
          label={t("agentEmail.domain.records.value")}
          sub={r.value}
          // A signing key runs to eight lines nobody reads: its button copies it whole.
          subLines={3}
          buttons={[
            {
              icon: "copy",
              label: t("agentEmail.domain.records.copyValue", { name: r.host }),
              onPress: () => copy(r.value),
            },
          ]}
        />
        {r.priority === null ? null : (
          <GroupedRow label={t("agentEmail.domain.records.priority", { number: r.priority })} />
        )}
      </GroupedList>
      {note ? <GroupedFooter>{note}</GroupedFooter> : null}
    </>
  );
}

/** All the records at once: on the clipboard, or to the person who manages the domain. */
function PassOn({ text }: { text: string }) {
  const { t } = useTranslation();
  const copy = useCopied();
  return (
    <>
      <Gap />
      <GroupedList>
        <GroupedRow icon="copy" label={t("agentEmail.domain.records.copyAll")} onPress={() => copy(text)} />
        <GroupedRow
          icon="share"
          label={t("share.button")}
          onPress={() => void Share.share({ message: text }).catch(() => undefined)}
        />
      </GroupedList>
    </>
  );
}

function useCopied() {
  const { t } = useTranslation();
  const toast = useToast();
  return (text: string) => void copyText(text, { confirm: () => toast({ title: t("common.copied"), icon: "check" }) });
}

const styles = StyleSheet.create({
  lead: { paddingHorizontal: SPACE[4], paddingTop: SPACE[4], gap: SPACE[1] },
  choice: { gap: SPACE[2] },
  refused: { paddingTop: SPACE[2], gap: SPACE[3] },
});
