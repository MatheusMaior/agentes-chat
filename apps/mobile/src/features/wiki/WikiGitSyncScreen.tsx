import type { WikiGitConflictDetail, WikiGitSync } from "@agenteschat/client";
import { errorText, wikiGitError } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import {
  gitAccountName,
  syncIntervals,
  useWikiGitConflict,
  useWikiGitResolution,
  useWikiGitSetup,
  useWikiGitSync,
  type WikiGitAction,
} from "@agenteschat/client/lib/wiki-git-sync";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  GroupedTextField,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { confirmAction, moreAction, ReadOnlyNote, SettingsPage, useUnsavedGuard } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";

type Controls = { busy: boolean; submit: (command: WikiGitAction) => void };
export function WikiGitSyncScreen() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const orgId = useOrgId();
  const toast = useToast();
  const writable = can(org, "manage_connectors") && can(org, "edit_wiki");
  const { config, action, busy } = useWikiGitSync(orgId, writable);
  const [file, setFile] = useState<string | null>(null);
  const title = t("wiki.gitSync.open");
  if (!writable)
    return (
      <SettingsPage title={title} readOnly>
        <ReadOnlyNote />
      </SettingsPage>
    );
  if (config.isPending)
    return (
      <SettingsPage title={title}>
        <SkeletonList rows={3} />
      </SettingsPage>
    );
  if (config.isError && !config.data)
    return (
      <SettingsPage title={title}>
        <LoadFailed onRetry={() => void config.refetch()} />
      </SettingsPage>
    );
  const submit = (command: WikiGitAction) =>
    action.mutate(command, {
      onSuccess: (result) => {
        setFile(null);
        if (result)
          toast({
            title: t("wiki.gitSync.finished", {
              pulled: result.pulled,
              pushed: result.pushed,
              conflicts: result.conflicts,
            }),
            icon: result.conflicts ? "info" : "check",
          });
      },
      onError: (error) => toast({ title: errorText(t, error), icon: "info" }),
    });
  const sync = config.data;
  if (!sync) return <Setup orgId={orgId} busy={busy} submit={submit} />;
  if (file && sync.conflicts.some((item) => item.id === file)) {
    return <Review orgId={orgId} id={file} busy={busy} submit={submit} back={() => setFile(null)} />;
  }
  return <Status sync={sync} busy={busy} submit={submit} review={setFile} refresh={() => config.refetch()} />;
}

function useFrequency() {
  const { t } = useTranslation();
  const label = (count: number) => (count ? t("wiki.gitSync.minutes", { count }) : t("wiki.gitSync.manual"));
  return {
    label,
    choose: async (minutes: number, set: (minutes: number) => void, manual = false) => {
      const key = await pickOne({
        title: t("wiki.gitSync.interval"),
        value: String(minutes),
        options: [...syncIntervals, ...(manual ? [0] : [])].map((n) => ({ key: String(n), label: label(n) })),
      });
      if (key && Number(key) !== minutes) set(Number(key));
    },
  };
}

