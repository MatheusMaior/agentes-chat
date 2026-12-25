import {
  type PluginField,
  type PluginId,
  type PluginInstall,
  type PluginRecipe,
  type PluginStep,
  useInstallPlugin,
  usePlugin,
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
  serviceAccountEmail,
} from "@agenteschat/client/lib/plugins";
import {
  AffixInput,
  Alert,
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Disclosure,
  Field,
  Icon,
  Input,
  QrCode,
  Spinner,
  Steps,
  SwapLabel,
} from "@agenteschat/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useFilePicker } from "@/components/artifacts/Upload";
import { FlowTitle } from "@/components/FlowTitle";
import { useCopied } from "@/components/invite/copied";
import { useOrg } from "@/components/org-context";
import { PluginMark, pluginName, pluginWords } from "@/components/plugins/plugin-store";
import { useDirectory } from "@/hooks/useDirectory";
import { Trans } from "@/i18n/Trans";
import { navigateAway } from "@/lib/navigate";

/**
 * A plugin's install (ADR 0280), from "Install on <agent>" to done: what the person gives first (keys, a key file, a
 * bot's token) as a form; then the server's steps on the agent's computer as the agent at work with the service's mark
 * and the steps as bars; and the person's own part where it comes (a code to scan or type, the service's sign-in page,
 * an invitation in Play Console, a code to type on the service's own page). Closing it leaves the install going:
 * Settings › Connectors shows it.
 */
export interface PluginFlowState {
  plugin: PluginId;
  agentId: string;
  /** The install it follows once there is one. */
  installId: string | null;
  /** Sent from this window just now: the service's sign-in page opens by itself once it's ready. */
  sent?: boolean;
  /** Lodi's card of the .agentes package that asked for it (its message): installed from there (ADR 0301). */
  fromPackage?: string;
}

/** A key file as the form holds it: its text goes to the server as it is. */
interface KeyFile {
  name: string;
  size: number;
  text: string;
}

export function PluginFlow({
  flow,
  recipes,
  xCallbackUrl,
  onChange,
  onClose,
}: {
  flow: PluginFlowState | null;
  recipes: PluginRecipe[];
  xCallbackUrl: string;
  onChange: (flow: PluginFlowState) => void;
  onClose: () => void;
}) {
  const recipe = flow ? recipes.find((r) => r.id === flow.plugin) : undefined;
  if (!flow || !recipe) return null;
  return (
    <FlowDialog
      key={`${flow.plugin}:${flow.agentId}`}
      flow={flow}
      recipe={recipe}
      xCallbackUrl={xCallbackUrl}
      onChange={onChange}
      onClose={onClose}
    />
  );
}

