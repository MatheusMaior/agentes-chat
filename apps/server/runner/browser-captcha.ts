import { createHash, randomUUID } from "node:crypto";
import {
  type BrowserCaptchaApplyRequest,
  type BrowserCaptchaDescriptor,
  type BrowserCaptchaKind,
  isObject,
  type MachineReplies,
} from "@agenteschat/adapters/machine-protocol";
import type { StreamSocket } from "./browser";
import { type Cdp, openCdp } from "./browser-layout";

export const CAPTCHA_BINDING_MS = 90_000;
const BRIDGE_MS = 8_000;
const MAX_FRAMES = 64;
const INSTANCE_ATTRIBUTE = "data-agentes-captcha-instance";

export interface CaptchaBridge {
  open(
    targetId: string,
    signal?: AbortSignal,
  ): { wsUrl: string; connect: (url: string) => StreamSocket; signal?: AbortSignal };
}

/** Everything needed to find the same widget again on a new private DevTools connection. */
export interface CaptchaObservation {
  targetId: string;
  documentLoaderId: string;
  providerFrameId: string | null;
  providerLoaderId: string | null;
  descriptor: BrowserCaptchaDescriptor;
}

interface Frame {
  id: string;
  loaderId: string;
  url: string;
}

interface Candidate {
  kind: BrowserCaptchaKind;
  sitekey: string;
  action?: string;
  providerUrl?: string;
  providerObjectId?: string;
  submit?: true;
  applicable: boolean;
  cleared: boolean;
  instance?: string;
  response?: { objectId?: string };
}

/**
 * The top document owns the provider's hidden response field. Its live provider frame is evidence of a visible
 * standard challenge; merely loading a provider script or having a provider-like class is not. ReCAPTCHA v3 is
 * recognized only by its render key and one literal action on one form's submission path.
 */
const V3_SITEKEYS = `() => {
  const keys = new Set();
  for (const script of document.querySelectorAll('script[src]')) {
    try {
      const u = new URL(script.src);
      if ((u.hostname === 'google.com' || u.hostname.endsWith('.google.com')) && u.pathname === '/recaptcha/api.js') {
        const key = u.searchParams.get('render');
        if (key) keys.add(key);
      }
    } catch {}
  }
  return [...keys];
}`;

const V3_ACTION = String.raw`() => {
  const actions = new Set();
  for (const script of [...document.querySelectorAll('script:not([src])')].slice(0, 32)) {
    for (const match of (script.textContent || '').slice(0, 100_000).matchAll(/\.execute\([^,]+,\s*\{\s*action\s*:\s*\\?"([^"\\]+)\\?"/g)) {
      if (match[1].length <= 128) actions.add(match[1]);
    }
  }
  return actions.size === 1 ? [...actions][0] : null;
}`;