const pathInput = { autoCapitalize: "none", autoCorrect: false, spellCheck: false } as const;
function Setup({ orgId, busy, submit }: Controls & { orgId: string }) {
  const { t } = useTranslation();
  const form = useWikiGitSetup(orgId);
  const frequency = useFrequency();
  const [manual, setManual] = useState(false);
  const title = t("wiki.gitSync.title");
  if (form.connections.isPending)
    return (
      <SettingsPage title={title}>
        <SkeletonList rows={4} />
      </SettingsPage>
    );
  if (form.connections.isError)
    return (
      <SettingsPage title={title}>
        <LoadFailed onRetry={() => void form.connections.refetch()} />
      </SettingsPage>
    );
  if (!form.accounts.length)
    return (
      <SettingsPage title={title} subtitle={t("wiki.gitSync.noConnection")}>
        <GroupedList>
          <GroupedRow
            icon="link"
            chevron
            label={t("settings.section.connectors")}
            onPress={() => router.push("/connectors/store")}
          />
        </GroupedList>
      </SettingsPage>
    );
  const chooseAccount = async () => {
    const key = await pickOne({
      title: t("wiki.gitSync.connection"),
      value: form.input.connectionId,
      options: form.accounts.map((account) => ({ key: account.id, label: gitAccountName(account) })),
    });
    if (key && key !== form.input.connectionId) {
      form.selectAccount(key);
      setManual(false);
    }
  };
  const chooseRepository = async () => {
    const key = await pickOne({
      title: t("wiki.gitSync.repository"),
      search: true,
      value: form.repoPath,
      options: form.repositories.map((path) => ({ key: path, label: path })),
    });
    if (key) {
      form.setRepoPath(key);
      setManual(false);
    }
  };
  const listed = !!form.repositories.length;
  return (
    <SettingsPage
      title={title}
      subtitle={t("wiki.gitSync.description")}
      toolbar
      locked={busy}
      bottom={
        <Button
          wide
          variant="primary"
          disabled={!form.ready || busy}
          loading={busy}
          label={t("wiki.gitSync.connect")}
          onPress={() => submit({ type: "connect", input: form.input })}
        />
      }
    >
      <GroupedList>
        <GroupedRow
          label={t("wiki.gitSync.connection")}
          value={form.account ? gitAccountName(form.account) : t("wiki.gitSync.chooseConnection")}
          menu
          onPress={() => void chooseAccount()}
        />
        {listed && !manual ? (
          <GroupedRow
            label={t("wiki.gitSync.repository")}
            value={form.repoPath || t("repos.search")}
            menu
            onPress={() => void chooseRepository()}
          />
        ) : (
          <GroupedTextField
            label={t("wiki.gitSync.repository")}
            value={form.repoPath}
            onChangeText={(text) => {
              form.setRepoPath(text);
              setManual(true);
            }}
            editable={!!form.account && !busy}
            stacked
            {...pathInput}
          />
        )}
        {listed && (
          <GroupedRow
            label={manual ? t("wiki.gitSync.chooseFromList") : t("wiki.gitSync.enterManually")}
            labelLines={0}
            onPress={() => (manual ? void chooseRepository() : setManual(true))}
          />
        )}
      </GroupedList>
      {!listed && form.account && (
        <GroupedFooter>
          {form.listing.isFetching ? t("common.loading") : t("wiki.gitSync.repositoryExample")}
        </GroupedFooter>
      )}
      <GroupedHeader>{t("wiki.gitSync.repository")}</GroupedHeader>
      <GroupedList>
        <GroupedTextField
          label={t("wiki.gitSync.branch")}
          value={form.branch}
          onChangeText={form.setBranch}
          {...pathInput}
        />
        <GroupedTextField
          label={t("wiki.gitSync.directory")}
          value={form.directory}
          onChangeText={form.setDirectory}
          {...pathInput}
        />
      </GroupedList>
      <GroupedFooter>{t("wiki.gitSync.directoryExample")}</GroupedFooter>
      <GroupedList>
        <GroupedRow
          label={t("wiki.gitSync.interval")}
          labelLines={0}
          menu
          value={frequency.label(form.interval)}
          onPress={() => void frequency.choose(form.interval, form.setInterval, true)}
        />
      </GroupedList>
    </SettingsPage>
  );
}

