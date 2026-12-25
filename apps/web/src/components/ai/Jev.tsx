import type { AiRouting, Credential, JevKey } from "@agenteschat/client";
import { useCheckJevKey, useCredentials, useJevKey, useRemoveJevKey, useSaveJevKey } from "@agenteschat/client";
import { errorCode, errorText } from "@agenteschat/client/lib/errors";
import { formatDecimal, formatUsd } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { keyLooksValid } from "@agenteschat/client/lib/providers";
import {
  Button,
  Chip,
  type ChipTone,
  codeAndBold,
  Dialog,
  DialogFooter,
  Icon,
  type IconName,
  InfoHint,
  Input,
  List,
  Locked,
  MenuItem,
  MoreMenu,
  OptionList,
  ProviderLogo,
  SettingNote,
} from "@agenteschat/ui";
import { useRouterState } from "@tanstack/react-router";
import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { HelpLink } from "@/components/HelpLink";
import { useOrg } from "@/components/org-context";
import { OpenPage, Step, StepTitle } from "./AddAccountFlow";

/*
 * Jev on a self-hosted server (ADR 0073): in Settings › AI accounts the installation's owner sets up Jev's key, paid
 * at TypeSafe or through OpenRouter (§9). The setup asks for the same key once, with the same steps.
 */

/** TypeSafe's console: where an account is made and credit is added, and where its keys are made. */
const TYPESAFE_CONSOLE = "https://console.typesafe.ai";
const TYPESAFE_KEYS = `${TYPESAFE_CONSOLE}/keys`;
/** OpenRouter's pages for Jev through it: where its keys are made, and where credit is added. */
const OPENROUTER_KEYS = "https://openrouter.ai/keys";
const OPENROUTER_CREDITS = "https://openrouter.ai/settings/credits";

/** Where Jev is called and paid: TypeSafe itself, or OpenRouter with an OpenRouter key. */
type JevVia = NonNullable<JevKey["via"]>;
/** What Jev costs (US$): per million tokens it reads, and about one pick of who answers. */
const JEV_PRICE = 0.042;
const JEV_CALL = 0.0001;
/** Save is on from this length: TypeSafe publishes no format for its keys, and the server checks each with it. */
export const JEV_KEY_MIN = 8;

/**
 * Why Jev helps: three reasons, each a quiet icon, the reason in bold and a few words. Where the server's router is off
 * (`routing` "off"), nothing picks who answers, so that reason is left out.
 */
export function JevWhy({ routing }: { routing?: AiRouting["by"] }) {
  const { t } = useTranslation();
  const reasons: [IconName, "route" | "memory" | "screen"][] = [
    ["agent", "route"],
    ["bulb", "memory"],
    ["eye", "screen"],
  ];
  return (
    <ul className="jev-why">
      {reasons
        .filter(([, why]) => why !== "route" || routing !== "off")
        .map(([icon, why]) => (
          <li key={why} className="ac-iconline">
            <Icon name={icon} size={16} />
            <span>
              <b>{t(`jev.why.${why}`)}</b> <span className="muted">{t(`jev.why.${why}Text`)}</span>
            </span>
          </li>
        ))}
    </ul>
  );
}

/**
 * The steps to Jev's key: a TypeSafe account with credit, a key, and the key pasted here. `replace` leaves the first
 * out (an account exists). Through OpenRouter (`via`): a key made there, and the key pasted here. `onSave` and
 * `onCancel` give the field its own buttons (Settings); the setup's big button saves instead.
 */
