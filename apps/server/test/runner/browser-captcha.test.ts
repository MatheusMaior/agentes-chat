import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type {
  BrowserCaptchaApplyRequest,
  BrowserCaptchaKind,
  CaptchaFormSummary,
} from "@agenteschat/adapters/machine-protocol";
import type { StreamSocket } from "../../runner/browser";
import {
  applyCaptcha,
  CAPTCHA_BINDING_MS,
  type CaptchaBridge,
  type CaptchaObservation,
  captchaFingerprint,
  detectCaptcha,
  FORM_SUMMARY,
  SEND_CHOSEN,
} from "../../runner/browser-captcha";

const TOKEN = "fake-solution-token-not-for-output";
/** The browser's own identity, and the different one a provider solved under. */
const BROWSER_USER_AGENT = "Mozilla/5.0 (FakeBrowser; fixture)";
const USER_AGENT = "Mozilla/5.0 (FakeProviderSolver; fixture)";
const TIMING = { answerMs: 200, settleMs: 0, pollMs: 5 };
const PAGE = "https://shop.example.com/checkout";
/** The widget's form as the page shows it: a newsletter sign-up whose only control subscribes. */
type Form = Omit<CaptchaFormSummary, "fingerprint">;
const FORM: Form = {
  method: "post",
  action: "https://shop.example.com/newsletter",
  fields: [{ type: "email", label: "Email" }],
  submits: [{ label: "Subscribe to the newsletter", enabled: true }],
  cardFields: false,
};

type Candidate = {
  kind: BrowserCaptchaKind;
  sitekey: string;
  action?: string;
  providerUrl?: string;
  providerObjectId?: string;
  /** The live provider frame element, as the page's discovery answers it. */
  providerFrameObject?: { objectId: string };
  submit?: true;
  applicable: boolean;
  cleared?: boolean;
  instance?: string;
  response?: { objectId?: string };
};
type Frame = { id: string; loaderId: string; url: string };
type Call = { method: string; params: Record<string, unknown> };

const candidates = new Map<string, Candidate[]>();
const fields = new Map<string, { nodeId: number; instance?: string }>();
const frames: Frame[] = [
  { id: "top", loaderId: "document-1", url: PAGE },
  { id: "provider", loaderId: "provider-document-1", url: "https://challenges.cloudflare.com/turnstile/v0/api" },
];

let page: CaptchaPage;
let now = 100_000;
let widgetObject = 500;
let widgetNode = 50;