const DISCOVER_SCRIPT = String.raw`(() => {
  const text = (v, max) => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : '';
  const provider = (raw) => {
    try {
      const u = new URL(raw);
      const host = u.hostname.toLowerCase();
      if ((host === 'hcaptcha.com' || host.endsWith('.hcaptcha.com')) && (u.pathname.startsWith('/captcha/') || u.pathname.endsWith('/static/hcaptcha.html'))) return 'hcaptcha_standard';
      if (/(^|\.)google\.[a-z.]+$/.test(host) || host === 'recaptcha.net' || host.endsWith('.recaptcha.net')) {
        if (u.pathname.includes('/recaptcha/') && u.pathname.endsWith('/anchor')) return 'recaptcha_v2';
      }
      if (host === 'challenges.cloudflare.com' && /turnstile|challenge-platform/.test(u.pathname)) return 'turnstile';
    } catch {}
    return null;
  };
  const shown = (e) => {
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    return r.width >= 16 && r.height >= 16 && s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
  };
  const roots = [...document.querySelectorAll('[data-sitekey]')].slice(0, 32);
  const out = [];
  let providerFrame = false;
  const v3Keys = new Set(__V3_SITEKEYS__);
  for (const frame of document.querySelectorAll('iframe')) if (provider(frame.src)) providerFrame = true;
  for (const root of roots) {
    const hcaptcha = root.classList.contains('h-captcha');
    const turnstile = root.classList.contains('cf-turnstile');
    const recaptcha = root.classList.contains('g-recaptcha');
    if (!hcaptcha && !turnstile && !recaptcha) continue;
    const sitekey = text(root.getAttribute('data-sitekey'), 512);
    if (!sitekey) continue;
    let kind = hcaptcha ? 'hcaptcha_standard' : turnstile ? 'turnstile' : 'recaptcha_v2';
    const action = text(root.getAttribute('data-action'), 128);
    if (recaptcha && action) {
      const v3 = [...document.querySelectorAll('script[src]')].some((s) => {
        try {
          const u = new URL(s.src);
          return u.pathname.endsWith('/recaptcha/api.js') && u.searchParams.get('render') === sitekey;
        } catch { return false; }
      });
      if (v3) kind = 'recaptcha_v3';
    }
    const name = hcaptcha ? 'h-captcha-response' : turnstile ? 'cf-turnstile-response' : 'g-recaptcha-response';
    const owned = root.querySelector('textarea[name="' + name + '"],input[name="' + name + '"]');
    // Providers may put the response field beside the widget in the same form, not under its data-sitekey element.
    const form = root.closest('form');
    // Outside the widget root, only one same-kind response field in its form may be associated with this widget.
    const scope = form || document;
    const associated = owned ? [] : [...scope.querySelectorAll('textarea[name="' + name + '"],input[name="' + name + '"]')].slice(0, 8);
    const response = owned || (associated.length === 1 ? associated[0] : null);
    let providerUrl;
    let providerFrameObject;
    if (kind !== 'recaptcha_v3') {
      for (const frame of root.querySelectorAll('iframe')) {
        if (shown(frame) && provider(frame.src) === (recaptcha ? 'recaptcha_v2' : kind)) {
          providerUrl = frame.src;
          providerFrameObject = frame;
          break;
        }
      }
    }
    out.push({
      kind, sitekey, action: action || undefined, providerUrl, providerFrameObject,
      applicable: !!response && (kind === 'recaptcha_v3' || !!providerUrl),
      cleared: associated.length === 1 && kind !== 'recaptcha_v3' && !providerUrl,
      instance: response && response.getAttribute('data-agentes-captcha-instance') || undefined,
      response,
    });
  }
  if (v3Keys.size === 1 && document.forms.length === 1) {
    const action = __V3_ACTION__;
    if (action) out.push({
      kind: 'recaptcha_v3', sitekey: [...v3Keys][0], action, submit: true,
      applicable: true, cleared: false,
    });
  }
  return { candidates: out.slice(0, 32), providerFrame };
})()`
  .replace("__V3_SITEKEYS__", `(${V3_SITEKEYS})()`)
  .replace("__V3_ACTION__", `(${V3_ACTION})()`);

const WRITE_RESPONSE = `function(token) {
  if (!this || !/^(TEXTAREA|INPUT)$/.test(this.tagName) || !this.isConnected) return false;
  const proto = this.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(this, token);
  this.dispatchEvent(new Event('input', { bubbles: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return this.isConnected && this.value === token;
}`;

/** The main-world call returns before the site's async submit handler consumes the artifact. It is restored at once. */
const APPLY_V3 = `function(sitekey, action, token) {
  const execute = this.execute;
  const api = this;
  try {
    api.execute = function(key, options) {
      if (key !== sitekey || options.action !== action) return Promise.reject(new Error('challenge'));
      return Promise.resolve(token);
    };
    if (document.forms.length !== 1) return false;
    document.forms[0].requestSubmit();
    return true;
  } catch {
    return false;
  } finally {
    api.execute = execute;
  }
}`;

export function captchaFingerprint(d: Omit<BrowserCaptchaDescriptor, "widget">, widgetId: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ version: 1, ...d, widgetId }))
    .digest("hex");
}

function flatten(raw: unknown): Frame[] {
  const out: Frame[] = [];
  const walk = (node: unknown) => {
    const f = isObject(node) && isObject(node.frame) ? node.frame : null;
    if (f && typeof f.id === "string" && typeof f.loaderId === "string" && typeof f.url === "string") {
      out.push({ id: f.id, loaderId: f.loaderId, url: f.url });
      for (const child of Array.isArray(f.childFrames) ? f.childFrames : []) walk(child);
    }
  };
  walk(isObject(raw) ? raw.frameTree : null);
  return out.slice(0, MAX_FRAMES);
}

function origin(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

function frameAddress(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    return u.href;
  } catch {
    return "";
  }
}

