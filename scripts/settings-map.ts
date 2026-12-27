/**
 * The settings map: every settings screen, its cards and their controls, with the path a person clicks and the words
 * that say what each does, as i18n keys (so it reads in all 14 languages). Read from the web app's source: the
 * settings page's sections and an agent page's tabs, the components they render, each `CardHeader`/`Dialog`/`Section`
 * title and each `SettingRow` (its title, hint and the words of its controls). `product_help` searches it, so agents
 * answer "where is…" with the exact path.
 *
 * `bun run settings:map` writes `packages/i18n/src/settings-map.json`; `apps/web/test/settings-map.test.ts` fails
 * when the file is not what this makes, or when a settings row's words can't be read from its source.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { Glob } from "bun";
import { MOVED_SETTINGS_SECTIONS, SETTINGS_SECTIONS, settingsNavModel } from "../apps/web/src/pages/settings-sections";
import { APP_PAGES } from "../packages/client/src/lib/app-pages";
import type { Permission } from "../packages/client/src/lib/permissions";
import { personalSettingsShort } from "../packages/client/src/lib/personal-view";
import { settingsTabs, teamSettings } from "../packages/client/src/lib/settings-nav";
import { en } from "../packages/i18n/src/en";
import type { SettingsMapEntry } from "../packages/i18n/src/settings-map";
import { leaves } from "../packages/i18n/src/tree";

const ROOT = resolve(import.meta.dir, "..");
const WEB = join(ROOT, "apps/web/src");
export const MAP_FILE = join(ROOT, "packages/i18n/src/settings-map.json");

/**
 * Rows whose title is data or a prop, not words of their own: one per device, person, provider… Keyed by file and the
 * title's source; a control outside a row (`file Component <Select>`) that a row or its caller already names. A new one
 * that isn't here and whose title isn't `t("…")` fails the test: give it a key, or list it.
 */
const DATA_ROWS = new Set([
  "components/RightHandSettings.tsx {label}",
  "pages/agent/Work.tsx BrowserForm <OptionList>",
  "components/AccountSettings.tsx {me.user.name}",
  "components/AccountSettings.tsx {p.name}",
  "components/AgentComputer.tsx {agent.name}",
  'components/AgentEmailSettings.tsx {<span className="email-domain__name">{domain.domain}</span>',
  'components/AgentEmailSettings.tsx {<span className="email-domain__name">{mail.domain}</span>}',
  "components/AgentFields.tsx ModelSelect <SearchSelect>",
  "components/AgentSwitches.tsx AgentSwitches <Switch>",
  'components/ApprovalCover.tsx {dir.memberById.get(c.userId)?.name ?? ""}',
  "components/ApprovalsLevelDialog.tsx ApprovalsLevelDialog <OptionList>",
  "components/ConnectorDialog.tsx {name}",
  "components/ConnectorDialog.tsx {view.title}",
  "components/Limits.tsx {membersFullText(t, full.members, full.limit)}",
  'components/MediaSettings.tsx { <> {agent.name} {agent.role && <span className="ac-mediaro',
  "components/MeetingGoogle.tsx {name}",
  "components/PeopleUsage.tsx {m.name}",
  "components/PeopleUsage.tsx {r.name}",
  "components/SectorSelect.tsx SectorSelect <Select>",
  "components/SignInMethods.tsx {provider}",
  "components/StorageSettings.tsx ProviderSteps <Field>",
  "components/StorageSettings.tsx {agent.name}",
  "components/SurfaceLink.tsx {surface}",
  "components/WallpaperDialog.tsx WallpaperPicker <OptionList>",
  "components/ai/AiHub.tsx AccountDialog <OptionList>",
  "components/devices/BrowserDevice.tsx {agent.name}",
  "components/roles/RolePermissions.tsx RolePermissions <Select>",
  "components/roles/RolePermissions.tsx RolePermissions <Switch>",
  "components/roles/RolePermissions.tsx {title}",
  "components/roles/RolesSection.tsx {i.title}",
  "components/roles/WhoDialogs.tsx WhoSees <OptionList>",
  'components/usage/AccountRows.tsx {softBreaks(s.name, "@")}',
  "pages/agent/AlwaysApprove.tsx {label}",
  "pages/agent/AppsCard.tsx {c.label}",
  "pages/agent/AppsCard.tsx {connection.label}",
  "pages/agent/AppsCard.tsx {name}",
  'pages/agent/AppsCard.tsx {softBreaks(b.name, "@.")}',
  "pages/agent/CodingSettings.tsx CodingDialog <Field>",
  "pages/agent/HowItWorks.tsx {line.label}",
  "pages/agent/ToolServersRow.tsx {<code>{server.name}</code>}",
  "pages/agent/brain/pieces.tsx PickList <RadioGroup>",
]);