class CaptchaPage implements StreamSocket {
  calls: Call[] = [];
  sentTokens: unknown[] = [];
  closed = false;
  userAgents: unknown[] = [];
  userAgent = BROWSER_USER_AGENT;
  /** A browser where the override doesn't take. */
  ignoresOverride = false;
  /** The widget's form as the page shows it now (null: none). */
  form: Form | null = structuredClone(FORM);
  submissions = 0;
  /** The control each submission went through (null: the form as a whole). */
  submitters: (number | null)[] = [];
  /** What the target does once the form is sent: after `answerAfter` reads, a new document or a changed field. */
  answer: "navigate" | "change" | "none" = "navigate";
  answerAfter = 0;
  answered = false;
  /** The provider frame's box, the viewport and its corner on the screen, as `WIDGET_BOX` reads them. */
  widgetBox: unknown = [40, 300, 300, 65, 1280, 720, 0, 87];
  reads = 0;
  /** The page's side of a chosen-control send: the same form and a control that can send it, else `form`. */
  private sendChosen(expected: unknown, control: unknown): true | "form" {
    const form = this.form;
    if (!form || expected !== JSON.stringify(form)) return "form";
    if (control === null ? form.submits.length > 0 : !form.submits[Number(control)]?.enabled) return "form";
    this.submitters.push(control as number | null);
    this.submitted();
    return true;
  }
  private submitted() {
    this.submissions++;
    if (this.answer === "none") return;
    const settle = () => {
      if (this.answer === "navigate") frames[0] = { ...(frames[0] as Frame), loaderId: "document-2" };
      else this.answered = true;
    };
    if (this.answerAfter === 0) settle();
    else this.onRead = () => this.reads >= this.answerAfter && settle();
  }
  private onRead: () => void = () => {};
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) {
    const call = JSON.parse(data) as Call & { id: number };
    this.calls.push(call);
    let result: Record<string, unknown> = {};
    switch (call.method) {
      case "Page.getFrameTree": {
        if (this.submissions > 0) {
          this.reads++;
          this.onRead();
        }
        const make = (f: Frame): unknown => ({
          frame: { ...f, ...(f.id === "top" ? { childFrames: frames.slice(1).map(make) } : {}) },
        });
        result = { frameTree: make(frames[0] as Frame) };
        break;
      }
      case "Page.createIsolatedWorld":
        result = { executionContextId: 1 };
        break;
      case "Network.setUserAgentOverride":
        this.userAgents.push(call.params.userAgent);
        if (!this.ignoresOverride) this.userAgent = String(call.params.userAgent) || BROWSER_USER_AGENT;
        break;
      case "Runtime.callFunctionOn": {
        const id = String(call.params.objectId);
        if (String(call.params.functionDeclaration).includes("providerFrame") && !call.params.arguments) {
          result = { result: { objectId: "discovery-array" } };
          break;
        }
        if (id === "discovery-result") {
          result = { result: { objectId: "discovery-array" } };
          break;
        }
        if (call.params.arguments) {
          const declaration = String(call.params.functionDeclaration);
          if (declaration.includes('setAttribute("data-agentes-captcha-instance"')) {
            const f = fields.get(id);
            if (f) f.instance = String((call.params.arguments as { value?: unknown }[])[0]?.value ?? "");
            result = { result: { value: true } };
            break;
          }
        }
        const declaration = String(call.params.functionDeclaration);
        if (!call.params.arguments && declaration.includes("getBoundingClientRect")) {
          result = { result: { value: id === "provider-object" ? this.widgetBox : null } };
          break;
        }
        if (!call.params.arguments && declaration.includes("cardFields")) {
          result = { result: { value: this.form } };
          break;
        }
        if (!call.params.arguments && declaration.includes("this.value === ''")) {
          result = { result: { value: id === "form-0" ? false : this.answered } };
          break;
        }
        if (id === "recaptcha-api") {
          const args = (call.params.arguments as { value?: unknown }[] | undefined) ?? [];
          const sent = args[2]?.value === TOKEN ? this.sendChosen(args[3]?.value, args[4]?.value) : false;
          if (sent === true) this.sentTokens.push(call.params.functionDeclaration, call.params.arguments);
          result = { result: { value: sent } };
          break;
        }
        const f = fields.get(id);
        const args = call.params.arguments as { value?: unknown }[] | undefined;
        const written = !!f && f.instance === widgetInstance && args?.[0]?.value === TOKEN;
        const sent =
          written && declaration.includes("requestSubmit")
            ? this.sendChosen(args?.[1]?.value, args?.[2]?.value)
            : false;
        if (sent === true) this.sentTokens.push(args?.[0]?.value);
        result = { result: { value: sent } };
        break;
      }
      case "Runtime.evaluate": {
        const expression = String(call.params.expression);
        if (expression === "navigator.userAgent") result = { result: { value: this.userAgent } };
        else if (expression === "window.grecaptcha") result = { result: { objectId: "recaptcha-api" } };
        else if (expression === "document.forms[0]") result = { result: { objectId: "form-0" } };
        else if (expression === "document.readyState") result = { result: { value: "complete" } };
        else if (expression.includes("cardFields")) result = { result: { value: this.form } };
        else if (expression.includes("window.grecaptcha.execute")) {
          this.sentTokens.push(expression);
          result = { result: { value: expression.includes(TOKEN) } };
        } else {
          result = { result: { objectId: "discovery-result" } };
        }
        break;
      }
      case "Runtime.getProperties": {
        const objectId = String(call.params.objectId);
        if (objectId === "discovery-array") {
          result = {
            result: [
              {
                name: "0",
                value: { type: "boolean", value: (candidates.get("top") ?? []).some((item) => !!item.providerUrl) },
              },
              ...(candidates.get("top") ?? []).map((_, index) => ({
                name: String(index + 1),
                value: { type: "object", objectId: `candidate-${index}` },
              })),
            ],
          };
          break;
        }
        const index = Number(objectId.replace("candidate-", ""));
        const c = Number.isInteger(index) ? candidates.get("top")?.[index] : undefined;
        if (!c) break;
        result = {
          result: Object.entries(c).map(([name, value]) => ({
            name,
            value: value && typeof value === "object" ? { type: "object", ...value } : { type: typeof value, value },
          })),
        };
        break;
      }
    }
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id: call.id, result }) }));
  }
  close() {
    this.closed = true;
    this.onclose?.();
  }
}

let widgetInstance = "";
const bridge: CaptchaBridge = {
  open: () => ({
    wsUrl: "ws://127.0.0.1:9222/devtools/page/tab-1",
    connect: () => {
      queueMicrotask(() => page.onopen?.());
      return page;
    },
  }),
};