function candidate(raw: unknown): Candidate | null {
  if (!isObject(raw)) return null;
  if (
    raw.kind !== "hcaptcha_standard" &&
    raw.kind !== "recaptcha_v2" &&
    raw.kind !== "recaptcha_v3" &&
    raw.kind !== "turnstile"
  ) {
    return null;
  }
  if (typeof raw.sitekey !== "string" || raw.sitekey.length < 1 || raw.sitekey.length > 512) return null;
  return {
    kind: raw.kind,
    sitekey: raw.sitekey,
    ...(typeof raw.action === "string" && raw.action.length <= 128 ? { action: raw.action } : {}),
    ...(typeof raw.providerUrl === "string" ? { providerUrl: raw.providerUrl } : {}),
    ...(isObject(raw.providerFrameObject) && typeof raw.providerFrameObject.objectId === "string"
      ? { providerObjectId: raw.providerFrameObject.objectId }
      : {}),
    applicable: raw.applicable === true,
    cleared: raw.cleared === true,
    ...(typeof raw.instance === "string" && raw.instance.length <= 64 ? { instance: raw.instance } : {}),
    ...(raw.form === true ? { form: true } : {}),
    ...(raw.submit === true ? { submit: true as const } : {}),
    ...(isObject(raw.response) && typeof raw.response.objectId === "string"
      ? { response: { objectId: raw.response.objectId } }
      : {}),
  };
}