/**
 * Files whose controls outside a `SettingRow` set nothing by themselves: a form that connects, makes or proves something,
 * or a page's own filters. Their `SettingRow`s still count.
 */
const NOT_SETTINGS = new Set([
  "components/AiApps.tsx",
  "components/Audit.tsx",
  "components/AddPassword.tsx",
  "components/AgentSetup.tsx",
  "components/AvatarBuilder.tsx",
  "components/ConnectorDialog.tsx",
  "components/Connectors.tsx",
  "components/DatabaseConnect.tsx",
  "components/DeleteWorkspace.tsx",
  "components/EmailDomainDialog.tsx",
  "components/FileField.tsx",
  "components/ImportFlow.tsx",
  "components/ImportSheet.tsx",
  "components/MaestriDialog.tsx",
  "components/MailConnect.tsx",
  "components/MemoryFields.tsx",
  "components/NewChannelDialog.tsx",
  "components/PeopleUsage.tsx",
  "components/ReportProblem.tsx",
  "components/UsageQueue.tsx",
  "components/WorkspaceModeDialog.tsx",
  "components/ai/EndpointForm.tsx",
  "components/devices/ConnectDialog.tsx",
  "components/devices/ConnectPhone.tsx",
  "components/devices/DevicesSection.tsx",
  "components/invite/EditDialogs.tsx",
  "components/plugins/PluginFlow.tsx",
  "components/usage/UsageOverview.tsx",
  "components/vault/VaultCertificate.tsx",
  "components/vault/VaultConnections.tsx",
  "components/vault/VaultEnvDialog.tsx",
  "components/vault/VaultImportDialog.tsx",
  "components/vault/VaultItemDialog.tsx",
  "components/vault/VaultNewDialog.tsx",
  "components/vault/VaultSection.tsx",
  "pages/agent/ActivityTab.tsx",
  "pages/agent/EmailTab.tsx",
  "pages/agent/FilesTab.tsx",
  "pages/agent/MemoryTab.tsx",
  "pages/agent/WithWho.tsx",
]);

/** `SettingRow`s that are no settings screen's: a form that makes something, or another page's own. `file#Part`: that
 *  part alone, of a file whose others are settings. */
const OUTSIDE = new Set([
  "components/AgentAudience.tsx#NewAudience",
  "components/ArchiveAgentDialog.tsx",
  "components/RoutineScript.tsx",
  "components/missions/MissionSettings.tsx",
  "components/new-agent/NewAgentDialog.tsx",
  "components/usage/SendPicture.tsx",
  "pages/ConnectPage.tsx",
  "pages/NewAgentPage.tsx",
  "pages/RoutinesPage.tsx",
]);

/** Buttons whose place is the sidebar, repeated where a list is empty. */
const SIDEBAR_BUTTONS = new Set(["newChannel.title", "shell.createAgent"]);

/**
 * What many screens open: read on its own screen, or on none (what a conversation draws, and the steps that connect an
 * app).
 */
const SHARED: Record<string, string | null> = {
  "components/ChartBlock.tsx": null,
  "components/CodeBlock.tsx": null,
  "components/ConnectFlow.tsx": null,
  "components/ConnectRoutine.tsx": null,
  "components/ConnectorDialog.tsx": "connectors",
  "components/ProfileCard.tsx": null,
  "components/TableCard.tsx": null,
  "components/ViaComputer.tsx": null,
  "components/team/AgentsBulk.tsx": null,
  "components/usage/UsageShare.tsx": null,
  "components/widgets/PinToDashboard.tsx": null,
  "pages/agent/brain/BrainDialog.tsx": "agent:overview",
};

/**
 * What people look for in the settings that stands on another screen, or that a screen says only on the way: its words
 * there, by the file that shows them. One that's gone from its file is unread.
 */
const ELSEWHERE: {
  file: string;
  screen: string;
  path: string[];
  page?: string;
  may?: Permission[];
  keys: string[];
  choices?: string[];
}[] = [
  {
    file: "pages/TaskManagerPage.tsx",
    screen: "task_manager",
    path: ["taskManager.title"],
    page: "task_manager",
    may: ["administrator"],
    keys: ["taskManager.pause.button"],
  },
  {
    file: "components/devices/ConnectDialog.tsx",
    screen: "devices",
    path: ["settings.section.devices"],
    page: "computers",
    keys: ["devices.connectComputer"],
  },
  {
    file: "components/MessageMore.tsx",
    screen: "message",
    path: ["contextMenu.label"],
    keys: ["contextMenu.edit", "contextMenu.delete"],
  },
  // The form that makes a channel is in NOT_SETTINGS by file, and a channel's settings show this one part of it.
  {
    file: "components/NewChannelDialog.tsx",
    screen: "channel",
    path: ["shell.sidebarMenu.channelSettings", "channel.settingsNav.permissions"],
    page: "channel",
    keys: ["newChannel.visibility"],
    choices: ["rolesPage.everyoneName", "rolesPage.who.some", "rolesPage.sees.private"],
  },
];