function candidate(kind: BrowserCaptchaKind = "turnstile"): Candidate {
  return {
    kind,
    sitekey: `${kind}-site-key`,
    ...(kind === "recaptcha_v3" ? { action: "checkout", submit: true } : {}),
    ...(kind === "turnstile"
      ? { providerUrl: frames[1]?.url }
      : kind === "recaptcha_v2"
        ? { providerUrl: "https://www.google.com/recaptcha/api2/anchor" }
        : kind === "hcaptcha_standard"
          ? { providerUrl: "https://newassets.hcaptcha.com/captcha/v1/checkbox" }
          : {}),
    applicable: true,
    cleared: false,
    response: { objectId: String(widgetObject) },
    ...(kind === "recaptcha_v3" ? {} : { providerObjectId: "provider-object" }),
  };
}

function fixture(kind: BrowserCaptchaKind = "turnstile") {
  const c = candidate(kind);
  if (c.providerUrl && kind !== "turnstile" && frames[1]) frames[1] = { ...frames[1], url: c.providerUrl };
  candidates.set("top", [c]);
  fields.set(String(widgetObject), { nodeId: widgetNode });
}

async function observation(): Promise<CaptchaObservation> {
  const found = await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true, now: () => now });
  expect(found.status).toBe("detected");
  if (found.status !== "detected") throw new Error("not detected");
  widgetInstance = found.observation.descriptor.widget.id;
  const c = candidate(found.observation.descriptor.kind);
  c.instance = widgetInstance;
  candidates.set("top", [c]);
  return found.observation;
}

function request(o: CaptchaObservation, patch: Partial<BrowserCaptchaApplyRequest> = {}): BrowserCaptchaApplyRequest {
  return {
    attemptId: "attempt-1",
    expectedFingerprint: o.descriptor.widget.fingerprint,
    widgetId: o.descriptor.widget.id,
    token: TOKEN,
    userAgent: USER_AGENT,
    expiresAt: now + 60_000,
    submit: { formFingerprint: o.form?.fingerprint ?? "", control: 0 },
    ...patch,
  };
}

beforeEach(() => {
  now = 100_000;
  widgetObject = 500;
  widgetNode = 50;
  widgetInstance = "";
  candidates.clear();
  fields.clear();
  frames[0] = { id: "top", loaderId: "document-1", url: PAGE };
  frames[1] = {
    id: "provider",
    loaderId: "provider-document-1",
    url: "https://challenges.cloudflare.com/turnstile/v0/api",
  };
  page = new CaptchaPage("ws://127.0.0.1:9222/devtools/page/tab-1");
});

describe("structured CAPTCHA detection", () => {
  for (const kind of ["turnstile", "hcaptcha_standard", "recaptcha_v2", "recaptcha_v3"] as const) {
    test(`detects ${kind} from its live widget and bounds the descriptor`, async () => {
      fixture(kind);
      const found = await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true, now: () => now });
      expect(found.status).toBe("detected");
      if (found.status !== "detected") return;
      expect(found.observation.descriptor.kind).toBe(kind);
      expect(found.observation.descriptor.origin).toBe("https://shop.example.com");
      expect(found.observation.descriptor.widget.expiresAt).toBe(now + CAPTCHA_BINDING_MS);
      expect(found.observation.descriptor.widget.fingerprint).toHaveLength(64);
      expect(Buffer.byteLength(JSON.stringify(found.observation.descriptor))).toBeLessThan(4096);
      expect(JSON.stringify(found)).not.toContain(TOKEN);
    });
  }

  test("distinguishes no challenge, provider residue and several supported widgets", async () => {
    expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toEqual({ status: "none" });
    fixture();
    candidates.set("top", [{ ...candidate(), applicable: false }]);
    expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({
      status: "unsupported",
      kind: "turnstile",
    });
    fixture();
    const second = candidate("recaptcha_v3");
    second.response = { objectId: "501" };
    fields.set("501", { nodeId: 51 });
    candidates.set("top", [candidate(), second]);
    expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({
      status: "ambiguous",
      kind: "turnstile",
    });
  });

  test("a page that can't be read is a failure with a code (protocol 120), not a plain unsupported challenge", async () => {
    const broken = (error: Error) => ({
      open: () => {
        throw error;
      },
    });
    expect(
      await detectCaptcha({ bridge: broken(new Error("socket closed")), targetId: "tab-1", allowed: () => true }),
    ).toEqual({
      status: "unsupported",
      kind: "unknown",
      error: "browser",
    });
    expect(
      await detectCaptcha({
        bridge: broken(new DOMException("timed out", "TimeoutError")),
        targetId: "tab-1",
        allowed: () => true,
      }),
    ).toEqual({ status: "unsupported", kind: "unknown", error: "timeout" });
  });

  test("a cross-origin frame or near-match host is not trusted as the live provider frame", async () => {
    fixture();
    frames[1] = { ...(frames[1] as Frame), url: "https://challenges.cloudflare.com.example.net/turnstile/v0/api" };
    expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({
      status: "unsupported",
      kind: "turnstile",
    });
    frames[1] = { ...(frames[1] as Frame), url: "https://other.example.net/turnstile/v0/api" };
    expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({
      status: "unsupported",
      kind: "turnstile",
    });
  });
});

