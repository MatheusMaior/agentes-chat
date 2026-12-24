import { type BrowserOffer, DEVICE_LIMITS } from "@agenteschat/adapters/browser-device";
import type { ExtensionState } from "@agenteschat/client/lib/browser-extension";
import { deviceApi, exchange } from "./link";
import {
  type Activity,
  type Credential,
  type Issue,
  type Message,
  Problem,
  type Profile,
  type Prompt,
  pairingPage,
  parsePairing,
  permissionPattern,
  type View,
  validOffer,
} from "./protocol";
import { TabIndicators } from "./tab-indicators";
import { hide, Tabs } from "./tabs";

const panel = chrome.runtime.getURL("panel.html");
const indicators = new TabIndicators();
const issue = (error: unknown): Issue => (error instanceof Problem ? error.issue : "offline");
const permits = (url: string) => chrome.permissions.contains({ origins: [permissionPattern(url)] });
let current: Session | undefined;
let notice: Issue | undefined;
let pairing = false;

function view(): View {
  return {
    server: current?.credential.server,
    profile: current?.profile,
    online: current?.online ?? false,
    tabs: current?.tabs.shared ?? [],
    prompt: current?.question?.prompt,
    workingTab: current?.workingTab,
    recent: current?.recent ?? [],
    notice,
  };
}
/** What a page of the app learns: a browser's id only on its own server. */
const here = (origin: string): ExtensionState =>
  current
    ? { state: "connected", browser: current.credential.server === origin ? current.profile?.id : undefined }
    : { state: "ready" };
let told: string | undefined;
/** The app's open pages follow a browser that connects or disconnects. */
async function tell() {
  const now = current ? `${current.credential.server} ${current.profile?.id ?? ""}` : "";
  if (now === told) return;
  told = now;
  for (const tab of await chrome.tabs.query({})) {
    const page = pairingPage(tab.url);
    if (page && tab.id !== undefined)
      void chrome.tabs.sendMessage(tab.id, { type: "here", value: here(page.origin) }).catch(() => {});
  }
}
/** The app's page finds out that the extension is here, a page already open when it was installed too. */
function greet(tab: chrome.tabs.Tab) {
  if (tab.id !== undefined && !tab.incognito && pairingPage(tab.url))
    void chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["bridge.js"] }).catch(() => {});
}
function publish() {
  void tell();
  const snapshot = view();
  const acting = !snapshot.prompt && !snapshot.profile?.paused && !!current?.acting;
  const text = snapshot.prompt
    ? "!"
    : snapshot.profile?.paused
      ? "Ⅱ"
      : acting
        ? "..."
        : snapshot.tabs.length
          ? String(snapshot.tabs.length)
          : "";
  void chrome.action.setBadgeText({ text });
  void chrome.action.setBadgeBackgroundColor({ color: snapshot.prompt ? "#9a5b00" : acting ? "#1a7f37" : "#0063d1" });
  // No messages, prompts, screenshots or credentials are stored with the cleanup list.
  void chrome.storage.session.set({ cleanup: current?.tabs.cleanup ?? [] });
  void chrome.runtime.sendMessage({ type: "state", value: snapshot }).catch(() => {});
}

class Session {
  readonly lifetime = new AbortController();
  readonly api;
  readonly tabs;
  profile?: Profile;
  online = false;
  recent: Activity[] = [];
  question?: { prompt: Prompt; answer: (allow: boolean) => void };
  private job?: { agentId: string; handle?: string; destination?: string };
  get workingTab() {
    return this.job?.handle;
  }
  /** An agent's command is running here. Its tabs can be in the background, so the toolbar shows it. */
  get acting() {
    return !!this.job;
  }
  private polling = false;
  private updatingPause = false;
  private retry?: ReturnType<typeof setTimeout>;

