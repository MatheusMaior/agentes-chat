/**
 * Preferências > Ferramentas, under the tools card: one "Contas"
 * card per CLI found on this Mac. "Conta deste Mac" is the sign-in already in the CLI (not removable
 * here); each added account has its email, plan and "Remover"; "Adicionar conta" opens the CLI's own
 * sign-in in the browser and waits, Claude's for the code its page shows, pasted here. Accounts belong to one organization's home, so with several
 * organizations a switch picks which one (as Pastas). A runner from before accounts hides the cards.
 */
import type { AccountKind, RunnerAccountInfo } from "@agenteschat/adapters/machine-protocol";
import type { ControlStatus } from "@agenteschat/adapters/runner-control";
import { isEmailVerificationCode, isSignInCode } from "@agenteschat/client/lib/machines";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Input,
  MenuItem,
  MoreMenu,
  PixelSpinner,
  ProviderLogo,
  Section,
  Segmented,
  SettingRow,
} from "@agenteschat/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost, useStore } from "../../app";
import {
  type AccountLogin,
  type AccountsRequest,
  accountsOf,
  isUnsupported,
  type LoginView,
  planLabel,
  startAccountLogin,
} from "../../control/accounts";
import { agentsPageUrl } from "../../control/devices";
import { homeServer } from "../../control/server";
import { type Home, orgName } from "../../control/store";
import { OrgTile } from "../../ui/bits";
import { hintFor } from "../../ui/settings";
import { useFailed, useToast } from "../../ui/Toast";

/**
 * What changes between Claude Code and Codex (names stay in the strings; sites are not words). Cursor's accounts
 * (ADR 0114), OpenCode's keys (ADR 0132), Grok's accounts (ADR 0142), Gemini's (ADR 0143) and Devin's (ADR 0253) are added
 * from the web app, not here yet.
 */
type DesktopKind = Exclude<AccountKind, "cursor" | "opencode" | "grok" | "antigravity" | "devin">;
const KINDS: Record<DesktopKind, { title: string; tool: string; signIn: string; site: string }> = {
  claude_code: {
    title: "desktop.prefs.accounts.titleClaude",
    tool: "desktop.tools.claudeName",
    signIn: "desktop.prefs.accounts.signInClaude",
    site: "claude.ai",
  },
  codex: {
    title: "desktop.prefs.accounts.titleCodex",
    tool: "desktop.tools.codexName",
    signIn: "desktop.prefs.accounts.signInCodex",
    site: "chatgpt.com",
  },
};

type Loaded =
  | { state: "loading" }
  | { state: "ready"; accounts: RunnerAccountInfo[] }
  | { state: "failed"; homeId: string; retrying: boolean }
  | { state: "hidden" };