function Status({
  sync,
  busy,
  submit,
  review,
  refresh,
}: Controls & { sync: WikiGitSync; review: (id: string) => void; refresh: () => Promise<unknown> }) {
  const { t, i18n } = useTranslation();
  const frequency = useFrequency();
  const menu = moreAction(
    sync.repoPath,
    [
      {
        icon: "clock",
        sf: "clock",
        label: t("wiki.gitSync.frequency"),
        onPress: () =>
          void frequency.choose(sync.intervalMinutes, (minutes) => submit({ type: "interval", minutes, sync })),
      },
      {
        icon: sync.enabled ? "pause" : "play",
        sf: sync.enabled ? "pause" : "play",
        label: t(sync.enabled ? "wiki.gitSync.pause" : "wiki.gitSync.resume"),
        onPress: () => submit({ type: "toggle", enabled: !sync.enabled }),
      },
      {
        icon: "trash",
        sf: "trash",
        label: t("wiki.gitSync.disconnect"),
        destructive: true,
        onPress: () =>
          confirmAction({
            title: t("wiki.gitSync.disconnect"),
            text: t("wiki.gitSync.disconnectHint"),
            action: t("wiki.gitSync.disconnect"),
            cancel: t("common.cancel"),
            onConfirm: () => submit({ type: "disconnect" }),
          }),
      },
    ],
    { label: t("common.more"), cancel: t("common.cancel") },
  );
  const last = sync.lastSyncedAt
    ? t("wiki.gitSync.lastSync", {
        date: new Date(sync.lastSyncedAt).toLocaleString(i18n.language, { dateStyle: "short", timeStyle: "short" }),
      })
    : "";
  const status = busy
    ? t("wiki.gitSync.running")
    : !sync.enabled
      ? t("wiki.gitSync.paused")
      : !sync.lastError && !sync.pendingCount && !sync.conflicts.length && sync.lastSyncedAt
        ? t("wiki.gitSync.active")
        : t("wiki.gitSync.interval");
  return (
    <SettingsPage
      title={t("wiki.gitSync.open")}
      actions={menu && !busy ? [menu] : []}
      onRefresh={refresh}
      bottom={
        <Button
          wide
          variant="primary"
          label={t("wiki.gitSync.syncNow")}
          disabled={busy}
          loading={busy}
          onPress={() => submit({ type: "run" })}
        />
      }
    >
      <GroupedList>
        <GroupedRow
          icon="link"
          label={sync.repoPath}
          labelLines={0}
          sub={`${sync.branch} · ${sync.directory}`}
          subLines={0}
        />
        <GroupedRow
          label={status}
          labelLines={0}
          value={sync.enabled ? frequency.label(sync.intervalMinutes) : ""}
          sub={[last, sync.lastCommit?.slice(0, 7)].filter(Boolean).join(" · ")}
          subLines={0}
        />
      </GroupedList>
      {sync.lastError && !busy && <GroupedFooter>{wikiGitError(t, sync.lastError)}</GroupedFooter>}
      {!!sync.conflicts.length && (
        <>
          <GroupedHeader>{t("wiki.gitSync.conflicts")}</GroupedHeader>
          <GroupedList>
            {sync.conflicts.map((conflict) => (
              <GroupedRow
                key={conflict.id}
                label={conflict.path}
                labelLines={0}
                chevron
                disabled={busy}
                onPress={() => review(conflict.id)}
              />
            ))}
          </GroupedList>
        </>
      )}
      {!!sync.pendingCount && (
        <>
          <GroupedHeader>{t("wiki.gitSync.pending", { count: sync.pendingCount })}</GroupedHeader>
          <GroupedList>
            {sync.pending.map((page) => (
              <GroupedRow key={page.id} label={[page.folder, page.title].filter(Boolean).join("/")} labelLines={0} />
            ))}
          </GroupedList>
        </>
      )}
    </SettingsPage>
  );
}

type ReviewControls = Controls & { back: () => void };
function Review({ orgId, id, ...controls }: ReviewControls & { orgId: string; id: string }) {
  const { t } = useTranslation();
  const detail = useWikiGitConflict(orgId, id);
  if (!detail.data)
    return (
      <SettingsPage title={t("wiki.gitSync.resolve")} action={{ label: t("common.back"), onPress: controls.back }}>
        {detail.isError ? <LoadFailed onRetry={() => void detail.refetch()} /> : <SkeletonList rows={3} />}
      </SettingsPage>
    );
  return <Resolve conflict={detail.data} {...controls} />;
}