test("application writes only the marked live response field, sends its form once and never returns its text", async () => {
  fixture();
  const o = await observation();
  const result = await applyCaptcha({ bridge, timing: TIMING, observation: o, request: request(o) });
  expect(result).toEqual({ status: "applied", submission: "navigated" });
  expect(JSON.stringify(result)).not.toContain(TOKEN);
  expect(JSON.stringify(result)).not.toContain(USER_AGENT);
  expect(page.sentTokens).toEqual([TOKEN]);
  expect(page.submissions).toBe(1);
  expect(page.closed).toBe(true);
});

test("hCaptcha solved under another user agent is applied under that agent, which is then removed", async () => {
  fixture("hcaptcha_standard");
  const o = await observation();
  const result = await applyCaptcha({ bridge, timing: TIMING, observation: o, request: request(o) });
  expect(result).toEqual({ status: "applied", submission: "navigated" });
  expect(page.userAgents).toEqual([USER_AGENT, ""]);
  expect(page.userAgent).toBe(BROWSER_USER_AGENT);
  expect(page.submissions).toBe(1);
  expect(JSON.stringify(result)).not.toContain(USER_AGENT);
  expect(JSON.stringify(result)).not.toContain(TOKEN);
});

for (const kind of ["turnstile", "hcaptcha_standard", "recaptcha_v2", "recaptcha_v3"] as const) {
  test(`${kind}: the provider's user agent is set before application and restored after it`, async () => {
    fixture(kind);
    const o = await observation();
    expect(await applyCaptcha({ bridge, timing: TIMING, observation: o, request: request(o) })).toMatchObject({
      status: "applied",
    });
    expect(page.userAgents).toEqual([USER_AGENT, ""]);
    const set = page.calls.findIndex((c) => c.method === "Network.setUserAgentOverride");
    const written = page.calls.findIndex((c) => JSON.stringify(c.params.arguments ?? []).includes(TOKEN));
    expect(set).toBeGreaterThan(-1);
    expect(set).toBeLessThan(written);
    expect(page.submissions).toBe(1);
  });
}

test("without a provider user agent the browser's identity is left alone", async () => {
  fixture("hcaptcha_standard");
  const o = await observation();
  const result = await applyCaptcha({
    bridge,
    timing: TIMING,
    observation: o,
    request: request(o, { userAgent: undefined }),
  });
  expect(result).toEqual({ status: "applied", submission: "navigated" });
  expect(page.userAgents).toEqual([]);
});

test("a user agent the browser won't take refuses before the artifact is written, and is still restored", async () => {
  fixture("hcaptcha_standard");
  const o = await observation();
  page.ignoresOverride = true;
  const result = await applyCaptcha({ bridge, timing: TIMING, observation: o, request: request(o) });
  expect(result).toEqual({ status: "refused", reason: "user_agent" });
  expect(page.sentTokens).toEqual([]);
  expect(page.submissions).toBe(0);
  expect(page.userAgents).toEqual([USER_AGENT, ""]);
});

test("detection says where the widget shows, only by reading its frame's box: none off screen or for v3", async () => {
  const framed = (kind: BrowserCaptchaKind = "turnstile") => {
    fixture(kind);
    const c = candidates.get("top")?.[0];
    if (c && kind !== "recaptcha_v3") c.providerFrameObject = { objectId: "provider-object" };
  };
  framed();
  const seen = await observation();
  expect(seen.shown).toEqual({ box: { x: 40, y: 300, width: 300, height: 65 }, view: { width: 1280, height: 720 } });
  expect(seen.corner).toEqual({ x: 0, y: 87 });
  // Read and never written: no call touched the page beyond marking its response field.
  expect(page.calls.filter((c) => String(c.params.functionDeclaration).includes("getBoundingClientRect"))).toHaveLength(
    1,
  );
  page.widgetBox = [40, 900, 300, 65, 1280, 720, 0, 87];
  framed();
  expect((await observation()).shown).toBeUndefined();
  page.widgetBox = "not a box";
  framed();
  expect((await observation()).shown).toBeUndefined();
  framed("recaptcha_v3");
  expect((await observation()).shown).toBeUndefined();
});

