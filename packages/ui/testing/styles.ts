import { domWindow } from "./dom";

const STYLES = new URL("../src/styles/", import.meta.url).pathname;
const SHEETS = ["tokens", "layers", "pieces", "components", "widgets"];

/** The kit's stylesheets, in the order its `styles.css` loads them. */
export const kitCss = async () =>
  (await Promise.all(SHEETS.map((name) => Bun.file(`${STYLES}${name}.css`).text()))).join("\n");

/** A selector list's parts, split at the commas outside its parentheses. */
function parts(list: string) {
  const out = [""];
  let depth = 0;
  for (const char of list) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (char === "," && depth === 0) out.push("");
    else out[out.length - 1] += char;
  }
  return out.map((part) => part.trim());
}

/**
 * `:is(.a .b, .c) .d` as `.a .b .d` and `.c .d`: happy-dom matches no selector of several parts inside `:is()`, nor
 * inside `:where()`, whose parts keep their zero weight each in a `:where()` of its own.
 */
const written = (selector: string) => {
  const [, name, list = "", rest] = /^:(is|where)\(([^()]*)\)(.*)$/s.exec(selector) ?? [];
  if (!list.includes(" ")) return [selector];
  return parts(list).map((part) => (name === "is" ? part : part.replace(/[^\s>+~]+/g, ":where($&)")) + rest);
};

/** happy-dom skips an `inherit` that beats another rule: this colour, which no sheet uses, says one won. */
const INHERITED = "#010203";

/** Whether a `@media` condition holds, lists and nested ones too, which happy-dom misreads. */
const holds = (query: string): boolean =>
  new Function(
    `return ${query
      .replace(/\([^()]*\)/g, (feature) => String(matchMedia(feature).matches))
      .replace(/\bnot\b/g, "!")
      .replace(/\band\b/g, "&&")
      .replace(/\bor\b|,/g, "||")}`,
  )();

const media = (on: boolean) => `@media ${on ? "all" : "print"}{`;

interface Page {
  width?: number;
  height?: number;
  touch?: boolean;
  /** How wide the box is that each `@container` asks about. */
  container?: number;
}

/**
 * Stylesheets on the test's page, so `styleOf` answers what the cascade gives an element there: selectors, weights,
 * variables and media queries, on a window of that size, under a finger or a mouse. Returns the undo.
 *
 * What happy-dom lacks is written as what it has. The pointer is a mark (`hover` puts it on; `data-pointer-down` is
 * `:active`), `::before` and `::after` are a child of their element (`drawn` gives it), which matches with the same
 * weight, and each part of a selector list, which it weighs by its first match, is a rule of its own. It lays nothing
 * out: with no `container`, `styleOf` throws where a `@container` rule could change the answer, by the property, by a
 * variable it is made of or by what it inherits. A `@layer`'s rules weigh as any other's.
 */