const words = new Map(leaves(en).flatMap(([k, v]) => (typeof v === "string" ? [[k, v] as const] : [])));
const KEYS = new Set(words.keys());
const keyOf = (literal: string) => (KEYS.has(literal) ? literal : null);
/** Keys a template like `settings.sounds.group.${group}` can be. */
const keysLike = (template: string) => {
  const re = new RegExp(
    `^${template
      .split(/\$\{[^}]*\}/)
      .map((s) => s.replace(/[.*+?^()|[\]\\]/g, "\\$&"))
      .join("[^.]+")}$`,
  );
  return [...KEYS].filter((k) => re.test(k)).sort();
};

/** A web source's file from an import's specifier: the app's own (`@/`, relative) or the client package's. */
function importedFile(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? join(WEB, spec.slice(2))
    : spec.startsWith(".")
      ? join(dirname(from), spec)
      : spec.startsWith("@agenteschat/client/")
        ? join(ROOT, "packages/client/src", spec.slice("@agenteschat/client/".length))
        : null;
  if (!base) return null;
  for (const f of [`${base}.tsx`, `${base}.ts`]) {
    try {
      return readFileSync(f, "utf8");
    } catch {}
  }
  return null;
}

/** The string literals of a `const name = [ … ]` in `src`, or in the file it imports `name` from. */
function constArray(name: string, src: string, file: string): string[] | null {
  const own = src.match(new RegExp(`const ${name}\\b[^=]*=\\s*\\[([^\\]]*)\\]`))?.[1];
  if (own) return [...own.matchAll(/"([\w.-]+)"/g)].map((m) => m[1] as string);
  const spec = src.match(new RegExp(`^import (?:type )?\\{[^}]*\\b${name}\\b[^}]*\\} from "([^"]+)"`, "m"))?.[1];
  const other = spec && importedFile(file, spec);
  return other ? constArray(name, other, "") : null;
}

/**
 * The keys a template title can be, from where its one variable comes: `LIST.map((v) =>` over a const array of literals
 * (in the file or imported), or a parameter typed as a union of literals. `before`: the component's source up to the
 * row. Values only known at run time (a server's list): the keys of a family made for it, one with words after the
 * variable (`noticePrefs.category.${c.id}.title`). Else none, so the row is unread: never every key under a prefix,
 * where a card's other words (its toasts, its buttons) would be mapped as settings.
 */
function templateKeys(template: string, before: string, file: string): string[] {
  const holes = [...template.matchAll(/\$\{([^}]*)\}/g)].map((m) => (m[1] as string).trim());
  const hole = holes.length === 1 ? holes[0] : undefined;
  if (!hole) return [];
  const list = /^\w+$/.test(hole)
    ? [...before.matchAll(new RegExp(`(\\w+)\\.map\\(\\(${hole}\\)\\s*=>`, "g"))].at(-1)?.[1]
    : undefined;
  const typed = /^\w+$/.test(hole)
    ? before.match(new RegExp(`\\b${hole}:\\s*("[\\w.-]+"(?:\\s*\\|\\s*"[\\w.-]+")*)`))?.[1]
    : undefined;
  const values = list
    ? constArray(list, files.get(file)?.src ?? before, file)
    : typed
      ? [...typed.matchAll(/"([\w.-]+)"/g)].map((m) => m[1] as string)
      : null;
  const keys = values
    ? values.map((value) => template.replace(/\$\{[^}]*\}/, value))
    : /\}\.\w/.test(template)
      ? keysLike(template)
      : [];
  return keys.filter((k) => keyOf(k) && !NOT_WORDS.test(k));
}

/** Keys that are no words of a setting: every dialog's own ("Copy"), a field's example, a provider's regions, a failure. */
const NOT_WORDS = /^common\.|\.(?:placeholder|search)$|\.awsRegion\.|(?:[Ff]ailed|Error)$/;

/**
 * Every key an expression's string literals and templates name. A lone variable (`{t(label)}`, `{label}`) is read from
 * its `const` in `body`, a record of labels (`VOLUME_LABEL[v]`) from its `const` in `file`.
 */