export function JevSteps({
  via = "typesafe",
  replace,
  value,
  onChange,
  error,
  saved,
  onSave,
  saving,
  onCancel,
  focus,
}: {
  via?: JevVia;
  replace?: boolean;
  value: string;
  onChange: (value: string) => void;
  /** Under the field, in place of where the key is kept: why it wasn't saved. */
  error?: string | null;
  /** Saved, with a line to say so (a key whose account has no credit yet). */
  saved?: string | null;
  onSave?: () => void;
  saving?: boolean;
  onCancel?: () => void;
  /** Whether the field takes the focus when it appears; by default where it has its own Cancel (Settings). */
  focus?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const field = `${id}-key`;
  const below = `${id}-below`;
  const key = value.trim();
  // The way on is the first button until a key is typed.
  const first = key === "";
  const openRouter = via === "openrouter";
  const n = replace || openRouter ? 0 : 1;
  const price = {
    price: formatDecimal(i18n.language, JEV_PRICE),
    call: formatDecimal(i18n.language, JEV_CALL),
  };
  return (
    <div className="agp-addacct jev-steps">
      {openRouter && (
        <Step
          n={1}
          side={
            <OpenPage href={OPENROUTER_KEYS} primary={first}>
              {t("jev.openRouter.open")}
            </OpenPage>
          }
        >
          <StepTitle title={t("jev.openRouter.create")} hint={t("jev.openRouter.createHint", price)} />
        </Step>
      )}
      {!replace && !openRouter && (
        <Step
          n={1}
          side={
            <OpenPage href={TYPESAFE_CONSOLE} primary={first}>
              {t("jev.steps.openSite")}
            </OpenPage>
          }
        >
          <StepTitle title={t("jev.steps.account")} hint={t("jev.steps.accountHint", price)} />
        </Step>
      )}
      {!openRouter && (
        <Step
          n={n + 1}
          side={
            <OpenPage href={TYPESAFE_KEYS} primary={replace && first}>
              {t("jev.steps.openKeys")}
            </OpenPage>
          }
        >
          <StepTitle title={t("jev.steps.key")} />
        </Step>
      )}
      <Step n={n + 2}>
        <StepTitle title={t("jev.steps.paste")} htmlFor={field} />
        <span className="agp-addacct__paste">
          <Locked when={Boolean(saving)}>
            <Input
              id={field}
              type="password"
              value={value}
              autoComplete="off"
              spellCheck={false}
              placeholder={t(openRouter ? "jev.openRouter.placeholder" : "jev.steps.placeholder")}
              // Settings opens the steps in place of the button pressed: the field takes the focus.
              autoFocus={focus ?? Boolean(onCancel)}
              invalid={Boolean(error)}
              aria-describedby={error ? below : undefined}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !onSave) return;
                e.preventDefault();
                if (key.length >= JEV_KEY_MIN && !saving) onSave();
              }}
            />
          </Locked>
          {onCancel && <Button onClick={onCancel}>{t("common.cancel")}</Button>}
          {onSave && (
            <Button variant="primary" disabled={key.length < JEV_KEY_MIN} loading={saving} onClick={onSave}>
              {t("settings.saveKey")}
            </Button>
          )}
        </span>
        {error && (
          <p id={below} className="jev-steps__below ac-field__error">
            {error}
          </p>
        )}
        {saved && (
          <SettingNote icon="check" live>
            {saved}
          </SettingNote>
        )}
      </Step>
    </div>
  );
}

/**
 * Settings › AI accounts, after Provider keys: Jev's key, for the installation's owner on a self-hosted server (the
 * API answers null to everyone else).
 */
export function JevSection() {
  return useJevKey().data ? <JevCard /> : null;
}

const CHIP: Record<
  JevKey["state"],
  { icon?: IconName; tone?: ChipTone; word: "off" | "on" | "invalid" | "no_credit" }
> = {
  off: { word: "off" },
  ok: { icon: "check", tone: "done", word: "on" },
  invalid: { icon: "alert", tone: "waiting", word: "invalid" },
  no_credit: { icon: "alert", tone: "waiting", word: "no_credit" },
};

/**
 * Jev's key: Set up Jev and its steps while there's none; the key's last 4, this month's use and its state once set.
 * Setting it up (or replacing it) asks where Jev is paid: TypeSafe, or OpenRouter, where an OpenRouter key the
 * workspace already has turns it on with one press.
 */