export function ToolAccounts({ homes, executors }: { homes: Home[]; executors: ControlStatus["executors"] }) {
  const { t } = useTranslation();
  const store = useStore();
  const toast = useToast();
  const [picked, setPicked] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [adding, setAdding] = useState<DesktopKind | null>(null);
  const [removing, setRemoving] = useState<RunnerAccountInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  /** Shown once a list came back or failed: an older runner never shows the cards, switching organizations doesn't blink. */
  const seen = useRef(false);
  const home = homes.find((h) => h.homeId === picked) ?? homes[0];
  const homeId = home?.homeId;
  const running = home?.running === true;

  const load = useCallback(
    async (id: string, isCurrent: () => boolean = () => true) => {
      try {
        const { accounts } = await store.request(id, { type: "accounts.list" });
        if (!isCurrent()) return;
        seen.current = true;
        setLoaded({ state: "ready", accounts: Array.isArray(accounts) ? accounts : [] });
      } catch (err) {
        // An older runner doesn't know accounts; any other failure keeps the list on screen, or says so.
        if (!isCurrent()) return;
        if (isUnsupported(err)) {
          setLoaded({ state: "hidden" });
          return;
        }
        seen.current = true;
        setLoaded((prev) => (prev.state === "ready" ? prev : { state: "failed", homeId: id, retrying: false }));
      }
    },
    [store],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is Try again
  useEffect(() => {
    if (!homeId || !running) {
      setLoaded({ state: "hidden" });
      return;
    }
    let current = true;
    // Try again keeps the line while it asks; another workspace hasn't failed yet.
    setLoaded((prev) =>
      prev.state === "failed" && prev.homeId === homeId ? { ...prev, retrying: true } : { state: "loading" },
    );
    void load(homeId, () => current);
    return () => {
      current = false;
    };
  }, [homeId, running, load, attempt]);

  const kinds = (["claude_code", "codex"] as const).filter((k) =>
    k === "claude_code" ? !!executors.claude : !!executors.codex,
  );
  if (!home || kinds.length === 0 || loaded.state === "hidden" || !seen.current) return null;

  const org = orgName(home);
  const accounts = loaded.state === "ready" ? loaded.accounts : [];

  const remove = async () => {
    if (!removing || !homeId) return;
    setBusy(true);
    try {
      await store.request(homeId, { type: "account.remove", kind: removing.kind, accountId: removing.id });
      toast(t("desktop.prefs.accounts.removed"));
      setLoaded((prev) =>
        prev.state === "ready" ? { ...prev, accounts: prev.accounts.filter((a) => a.id !== removing.id) } : prev,
      );
      void load(homeId);
    } catch {
      toast(t("desktop.common.error"), "alert");
    }
    setBusy(false);
    setRemoving(null);
  };

  const executorOf = (kind: DesktopKind) => (kind === "claude_code" ? executors.claude : executors.codex);
  const accountName = (a: RunnerAccountInfo) => a.email ?? t("desktop.prefs.accounts.noEmail");
  const logo = (kind: DesktopKind) => <ProviderLogo id={kind} size="sm" />;
  const signedOut = <span className="dk-state-waiting">{t("desktop.tools.loggedOut")}</span>;

  return (
    <>
      {homes.length > 1 && (
        <div className="dk-orgpick">
          <Segmented
            label={t("desktop.prefs.accounts.org")}
            value={home.homeId}
            onValueChange={(id) => setPicked(id)}
            options={homes.map((h) => ({
              value: h.homeId,
              label: orgName(h),
              mark: <OrgTile logo={h.logo} size="sm" />,
            }))}
          />
        </div>
      )}
      {loaded.state === "failed" && (
        <SettingRow fit title={t("desktop.prefs.accounts.loadFailed")}>
          <Button size="sm" loading={loaded.retrying} onClick={() => setAttempt((n) => n + 1)}>
            {t("desktop.common.retry")}
          </Button>
        </SettingRow>
      )}
      {kinds.map((kind) => (
        <div
          key={kind}
          className="dk-group"
          data-focus={kind === "codex" ? "accounts-codex" : "accounts-claude"}
          aria-busy={loaded.state === "loading" || undefined}
        >
          <Section
            title={t(KINDS[kind].title)}
            info={hintFor(
              t,
              t(KINDS[kind].title),
              homes.length > 1 ? t("desktop.prefs.accounts.helpOrg", { org }) : t("desktop.prefs.accounts.help"),
            )}
            action={
              <Button size="sm" disabled={loaded.state !== "ready"} onClick={() => setAdding(kind)}>
                {t("desktop.prefs.accounts.add")}
              </Button>
            }
          >
            <SettingRow
              lead={logo(kind)}
              title={t("desktop.prefs.accounts.thisMac")}
              hint={hintFor(
                t,
                t("desktop.prefs.accounts.thisMac"),
                t("desktop.prefs.accounts.thisMacHint", { tool: t(KINDS[kind].tool) }),
              )}
              status={executorOf(kind)?.loggedIn === false && signedOut}
            />
            {accountsOf(accounts, kind).map((a) => (
              <SettingRow
                key={a.id}
                lead={logo(kind)}
                title={accountName(a)}
                status={a.loggedIn ? planLabel(a.plan) : signedOut}
              >
                {/* Signed out, the way back in leads. */}
                {!a.loggedIn && (
                  <Button size="sm" variant="primary" onClick={() => setAdding(kind)}>
                    {t("aiAccounts.page.signInAgain")}
                  </Button>
                )}
                <MoreMenu label={t("desktop.common.moreFor", { name: accountName(a) })}>
                  <MenuItem icon="trash" danger onSelect={() => setRemoving(a)}>
                    {t("desktop.common.remove")}
                  </MenuItem>
                </MoreMenu>
              </SettingRow>
            ))}
          </Section>
        </div>
      ))}

      {adding && home && (
        <AddAccountDialog
          kind={adding}
          home={home}
          onClose={() => setAdding(null)}
          onAdded={() => void load(home.homeId)}
        />
      )}

      <Dialog
        open={!!removing}
        onOpenChange={(o) => !o && !busy && setRemoving(null)}
        title={t("desktop.prefs.accounts.removeTitle", { account: removing ? accountName(removing) : "" })}
        description={t("desktop.prefs.accounts.removeBody", {
          site:
            removing &&
            removing.kind !== "cursor" &&
            removing.kind !== "opencode" &&
            removing.kind !== "grok" &&
            removing.kind !== "antigravity" &&
            removing.kind !== "devin"
              ? KINDS[removing.kind].site
              : "",
        })}
        size="sm"
      >
        <DialogFooter bar>
          <Button disabled={busy} onClick={() => setRemoving(null)}>
            {t("desktop.common.cancel")}
          </Button>
          <Button variant="danger" loading={busy} onClick={() => void remove()}>
            {t("desktop.common.remove")}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

/** "Adicionar conta": the CLI's sign-in in the browser, the app waiting; then which account came back. */
function AddAccountDialog({
  kind,
  home,
  onClose,
  onAdded,
}: {
  kind: DesktopKind;
  home: Home;
  onClose: () => void;
  onAdded: () => void;
}) {
  const homeId = home.homeId;
  const server = homeServer(home);
  const orgId = home.status?.org?.id;
  const agentsUrl = server && orgId ? agentsPageUrl(server, orgId) : null;
  const { t, i18n } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const store = useStore();
  const toast = useToast();
  const [view, setView] = useState<LoginView>({ phase: "starting" });
  const [attempt, setAttempt] = useState(0);
  const [code, setCode] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const running = useRef<AccountLogin | null>(null);
  const k = KINDS[kind];
  const computer = String(i18n.options.interpolation?.defaultVariables?.device ?? "");

  // A new sign-in per attempt ("Tentar de novo"); closing the dialog cancels the one waiting.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` starts a new sign-in on purpose.
  useEffect(() => {
    const request: AccountsRequest = (req) => store.request(homeId, req);
    setCode("");
    setSent(false);
    setSendFailed(false);
    const login = startAccountLogin({
      request,
      kind,
      onChange: (next) => {
        setView(next);
        if (next.phase === "done") onAdded();
        // The CLI runs with no browser of its own: its page opens here, once.
        if (next.phase === "waiting") void host.openExternal(next.url).catch(() => {});
      },
    });
    running.current = login;
    return () => {
      running.current = null;
      login.cancel();
    };
  }, [store, homeId, kind, attempt]);

  const send = async (value = code) => {
    const text = value.trim();
    if (!text || sending || !running.current) return;
    setSending(true);
    setSendFailed(false);
    try {
      await running.current.sendCode(text);
      setSent(true);
    } catch {
      setSendFailed(true);
    }
    setSending(false);
  };

  /** The app opened the page when the sign-in began; this opens it again, or copies the link if the app can't. */
  const openLink = async (url: string) => {
    try {
      await host.openExternal(url);
    } catch {
      try {
        await navigator.clipboard.writeText(url);
        toast(t("desktop.prefs.accounts.linkCopied"), "copy");
      } catch {
        toast(t("desktop.common.error"), "alert");
      }
    }
  };

  if (view.phase === "done") {
    const plan = planLabel(view.account?.plan);
    return (
      <Dialog
        open
        onOpenChange={(o) => !o && onClose()}
        title={t("desktop.prefs.accounts.addedTitle")}
        description={t("desktop.prefs.accounts.addedBody")}
        size="sm"
      >
        {view.account?.email && (
          <DialogBody>
            <p className="dk-acct-who">
              <b>{view.account.email}</b>
              {plan && <span> · {t("desktop.prefs.accounts.addedPlan", { plan })}</span>}
            </p>
          </DialogBody>
        )}
        <DialogFooter bar>
          {agentsUrl && (
            <Button
              onClick={() => {
                void host.openExternal(agentsUrl).catch(failed);
                onClose();
              }}
            >
              {t("desktop.prefs.accounts.chooseAgents")}
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>
            {t("desktop.prefs.accounts.ok")}
          </Button>
        </DialogFooter>
      </Dialog>
    );
  }

  if (view.phase === "failed") {
    const why =
      view.reason === "expired"
        ? t("desktop.prefs.accounts.failedExpired")
        : view.reason === "failed"
          ? t("desktop.prefs.accounts.failedLogin")
          : t("desktop.prefs.accounts.failedError");
    return (
      <Dialog
        open
        onOpenChange={(o) => !o && onClose()}
        title={t("desktop.prefs.accounts.failedTitle")}
        description={why}
        size="sm"
      >
        <DialogFooter bar>
          <Button onClick={onClose}>{t("desktop.common.cancel")}</Button>
          <Button
            variant="primary"
            onClick={() => {
              setView({ phase: "starting" });
              setAttempt((n) => n + 1);
            }}
          >
            {t("desktop.common.retry")}
          </Button>
        </DialogFooter>
      </Dialog>
    );
  }

  const waiting = view.phase === "waiting" ? view : null;
  // Claude Code waits for the code Claude's page shows once the person signs in: pasted here, it goes to the CLI.
  const takesCode = kind === "claude_code" && waiting !== null && !sent;
  const key = code.trim();
  const codeOk = key.length > 0 && !isEmailVerificationCode(key);
  const notCode = key.length > 0 && waiting !== null && !isSignInCode(key, waiting.url);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t(k.signIn)} size="sm">
      <DialogBody>
        {waiting?.userCode && (
          <div className="dk-acct-code">
            <AccountCode code={waiting.userCode} />
            <p className="dk-help">{t("desktop.prefs.accounts.codeHint")}</p>
          </div>
        )}
        {takesCode && (
          <form
            id={CODE_FORM}
            onSubmit={(e) => {
              e.preventDefault();
              if (codeOk) void send();
            }}
          >
            <Field
              label={t("agentPage.work.brain.add.stepTwo")}
              error={
                sendFailed
                  ? t("agentPage.work.brain.add.sendFailed")
                  : notCode
                    ? t(
                        isEmailVerificationCode(key)
                          ? "agentPage.work.brain.add.notCodeEmail"
                          : "agentPage.work.brain.add.notCode",
                      )
                    : undefined
              }
            >
              <Input
                autoFocus
                value={code}
                maxLength={2000}
                autoComplete="off"
                spellCheck={false}
                placeholder={t("agentPage.work.brain.add.codeLabel")}
                disabled={sending}
                onChange={(e) => {
                  const next = e.target.value;
                  setCode(next);
                  setSendFailed(false);
                  // Claude's own code (it ends with this sign-in's state) goes by itself, as on the web.
                  if (waiting && isSignInCode(next, waiting.url)) void send(next);
                }}
              />
            </Field>
          </form>
        )}
        <p className="dk-waitline dk-acct-wait">
          <PixelSpinner size={14} color="sky" />
          <span className="dk-shimmer">
            {sent
              ? t("agentPage.work.brain.add.sent", { computer })
              : waiting
                ? t("desktop.prefs.accounts.waiting")
                : t("desktop.prefs.accounts.opening")}
          </span>
        </p>
      </DialogBody>
      <DialogFooter
        bar
        note={
          waiting?.url ? (
            <span className="dk-help">
              {t("desktop.prefs.accounts.notOpened")}{" "}
              <button type="button" className="ac-link dk-link" onClick={() => void openLink(waiting.url)}>
                {t("desktop.prefs.accounts.openLink")}
              </button>
            </span>
          ) : undefined
        }
      >
        <Button stops onClick={onClose}>
          {t("desktop.common.cancel")}
        </Button>
        {takesCode && (
          <Button type="submit" form={CODE_FORM} variant="primary" loading={sending} disabled={!codeOk || sending}>
            {t("desktop.link.connect")}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}

const CODE_FORM = "dk-acct-code-form";

/** Codex's one-time code (`ABCD-EFGHI`) big, in Doto. */
function AccountCode({ code }: { code: string }) {
  const { t } = useTranslation();
  const parts = code
    .toUpperCase()
    .split(/[^0-9A-Z]+/)
    .filter(Boolean);
  return (
    <span
      className="dk-code"
      role="img"
      aria-label={t("desktop.prefs.accounts.codeAria", { code: parts.join("").split("").join(" ") })}
    >
      {parts[0]}
      {parts.length > 1 && <span className="dk-code__dot">·</span>}
      {parts.slice(1).join("·")}
    </span>
  );
}