function keysIn(expr: string, body = "", file = ""): string[] {
  const lone = expr.match(/^\{\s*(?:t\()?(\w+)\)?\s*\}$/)?.[1];
  const declared = lone && body.match(new RegExp(`const ${lone} = ([^;]+);`))?.[1];
  if (declared) return keysIn(declared);
  const out: string[] = [];
  for (const m of expr.matchAll(/"([\w.-]+)"|`([^`]*)`/g)) {
    if (m[1] && keyOf(m[1])) out.push(m[1]);
    else if (m[2]?.includes("${")) out.push(...keysLike(m[2]));
    else if (m[2] && keyOf(m[2])) out.push(m[2]);
  }
  for (const [, name] of expr.matchAll(/\bt\(([A-Z][A-Z_]+)\[/g)) {
    const record = files.get(file)?.src.match(new RegExp(`const ${name}\\b[^=]*= \\{([^}]*)\\}`))?.[1];
    if (record) out.push(...keysIn(record));
  }
  return [...new Set(out)].filter((k) => !NOT_WORDS.test(k));
}

/** The words of a control's choices: the keys it names, and those of a list or a record of labels its body declares. */
function choicesIn(expr: string, decl: Decl, seen = new Set<string>()): string[] {
  const out = keysIn(expr, "", decl.file);
  for (const m of expr.matchAll(/options=\{(\w+)\}|\b([a-z]\w*)\[\w+\]/g)) {
    const name = (m[1] ?? m[2]) as string;
    const declared = !seen.has(name) && decl.body.match(new RegExp(`const ${name}\\b[^=]*= ([\\s\\S]*?);\\n`))?.[1];
    if (declared) out.push(...choicesIn(declared, decl, seen.add(name)));
  }
  return [...new Set(out)];
}

/** Where a tag's controls are written besides between it and its end. */
const heldIn = (tag: string) => ["options", "under"].map((name) => `${name}=${attr(tag, name) ?? ""}`).join(" ");

/** Where a JSX tag that starts at `start` ends (after its `>`), and whether it closes itself. */
function tagEnd(src: string, start: number): { end: number; selfClosing: boolean } {
  let depth = 0;
  let quote = "";
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return { end: i + 1, selfClosing: src[i - 1] === "/" };
  }
  return { end: src.length, selfClosing: true };
}

/** An attribute's value as written (`{…}` or `"…"`), from a tag's source. */
function attr(tag: string, name: string): string | null {
  const at = tag.search(new RegExp(`\\s${name}=[{"]`));
  if (at < 0) return null;
  const from = tag.indexOf("=", at) + 1;
  if (tag[from] === '"') return tag.slice(from, tag.indexOf('"', from + 1) + 1);
  let depth = 0;
  for (let i = from; i < tag.length; i++) {
    if (tag[i] === "{") depth++;
    else if (tag[i] === "}" && --depth === 0) return tag.slice(from, i + 1);
  }
  return null;
}

interface Decl {
  file: string;
  name: string;
  body: string;
}

const files = new Map<string, { src: string; decls: Map<string, Decl>; imports: Map<string, string> }>();

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? join(WEB, spec.slice(2))
    : spec.startsWith(".")
      ? join(dirname(from), spec)
      : null;
  if (!base) return null;
  for (const f of [`${base}.tsx`, `${base}.ts`, join(base, "index.tsx")]) if (files.has(f)) return f;
  return null;
}

function load(edit: (file: string, src: string) => string) {
  files.clear();
  for (const rel of new Glob("**/*.tsx").scanSync(WEB)) {
    const file = join(WEB, rel);
    const src = edit(rel, readFileSync(file, "utf8"));
    const decls = new Map<string, Decl>();
    // A top-level declaration runs to the next one: good enough for components, which never nest.
    const starts = [...src.matchAll(/^(?:export )?(?:default )?(?:async )?(?:function|const|class) (\w+)/gm)];
    starts.forEach((m, i) => {
      const name = m[1] as string;
      decls.set(name, { file, name, body: src.slice(m.index, starts[i + 1]?.index ?? src.length) });
    });
    files.set(file, { src, decls, imports: new Map() });
  }
  for (const [file, f] of files)
    for (const m of f.src.matchAll(/^import (?:type )?\{([^}]*)\} from "([^"]+)"/gm)) {
      const target = resolveImport(file, m[2] as string);
      if (!target) continue;
      for (const part of (m[1] as string).split(",")) {
        const [orig, alias] = part
          .replace(/^\s*type\s+/, "")
          .split(/\s+as\s+/)
          .map((s) => s.trim());
        if (orig) f.imports.set(alias ?? orig, `${target}#${orig}`);
      }
    }
}

const declAt = (ref: string) => {
  const [file, name] = ref.split("#") as [string, string];
  return files.get(file)?.decls.get(name) ?? null;
};
const refOf = (file: string, name: string) => {
  const f = files.get(file);
  if (f?.decls.has(name)) return `${file}#${name}`;
  return f?.imports.get(name) ?? null;
};

