import { redactCommon } from "@agenteschat/adapters";
import type { CodingProject } from "./provider";

const controls = /[\p{Cc}\p{Cf}]/u;

/** Git remotes, canonical keys and web links share one identity. Never return a transport, userinfo or query. */
export function repositoryKey(raw: string | undefined | null): string | undefined {
  if (!raw || raw.length > 2048 || controls.test(raw)) return;
  const value = raw
    .trim()
    .replace(/^git@([a-z0-9.-]+):/i, "$1/")
    .replace(/^(?:https?|ssh|git):\/\/(?:git@)?/i, "");
  const match = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/([\w.-]+(?:\/[\w.-]+)+)\/?$/i.exec(value);
  if (!match?.[1] || !match[2]) return;
  const host = match[1].toLowerCase();
  const slug = match[2].replace(/\.git$/i, "");
  if (slug.split("/").some((s) => !s || s === "." || s === "..") || redactCommon(slug) !== slug) return;
  if (host === "github.com" && slug.split("/").length !== 2) return;
  return `${host}/${host === "github.com" ? slug.toLowerCase() : slug}`;
}

/** Match the provider's absolute path only. Do not resolve symlinks, relatives or shell expressions here. */
export function projectPath(raw: string | undefined | null): string | undefined {
  if (!raw || raw.length > 4096 || controls.test(raw)) return;
  const path = /^[a-z]:[\\/]/i.test(raw) ? raw.replaceAll("\\", "/") : raw;
  if (path.includes("//") || !/^(?:[a-z]:)?\/[^/]/i.test(path) || path.split("/").some((s) => s === "." || s === ".."))
    return;
  return path.replace(/\/+$/, "");
}

const folded = (s: string) => s.trim().normalize("NFC").toLowerCase();

