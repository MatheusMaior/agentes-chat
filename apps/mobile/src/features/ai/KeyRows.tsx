import type { AiHubKey, Credential } from "@agenteschat/client";
import { keys, useApi, useCredentials, usePlatformKey, useSettings, useUpdateSettings } from "@agenteschat/client";
import { keyRemovalText } from "@agenteschat/client/lib/ai-accounts";
import { keyAgents, usesButton } from "@agenteschat/client/lib/ai-hub";
import { errorText, keyRefusal } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { keyDetails, keyFacts, keyName, shownKeys } from "@agenteschat/client/lib/providers";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactElement, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, GroupedRow, Locked, ProviderLogo, Text, useToast } from "@/ui";
import { chooseAction } from "../settings/parts";
import { useDirectory } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { errorHaptic, successHaptic } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";
import { alertKeyRefused, PasteField, usePlanHold } from "./parts";
import { openWhoUses } from "./WhoUses";

/*
 * The workspace's API keys on the phone, as the web's `KeyRows`: rows of the one list of AIs (IA e uso › Contas), each
 * with who uses it and its actions behind the three dots (the default, a new key in its place, its copies, removing
 * it). A new one comes with "Adicionar IA".
 */

/** No provider's key is shorter: a key cut short never goes. */
const KEY_MIN = 8;

export interface KeyRowsView {
  /** One per key, for a `GroupedList` that has other rows too. */
  rows: ReactElement[];
  loading: boolean;
  /** Asks again after a failure; null while there is none. */
  retry: (() => void) | null;
}

/**
 * The keys' rows, for whoever manages them; anyone else sees which keys there are (`theirs`, the hub's). `uses`: each
 * says who uses it on a button that opens "Quem usa?" (an older server lists nobody).
 */
