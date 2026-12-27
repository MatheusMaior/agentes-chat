# Build an .agentes package

A `.agentes` file is a ZIP archive with `manifest.json` at its root. Send one as an attachment in a direct message
to Lodi, or mention Lodi in the same channel message. Lodi shows the agents and their appearance, resources, scripts
and schedules. Use **Review contents** to see each agent, skill, wiki page, task and routine with its whole text.
Uncheck what you don't want and edit an agent's name, role or instructions there.
The sender can choose **Install package** once or dismiss the card. Only install packages from sources you trust.

## Teach an agent to build a package

The [create-agent-package skill](skills/create-agent-package/SKILL.md) is a standalone skill. Save just its
`SKILL.md` in a ZIP. On the web, open **Skills › Teach something new › .zip file**. On a phone, use
**Skills › Install skill › Upload .zip**. Select the archive, install the skill and choose the agent
that will prepare the team. The help page **Create an .agentes file** includes a copy in each app language.

Try asking the agent to create an `.agentes` for two video editors with a storyboard, a weekly review in your
time zone and a Notion connection for one editor. An agent with file tools can attach the finished archive.
Otherwise it can provide the files and packing steps. Review the archive before sending it to Lodi.

## Try the example

[Estúdio Maré](examples/estudio/manifest.json) builds an editing team. From the repository root, run the following
command with Python 3. It writes `estudio.agentes` to the current directory.

```sh
python3 - <<'PY'
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path("docs/examples/estudio")
with ZipFile("estudio.agentes", "w", ZIP_DEFLATED) as bundle:
    for file in sorted(root.rglob("*")):
        if file.is_file():
            bundle.write(file, file.relative_to(root))
PY
```

The top of the archive should look like this.

```text
manifest.json
skills/ritmo-de-corte/SKILL.md
skills/ritmo-de-corte/references/duracao.csv
wiki/guia.md
```

## Version 1

This is a complete minimal manifest. The [studio example](examples/estudio/manifest.json) adds the optional resources.

```json
{
  "version": 1,
  "name": "Video studio",
  "agents": [
    {
      "name": "Luma",
      "handle": "luma",
      "instructions": "Read the brief and draft a shot list."
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `name`, `description` | The package name and an optional short summary |
| `agents` | 1–20 agents. Each has `name`, `handle` and `instructions`. Optional fields are `role`, `appearance` and `skills`. |
| `skills` | Up to 40 distinct lowercase skill slugs. Each matches the name in `skills/<slug>/SKILL.md`. Place supporting files under the same folder. Each agent's `skills` lists its slugs. |
| `mcps` | Up to 10 distinct MCP connection requests. Each needs `agents` (one or more handles), `why` (up to 200 characters) and exactly one of `connector` or `url`. |
| `plugins` | Up to 10 plugin requests. Each needs `plugin` (a plugin ID), `agent` (one handle) and `why` (up to 200 characters). Ask for a plugin once per agent. |
| `wiki` | Up to 100 entries with `path` inside `wiki/` ending in `.md`, a `title` and an optional `folder` such as `Studio/Production`. |
| `board` | A project `name`, 1–40 `columns` with a unique `name` and a `stage`, and up to 100 `tasks`. Each task has a `title`, a `column` by name and optional `description` and `agent` by handle. |
| `routines` | Up to 20 entries with `name`, `agent` by handle, `prompt`, local `time` in `HH:mm` and an IANA `timezone`. Optional `weekdays` selects days from `MO TU WE TH FR SA SU`. Omit it for daily runs. |

- Handles are 2–32 lowercase letters, digits, hyphens or underscores, starting with a letter or digit. Omit `@`.
- `appearance` takes `color`, `eyes` and an optional `accessory`. Use a six-digit hex color or a preset from
  [the list of colors, eyes and accessories](../packages/tokens/src/look.ts). The default cycles through preset colors.
- Stages are `todo`, `in_progress`, `in_review`, `done` and `canceled`. Two columns can share a stage.
- Routines become active after confirmation and send their reports by direct message. Review the schedule and
  prompts. The agents start without connected apps or computer access. Grant additional access separately.
- The package cannot specify credentials, permissions, commands to run during installation or remote downloads.
  Use UTF-8 for text, relative paths with forward slashes and ordinary files. Hidden files, symlinks, encrypted
  entries and undeclared files are rejected.
- The archive and its expanded contents are each limited to 256 MiB and at most 3,000 files. The manifest may
  use 1 MiB. Wiki and skill documents may use up to 4 MiB combined. Each skill has a separate allowance of 16 MiB
  for text and scripts and 128 MiB for binary files. Workspace permissions, quotas and resource limits still apply.

An agent whose handle is taken in the workspace gets the next free one, such as `luma-2`, and its mentions in the
package's texts follow it. An agent left out takes its routines with it, and its tasks come with no one assigned.
If a skill or column name is taken or a required permission is missing, none of the package is installed. Leave that
item out in the review, or fix the conflict or permissions, and try again. Send a changed archive as a new message so
the updated contents can be reviewed.

## Request MCP access

The example asks for Notion. Pick a `connector` ID from the [MCP presets](../packages/engine/src/connectors/presets.ts).
For an unlisted remote server, specify its public HTTPS `url` instead. Replace the example address with your server's
credential-free endpoint. The following is a single list for the `mcps` field of the studio example.

```json
[
  { "connector": "notion", "agents": ["luma"], "why": "Read approved briefs." },
  { "url": "https://studio.example.com/mcp", "agents": ["luma", "cadu"], "why": "Find licensed audio." }
]
```

Choose a different server for each entry. Use each agent's handle once per entry. Leave out credentials, query strings,
fragments, headers, permission scopes, local commands and environment variables. Never put secrets in paths, prompts or files.

Lodi shows each service, purpose and intended agents before installation. Previewing or installing a package makes
no connection. After installation, the sender chooses **Connect** for each app they want, reviews access and signs in
on the provider's page. If a key is required, enter it only in the connection form. The person can skip an app and
return to the card later. Availability depends on the workspace's connector catalog.

On a new personal account, the named agents receive initial read and write access. Sensitive actions need
approval, unless an agent never asks. If you already connected your personal account, choose **Review access** to
check the agents and permissions. Connecting again preserves existing grants. A check on the card reflects the current grants, so taking an agent off
an account reopens that step.

## Request a plugin

A plugin is a program or a bot that the server installs on one agent, such as HeyGen for avatar videos. Pick a
`plugin` ID from `heygen`, `whatsapp`, `x-api`, `telegram`, `app-store-connect` and `google-play`. The following is a
single list for the `plugins` field of the studio example.

```json
[
  { "plugin": "heygen", "agent": "luma", "why": "Turn approved scripts into avatar videos." },
  { "plugin": "telegram", "agent": "cadu", "why": "Answer the studio's bot." }
]
```

Name one agent per entry. Leave out keys, accounts, phone numbers, versions and commands. The server's own recipe says
what each plugin installs and asks for.

Lodi shows each plugin, purpose and agent before installation. Previewing or installing the package installs no
plugin. After installation, the sender chooses **Install** beside a plugin on the card and follows the plugin's own
steps, such as typing a code on HeyGen's page. This takes the right to manage that agent and the workspace's apps,
and the agent's computer online with commands turned on. Package agents start without **Run code**, which a plugin's
program needs: installing one from the card turns it on for that agent alone, recorded in the audit log. A sender
without those rights sees that an admin installs it. A check on the card marks each plugin that is ready.