const HEADINGS = /^<(CardHeader|CardHead|Dialog|Section)\b/;
/** What sets something outside a `SettingRow`: a labelled form field, or a control named by its own label. */
const CONTROLS = /^(Field|Switch|Segmented|Select|SearchSelect|OptionList|RadioGroup)$/;

/** Whether `pos` is inside a `<name …>…</name>` of `body`. */
const inside = (body: string, name: string, pos: number) =>
  [...body.slice(0, pos).matchAll(new RegExp(`<${name}\\b`, "g"))].some((m) => {
    const { end, selfClosing } = tagEnd(body, m.index);
    return pos < end || (!selfClosing && closeOf(body, name, end) > pos);
  });

/** Where the element whose opening tag `<name …>` ends at `end` closes (after its `</name>`), the same tags nested in it counted. */
function closeOf(body: string, name: string, end: number): number {
  const re = new RegExp(`<${name}\\b|</${name}>`, "g");
  re.lastIndex = end;
  let depth = 1;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    if (!m[0].startsWith("</")) {
      if (!tagEnd(body, m.index).selfClosing) depth++;
    } else if (--depth === 0) return m.index + m[0].length;
  }
  return body.length;
}

/** Where the innermost `<Card>` around `pos` closes; past the body when none is around it. */
function cardEnd(body: string, pos: number): number {
  const around = [...body.slice(0, pos).matchAll(/<Card\b/g)].flatMap((m) => {
    const { end, selfClosing } = tagEnd(body, m.index);
    const close = selfClosing ? end : closeOf(body, "Card", end);
    return close > pos ? [close] : [];
  });
  return around.at(-1) ?? Number.POSITIVE_INFINITY;
}

/**
 * The heading (card or dialog title) in force at `pos` of a body, else the one inherited from where it's rendered. A
 * `Section` or `Dialog` closed before `pos` heads nothing after it, nor does a card's head once its `Card` closed.
 */
function headingAt(body: string, pos: number, inherited: Heading | undefined): Heading | undefined {
  let found: Heading | undefined;
  for (const m of body.slice(0, pos).matchAll(/<(CardHeader|CardHead|Dialog|Section)\b/g)) {
    const { end, selfClosing } = tagEnd(body, m.index);
    if ((selfClosing ? cardEnd(body, m.index) : closeOf(body, m[1] as string, end)) <= pos) continue;
    const tag = body.slice(m.index, end);
    const title = attr(tag, "title");
    // Of a dialog's steps, the last named is the one it opens on: the others are said once something happened.
    const key = title ? keysIn(title, body).at(-1) : undefined;
    const hint = keysIn(attr(tag, "subtitle") ?? attr(tag, "hint") ?? "", body).find((k) => k !== key);
    if (key) found = { key, ...(hint ? { hint } : {}) };
  }
  return found ?? inherited;
}

interface Heading {
  key: string;
  hint?: string;
}

/** A control's `<label>`: the one around it, else the one just before it, as written. */
function labelOf(body: string, pos: number): string {
  const label = [...body.slice(0, pos).matchAll(/<label\b/g)].at(-1);
  if (!label) return "";
  const close = closeOf(body, "label", tagEnd(body, label.index).end);
  return close > pos || pos - close < 400 ? body.slice(label.index, close) : "";
}

/** What the control in a row is called, for a row whose own title is only known at run time ("Thinks with Claude"). */
function controlIn(body: string, from: number, to: number): string[] {
  for (const m of body.slice(from, to).matchAll(/<(Switch|Segmented|Select|SearchSelect)\b/g)) {
    const at = from + m.index;
    const label = attr(body.slice(at, tagEnd(body, at).end), "aria-label");
    const key = label && keysIn(label, body)[0];
    if (key && !words.get(key)?.includes("{{")) return [key];
  }
  return [];
}

interface Screen {
  screen: string;
  path: string[];
  personalPath?: string[];
  may?: Permission[];
  edition?: "cloud" | "selfhost";
  page?: string;
}

/** The components a root file renders for each screen: `{current === "x" && <A />}` and its kin. */
function roots(file: string, variable: string): Map<string, string[]> {
  const f = files.get(file);
  if (!f) throw new Error(`settings map: ${file} is gone`);
  const out = new Map<string, string[]>();
  for (const m of f.src.matchAll(new RegExp(`\\{${variable} === "(\\w+)" && `, "g"))) {
    // The JSX after `&&`: one element, or a parenthesized group.
    let i = m.index + m[0].length;
    let depth = 0;
    let end = i;
    for (; end < f.src.length; end++) {
      const c = f.src[end];
      if (c === "(" || c === "{") depth++;
      else if (c === ")" || c === "}") {
        if (depth === 0) break;
        depth--;
      }
    }
    const names = [...f.src.slice(i, end).matchAll(/<([A-Z]\w*)/g)].map((n) => n[1] as string);
    out.set(m[1] as string, [...(out.get(m[1] as string) ?? []), ...names]);
    i = end;
  }
  return out;
}