/** Some servers use the full checkout path or a remote URL as the project's title. */
export function projectName({ id, name }: CodingProject) {
  const title = name.trim();
  return title &&
    !controls.test(title) &&
    !/(?:^|[\s(])(?:~?\/|[a-z]:[\\/])|:\/\/|@[^ ]+:/i.test(title) &&
    redactCommon(title) === title
    ? title.slice(0, 160)
    : id;
}

/** The only project fields sent to the model. A folder can be matched without disclosing other paths. */
export function publicProject(project: CodingProject) {
  const { id, repository } = project;
  return { id, name: projectName(project), ...(repository ? { repository } : {}) };
}

/** Both settings pickers only take a name and id. Distinguish equal titles when the provider knows the origin. */
export function projectOptions(projects: CodingProject[]) {
  const safe = projects.map(publicProject);
  const counts = new Map<string, number>();
  for (const { name, repository } of safe) {
    for (const label of [name, repository && [name, repository].join(" · ")]) {
      if (label) counts.set(folded(label), (counts.get(folded(label)) ?? 0) + 1);
    }
  }
  return safe.map(({ id, name, repository }) => {
    if (counts.get(folded(name)) === 1) return { id, name };
    const label = repository ? [name, repository].join(" · ") : name;
    return { id, name: counts.get(folded(label)) === 1 ? label : [label, id].join(" · ") };
  });
}

export type ProjectResolution =
  | { status: "matched"; project: CodingProject }
  | {
      status: "missing" | "empty" | "stale_default" | "ambiguous" | "choose" | "mismatch";
      candidates: CodingProject[];
    };

function matching(projects: CodingProject[], raw: string) {
  const query = raw.trim();
  if (!query) return [];
  const path = projectPath(query);
  if (path) return projects.filter((p) => p.path === path);
  const key = repositoryKey(
    query.replace(/^(https?:\/\/github\.com\/[\w.-]+\/[\w.-]+)\/(?:tree|blob|pull|issues)\/.+$/i, "$1"),
  );
  if (key) return projects.filter((p) => p.repository === key);
  if (/^(?:https?:|ssh:|git:|git@|\/|[a-z]:[\\/])/i.test(query)) return [];
  const slug = /^[\w.-]+\/[\w.-]+$/.test(query);
  return projects.filter((p) => {
    if (slug && p.repository) return repositoryKey(`${p.repository.split("/")[0]}/${query}`) === p.repository;
    return folded(projectName(p)) === folded(query);
  });
}

/** An explicit reference is a constraint even when the model supplies another valid id.
 * Never disambiguate a name with a preference or a fuzzy match. */
export function resolveProject(
  projects: CodingProject[],
  selection: { project?: string | Set<string>; projectId?: string; defaultProjectId?: string | null },
): ProjectResolution {
  const { project, projectId, defaultProjectId } = selection;
  if (!projects.length) return { status: "empty", candidates: [] };
  if (project instanceof Set) {
    // Several links can describe a source and a destination. Even a single local hit needs clarification.
    return { status: "ambiguous", candidates: projects.filter((p) => p.repository && project.has(p.repository)) };
  }
  if (project !== undefined) {
    const candidates = matching(projects, project);
    if (!candidates.length) return { status: "missing", candidates };
    if (candidates.length > 1) return { status: "ambiguous", candidates };
    const selected = candidates[0];
    if (!selected || (projectId !== undefined && selected.id !== projectId)) return { status: "mismatch", candidates };
    return { status: "matched", project: selected };
  }
  if (projectId !== undefined || defaultProjectId != null) {
    const selected = projects.find((p) => p.id === (projectId ?? defaultProjectId));
    if (selected) return { status: "matched", project: selected };
    return projectId !== undefined
      ? { status: "missing", candidates: [] }
      : { status: "stale_default", candidates: projects };
  }
  if (projects.length === 1 && projects[0]) return { status: "matched", project: projects[0] };
  return { status: "choose", candidates: projects };
}

const githubLink = /(?:^|[\s(<\x60"])((?:https?:\/\/|git@)?github\.com[:/][\w.-]+\/[\w.-]+)/gi;
const namedProject =
  /(?:^|\s)(?:project|projeto|reposit[oó]rio|repository|repo|pasta|folder)(?:\s*[:=]\s*|\s+)(?:"([^"\n]+)"|“([^”\n]+)”|'([^'\n]+)'|\x60([^\x60\n]+)\x60|((?:[a-z]:[\\/])?[\\/\p{L}\p{N}_.-]+))/giu;
const possibleSlug = /\b(?:em|no|na|in|for|on)\s+([\w-]+\/[\w-]+)(?=[.,!?]?(?:\s|$))/giu;

/** Avoid listing projects on every reply. A possible mention still needs the live names to interpret it. */
export function mayReferenceProject(texts: string[]) {
  return (
    texts.length > 1 ||
    texts.some(
      (text) => text.search(githubLink) >= 0 || text.search(namedProject) >= 0 || text.search(possibleSlug) >= 0,
    )
  );
}

/** A direct repository link or an explicitly named project in the request must still match when a
 * model forgets the project argument. Only a new project reference in the person's reply supersedes it. */
function reference(text: string, answer: boolean, projects: CodingProject[]) {
  const links = new Set<string>();
  for (const m of text.matchAll(githubLink)) {
    const key = repositoryKey(m[1]?.replace(/\.$/, ""));
    if (key) links.add(key);
  }
  if (links.size > 1) return links;
  if (links.size === 1) return links.values().next().value;
  if (answer) {
    const value = text.trim();
    if (projectPath(value) || projects.some((p) => folded(projectName(p)) === folded(value))) return value;
  }
  for (const named of text.matchAll(namedProject)) {
    const word = named[5];
    // Quotes and absolute folders are explicit even when the target is missing.
    if (!word) return named.slice(1, 5).find(Boolean);
    const value = word.replace(/\.$/, "");
    if (projectPath(value)) return value;
    // "The project has a bug" names no project. Match the longest live title before its first word.
    const rest = folded(text.slice(named.index + named[0].length - word.length));
    const full = projects
      .map(projectName)
      .filter((name) => {
        const title = folded(name);
        return title.includes(" ") && rest.startsWith(title) && /^(?:$|[\s.,:;!?])/.test(rest.slice(title.length));
      })
      .sort((a, b) => b.length - a.length);
    if (full[0]) return full[0];
    if (matching(projects, value).length) return value;
  }
  if (answer) {
    const last = text.split(" · ").at(-1)?.trim();
    if (last && (projectPath(last) || /^[\w.-]+\/[\w.-]+$/.test(last))) return last;
  }
  // "in src/app" can just be a relative folder. Only a known repository constrains this form.
  for (const [, slug] of text.matchAll(possibleSlug)) {
    if (slug && matching(projects, slug).length) return slug;
  }
  return undefined;
}

export function requestedProject(texts: string[], projects: CodingProject[]) {
  for (let i = texts.length - 1; i >= 0; i--) {
    const ref = reference(texts[i] ?? "", i > 0, projects);
    if (ref) return ref;
  }
  return undefined;
}

export function resolveLaunch(
  projects: CodingProject[],
  input: { project?: string; projectId?: string; defaultProjectId?: string | null },
  texts: string[],
): ProjectResolution {
  const reference = requestedProject(texts, projects);
  if (!reference) return resolveProject(projects, input);
  const constrained = resolveProject(projects, { ...input, project: reference });
  if (!input.project) return constrained;
  const supplied = resolveProject(projects, input);
  if (constrained.status !== "matched") return constrained;
  // An explicit answer (e.g. a repository URL) can narrow the original ambiguous title.
  if (supplied.status === "ambiguous" && supplied.candidates.some((p) => p.id === constrained.project.id))
    return constrained;
  if (supplied.status !== "matched") return supplied;
  if (constrained.project.id !== supplied.project.id) return { status: "mismatch", candidates: [] };
  return supplied;
}