test("the form's send is said the moment it goes, once, and never for one that didn't", async () => {
  fixture();
  const o = await observation();
  let said = 0;
  const applied = await applyCaptcha({
    bridge,
    observation: o,
    request: request(o),
    timing: TIMING,
    onSent: () => {
      said++;
      // Before the site's answer is read.
      expect(page.reads).toBe(0);
    },
  });
  expect(applied.status).toBe("applied");
  expect(said).toBe(1);
  fixture();
  const refused = await observation();
  await applyCaptcha({
    bridge,
    observation: refused,
    request: request(refused, { submit: { formFingerprint: "0".repeat(64), control: 0 } }),
    timing: TIMING,
    onSent: () => said++,
  });
  expect(said).toBe(1);
});

test("detection answers the widget's form as a structure, with its fingerprint and no field value", async () => {
  for (const kind of ["hcaptcha_standard", "recaptcha_v3"] as const) {
    fixture(kind);
    const o = await observation();
    expect(o.form).toMatchObject({ ...FORM, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
  }
  fixture();
  page.form = null;
  const found = await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true });
  expect(found).toMatchObject({ status: "detected", observation: { form: null } });
});

test("a chosen control is sent once whatever its words: no label is refused by a keyword list", async () => {
  for (const label of [
    "Subscribe to the newsletter",
    "Pay now",
    "Delete account",
    "Excluir conta",
    "Jetzt kaufen",
    "Abonnieren",
  ]) {
    page = new CaptchaPage("ws://127.0.0.1:9222/devtools/page/tab-1");
    frames[0] = { id: "top", loaderId: "document-1", url: PAGE };
    if (page.form) page.form.submits[0] = { label, enabled: true };
    fixture("hcaptcha_standard");
    const o = await observation();
    expect(await applyCaptcha({ bridge, timing: TIMING, observation: o, request: request(o) })).toEqual({
      status: "applied",
      submission: "navigated",
    });
    expect(page.submitters).toEqual([0]);
  }
});

test("without a chosen control nothing is written, sent or overridden", async () => {
  for (const kind of ["hcaptcha_standard", "recaptcha_v3"] as const) {
    fixture(kind);
    const o = await observation();
    expect(
      await applyCaptcha({ bridge, timing: TIMING, observation: o, request: request(o, { submit: undefined }) }),
    ).toEqual({ status: "refused", reason: "form" });
    expect(page.sentTokens).toEqual([]);
    expect(page.submissions).toBe(0);
    expect(page.userAgents).toEqual([]);
    page = new CaptchaPage("ws://127.0.0.1:9222/devtools/page/tab-1");
  }
});

test("a form that changed since the choice, or a choice for another form, is stale before anything is written", async () => {
  const changes: [string, () => void, (o: CaptchaObservation) => Partial<BrowserCaptchaApplyRequest>][] = [
    ["another control appeared", () => page.form?.submits.push({ label: "Delete account", enabled: true }), () => ({})],
    [
      "a label changed",
      () => {
        if (page.form) page.form.submits[0] = { label: "Pay now", enabled: true };
      },
      () => ({}),
    ],
    ["the choice names another form", () => {}, () => ({ submit: { formFingerprint: "c".repeat(64), control: 0 } })],
  ];
  for (const [, change, patch] of changes) {
    fixture("hcaptcha_standard");
    const o = await observation();
    change();
    expect(await applyCaptcha({ bridge, timing: TIMING, observation: o, request: request(o, patch(o)) })).toEqual({
      status: "stale",
      reason: "form",
    });
    expect(page.sentTokens).toEqual([]);
    expect(page.submissions).toBe(0);
    expect(page.userAgents).toEqual([]);
    page = new CaptchaPage("ws://127.0.0.1:9222/devtools/page/tab-1");
  }
});

test("of several controls only the chosen one sends; a disabled or missing one sends nothing", async () => {
  const two = (enabled: boolean) => {
    page.form = {
      ...structuredClone(FORM),
      submits: [
        { label: "Save draft", enabled: true },
        { label: "Publish", enabled },
      ],
    };
  };
  fixture("hcaptcha_standard");
  two(true);
  let o = await observation();
  expect(
    await applyCaptcha({
      bridge,
      timing: TIMING,
      observation: o,
      request: request(o, { submit: { formFingerprint: o.form?.fingerprint ?? "", control: 1 } }),
    }),
  ).toMatchObject({ status: "applied" });
  expect(page.submitters).toEqual([1]);

  for (const control of [1, 2, null]) {
    page = new CaptchaPage("ws://127.0.0.1:9222/devtools/page/tab-1");
    frames[0] = { id: "top", loaderId: "document-1", url: PAGE };
    fixture("hcaptcha_standard");
    two(false);
    o = await observation();
    expect(
      await applyCaptcha({
        bridge,
        timing: TIMING,
        observation: o,
        request: request(o, { submit: { formFingerprint: o.form?.fingerprint ?? "", control } }),
      }),
    ).toEqual({ status: "refused", reason: "form" });
    expect(page.submissions).toBe(0);
    expect(page.sentTokens).toEqual([]);
  }
});