async function discover(page: Cdp, frameId: string): Promise<{ candidates: Candidate[]; providerFrame: boolean }> {
  const world = await page.call("Page.createIsolatedWorld", {
    frameId,
    worldName: "agentes-captcha-reader",
    grantUniveralAccess: false,
  });
  if (typeof world.executionContextId !== "number") return { candidates: [], providerFrame: false };
  const read = await page.call("Runtime.evaluate", {
    expression: DISCOVER_SCRIPT,
    contextId: world.executionContextId,
    returnByValue: false,
  });
  const objectId = isObject(read.result) && typeof read.result.objectId === "string" ? read.result.objectId : null;
  if (!objectId) return { candidates: [], providerFrame: false };
  const mapped = await page.call("Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: `function() {
      return [this.providerFrame, ...this.candidates.map((candidate) => ({ ...candidate }))];
    }`,
    returnByValue: false,
  });
  const arrayId = isObject(mapped.result) && typeof mapped.result.objectId === "string" ? mapped.result.objectId : null;
  if (!arrayId) return { candidates: [], providerFrame: false };
  const properties = await page.call("Runtime.getProperties", { objectId: arrayId, ownProperties: true });
  const items = Array.isArray(properties.result) ? properties.result : [];
  const providerPresent = items.find((item) => isObject(item) && item.name === "0");
  const candidates: Candidate[] = [];
  for (const item of items.slice(1, 33)) {
    if (!isObject(item) || !isObject(item.value) || typeof item.value.objectId !== "string") continue;
    const fields = await page.call("Runtime.getProperties", { objectId: item.value.objectId, ownProperties: true });
    const raw: Record<string, unknown> = {};
    for (const field of Array.isArray(fields.result) ? fields.result : []) {
      if (isObject(field) && typeof field.name === "string" && isObject(field.value)) {
        raw[field.name] = field.value.type === "object" ? field.value : field.value.value;
      }
    }
    const parsed = candidate(raw);
    if (parsed) candidates.push(parsed);
  }
  return {
    candidates,
    providerFrame: isObject(providerPresent?.value) && providerPresent.value.value === true,
  };
}

function providerFrame(frames: Frame[], c: Candidate): Frame | null {
  if (c.kind === "recaptcha_v3" || !c.providerUrl) return null;
  const wanted = frameAddress(c.providerUrl);
  return (
    frames.find((f) => frameAddress(f.url) === wanted) ??
    (c.providerObjectId
      ? { id: `provider-element:${c.providerObjectId}`, loaderId: c.providerObjectId, url: c.providerUrl }
      : null)
  );
}

function challenge(c: Candidate, top: Frame, now: number): BrowserCaptchaDescriptor {
  const base = {
    kind: c.kind,
    origin: origin(top.url) as string,
    pageUrl: top.url,
    sitekey: c.sitekey,
    ...(c.kind === "recaptcha_v3" && c.action ? { action: c.action } : {}),
  };
  const descriptor: BrowserCaptchaDescriptor = {
    ...base,
    widget: { id: "", fingerprint: "", expiresAt: now + CAPTCHA_BINDING_MS },
  };
  descriptor.widget.id = randomUUID();
  descriptor.widget.fingerprint = captchaFingerprint(base, descriptor.widget.id);
  return descriptor;
}

/** The live provider frame and its top-document response field, never a screenshot or page text classification. */
export async function detectCaptcha(o: {
  bridge: CaptchaBridge;
  targetId: string;
  allowed: (url: string) => boolean;
  now?: () => number;
  signal?: AbortSignal;
}): Promise<
  | Exclude<MachineReplies["browser.captcha.detect"], { status: "detected" }>
  | { status: "detected"; observation: CaptchaObservation }
> {
  const timeout = AbortSignal.timeout(BRIDGE_MS);
  let page: Cdp | null = null;
  try {
    const endpoint = o.bridge.open(o.targetId, o.signal ? AbortSignal.any([o.signal, timeout]) : timeout);
    page = await openCdp(endpoint.wsUrl, endpoint.connect, endpoint.signal ?? timeout);
    const frames = flatten(await page.call("Page.getFrameTree"));
    const top = frames[0];
    if (!top || !origin(top.url) || !o.allowed(top.url)) return { status: "none" };
    const found = await discover(page, top.id);
    const applicable = found.candidates.filter((c) => {
      if (c.kind === "recaptcha_v3") return c.applicable && !!c.action;
      // A hidden field from an already-cleared widget is not another active challenge.
      return c.applicable && !!c.providerUrl && !!providerFrame(frames, c);
    });
    if (applicable.length > 1) return { status: "ambiguous", kind: applicable[0]?.kind };
    if (applicable.length === 0) {
      if (found.candidates.some((c) => c.cleared)) return { status: "cleared" };
      if (found.candidates.length > 0) {
        const kinds = new Set(found.candidates.map((c) => c.kind));
        return { status: "unsupported", ...(kinds.size === 1 ? { kind: found.candidates[0]?.kind } : {}) };
      }
      return found.providerFrame ? { status: "unsupported", kind: "unknown" } : { status: "none" };
    }
    const c = applicable[0] as Candidate;
    if (c.kind === "recaptcha_v3" ? c.submit !== true : !c.response?.objectId) {
      return { status: "unsupported", kind: c.kind };
    }
    const descriptor = challenge(c, top, (o.now ?? Date.now)());
    if (c.kind !== "recaptcha_v3" && c.response?.objectId) {
      const marked = await page.call("Runtime.callFunctionOn", {
        objectId: c.response.objectId,
        functionDeclaration: `function(instance) {
          if (!this || !/^(TEXTAREA|INPUT)$/.test(this.tagName) || !this.isConnected) return false;
          this.setAttribute("${INSTANCE_ATTRIBUTE}", instance);
          return this.getAttribute("${INSTANCE_ATTRIBUTE}") === instance;
        }`,
        arguments: [{ value: descriptor.widget.id }],
        returnByValue: true,
      });
      if (!isObject(marked.result) || marked.result.value !== true) return { status: "unsupported", kind: c.kind };
    }
    const live = providerFrame(frames, c);
    return {
      status: "detected",
      observation: {
        targetId: o.targetId,
        documentLoaderId: top.loaderId,
        providerFrameId: live?.id ?? null,
        providerLoaderId: live?.loaderId ?? null,
        descriptor,
      },
    };
  } catch {
    return { status: "unsupported", kind: "unknown" };
  } finally {
    page?.close();
  }
}

async function userAgentMatches(page: Cdp, frameId: string, expected?: string): Promise<boolean> {
  // Without a provider user agent, the browser's own identity remains untouched.
  if (expected === undefined) return true;
  const read = await page.call("Runtime.evaluate", { expression: "navigator.userAgent", returnByValue: true });
  const main = isObject(read.result) && read.result.value === expected;
  const world = await page.call("Page.createIsolatedWorld", {
    frameId,
    worldName: "agentes-captcha-user-agent-check",
    grantUniveralAccess: false,
  });
  if (typeof world.executionContextId !== "number") return false;
  const isolated = await page.call("Runtime.evaluate", {
    expression: "navigator.userAgent",
    contextId: world.executionContextId,
    returnByValue: true,
  });
  return main && isObject(isolated.result) && isolated.result.value === expected;
}

/** Refills a visible widget's field, or supplies v3 to its bound submit handler. No artifact reaches the result. */
export async function applyCaptcha(o: {
  bridge: CaptchaBridge;
  observation: CaptchaObservation;
  request: BrowserCaptchaApplyRequest;
  signal?: AbortSignal;
}): Promise<MachineReplies["browser.captcha.apply"]> {
  const timeout = AbortSignal.timeout(BRIDGE_MS);
  let page: Cdp | null = null;
  try {
    const endpoint = o.bridge.open(o.observation.targetId, o.signal ? AbortSignal.any([o.signal, timeout]) : timeout);
    page = await openCdp(endpoint.wsUrl, endpoint.connect, endpoint.signal ?? timeout);
    const frames = flatten(await page.call("Page.getFrameTree"));
    const top = frames[0];
    const d = o.observation.descriptor;
    if (!top || top.loaderId !== o.observation.documentLoaderId) return { status: "stale", reason: "document" };
    if (top.url !== d.pageUrl || origin(top.url) !== d.origin) return { status: "stale", reason: "origin" };
    const provider = o.observation.providerFrameId?.startsWith("provider-element:")
      ? null
      : o.observation.providerFrameId
        ? frames.find((f) => f.id === o.observation.providerFrameId)
        : null;
    if (
      o.observation.providerFrameId?.startsWith("provider-element:")
        ? o.observation.providerLoaderId !== o.observation.providerFrameId.slice("provider-element:".length)
        : o.observation.providerFrameId && (!provider || provider.loaderId !== o.observation.providerLoaderId)
    ) {
      return { status: "stale", reason: "document" };
    }
    const found = await discover(page, top.id);
    const matching = found.candidates.filter((c) =>
      d.kind === "recaptcha_v3"
        ? c.kind === d.kind && c.sitekey === d.sitekey && c.action === d.action && c.submit === true && c.applicable
        : c.instance === d.widget.id,
    );
    if (matching.length !== 1) return { status: "stale", reason: "widget" };
    const c = matching[0] as Candidate;
    if (c.sitekey !== d.sitekey) return { status: "stale", reason: "sitekey" };
    if (
      c.kind !== d.kind ||
      c.action !== d.action ||
      !c.applicable ||
      (d.kind === "recaptcha_v3" ? c.submit !== true : !c.response?.objectId)
    ) {
      return { status: "stale", reason: "widget" };
    }
    if (
      d.kind !== "recaptcha_v3" &&
      (!c.providerUrl || providerFrame(frames, c)?.id !== o.observation.providerFrameId)
    ) {
      return { status: "stale", reason: "widget" };
    }
    if (d.kind === "recaptcha_v3" && o.request.userAgent) {
      await page.call("Network.setUserAgentOverride", { userAgent: o.request.userAgent });
    }
    if (!(await userAgentMatches(page, top.id, o.request.userAgent))) {
      return { status: "refused", reason: "user_agent" };
    }
    if (d.kind === "recaptcha_v3") {
      const api = await page.call("Runtime.evaluate", { expression: "window.grecaptcha", returnByValue: false });
      const apiId = isObject(api.result) && typeof api.result.objectId === "string" ? api.result.objectId : null;
      if (!apiId) return { status: "refused", reason: "widget" };
      const written = await page.call("Runtime.callFunctionOn", {
        objectId: apiId,
        functionDeclaration: APPLY_V3,
        arguments: [{ value: d.sitekey }, { value: d.action }, { value: o.request.token }],
        returnByValue: true,
        userGesture: false,
      });
      return isObject(written.result) && written.result.value === true
        ? { status: "applied" }
        : { status: "refused", reason: "widget" };
    }
    if (!c.response?.objectId) return { status: "refused", reason: "widget" };
    const written = await page.call("Runtime.callFunctionOn", {
      objectId: c.response.objectId,
      functionDeclaration: WRITE_RESPONSE,
      arguments: [{ value: o.request.token }],
      returnByValue: true,
      userGesture: false,
    });
    if (isObject(written.result) && written.result.value === true) return { status: "applied" };
    return { status: "refused", reason: "widget" };
  } catch {
    return { status: "refused", reason: "unavailable" };
  } finally {
    if (page && o.observation.descriptor.kind === "recaptcha_v3" && o.request.userAgent) {
      await page.call("Network.setUserAgentOverride", { userAgent: "" }).catch(() => {});
    }
    page?.close();
  }
}