export function useKeyRows({ theirs, uses }: { theirs: readonly AiHubKey[]; uses: boolean }): KeyRowsView {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const manages = can(org, "manage_credentials");
  const held = usePlanHold(orgId, org) !== null;
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const sheet = useSheet();
  const dir = useDirectory();
  const credentials = useCredentials(orgId, manages);
  const settings = useSettings(orgId);
  const platform = usePlatformKey(orgId);
  const update = useUpdateSettings(orgId);
  if (!manages) {
    const rows = theirs.map((k) => (
      <GroupedRow
        key={k.id}
        leading={<ProviderLogo id={k.provider} size="row" />}
        label={k.label}
        labelLines={0}
        sub={keyFacts(t, k, k.isDefault)}
        subLines={0}
      />
    ));
    return { rows, loading: false, retry: null };
  }
  const all = (credentials.data ?? []).filter((k) => !k.revokedAt);
  const usersOf = (k: Credential) => keyAgents(k, dir.agents);
  const refetch = () => {
    void qc.invalidateQueries({ queryKey: keys.credentials(orgId) });
    void qc.invalidateQueries({ queryKey: keys.aiAccounts(orgId) });
  };
  const refetchAgents = () => {
    void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
    void qc.invalidateQueries({ queryKey: keys.agentPages(orgId) });
  };
  const failed = (error: unknown) => {
    errorHaptic();
    const refusal = keyRefusal(t, error);
    if (refusal) alertKeyRefused(t, refusal);
    else toast({ title: errorText(t, error), icon: "x" });
  };

  // Replacing a key in the app's own sheet, on every system: the new key hidden as it is typed or pasted. A refused
  // key keeps the sheet open, with what it said.
  const rotate = (k: Credential) =>
    sheet.open(
      <KeyPrompt
        title={t("settings.rotateTitle", { label: k.label })}
        intro={t("settings.rotateHelp")}
        submitLabel={t("settings.saveKey")}
        onSubmit={(apiKey) =>
          api.agents.rotateCredential(orgId, k.id, { apiKey }).then((saved) => {
            successHaptic();
            toast({
              title:
                saved.check === "unchecked"
                  ? t("connectAi.key.savedUnchecked", { provider: keyName(k) })
                  : t("settings.rotated"),
              icon: "check",
            });
            refetch();
            sheet.close();
          }, failed)
        }
      />,
    );
  const remove = (k: Credential) =>
    Alert.alert(
      t("settings.removeTitle", { label: k.label }),
      keyRemovalText(t, { ...k, usedBy: usersOf(k) }, all, platform.data === true),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("settings.remove"),
          style: "destructive",
          onPress: () =>
            api.agents.removeCredential(orgId, k.id, true, true).then(() => {
              successHaptic();
              refetch();
              refetchAgents();
            }, failed),
        },
      ],
    );
  const removeCopies = (k: Credential) =>
    Alert.alert(t("settings.removeCopiesTitle", { label: k.label }), t("settings.removeCopiesText"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("settings.removeCopies"),
        onPress: () =>
          api.agents.removeCredentialCopies(orgId, k.id).then(({ removed }) => {
            successHaptic();
            toast({ title: t("settings.copiesRemoved", { count: removed }), icon: "check" });
            refetch();
            refetchAgents();
          }, failed),
      },
    ]);
  const actions = (k: Credential, isDefault: boolean) =>
    chooseAction(
      k.label,
      [
        // An endpoint of the workspace's own is chosen per agent, never the default.
        ...(isDefault || k.endpoint
          ? []
          : [
              {
                label: t("settings.makeDefault"),
                // "Padrão do workspace" moves to its row; a refusal says why.
                onPress: () => update.mutate({ defaultCredentialId: k.id }, { onError: failed }),
              },
            ]),
        ...(held ? [] : [{ label: t("settings.rotate"), onPress: () => rotate(k) }]),
        ...(k.copies ? [{ label: t("settings.removeCopies"), onPress: () => removeCopies(k) }] : []),
        { label: t("settings.remove"), destructive: true, onPress: () => remove(k) },
      ],
      t("common.cancel"),
    );
  const rows = shownKeys(credentials.data ?? []).map((k) => {
    const isDefault = settings.data?.defaultCredentialId === k.id;
    const button = uses ? usesButton(t, { name: k.label, count: usersOf(k).length, usable: true }) : null;
    return (
      <GroupedRow
        key={k.id}
        leading={<ProviderLogo id={k.provider} size="row" />}
        label={k.label}
        labelLines={0}
        // Beside the button there is room for what it is; the rest runs on under both.
        sub={t("aiHub.apiKey")}
        belowText={keyDetails(t, k, isDefault)}
        subLines={0}
        {...(button ? { action: { ...button, onPress: () => openWhoUses({ key: k.id }) } } : {})}
        more
        onPress={() => actions(k, isDefault)}
      />
    );
  });
  const missed = credentials.isError && !credentials.data;
  return { rows, loading: credentials.isPending, retry: missed ? () => void credentials.refetch() : null };
}

/**
 * One key asked in a sheet, as `PromptForm` asks one text: the title, a line of help, the key (hidden, with Paste while
 * the field is empty) and one button that waits for the save. Anything shorter than a key never goes.
 */
function KeyPrompt({
  title,
  intro,
  submitLabel,
  onSubmit,
}: {
  title: string;
  intro: string;
  submitLabel: string;
  onSubmit: (key: string) => Promise<unknown>;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = key.trim().length >= KEY_MIN;
  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      await onSubmit(key.trim());
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SheetTitle title={title} />
      <Text variant="body" tone="muted">
        {intro}
      </Text>
      <Locked when={busy}>
        <PasteField
          value={key}
          onChangeText={setKey}
          onPasted={setKey}
          label={title}
          secret
          onSubmit={() => void submit()}
        />
      </Locked>
      <Button
        variant="primary"
        wide
        label={submitLabel}
        loading={busy}
        disabled={!ready}
        onPress={() => void submit()}
      />
    </>
  );
}
