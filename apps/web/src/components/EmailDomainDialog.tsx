import { type EmailDomain, type EmailDomainRecord, useEmailDomainMutations } from "@agenteschat/client";
import {
  EMAIL_DOMAIN_EXAMPLE,
  emailDomainLine,
  emailDomainStage,
  missingRecords,
  receivesNothing,
  recordsLeft,
  recordsText,
  suggestedEmailDomain,
} from "@agenteschat/client/lib/agent-email";
import { dnsHost, zoneFile } from "@agenteschat/client/lib/dns-hosts";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  type DialogSize,
  Disclosure,
  Field,
  FormStack,
  Icon,
  Input,
  List,
  Locked,
  SettingNote,
  SettingRow,
  SettingRows,
} from "@agenteschat/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { saveBlob } from "@/components/artifacts/fileSaver";
import { useCopy } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { softBreaks } from "@/lib/soft-breaks";
import { useToast } from "@/lib/toast";
import "./email-domain.css";

type Mutations = ReturnType<typeof useEmailDomainMutations>;

/**
 * The workspace's own domain for its agents' addresses, in one dialog that is always at the step the domain is at: its
 * name, its records, the agents' move to it, then what can be done with it, and why it stopped. `home`: the server's
 * own domain, where the agents go back to.
 */