/** A `<label>`: its own words, and the text of a field inside it (a textarea's, a select's options). */
const label = (own: string, inner = "") => ({
  textContent: own + inner,
  cloneNode: () => {
    const clone = {
      textContent: own + inner,
      querySelectorAll: () => (inner ? [{ remove: () => Object.assign(clone, { textContent: own }) }] : []),
    };
    return clone;
  },
});

describe("the form summary the page answers", () => {
  const summary = new Function(`return ${FORM_SUMMARY}`)() as (form: unknown) => Form | null;
  const control = (tagName: string, type: string, patch: Record<string, unknown> = {}) => ({
    tagName,
    type,
    disabled: false,
    value: "",
    textContent: "",
    labels: [] as ReturnType<typeof label>[],
    getAttribute: (name: string) => (patch.attributes as Record<string, string> | undefined)?.[name] ?? null,
    ...patch,
  });
  const form = (elements: unknown[], attributes: Record<string, string> = {}, frames: string[] = []) => ({
    tagName: "FORM",
    isConnected: true,
    elements,
    getAttribute: (name: string) => attributes[name] ?? null,
    querySelectorAll: (selector: string) =>
      selector === "iframe"
        ? frames.map((src) => ({ getAttribute: (name: string) => (name === "src" ? src : null) }))
        : [],
  });
  const g = globalThis as { document?: unknown };
  const before = g.document;
  beforeEach(() => {
    g.document = { baseURI: "https://shop.example.com/signup?ref=private-ref#top" };
  });
  afterEach(() => {
    g.document = before;
  });

  test("labels and structure, never a value; addresses without query or fragment", () => {
    const email = control("INPUT", "email", { value: "person@example.com", labels: [label(" Email ")] });
    const note = control("TEXTAREA", "textarea", {
      value: "text the site prefilled",
      labels: [label("Message ", "text the site prefilled")],
    });
    const card = control("INPUT", "text", { value: "4111 1111 1111 1111", attributes: { autocomplete: "cc-number" } });
    const hidden = control("INPUT", "hidden", { value: "csrf-value" });
    const subscribe = control("BUTTON", "submit", { textContent: "Subscribe" });
    const pay = control("INPUT", "submit", {
      value: "Pay now",
      disabled: true,
      attributes: { formaction: "/pay?x=1" },
    });
    const out = summary(
      form([email, note, card, hidden, subscribe, pay], { method: "POST", action: "/join?token=abc#f" }),
    );
    expect(out).toEqual({
      method: "post",
      action: "https://shop.example.com/join",
      fields: [
        { type: "email", label: "Email" },
        { type: "textarea", label: "Message" },
        { type: "text", label: "" },
      ],
      submits: [
        { label: "Subscribe", enabled: true },
        { label: "Pay now", enabled: false, action: "https://shop.example.com/pay" },
      ],
      cardFields: true,
    });
    const text = JSON.stringify(out);
    for (const value of ["person@example.com", "prefilled", "4111", "csrf-value", "private-ref", "token=abc"]) {
      expect(text).not.toContain(value);
    }
  });

  test("card fields a payment provider hosts in its own frames make a card form too; other frames don't", () => {
    const fields = [control("INPUT", "email", { labels: [label("Email")] }), control("BUTTON", "submit")];
    const cardForm = (frames: string[]) => summary(form(fields, {}, frames))?.cardFields;
    expect(cardForm(["https://js.stripe.com/v3/elements-inner-card.html"])).toBe(true);
    expect(cardForm(["https://assets.braintreegateway.com/web/3.97.2/html/hosted-fields-frame.min.html"])).toBe(true);
    // The verification's own frame, a look-alike host, a frame with no address: no card form.
    expect(cardForm(["https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile"])).toBe(false);
    expect(cardForm(["https://js.stripe.com.pay.example.com/card.html"])).toBe(false);
    expect(cardForm(["", "about:blank"])).toBe(false);
  });

  test("no live form, or more controls than a summary lists, is no summary", () => {
    expect(summary(null)).toBeNull();
    expect(summary({ ...form([]), isConnected: false })).toBeNull();
    expect(summary(form(Array.from({ length: 9 }, () => control("BUTTON", "submit"))))).toBeNull();
  });
});