const ALL: Permission[] = [
  "read",
  "manage_owners",
  ...(
    readFileSync(join(ROOT, "packages/client/src/lib/permissions.ts"), "utf8")
      .match(/export type RolePermission =([^;]*);/)?.[1]
      ?.match(/"(\w+)"/g) ?? []
  ).map((s) => s.slice(1, -1) as Permission),
];

/** Every settings section, as a team and as a personal workspace show it. */
function settingsScreens(): Map<string, Screen> {
  const t = ((k: string) => k) as never;
  const org = (mode: "team" | "personal", permissions = ALL) =>
    ({ id: "o", mode, permissions, agentMail: {} }) as unknown as Parameters<typeof settingsNavModel>[1];
  const server = (cloud: boolean) => ({ cloud, surface: true, billingUrl: "https://billing.example.com" }) as never;
  const paths = (mode: "team" | "personal") => {
    const model = settingsNavModel(t, org(mode), server(true));
    const selfhost = settingsNavModel(t, org(mode), server(false));
    const items = [...model.main, ...model.advanced, ...selfhost.main, ...selfhost.advanced];
    const label = new Map(items.map((i) => [i.id as string, i.label]));
    const open = SETTINGS_SECTIONS.map((s) => s.id);
    const short = mode === "team" ? teamSettings(true) : personalSettingsShort();
    const out = new Map<string, string[]>();
    for (const s of open) {
      const entry = items.some((i) => i.id === s)
        ? s
        : (items.find((i) => settingsTabs(i.id, open, short).includes(s))?.id ?? s);
      const entryLabel = label.get(entry) ?? `settings.section.${entry}`;
      out.set(s, entry === s ? [entryLabel] : [entryLabel, `settings.section.${s}`]);
    }
    return out;
  };
  const team = paths("team");
  const personal = paths("personal");
  const screens = new Map<string, Screen>();
  for (const s of SETTINGS_SECTIONS) {
    const cloud = s.allowed(org("team"), server(true));
    const selfhost = s.allowed(org("team"), server(false));
    // It asks for something the made-up workspace above doesn't have: say so there, or its permissions read wrong.
    if (!cloud && !selfhost) throw new Error(`settings map: nobody is allowed the section ${s.id}`);
    const may = ALL.filter(
      (p) =>
        p !== "read" &&
        !s.allowed(
          org(
            "team",
            ALL.filter((q) => q !== p),
          ),
          server(cloud),
        ),
    );
    const addresses = [
      s.id,
      ...Object.keys(MOVED_SETTINGS_SECTIONS).filter((k) => MOVED_SETTINGS_SECTIONS[k] === s.id),
    ];
    const page = Object.entries(APP_PAGES).find(([, p]) => addresses.some((a) => p.web === `/settings/${a}`))?.[0];
    const path = team.get(s.id) ?? [];
    const own = personal.get(s.id) ?? [];
    screens.set(s.id, {
      screen: s.id,
      path,
      ...(own.join() !== path.join() ? { personalPath: own } : {}),
      ...(may.length ? { may } : {}),
      ...(cloud && !selfhost
        ? { edition: "cloud" as const }
        : !cloud && selfhost
          ? { edition: "selfhost" as const }
          : {}),
      ...(page ? { page } : {}),
    });
  }
  return screens;
}