export function applyStyles(css: string, { width = 1280, height = 900, touch = false, container }: Page = {}) {
  const { happyDOM, innerWidth, innerHeight } = domWindow();
  const points = Object.getOwnPropertyDescriptor(navigator, "maxTouchPoints");
  let text = css
    .split("/*")
    .map((part, i) => (i === 0 ? part : part.slice(part.indexOf("*/") + 2)))
    .join("");
  if (container !== undefined) {
    happyDOM.setViewport({ width: container });
    text = text.replace(/@container ([^{@]*)\{/g, (rule, query) =>
      /\bwidth\b/.test(query) ? media(holds(query.replace(/^(?!not\b)[\w-]+/, ""))) : rule,
    );
  }
  happyDOM.setViewport({ width, height });
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: touch ? 5 : 0 });
  const sheet = document.createElement("style");
  sheet.textContent = text
    .replace(/@media (?!all\{|print\{)([^{]*)\{/g, (_, query) => media(holds(query)))
    .replace(/@layer [\w-]+\s*\{/g, media(true))
    .replace(/@supports not\b[^{]*\{/g, media(false))
    .replace(/::(before|after)\b/g, ">x-$1")
    .replace(/:hover\b/g, "[data-pointer-over]")
    .replace(/:active\b/g, "[data-pointer-down]")
    .replace(/:focus-within\b/g, "[data-focus-within]")
    .replace(/:read-write\b/g, ":is(input,textarea)")
    .replace(/(?<![-\w])color:\s*inherit\b/g, `color: ${INHERITED}`)
    // It keeps only the properties it knows, and those of a custom name.
    .replace(/(?<![-\w])-webkit-([\w-]+:)/g, "--webkit-$1")
    // It keeps `overflow` apart from the two it stands for.
    .replace(
      /(?<![-\w])overflow:\s*(\w+)(?:\s+(\w+))?(\s*!important)?/g,
      (_, x, y = x, wins = "") => `overflow-x: ${x}${wins}; overflow-y: ${y}${wins}`,
    )
    .split("}")
    .map((block) => {
      const open = block.lastIndexOf("{");
      const start = Math.max(block.lastIndexOf("{", open - 1), block.lastIndexOf(";", open - 1)) + 1;
      const list = block.slice(start, open);
      if (open < 0 || list.trim().startsWith("@")) return block;
      const rules = parts(list)
        .flatMap(written)
        // No pseudo-element is what a `*` picks.
        .map((selector) => selector.replace(/\*(?!=)/g, ":where(:not(x-before,x-after))"));
      return block.slice(0, start) + rules.map((selector) => selector + block.slice(open)).join("}\n");
    })
    .join("}");
  document.head.append(sheet);
  return () => {
    sheet.remove();
    // A part left in a flex row takes its gap.
    for (const part of document.querySelectorAll("x-before, x-after")) part.remove();
    happyDOM.setViewport({ width: innerWidth, height: innerHeight });
    if (points) Object.defineProperty(navigator, "maxTouchPoints", points);
    else Reflect.deleteProperty(navigator, "maxTouchPoints");
  };
}

const around = (el: Element | null): Element[] => (el ? [el, ...around(el.parentElement)] : []);

/** The pointer over `el`, and so over everything that holds it. Returns what moves it away. */
export function hover(el: Element) {
  const over = around(el);
  for (const e of over) e.setAttribute("data-pointer-over", "");
  return () => {
    for (const e of over) e.removeAttribute("data-pointer-over");
  };
}

/** `el`'s style read afresh: happy-dom keeps an answer until an attribute of the element's own changes. */
function refresh(el: Element) {
  for (const e of document.querySelectorAll("[data-focus-within]")) e.removeAttribute("data-focus-within");
  for (const e of around(document.activeElement)) e.setAttribute("data-focus-within", "");
  for (const e of around(el)) {
    e.setAttribute("data-style-read", "");
    e.removeAttribute("data-style-read");
  }
}

/** A style rule, and the `@container` it waits on. */
type Ruled = [box: string, rule: CSSStyleRule];

const flat = (rules: Iterable<CSSRule>, box = ""): Ruled[] =>
  [...rules].flatMap((rule) => {
    if (rule instanceof CSSStyleRule) return [[box, rule] as Ruled];
    const { cssRules = [], conditionText } = rule as CSSContainerRule;
    if (rule instanceof CSSMediaRule && conditionText === "print") return [];
    return flat(cssRules, rule instanceof CSSContainerRule ? conditionText : box);
  });

/** What a rule says of a property, through its shorthand too (`background` for `background-color`). */
const said = (style: CSSStyleDeclaration, name: string) =>
  style.getPropertyValue(name) || (name.startsWith("--") ? "" : style.getPropertyValue(name.replace(/-[^-]+$/, "")));

const variables = (value: string) => [...value.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1] as string);

/** The page's rules, and the variables a `@container` decides, themselves or by one they are made of. */
function rulesOf(sheets: CSSStyleSheet[]) {
  const rules = sheets.flatMap((sheet) => flat(sheet.cssRules));
  const own = rules.flatMap(([box, { style }]) =>
    Array.from(style)
      .filter((name) => name.startsWith("--"))
      .map((name) => ({ name, box, of: variables(style.getPropertyValue(name)) })),
  );
  const boxed = new Set(own.filter((v) => v.box).map((v) => v.name));
  for (let size = -1; size !== boxed.size; ) {
    size = boxed.size;
    for (const { name, of } of own) if (of.some((v) => boxed.has(v))) boxed.add(name);
  }
  const waits = ([box, { style }]: Ruled, name: string) =>
    box || variables(said(style, name)).some((v) => boxed.has(v));
  const known = new Map<string, Ruled[]>();
  /** The rules that say a property; none when no `@container` can reach it. */
  const saying = (name: string) => {
    let own = known.get(name);
    if (!own) {
      own = rules.filter(([, rule]) => said(rule.style, name));
      if (!own.some((rule) => waits(rule, name))) own = [];
      known.set(name, own);
    }
    return own;
  };
  return { sheets, saying };
}

/** Kept until the page's sheets change. */
let page = rulesOf([]);
function pageNow() {
  const sheets = [...document.styleSheets];
  if (sheets.length !== page.sheets.length || sheets.some((sheet, i) => sheet !== page.sheets[i]))
    page = rulesOf(sheets);
  return page;
}

/** What an element takes from the ones around it when nothing says it of the element itself. */
const PASSED_DOWN =
  /^(--(?!webkit-)|(color|cursor|letter-spacing|line-height|overflow-wrap|pointer-events|visibility|white-space)$|font|text-(align|indent|transform|wrap)|word-)/;

/** Throws when what `name` is on `el` waits on how wide a box is: set there, on what it inherits from or in a variable. */
function sure(el: Element, name: string, asked = name) {
  const named = pageNow().saying(name);
  if (named.length === 0) return;
  for (const e of PASSED_DOWN.test(name) ? around(el) : [el]) {
    const own = named.filter(([, rule]) => e.matches(rule.selectorText));
    const waits = own.find(([box]) => box);
    if (waits)
      throw new Error(
        `${asked === name ? name : `${asked} is made of ${name}, which`} of ${waits[1].selectorText} depends on @container ${waits[0]}: say how wide its \`container\` is`,
      );
    const values = [...own.map(([, rule]) => rule.style), (e as HTMLElement).style].map((style) => said(style, name));
    for (const variable of new Set(values.flatMap(variables))) if (variable !== name) sure(e, variable, asked);
    if (values.some((value) => value && value !== "inherit" && value !== INHERITED)) return;
  }
}

function read(el: Element, name: string): string {
  const property = name.replace(/^-webkit-/, "--webkit-");
  sure(el, property);
  const value = getComputedStyle(el).getPropertyValue(property);
  return value === INHERITED && el.parentElement ? read(el.parentElement, name) : value;
}

/** What `el` gets for `property` under `applyStyles`, once every rule has had its say. */
export function styleOf(el: Element, property: string) {
  refresh(el);
  return read(el, property);
}

/** What `el` draws `before` or `after` its content under `applyStyles`, for `styleOf`. */
export const drawn = (el: Element, where: "before" | "after") =>
  el.querySelector(`:scope > x-${where}`) ?? el.appendChild(document.createElement(`x-${where}`));

/** Faded this far, nobody sees it. */
const FADED = 0.05;
const faded = (opacity: string) => Number.parseFloat(opacity) / (opacity.endsWith("%") ? 100 : 1) <= FADED;

/** Whether a person sees `el` under `applyStyles`: nothing around it hides it or fades it out. */
export function seen(el: Element) {
  refresh(el);
  return around(el).every(
    (e) => read(e, "display") !== "none" && read(e, "visibility") !== "hidden" && !faded(read(e, "opacity")),
  );
}

/** A length in px, `calc()` included. */
export function px(length: string) {
  const sum = length.replace(/calc|px/g, "").trim();
  return /^[-+*/().\d\s]+$/.test(sum) ? Number(new Function(`return ${sum}`)()) : Number.NaN;
}

/**
 * A finger's target on `el` under `applyStyles`: how tall it is (the element's own height, else its line's, and what
 * its `::after` grows past it) and how far it reaches past each side. An `::after` on an element that isn't positioned
 * spreads over whatever box around it is: no part of this target.
 */
export function finger(el: Element) {
  const own = ["height", "min-height", "line-height"].map((p) => px(styleOf(el, p))).find((n) => n > 0) ?? Number.NaN;
  const placed = styleOf(el, "position");
  const after = drawn(el, "after");
  const content = styleOf(after, "content");
  if (/^(|static)$/.test(placed) || /^(|none)$/.test(content) || styleOf(after, "position") !== "absolute")
    return { height: own, side: 0 };
  const sides = styleOf(after, "inset").replaceAll("1lh", styleOf(el, "line-height"));
  const [top = "", right = top, bottom = top] = sides.match(/calc\((?:[^()]|\([^()]*\))*\)|\S+/g) ?? [];
  return { height: own - px(top) - px(bottom), side: -px(right) };
}