export function EmailDomainDialog({
  open,
  onOpenChange,
  domain,
  home,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  domain: EmailDomain | null;
  home: string;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const act = useEmailDomainMutations(org.id);
  const [removing, setRemoving] = useState(false);
  const busy = act.add.isPending || act.check.isPending || act.use.isPending || act.remove.isPending;
  const close = () => {
    setRemoving(false);
    act.add.reset();
    onOpenChange(false);
  };
  /** Every step but the first: its words, its way out at the footer's start, its buttons at the end. */
  const step = (
    title: string,
    { text, body, size = "sm", actions }: { text?: string; body?: ReactNode; size?: DialogSize; actions: ReactNode },
  ) => (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && close()}
      title={title}
      description={body ? text : undefined}
      closeLabel={t("common.close")}
      size={size}
    >
      <DialogBody>{body ?? <p>{text}</p>}</DialogBody>
      <DialogFooter
        note={
          removing ? undefined : (
            <Button variant="ghost" icon="trash" disabled={busy} onClick={() => setRemoving(true)}>
              {t("agentEmail.domain.remove")}
            </Button>
          )
        }
      >
        {actions}
      </DialogFooter>
    </Dialog>
  );

  if (!domain) return <AddDomain open={open} onClose={close} add={act.add} />;
  const { domain: name, zone } = domain;
  const stage = emailDomainStage(domain);
  const again = () => act.add.mutate(name, { onError: (e) => toast.show(errorText(t, e), "error") });

  if (removing)
    return step(t("agentEmail.domain.removeTitle", { domain: name }), {
      text: t(
        domain.inUse
          ? "agentEmail.domain.removeText"
          : domain.wasReady
            ? "agentEmail.domain.removeIdle"
            : "agentEmail.domain.removeUnused",
        { home },
      ),
      actions: (
        <>
          <Button disabled={busy} onClick={() => setRemoving(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={act.remove.isPending}
            onClick={() =>
              act.remove.mutate(undefined, {
                onSuccess: () => {
                  close();
                  toast.show(t("agentEmail.domain.removed", { domain: name }));
                },
              })
            }
          >
            {t("agentEmail.domain.remove")}
          </Button>
        </>
      ),
    });

  if (stage === "making")
    return step(t("agentEmail.domain.records.makingTitle", { domain: name }), {
      text: t("agentEmail.domain.records.makingText"),
      actions: <Button onClick={close}>{t("common.close")}</Button>,
    });

  if ((stage === "records" || stage === "broken") && domain.records) {
    const records = stage === "broken" ? missingRecords(domain.records) : domain.records;
    const { remove, add } = recordsLeft(records);
    // Only another server's record is in the way.
    const conflict = remove.length > 0 && add.every((r) => r.optional);
    const [title, text] = conflict
      ? (["conflictTitle", "conflictText"] as const)
      : stage === "broken"
        ? (["brokenTitle", receivesNothing(records) ? "brokenReceiveText" : "brokenText"] as const)
        : (["title", "text"] as const);
    const host = dnsHost(domain.nameServers)?.name;
    return step(t(`agentEmail.domain.records.${title}`, { domain: name }), {
      text:
        text === "text" && host
          ? t("agentEmail.domain.records.textAt", { zone, host })
          : t(`agentEmail.domain.records.${text}`, { zone }),
      size: "md",
      body: <RecordSteps domain={domain} records={records} missing={stage === "broken"} />,
      actions: (
        // We check by ourselves: the main button is the person's next step, in `RecordSteps`.
        <Button
          icon="refresh"
          loading={act.check.isPending}
          onClick={() =>
            act.check.mutate(undefined, {
              // Ready turns the dialog over by itself; still waiting has to answer the press.
              onSuccess: (now) => now && now.state === domain.state && toast.show(emailDomainLine(t, now)),
            })
          }
        >
          {t("agentEmail.domain.records.check")}
        </Button>
      ),
    });
  }

  if (stage === "ready")
    return step(t("agentEmail.domain.ready.title", { domain: name }), {
      text: t("agentEmail.domain.ready.text"),
      size: "md",
      actions: (
        <>
          <Button disabled={busy} onClick={close}>
            {t("agentEmail.domain.ready.later")}
          </Button>
          <Button variant="primary" loading={act.use.isPending} onClick={() => act.use.mutate(true)}>
            {t("agentEmail.domain.ready.move")}
          </Button>
        </>
      ),
    });

  if (stage === "used")
    return step(name, {
      text: domain.moving
        ? t("agentEmail.domain.used.moving", { count: domain.moving, domain: name })
        : t("agentEmail.domain.used.text", { domain: name }),
      size: "md",
      actions: (
        <>
          <Button
            loading={act.use.isPending}
            disabled={busy}
            onClick={() =>
              act.use.mutate(false, {
                onSuccess: () => {
                  close();
                  toast.show(t("agentEmail.domain.used.stopped", { domain: home }));
                },
              })
            }
          >
            {t("agentEmail.domain.used.stop")}
          </Button>
          <Button variant="primary" onClick={close}>
            {t("agentEmail.dialog.done")}
          </Button>
        </>
      ),
    });

  if (stage === "lost")
    return step(t("agentEmail.domain.lost.title", { domain: name }), {
      text: t("agentEmail.domain.lost.text"),
      size: "md",
      actions: (
        <Button
          variant="primary"
          loading={act.remove.isPending || act.add.isPending}
          // A refusal shows on the first step's field, which holds the name.
          onClick={() => act.remove.mutate(undefined, { onSuccess: () => act.add.mutate(name) })}
        >
          {t("agentEmail.domain.lost.again")}
        </Button>
      ),
    });

  return step(t(`agentEmail.domain.expired.${stage === "letGo" ? "letGoTitle" : "title"}`, { domain: name }), {
    text: t(`agentEmail.domain.expired.${stage === "letGo" ? "letGoText" : "text"}`, { home }),
    size: "md",
    actions: (
      <Button variant="primary" loading={act.add.isPending} onClick={again}>
        {t("agentEmail.domain.expired.again")}
      </Button>
    ),
  });
}

/** The first step: the domain's name. One whose email goes somewhere else already offers a subdomain in its place. */
function AddDomain({ open, onClose, add }: { open: boolean; onClose: () => void; add: Mutations["add"] }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const agent = useDirectory(org.id).agents[0];
  const [typed, setTyped] = useState(add.variables ?? "");
  const name = typed.trim().toLowerCase();
  const suggestion = suggestedEmailDomain(add.error);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("agentEmail.domain.use")}
      closeLabel={t("common.close")}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name && !add.isPending) add.mutate(name);
        }}
      >
        <Locked when={add.isPending}>
          <DialogBody>
            <FormStack>
              <Field
                label={t("agentEmail.domain.field")}
                error={add.error ? errorText(t, add.error) : undefined}
                example={
                  agent && (
                    <span className="email-domain__name">
                      {t("agentEmail.domain.becomes", {
                        name: agent.name,
                        address: `${agent.handle}@${name || EMAIL_DOMAIN_EXAMPLE}`,
                      })}
                    </span>
                  )
                }
              >
                <Input
                  value={typed}
                  placeholder={EMAIL_DOMAIN_EXAMPLE}
                  inputMode="url"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={(e) => {
                    setTyped(e.target.value);
                    add.reset();
                  }}
                />
              </Field>
              {suggestion && (
                <Button
                  type="button"
                  wrap
                  className="email-domain__suggested"
                  onClick={() => {
                    setTyped(suggestion);
                    add.mutate(suggestion);
                  }}
                >
                  {t("agentEmail.domain.useSuggestion", { domain: suggestion })}
                </Button>
              )}
              <SettingNote icon="info">
                {t("agentEmail.domain.subdomain", { example: EMAIL_DOMAIN_EXAMPLE })}
              </SettingNote>
            </FormStack>
          </DialogBody>
        </Locked>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={!name} loading={add.isPending}>
            {t("common.continue")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

/**
 * What is left to do with the records where the domain's DNS is managed, the shortest way it takes: another server's to
 * remove, ours to add, and the ones that are there behind one line.
 */
function RecordSteps({
  domain,
  records,
  missing,
}: {
  domain: EmailDomain;
  records: EmailDomainRecord[];
  /** They were there and are gone, rather than on their way. */
  missing: boolean;
}) {
  const { t } = useTranslation();
  const copy = useCopy();
  const host = dnsHost(domain.nameServers);
  const { zone } = domain;
  const { remove, add, found: there } = recordsLeft(records);
  const left = remove.length + add.length;
  // Of one that stopped working, only what has to be put right.
  const found = missing && left > 0 ? [] : there;
  // One record is sooner added by hand.
  const imports = add.length > 1 ? host?.imports : undefined;
  const file = imports?.as === "file";
  const copied = t("agentEmail.domain.records.copied");
  const link = host && (
    <Button asChild size="sm" variant={imports ? undefined : "primary"}>
      <a href={host.url(zone)} target="_blank" rel="noreferrer">
        {t("agentEmail.domain.records.open", { host: host.name })}
        <Icon name="external" size={14} />
      </a>
    </Button>
  );
  const conflicts = remove.length > 0 && <Records records={remove} state="attention" told={add.length === 0} />;
  const toAdd = add.length > 0 && <Records records={add} state={missing ? "missing" : "waiting"} />;
  const count = add.length > 0 && (
    <span className="email-records__count">{t("agentEmail.domain.records.toAdd", { count: add.length })}</span>
  );
  return (
    <>
      {imports && host ? (
        <>
          {conflicts}
          {count}
          <SettingRows dialog>
            <SettingRow title={t(file ? "agentEmail.domain.records.file" : "agentEmail.domain.records.copyText")}>
              <Button
                size="sm"
                variant="primary"
                icon={file ? "download" : "copy"}
                onClick={() => {
                  if (!file) return void copy(zoneFile(add), copied);
                  saveBlob(new Blob([zoneFile(add)], { type: "text/plain" }), `${domain.domain}.txt`);
                }}
              >
                {t(file ? "agentEmail.domain.records.download" : "common.copy")}
              </Button>
            </SettingRow>
            <SettingRow
              title={t(file ? "agentEmail.domain.records.importAt" : "agentEmail.domain.records.pasteAt", {
                host: host.name,
              })}
              status={imports.path(zone)}
            >
              {link}
            </SettingRow>
          </SettingRows>
          <div>
            <Disclosure summary={t("agentEmail.domain.records.byHand")}>{toAdd}</Disclosure>
          </div>
        </>
      ) : (
        <>
          {add.length > 0 && conflicts}
          <div className="email-records__group">
            {(count || link) && (
              <div className="email-records__head">
                {count}
                <span className="ac-acts email-records__acts">
                  {add.length > 1 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="copy"
                      onClick={() => void copy(recordsText(t, add), copied)}
                    >
                      {t("agentEmail.domain.records.copyAll")}
                    </Button>
                  )}
                  {link}
                </span>
              </div>
            )}
            {toAdd || conflicts}
          </div>
        </>
      )}
      {found.length > 0 && (
        <div>
          <Disclosure
            summary={t("agentEmail.domain.records.there", { count: found.length })}
            // All of them there, and the check of them not done yet.
            defaultOpen={left === 0}
          >
            <Records records={found} state="found" />
          </Disclosure>
        </div>
      )}
    </>
  );
}