function Resolve({ conflict, busy, submit, back }: ReviewControls & { conflict: WikiGitConflictDetail }) {
  const { t } = useTranslation();
  const { choice, setChoice, body, setBody, resolution, dirty } = useWikiGitResolution(conflict);
  const [base, setBase] = useState(false);
  const deletion = conflict.kind === "deleted";
  useUnsavedGuard(dirty && !busy);
  const cancel = () =>
    dirty
      ? confirmAction({
          title: t("common.discardChanges"),
          action: t("common.discard"),
          cancel: t("common.keepEditing"),
          onConfirm: back,
        })
      : back();
  const options = [
    { key: "wiki", label: t("wiki.gitSync.keepWiki") },
    {
      key: "git",
      label: deletion ? t("wiki.gitSync.acceptDeletion") : t("wiki.gitSync.keepGit"),
      destructive: deletion,
    },
    ...(!deletion ? [{ key: "merge", label: t("wiki.gitSync.merge") }] : []),
  ];
  const choose = async () => {
    const key = await pickOne({ title: t("wiki.gitSync.resolution"), options, value: choice });
    if (key === "wiki" || key === "git" || key === "merge") setChoice(key);
  };
  const resolve = () => {
    if (!resolution) return;
    const send = () => submit({ type: "resolve", id: conflict.id, resolution });
    if (deletion && choice === "git")
      confirmAction({
        title: t("wiki.gitSync.acceptDeletion"),
        text: conflict.path,
        action: t("wiki.gitSync.acceptDeletion"),
        cancel: t("common.cancel"),
        onConfirm: send,
      });
    else send();
  };
  return (
    <SettingsPage
      title={t("wiki.gitSync.resolve")}
      subtitle={conflict.path}
      locked={busy}
      action={{ label: t("common.cancel"), onPress: cancel }}
      bottom={
        <Button
          wide
          variant="primary"
          label={deletion && choice === "git" ? t("wiki.gitSync.acceptDeletion") : t("wiki.gitSync.resolve")}
          onPress={resolve}
          disabled={busy || !choice}
          loading={busy}
        />
      }
    >
      <GroupedFooter>{t("wiki.gitSync.conflictDescription")}</GroupedFooter>
      <Version title={t("wiki.gitSync.wikiVersion")} body={conflict.wikiBody} />
      <Version
        title={t("wiki.gitSync.gitVersion")}
        body={deletion ? t("wiki.gitSync.gitDeletedPreview") : conflict.gitBody}
      />
      <GroupedList>
        {conflict.baseBody !== null && (
          <GroupedRow
            label={t("wiki.gitSync.base")}
            labelLines={0}
            onPress={() => setBase(!base)}
            below={
              base ? (
                <Text variant="small" selectable>
                  {conflict.baseBody}
                </Text>
              ) : null
            }
          />
        )}
        <GroupedRow
          menu
          label={t("wiki.gitSync.resolution")}
          labelLines={0}
          value={options.find((item) => item.key === choice)?.label ?? t("wiki.gitSync.chooseVersion")}
          onPress={() => void choose()}
        />
        {(choice === "merge" || (!choice && dirty)) && (
          <GroupedTextField
            label={t("wiki.gitSync.finalVersion")}
            multiline
            value={body}
            onChangeText={setBody}
            style={styles.editor}
            textAlignVertical="top"
            {...pathInput}
          />
        )}
      </GroupedList>
    </SettingsPage>
  );
}

function Version({ title, body }: { title: string; body: string }) {
  return (
    <View style={styles.preview}>
      <Text variant="label" tone="muted">
        {title}
      </Text>
      <Text variant="small" selectable>
        {body}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  preview: { gap: SPACE[2], paddingHorizontal: SPACE[4], paddingVertical: SPACE[3] },
  editor: { minHeight: SPACE[6] * 4 },
});
