import { codingApps } from "@agenteschat/client";
import { codingStoreBrand } from "@agenteschat/client/lib/coding-store";
import { errorText } from "@agenteschat/client/lib/errors";
import { type MaestriDevices, useForgetMaestri } from "@agenteschat/client/lib/maestri";
import { availableMaestriComputers, useMaestriPairing } from "@agenteschat/client/lib/maestri-pairing";
import {
  Alert,
  Button,
  CodeInput,
  Dialog,
  DialogBody,
  DialogFooter,
  Disclosure,
  Field,
  Input,
  Locked,
  Select,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";
import { ConnectorIcon } from "./ConnectorIcon";
import { FlowTitle } from "./FlowTitle";
import { useOrg } from "./org-context";

const name = codingApps.maestri.label;
export type MaestriFlow = { kind: "pair" } | { kind: "manage"; id?: string };

export function MaestriDialog({
  flow,
  devices,
  close,
}: {
  flow: MaestriFlow;
  devices: MaestriDevices;
  close: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={
        <FlowTitle tile={<ConnectorIcon def={codingStoreBrand("maestri")} label={name} size="lg" />}>
          {flow.kind === "pair" ? t("connectFlow.connectTitle", { name }) : name}
        </FlowTitle>
      }
      closeLabel={t("common.close")}
      className="cflow"
      size="sm"
    >
      {flow.kind === "pair" ? (
        <Pair devices={devices} close={close} />
      ) : (
        <Manage links={devices.links} initial={flow.id} close={close} />
      )}
    </Dialog>
  );
}

function Pair({ devices, close }: { devices: MaestriDevices; close: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const computers = availableMaestriComputers(devices);
  const form = useMaestriPairing(org.id, computers, () => {
    toast.show(t("connectors.connectedToast", { name }));
    close();
  });
  if (!computers.length && !form.pair.isPending)
    return <DialogBody className="cflow__body">{t("coding.maestriSetup")}</DialogBody>;
  return (
    <form
      style={{ display: "contents" }}
      onSubmit={(event) => {
        event.preventDefault();
        form.submit();
      }}
    >
      <Locked when={form.pair.isPending}>
        <DialogBody className="cflow__body">
          <Field label={t("coding.computer")} id="wire-computer">
            <Select
              placeholder={t("agentComputer.choose")}
              value={form.selected?.id ?? ""}
              onValueChange={form.select}
              options={computers.map((c) => ({ value: c.id, label: c.label }))}
            />
          </Field>
          <p className="muted cflow__text">{t("coding.maestriPair")}</p>
          <Field label={t("coding.maestriCode")}>
            <CodeInput
              length={6}
              size="md"
              value={form.code}
              onChange={form.setCode}
              label={t("coding.maestriCode")}
              boxLabel={(n, total) => t("vault.card.codeBox", { n, total })}
              autoFocus={!!form.selected}
            />
          </Field>
          <p className="small muted">{t("coding.maestriAccess")}</p>
          <Disclosure
            summary={t("connectorUse.advanced")}
            className="cflow__more"
            open={form.advanced}
            onOpenChange={form.setAdvanced}
          >
            <div className="cflow__key">
              <p className="small muted">{t("coding.maestriKeyHint")}</p>
              <div className="mail-host">
                <Field label={t("coding.maestriHost")} id="wire-host">
                  <Input autoComplete="off" value={form.host} onChange={(e) => form.setHost(e.target.value)} />
                </Field>
                <Field label={t("mail.port")} id="wire-port">
                  <Input inputMode="numeric" value={form.port} onChange={(e) => form.setPort(e.target.value)} />
                </Field>
              </div>
              {form.host.trim() && (
                <Field label={t("coding.maestriKey")} id="wire-key">
                  <Input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    data-1p-ignore
                    data-lpignore="true"
                    value={form.key}
                    onChange={(e) => form.setKey(e.target.value)}
                  />
                </Field>
              )}
            </div>
          </Disclosure>
          {form.invalid ? (
            <Alert>{t(form.invalid)}</Alert>
          ) : (
            form.pair.isError && <Alert>{errorText(t, form.pair.error)}</Alert>
          )}
        </DialogBody>
      </Locked>
      <DialogFooter bar>
        <Button type="button" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={!form.canPair} loading={form.pair.isPending}>
          {t("connectors.connect")}
        </Button>
      </DialogFooter>
    </form>
  );
}

function Manage({
  links,
  initial,
  close,
}: {
  links: MaestriDevices["links"];
  initial: string | undefined;
  close: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const [id, setId] = useState(initial ?? (links.length === 1 ? links[0]?.id : undefined));
  const selected = links.find((link) => link.id === id);
  const forget = useForgetMaestri(org.id);
  if (!links.length && !forget.isPending) return <DialogBody className="cflow__body">{t("common.gone")}</DialogBody>;
  const disconnect = () =>
    selected &&
    forget.mutate(selected.id, {
      onSuccess: () => {
        toast.show(t("connectors.disconnected", { name }));
        close();
      },
    });
  return (
    <>
      <Locked when={forget.isPending}>
        <DialogBody className="cflow__body">
          <Field label={t("coding.computer")} id="wire-link">
            <Select
              value={selected?.id ?? ""}
              placeholder={t("agentComputer.choose")}
              options={links.map((link) => ({ value: link.id, label: link.label }))}
              onValueChange={setId}
            />
          </Field>
          {selected && (
            <p className="muted cflow__text">{t("coding.maestriDisconnect", { computer: selected.label })}</p>
          )}
          {forget.isError && <Alert>{errorText(t, forget.error)}</Alert>}
        </DialogBody>
      </Locked>
      <DialogFooter bar>
        <Button onClick={close}>{t("common.cancel")}</Button>
        <Button
          variant="danger"
          disabled={!selected || forget.isPending}
          loading={forget.isPending}
          onClick={disconnect}
        >
          {t("connectors.disconnect")}
        </Button>
      </DialogFooter>
    </>
  );
}
