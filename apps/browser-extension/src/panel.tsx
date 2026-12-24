import type { BrowserAgent } from "@agenteschat/adapters/browser-device";
import { CLOUD_SERVER, CONNECT_BROWSER_PATH } from "@agenteschat/client/lib/browser-extension";
import { clockHour } from "@agenteschat/client/lib/format";
import {
  Alert,
  Avatar,
  Button,
  CloseButton,
  Disclosure,
  Field,
  Fill,
  GroupHeading,
  Icon,
  Input,
  Notice,
  normalizeAppearance,
  PageHeader,
  PixelSpinner,
  Row,
  SettingRow,
  SettingRows,
  Stack,
  setGaze,
  switchTheme,
  trackInput,
} from "@agenteschat/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserSky } from "./BrowserSky";
import {
  appAddress,
  appServer,
  ask,
  connectingPage,
  currentTab,
  type Issue,
  type Message,
  Problem,
  type Profile,
  pairingIssue,
  pairingPage,
  parsePairing,
  permissionPattern,
  serverAddress,
  suggestedPairing,
  type View,
} from "./protocol";
import { Approval, Sharing, useCandidate } from "./Sharing";
import { t } from "./words";
import "./panel.css";

const media = matchMedia("(prefers-color-scheme: dark)");
const theme = () => switchTheme(media.matches ? "dark" : "light");
theme();
media.addEventListener("change", theme);
trackInput();

export type Controls = { run: (message: Message, permission?: string) => Promise<void>; busy: boolean };

/** What the app's page in front offers: a code with its workspace, or `coming` while it makes one. */
async function onAppPage() {
  const tab = await currentTab();
  if (!tab || tab.id === undefined || tab.pendingUrl || tab.incognito || !pairingPage(tab.url)) return;
  const [top] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const el = document.querySelector<HTMLElement>("[data-agentes-browser-pairing]");
      return el
        ? { url: location.href, text: el.dataset.agentesBrowserPairing ?? "", workspace: el.dataset.workspace ?? "" }
        : null;
    },
  });
  const result = top?.result;
  if (!result || top?.frameId !== 0 || tab.url !== result.url) return;
  if (!result.text) return "coming";
  if (!suggestedPairing(result.url, result.text)) return;
  return { pairing: result.text, workspace: result.workspace.slice(0, 100) };
}

/** A server's own way to connect this browser: its Devices, signed in there, or how to go on in the desktop app. */
const openServer = (server: string) => chrome.tabs.create({ url: `${server}${CONNECT_BROWSER_PATH}` });

/**
 * Not connected yet. The app does the rest: its page hands over the code, and the person confirms here beside the
 * server's address. This panel only has to find out which server is theirs. A code can also be pasted.
 */
