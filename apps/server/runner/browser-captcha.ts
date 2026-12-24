import { createHash, randomUUID } from "node:crypto";
import {
  type BrowserCaptchaApplyRequest,
  type BrowserCaptchaDescriptor,
  type BrowserCaptchaKind,
  CAPTCHA_FORM_LIMITS,
  type CaptchaFormSummary,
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
  /** The widget's form as detected; null when it has none a summary can describe (nothing will be sent). */
  form: CaptchaFormSummary | null;
  /**
   * Where the widget shows, read and never written: its box in the page's viewport (`view`), and the viewport's corner
   * on the screen. None for reCAPTCHA v3, which has nothing to see.
   */
  shown?: { box: { x: number; y: number; width: number; height: number }; view: { width: number; height: number } };
  corner?: { x: number; y: number };
}

/** The provider frame's box, the viewport and its corner on the screen (as `VIEWPORT_ON_SCREEN` reads it). */
const WIDGET_BOX = `function() {
  const r = this.getBoundingClientRect();
  return [r.left, r.top, r.width, r.height, innerWidth, innerHeight, screenX + (outerWidth - innerWidth) / 2, screenY + outerHeight - innerHeight - (outerWidth - innerWidth) / 2];
}`;

/** Where a provider frame shows, from its `WIDGET_BOX` answer; nothing for one that isn't in view. */
async function whereShown(page: Cdp, objectId: string): Promise<Pick<CaptchaObservation, "shown" | "corner">> {
  const read = await page
    .call("Runtime.callFunctionOn", { objectId, functionDeclaration: WIDGET_BOX, returnByValue: true })
    .catch(() => null);
  const v = isObject(read?.result) && Array.isArray(read.result.value) ? read.result.value : [];
  const [x, y, width, height, vw, vh, cx, cy] = Array.from({ length: 8 }, (_, i) =>
    typeof v[i] === "number" && Number.isFinite(v[i]) ? (v[i] as number) : Number.NaN,
  ) as [number, number, number, number, number, number, number, number];
  if (![x, y, width, height, vw, vh].every(Number.isFinite) || width < 1 || height < 1 || vw < 1 || vh < 1) return {};
  if (x + width <= 0 || y + height <= 0 || x >= vw || y >= vh) return {};
  return {
    shown: { box: { x, y, width, height }, view: { width: vw, height: vh } },
    ...(Number.isFinite(cx) && Number.isFinite(cy) ? { corner: { x: cx, y: cy } } : {}),
  };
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

/** A form's submit controls, in its order: what a summary lists and what a chosen index names. */
const SUBMITS = `(form) => [...form.elements].filter((e) => (e.tagName === 'BUTTON' || e.tagName === 'INPUT') && (e.type === 'submit' || e.type === 'image'))`;

/**
 * Payment providers whose card fields are frames of their own (hosted fields, as most card forms are now): the card
 * number is typed there, never in one of the form's elements, so a frame from one of these hosts makes a card form.
 * ponytail: the common providers only; another one's form counts as a card form through its `cc-*` fields alone. Add
 * its host when one shows up.
 */
const CARD_FRAME_HOSTS = String.raw`/(^|\.)(stripe\.com|braintreegateway\.com|braintree-api\.com|adyen\.com|checkout\.com|squarecdn\.com|squareup\.com|paypal\.com|recurly\.com|chargebee\.com|spreedly\.com|mollie\.com|cybersource\.com|authorize\.net|worldpay\.com|shopifyinc\.com|razorpay\.com|mercadopago\.com|paddle\.com)$/i`;

/**
 * The structure of the form a challenge belongs to, never a field's value: what the decision to send it reads, and what
 * binds that decision (its JSON is hashed). Null: no live form, or more submit controls than a summary lists.
 */
export const FORM_SUMMARY = String.raw`(form) => {
  if (!form || !form.isConnected || form.tagName !== 'FORM') return null;
  const cut = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, ${CAPTCHA_FORM_LIMITS.label});
  // A label wrapping its field would also give a textarea's text and a select's options: its own words only.
  const labelOf = (l) => {
    if (!l) return '';
    const own = l.cloneNode(true);
    own.querySelectorAll('input, select, textarea, button').forEach((n) => n.remove());
    return own.textContent;
  };
  const where = (raw) => {
    try {
      const u = new URL(raw, document.baseURI);
      return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin + u.pathname : '';
    } catch { return ''; }
  };
  const cardFrame = (f) => {
    try {
      const src = f.getAttribute('src');
      return !!src && ${CARD_FRAME_HOSTS}.test(new URL(src, document.baseURI).hostname);
    } catch { return false; }
  };
  const submits = (${SUBMITS})(form);
  if (submits.length > ${CAPTCHA_FORM_LIMITS.submits}) return null;
  const fields = [...form.elements]
    .filter((e) => !submits.includes(e) && /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.tagName) && e.type !== 'hidden')
    .slice(0, ${CAPTCHA_FORM_LIMITS.fields})
    .map((e) => ({
      type: cut(e.type || e.tagName.toLowerCase()).slice(0, 32),
      label: cut(labelOf(e.labels && e.labels[0]) || e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.getAttribute('name')),
    }));
  const method = String(form.getAttribute('method') || 'get').toLowerCase();
  return {
    method: method === 'post' || method === 'dialog' ? method : 'get',
    action: where(form.getAttribute('action') || document.baseURI),
    fields,
    submits: submits.map((e) => {
      const own = e.getAttribute('formaction');
      return {
        label: cut(e.tagName === 'INPUT' ? (e.type === 'image' ? e.getAttribute('alt') : e.value) || e.getAttribute('aria-label') : e.textContent || e.getAttribute('aria-label')),
        enabled: !e.disabled,
        ...(own ? { action: where(own) } : {}),
      };
    }),
    cardFields:
      [...form.elements].some((e) => /(^|\s)cc-/.test(e.getAttribute('autocomplete') || '')) ||
      [...form.querySelectorAll('iframe')].some(cardFrame),
  };
}`;

/**
 * Sends `form` once through the chosen control, while its summary is still the one hashed (`expected`, its JSON):
 * `form` when the form changed or the control can't send it, else whether it went. `write` runs between the check and
 * the submission. Compared field by field, not by `JSON.stringify`: in the page's own world (reCAPTCHA v3) a library
 * may have changed how it serializes.
 */
export const SEND_CHOSEN = `(form, expected, control, write) => {
  const same = (a, b) => {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k]));
  };
  if (!form || !same((${FORM_SUMMARY})(form), JSON.parse(expected))) return 'form';
  const submitter = control === null ? null : (${SUBMITS})(form)[control];
  if (control === null ? (${SUBMITS})(form).length !== 0 : !submitter || submitter.disabled) return 'form';
  if (!write()) return false;
  if (submitter && (!submitter.isConnected || submitter.disabled || submitter.form !== form)) return 'form';
  if (submitter) form.requestSubmit(submitter);
  else form.requestSubmit();
  return true;
}`;

/** Writes the artifact, then sends the field's own form once through the chosen control. */
const WRITE_AND_SUBMIT = `function(token, expected, control) {
  if (!this || !/^(TEXTAREA|INPUT)$/.test(this.tagName) || !this.isConnected) return false;
  const field = this;
  return (${SEND_CHOSEN})(field.form, expected, control, () => {
    const proto = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, token);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return field.isConnected && field.value === token;
  });
}`;

/** A field the target emptied or replaced, or a form it removed: the page answered without a new document. */
const ANSWERED = `function() {
  return !this.isConnected || (/^(TEXTAREA|INPUT)$/.test(this.tagName) && this.value === '');
}`;

/** The main-world call returns before the site's async submit handler consumes the artifact. It is restored at once. */
const APPLY_V3 = `function(sitekey, action, token, expected, control) {
  const execute = this.execute;
  const api = this;
  try {
    api.execute = function(key, options) {
      if (key !== sitekey || options.action !== action) return Promise.reject(new Error('challenge'));
      return Promise.resolve(token);
    };
    if (document.forms.length !== 1) return false;
    return (${SEND_CHOSEN})(document.forms[0], expected, control, () => true);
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

const short = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

/** A summary the page answered, checked against its bounds (never cut: the hash is of what the page said). */
function formSummary(raw: unknown): { summary: CaptchaFormSummary; json: string } | null {
  if (!isObject(raw) || !Array.isArray(raw.fields) || !Array.isArray(raw.submits)) return null;
  const { label } = CAPTCHA_FORM_LIMITS;
  const ok =
    (raw.method === "get" || raw.method === "post" || raw.method === "dialog") &&
    short(raw.action, 2048) &&
    typeof raw.cardFields === "boolean" &&
    raw.fields.length <= CAPTCHA_FORM_LIMITS.fields &&
    raw.fields.every((f) => isObject(f) && short(f.type, 32) && short(f.label, label)) &&
    raw.submits.length <= CAPTCHA_FORM_LIMITS.submits &&
    raw.submits.every(
      (b) =>
        isObject(b) &&
        short(b.label, label) &&
        typeof b.enabled === "boolean" &&
        (b.action === undefined || short(b.action, 2048)),
    );
  if (!ok) return null;
  const json = JSON.stringify(raw);
  const fingerprint = createHash("sha256").update(json).digest("hex");
  return { summary: { fingerprint, ...(raw as Omit<CaptchaFormSummary, "fingerprint">) }, json };
}

/** The live form of the widget (its response field's, or the page's one form for reCAPTCHA v3), read apart from the page's scripts. */
async function readForm(page: Cdp, frameId: string, c: Candidate) {
  if (c.kind !== "recaptcha_v3") {
    if (!c.response?.objectId) return null;
    const read = await page.call("Runtime.callFunctionOn", {
      objectId: c.response.objectId,
      functionDeclaration: `function() { return (${FORM_SUMMARY})(this.form); }`,
      returnByValue: true,
    });
    return formSummary(isObject(read.result) ? read.result.value : null);
  }
  const world = await page.call("Page.createIsolatedWorld", {
    frameId,
    worldName: "agentes-captcha-form",
    grantUniveralAccess: false,
  });
  if (typeof world.executionContextId !== "number") return null;
  const read = await page.call("Runtime.evaluate", {
    expression: `document.forms.length === 1 ? (${FORM_SUMMARY})(document.forms[0]) : null`,
    contextId: world.executionContextId,
    returnByValue: true,
  });
  return formSummary(isObject(read.result) ? read.result.value : null);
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
        form: (await readForm(page, top.id, c))?.summary ?? null,
        ...(c.providerObjectId ? await whereShown(page, c.providerObjectId) : {}),
      },
    };
  } catch (error) {
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { status: "unsupported", kind: "unknown", error: timeout ? "timeout" : "browser" };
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

/** How long the target gets to answer the one submission, and to finish loading a new document it sends. */
export interface CaptchaTiming {
  answerMs: number;
  settleMs: number;
  pollMs: number;
}
const TIMING: CaptchaTiming = { answerMs: 10_000, settleMs: 1_500, pollMs: 250 };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const RESTORE_MS = 3_000;

/**
 * What the target did with the submission, read until it answers or `answerMs` runs out: a new top document
 * (`navigated`, read once it has loaded and its widgets had `settleMs` to render), the field emptied or the form gone
 * from the same document (`changed`), or nothing yet (`unchanged`). The old widget is never read as the answer.
 */
async function targetAnswer(
  page: Cdp,
  documentLoaderId: string,
  watched: string | null,
  timing: CaptchaTiming,
): Promise<NonNullable<MachineReplies["browser.captcha.apply"]["submission"]>> {
  const end = Date.now() + timing.answerMs;
  while (Date.now() < end) {
    await pause(timing.pollMs);
    const top = flatten(await page.call("Page.getFrameTree").catch(() => null))[0];
    if (top && top.loaderId !== documentLoaderId) {
      while (Date.now() < end) {
        const ready = await page
          .call("Runtime.evaluate", { expression: "document.readyState", returnByValue: true })
          .catch(() => null);
        if (isObject(ready?.result) && ready.result.value === "complete") break;
        await pause(timing.pollMs);
      }
      await pause(timing.settleMs);
      return "navigated";
    }
    if (!watched) continue;
    const read = await page
      .call("Runtime.callFunctionOn", { objectId: watched, functionDeclaration: ANSWERED, returnByValue: true })
      .catch(() => null);
    if (isObject(read?.result) && read.result.value === true) {
      await pause(timing.settleMs);
      return "changed";
    }
  }
  return "unchanged";
}

/**
 * Puts the artifact into the widget's form and sends that form once through the control the engine chose for it, under
 * the provider's user agent when it gave one, then waits for the target's answer. No choice, a changed form or a
 * control that can't send it refuses before anything is written. No artifact or user agent reaches the result.
 */
export async function applyCaptcha(o: {
  bridge: CaptchaBridge;
  observation: CaptchaObservation;
  request: BrowserCaptchaApplyRequest;
  signal?: AbortSignal;
  timing?: CaptchaTiming;
  /** The form just went: said before the site's answer is awaited. */
  onSent?: () => void;
}): Promise<MachineReplies["browser.captcha.apply"]> {
  const timing = o.timing ?? TIMING;
  const timeout = AbortSignal.timeout(BRIDGE_MS + timing.answerMs + timing.settleMs);
  let page: Cdp | null = null;
  let overridden = false;
  let sent = false;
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
    // The form is sent only through the control chosen for this very form: never one the runner picks itself.
    const submit = o.request.submit;
    if (!submit || !o.observation.form) return { status: "refused", reason: "form" };
    const form = await readForm(page, top.id, c);
    if (
      !form ||
      form.summary.fingerprint !== o.observation.form.fingerprint ||
      form.summary.fingerprint !== submit.formFingerprint
    ) {
      return { status: "stale", reason: "form" };
    }
    const chosen = submit.control === null ? null : form.summary.submits[submit.control];
    if (submit.control === null ? form.summary.submits.length > 0 : !chosen?.enabled) {
      return { status: "refused", reason: "form" };
    }
    if (o.request.userAgent) {
      overridden = true;
      await page.call("Network.setUserAgentOverride", { userAgent: o.request.userAgent });
    }
    if (!(await userAgentMatches(page, top.id, o.request.userAgent))) {
      return { status: "refused", reason: "user_agent" };
    }
    let watched: string | null;
    if (d.kind === "recaptcha_v3") {
      const api = await page.call("Runtime.evaluate", { expression: "window.grecaptcha", returnByValue: false });
      const apiId = isObject(api.result) && typeof api.result.objectId === "string" ? api.result.objectId : null;
      if (!apiId) return { status: "refused", reason: "widget" };
      const element = await page.call("Runtime.evaluate", { expression: "document.forms[0]", returnByValue: false });
      watched =
        isObject(element.result) && typeof element.result.objectId === "string" ? element.result.objectId : null;
      const written = await page.call("Runtime.callFunctionOn", {
        objectId: apiId,
        functionDeclaration: APPLY_V3,
        arguments: [
          { value: d.sitekey },
          { value: d.action },
          { value: o.request.token },
          { value: form.json },
          { value: submit.control },
        ],
        returnByValue: true,
        userGesture: false,
      });
      sent = isObject(written.result) && written.result.value === true;
      if (isObject(written.result) && written.result.value === "form") return { status: "stale", reason: "form" };
    } else {
      watched = c.response?.objectId ?? null;
      const written = await page.call("Runtime.callFunctionOn", {
        objectId: watched,
        functionDeclaration: WRITE_AND_SUBMIT,
        arguments: [{ value: o.request.token }, { value: form.json }, { value: submit.control }],
        returnByValue: true,
        userGesture: false,
      });
      sent = isObject(written.result) && written.result.value === true;
      if (isObject(written.result) && written.result.value === "form") return { status: "stale", reason: "form" };
    }
    if (!sent) return { status: "refused", reason: "widget" };
    o.onSent?.();
    return { status: "applied", submission: await targetAnswer(page, top.loaderId, watched, timing) };
  } catch {
    // Once the form went, the target has the artifact: what it did with it is unknown, never a refusal.
    return sent ? { status: "applied", submission: "unchanged" } : { status: "refused", reason: "unavailable" };
  } finally {
    // An empty override drops this connection's own; the tab's other DevTools clients keep theirs.
    // Bounded: a browser that stopped answering must not hold the runner; closing the socket drops the override too.
    if (page && overridden) {
      await Promise.race([
        page.call("Network.setUserAgentOverride", { userAgent: "" }, undefined, true).catch(() => {}),
        pause(RESTORE_MS),
      ]);
    }
    page?.close();
  }
}