/** The map, and the rows whose words it couldn't read (each `file title`). `edit`: a screen's source changed first (tests). */
export function settingsMap(edit = (_file: string, src: string) => src): {
  entries: SettingsMapEntry[];
  unread: string[];
} {
  load(edit);
  const screens = settingsScreens();
  screens.set("right_hand", { screen: "right_hand", path: ["settings.section.right_hand"], page: "right_hand" });
  screens.set("channel", { screen: "channel", path: ["shell.sidebarMenu.channelSettings"], page: "channel" });
  const agentTabs = roots(join(WEB, "pages/AgentPage.tsx"), "view");
  for (const tab of agentTabs.keys())
    screens.set(`agent:${tab}`, { screen: `agent:${tab}`, path: [`agentPage.tabs.${tab}`], page: "agent" });
  const starts: [string, string, string[], Heading?][] = [
    // The dialogs its "How it works" rows open, first: rendered beside the tabs.
    ["agent:overview", join(WEB, "pages/agent/Work.tsx"), ["WorkDialogs"], { key: "agent.howWorks" }],
    ["right_hand", join(WEB, "pages/AgentPage.tsx"), ["RightHandSettingsSection"]],
    ["channel", join(WEB, "pages/ChannelPage.tsx"), ["ChannelDetails"]],
    ...[...roots(join(WEB, "pages/SettingsPage.tsx"), "current")].map(
      ([s, names]) => [s, join(WEB, "pages/SettingsPage.tsx"), names] as [string, string, string[]],
    ),
    ...[...roots(join(WEB, "pages/SettingsPage.tsx"), "page")].map(
      ([s, names]) => [s, join(WEB, "pages/SettingsPage.tsx"), names] as [string, string, string[]],
    ),
    ...[...agentTabs].map(
      ([tab, names]) => [`agent:${tab}`, join(WEB, "pages/AgentPage.tsx"), names] as [string, string, string[]],
    ),
  ];
  const entries = new Map<string, SettingsMapEntry>();
  const unread = new Set<string>();
  const listed = new Set<string>();
  const walked = new Set<string>();
  const add = (e: SettingsMapEntry) => {
    // A button and the dialog it opens, of one name, are one place.
    const key = [e.screen, ...new Set([e.card, e.title])].filter(Boolean).join("|");
    if (!entries.has(key)) entries.set(key, e);
  };
  for (const [screenId, file, names, under] of starts) {
    const screen = screens.get(screenId);
    if (!screen) continue;
    const { screen: _s, ...where } = screen;
    const seen = new Set<string>();
    const walk = (ref: string, inherited: Heading | undefined, call = { tag: "", body: "" }) => {
      const decl = declAt(ref);
      const props = ["title", "label", "hint"].map((p) => attr(call.tag, p));
      const visit = [ref, inherited?.key, ...props].join("|");
      if (!decl || seen.has(visit)) return;
      seen.add(visit);
      walked.add(ref);
      const rel = relative(WEB, decl.file);
      if (Object.hasOwn(SHARED, rel) && SHARED[rel] !== screenId) return;
      /** The keys an attribute names, a prop passed on (`title={title}`) by what its caller gives it. */
      const keysOf = (expr: string) => {
        const prop = expr.match(/^\{(?:t\()?(title|label|hint)\)?\}$/)?.[1];
        const given = prop && attr(call.tag, prop);
        return given ? keysIn(given, call.body) : keysIn(expr, decl.body);
      };
      for (const m of decl.body.matchAll(/<([A-Z]\w*)\b/g)) {
        const name = m[1] as string;
        const heading = headingAt(decl.body, m.index, inherited);
        if (HEADINGS.test(m[0]) || name === "SettingRow") {
          const { end, selfClosing } = tagEnd(decl.body, m.index);
          const tag = decl.body.slice(m.index, end);
          if (name !== "SettingRow") {
            const own = headingAt(decl.body, end, undefined);
            // A dialog that asks to confirm ("Delete it?") sets nothing.
            const asks = name === "Dialog" && own && words.get(own.key)?.endsWith("?");
            if (own && !asks && own.key !== inherited?.key)
              add({ screen: screenId, ...pick(where), card: own.key, ...(own.hint ? { hint: own.hint } : {}) });
            continue;
          }
          const title = attr(tag, "title");
          // `t(cond ? "a" : "b")` is one row under either name; a template names one row per value its variable takes.
          const template = title?.match(/`([^`]*\$\{[^`]*)`/)?.[1];
          const read = template
            ? templateKeys(template, decl.body.slice(0, m.index), decl.file)
            : title
              ? keysOf(title)
              : [];
          const close = selfClosing ? end : decl.body.indexOf("</SettingRow>", end);
          const rows = read.length ? read : controlIn(decl.body, end, close);
          if (!rows.length) {
            const id = `${rel} ${(title ?? "")
              .replace(/\/\/[^\n]*/g, "")
              .replace(/\s+/g, " ")
              .slice(0, 60)}`;
            if (DATA_ROWS.has(id)) listed.add(id);
            else unread.add(id);
            continue;
          }
          const hint = keysOf(attr(tag, "hint") ?? attr(tag, "sub") ?? "").find((k) => !rows.includes(k));
          const choices = choicesIn(heldIn(tag) + decl.body.slice(end, close < 0 ? end : close), decl).filter(
            (k) => !rows.includes(k) && k !== hint,
          );
          for (const row of rows)
            add({
              screen: screenId,
              ...pick(where),
              ...(heading ? { card: heading.key } : {}),
              title: row,
              ...(hint ? { hint } : {}),
              ...(choices.length ? { choices } : {}),
            });
          continue;
        }
        // The page's own way to add something ("Connect a device"): in its head, or with a plus.
        if (name === "Button") {
          const { end } = tagEnd(decl.body, m.index);
          const plus = attr(decl.body.slice(m.index, end), "icon") === '"plus"';
          if (!plus && !inside(decl.body, "SettingsHeadActions", m.index)) continue;
          const [title] = keysIn(decl.body.slice(end, closeOf(decl.body, "Button", end)));
          if (title && !SIDEBAR_BUTTONS.has(title) && !words.get(title)?.includes("{{"))
            add({ screen: screenId, ...pick(where), ...(heading ? { card: heading.key } : {}), title });
          continue;
        }
        if (CONTROLS.test(name)) {
          if (NOT_SETTINGS.has(rel) || ["SettingRow", "Field"].some((n) => inside(decl.body, n, m.index))) continue;
          const { end, selfClosing } = tagEnd(decl.body, m.index);
          const tag = decl.body.slice(m.index, end);
          const own = attr(tag, "label") ?? attr(tag, "aria-label");
          const title = (own ? keysOf(own) : keysIn(labelOf(decl.body, m.index)))[0];
          if (!title) {
            const id = `${rel} ${decl.name} <${name}>`;
            if (DATA_ROWS.has(id)) listed.add(id);
            else unread.add(id);
            continue;
          }
          // Named after one agent, tool or person: a row of data.
          if (words.get(title)?.includes("{{")) continue;
          const hint = keysOf(attr(tag, "hint") ?? "").find((k) => k !== title);
          const close = selfClosing ? end : closeOf(decl.body, name, end);
          const choices = choicesIn(heldIn(tag) + decl.body.slice(end, close), decl).filter(
            (k) => k !== title && k !== hint,
          );
          add({
            screen: screenId,
            ...pick(where),
            ...(heading ? { card: heading.key } : {}),
            title,
            ...(hint ? { hint } : {}),
            ...(choices.length ? { choices } : {}),
          });
          continue;
        }
        const next = refOf(decl.file, name);
        if (next)
          walk(next, heading, { tag: decl.body.slice(m.index, tagEnd(decl.body, m.index).end), body: decl.body });
      }
    };
    for (const name of names) {
      const ref = refOf(file, name);
      if (ref) walk(ref, under);
    }
  }
  // Every screen by its own name, first of its lines: "where is Billing" finds one whose page has no row to read.
  const all = [...screens.values()].flatMap(({ screen, ...where }) => [
    {
      screen,
      ...pick(where),
      ...(KEYS.has(`settings.sectionText.${screen}`) ? { hint: `settings.sectionText.${screen}` } : {}),
    },
    ...[...entries.values()].filter((e) => e.screen === screen),
  ]);
  // A role's switches are a list the server sends, drawn in one row's code: read from the permissions themselves.
  const roles = screens.get("roles");
  for (const p of roles ? ALL.filter((x) => KEYS.has(`permissions.${x}.title`)) : [])
    all.push({
      screen: "roles",
      ...pick(roles as Screen),
      card: "rolesPage.tabs.permissions",
      title: `permissions.${p}.title`,
      hint: `permissions.${p}.desc`,
    });
  for (const { file, keys, ...e } of ELSEWHERE)
    for (const title of keys)
      if (files.get(join(WEB, file))?.src.includes(`"${title}"`)) all.push({ ...e, title });
      else unread.add(`${file} ${title} (in ELSEWHERE, no longer found)`);
  // A listed row that's gone is listed for nothing.
  for (const id of DATA_ROWS) if (!listed.has(id)) unread.add(`${id} (in DATA_ROWS, no longer found)`);
  // A row on a screen the map never comes to: nobody would miss it from the map alone.
  for (const [file, { decls }] of files) {
    const rel = relative(WEB, file);
    for (const [name, { body }] of decls)
      if (
        /<SettingRow\b/.test(body) &&
        !walked.has(`${file}#${name}`) &&
        !OUTSIDE.has(rel) &&
        !OUTSIDE.has(`${rel}#${name}`) &&
        !Object.hasOwn(SHARED, rel)
      )
        unread.add(`${rel} ${name} (on no screen the map reads)`);
  }
  return { entries: all, unread: [...unread].sort() };
}

const pick = ({ path, personalPath, may, edition, page }: Omit<Screen, "screen">) => ({
  path,
  ...(personalPath ? { personalPath } : {}),
  ...(may ? { may } : {}),
  ...(edition ? { edition } : {}),
  ...(page ? { page } : {}),
});

/** One entry a line: a change shows as the lines it touches. */
export const settingsMapJson = (entries: SettingsMapEntry[]) =>
  `[\n${entries.map((e) => `  ${JSON.stringify(e)}`).join(",\n")}\n]\n`;

if (import.meta.main) {
  const { entries, unread } = settingsMap();
  if (unread.length) {
    console.error(
      `Settings rows whose title isn't t("…"): give each a key, or list it in DATA_ROWS.\n${unread.join("\n")}`,
    );
    process.exit(1);
  }
  writeFileSync(MAP_FILE, settingsMapJson(entries));
  console.log(`${relative(ROOT, MAP_FILE)}: ${entries.length} entries`);
}