describe("the in-page send through the chosen control", () => {
  const send = new Function(`return ${SEND_CHOSEN}`)() as (
    form: unknown,
    expected: string,
    control: number | null,
    write: () => boolean,
  ) => true | false | "form";
  const summary = new Function(`return ${FORM_SUMMARY}`)() as (form: unknown) => unknown;
  const g = globalThis as { document?: unknown };
  const before = g.document;
  beforeEach(() => {
    g.document = { baseURI: "https://shop.example.com/signup" };
  });
  afterEach(() => {
    g.document = before;
  });
  /** A live form with an email field and these submit buttons, counting what it sends and through which button. */
  const live = (labels: string[], disabled: number[] = []) => {
    const sent: unknown[] = [];
    const f = {
      tagName: "FORM",
      isConnected: true,
      elements: [] as Record<string, unknown>[],
      getAttribute: (name: string) => (name === "method" ? "post" : null),
      querySelectorAll: () => [],
      requestSubmit: (submitter?: unknown) => sent.push(submitter ?? null),
    };
    const element = (tagName: string, type: string, patch: Record<string, unknown>) => ({
      tagName,
      type,
      disabled: false,
      isConnected: true,
      value: "",
      textContent: "",
      labels: [],
      form: f,
      getAttribute: () => null,
      ...patch,
    });
    f.elements = [
      element("INPUT", "email", { labels: [label("Email")] }),
      ...labels.map((text, i) => element("BUTTON", "submit", { textContent: text, disabled: disabled.includes(i) })),
    ];
    return { form: f, sent, expected: JSON.stringify(summary(f)), button: (i: number) => f.elements[i + 1] };
  };
  const writer = (ok = true) => {
    const w = {
      calls: 0,
      fn: () => {
        w.calls++;
        return ok;
      },
    };
    return w;
  };

  test("the chosen button sends the form exactly once, after the write", () => {
    const page = live(["Save draft", "Publish"]);
    const w = writer();
    expect(send(page.form, page.expected, 1, w.fn)).toBe(true);
    expect(w.calls).toBe(1);
    expect(page.sent).toEqual([page.button(1)]);
  });

  test("a form that changed after the runner's read sends nothing and writes nothing", () => {
    const page = live(["Subscribe"]);
    (page.button(0) as { textContent: string }).textContent = "Delete account";
    const w = writer();
    expect(send(page.form, page.expected, 0, w.fn)).toBe("form");
    expect(w.calls).toBe(0);
    expect(page.sent).toEqual([]);
  });

  test("a disabled, missing or unnamed button on a form that has buttons sends nothing", () => {
    for (const control of [1, 5, null]) {
      const page = live(["Save draft", "Publish"], [1]);
      const w = writer();
      expect(send(page.form, page.expected, control, w.fn)).toBe("form");
      expect(w.calls).toBe(0);
      expect(page.sent).toEqual([]);
    }
  });

  test("a write that didn't take, or a button gone after it, sends nothing", () => {
    const page = live(["Subscribe"]);
    expect(send(page.form, page.expected, 0, writer(false).fn)).toBe(false);
    expect(page.sent).toEqual([]);
    const gone = live(["Subscribe"]);
    const disable = () => {
      Object.assign(gone.button(0) as object, { disabled: true });
      return true;
    };
    expect(send(gone.form, gone.expected, 0, disable)).toBe("form");
    expect(gone.sent).toEqual([]);
  });

  test("a page library's serializer changes don't make a matching form look changed", () => {
    const page = live(["Subscribe"]);
    const proto = Array.prototype as { toJSON?: () => string };
    proto.toJSON = () => "changed";
    try {
      expect(send(page.form, page.expected, 0, writer().fn)).toBe(true);
    } finally {
      delete proto.toJSON;
    }
    expect(page.sent).toHaveLength(1);
  });
});

describe("the target's answer to the one submission", () => {
  test("a new document that arrives after a few reads is waited for, without sending again", async () => {
    fixture("hcaptcha_standard");
    const o = await observation();
    page.answerAfter = 5;
    expect(await applyCaptcha({ bridge, timing: TIMING, observation: o, request: request(o) })).toEqual({
      status: "applied",
      submission: "navigated",
    });
    expect(page.reads).toBeGreaterThanOrEqual(5);
    expect(page.submissions).toBe(1);
  });

  test("a field the page empties or replaces without a new document is a changed page", async () => {
    fixture("hcaptcha_standard");
    const o = await observation();
    page.answer = "change";
    page.answerAfter = 3;
    expect(await applyCaptcha({ bridge, timing: TIMING, observation: o, request: request(o) })).toEqual({
      status: "applied",
      submission: "changed",
    });
    expect(page.submissions).toBe(1);
  });

  test("no answer within the bounded wait is unchanged: the old widget is not read as a rejection", async () => {
    fixture("hcaptcha_standard");
    const o = await observation();
    page.answer = "none";
    const started = Date.now();
    expect(await applyCaptcha({ bridge, timing: TIMING, observation: o, request: request(o) })).toEqual({
      status: "applied",
      submission: "unchanged",
    });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(page.submissions).toBe(1);
    expect(page.userAgents).toEqual([USER_AGENT, ""]);
  });
});