const SIGN = { found: "check", waiting: "clock", missing: "alert", attention: "alert" } as const;

/**
 * Records in one state, each on one line, opening to its name and value. `attention`: another server's, to remove, so
 * its own value and nothing to copy. `told`: the dialog's own words say what to do with them.
 */
function Records({
  records,
  state,
  told = false,
}: {
  records: EmailDomainRecord[];
  state: keyof typeof SIGN;
  told?: boolean;
}) {
  const { t } = useTranslation();
  const copy = useCopy();
  const remove = state === "attention";
  const word = t(remove ? "agentEmail.domain.attention" : `agentEmail.domain.records.${state}`);
  const cell = (label: string, value: string, copyLabel?: string) => (
    <div className="email-record__cell">
      <dt>{label}</dt>
      <dd>
        <code title={value}>{value}</code>
      </dd>
      {copyLabel && (
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="copy"
          aria-label={copyLabel}
          title={copyLabel}
          onClick={() => void copy(value, t("agentEmail.domain.records.copied"))}
        />
      )}
    </div>
  );
  return (
    <List>
      {records.map((r) => {
        const note = remove
          ? r.conflict === "."
            ? t("agentEmail.domain.records.refuses")
            : told
              ? undefined
              : t("agentEmail.domain.records.conflict", { server: r.conflict })
          : r.purpose === "proof" && state !== "found"
            ? t("agentEmail.domain.records.proof")
            : undefined;
        return (
          <Disclosure
            key={`${r.type} ${r.name} ${r.purpose}`}
            className="email-record"
            // One alone is what the person came for.
            defaultOpen={records.length === 1 && state !== "found"}
            face={
              <span className="email-record__state" data-state={state}>
                <Icon name={SIGN[state]} size={16} label={word} />
              </span>
            }
            summary={
              <span className="email-record__line">
                <b>{r.type}</b>
                <span>
                  <code>{softBreaks(r.host, ".")}</code>{" "}
                  {r.optional && <small>{t("agentEmail.domain.records.optional")}</small>}
                </span>
              </span>
            }
            meta={note && <span className="email-record__note">{note}</span>}
          >
            <dl className="email-record__facts">
              {cell(
                t("agentEmail.domain.records.name"),
                r.host,
                remove ? undefined : t("agentEmail.domain.records.copyName", { name: r.host }),
              )}
              {cell(
                t("agentEmail.domain.records.value"),
                (remove && r.conflict) || r.value,
                remove ? undefined : t("agentEmail.domain.records.copyValue", { name: r.host }),
              )}
            </dl>
            {r.priority !== null && !remove && (
              <small>{t("agentEmail.domain.records.priority", { number: r.priority })}</small>
            )}
          </Disclosure>
        );
      })}
    </List>
  );
}
