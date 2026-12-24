import { codingApps } from "@agenteschat/client";
import { codingStoreBrand } from "@agenteschat/client/lib/coding-store";
import { errorText } from "@agenteschat/client/lib/errors";
import { type MaestriDevices, useForgetMaestri, useMaestri } from "@agenteschat/client/lib/maestri";
import { availableMaestriComputers, useMaestriPairing } from "@agenteschat/client/lib/maestri-pairing";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import {
  Button,
  CodeInput,
  EmptyState,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  GroupedTextField,
  Locked,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { LoadFailed } from "../shared/FirstUse";
import { useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { SheetTitle } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";
import { ConnectorIcon } from "./ConnectorIcon";
import { Problem } from "./Problem";

const name = codingApps.maestri.label;
const mark = <ConnectorIcon def={codingStoreBrand("maestri")} label={name} size={52} />;

/** A specific link always opens its own settings, never another computer's pairing. */
export function MaestriSheet({ linkId }: { linkId?: string }) {
  const { t } = useTranslation();
  const devices = useMaestri(useOrgId());
  const link = devices.data?.links.find((link) => link.id === linkId);
  if (devices.isError) return <LoadFailed onRetry={() => void devices.refetch()} />;
  if (!devices.data) return <SkeletonList rows={2} />;
  return (
    <View style={{ gap: 16 }}>
      <SheetTitle
        leading={mark}
        title={linkId ? name : t("connectFlow.connectTitle", { name })}
        subtitle={link?.label}
      />
      {linkId ? (
        link ? (
          <Manage link={link} />
        ) : (
          <EmptyState size="inline" title={t("common.gone")} />
        )
      ) : (
        <Pair devices={devices.data} />
      )}
    </View>
  );
}

function Manage({ link }: { link: MaestriDevices["links"][number] }) {
  const { t } = useTranslation();
  const sheet = useSheet();
  const toast = useToast();
  const forget = useForgetMaestri(useOrgId());
  const disconnect = () =>
    forget.mutate(link.id, {
      onSuccess: () => {
        sheet.close();
        toast({ title: t("connectors.disconnected", { name }) });
      },
    });
  return (
    <>
      <Text variant="callout">{t("coding.maestriDisconnect", { computer: link.label })}</Text>
      {forget.isError && <Problem text={errorText(t, forget.error)} />}
      <Button
        variant="secondary"
        wide
        danger
        label={t("connectors.disconnect")}
        loading={forget.isPending}
        disabled={forget.isPending}
        onPress={disconnect}
      />
      <Button variant="text" label={t("common.cancel")} onPress={sheet.close} />
    </>
  );
}

function Pair({ devices }: { devices: MaestriDevices }) {
  const { t } = useTranslation();
  const sheet = useSheet();
  const toast = useToast();
  const computers = availableMaestriComputers(devices);
  const form = useMaestriPairing(useOrgId(), computers, () => {
    sheet.close();
    toast({ title: t("connectors.connectedToast", { name }) });
  });
  if (!computers.length && !form.pair.isPending) return <EmptyState size="inline" title={t("coding.maestriSetup")} />;
  const choose = async () => {
    const result = await pickOne({
      title: t("coding.computer"),
      value: form.selected?.id ?? "",
      options: computers.map((computer) => ({ key: computer.id, label: computer.label })),
    });
    if (result) form.select(result);
  };
  return (
    <>
      <Locked when={form.pair.isPending} style={{ gap: 12 }}>
        <GroupedList>
          <GroupedRow
            label={t("coding.computer")}
            value={form.selected?.label ?? t("agentComputer.choose")}
            {...((computers.length > 1 || !form.selected) && { menu: true, onPress: () => void choose() })}
          />
        </GroupedList>
        <Text variant="callout">{t("coding.maestriPair")}</Text>
        <GroupedHeader>{t("coding.maestriCode")}</GroupedHeader>
        <CodeInput length={6} value={form.code} onChange={form.setCode} label={t("coding.maestriCode")} />
        <GroupedFooter>{t("coding.maestriAccess")}</GroupedFooter>
        <Button
          variant="text"
          size="sm"
          label={form.advanced ? t("connectorUse.advancedHide") : t("connectorUse.advanced")}
          onPress={() => form.setAdvanced(!form.advanced)}
        />
        {form.advanced && (
          <>
            <GroupedList>
              <GroupedTextField
                label={t("coding.maestriHost")}
                stacked
                keyboardType="numbers-and-punctuation"
                autoCorrect={false}
                autoCapitalize="none"
                value={form.host}
                onChangeText={form.setHost}
              />
              <GroupedTextField
                label={t("mail.port")}
                keyboardType="number-pad"
                value={form.port}
                onChangeText={form.setPort}
              />
              {form.host.trim() ? (
                <GroupedTextField
                  label={t("coding.maestriKey")}
                  stacked
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  spellCheck={false}
                  textContentType="none"
                  secureTextEntry
                  value={form.key}
                  onChangeText={form.setKey}
                />
              ) : null}
            </GroupedList>
            <GroupedFooter>{t("coding.maestriKeyHint")}</GroupedFooter>
          </>
        )}
        {form.invalid ? (
          <Problem text={t(form.invalid)} />
        ) : (
          form.pair.isError && <Problem text={errorText(t, form.pair.error)} />
        )}
      </Locked>
      <Button
        variant="primary"
        wide
        label={t("connectors.connect")}
        loading={form.pair.isPending}
        disabled={!form.canPair}
        onPress={form.submit}
      />
      <Button variant="text" label={t("common.cancel")} onPress={sheet.close} />
    </>
  );
}
