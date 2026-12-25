import { type EmailDomain, type EmailDomainRecord, useEmailDomainMutations } from "@agenteschat/client";
import {
  EMAIL_DOMAIN_EXAMPLE,
  emailDomainLine,
  emailDomainStage,
  missingRecords,
  onlyConflict,
  receivesNothing,
  recordsInOrder,
  recordsText,
  suggestedEmailDomain,
} from "@agenteschat/client/lib/agent-email";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  type DialogSize,
  Field,
  FormStack,
  Icon,
  Input,
  Locked,
  SettingNote,
} from "@agenteschat/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCopy } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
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
    const records = recordsInOrder(stage === "broken" ? missingRecords(domain.records) : domain.records);
    const [title, text] =
      stage === "broken"
        ? (["brokenTitle", receivesNothing(records) ? "brokenReceiveText" : "brokenText"] as const)
        : onlyConflict(records)
          ? (["conflictTitle", "conflictText"] as const)
          : (["title", "text"] as const);
    return step(t(`agentEmail.domain.records.${title}`, { domain: name }), {
      text: t(`agentEmail.domain.records.${text}`, { zone }),
      size: "lg",
      body: <Records records={records} missing={stage === "broken"} />,
      actions: (
        <>
          <CopyAll records={records} />
          <Button
            variant="primary"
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
        </>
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

function CopyAll({ records }: { records: EmailDomainRecord[] }) {
  const { t } = useTranslation();
  const copy = useCopy();
  return (
    <Button icon="copy" onClick={() => void copy(recordsText(t, records), t("agentEmail.domain.records.copied"))}>
      {t("agentEmail.domain.records.copyAll")}
    </Button>
  );
}

/** The records to add, each with its name and value to copy and whether it was found. */
function Records({ records, missing }: { records: EmailDomainRecord[]; missing: boolean }) {
  const { t } = useTranslation();
  const copy = useCopy();
  const cell = (label: string, value: string, copyLabel: string, under?: string) => (
    <span className="email-record__cell">
      <span className="email-record__label">{label}</span>
      <code title={value}>{value}</code>
      <span className="email-record__copy">
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="copy"
          aria-label={copyLabel}
          title={copyLabel}
          onClick={() => void copy(value, t("agentEmail.domain.records.copied"))}
        />
      </span>
      {under && <small>{under}</small>}
    </span>
  );
  return (
    <ul className="email-records">
      {records.map((r) => (
        <li key={`${r.type} ${r.name} ${r.purpose}`} className="email-record">
          <span className="email-record__type">
            <span className="email-record__label">{t("agentEmail.domain.records.type")}</span>
            <b>{r.type}</b>
            {r.optional && <small>{t("agentEmail.domain.records.optional")}</small>}
          </span>
          {cell(t("agentEmail.domain.records.name"), r.host, t("agentEmail.domain.records.copyName", { name: r.host }))}
          {cell(
            t("agentEmail.domain.records.value"),
            r.value,
            t("agentEmail.domain.records.copyValue", { name: r.host }),
            r.priority === null ? undefined : t("agentEmail.domain.records.priority", { number: r.priority }),
          )}
          <span
            className="email-record__state ac-iconline"
            data-state={r.found && !r.conflict ? "found" : missing || r.conflict ? "fix" : undefined}
          >
            <Icon name={r.found && !r.conflict ? "check" : missing || r.conflict ? "alert" : "clock"} size={14} />
            <span>
              {t(
                r.found && !r.conflict
                  ? "agentEmail.domain.records.found"
                  : r.conflict
                    ? "agentEmail.domain.attention"
                    : missing
                      ? "agentEmail.domain.records.missing"
                      : "agentEmail.domain.records.waiting",
              )}
            </span>
          </span>
          {(r.conflict || r.purpose === "proof") && (
            <p className="email-record__note">
              {r.conflict === "."
                ? t("agentEmail.domain.records.refuses")
                : r.conflict
                  ? t("agentEmail.domain.records.conflict", { server: r.conflict })
                  : t("agentEmail.domain.records.proof")}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