  constructor(
    readonly credential: Credential,
    private localPause = false,
  ) {
    this.api = deviceApi(credential, this.lifetime.signal);
    this.tabs = new Tabs(credential.server, indicators, () => {
      if (this === current) publish();
    });
  }
  private cancel() {
    this.job = undefined;
    this.question?.answer(false);
    this.recent = [];
  }
  async sync() {
    if (this.updatingPause) return;
    const profile = await this.api.status();
    if (this !== current || this.updatingPause) return;
    if (this.localPause && !profile.paused) {
      profile.paused = true;
      await this.api.pause(true);
    }
    if (this !== current || this.updatingPause) return;
    const ids = profile.paused ? [] : profile.agents.map((a) => a.id);
    if (this.job && !ids.includes(this.job.agentId)) this.cancel();
    this.recent = this.recent.filter((step) => ids.includes(step.agentId));
    this.profile = profile;
    this.online = true;
    notice = undefined;
    await this.tabs.clear(ids);
    publish();
  }
  /** A short long-poll keeps the worker responsive, including while someone decides in the panel. */
  async listen() {
    if (this.polling || this !== current) return;
    this.polling = true;
    clearTimeout(this.retry);
    try {
      if (!(await permits(this.credential.server))) throw new Problem("access");
      await this.sync();
      while (this === current) {
        const { offer } = await this.api.poll();
        if (this !== current) break;
        // A change to the profile wakes the poll. The server separately checks every offer and begin. A poll that
        // answered while the worker counted itself offline, as after a change to site access, proves it is back.
        if (!offer || !this.online || this.profile?.paused || !this.profile?.agents.some((a) => a.id === offer.agentId))
          await this.sync();
        if (offer && this === current) void this.perform(offer).catch(() => {});
      }
    } catch (error) {
      if (this !== current) return;
      if (issue(error) === "revoked") {
        await this.forget("revoked");
        return;
      }
      this.online = false;
      notice = issue(error);
      this.cancel();
      await this.tabs.clear();
      publish();
      this.retry = setTimeout(() => void this.listen(), issue(error) === "slow" ? 30_000 : 5000);
    } finally {
      this.polling = false;
    }
  }
  private confirm(prompt: Prompt) {
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => answer(false), Math.max(0, prompt.expiresAt - Date.now()));
      const answer = (allow: boolean) => {
        if (this.question?.prompt.id !== prompt.id) return;
        clearTimeout(timer);
        this.question = undefined;
        publish();
        resolve(allow && Date.now() < prompt.expiresAt);
      };
      this.question = { prompt, answer };
      publish();
    });
  }
  private async perform(offer: BrowserOffer) {
    const command = this.profile && validOffer(offer, this.profile);
    const agent = this.profile?.agents.find((a) => a.id === offer.agentId);
    if (!command || !agent || this.job || !this.online) {
      await this.api.answer(offer.id, { ok: false, text: "Browser control is unavailable." });
      return;
    }
    const job = {
      agentId: offer.agentId,
      handle: "tab" in command ? command.tab : undefined,
      destination: "url" in command ? command.url : undefined,
    };
    this.job = job;
    const active = () =>
      this === current && this.job === job && this.online && !this.profile?.paused && offer.expiresAt > Date.now();
    const activity: Activity = { agentId: job.agentId, at: Date.now(), action: command.action, state: "working" };
    // A short, in-memory list of verbs only. No field values, URLs, page contents or screenshots.
    if (command.action !== "tabs") {
      this.recent = [...this.recent.slice(-4), activity];
    }
    publish();
    try {
      const { answer, state, capture } = await this.tabs.run({
        offer: { ...offer, command },
        agent,
        approve: (prompt) => (active() ? this.confirm(prompt) : Promise.resolve(false)),
        begin: () => this.api.begin(offer.id),
        active,
      });
      if (this !== current) return;
      if (capture) notice = "capture";
      // The next offer can arrive before the HTTP acknowledgement for this answer. The gesture is already over.
      const reply = active() ? answer : { ok: false, text: "The person stopped sharing this tab." };
      if (this.job === job) this.job = undefined;
      await this.api.answer(offer.id, reply);
      activity.state = state;
    } catch (error) {
      activity.state = "stopped";
      if (issue(error) === "revoked" && this === current) await this.forget("revoked");
    } finally {
      if (this.job === job) {
        this.job = undefined;
        this.question?.answer(false);
      }
      if (this === current) publish();
    }
  }

  /**
   * The person limited the extension's site access in the browser. Every site goes at once, even when the app and the
   * sites of their own choice stay, so ask the browser what the extension still reaches.
   */
  async removed() {
    if (!(await permits(this.credential.server))) {
      this.online = false;
      notice = "access";
      this.cancel();
      await this.tabs.clear();
      publish();
      return;
    }
    for (const g of this.tabs.shared) {
      if (!(await permits(g.origin))) await this.handle({ type: "unshare", handle: g.handle });
    }
  }

  async pause(paused: boolean) {
    if (!this.profile || this.updatingPause) throw new Problem("unavailable");
    this.updatingPause = true;
    try {
      if (paused) {
        this.localPause = true;
        this.profile.paused = true;
        this.cancel();
        publish();
        await Promise.all([chrome.storage.local.set({ paused: true }), this.tabs.clear()]);
      }
      await this.api.pause(paused);
      if (!paused && current === this) {
        await chrome.storage.local.set({ paused: false });
        this.profile.paused = false;
        this.localPause = false;
      }
    } finally {
      this.updatingPause = false;
      publish();
    }
  }
  cancelPromptForTab(id: number) {
    if (this.question && this.job?.handle && this.tabs.byId(id)?.handle === this.job.handle) this.cancel();
  }
  async forget(reason?: Issue) {
    if (this !== current) return;
    pairing = true;
    current = undefined;
    clearTimeout(this.retry);
    this.lifetime.abort();
    this.cancel();
    notice = reason;
    publish();
    try {
      await Promise.all([chrome.storage.local.remove(["credential", "paused"]), this.tabs.clear()]);
      if (reason !== "revoked") {
        try {
          await this.api.disconnect();
        } catch {
          notice = "disconnected";
        }
      }
    } finally {
      pairing = false;
      publish();
    }
  }
  async handle(message: Exclude<Message, { type: "pair" }>) {
    switch (message.type) {
      case "refresh":
        if (!(await permits(this.credential.server))) throw new Problem("access");
        await this.sync();
        void this.listen();
        break;
      case "watch": {
        const watching = () => this === current && !!this.profile && !this.profile.paused && !this.question;
        await this.tabs.reveal(message.handle, watching);
        break;
      }
      case "reveal": {
        const pending = () => this.question?.prompt.id === message.id;
        if (!pending() || !this.job?.handle) throw new Problem("expired");
        await this.tabs.reveal(this.job.handle, pending);
        break;
      }
      case "decide":
        if (this.question?.prompt.id !== message.id) throw new Problem("expired");
        this.question.answer(message.allow === true);
        break;
      case "share": {
        await this.sync();
        const agent = this.profile?.agents.find((a) => a.id === message.agentId);
        if (!agent || !this.online || this.profile?.paused) throw new Problem("unavailable");
        await this.tabs.share(
          message.tabId,
          message.origin,
          agent,
          () =>
            this === current &&
            !!this.profile?.agents.some((a) => a.id === agent.id) &&
            !this.profile?.paused &&
            this.online,
          true,
        );
        break;
      }
      case "unshare":
        if (this.job?.handle === message.handle) this.cancel();
        await this.tabs.unshare(message.handle);
        break;
      case "pause":
        await this.pause(message.paused);
        break;
      case "disconnect":
        await this.forget();
        break;
    }
    return view();
  }
}

