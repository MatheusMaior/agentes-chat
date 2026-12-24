import type { ApiClient, ArtifactContent } from "@agenteschat/client";
import type { StoryObj } from "@storybook/react-vite";
import { mermaidRunsApart } from "@/lib/mermaid";
import type { FakeState } from "../../test/fake-api";
import { ENG_ID, ORG_ID, screen } from "../app";

type Options = NonNullable<Parameters<typeof screen>[1]>;

const REPORT = `# Checkout incident

The \`TypeError\` on \`/api/checkout\` started at 18:04, right after the last deploy.

## What happened

- 142 events since yesterday
- Only empty carts are affected
- **38 customers** tried to pay in that time

## Next steps

1. Fix the cart check
2. Add a test

\`\`\`ts
if (!cart.items.length) return empty();
\`\`\`
`;

/** What the Drive's seeded files hold, in English, by their title. */
const CONTENT: Record<string, ArtifactContent> = {
  "Incident report: checkout": { kind: "document", markdown: REPORT },
  "Most asked for in reviews": {
    kind: "table",
    columns: ["Request", "Mentions", "Average rating"],
    rows: [
      ["Offline mode", "31", "2.6"],
      ["Export to PDF", "18", "3.1"],
      ["Dark theme", "12", "4.0"],
      ["Sign in with Google", "9", "3.8"],
    ],
  },
  "This week's errors": {
    kind: "html",
    html: '<!doctype html><html><body style="font-family:sans-serif;padding:16px"><h1>This week\'s errors</h1><p>142 events, 3 open issues</p></body></html>',
  },
};

const WIKI: { title: string; folder: string; tags: string[]; body: string }[] = [
  {
    title: "Glossary",
    folder: "",
    tags: ["reference"],
    body: "# Glossary\n\n**PR**: pull request.\n\n**Routine**: a scheduled task.",
  },
  {
    title: "Deploy",
    folder: "Processes",
    tags: ["process", "eng"],
    body: "# Deploy\n\nMonday to Thursday only. Back to [[Onboarding]].",
  },
  {
    title: "Onboarding",
    folder: "Processes",
    tags: ["process", "people"],
    body: "# Onboarding\n\nThe first week's steps. Words in the [[Glossary]]. How to ship in [[Deploy]] and the [[Holiday plan]].\n\n## Access\n\nAsk an admin.\n\n## First task\n\nA small issue.",
  },
  {
    title: "Overview",
    folder: "",
    tags: ["start"],
    body: "# Overview\n\nHow Acme works. Start with [[Onboarding]] and see the [[Glossary]].\n\n> [!tip] Tip\n\n## Teams\n\n- [x] Product\n- [ ] Support",
  },
];

/** The fake server's seeded files with English content, and an English wiki in place of its own. */
async function englishFakes(api: ApiClient) {
  for (const file of await api.artifacts.list(ORG_ID)) {
    const content = CONTENT[file.title];
    if (content) await api.artifacts.update(ORG_ID, file.id, { content, baseVersion: file.version });
  }

  for (const page of await api.wiki.tree(ORG_ID)) await api.wiki.remove(ORG_ID, page.slug);
  await api.wiki.purge(
    ORG_ID,
    (await api.wiki.trash(ORG_ID)).map((p) => p.id),
  );
  for (const page of WIKI) await api.wiki.create(ORG_ID, page);
}

/** `screen` with the Drive's files and the wiki in English. */
export function filesScreen(path: string, options: Options = {}): StoryObj {
  const { prepare } = options;
  return screen(path, {
    ...options,
    prepare: async (api) => {
      await englishFakes(api);
      // A diagram's thumbnail says "Rendering…" until this answers (false under the catalog's fixed clock, then kept
      // for the page load): asked before the page mounts, the picture never lands on either side of that change.
      await mermaidRunsApart();
      await prepare?.(api);
    },
  });
}

/** A message in #eng, sent at `at`. */
export const inEng = (id: string, author: FakeState["messages"][number]["author"], body: string, at: string) =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author,
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: at,
  }) as FakeState["messages"][number];