function JevCard() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  // Read here rather than handed down: a save or a removal shows its key at once, so focus lands on what stays.
  const view = useJevKey().data;
  const save = useSaveJevKey();
  const check = useCheckJevKey();
  const remove = useRemoveJevKey();
  // The workspace's own OpenRouter key, for whoever may manage its keys: handed to Jev without pasting it again.
  const admin = can(org, "manage_credentials");
  const credentials = useCredentials(org.id, admin);
  const workspaceKey: Credential | undefined = admin
    ? credentials.data?.find((c) => c.provider === "openrouter" && !c.revokedAt && !c.endpoint)
    : undefined;
  const [steps, setSteps] = useState<null | "set" | "replace">(null);
  const [via, setVia] = useState<JevVia>("typesafe");
  // With the workspace's OpenRouter key on offer: another one pasted instead.
  const [paste, setPaste] = useState(false);
  // What opened last takes the focus (its field, or Turn on Jev); moving between the rows with the arrows keeps it there.
  const [focusIn, setFocusIn] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const box = useRef<HTMLElement>(null);
  // The steps open in place of the button pressed and close into the card as it is now: focus goes back to its way in
  // ("Configurar o Jev", "Trocar a chave", the key's ⋯), or to the card, never to the page.
  const opener = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    (opener.current ?? box.current?.querySelector<HTMLElement>(".jev__more") ?? box.current)?.focus();
  });
  const hash = useRouterState({ select: (s) => s.location.hash });
  // `?open=jev` (the desktop app's row) lands here: brought into view and focused.
  useEffect(() => {
    if (hash !== "jev") return;
    box.current?.scrollIntoView?.({ block: "start" });
    box.current?.focus({ preventScroll: true });
  }, [hash]);
  if (!view) return null;
  const env = view.source === "env";
  const chip = CHIP[view.state];
  const openRouter = view.via === "openrouter";
  // The workspace's key is offered unless it is the one being replaced (one refused, say).
  const offered = steps === "replace" && workspaceKey?.keyHint === view.hint ? undefined : workspaceKey;
  const open = (kind: "set" | "replace") => {
    // Replacing keeps where it is paid; a first key starts where a key is ready.
    setVia(kind === "replace" ? (view.via ?? "typesafe") : workspaceKey ? "openrouter" : "typesafe");
    setPaste(false);
    setError(null);
    setFocusIn(true);
    setSteps(kind);
  };
  const close = () => {
    setSteps(null);
    setDraft("");
    setError(null);
    setPaste(false);
    refocus.current = true;
  };
  // A refused key in the words of whoever refused it: an OpenRouter key goes to OpenRouter, whichever row it was in.
  const failed = (openRouterKey: boolean) => (e: unknown) =>
    setError(errorCode(e) === "jev_key_invalid" && openRouterKey ? t("jev.openRouter.invalid") : errorText(t, e));
  const submit = () => {
    const key = draft.trim();
    if (via === "openrouter" && !keyLooksValid("openrouter", key)) {
      setError(t("jev.openRouter.shape"));
      return;
    }
    save.mutate(key, { onSuccess: close, onError: failed(key.startsWith("sk-or-")) });
  };
  const turnOn = (credential: Credential) =>
    save.mutate({ orgId: org.id, credentialId: credential.id }, { onSuccess: close, onError: failed(true) });
  const stepsOf = (replace: boolean, shown: JevVia) => (
    <JevSteps
      via={shown}
      replace={replace}
      value={draft}
      onChange={(v) => {
        setDraft(v);
        setError(null);
      }}
      error={error}
      onSave={submit}
      saving={save.isPending}
      onCancel={close}
      focus={focusIn}
    />
  );
  const ready = (credential: Credential) => (
    <div className="jev-ready">
      <span className="jev-ready__key">
        <span className="ai-accounts__name">{t("jev.openRouter.keyName")}</span>
        <span className="small muted">
          <span className="jev__fact">{t("settings.keyEndsIn", { hint: credential.keyHint })}</span>
          {" · "}
          <span className="jev__fact">{t("jev.openRouter.same")}</span>
        </span>
      </span>
      <SettingNote icon="info">{t("jev.openRouter.forAll")}</SettingNote>
      {error && (
        <p className="jev-steps__below ac-field__error" role="alert">
          {error}
        </p>
      )}
      <span className="ac-acts">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setPaste(true);
            setError(null);
            setFocusIn(true);
          }}
        >
          {t("jev.openRouter.otherKey")}
        </Button>
        <Button size="sm" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          size="sm"
          variant="primary"
          autoFocus={focusIn}
          loading={save.isPending}
          disabled={save.isPending}
          onClick={() => turnOn(credential)}
        >
          {t("jev.openRouter.turnOn")}
        </Button>
      </span>
    </div>
  );
  // Where Jev is paid, each with its own way to a key; `replace` keeps TypeSafe's account step out.
  const chooser = (replace: boolean) => (
    <OptionList
      attached
      aria-label={t("jev.via.label")}
      value={via}
      onValueChange={(v) => {
        setVia(v);
        setPaste(false);
        setError(null);
        setFocusIn(false);
      }}
      options={[
        {
          value: "typesafe",
          leading: <ProviderLogo id="typesafe" size="sm" />,
          title: t("jev.via.typesafe"),
          description: t("jev.via.typesafeText"),
          // Coming from OpenRouter, a TypeSafe account may not exist yet: its first step stays.
          children: stepsOf(replace && view.via === "typesafe", "typesafe"),
        },
        {
          value: "openrouter",
          leading: <ProviderLogo id="openrouter" size="sm" />,
          title: t("jev.via.openrouter"),
          tag: offered ? t("jev.via.connected") : undefined,
          description: t("jev.via.openrouterText"),
          children: offered && !paste ? ready(offered) : stepsOf(replace, "openrouter"),
        },
      ]}
    />
  );
  const site =
    view.state === "invalid" ? (
      <OpenPage href={openRouter ? OPENROUTER_KEYS : TYPESAFE_KEYS}>
        {t(openRouter ? "jev.openRouter.open" : "jev.steps.openKeys")}
      </OpenPage>
    ) : view.state === "no_credit" ? (
      <OpenPage href={openRouter ? OPENROUTER_CREDITS : TYPESAFE_CONSOLE}>
        {t(openRouter ? "jev.openRouter.open" : "jev.steps.openSite")}
      </OpenPage>
    ) : null;
  const keyName = t(openRouter ? "jev.openRouter.keyName" : "jev.keyName");
  const replace = () => open("replace");
  // The menu holds the focus until it is gone, so what it opened takes it then.
  const intoSteps = () => {
    if (document.activeElement !== document.body) return;
    const find = (what: string) => box.current?.querySelector<HTMLElement>(what);
    (find(".jev-steps input") ?? find(".jev-ready .ac-btn--primary"))?.focus();
  };
  // What the owner can do: only the console where the key comes from `.env`. The way out of a key that doesn't work
  // stands in view (a refused one's: Replace, whose steps open the keys page), the rest is in the ⋯.
  const actions: ReactNode = env ? (
    site
  ) : (
    <>
      {view.state === "no_credit" && (
        <>
          <Button
            size="sm"
            variant="ghost"
            loading={check.isPending}
            disabled={check.isPending}
            onClick={() => check.mutate()}
          >
            {t("jev.checkAgain")}
          </Button>
          {site}
        </>
      )}
      {view.state === "invalid" && (
        <Button ref={opener} size="sm" onClick={replace}>
          {t("settings.rotate")}
        </Button>
      )}
      <MoreMenu label={t("settings.keyMore", { label: keyName })} className="jev__more" onClosed={intoSteps}>
        {view.state !== "invalid" && (
          <MenuItem icon="key" onSelect={replace}>
            {t("settings.rotate")}
          </MenuItem>
        )}
        <MenuItem icon="trash" danger onSelect={() => setRemoving(true)}>
          {t("aiAccounts.page.disconnect")}
        </MenuItem>
      </MoreMenu>
    </>
  );
  const note = env
    ? view.state === "invalid"
      ? t(openRouter ? "jev.openRouter.line.envInvalid" : "jev.line.envInvalid")
      : t("jev.line.env")
    : view.state === "no_credit"
      ? t(openRouter ? "jev.openRouter.line.no_credit" : "jev.line.no_credit")
      : null;
  const facts = [
    view.hint && t("settings.keyEndsIn", { hint: view.hint }),
    view.month.decisions > 0 &&
      t("jev.month", { count: view.month.decisions, cost: formatUsd(i18n.language, view.month.costUsd) }),
  ].filter(Boolean);

  return (
    <section id="jev" ref={box} tabIndex={-1} className="jev" aria-labelledby="jev-title">
      <List>
        <div className="ac-list__row jev__head ac-mediarow ac-mediarow--row">
          <span className="ac-mediarow__face">
            <ProviderLogo id="typesafe" size="sm" />
          </span>
          <span className="ac-mediarow__head">
            <span className="ac-hintline">
              <h3 id="jev-title" className="jev__title">
                {t("jev.title")}
              </h3>
              <InfoHint name={t("common.about", { label: t("jev.title") })}>{t("jev.about")}</InfoHint>
            </span>
          </span>
          <span className="ac-mediarow__end">
            <Chip icon={chip.icon} tone={chip.tone}>
              {t(`jev.state.${chip.word}`)}
            </Chip>
          </span>
        </div>
        {view.source === null ? (
          <div className="ac-list__row jev__body">
            {steps ? (
              chooser(false)
            ) : (
              <Button ref={opener} size="sm" onClick={() => open("set")}>
                {t("jev.setUp")}
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="ac-list__row jev__key">
              <span className="list-col">
                <span className="ai-accounts__name">{keyName}</span>
                <span className="small muted">
                  {facts.map((fact, i) => (
                    <Fragment key={String(fact)}>
                      {i > 0 && " · "}
                      <span className="jev__fact">{fact}</span>
                    </Fragment>
                  ))}
                </span>
                {note && <SettingNote icon={view.state === "ok" ? "info" : "alert"}>{codeAndBold(note)}</SettingNote>}
              </span>
              {actions && <span className="ac-acts">{actions}</span>}
            </div>
            {steps === "replace" && <div className="ac-list__row jev__body">{chooser(true)}</div>}
          </>
        )}
      </List>
      <p className="jev__foot">
        <HelpLink slug="jev">{t("jev.how")}</HelpLink>
      </p>
      <Dialog
        open={removing}
        onOpenChange={setRemoving}
        title={t("jev.remove.title")}
        description={t("jev.remove.text")}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button onClick={() => setRemoving(false)}>{t("common.cancel")}</Button>
          <Button
            variant="danger"
            disabled={remove.isPending}
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(undefined, {
                onSuccess: () => {
                  setRemoving(false);
                  close();
                },
              })
            }
          >
            {t("aiAccounts.page.disconnect")}
          </Button>
        </DialogFooter>
      </Dialog>
    </section>
  );
}
