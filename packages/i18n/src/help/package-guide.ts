import type { HelpDocument } from "./types";

/** Code that travels with the help page. The downloadable SKILL.md and both manifests are exercised
 * through the package reader in the engine tests. Keep the examples independent of local file paths. */
type Guide = {
  title: string;
  summary: string;
  skill: string;
  install: string;
  ask: string;
  description: string;
  plan: string;
  optional: string;
  files: string;
  validate: string;
  deliver: string;
  manifest: string;
  minimal: string;
  instructions: string;
  resources: string;
  connections: string;
  purpose: string;
  safety: string;
  signIn: string;
  /** Plugins (ADR 0301, addendum of 2026-12-15): the heading, the rule, what installing one does, an example's why. */
  plugins: string;
  pluginRule: string;
  pluginInstall: string;
  video: string;
  send: string;
  archive: string;
  review: string;
};

const pack = `from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path("team")
assert (root / "manifest.json").is_file()
with ZipFile("team.agentes", "x", ZIP_DEFLATED) as bundle:
    for path in sorted(root.rglob("*")):
        rel = path.relative_to(root)
        if path.is_symlink() or any(p.startswith(".") for p in rel.parts):
            raise ValueError(str(rel))
        if path.is_file():
            bundle.write(path, rel.as_posix())
with ZipFile("team.agentes") as bundle:
    assert bundle.testzip() is None
    print(bundle.namelist())`;

export function packageGuide(words: Guide): HelpDocument {
  const mini = {
    version: 1,
    name: "Studio",
    agents: [{ name: "Luma", handle: "luma", instructions: words.instructions }],
  };
  const resources = {
    skills: ["brief"],
    wiki: [{ title: "Studio", path: "wiki/studio.md", folder: "Studio/Video" }],
    board: {
      name: "Studio",
      columns: [{ name: "Brief", stage: "todo" }],
      tasks: [{ title: "Video", column: "Brief", agent: "luma" }],
    },
    routines: [
      {
        name: "Studio",
        agent: "luma",
        prompt: words.instructions,
        time: "09:00",
        timezone: "America/Sao_Paulo",
        weekdays: ["MO"],
      },
    ],
  };
  const mcps = [{ connector: "notion", agents: ["luma"], why: words.purpose }];
  const plugins = [{ plugin: "heygen", agent: "luma", why: words.video }];
  const example = {
    ...mini,
    agents: [
      {
        ...mini.agents[0],
        role: "Video",
        appearance: { color: "teal", eyes: "happy", accessory: "headphones" },
        skills: ["brief"],
      },
    ],
    ...resources,
    mcps,
    plugins,
  };
  const skill = [
    "---",
    "name: create-agent-package",
    `description: ${JSON.stringify(words.description)}`,
    "---",
    "",
    words.plan,
    "",
    `## ${words.manifest}`,
    "",
    words.minimal,
    "",
    `## ${words.resources}`,
    "",
    words.optional,
    "",
    words.files,
    "",
    "`manifest.json`",
    "",
    "```json",
    JSON.stringify(example, null, 2),
    "```",
    "",
    "`skills/brief/SKILL.md`",
    "",
    "```markdown",
    "---",
    "name: brief",
    `description: ${JSON.stringify(words.purpose)}`,
    "---",
    words.instructions,
    "```",
    "",
    `## ${words.connections}`,
    "",
    words.safety,
    "",
    `## ${words.plugins}`,
    "",
    words.pluginRule,
    "",
    `## ${words.send}`,
    "",
    words.validate,
    "",
    words.deliver,
  ].join("\n");
  return {
    title: words.title,
    summary: words.summary,
    sections: [
      { id: "skill", heading: words.skill, blocks: [words.install, { code: skill }, words.ask] },
      { id: "manifest", heading: words.manifest, blocks: [words.minimal, { code: JSON.stringify(mini, null, 2) }] },
      {
        id: "resources",
        heading: words.resources,
        blocks: [
          words.optional,
          words.files,
          { code: "manifest.json\nskills/brief/SKILL.md\nwiki/studio.md" },
          words.validate,
        ],
      },
      {
        id: "mcps",
        heading: words.connections,
        blocks: [words.safety, { code: JSON.stringify({ mcps }, null, 2) }, words.signIn],
      },
      {
        id: "plugins",
        heading: words.plugins,
        blocks: [words.pluginRule, { code: JSON.stringify({ plugins }, null, 2) }, words.pluginInstall],
      },
      { id: "send", heading: words.send, blocks: [words.archive, { code: pack }, words.review] },
    ],
  };
}