function Pair({ run, busy }: Controls) {
  const [seen, setSeen] = useState<{ offer: Awaited<ReturnType<typeof onAppPage>>; url?: string }>();
  const [manual, setManual] = useState(false);
  useEffect(() => {
    let n = 0;
    let given: string | undefined;
    const read = async () => {
      const turn = ++n;
      const [offer, tab] = await Promise.all([onAppPage().catch(() => undefined), currentTab()]);
      if (turn !== n) return;
      setSeen({ offer, url: tab?.url });
      // A new code asks at once. The one already seen leaves a person who chose to type where they are.
      const code = offer === "coming" ? undefined : offer?.pairing;
      if (code && code !== given) setManual(false);
      given = code ?? given;
    };
    const again = (message: { type: string }) => {
      if (message.type === "pairing-gesture") void read();
    };
    const turned = () => void read();
    chrome.runtime.onMessage.addListener(again);
    chrome.tabs.onActivated.addListener(turned);
    turned();
    return () => {
      n++;
      chrome.runtime.onMessage.removeListener(again);
      chrome.tabs.onActivated.removeListener(turned);
    };
  }, []);
  if (manual) return <Manual run={run} busy={busy} back={() => setManual(false)} />;
  const offer = seen?.offer;
  const pair = offer && offer !== "coming" ? parsePairing(offer.pairing) : null;
  const server = appServer(seen?.url) ?? CLOUD_SERVER;
  const other = (
    <Button variant="ghost" size="sm" disabled={busy} onClick={() => setManual(true)}>
      {t("manualCode")}
    </Button>
  );
  return (
    <div className="step">
      <h1>{t("pair")}</h1>
      {!seen || offer === "coming" ? (
        <PixelSpinner />
      ) : offer && pair ? (
        <>
          <p>
            <strong>
              <bdi>{offer.workspace}</bdi>
            </strong>
            <br />
            <bdi className="site">{pair.server}</bdi>
          </p>
          <div className="actions">
            <Button
              variant="primary"
              loading={busy}
              onClick={() => void run({ type: "pair", pairing: offer.pairing, name: t("browser") }, pair.server)}
            >
              {t("connect")}
            </Button>
            {other}
          </div>
        </>
      ) : connectingPage(seen.url) ? (
        <>
          <p>{t("beside")}</p>
          <div className="actions">{other}</div>
        </>
      ) : (
        <>
          <p>{t("where")}</p>
          <div className="actions actions--wide">
            <Button variant="primary" block onClick={() => void openServer(server)}>
              {server === CLOUD_SERVER ? t("cloud") : <bdi>{new URL(server).host}</bdi>}
            </Button>
            <Button block onClick={() => setManual(true)}>
              {t("ownServer")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setManual(true)}>
              {t("haveCode")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** One field for what a person has at hand: their server's address, or the text with a code the app gave them. */
function Manual({ run, busy, back }: Controls & { back: () => void }) {
  const [text, setText] = useState("");
  const [checked, setChecked] = useState(false);
  const pair = parsePairing(text);
  const server = pair ? null : serverAddress(text);
  const found = pair?.server ?? server;
  return (
    <>
      <h1>{t("pair")}</h1>
      <form
        className="ac-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (pair) void run({ type: "pair", pairing: text, name: t("browser") }, pair.server);
          else if (server) void openServer(server).then(back);
          else setChecked(true);
        }}
      >
        <Field
          label={t("address")}
          id="pairing"
          example={found ? <bdi>{found}</bdi> : t("either")}
          error={checked && !found && text.trim() ? t(pairingIssue(text)) : undefined}
        >
          <Input
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            // The code is a secret for the few minutes it lasts. An address is not.
            type={text.includes("acbp_") ? "password" : "text"}
            disabled={busy}
            placeholder="chat.example.com"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              // Said at once for what was pasted. While typing, only once they ask to go on.
              setChecked((e.nativeEvent as InputEvent).inputType === "insertFromPaste");
            }}
          />
        </Field>
        <Button type="submit" variant="primary" block disabled={!text.trim()} loading={busy}>
          {t(pair ? "connect" : "continue")}
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={back}>
          {t("back")}
        </Button>
      </form>
    </>
  );
}

/** Open the app where its owner is signed in. The browser device token is never put in a URL or used as an app session. */
async function openApp(server: string, profile: Profile, agentId?: string) {
  const url = appAddress(server, profile, agentId);
  const existing = (await chrome.tabs.query({ url: permissionPattern(server), windowType: "normal" })).find(
    (tab) => !tab.incognito && tab.url === url,
  );
  if (existing?.id !== undefined) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else await chrome.tabs.create({ url });
}

const clock = new Intl.DateTimeFormat(undefined, { hour: clockHour(navigator.language), minute: "2-digit" });
function Recent({ view, profile }: { view: View; profile: Profile }) {
  const steps = view.recent.filter((step) => !view.prompt || step.state !== "working");
  if (!steps.length) return null;
  return (
    <Disclosure summary={t("recent")}>
      <Stack as="ol" gap={2} className="recent">
        {steps.map((s) => {
          const failure = s.state === "working" || s.state === "done" ? null : t(s.state);
          const who = profile.agents.length > 1 ? profile.agents.find((a) => a.id === s.agentId) : null;
          return (
            <Row as="li" gap={2} key={`${s.agentId}-${s.at}-${s.action}`}>
              {s.state === "working" ? (
                <PixelSpinner size={14} label={t("working")} />
              ) : (
                <Icon name={failure ? "alert" : "check"} tone={failure ? "danger" : "ok"} size={14} />
              )}
              <Fill as="span">
                {who && (
                  <>
                    <bdi>{who.name}</bdi> ·{" "}
                  </>
                )}
                {t(s.action)}
                {failure ? ` · ${failure}` : null}
              </Fill>
              <time dateTime={new Date(s.at).toISOString()}>{clock.format(s.at)}</time>
            </Row>
          );
        })}
      </Stack>
    </Disclosure>
  );
}

function DeviceSettings({
  view,
  server,
  busy,
  run,
  back,
}: { view: View; server: string; back: () => void } & Controls) {
  const [confirm, setConfirm] = useState(false);
  const { profile, tabs } = view;
  const previous = useRef<HTMLButtonElement>(null);
  useEffect(() => previous.current?.focus(), []);
  return (
    <Stack gap={6} className="settings">
      {profile && (
        <Row>
          <Button ref={previous} variant="ghost" size="sm" icon="chevronLeft" onClick={back}>
            {t("back")}
          </Button>
        </Row>
      )}
      <PageHeader title={t("settings")} />
      {tabs.length > 0 && (
        <div>
          <GroupHeading title={t("sharing")} count={tabs.length} />
          <SettingRows>
            {tabs.map((tab) => {
              const name = profile?.agents.find((a) => a.id === tab.agentId)?.name;
              const host = new URL(tab.origin).host;
              return (
                <SettingRow
                  key={tab.handle}
                  title={<bdi>{tab.title || host}</bdi>}
                  status={
                    <>
                      <bdi>{host}</bdi> · <bdi>{name}</bdi>
                    </>
                  }
                >
                  <CloseButton
                    label={`${t("stop")} · ${tab.title || host}`}
                    disabled={busy}
                    onClick={() => void run({ type: "unshare", handle: tab.handle })}
                  />
                </SettingRow>
              );
            })}
          </SettingRows>
        </div>
      )}
      {profile && <Recent view={view} profile={profile} />}
      <SettingRows>
        {profile && <SettingRow title={<bdi>{profile.name}</bdi>} status={<bdi>{profile.workspace}</bdi>} />}
        <SettingRow title={t("server")} status={<bdi>{server}</bdi>} />
        {profile && <SettingRow title={t("manage")} onOpen={() => void openApp(server, profile)} />}
      </SettingRows>
      {confirm ? (
        <Stack gap={3}>
          <Alert tone="neutral" icon="info">
            <b>{t("disconnectTitle")}</b> {t("disconnectInfo")}
          </Alert>
          <div className="ac-acts">
            <Button variant="danger" loading={busy} onClick={() => void run({ type: "disconnect" })}>
              {t("disconnect")}
            </Button>
            <Button disabled={busy} onClick={() => setConfirm(false)}>
              {t("cancel")}
            </Button>
          </div>
        </Stack>
      ) : (
        <Row wrap>
          {profile && !profile.paused && (
            <Button icon="pause" disabled={busy} onClick={() => void run({ type: "pause", paused: true }).then(back)}>
              {t("pause")}
            </Button>
          )}
          <Button variant="ghost" icon="trash" onClick={() => setConfirm(true)}>
            {t("disconnect")}
          </Button>
        </Row>
      )}
    </Stack>
  );
}

function Scene({
  agent,
  view,
  children,
  stage,
}: {
  agent?: BrowserAgent;
  view: View;
  stage: string;
  children: ReactNode;
}) {
  const copy = useRef<HTMLDivElement>(null);
  const look = normalizeAppearance(agent?.appearance);
  const working = view.recent.some((a) => a.agentId === agent?.id && a.state === "working");
  const state = view.profile?.paused ? "sleeping" : view.prompt ? "waiting" : working ? "thinking" : "idle";
  return (
    <>
      <BrowserSky copy={copy} color={look.color ?? "sky"} paused={state === "sleeping"} stage={stage} />
      <section className="scene">
        <div className="portrait" data-gaze="">
          <Avatar
            className="face"
            kind="agent"
            name={agent?.name ?? "agentes.chat"}
            size="xl"
            state={state}
            appearance={look}
          />
        </div>
        <div className="step" key={stage} ref={copy}>
          {children}
        </div>
      </section>
    </>
  );
}

function Home({
  view,
  server,
  profile,
  busy,
  run,
  settings,
  button,
}: Controls & {
  view: View;
  server: string;
  profile: Profile;
  settings: () => void;
  button: React.RefObject<HTMLButtonElement | null>;
}) {
  const [selected, setSelected] = useState("");
  const { prompt, tabs } = view;
  const tab = useCandidate(server);
  const current = tabs.find((g) => g.tabId === tab?.tabId);
  const id = prompt?.agentId ?? current?.agentId ?? (selected || tabs[0]?.agentId);
  const agent = profile.agents.find((a) => a.id === id) ?? profile.agents[0];
  const stage = !agent
    ? "choose"
    : profile.paused
      ? "paused"
      : (prompt?.id ?? `${agent.id}-${tab?.tabId}-${tabs.length}`);
  return (
    <>
      <header>
        {!profile.paused && (prompt || tabs.length > 0) && (
          <Button
            variant="ghost"
            size="sm"
            icon="pause"
            disabled={busy}
            onClick={() => void run({ type: "pause", paused: true })}
          >
            {t("pause")}
          </Button>
        )}
        {!prompt && (
          <Button
            ref={button}
            variant="ghost"
            icon="settings"
            iconOnly
            aria-label={t("settings")}
            title={t("settings")}
            onClick={settings}
          />
        )}
      </header>
      <Scene agent={agent} view={view} stage={stage}>
        {!agent ? (
          <>
            <h1>{t("ready")}</h1>
            <p>{t("pick")}</p>
            <div className="actions">
              <Button variant="primary" onClick={() => void openApp(server, profile)}>
                {t("agent")}
              </Button>
            </div>
          </>
        ) : profile.paused ? (
          <>
            <h1>{t("inControl")}</h1>
            <p>{t("manual")}</p>
            <div className="actions">
              <Button variant="primary" loading={busy} onClick={() => void run({ type: "pause", paused: false })}>
                {t("resume")}
              </Button>
            </div>
          </>
        ) : prompt && agent.id === prompt.agentId ? (
          <Approval activeId={tab?.tabId} prompt={prompt} agent={agent} run={run} busy={busy} />
        ) : (
          <Sharing
            tab={tab}
            current={current}
            view={view}
            profile={profile}
            agent={agent}
            select={setSelected}
            busy={busy}
            run={run}
            openApp={() => void openApp(server, profile, agent.id)}
            settings={settings}
          />
        )}
      </Scene>
    </>
  );
}

function Panel() {
  const [view, setView] = useState<View>();
  const [issue, setIssue] = useState<Issue>();
  const [settings, setSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const listener = (msg: { type: string; value: View }, sender: chrome.runtime.MessageSender) => {
      if (sender.id === chrome.runtime.id && msg.type === "state") {
        setView(msg.value);
        if (!msg.value.server || msg.value.prompt) {
          setSettings(false);
          setIssue(undefined);
        }
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    void ask({ type: "view" }).then(setView, () => setIssue("offline"));
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);
  const run: Controls["run"] = async (message, url) => {
    setBusy(true);
    setIssue(undefined);
    try {
      // Request optional host access in the actual button gesture, before any asynchronous boundary.
      if (url && !(await chrome.permissions.request({ origins: [permissionPattern(url)] }))) {
        if (message.type === "decide") await ask({ ...message, allow: false });
        throw new Problem("refused");
      }
      const next = await ask(message);
      setView(next);
      if (!next.server) setSettings(false);
    } catch (error) {
      setIssue(error instanceof Problem ? error.issue : "offline");
    } finally {
      setBusy(false);
    }
  };
  const error = issue ?? view?.notice;
  const controls = { run, busy };
  const offline = error === "revoked" || error === "disconnected";
  const back = () => {
    setSettings(false);
    requestAnimationFrame(() => button.current?.focus());
  };
  useEffect(() => {
    const leave = () => setGaze(null);
    const look = (event: PointerEvent) => {
      if (event.pointerType === "mouse") setGaze({ x: event.clientX, y: event.clientY });
    };
    window.addEventListener("pointermove", look);
    window.addEventListener("blur", leave);
    document.documentElement.addEventListener("pointerleave", leave);
    return () => {
      window.removeEventListener("pointermove", look);
      window.removeEventListener("blur", leave);
      document.documentElement.removeEventListener("pointerleave", leave);
      leave();
    };
  }, []);
  return (
    <main>
      {error && (
        <Notice
          tone={offline ? "neutral" : "danger"}
          icon={offline ? "info" : "alert"}
          action={
            (!view || view.server) && (
              <Button
                variant="ghost"
                icon="refresh"
                size="sm"
                loading={busy}
                onClick={() =>
                  view
                    ? void run({ type: "refresh" }, error === "access" ? view.server : undefined)
                    : void run({ type: "view" })
                }
              >
                {t("refresh")}
              </Button>
            )
          }
        >
          {t(error)}
        </Notice>
      )}
      {!view || (view.server && !view.profile && !error) ? (
        !error && <PixelSpinner />
      ) : !view.server ? (
        <Scene view={view} stage="pair">
          <Pair {...controls} />
        </Scene>
      ) : settings || !view.profile ? (
        <DeviceSettings {...controls} view={view} server={view.server} back={back} />
      ) : (
        <Home
          {...controls}
          view={view}
          profile={view.profile}
          server={view.server}
          button={button}
          settings={() => setSettings(true)}
        />
      )}
    </main>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<Panel />);