test("changed tab, document, origin, sitekey and widget refuse without leaking the artifact", async () => {
  const cases: { reason: "document" | "origin" | "sitekey" | "widget"; change: (o: CaptchaObservation) => void }[] = [
    {
      reason: "document",
      change: () => {
        frames[0] = { ...(frames[0] as Frame), loaderId: "document-2" };
      },
    },
    {
      reason: "origin",
      change: () => {
        frames[0] = { ...(frames[0] as Frame), url: "https://other.example.com/checkout" };
      },
    },
    {
      reason: "sitekey",
      change: () => {
        const c = candidate();
        c.sitekey = "another-site-key";
        c.instance = widgetInstance;
        candidates.set("top", [c]);
      },
    },
    {
      reason: "widget",
      change: () => {
        const c = candidate();
        c.instance = "another-widget";
        candidates.set("top", [c]);
      },
    },
  ];
  for (const c of cases) {
    fixture();
    const o = await observation();
    c.change(o);
    expect(await applyCaptcha({ bridge, timing: TIMING, observation: o, request: request(o) })).toEqual({
      status: "stale",
      reason: c.reason,
    });
  }
});

test("reCAPTCHA v3 supplies its artifact to the action-bound submit handler, not an isolated-world write", async () => {
  fixture("recaptcha_v3");
  const o = await observation();
  const result = await applyCaptcha({ bridge, timing: TIMING, observation: o, request: request(o) });
  expect(result).toEqual({ status: "applied", submission: "navigated" });
  expect(JSON.stringify(result)).not.toContain(TOKEN);
  expect(page.submissions).toBe(1);
  const [expression, args] = page.sentTokens;
  expect(String(expression)).toContain("key !== sitekey || options.action !== action");
  expect(JSON.stringify(args)).toContain(TOKEN);
  expect(String(expression)).toContain("form.requestSubmit(submitter)");
  expect(String(expression)).toContain("api.execute = execute");
  expect(page.userAgents).toEqual([USER_AGENT, ""]);
});

test("the fingerprint binds both the structured challenge and its random instance, not the token", () => {
  const base = { kind: "turnstile" as const, origin: "https://shop.example.com", pageUrl: PAGE, sitekey: "site-key" };
  expect(captchaFingerprint(base, "widget-1")).not.toBe(captchaFingerprint(base, "widget-2"));
  expect(captchaFingerprint(base, "widget-1")).not.toBe(
    captchaFingerprint({ ...base, sitekey: "other-site-key" }, "widget-1"),
  );
  expect(captchaFingerprint(base, "widget-1")).toHaveLength(64);
  expect(JSON.stringify(captchaFingerprint(base, "widget-1"))).not.toContain(TOKEN);
});

test("two detections of the same challenge receive different instance fingerprints", async () => {
  fixture();
  const first = await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true });
  fixture();
  const second = await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true });
  expect(first.status).toBe("detected");
  expect(second.status).toBe("detected");
  if (first.status !== "detected" || second.status !== "detected") return;
  expect(first.observation.descriptor.widget.id).not.toBe(second.observation.descriptor.widget.id);
  expect(first.observation.descriptor.widget.fingerprint).not.toBe(second.observation.descriptor.widget.fingerprint);
});

test("a hidden response field with a cleared provider frame is cleared, while a visible challenge remains detected", async () => {
  fixture();
  candidates.set("top", [{ ...candidate(), applicable: false, cleared: true, providerUrl: undefined }]);
  expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toEqual({ status: "cleared" });
  fixture();
  expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({ status: "detected" });
});

test("a unique document-level response field belongs to the live widget; several are ambiguous", async () => {
  fixture("recaptcha_v2");
  expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({ status: "detected" });
  fixture("recaptcha_v2");
  const first = candidate("recaptcha_v2");
  const second = candidate("recaptcha_v2");
  second.response = { objectId: "501" };
  fields.set("501", { nodeId: 51 });
  candidates.set("top", [first, second]);
  expect(await detectCaptcha({ bridge, targetId: "tab-1", allowed: () => true })).toMatchObject({
    status: "ambiguous",
    kind: "recaptcha_v2",
  });
});