function FlowDialog({
  flow,
  recipe,
  xCallbackUrl,
  onChange,
  onClose,
}: {
  flow: PluginFlowState;
  recipe: PluginRecipe;
  xCallbackUrl: string;
  onChange: (flow: PluginFlowState) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agent = dir.anyAgent(flow.agentId);
  const agentName = agent?.name ?? "";
  const g = agentGrammar(agentName);
  const name = pluginName(t, recipe.id);
  const install = useInstallPlugin(org.id);
  const remove = useRemovePlugin(org.id);
  const read = usePlugin(org.id, flow.installId);
  const row = read.data ?? null;
  // A plugin with nothing to ask (WhatsApp) starts on the click that opened this, once per try.
  const [attempt, setAttempt] = useState(0);
  const started = useRef(-1);
  const send = (values?: Record<string, string>) =>
    install.mutate(
      {
        plugin: recipe.id,
        agentId: flow.agentId,
        ...(values ? { values } : {}),
        ...(flow.fromPackage ? { fromPackage: flow.fromPackage } : {}),
      },
      { onSuccess: (made) => onChange({ ...flow, installId: made.id, sent: true }) },
    );
  const asksFirst = recipe.fields.length > 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per try, never again for a new `send`
  useEffect(() => {
    if (asksFirst || flow.installId || started.current === attempt) return;
    started.current = attempt;
    send();
  }, [attempt, asksFirst, flow.installId]);
  const retry = () => {
    install.reset();
    onChange({ ...flow, installId: null, sent: false });
    setAttempt((n) => n + 1);
  };
  const cancel = () => {
    if (row && row.status !== "ready") remove.mutate(row.id);
    onClose();
  };
  const done = row?.status === "ready";
  const title = done ? t("plugins.flow.doneTitle", { plugin: name }) : t("plugins.flow.title", { ...g, plugin: name });
  const sentError = install.error ? errorText(t, install.error, i18n.language) : null;

  if (!flow.installId && asksFirst) {
    return (
      <Shell title={title} recipe={recipe} onClose={onClose}>
        <PluginForm
          recipe={recipe}
          agentName={agentName}
          xCallbackUrl={xCallbackUrl}
          busy={install.isPending}
          error={sentError}
          onCancel={onClose}
          onSend={send}
        />
      </Shell>
    );
  }
  if (!row) {
    // On its way to the server, or refused before there was an install.
    return (
      <Shell title={title} recipe={recipe} onClose={onClose}>
        <DialogBody className="cflow__body">
          {sentError ? (
            <Alert>{sentError}</Alert>
          ) : (
            <Waiting
              recipe={recipe}
              agentId={flow.agentId}
              agentName={agentName}
              step={drivenSteps(recipe)[0] ?? "program"}
            />
          )}
        </DialogBody>
        <DialogFooter bar note={sentError ? undefined : t("plugins.flow.goesOn")}>
          <Button onClick={onClose}>{t("common.close")}</Button>
          {sentError && (
            <Button variant="primary" onClick={retry}>
              {t("plugins.flow.tryAgain")}
            </Button>
          )}
        </DialogFooter>
      </Shell>
    );
  }
  if (row.status === "ready") {
    return (
      <Shell title={title} recipe={recipe} onClose={onClose}>
        <Done recipe={recipe} row={row} agentName={agentName} onClose={onClose} />
      </Shell>
    );
  }
  if (row.status === "failed" || row.status === "broken") {
    return (
      <Shell title={title} recipe={recipe} onClose={onClose}>
        <DialogBody className="cflow__body plugin-stack">
          <Alert>{pluginErrorText(t, (key) => i18n.exists(key), row)}</Alert>
          {row.detail.said && (
            <Disclosure summary={t("plugins.flow.said")}>
              <pre className="plugin-said">{row.detail.said}</pre>
            </Disclosure>
          )}
        </DialogBody>
        <DialogFooter bar>
          <Button onClick={onClose}>{t("common.close")}</Button>
          <Button variant="primary" onClick={retry}>
            {t("plugins.flow.tryAgain")}
          </Button>
        </DialogFooter>
      </Shell>
    );
  }
  return (
    <Shell title={title} recipe={recipe} onClose={onClose}>
      <Underway
        recipe={recipe}
        row={row}
        flow={flow}
        agentId={flow.agentId}
        agentName={agentName}
        onChange={onChange}
        onCancel={cancel}
      />
    </Shell>
  );
}

/** The flow's frame: the mark and "<plugin> on <agent>" (or "connected"), and what each screen puts in it. */
function Shell({
  title,
  recipe,
  onClose,
  children,
}: {
  title: string;
  recipe: PluginRecipe;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={<FlowTitle tile={<PluginMark recipe={recipe} size="lg" />}>{title}</FlowTitle>}
      closeLabel={t("common.close")}
      className="cflow"
    >
      {children}
    </Dialog>
  );
}

/** The agent at work, the service's mark on its corner. */
function WorkingFace({ recipe, agentId, agentName }: { recipe: PluginRecipe; agentId: string; agentName: string }) {
  return (
    <span className="plugin-wait__face">
      <AgentAvatar agentId={agentId} name={agentName} size="fill" state="thinking" />
      <span className="plugin-wait__mark">
        <PluginMark recipe={recipe} />
      </span>
    </span>
  );
}

/** The steps as bars, "Step 2 of 3 · Installing on the computer". */
function StepBars({ recipe, step }: { recipe: PluginRecipe; step: PluginStep }) {
  const { t } = useTranslation();
  const steps = drivenSteps(recipe);
  const at = Math.max(0, steps.indexOf(step));
  const words = t(`plugins.flow.step.${steps[at] ?? "program"}` as "plugins.flow.step.program");
  return (
    <div className="setup-progress setup-progress--steps plugin-steps" role="status">
      <Steps
        centered
        current={at + 1}
        total={steps.length}
        label={t("plugins.flow.stepOf", { n: at + 1, total: steps.length, step: words })}
      />
    </div>
  );
}

/** The server at work: the face where a code or a page will be, the steps under it. */
function Waiting({
  recipe,
  agentId,
  agentName,
  step,
  children,
}: {
  recipe: PluginRecipe;
  agentId: string;
  agentName: string;
  step: PluginStep;
  children?: ReactNode;
}) {
  // Where a code to scan comes, the face takes the code's square; anywhere else an open space of its own.
  const square = step === "scan" || (recipe.steps.includes("scan") && step === "program");
  return (
    <div className="phone-code">
      <div className={square ? "phone-code__qr plugin-wait" : "plugin-wait plugin-wait--open"} data-loading>
        <WorkingFace recipe={recipe} agentId={agentId} agentName={agentName} />
      </div>
      <StepBars recipe={recipe} step={step} />
      {children}
    </div>
  );
}

/** WhatsApp's steps on the phone, to scan the code. */
function WhatsAppSteps() {
  return (
    <ol className="machine-pair__steps small">
      {(["step1", "step2", "step3"] as const).map((k) => (
        <li key={k}>
          <span>
            <Trans i18nKey={`plugins.whatsappFlow.${k}`} components={{ b: <b /> }} />
          </span>
        </li>
      ))}
    </ol>
  );
}

/** An install under way: the server's steps, or the person's part where it has come. */
function Underway({
  recipe,
  row,
  flow,
  agentId,
  agentName,
  onChange,
  onCancel,
}: {
  recipe: PluginRecipe;
  row: PluginInstall;
  flow: PluginFlowState;
  agentId: string;
  agentName: string;
  onChange: (flow: PluginFlowState) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const step = row.step ?? "program";
  const waiting = row.status === "waiting";
  if (waiting && step === "scan")
    return <Scan recipe={recipe} row={row} agentId={agentId} agentName={agentName} onCancel={onCancel} />;
  if (waiting && step === "signIn")
    return (
      <SignIn
        recipe={recipe}
        row={row}
        sent={flow.sent === true}
        agentId={agentId}
        agentName={agentName}
        onOpened={() => onChange({ ...flow, sent: false })}
        onCancel={onCancel}
      />
    );
  if (waiting && step === "ask")
    return <Invite recipe={recipe} row={row} agentId={agentId} agentName={agentName} onCancel={onCancel} />;
  if (waiting && step === "device")
    return <DeviceSignIn recipe={recipe} row={row} agentId={agentId} agentName={agentName} onCancel={onCancel} />;
  // A code to scan comes after the program: the phone's steps show already, to open WhatsApp meanwhile.
  const beforeCode = recipe.steps.includes("scan") && step === "program";
  const linked = step === "scan" && row.detail.linked === true;
  return (
    <>
      <DialogBody className="cflow__body">
        <Waiting recipe={recipe} agentId={agentId} agentName={agentName} step={linked ? "check" : step}>
          {linked && <p className="small muted plugin-meanwhile">{t("plugins.whatsappFlow.linked")}</p>}
          {beforeCode && (
            <>
              <p className="small muted plugin-meanwhile">{t("plugins.whatsappFlow.meanwhile")}</p>
              <WhatsAppSteps />
            </>
          )}
        </Waiting>
      </DialogBody>
      <DialogFooter bar note={beforeCode ? t("plugins.flow.codeSoon") : t("plugins.flow.goesOn")}>
        <Button stops onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      </DialogFooter>
    </>
  );
}

/** WhatsApp: the code to scan, or by the phone's number the code to type there; a new one once it runs out. */
function Scan({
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
  const { org } = useOrg();
  const restart = useRestartPlugin(org.id);
  const [byPhone, setByPhone] = useState(Boolean(row.detail.phone));
  const [phone, setPhone] = useState("");
  const error = restart.error ? errorText(t, restart.error, i18n.language) : null;
  const again = (withPhone?: string) => restart.mutate({ id: row.id, ...(withPhone ? { phone: withPhone } : {}) });

  if (row.detail.expired) {
    return (
      <>
        <DialogBody className="cflow__body plugin-stack">
          <p className="cflow__text">{t("plugins.whatsappFlow.expired")}</p>
          {error && <Alert>{error}</Alert>}
        </DialogBody>
        <DialogFooter bar>
          <Button stops onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={restart.isPending} onClick={() => again(row.detail.phone)}>
            {t("plugins.whatsappFlow.newCode")}
          </Button>
        </DialogFooter>
      </>
    );
  }
  if (byPhone) {
    const code = pairingCode(row.detail.code);
    return (
      <>
        <DialogBody className="cflow__body plugin-stack">
          <p className="muted cflow__text">{t("plugins.whatsappFlow.phoneText")}</p>
          {code ? (
            <>
              <PairCode code={code} label={t("plugins.whatsappFlow.codeLabel")} />
              <ol className="machine-pair__steps small">
                {(["codeStep1", "codeStep2"] as const).map((k) => (
                  <li key={k}>
                    <span>
                      <Trans i18nKey={`plugins.whatsappFlow.${k}`} components={{ b: <b /> }} />
                    </span>
                  </li>
                ))}
              </ol>
            </>
          ) : row.detail.phone ? (
            <p className="setup-progress setup-progress--line ac-iconline" role="status">
              <Spinner size={14} />
              <span>{t("plugins.flow.step.scan")}</span>
            </p>
          ) : (
            <form
              className="plugin-stack"
              onSubmit={(e) => {
                e.preventDefault();
                if (phone.trim()) again(phone);
              }}
            >
              <Field label={t("plugins.whatsappFlow.phoneLabel")} error={error}>
                <Input
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder={t("plugins.whatsappFlow.phonePlaceholder")}
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </Field>
              <Button
                type="submit"
                className="plugin-stack__action"
                loading={restart.isPending}
                disabled={!phone.trim()}
              >
                {t("plugins.whatsappFlow.makeCode")}
              </Button>
            </form>
          )}
        </DialogBody>
        <DialogFooter bar note={code ? t("plugins.flow.whenAccepted") : undefined}>
          <Button
            loading={restart.isPending && !phone}
            onClick={() => {
              setByPhone(false);
              setPhone("");
              if (row.detail.phone) again();
            }}
          >
            {t("plugins.whatsappFlow.backToQr")}
          </Button>
        </DialogFooter>
      </>
    );
  }
  return (
    <>
      <DialogBody className="cflow__body">
        {row.detail.qr ? (
          <div className="phone-code">
            <div className="phone-code__qr">
              <QrCode text={row.detail.qr} label={t("plugins.whatsappFlow.qr")} />
            </div>
            <WhatsAppSteps />
            <Button variant="link" icon="phone" onClick={() => setByPhone(true)}>
              {t("plugins.whatsappFlow.byPhone")}
            </Button>
          </div>
        ) : (
          <Waiting recipe={recipe} agentId={agentId} agentName={agentName} step="scan">
            <p className="small muted plugin-meanwhile">{t("plugins.whatsappFlow.meanwhile")}</p>
            <WhatsAppSteps />
          </Waiting>
        )}
      </DialogBody>
      <DialogFooter bar note={row.detail.qr ? t("plugins.flow.whenScanned") : t("plugins.flow.codeSoon")}>
        <Button stops onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * The service's sign-in page (X): it opens by itself when the person just sent the keys from here, and stays a button
 * for whoever comes back to it; a new one once it runs out.
 */
function SignIn({
  recipe,
  row,
  sent,
  agentId,
  agentName,
  onOpened,
  onCancel,
}: {
  recipe: PluginRecipe;
  row: PluginInstall;
  sent: boolean;
  agentId: string;
  agentName: string;
  onOpened: () => void;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const restart = useRestartPlugin(org.id);
  const url = row.detail.url;
  useEffect(() => {
    if (!sent || !url || row.detail.expired) return;
    onOpened();
    navigateAway(url);
  }, [sent, url, row.detail.expired, onOpened]);
  const error = restart.error ? errorText(t, restart.error, i18n.language) : null;
  if (row.detail.expired) {
    return (
      <>
        <DialogBody className="cflow__body plugin-stack">
          <p className="cflow__text">{t("plugins.xFlow.expired")}</p>
          {error && <Alert>{error}</Alert>}
        </DialogBody>
        <DialogFooter bar>
          <Button stops onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={restart.isPending} onClick={() => restart.mutate({ id: row.id })}>
            {t("plugins.xFlow.again")}
          </Button>
        </DialogFooter>
      </>
    );
  }
  if (!url) {
    return (
      <>
        <DialogBody className="cflow__body">
          <Waiting recipe={recipe} agentId={agentId} agentName={agentName} step="signIn" />
        </DialogBody>
        <DialogFooter bar note={t("plugins.flow.goesOn")}>
          <Button stops onClick={onCancel}>
            {t("common.cancel")}
          </Button>
        </DialogFooter>
      </>
    );
  }
  return (
    <>
      <DialogBody className="cflow__body plugin-stack">
        <p className="muted cflow__text">{t("plugins.xFlow.signInText")}</p>
      </DialogBody>
      <DialogFooter bar note={t("plugins.flow.whenAllowed")}>
        <Button stops onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button asChild variant="primary">
          <a href={url}>{t("plugins.xFlow.continue")}</a>
        </Button>
      </DialogFooter>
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
  return (
    <>
      <DialogBody className="cflow__body plugin-stack">
        {api ? (
          <>
            <p className="muted cflow__text">{t("plugins.playFlow.apiText")}</p>
            {row.detail.apiLink && <OutButton href={row.detail.apiLink}>{t("plugins.playFlow.openApi")}</OutButton>}
          </>
        ) : (
          row.detail.email && <InviteLine email={row.detail.email} agentName={agentName} />
        )}
        <p className="setup-progress setup-progress--line ac-iconline plugin-line" role="status">
          <AgentAvatar agentId={agentId} name={agentName} size="xs" state="thinking" />
          <span>{t(api ? "plugins.playFlow.waitingApi" : "plugins.playFlow.waiting", g)}</span>
        </p>
        <LockLine recipe={recipe} agentName={agentName} />
      </DialogBody>
      <DialogFooter bar note={t(api ? "plugins.flow.whenApiOn" : "plugins.flow.whenInvited")}>
        <Button stops onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * A sign-in with a code typed on the service's own page (HeyGen's): its program on the agent's computer asks for the
 * code and waits, and the person opens the page, signs in to the account the agent will use and types the code there.
 * The page takes the tab, so opening it copies the code too, to paste there. Until the code comes, the agent at work;
 * once it runs out, a new one.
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
  const { org } = useOrg();
  const restart = useRestartPlugin(org.id);
  const [copied, copy] = useCopied();
  const plugin = pluginName(t, recipe.id);
  const error = restart.error ? errorText(t, restart.error, i18n.language) : null;
  if (row.detail.expired) {
    return (
      <>
        <DialogBody className="cflow__body plugin-stack">
          <p className="cflow__text">{t("plugins.deviceFlow.expired")}</p>
          {error && <Alert>{error}</Alert>}
        </DialogBody>
        <DialogFooter bar>
          <Button stops onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={restart.isPending} onClick={() => restart.mutate({ id: row.id })}>
            {t("plugins.deviceFlow.newCode")}
          </Button>
        </DialogFooter>
      </>
    );
  }
  const code = row.detail.code;
  if (!code) {
    return (
      <>
        <DialogBody className="cflow__body">
          <Waiting recipe={recipe} agentId={agentId} agentName={agentName} step="device" />
        </DialogBody>
        <DialogFooter bar note={t("plugins.flow.codeSoon")}>
          <Button stops onClick={onCancel}>
            {t("common.cancel")}
          </Button>
        </DialogFooter>
      </>
    );
  }
  const url = row.detail.url;
  return (
    <>
      <DialogBody className="cflow__body plugin-stack">
        <p className="muted cflow__text">{t("plugins.deviceFlow.text", { ...agentGrammar(agentName), plugin })}</p>
        <div className="plugin-device">
          <PairCode code={pairingCode(code)} label={t("plugins.deviceFlow.code", { plugin })} />
          <Button size="sm" onClick={() => copy("code", code)}>
            <SwapLabel
              icon="copy"
              altIcon="check"
              label={t("common.copy")}
              alt={t("common.copied")}
              showAlt={copied === "code"}
            />
          </Button>
        </div>
      </DialogBody>
      <DialogFooter bar note={t("plugins.flow.whenTyped")}>
        <Button stops onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        {url && (
          <Button asChild variant="primary">
            <a href={url} target="_blank" rel="noreferrer" onClick={() => copy("code", code)}>
              {t("plugins.deviceFlow.open", { plugin })}
              <Icon name="external" size={14} />
            </a>
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

/** A code to type, large, in the two halves it's read in (WhatsApp's on the phone, HeyGen's on its page). */
function PairCode({ code, label }: { code: string; label: string }) {
  return (
    <div className="plugin-pair" role="img" aria-label={`${label}: ${code}`}>
      <span>{code.slice(0, 4)}</span>
      <span className="plugin-pair__dash" aria-hidden="true">
        –
      </span>
      <span>{code.slice(4)}</span>
    </div>
  );
}

/** The address to invite, to copy, and where Play Console takes it. */
function InviteLine({ email, agentName }: { email: string; agentName: string }) {
  const { t } = useTranslation();
  return (
    <Field
      label={t("plugins.playFlow.invite")}
      example={
        <Trans
          i18nKey="plugins.playFlow.inviteHow"
          context={agentGrammar(agentName).context}
          values={{ name: agentName }}
          components={{ b: <b /> }}
        />
      }
    >
      <CopyLine value={email} />
    </Field>
  );
}

/**
 * A value to copy as it is: in the kit's one-line field, read only, Copy inside its end. A long address scrolls in the
 * field, whole, and is copied whole.
 */
function CopyLine({ value }: { value: string }) {
  const { t } = useTranslation();
  const [copied, copy] = useCopied();
  return (
    <AffixInput
      readOnly
      value={value}
      className="plugin-copy"
      onFocus={(e) => e.currentTarget.select()}
      action={
        <Button size="sm" variant="ghost" onClick={() => copy("value", value)}>
          <SwapLabel
            icon="copy"
            altIcon="check"
            label={t("common.copy")}
            alt={t("common.copied")}
            showAlt={copied === "value"}
          />
        </Button>
      }
    />
  );
}

/** Where the person's key goes: the Vault, and the computer only where the program needs it there. */
function LockLine({ recipe, agentName }: { recipe: PluginRecipe; agentName: string }) {
  const { t } = useTranslation();
  // A key the server signs with (App Store Connect's) stays there, as a bot's token does.
  const onComputer = keyOnComputer(recipe);
  return (
    <p className="small muted ac-iconline plugin-lock">
      <Icon name="lock" size={16} />
      <span>{onComputer ? t("plugins.flow.lockComputer", agentGrammar(agentName)) : t("plugins.flow.lockVault")}</span>
    </p>
  );
}

/** A link out, as a button: the service's own page in a new tab. */
function OutButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Button asChild size="sm">
      <a href={href} target="_blank" rel="noreferrer">
        {children}
        <Icon name="external" size={14} />
      </a>
    </Button>
  );
}

/**
 * What the person gives first, by the recipe's fields: X's app keys (with the address its app must allow), a bot's
 * token, Apple's key and its ids, Google's service account (with the address to invite as soon as it's read).
 */
function PluginForm({
  recipe,
  agentName,
  xCallbackUrl,
  busy,
  error,
  onCancel,
  onSend,
}: {
  recipe: PluginRecipe;
  agentName: string;
  xCallbackUrl: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSend: (values: Record<string, string>) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, KeyFile | null>>({});
  const [fileError, setFileError] = useState<string | null>(null);
  const words = pluginWords(recipe.id);
  const fieldValue = (f: PluginField) => (f.kind === "file" ? (files[f.id]?.text ?? "") : (text[f.id] ?? "").trim());
  const ready = recipe.fields.every((f) => fieldValue(f) !== "");
  const account = files.serviceAccount ? serviceAccountEmail(files.serviceAccount.text) : null;
  const submit = () => {
    if (!ready || busy) return;
    onSend(Object.fromEntries(recipe.fields.map((f) => [f.id, fieldValue(f)])));
  };
  const label = (f: PluginField) => pluginFieldLabel(t, recipe.id, f);
  return (
    <form
      style={{ display: "contents" }}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <DialogBody className="cflow__body plugin-stack">
        {words === "xApi" && (
          <>
            <p className="muted cflow__text">{t("plugins.xFlow.text")}</p>
            <Field label={t("plugins.xFlow.callback")}>
              <CopyLine value={xCallbackUrl} />
            </Field>
          </>
        )}
        {words === "telegram" && (
          <>
            <p className="muted cflow__text">{t("plugins.telegramFlow.text")}</p>
            <ol className="machine-pair__steps small">
              {(["step1", "step2", "step3"] as const).map((k) => (
                <li key={k}>
                  <span>
                    <Trans i18nKey={`plugins.telegramFlow.${k}`} components={{ b: <b /> }} />
                  </span>
                </li>
              ))}
            </ol>
            <OutButton href="https://t.me/BotFather">{t("plugins.telegramFlow.open")}</OutButton>
          </>
        )}
        {words === "appStoreConnect" && (
          <p className="muted cflow__text">
            <Trans i18nKey="plugins.ascFlow.text" components={{ b: <b /> }} />
          </p>
        )}
        {words === "googlePlay" && <p className="muted cflow__text">{t("plugins.playFlow.text")}</p>}
        {recipe.fields.map((f) =>
          f.kind === "file" ? (
            <KeyFileField
              key={f.id}
              field={f}
              label={label(f)}
              file={files[f.id] ?? null}
              error={fileError}
              onPick={(file) => {
                setFileError(null);
                setFiles((all) => ({ ...all, [f.id]: file }));
              }}
              onRefuse={() => setFileError(t("plugins.error.file_too_large"))}
            />
          ) : (
            <Field key={f.id} label={label(f)}>
              <Input
                type={f.kind === "secret" ? "password" : "text"}
                autoComplete="off"
                spellCheck={false}
                value={text[f.id] ?? ""}
                onChange={(e) => setText((all) => ({ ...all, [f.id]: e.target.value }))}
              />
            </Field>
          ),
        )}
        {account && <InviteLine email={account} agentName={agentName} />}
        {error && <Alert>{error}</Alert>}
        <LockLine recipe={recipe} agentName={agentName} />
      </DialogBody>
      <DialogFooter bar>
        <Button onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={!ready} loading={busy}>
          {words === "xApi"
            ? t("plugins.xFlow.continue")
            : words === "googlePlay"
              ? t("plugins.flow.continue")
              : t("plugins.flow.connect")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** A key file in the input's frame: Choose file, then its name, its size and Change. Read as text, never uploaded. */
function KeyFileField({
  field,
  label,
  file,
  error,
  onPick,
  onRefuse,
}: {
  field: PluginField;
  label: string;
  file: KeyFile | null;
  error: string | null;
  onPick: (file: KeyFile) => void;
  onRefuse: () => void;
}) {
  const { t } = useTranslation();
  const picker = useFilePicker({
    label,
    accept: field.accept,
    onFiles: ([picked]) => {
      if (!picked) return;
      if (field.maxBytes && picked.size > field.maxBytes) return onRefuse();
      void picked.text().then((text) => onPick({ name: picked.name, size: picked.size, text }));
    },
  });
  // A picked key reads in the kit's one-line field, read only, its name whole (it scrolls), Change inside its end.
  if (file)
    return (
      <Field label={label} error={error}>
        <AffixInput
          readOnly
          value={file.name}
          className="plugin-file"
          action={
            <Button size="sm" variant="ghost" className="plugin-file__pick" onClick={picker.open}>
              {t("plugins.flow.changeFile")}
            </Button>
          }
        />
        {picker.input}
      </Field>
    );
  return (
    <Field label={label} error={error} group>
      <div className="ac-input plugin-choose">
        {picker.input}
        <Button size="sm" variant="ghost" icon="upload" className="plugin-file__pick" onClick={picker.open}>
          {t("plugins.flow.chooseFile")}
        </Button>
      </div>
    </Field>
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
  return (
    <>
      <DialogBody className="cflow__body plugin-stack">
        <p className="cflow__text">{t(`plugins.${words}.done`, { ...agentGrammar(agentName), account })}</p>
        {row.detail.link && (
          <Field label={t("plugins.telegramFlow.link")}>
            <CopyLine value={row.detail.link} />
          </Field>
        )}
      </DialogBody>
      <DialogFooter bar>
        <Button variant="primary" onClick={onClose}>
          {t("plugins.flow.done")}
        </Button>
      </DialogFooter>
    </>
  );
}