async function restore() {
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  await indicators.restore();
  const { cleanup } = await chrome.storage.session.get("cleanup");
  if (Array.isArray(cleanup)) await Promise.all(cleanup.map((g) => hide(g)));
  const { credential, paused } = await chrome.storage.local.get<{ credential?: Credential; paused?: boolean }>([
    "credential",
    "paused",
  ]);
  if (credential) {
    current = new Session(credential, paused === true);
    void current.listen();
  }
  publish();
  if (!(await chrome.alarms.get("reconnect"))) await chrome.alarms.create("reconnect", { periodInMinutes: 1 });
}
const ready = restore();

async function receive(message: Message) {
  await ready;
  if (message.type === "view") return view();
  if (message.type === "pair") {
    const pair = parsePairing(message.pairing);
    const name = message.name.trim();
    if (!pair || !name || name.length > DEVICE_LIMITS.name) throw new Problem("code");
    if (current || pairing) throw new Problem("unavailable");
    pairing = true;
    try {
      const { server, code } = pair;
      if (!(await permits(server))) throw new Problem("access");
      const { browser, token } = await exchange(server, code, name);
      const credential = { server, token };
      await chrome.storage.local.set({ credential, paused: false });
      current = new Session(credential);
      current.profile = { ...browser, paused: false };
      current.online = true;
      notice = undefined;
      publish();
      void current.listen();
    } finally {
      pairing = false;
    }
    return view();
  }
  const session = current;
  if (!session) throw new Problem("revoked");
  try {
    return await session.handle(message);
  } catch (error) {
    if (issue(error) === "revoked") await session.forget("revoked");
    throw error;
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  // A page can only relinquish its own grant. Only the extension UI can approve, pair or resume.
  if (message?.type === "takeOver" && sender.tab?.id !== undefined && sender.frameId === 0) {
    if (current?.tabs.owned(message.handle, sender.tab.id, sender.documentId)) void current.pause(true).catch(() => {});
    return;
  }
  // The app's own page, through bridge.js: it can open the panel on the person's click and learn whether this browser
  // is connected. Nothing it says pairs or allows anything.
  const page = sender.frameId === 0 ? pairingPage(sender.tab?.url) : null;
  if (page && message?.type === "open" && sender.tab) {
    openPanel(sender.tab.windowId);
    return;
  }
  if (page && message?.type === "hello") {
    void ready.then(() => reply(here(page.origin)));
    return true;
  }
  if (sender.url !== panel || !message || typeof message.type !== "string") return;
  void receive(message).then(
    (value) => reply({ ok: true, value }),
    (error) => reply({ ok: false, issue: issue(error) }),
  );
  return true;
});
chrome.runtime.onStartup.addListener(() => void ready.then(() => current?.listen()));
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "reconnect") void ready.then(() => current?.listen());
});
chrome.tabs.onRemoved.addListener((id) => {
  const grant = current?.tabs.byId(id);
  if (grant) void current?.handle({ type: "unshare", handle: grant.handle });
});
chrome.runtime.onInstalled.addListener(() => void chrome.tabs.query({}).then((tabs) => tabs.forEach(greet)));
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.url || change.status === "complete") greet(tab);
  if (change.status === "loading" || change.url) current?.cancelPromptForTab(id);
  void current?.tabs.changedTab(id, change, tab);
});
chrome.permissions.onRemoved.addListener(({ origins }) => {
  if (origins?.length) void current?.removed();
});
// The person allowed the app's site again in the browser: reconnect now rather than at the next retry.
chrome.permissions.onAdded.addListener(({ origins }) => {
  if (origins?.length && notice === "access") void current?.handle({ type: "refresh" }).catch(() => {});
});

let windowId: number | undefined;
async function detached() {
  if (windowId !== undefined) {
    try {
      await chrome.windows.update(windowId, { focused: true });
      return;
    } catch {
      windowId = undefined;
    }
  }
  const win = await chrome.windows.create({ type: "popup", url: panel, width: 410, height: 760, focused: true });
  windowId = win?.id;
}
chrome.windows.onRemoved.addListener((id) => {
  if (id === windowId) windowId = undefined;
});
/** open() needs the original click. Several Chromium browsers do not expose a side panel. */
function openPanel(windowId: number) {
  if (chrome.sidePanel?.open) void chrome.sidePanel.open({ windowId }).catch(detached);
  else void detached();
}
chrome.action.onClicked.addListener((tab) => {
  openPanel(tab.windowId);
  void ready.then(() => {
    publish();
    if (!current) void chrome.runtime.sendMessage({ type: "pairing-gesture" }).catch(() => {});
  });
});
