import { type EmailDomain, type EmailDomainRecord, useEmailDomain, useEmailDomainMutations } from "@agenteschat/client";
import {
  EMAIL_DOMAIN_EXAMPLE,
  type EmailDomainStage,
  emailDomainLine,
  emailDomainStage,
  missingRecords,
  receivesNothing,
  recordsLeft,
  suggestedEmailDomain,
} from "@agenteschat/client/lib/agent-email";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { dnsHost, zoneFile } from "@agenteschat/client/lib/dns-hosts";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { useIsFocused } from "expo-router";
import type { TFunction } from "i18next";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Share, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  GroupedFooter,
  GroupedHeader,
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
import { shareMade } from "../files/source";
import { openLink } from "../links/open-link";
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
      // We check by ourselves: the main button is the person's next step, over the records.
      <Button
        variant="secondary"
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
      {records.length > 0 ? (
        <RecordSteps domain={domain} records={records} step={step} missing={stage === "broken"} />
      ) : null}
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
  const host = dnsHost(d.nameServers)?.name;
  const facts = { domain: d.domain, zone: d.zone, home, count: d.moving, host };
  const say = (title: string, text: string) => ({
    title: t(`agentEmail.domain.${title}`, facts),
    text: t(`agentEmail.domain.${text}`, facts),
  });
  if (stage === "used")
    return { title: d.domain, text: t(`agentEmail.domain.used.${d.moving > 0 ? "moving" : "text"}`, facts) };
  if (stage === "making") return say("records.makingTitle", "records.makingText");
  if (stage === "records" || stage === "broken") {
    const records = stage === "broken" ? missingRecords(d.records ?? []) : (d.records ?? []);
    const { remove, add } = recordsLeft(records);
    // Only another server's record is in the way.
    if (remove.length > 0 && add.every((r) => r.optional)) return say("records.conflictTitle", "records.conflictText");
    if (stage === "records") return say("records.title", host ? "records.textAt" : "records.text");
    return say("records.brokenTitle", receivesNothing(records) ? "records.brokenReceiveText" : "records.brokenText");
  }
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

type RecordState = "attention" | "waiting" | "missing" | "found";
const Records = ({ records, state, told }: { records: EmailDomainRecord[]; state: RecordState; told?: boolean }) =>
  records.map((r) => <RecordGroup key={recordKey(r)} record={r} state={state} told={told} />);

/**
 * What is left to do with the records where the domain's DNS is managed, the shortest way it takes, as the web's:
 * another server's to remove, ours to add, all at once where that place takes a file or pasted text, and the ones that
 * are there behind one line. `missing`: they were there and are gone.
 */
function RecordSteps({
  domain,
  records,
  step,
  missing,
}: {
  domain: EmailDomain;
  records: EmailDomainRecord[];
  step: { title: string; text: string };
  missing: boolean;
}) {
  const { t } = useTranslation();
  const copy = useCopied();
  const failed = useFailed();
  const host = dnsHost(domain.nameServers);
  const { remove, add, found: there } = recordsLeft(records);
  const left = remove.length + add.length;
  // Of one that stopped working, only what has to be put right.
  const found = missing && left > 0 ? [] : there;
  // One record is sooner added by hand.
  const imports = add.length > 1 ? host?.imports : undefined;
  const file = imports?.as === "file";
  const conflicts = <Records records={remove} state="attention" told={add.length === 0} />;
  const toAdd = <Records records={add} state={missing ? "missing" : "waiting"} />;
  const count =
    add.length > 0 ? (
      <GroupedHeader>{t("agentEmail.domain.records.toAdd", { count: add.length })}</GroupedHeader>
    ) : null;
  const open = host ? t("agentEmail.domain.records.open", { host: host.name }) : "";
  return (
    <>
      {conflicts}
      {imports && host ? (
        <>
          {count}
          <GroupedList>
            <GroupedRow
              label={t(file ? "agentEmail.domain.records.file" : "agentEmail.domain.records.copyText")}
              labelLines={0}
              action={{
                label: t(file ? "agentEmail.domain.records.download" : "common.copy"),
                main: true,
                onPress: () =>
                  file
                    ? void shareMade(`${domain.domain}.txt`, zoneFile(add), "text/plain").catch(failed)
                    : copy(zoneFile(add)),
              }}
            />
            <GroupedRow
              label={t(file ? "agentEmail.domain.records.importAt" : "agentEmail.domain.records.pasteAt", {
                host: host.name,
              })}
              labelLines={0}
              sub={imports.path(domain.zone)}
              subLines={0}
              action={{ label: open, onPress: () => openLink(host.url(domain.zone)) }}
            />
          </GroupedList>
          <Folded label={t("agentEmail.domain.records.byHand")}>{toAdd}</Folded>
        </>
      ) : (
        <>
          {count}
          {host && left > 0 ? (
            <View style={add.length > 0 ? styles.open : styles.openAlone}>
              <Button variant="primary" wide wrap label={open} onPress={() => openLink(host.url(domain.zone))} />
            </View>
          ) : null}
          {toAdd}
          {left > 0 ? <PassOn text={recordsMessage(t, step, [...remove, ...add])} copies={left > 1} /> : null}
        </>
      )}
      {found.length > 0 ? (
        // All of them there, and the check of them not done yet: shown.
        <Folded label={t("agentEmail.domain.records.there", { count: found.length })} opens={left === 0}>
          <Records records={found} state="found" />
        </Folded>
      ) : null}
    </>
  );
}

