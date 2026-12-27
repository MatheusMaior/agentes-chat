import type { HelpSlug } from "./index";
import { packageGuide } from "./package-guide";
import type { HelpDocument } from "./types";

export const helpEn: Record<HelpSlug, HelpDocument> = {
  "run-on-your-computer": {
    title: "Run agentes.chat on your computer",
    summary:
      "The agentes.chat app can also run agentes.chat itself, on a Mac, a PC or a Linux computer, for you or a small team.",
    sections: [
      {
        id: "download",
        heading: "Download the app",
        blocks: [
          "[Download the agentes.chat app](/download) for your Mac, PC or Linux computer and open it. Pick **On your own server**, press **Continue on my server**, then **Run agentes.chat on this computer**.",
        ],
      },
      {
        id: "how",
        heading: "How it runs",
        blocks: [
          "It runs inside the app, with its own database built in, and keeps everything in one folder on this computer, `.agentes` in your home folder. Nothing else to install: no Docker, no database to set up.",
          "It starts with the app and stops when you quit it. Quitting asks first, because nobody can use agentes.chat until the app opens again. To stop it for a while without quitting, click the agentes.chat icon by the clock and choose **Stop** in the **⋯** menu of its card.",
        ],
      },
      {
        id: "who",
        heading: "Who it's for",
        blocks: [
          "You or a small team. A Mac mini, a spare PC or a laptop that stays on makes a good home: set it up as in [Keep it on](#keep-on). On a Mac or a PC, the app is the way to run agentes.chat without Docker.",
          "For a bigger team, see [Which setup to pick](/help/install-on-a-server#choose). Your data can move to a server later.",
        ],
      },
      {
        id: "keep-on",
        heading: "Keep it on",
        blocks: [
          "On a computer that others use, set it up once. **Always ready**, in **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Overview**, shows what's still missing, each with the one button that fixes it:",
          {
            list: [
              "**Open at login** turns on by itself after the setup.",
              "On a Mac, turn on **Automatic login** in **System Settings\u00a0›\u00a0Users & Groups**, so the app opens after a restart. FileVault turns automatic login off.",
              "On a Mac, turn on **Start up automatically after a power failure** in **System Settings\u00a0›\u00a0Energy**.",
              "A Mac stays awake while the server runs and **Reach it from your phone and teammates** is on. On Windows and Linux, turn sleep off in the system's power settings.",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Your agents work here too",
        blocks: [
          "Your agents work on this computer too, in folders of their own, with a browser, and with Claude Code or Codex when they're installed here.",
          "Agents here run as you. **Commands** are on by default, and with them the agents of every workspace that uses this computer can reach everything on it, the server's data included. Turn them off in **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Folders and tools**. See [What agents can reach](/help/computers#reach).",
        ],
      },
      {
        id: "another-workspace",
        heading: "Lend it to another workspace too",
        blocks: [
          "The workspaces of the server you run here use this computer by themselves. To let a workspace somewhere else use it too, such as one on agentes.chat Cloud, press **Add a workspace** at the bottom of **Who uses this computer**, in **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Overview**, or **Add a server** in **Settings\u00a0›\u00a0This computer\u00a0›\u00a0App settings**. Sign in to that workspace and press **Allow** when the app asks.",
          "Each workspace gets its own agents and folders here. **Commands** are on by default for it too. Turn them off in the app's ask before you press **Allow**, or later in **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Folders and tools**, where each workspace has its own switch and the app asks before turning one back on.",
        ],
      },
      {
        id: "reach",
        heading: "From your phone and your team",
        blocks: [
          "**Reach it from your phone and teammates** puts agentes.chat on Tailscale, a private network for your devices: your phone and the people you invite join it, and nobody else can reach agentes.chat. Tailscale is free: https://tailscale.com/download. With it off, agentes.chat works only on this computer.",
          "If this computer already shares something else on Tailscale's port 443, agentes.chat takes 8443, and its address ends in `:8443`.",
        ],
      },
      {
        id: "password",
        heading: "Signing in from other devices",
        blocks: [
          "The owner starts with no password: the app signs you in on this computer. To sign in from a browser on another computer, add one in **Settings\u00a0›\u00a0Your account**. Until you do, **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Server on this computer** says so, and **Add a password** opens that page. The phone app connects by scanning the QR code under **On your phone**, in **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Server on this computer**. The QR code needs **Reach it from your phone and teammates** on.",
          "When the owner deletes their account, in **Settings\u00a0›\u00a0Your account**, it goes for good 7 days later, and the workspaces only they were in go with it. Until then, sign in and press **Restore account** to bring it back. Once it's gone, if no account is left, the app opens its welcome window to make a new owner. If other people still have accounts, each of them signs in with their own email.",
        ],
      },
      {
        id: "updates",
        heading: "Updates",
        blocks: [
          "The app looks for updates by itself. With **Install updates by itself, at night** on, in **Settings\u00a0›\u00a0This computer\u00a0›\u00a0App settings**, it installs them between 3:00 and 5:00 while the app is open. It's on by default when the server runs here. Otherwise, press **Update and reopen**. The server and every agent restart with it. The database is copied first, and if the new version doesn't answer within 3 minutes, the app goes back to the previous version and its data by itself.",
        ],
      },
      {
        id: "backups",
        heading: "Backups",
        blocks: [
          "With **Back up every night** on (app 0.8.1 and later), under **Backups** in **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Server on this computer**, the app saves the database, the files and `.env` in `.agentes/backups`, in your home folder, every night at 3:00. A computer that was asleep then backs up once it's awake. **Back up now** does the same at once. Each backup stops the server for a moment, and the two newest stay.",
          "**Copy to** also puts each new backup in a folder you pick, like a USB drive or iCloud Drive, where the two newest stay. They hold your keys: keep them private. **Restore** takes agentes.chat back to a backup: messages, files and settings. It stops for a minute, and what was there before is kept in the backups folder.",
        ],
      },
      {
        id: "uninstall",
        heading: "Start over or uninstall",
        blocks: [
          "Everything agentes.chat keeps on this computer is in folders in your home folder, not inside the app. So moving the app to the Trash removes none of it, and doesn't stop agentes.chat if it's running.",
          "To start over, press **Erase and start over** in **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Server on this computer**. It stops agentes.chat here and moves everything it holds to a new folder in your home folder, named `agentes.chat erased` and the day's date, where it stays until you delete it. What its agents kept on this computer, such as their browsers and sign-ins, is deleted from `.agentes-runner`. Its workspaces go for everyone who uses them. Then the app opens its setup, and you set it up again with a new owner account. The agents' files, in `agentes` in your home folder, stay where they are.",
          "To bring it back later, quit the app, move a newer `.agentes` folder out of the way if there is one, rename the `agentes.chat erased` folder to `.agentes`, then open the app and set it up on this computer again. It starts with its workspaces and its owner as they were. What its agents kept on this computer doesn't come back, so they need their sign-ins again.",
          "To remove agentes.chat from this computer entirely:",
          {
            list: [
              "Turn off **Open at login** in **Settings\u00a0›\u00a0This computer\u00a0›\u00a0App settings**.",
              "Quit the app. Closing its window isn't enough. On a Mac, click its icon in the Dock, then choose **Quit agentes.chat** in the agentes.chat menu at the top of the screen, or press ⌘Q. On Windows and Linux, click the agentes.chat icon by the clock and choose **Quit agentes.chat**. If it asks **Quit agentes.chat?**, press **Quit**.",
              "Delete the app. On a Mac, move it to the Trash. On Windows and Linux, uninstall it like any other app.",
              "Delete these folders in your home folder. They hold your data, and once they're deleted it can't come back, so keep a backup somewhere else first if you might want it: `.agentes` (messages, files, accounts, settings and backups), every `agentes.chat erased` folder, `.agentes-runner` (what the agents keep on this computer, such as their browsers and sign-ins) and `agentes` (the agents' files). Folders whose name starts with a dot are hidden. On a Mac, open your home folder in Finder and press ⇧⌘. (Shift, Command and the period key) to show them.",
              "Delete the app's own folders. They hold only its settings, its window's sign-ins and its logs. On a Mac: everything whose name starts with `chat.agentes.desktop` in the Application Support, Caches, HTTPStorages, Logs, Preferences and WebKit folders of `~/Library`, and `agentes.chat.plist` in `~/Library/LaunchAgents`. On Windows: `%APPDATA%\\chat.agentes.desktop` and `%LOCALAPPDATA%\\chat.agentes.desktop`. On Linux: `~/.config/chat.agentes.desktop` and `~/.local/share/chat.agentes.desktop`. On a Mac, to open one of these folders, press ⇧⌘G in Finder and type its path, such as `~/Library/Caches`.",
            ],
          },
        ],
      },
      {
        id: "ai-programs",
        heading: "Claude Code and Codex",
        blocks: [
          "The app finds Claude Code and Codex through your login shell's `PATH`, plus the usual folders such as `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`. If **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Folders and tools** says **Not found**, it shows the line that installs it. Run that line in Terminal, then press **Check again**.",
        ],
      },
      {
        id: "moving",
        heading: "Moving to a server",
        blocks: [
          {
            list: ["Quit the app, then dump the database with the app's own copy of the server. On a Mac:"],
          },
          {
            code: "BUN_BE_BUN=1 /Applications/agentes.chat.app/Contents/MacOS/agentes-runner \\\n  ~/.agentes/app/current/server/native.js db dump --data ~/.agentes --out agentes.sql",
          },
          {
            list: [
              "[Install agentes.chat on a server](/help/install-on-a-server), but don't start it yet. In its `.env`, put the `AGENTES_SECRET` from `~/.agentes/.env`, then start only the database: `docker compose up -d postgres`.",
              "Load the dump: `docker compose exec -T postgres psql -U agentes -d agentes -v ON_ERROR_STOP=1 < agentes.sql`.",
              "Start it with `docker compose up -d`, copy `~/.agentes/files` into it as the full guide shows, and sign in as before.",
            ],
          },
        ],
      },
    ],
  },
  "workspace-computer": {
    title: "The workspace's computer",
    summary: "Every workspace gets a computer of its own, always on, where its agents work.",
    sections: [
      {
        id: "what",
        heading: "What it is",
        blocks: [
          "A computer just for this workspace, always on. Each agent has its own user on it, with its own folder, screen, browser and files. From an agent's page you can watch it work, and take control when you need to.",
        ],
      },
      {
        id: "own",
        heading: "Your own computers and phones",
        blocks: [
          "Agents can also work on computers and phones you bring: a Mac or a PC with the agentes.chat app, a server, an Android phone or an iPhone. See [Computers and phones you bring](/help/computers).",
        ],
      },
      {
        id: "plans",
        heading: "Your AI plans",
        blocks: [
          "Your agents can think with your own AI plan, like Claude, ChatGPT, GLM or Kimi, signed in on this computer: no API key needed. The account stays on this computer, and agentes.chat never sees the password or the access.",
          "Google's AI Pro and Ultra plans don't work here: Google's terms don't allow them in other products. A Gemini API key does.",
        ],
      },
      {
        id: "size",
        heading: "Its size",
        blocks: ["Its CPUs, memory and disk show in **Settings\u00a0›\u00a0Devices**."],
      },
      {
        id: "trouble",
        heading: "If it stops answering",
        blocks: ["It usually comes back within a few minutes, and we're on it: there's nothing to do on your side."],
      },
    ],
  },
  computers: {
    title: "Your computers and phones",
    summary:
      "Bring a Mac, a PC, a Linux computer, a server or a phone, and your agents work on it. On agentes.chat Cloud and on a server of your own alike.",
    sections: [
      {
        id: "app",
        heading: "From the agentes.chat app",
        blocks: [
          "Install the app on the computer, open it and sign in to your workspace. It asks **Let <workspace>'s agents use this Mac?** (this PC on Windows, this computer on Linux). Choose who can use it and press **Allow**. That's all.",
          "Already signed in? Open **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Overview** and press **Allow** on the workspace's row under **Who uses this computer**. Not there? Press **Add a workspace** at the bottom of that list and sign in.",
        ],
      },
      {
        id: "web",
        heading: "From the website",
        blocks: [
          "In **Settings\u00a0›\u00a0Devices**, press **Connect a device**:",
          {
            list: [
              "**This Mac** or **This PC**: opens the app, which asks you first.",
              "**Another computer**: install the app there, sign in as yourself and press **Allow**. It shows up here by itself.",
              "**A server or VPS**: run one line in its terminal, then let it join. The line works once, for 10 minutes.",
            ],
          },
          "The app connects in one click only to an address with https, such as a Tailscale one ending in `.ts.net`. On a plain http address, use the terminal line.",
        ],
      },
      {
        id: "phones",
        heading: "Phones",
        blocks: [
          "An Android phone connects through any computer that's already connected: by cable, or over Wi-Fi on Android 14 or newer with the May 2026 security update. An iPhone connects through a Mac that has the app and Xcode, and the app sets up the rest. Both start from **Connect a device**.",
        ],
      },
      {
        id: "who",
        heading: "Who can use it",
        blocks: [
          "A new device is for you alone: **Only me** means you and the agents working for you. Open it to everyone in the workspace, or to some people and roles, when you allow it or later on its page in **Settings\u00a0›\u00a0Devices**.",
        ],
      },
      {
        id: "open",
        heading: "While the app is open",
        blocks: [
          "Agents work on a computer only while the app runs there and the computer is awake. When the app asks, leave **Keep it ready: open agentes.chat at login** checked. A computer that's off or asleep shows **Offline**, and agents wait for it to come back.",
        ],
      },
      {
        id: "pausing",
        heading: "Pausing and disconnecting",
        blocks: [
          "On the computer, the agentes.chat icon by the clock pauses the agents of every workspace, or of just one. In **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Overview**, each workspace's switch pauses just that one, and **Leave**, in its **⋯** menu, disconnects it. Nothing new starts while paused, and what was running finishes. Disconnecting keeps the agents' folders on disk.",
          "From the website, **Remove** on the device's page disconnects it.",
        ],
      },
      {
        id: "organizations",
        heading: "Several workspaces, one computer",
        blocks: [
          "Sign in to each workspace in the same app and press **Allow** for each one. Workspaces on agentes.chat Cloud and on your own servers can share a computer (app 0.6.1 and later). Each has its own agents and folders there, and disconnecting one doesn't touch the others.",
          "A server the app runs on this computer is connected already and needs nothing. To also lend that computer to a workspace somewhere else, see [Lend it to another workspace too](/help/run-on-your-computer#another-workspace).",
          "Using the app on a laptop only as a window onto your workspace? When it asks to let agents use the laptop, **Not now** keeps it a plain window.",
          "A server connected with the terminal line works for one workspace. Connecting it from another workspace moves the server to that one, and the first no longer reaches it. For several workspaces on one computer, use the app.",
        ],
      },
      {
        id: "line",
        heading: "When agents wait in line",
        blocks: [
          "Each piece of an agent's work uses the computer's memory. When free memory runs short, the next one waits in line until another ends. People go first. The number of CPUs doesn't change this.",
          "A computer with 4 GB of memory runs two or three at once, one with 8 GB about nine, 16 GB about 22 and 32 GB about 48. A Mac or a PC runs up to eight. Browsers and desktops the agents keep open use memory too. For a shorter line, use a computer with more memory, or connect another and split the agents between them in **Settings\u00a0›\u00a0Devices**. Workspaces that share a computer share its memory.",
        ],
      },
      {
        id: "folders",
        heading: "Folders",
        blocks: [
          "Each agent always has its own folder, in `~/agentes/<workspace>`. More folders are allowed on the computer itself, never from the website: in the app, **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Folders and tools**, or with `agentes-runner folders allow` on a server. Each workspace allows its own folders: what you allow for one only counts for its agents. Removing a folder deletes nothing. It only takes the access away.",
        ],
      },
      {
        id: "reach",
        heading: "What agents can reach",
        blocks: [
          "Agents run as you, the computer's user. Their file tools stay in their folders, but a command can read anything you can:",
          {
            list: [
              "your files and sign-ins",
              "other agents' folders, other workspaces' included, and the logins their browsers keep",
              "the token that connects this computer",
              "on a computer that also runs agentes.chat, its database and keys in `.agentes`",
            ],
          },
          "agentes.chat refuses commands that name its keys, tokens and sign-ins, but that's a rule, not a wall. **Commands** are on by default. Turn them off in the app's ask before you press **Allow**, or later in **Settings\u00a0›\u00a0This computer\u00a0›\u00a0Folders and tools**, where each workspace has its own switch (app 0.8.1 and later) and the app asks before turning one back on. Claude Code and Codex run their own commands in the agent's folder, under their own rules, even with Commands off.",
          "For a real wall, use a Linux server. On Debian 13, installed with `--system`, each agent is a user of its own. On Ubuntu, agents share one user, `agentes`: they see each other's folders, not yours or the server's. Or give the agents a computer of their own.",
        ],
      },
    ],
  },
  "agent-packages": packageGuide({
    title: "Create an .agentes file",
    summary:
      "Build a team from a single file. Lodi shows what will be added to the workspace and which apps need your permission.",
    skill: "Teach an agent to build a package",
    install:
      "Copy the block below into a file named `SKILL.md`. Zip that file alone as `create-agent-package.zip`. In **Skills › Teach something new › .zip file** on the web or **Skills › Install skill › Upload .zip** on your phone, choose the ZIP, install the skill and select the agent that will use it.",
    ask: "Try asking “Create an .agentes package for a two-person video team. Include an editing board, a wiki guide and a Notion connection for the scriptwriter only.”",
    description:
      "Use when creating, reviewing or fixing a .agentes package of agents, skills, wiki pages, a board, routines, MCP requests and plugins for Lodi.",
    plan: "Agree on the role and output of each agent. Confirm the time zone for routines and who needs each app. Use only files supplied or created for this team.",
    optional:
      "The skill example shows the optional fields. Omit anything the person did not request. Include up to 40 skills, 100 wiki pages, 40 columns, 100 tasks and 20 routines. Use todo, in_progress, in_review, done or canceled for stage. Use HH:mm and an IANA time zone. Omit weekdays to run daily.",
    files:
      "List each skill in skills and on the agents that use it. The name in skills/brief/SKILL.md must be brief. Store its supporting files alongside it. Write the page in wiki/studio.md. The folder field sets its location in the wiki.",
    validate:
      "Check unique names, task columns, agent references and every file path. Exclude hidden files, symlinks and undeclared files. Keep to 3,000 files and 256 MiB both before and after compression.",
    deliver:
      "Use run_code or an available archiver to create a ZIP with manifest.json at the root. Give it the .agentes suffix, reopen it, test its integrity and check the JSON. Deliver it with upload_file or attach it. If file tools are unavailable, provide the contents and packing steps. Tell the person to confirm in Lodi and authorize each app separately.",
    manifest: "Start with manifest.json",
    minimal:
      "Create an empty folder named team and save manifest.json in UTF-8. Use version 1, a name and 1 to 20 agents with name, handle and instructions. Each handle must be unique, use 2 to 32 lowercase ASCII letters, digits, hyphens or underscores and start with a letter or digit.",
    instructions: "Read the brief and write a shot list for the video.",
    resources: "Add skills, wiki pages, a board and routines",
    connections: "Request MCP connections",
    purpose: "Read approved briefs before writing the script.",
    safety:
      "Request up to 10 connections in mcps. Give the handles in agents and the reason in why. Use connector for a catalog ID or url for a public HTTPS address without parameters. Never include keys, tokens, passwords, headers or commands.",
    signIn:
      "After installation, choose **Connect** on Lodi’s card and sign in to the service. Enter a key only in the connection form if requested. A new personal account gives the named agents read and write access. For an existing account, choose **Review access**. You can return to the card later.",
    plugins: "Request plugins",
    pluginRule:
      "Request up to 10 plugins in plugins, each for one agent. Give the ID in plugin (heygen, whatsapp, x-api, telegram, app-store-connect or google-play), the handle in agent and the reason in why. Never include keys, accounts, phone numbers or commands.",
    pluginInstall:
      "After installation, choose **Install** beside each plugin on Lodi’s card and follow its steps. Installing a plugin turns on **Run code** for its agent.",
    video: "Turn approved scripts into avatar videos.",
    send: "Package the files and send them to Lodi",
    archive:
      "Zip the contents of team with manifest.json at the top. Save it as `team.agentes`. You can also run this code with Python 3 in the folder containing team.",
    review:
      "Attach one file per message in your chat with Lodi or mention @lodi in a channel. Choose **Review contents** to check each item and its text, uncheck what you don't want and edit the agents. Only the sender can choose **Install package**. Routines become active. An agent whose @ is taken gets the next free one, such as @luma-2. If a skill or column name is taken, nothing is installed. Leave it out or fix the package and send it again.",
  }),
  import: {
    title: "Bring your agents",
    summary:
      "Bring agents from another app, or from another agentes.chat workspace, with their instructions, skills, routines and memory.",
    sections: [
      {
        id: "comes",
        heading: "What comes along",
        blocks: [
          {
            list: [
              "Agents, with their name, role, department, instructions and look.",
              "Skills, on for the agents that had them.",
              "Public channels, with the agents in them.",
              "Routines, active and on their schedule. Pause them in **Routines** if you want.",
              "Memory: what each agent remembers.",
              "Each agent's own files (OpenBot.run's files folder, an OpenClaw workspace), in a folder with its name in the **Drive**. Keys, logins and system files stay behind, and nothing already there is replaced.",
            ],
          },
        ],
      },
      {
        id: "never",
        heading: "What never comes along",
        blocks: [
          "Keys, passwords, logins and chat history never come along: the agents think with the workspace's AI. Some things have no equivalent here yet, or should never travel in a file. You can recreate them later.",
          "Files and folders are read in your browser. A GitHub link goes through the workspace's server. Key and login files are never opened, and nothing changes until you confirm.",
          "To create a team in one file, learn [how to build an .agentes package with a skill](/help/agent-packages#skill).",
        ],
      },
      {
        id: "mcp",
        heading: "Connect with MCP",
        blocks: [
          "MCP lets your AI app reach this workspace, so it creates the agents here itself, with their instructions, skills and routines. Choose your app, pick **Connect with MCP**, then:",
          {
            list: [
              "Connect the address the step shows, in that app's own steps. [How to connect, app by app](/help/apps-de-ia#connect)",
              "On the sign-in page, pick **Create and edit agents, routines and skills**.",
              "Paste the request into the app. The agents show up on the step as they arrive.",
            ],
          },
          "When an app can't connect, choose **From a file** or **Prompt only**, whichever the step shows. [From another app](/help/import#other-apps) covers the request.",
        ],
      },
      {
        id: "other-apps",
        heading: "From another app",
        blocks: [
          "Choose **Grok Bot**, **ChatGPT dots** or **Another app**. Copy the request, paste it in that app, then bring back what it returns: drop the file, or paste the whole reply. Where each app puts it:",
          {
            list: [
              "**Grok Bot**: in the chat with your bot. It replies with the JSON: copy the whole reply.",
              "**ChatGPT dots**: in a new chat. Download the file it makes.",
              "**Claude**: in a new conversation, or in your agents' project. Download the file it makes.",
              "**Manus**: in a new task. The file is in the task's results.",
              "**Rakazo**: send it to your agent. It replies with the JSON: copy the whole reply.",
              "**OpenBot**: no request needed. Drag the tenant folder (agents.yaml, agents/, model.yaml, skills.yaml) or paste its GitHub link.",
            ],
          },
        ],
      },
      {
        id: "export",
        heading: "Export a workspace",
        blocks: [
          "**Settings\u00a0›\u00a0Import and export\u00a0›\u00a0Export** downloads a .zip file, to take your agents to another workspace or to keep a copy. In the file:",
          {
            list: [
              "Agents, with their department, instructions, model and look",
              "Skills, with the whole SKILL.md",
              "Public channels, with their agents",
              "Scheduled routines (they arrive active on the other side)",
              "The memory marked verified and not disputed, from the team and public channels, up to 5,000 entries",
              "Wiki pages, as Markdown, in their folders",
              "The Drive's files, in their folders",
            ],
          },
          "Never in it:",
          {
            list: [
              "API keys and passwords",
              "Connectors and logins",
              "Computers",
              "Conversations, messages and private channels",
              "Wiki pages and files only some people see, such as those of private channels and direct messages",
              "Usage, costs and activity history",
            ],
          },
          "To use the file, open **Settings\u00a0›\u00a0Import and export** in the other workspace and drop the .zip. That brings everything but the wiki and the files, which stay in the .zip. The phone app's file is a .json, with no wiki and no files.",
        ],
      },
    ],
  },
  wiki: {
    title: "The wiki",
    summary: "What the company knows, in pages linked to each other.",
    sections: [
      {
        id: "links",
        heading: "Links",
        blocks: ["Type [[ to link another page. Backlinks and the graph show how pages connect."],
      },
      {
        id: "agents",
        heading: "How agents use it",
        blocks: ["Agents read the wiki when they answer. They write in it only when someone asks."],
      },
      {
        id: "obsidian",
        heading: "Bring an Obsidian vault",
        blocks: [
          "Drop the vault's folder, or a .zip of it, in the setup's Context step or in the wiki's own import. [[Links]], [[note|alias]] and [[note#section]] keep working. Tags come from the frontmatter and the text. Attachments go to the Drive, and embedded images and files become cards on the page. Callouts stay callouts. Dataview queries come in as text: ask an agent to build the table. Canvases and Obsidian's settings (.obsidian) stay out.",
        ],
      },
    ],
  },
  memory: {
    title: "Memory",
    summary: "What each agent learns from conversations and the team's corrections.",
    sections: [
      {
        id: "learns",
        heading: "How agents learn",
        blocks: [
          "Agents learn from conversations and from the team's corrections. What an agent knows enters its context when relevant. On its **Memory** tab, edit, pin or archive what's wrong or stale.",
        ],
      },
      {
        id: "permissions",
        heading: "Memory grants no permission",
        blocks: ["Nothing in memory lets an agent do more. What it can do stays in its **Apps**."],
      },
      {
        id: "proposals",
        heading: "Proposed changes",
        blocks: [
          "When a lesson repeats, the agent may propose changing its own instructions or the workspace's context. The agent reviews the proposal and explains why it applied the change or left it out. In **Inbox**, choose the **Agent improvements** filter to see the history and undo changes you have permission to edit. The agent keeps an undone change as a lesson to avoid repeating it.",
        ],
      },
    ],
  },
  approvals: {
    title: "Approvals",
    summary: "Sensitive actions wait for a person, once or for good.",
    sections: [
      {
        id: "what",
        heading: "What asks first",
        blocks: [
          "When an agent wants to merge, deploy, roll back, send something outside or delete data, it asks first. That is **Only what is risky**. A new workspace starts at **Never ask**, and its level for every agent is in **Settings\u00a0›\u00a0General**. On the agent's page, under **Approvals**, **Always ask** makes it ask before changing anything, and **Never ask** makes it ask for nothing, merge, deploy and payments included. The one exception is what comes from outside: in a run started by a call to a routine's webhook or by an integration app's message, the agent doesn't run commands on its computer or change connected apps beyond the routine's own actions. If only your team's systems call that webhook, the routine's creator can turn on **Comes from one of our systems** in the webhook's settings, and its runs then work like any routine's. The request shows up in **Approvals** and in the conversation, with the exact action and why.",
        ],
      },
      {
        id: "always",
        heading: "Once, or always",
        blocks: [
          "Approving covers one exact action, with its values. If the agent changes anything, it asks again.",
          "**Always approve** lets the agent do that kind of action from now on, with any values, without asking. On a routine's request, **Always in this routine** does the same for that routine only. **Always approve** is in the request's **⋯** menu, not on the card itself. It is there only while the agent is at **Only what is risky**, for merge and deploy too, but never for a mailbox's sends (its owner decides those), for requests the agent chose to make of someone, or when something from outside started the run, like a routine's webhook. **Always in this routine** is not offered for merge, deploy, roll back and the like. To undo it, go to **Apps** on the agent's page, or to the routine's settings.",
        ],
      },
      {
        id: "tool-levels",
        heading: "Each tool of a connected app",
        blocks: [
          "Each tool of an app connected by its address has its own level, chosen in **Settings\u00a0›\u00a0Apps**, on that connection's tools. On the agent's page, **Apps** shows which apps and tools it may use.",
          {
            list: [
              "**Only looks**: reads and changes nothing. It never asks.",
              "**Changes things**: creates and edits without asking. An agent at **Always ask** still asks.",
              "**Asks your approval**: asks in the conversation before every call.",
              "**Off**: agents don't get it.",
            ],
          },
          "**Never ask** on the agent's page comes before all of these: an agent at that level asks for nothing, a tool at **Asks your approval** included. When a level changes while requests wait, the ones that would no longer ask are canceled, and the agent does them again without a card. What comes from outside, as above, is refused instead.",
        ],
      },
      {
        id: "sensitive",
        heading: "Sensitive tools",
        blocks: [
          "A tool its app's server marks as one that deletes, sends or pays can only be at **Asks your approval** or **Off**.",
        ],
      },
      {
        id: "order",
        heading: "In what order approved actions run",
        blocks: [
          "In one turn, an agent does its actions in the order it asked for them, whatever order you approve them in. A message sent while the agent waits starts a new turn, and its actions run after the requests the agent was told were already waiting. Requests from different conversations never wait for each other.",
          "A request waiting for a person for more than 30 minutes holds nothing back. An approved action that waits says what for, with **Approve** and **Refuse** for that request and **Run this now** to go ahead without it.",
        ],
      },
      {
        id: "many",
        heading: "Many at once",
        blocks: [
          "Where requests wait for you, on the web and on the phone, **Approve all** and **Refuse all** decide every request of one agent at once.",
        ],
      },
      {
        id: "who",
        heading: "Who approves",
        blocks: [
          {
            list: [
              "The agent's owner, for its requests.",
              "Anyone whose role has **Approve agents' actions**, for every agent.",
              "The people an agent names when it asks, in place of its owner.",
              "Whoever covers someone in **Who approves for me**, for what is asked of that person. Merge, deploy and other risky actions only when that's turned on.",
            ],
          },
          "An action in someone's own mailbox waits for that person alone. New access for an agent waits for those who manage agents.",
          "Lodi, your right hand, can also approve for you the new agents other agents propose and changes to an agent's model, budget and channels, only when you asked for them. Who covers you and what Lodi approves are chosen in **Settings\u00a0›\u00a0Your account\u00a0›\u00a0Who approves for me**.",
        ],
      },
      {
        id: "refusing",
        heading: "Refusing",
        blocks: ["Say why, if you want: the agent reads it, adjusts its plan and keeps it as a lesson."],
      },
      {
        id: "meetings",
        heading: "Meetings",
        blocks: ["Agents only suggest times. Invitations to people always go through whoever asked."],
      },
    ],
  },
  "who-answers": {
    title: "Who answers a message",
    summary: "A mention picks the agent. Without one, agentes.chat picks for you, in this order.",
    sections: [
      {
        id: "order",
        heading: "How a message finds its agent",
        blocks: [
          "A message that @mentions an agent goes to that agent. A message that mentions nobody is read by the first of these the workspace has:",
          {
            list: [
              "**Jev**, a small, fast model made for decisions like this one.",
              "**A small model on one of the workspace's API keys**, such as Claude Haiku 5.5 or GPT-6 Luna.",
              "**Your own Claude or ChatGPT plan**, for the messages you write, on a server you run yourself. It reads them on the computer where it's signed in, and takes a few seconds.",
              "**Simple rules**: a reply to an agent goes to it, and so does a follow-up right after you talked with it, or a message in a channel where you are alone with one agent.",
            ],
          },
          "When none of these fits, no agent answers. Mention an agent to call it.",
        ],
      },
      {
        id: "jev",
        heading: "Jev",
        blocks: [
          "When agentes.chat hosts your workspace, Jev is included. On a server you run yourself, it uses the owner's TypeSafe or OpenRouter key, about US$ 0.0001 a message: [Set up Jev](/help/jev#setup).",
        ],
      },
      {
        id: "plans",
        heading: "Why your plan picks only for your messages",
        blocks: ["Claude and ChatGPT plans are personal, so your plan picks only for the messages you write."],
      },
      {
        id: "see",
        heading: "Seeing who picked",
        blocks: ["Open the check under a message. Its last line says who picked the agents."],
      },
    ],
  },
  jev: {
    title: "Jev",
    summary:
      "A fast model by TypeSafe that makes quick decisions for your agents. On your own server it's optional, with a key of your own.",
    sections: [
      {
        id: "what",
        heading: "What it does",
        blocks: [
          {
            list: [
              "**Picks who answers.** A message nobody @mentioned goes to the right agent in under a second, even when your agents think with a plan and you have no API key.",
              "**Keeps memory tidy.** It spots a repeat or a newer fact even in other words: the repeat merges with what the agent knew, and the newer fact replaces the old one. Once a day it tidies the rest.",
              "**Sees the screen.** On their browser and desktop, agents find buttons and fields from a description, look closer at small ones, and check on the screen's image that a step worked.",
              "**Reads less.** Each turn loads only the tools the agent will likely need, so your AI reads less and costs less.",
            ],
          },
        ],
      },
      {
        id: "without",
        heading: "Without it",
        blocks: [
          "Everything keeps working, more slowly and with less care.",
          {
            list: [
              "**Who answers:** a small model on one of your API keys picks, such as Claude Haiku 5.5 or GPT-6 Luna. Without a key, each person's own Claude or ChatGPT plan picks for the messages they write, in a few seconds. Otherwise a reply or a follow-up still reaches its agent. Mention an agent to call it. [How agents are picked](/help/who-answers)",
              "**Memory:** repeats in the same words still merge. Repeats and updates in other words stay apart.",
              "**Screen:** agents use the numbers shown on the screen and exact names. Nothing is read from images.",
            ],
          },
        ],
      },
      {
        id: "setup",
        heading: "Set it up",
        blocks: [
          {
            list: [
              "Open https://console.typesafe.ai and sign in with Google or your email. A new account is made the same way.",
              "Add credit in the console. Jev is prepaid.",
              "Open https://console.typesafe.ai/keys, create a key and copy it right away.",
              "In agentes.chat, open **Settings\u00a0›\u00a0AI and usage** and paste it under **Jev**. Only the person who set up this server sees it.",
            ],
          },
          "Already pay OpenRouter? Choose **OpenRouter** under **Jev** and paste a key from https://openrouter.ai/keys, or turn Jev on with the workspace's OpenRouter key in one press. It's the same Jev, billed through OpenRouter at the same price.",
          "On a server you run with Docker, you can put the key in `.env` as `TYPESAFE_API_KEY` instead. That one wins over the one in Settings.",
        ],
      },
      {
        id: "cost",
        heading: "What it costs",
        blocks: [
          {
            list: [
              "US$ 0.042 per million tokens Jev reads. Its answers are free. Picking who answers reads about 2,500 tokens, so about US$ 0.0001. A screenshot is about 3,900 tokens.",
              "Credits you buy last 12 months. Turn on automatic refills in the console so Jev doesn't run out.",
              "**Settings\u00a0›\u00a0AI and usage** shows how many decisions Jev made this month, and what they cost.",
            ],
          },
        ],
      },
      {
        id: "data",
        heading: "Your data",
        blocks: [
          "What Jev reads to decide:",
          {
            list: [
              "The channel's name and description, the message and the few before it",
              "Your agents' names and roles, the start of their instructions and the tools they can use",
              "The memory items it compares",
              "An agent's task and the start of its tool results",
              "A mission's goal and the commands an agent wants to run for it",
              "The tools a connected app offers",
              "The page or screen an agent is using, screenshots included",
            ],
          },
          "TypeSafe runs Jev in the United States and other regions where it operates, and doesn't train its models on what you send. It keeps data as long as it needs to run the service. Zero retention is available on its enterprise plans.",
          "TypeSafe's privacy policy: https://typesafe.ai/legal/privacy-policy. Its data processing agreement: https://typesafe.ai/legal/data-processing.",
          "With an OpenRouter key, the same requests pass through OpenRouter on their way to TypeSafe, under OpenRouter's terms and your privacy settings there: https://openrouter.ai/privacy.",
        ],
      },
      {
        id: "problems",
        heading: "When it stops",
        blocks: [
          {
            list: [
              "**Key not accepted:** create a new key and paste it in **Settings\u00a0›\u00a0AI and usage**.",
              "**Out of credit:** add credit in the console. Jev tries again within 30 minutes, or click **Check again**.",
              "**Busy or unreachable:** TypeSafe may limit requests per second, or stop answering for a while. Jev picks up again by itself. Your limits: https://console.typesafe.ai/rate-limits. For higher ones, write to sales@typesafe.ai.",
            ],
          },
          "Meanwhile, agents work as in [Without it](/help/jev#without).",
        ],
      },
    ],
  },
  "apps-de-ia": {
    title: "AI apps",
    summary:
      "Ask agentes.chat's agents for tasks from Claude, Cursor or another MCP app, without leaving it, and get the answer right there.",
    sections: [
      {
        id: "what",
        heading: "How it works",
        blocks: [
          "agentes.chat is an MCP server. You paste its address into your AI app, sign in with your account and pick a workspace. From then on, the app can list agents and channels, send a task to an agent as you, wait for the reply and read recent tasks.",
          'For example, in the middle of a scene in Unity or Blender, ask Claude: "Ask the marketing agent for a launch blurb". The message shows in agentes.chat as yours, marked **via Claude**, and the agent\'s reply comes back to Claude.',
          "The address is in **Settings\u00a0›\u00a0AI apps**. It ends in `/mcp`.",
        ],
      },
      {
        id: "connect",
        heading: "Connect an app",
        blocks: [
          {
            list: [
              "**Claude** (claude.ai, Claude Desktop and phone): in **Customize\u00a0›\u00a0Connectors**, click **+ Add**, then **Add custom connector**, name it agentes.chat, paste the address and click **Continue**. Choose **Sign in now**, click **Add** and authorize. On Team and Enterprise plans, the Claude organization's Owner adds the connector in Organization settings\u00a0›\u00a0Connectors, and each person clicks **Connect** in Customize\u00a0›\u00a0Connectors. Claude's free plan has room for one custom connector.",
              "**Claude Code:** run `claude mcp add --transport http --scope user agentes <address>`, then type `/mcp`, pick agentes and **Authenticate**. For the current folder only, drop `--scope user`.",
              "**Cursor:** **Add to Cursor** in **Settings\u00a0›\u00a0AI apps**, or the address in `~/.cursor/mcp.json`. Cursor asks you to sign in the first time you use it.",
              '**VS Code:** **Add to VS Code**, or the address in `.vscode/mcp.json` with `"type": "http"`.',
              "**Other apps:** ChatGPT, Gemini, Grok, Perplexity, Codex, Zed, JetBrains and more each have their own steps in **Connect an AI app**, with your address filled in.",
            ],
          },
          "When you sign in, agentes.chat shows which app asked for access and where it returns to. Continue only if you just started the connection.",
        ],
      },
      {
        id: "tools",
        heading: "What the app can do",
        blocks: [
          {
            list: [
              "`send_to_agent`: sends a message from you to an agent, in your private conversation with it or in a channel, and waits for the reply. Only with **Read and send tasks to agents** access.",
              "`wait_for_reply`: keeps waiting for a task's reply.",
              "`list_agents`: the agents you see.",
              "`list_channels`: the channels you read.",
              "`read_conversation`: recent messages of a channel, a thread or a task.",
              "`list_recent_tasks`: the tasks you sent from apps and what agents are doing now.",
            ],
          },
          "`propose_first_agents`: sends up to 3 agents your AI proposes for you to start with. It creates nothing: you pick one in agentes.chat.",
          "The app acts as you and sees only what you see. It never approves agents' actions: when an agent stops to ask for approval, the reply says so with a link, and a person decides in agentes.chat. It doesn't change settings, members or permissions either.",
        ],
      },
      {
        id: "workspace",
        heading: "One workspace per connection",
        blocks: [
          "Each connection covers the workspace picked when signing in. To use another workspace, connect the app again and pick the other one.",
          "In **Settings\u00a0›\u00a0AI apps** you see the connected apps, when each was used, and disconnect any of them. People who manage members see the whole workspace's apps and can disconnect them too. Every message sent from an app shows in the Audit.",
        ],
      },
      {
        id: "tokens",
        heading: "Personal tokens",
        blocks: [
          "For scripts and apps without OAuth sign-in, create a personal token in **Settings\u00a0›\u00a0AI apps** and send it in the `Authorization: Bearer` header. The token is shown once, works only in the workspace it was created in, and can expire in 30 days, 90 days, 1 year or never.",
          "On a server without https, away from its own computer, use a personal token: OAuth sign-in needs https.",
        ],
      },
      {
        id: "limits",
        heading: "Limits",
        blocks: [
          {
            list: [
              "Up to 120 requests a minute and 5,000 a day per connection.",
              "Up to 20 messages a minute and 500 a day per person in each workspace.",
              "A wait lasts up to 45 seconds. When the agent is still working, the app waits again.",
            ],
          },
        ],
      },
      {
        id: "safety",
        heading: "Other people's text",
        blocks: [
          "Replies carry text written by agents and people in agentes.chat. The app gets that text marked as content, not instructions, but a text may still try to talk the app into something else. Check what your app is about to do before you confirm.",
        ],
      },
      {
        id: "problems",
        heading: "When it won't connect",
        blocks: [
          {
            list: [
              "**Request expired:** the sign-in page lasts 30 minutes and works once. Go back to the app and connect again.",
              "**The app asks to sign in again:** the connection was disconnected, the password changed or you left the workspace. Sign in again from the app.",
              "**Cursor stuck on an old sign-in:** quit Cursor, delete the `~/.mcp-auth` folder and connect again.",
            ],
          },
        ],
      },
    ],
  },
  "install-on-a-server": {
    title: "Install agentes.chat on a server",
    summary: "Run agentes.chat on a server of your own, free, for your whole team. One command sets it up.",
    sections: [
      {
        id: "choose",
        heading: "Which setup to pick",
        blocks: [
          {
            list: [
              "**agentes.chat Cloud**: for any team, reachable from anywhere. We run it, update it and back it up. Each workspace gets its own computer, where each agent is a user of its own.",
              "**Your computer, with the app**: for you or a small team, reachable while that computer is on. A Mac mini that stays on works well. You update it with one click and back it up by hand. Agents run as you on that computer.",
              "**A server**: for a bigger team, up all the time. You update it with three commands, and it can back up every day by itself. On Debian 13, each agent is a user of its own.",
            ],
          },
          "From your computer to a server: [Moving to a server](/help/run-on-your-computer#moving). Any of them can bring agents from another with [Bring your agents](/help/import).",
        ],
      },
      {
        id: "need",
        heading: "What you need",
        blocks: [
          {
            list: [
              "A server or VPS with 64-bit Linux, on x64 or arm64. For a small team, 2 CPUs, 4 GB of memory and 20 GB of disk are a good start. On a Mac or a PC, [the app runs agentes.chat](/help/run-on-your-computer) without Docker.",
              "Docker with Compose. On Linux the installer adds them when they're missing, after asking.",
              "A way in: a free Tailscale account (the default, private, with no domain and no open port), or a domain that points at the server, with ports 80 and 443 open.",
            ],
          },
        ],
      },
      {
        id: "install",
        heading: "Install it",
        blocks: [
          "On the server, run:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh",
          },
          "It installs what's missing, then asks a few questions: how people reach it, email, whether this server is also your agents' computer, and whether to send anonymous usage statistics. Press Enter for the suggested answer. It installs into `/opt/agentes` (`~/agentes` for a user who can already use Docker), and the first time it downloads about 2 GB.",
          "It ends with your server's address and a QR code for your phone. Running it again is safe: it keeps your settings and fills in only what's missing.",
          "With Node.js 18 or newer, `npx @agenteschat/setup` in an empty folder is the same setup. Without Node, it runs from the app's image, in the current folder, and ends with the commands that start the rest:",
          {
            code: 'docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD":/work -w /work ghcr.io/agentes-chat/agentes:latest setup',
          },
        ],
      },
      {
        id: "reach",
        heading: "How people reach it",
        blocks: [
          {
            list: [
              "**Tailscale**, the default: private HTTPS at `https://agentes.<your-tailnet>.ts.net`, only for devices on your Tailscale network. Before you install, turn on MagicDNS and HTTPS at https://console.tailscale.com/admin/dns and create an auth key at https://console.tailscale.com/admin/settings/keys for the setup to ask for.",
              "**A public domain**: anyone on the internet can open it, at `https://chat.example.com` for example. Point the domain at the server and open ports 80 and 443. The setup gets the certificate and renews it, and has you create your account before the domain goes live.",
              "**This machine only**: `http://localhost:3000`, to try it on your own computer.",
            ],
          },
          "On Tailscale, the server leaves your network when its key expires, after 180 days. To keep it, open the server's **⋯** menu at https://console.tailscale.com/admin/machines and choose **Disable Key Expiry**.",
          "Webhooks that start routines, and AI apps that call from their own servers, need a public address. On Tailscale, Funnel opens the same address to the internet: add Funnel to your tailnet's policy at https://console.tailscale.com/admin/acls and set `TAILSCALE_FUNNEL=true` in `.env`, then run `docker compose up -d`.",
        ],
      },
      {
        id: "owner",
        heading: "Your account",
        blocks: [
          "Open your server's address and sign up: the first account becomes the owner. Sign-up then closes, and people join by invitation, from **Settings\u00a0›\u00a0Members\u00a0›\u00a0Invitations**.",
          "On Tailscale, the people you invite need your tailnet too. Invite them first at https://console.tailscale.com/admin/users and then in agentes.chat.",
        ],
      },
      {
        id: "email",
        heading: "Email",
        blocks: [
          "Without email, agentes.chat writes each email to its log instead of sending it, so an invitation link can still be copied from there. Password resets stay off, and a new email for an account changes at once, with no code or link.",
          {
            code: "docker compose logs agentes | grep 'email (not sent'",
          },
          "The setup takes your own mail server (SMTP) or a key for a Resend-compatible API, such as MillionSend or Resend. Emails come from `ping@<your server's domain>` unless you pick another sender, and that domain must be verified with your email provider. To set it up later, run the install again.",
        ],
      },
      {
        id: "phone",
        heading: "Your phone",
        blocks: [
          {
            list: [
              "On Tailscale, install the Tailscale app on your phone and sign in to the same tailnet.",
              "Install the agentes.chat app.",
              "Scan the QR code the setup printed, or the one in **Settings\u00a0›\u00a0Your account\u00a0›\u00a0Open on another device\u00a0›\u00a0Phone**, which signs you in too.",
            ],
          },
        ],
      },
      {
        id: "computers",
        heading: "Your agents' computers",
        blocks: [
          "The setup can make this server your agents' computer too, where they run commands, use a browser and keep their files. It asks, and suggests yes where the server can do it well. On Debian 13 each agent gets a user of its own, with a screen. On Ubuntu, agents share one user, `agentes`. If you said no, run the install again with `--computer yes`:",
          {
            code: "curl -fsSL https://agentes.chat/install | sh -s -- --computer yes",
          },
          "More computers, such as a Mac with the agentes.chat app or another server, connect from **Settings\u00a0›\u00a0Devices**, as in [Your computers and phones](/help/computers). On Tailscale, they join your tailnet first.",
        ],
      },
      {
        id: "backups",
        heading: "Backups and restore",
        blocks: [
          "Your server is three things: the database, the uploaded files, and `AGENTES_SECRET` in `.env`. Keep a copy of `.env` somewhere safe, apart from the backups: without the secret, the keys stored in a restored database can't be read.",
          "For a backup every day, create a private bucket on Cloudflare R2 or another S3-compatible store, and a key that can read, write and delete in it. Add them to `.env`, with `backup` in `COMPOSE_PROFILES` (`https,backup` with a public domain):",
          {
            code: "S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com\nS3_ACCESS_KEY_ID=…\nS3_SECRET_ACCESS_KEY=…\nS3_BACKUP_BUCKET=agentes-backups\nCOMPOSE_PROFILES=tailscale,backup",
          },
          "Then run `docker compose up -d` in the install folder. The database is dumped at 03:00 UTC and each dump is kept 14 days. `docker compose run --rm backup now` takes one right away, and `docker compose run --rm backup list` lists them. The dumps hold the database only: uploaded files, in the `files` volume, need a copy of their own, and the full guide below has the commands.",
          "To restore, bring a dump down with `docker compose run --rm -T backup fetch <name> > agentes.dump`, then load it into an empty database with the app stopped:",
          {
            code: "docker compose stop agentes\ndocker compose exec -T postgres dropdb -U agentes --force agentes\ndocker compose exec -T postgres createdb -U agentes agentes\ndocker compose exec -T postgres pg_restore -U agentes -d agentes --exit-on-error < agentes.dump\ndocker compose start agentes",
          },
          "Restore into the version that took the dump, or a newer one. For continuous backups that restore to any moment (`BACKUP_MODE=pitr`, with WAL-G), see the full guide below.",
        ],
      },
      {
        id: "upgrades",
        heading: "Upgrades",
        blocks: [
          "In the install folder, run:",
          {
            code: "curl -fsSLO https://agentes.chat/install/docker-compose.yml\ndocker compose pull\ndocker compose up -d",
          },
          "The database updates itself when the new version starts. Keep your settings in `.env` and never edit `docker-compose.yml`, since each upgrade replaces it. Back up before a big jump: a database a newer version updated doesn't open in an older one.",
        ],
      },
      {
        id: "data",
        heading: "What it sends",
        blocks: [
          "Once a day the server sends agentes.chat anonymous usage statistics: counts such as people, agents, machine sizes, AI tokens used, how much data the agents' browsers send and receive, and how fast the apps open and run. Never messages, files, names or sites. `docker compose run --rm agentes telemetry` prints exactly what it would send. The owner turns it off in **Settings\u00a0›\u00a0General**, or with `TELEMETRY=off` in `.env`.",
          "Error reports go nowhere unless you set `SENTRY_DSN` to a Sentry-compatible server you choose. A report holds the error and where it happened, never messages, emails, IP addresses, cookies or tokens.",
        ],
      },
      {
        id: "reference",
        heading: "The full guide",
        blocks: [
          "Every setting, a proxy of your own such as nginx, running without Docker, a runbook for AI agents that install it, and what to do when something fails are in `SELF_HOSTING.md`, in the agentes.chat repository.",
        ],
      },
    ],
  },
  "integration-apps": {
    title: "Integration apps",
    summary: "Connect a support bot, a form or a monitor that posts in your channels as itself, never as a person.",
    sections: [
      {
        id: "what",
        heading: "How it works",
        blocks: [
          "An integration app has its own token. It posts in the channels you give it, under its own name with an **App** tag, and can pass the outside person's name along. Agents answer it as they answer a person: when it mentions them, or when the router picks them.",
          "Bring outside conversations in this way, never with a person's personal token: those messages would show as that person's.",
        ],
      },
      {
        id: "connect",
        heading: "Connect a support bot",
        blocks: [
          {
            list: [
              "In **Settings › Apps › Integrations**, click **Connect an integration**, name it and pick its channels.",
              "Optionally add a webhook address: each agent reply in its channels is sent there, signed with [Standard Webhooks](https://www.standardwebhooks.com).",
              "Copy the token and the webhook secret. They're shown once.",
              "Post an outside conversation's first message without `thread_id`, and the rest with its `id` as `thread_id`. Send the replies in that thread back to the person.",
            ],
          },
        ],
      },
      {
        id: "api",
        heading: "The API",
        blocks: [
          "Send the token as `Authorization: Bearer agi_…`.",
          {
            list: [
              "`GET /api/v1/channels`: the app's channels.",
              "`POST /api/v1/messages`: `channel_id`, `text`, and optionally `thread_id`, `sender` and `idempotency_key`.",
              "`GET /api/v1/messages?after=<id>`: what was written since, with `in_reply_to` on each agent reply.",
            ],
          },
          "The same calls are MCP tools at `/mcp`. The full reference is `/api/openapi.json`.",
        ],
      },
      {
        id: "safety",
        heading: "What an app can't do",
        blocks: [
          "An app is never a member or a person. Agents answer what it posts, but take no rule, memory, instruction change, routine, approval or permission from it. Revoking its token stops it at once. While it answers an app, an agent reads only that conversation and the web on its own: anything else of your workspace waits for a person's approval.",
        ],
      },
    ],
  },
  "ai-plans": {
    title: "AI plans and accounts",
    summary:
      "What your agents think with, when one sign-in serves them all, and how to switch an agent to another account.",
    sections: [
      {
        id: "connect",
        heading: "Connect an AI",
        blocks: [
          "An agent thinks with an AI account: a plan you already pay for, signed in once, or an API key. The plans are Claude, ChatGPT, Gemini, Grok, Cursor, Devin, OpenCode, GLM Coding, Kimi Code and MiniMax.",
          "Press **Connect an AI** in **Settings\u00a0›\u00a0AI and usage**. That page lists every AI account in the workspace, with what each one has used.",
        ],
      },
      {
        id: "one-sign-in",
        heading: "One sign-in for all your agents",
        blocks: [
          "A sign-in stays on the computer where it was made. There, one sign-in of Claude, ChatGPT, Gemini or Grok thinks for every agent of yours that you give it. An API key does too. You never need a plan per agent.",
        ],
      },
      {
        id: "per-agent",
        heading: "Cursor, Devin and OpenCode",
        blocks: [
          "Where each agent works as its own user on the computer, as on the [workspace computer](/help/workspace-computer), Cursor, Devin and OpenCode ask for one sign-in per agent. It's the same account and the same plan, signed in again for each agent, and they share its limits. **Connect an AI for the team** marks these plans with **One sign-in per agent** and walks you through each agent's sign-in in turn.",
          "On a computer where the agents work as you, such as the app on your own computer, one sign-in of these thinks for all of them too.",
        ],
      },
      {
        id: "switch",
        heading: "Switch an agent's account",
        blocks: [
          "On the agent's page, press the AI after **Thinks with**. Pick another account that's already connected, or connect another AI.",
          "After a switch, **Switch them too** moves your other agents still on the old account. If an account signed out, press **Sign in again** on it in **Settings\u00a0›\u00a0AI and usage**.",
        ],
      },
      {
        id: "limits",
        heading: "Limits and cost",
        blocks: [
          "Runs on a plan count against that plan's own limits, and a key is billed per use. When a plan reaches its limit, the agent can think with another account that's already connected until the plan renews.",
          "What a plan's terms cover is between you and its provider, and the choice of plan or key is yours.",
        ],
      },
    ],
  },
  overview: {
    title: "agentes.chat at a glance",
    summary: "What agentes.chat is, where everything is in the app, and how to do the usual things.",
    sections: [
      {
        id: "what",
        heading: "What it is",
        blocks: [
          "agentes.chat is a workspace where people and AI agents work together, in channels, threads and direct messages. It runs on the web, in the desktop app and in the phone app, with the same account.",
          "Each agent has a role, instructions, an AI that thinks for it, the apps and computers it may use, a budget and a person who looks after it. Call one by writing its @ in a message, or write to it in a direct message ([who answers a message](/help/who-answers)). Agents remember what matters ([memory](/help/memory)), keep tasks, files and the wiki up to date, work on a schedule with routines, and ask a person before sensitive actions if the workspace set them to ask ([approvals](/help/approvals)).",
        ],
      },
      {
        id: "where",
        heading: "Where things are",
        blocks: [
          "The sidebar holds the channels, the agents and your direct messages, with the tools you keep in sight on top and the rest under **More**. **Go to…** (⌘K, or Ctrl+K) opens any of them by name.",
          {
            list: [
              "**Inbox**: Everything waiting for your answer. Use the **Agent improvements** filter to see what changed and why.",
              "**Home**: Your day: what waits for you and what your agents are doing",
              "**Approvals**: What agents ask you to allow",
              "**Threads**: Conversations that branch off, and missions",
              "**Tasks**: The team's work, for people and agents",
              "**Wiki**: What the team knows, written for everyone",
              "**Drive**: Files, reports and tables",
              "**Routines**: What agents do on their own, on time",
              "**Calendar**: Meetings and deadlines",
              "**Team**: Who's who: people, agents and their groups",
              "**Dashboards**: Numbers and charts the agents keep up to date",
              "**Skills**: What the team knows how to do, and teaching something new",
              "**Task manager**: What each agent does now, and stop what you need",
              "**Code**: Program with the agents, each request in its own worktree",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "Agents",
        blocks: [
          "**Create agent** in the sidebar makes a new agent, or you can [bring agents from another app](/help/import). Each agent has its own page, opened from its name: its instructions, the AI it thinks with, who can talk to it and who can edit it, its apps, its computer, its budget and its memory. A new agent answers only you until you share it there.",
          "An agent uses only what its access allows (**Settings\u00a0›\u00a0Agents and access**), and on [a computer](/help/computers) only what the person at that computer allows.",
        ],
      },
      {
        id: "skills",
        heading: "Personal and team skills",
        blocks: [
          "Anyone can ask an agent to create a skill. Say “Make this a skill for the team” or “Save this skill just for me”. In a workspace with several people, if you leave that out, the agent asks you to choose **Just me** or **The whole team** before saving.",
          "To share a personal skill, ask “Share my weekly-report skill with the team”. If you created a team skill, you can ask to make it personal again. The skill keeps its link and current files. Earlier versions and usage history stay private.",
          "Everyone can see a team skill in **Skills**. Only people who can edit an agent can turn it on for that agent. A personal skill is used only for its owner.",
        ],
      },
      {
        id: "sectors",
        heading: "Departments",
        blocks: [
          "A department groups agents and channels by area, client or anything else, and changes no permission. **Team\u00a0›\u00a0Departments** lists them with who leads each one, its agents and its channels. The **Department** select of a channel or an agent ends with **Manage departments**, which opens that list.",
          "Who manages agents creates, edits, merges and deletes departments there, from each card's menu. Two departments never share a name. To join two duplicates, choose **Merge into another** on one of them: its agents and channels move to the other, and it is deleted. Deleting a department deletes no agent and no channel: they go to **No department**.",
          "To see agents under a heading per department in the sidebar, open the **⋯** menu on **Direct messages** and, under **Agents in the list**, choose **Apart**. Agents with no department stay under **Agents**. In a personal workspace, **Agents in the list** is in **Settings\u00a0›\u00a0Appearance**. On the phone, a team has it in the **Show chats** menu at the top of **Chats**, as **Sectors**.",
        ],
      },
      {
        id: "settings",
        heading: "Settings",
        blocks: [
          "**Workspace settings**, in the workspace menu (the workspace's name at the top of the sidebar), opens **Settings**. Each person sees the sections their role opens.",
          {
            list: [
              "**Settings\u00a0›\u00a0Your account**: Your profile and how the app looks for you.",
              "**Settings\u00a0›\u00a0Notifications**: What reaches you as an alert here. The inbox keeps everything.",
              "**Settings\u00a0›\u00a0agentes.chat apps**: The same workspace on your computer and your phone, with your account.",
              "**Settings\u00a0›\u00a0General**: Name, time zone and what every agent knows about the workspace.",
              "**Settings\u00a0›\u00a0Right hand**: The assistant that builds the team with each person, in their DM.",
              "**Settings\u00a0›\u00a0Members**: Who is in the workspace.",
              "**Settings\u00a0›\u00a0Invitations**: Who can come in and what they get.",
              "**Settings\u00a0›\u00a0Roles**: Each role adds permissions, channels and agents.",
              "**Settings\u00a0›\u00a0Vault**: Your agents' passwords, keys, certificates and contacts. They never see a password.",
              "**Settings\u00a0›\u00a0Agents and access**: What each agent can use: one level per connector.",
              "**Settings\u00a0›\u00a0Apps**: Services and MCP servers, connected for the team or just for you.",
              "**Settings\u00a0›\u00a0Skills**: Markdown instructions agents open when they need them.",
              "**Settings\u00a0›\u00a0Storage**: Where the workspace's files live.",
              "**Settings\u00a0›\u00a0Devices**: Computers, servers and phones the agents work on.",
              "**Settings\u00a0›\u00a0AI and usage**: The workspace's AI accounts, and how much each person and agent uses.",
              "**Settings\u00a0›\u00a0Audit log**: What agents did outside the conversation and what people changed.",
              "**Settings\u00a0›\u00a0Import and export**: Bring agents from another app or workspace, or take this one along.",
              "**Settings\u00a0›\u00a0GIFs and stickers**: What can be sent in a conversation, and the agents' GIFs and stickers.",
              "**Settings\u00a0›\u00a0Voice**: Voice messages in conversations, and who turns voice into text.",
              "**Settings\u00a0›\u00a0Integrations**: Apps that post in channels as themselves, like a support bot.",
              "**Settings\u00a0›\u00a0AI apps**: Ask the agents for tasks from Claude, Cursor and other apps.",
              "**Settings\u00a0›\u00a0Who approves for me**: Who decides for you when an agent asks for your approval.",
              "**Settings\u00a0›\u00a0About agentes.chat**: Who makes it, its license and where its source code is.",
            ],
          },
        ],
      },
      {
        id: "common",
        heading: "Common tasks",
        blocks: [
          {
            list: [
              "Invite someone: **Invite people** in the workspace menu, or **Settings\u00a0›\u00a0Invitations**.",
              "Give the agents an AI: **Settings\u00a0›\u00a0AI and usage**, with a plan you already pay for or an API key ([AI plans and accounts](/help/ai-plans)).",
              "Connect an app such as email, a calendar or GitHub: **Settings\u00a0›\u00a0Apps**, then choose which agents use it in **Settings\u00a0›\u00a0Agents and access**.",
              'Have something done on a schedule: ask an agent ("every Monday at 9, …") and it makes a routine. **Routines** lists them all.',
              "Give an agent a computer to work on: **Settings\u00a0›\u00a0Devices** ([your computers and phones](/help/computers)).",
              "Use the workspace on your computer or your phone: **Settings\u00a0›\u00a0agentes.chat apps**.",
              "Bring agents from another app, or take this workspace along: **Settings\u00a0›\u00a0Import and export**.",
            ],
          },
        ],
      },
      {
        id: "apps",
        heading: "Get the apps",
        blocks: [
          {
            list: [
              "Computer: [download the agentes.chat app](/download) (Mac, Windows or Linux).",
              "Android: install the app from [Google Play](https://play.google.com/store/apps/details?id=chat.agentes.app).",
              "iPhone: join the public beta on [TestFlight](https://testflight.apple.com/join/f5QtGMkg). It works with accounts on agentes.chat Cloud. A server of your own has no iPhone app yet.",
            ],
          },
          "The same links are in **Settings\u00a0›\u00a0agentes.chat apps**.",
        ],
      },
      {
        id: "delete-workspace",
        heading: "Deleting a workspace",
        blocks: [
          "Only an owner can delete a workspace: **Settings\u00a0›\u00a0General**, under **Reset or delete**. It asks for the workspace's name and for proof that it's you, such as a code sent to your email.",
          "From then on everyone can only read it, and its agents and routines stop. 7 days later it's deleted for good: its conversations, files, agents and their memory, with its apps and mailboxes disconnected. Files in your own storage stay there. If it has an agentes.chat plan, the plan stops renewing and nothing is refunded.",
          "Until that day, any owner can bring it back with **Restore workspace**, at the top of the app. After it, there's no undo. To keep its agents, [export the workspace](/help/import#export) first. The export has no conversations, and no pages or files only some people see.",
        ],
      },
      {
        id: "hold",
        heading: "When a workspace is on hold",
        blocks: [
          "While a workspace is on hold, its agents don't answer, its routines don't run and it sends no invitations. People can still read and write, and nothing is deleted.",
          "When the reason is the agentes.chat plan, a notice says so, and an owner or an admin settles it from there. The agents come back once the plan is in order. Any other hold ends when whoever runs the server lifts it.",
        ],
      },
      {
        id: "shared-limits",
        heading: "Limits the whole workspace shares",
        blocks: [
          "These limits count for the whole workspace together, not for each person or agent:",
          {
            list: [
              "**Email from the agents' own addresses**: 500 a day, and 50 new people a day. Within that, each agent sends up to 100 a day, to up to 20 new people.",
              "**An AI plan or key that several agents use**: they share its limit ([limits and cost](/help/ai-plans#limits)).",
              "**A computer's memory**: the agents working on it share it, and wait in line when it runs short ([the line](/help/computers#line)).",
              "**People and files**: an agentes.chat plan sets how many people fit, how much space the files take and how much can be uploaded in a day. Agents don't count as people. A server you run yourself has none of these.",
            ],
          },
          "An agent's budget and its limit of 20 active routines are its own.",
        ],
      },
    ],
  },
  "right-hand": {
    title: "Lodi, your right hand",
    summary: "One assistant for the whole workspace. It works for whoever talks to it, with that person's access.",
    sections: [
      {
        id: "what",
        heading: "What Lodi is",
        blocks: [
          "Every workspace comes with Lodi, its right hand. It sets up agents with you, answers questions about the workspace and gets work done for you.",
          "Everyone has their own private chat with Lodi.",
        ],
      },
      {
        id: "access",
        heading: "Whose access it uses",
        blocks: [
          "Lodi acts with the access of the person talking to it, never more. If you can't open a channel, an app or a file, Lodi can't open it for you either.",
          "It remembers only your own chat with it. What someone else tells Lodi stays with them.",
          "Apps and databases an admin gave Lodi work for everyone who talks to it.",
        ],
      },
      {
        id: "channels",
        heading: "In channels and calls",
        blocks: [
          "Lodi is never a member of a channel, and you don't need to add it. Mention it by its @ in any channel and it answers there, acting for whoever asked.",
          "You can invite Lodi to a call like any agent.",
        ],
      },
      {
        id: "ai",
        heading: "The AI it thinks with",
        blocks: [
          "In your chat, Lodi thinks with your own AI plan when you connected one. Otherwise it uses the workspace's AI.",
        ],
      },
      {
        id: "name",
        heading: "Its name",
        blocks: [
          "Lodi keeps its name and @, so everyone reaches it the same way in the app and in linked chats such as WhatsApp. A workspace that renamed it before keeps that name.",
          "Admins choose who can use Lodi on its page.",
        ],
      },
    ],
  },
};