/** What few need, behind one line. */
function Folded({ label, opens = false, children }: { label: string; opens?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(opens);
  return (
    <>
      <View style={styles.fold}>
        <Button variant="text" size="sm" wrap label={label} expanded={open} onPress={() => setOpen(!open)} />
      </View>
      {open ? children : null}
    </>
  );
}

const TONE = { attention: "amber", missing: "amber", found: "ok", waiting: undefined } as const;

/**
 * One record: its type and how it stands, then its name and value, each to copy. `attention`: another server's, to
 * remove, so its own value and nothing to copy. `told`: the screen's own words say what to do with it.
 */
function RecordGroup({
  record: r,
  state,
  told = false,
}: {
  record: EmailDomainRecord;
  state: RecordState;
  told?: boolean;
}) {
  const { t } = useTranslation();
  const copy = useCopied();
  const remove = state === "attention";
  const note = state === "found" || (told && r.conflict !== ".") ? null : recordNote(t, r);
  const button = (label: string, value: string) =>
    remove ? {} : { buttons: [{ icon: "copy" as const, label, onPress: () => copy(value) }] };
  return (
    <>
      <Gap />
      <GroupedList>
        <GroupedRow
          label={r.type}
          {...(r.optional ? { sub: t("agentEmail.domain.records.optional") } : {})}
          value={t(remove ? "agentEmail.domain.attention" : `agentEmail.domain.records.${state}`)}
          valueTone={TONE[state]}
        />
        <GroupedRow
          label={t("agentEmail.domain.records.name")}
          sub={r.host}
          subLines={0}
          {...button(t("agentEmail.domain.records.copyName", { name: r.host }), r.host)}
        />
        <GroupedRow
          label={t("agentEmail.domain.records.value")}
          sub={r.conflict ?? r.value}
          // A signing key runs to eight lines nobody reads: its button copies it whole.
          subLines={3}
          {...button(t("agentEmail.domain.records.copyValue", { name: r.host }), r.value)}
        />
        {r.priority === null || remove ? null : (
          <GroupedRow label={t("agentEmail.domain.records.priority", { number: r.priority })} />
        )}
      </GroupedList>
      {note ? <GroupedFooter>{note}</GroupedFooter> : null}
    </>
  );
}

/** What is left to do, all at once: on the clipboard, or to the person who manages the domain. */
function PassOn({ text, copies }: { text: string; copies: boolean }) {
  const { t } = useTranslation();
  const copy = useCopied();
  return (
    <>
      <Gap />
      <GroupedList>
        {copies ? (
          <GroupedRow icon="copy" label={t("agentEmail.domain.records.copyAll")} onPress={() => copy(text)} />
        ) : null}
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
  open: { paddingHorizontal: SPACE[4] },
  openAlone: { paddingHorizontal: SPACE[4], paddingTop: SPACE[4] },
  fold: { paddingHorizontal: SPACE[4], paddingTop: SPACE[3] },
  refused: { paddingTop: SPACE[2], gap: SPACE[3] },
});
