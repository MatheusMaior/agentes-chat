import type { HelpSlug } from "./index";
import { packageGuide } from "./package-guide";
import type { HelpDocument } from "./types";

/** The help pages in zh-Hans: a page not here shows in English. */
export const helpZhHans: Partial<Record<HelpSlug, HelpDocument>> = {
  "run-on-your-computer": {
    title: "在你的电脑上运行 agentes.chat",
    summary: "agentes.chat 应用也可以在 Mac、PC 或 Linux 电脑上直接运行 agentes.chat，供你自己或小团队使用。",
    sections: [
      {
        id: "download",
        heading: "下载应用",
        blocks: [
          "为你的 Mac、PC 或 Linux 电脑[下载 agentes.chat 应用](/download)并打开。选择**在你自己的服务器上**，点击**继续使用我的服务器**，然后点击**在这台电脑上运行 agentes.chat**。",
        ],
      },
      {
        id: "how",
        heading: "运行方式",
        blocks: [
          "它在应用内运行，自带数据库，所有内容都保存在这台电脑的一个文件夹里，也就是你主文件夹中的 `.agentes`。无需安装其他东西：不用 Docker，也不用配置数据库。",
          "它随应用启动，退出应用时停止。退出前会先询问你，因为在应用重新打开之前，谁都无法使用 agentes.chat。要在不退出应用的情况下暂时停止它，请点按时钟旁的 agentes.chat 图标，在它卡片的 **⋯** 菜单中选择 **停止**。",
        ],
      },
      {
        id: "who",
        heading: "适合谁",
        blocks: [
          "适合你自己或小团队。一台一直开着的 Mac mini、一台闲置的 PC 或一台笔记本电脑都很合适：按 [保持开机](#keep-on) 中的方法设置好。在 Mac 或 PC 上，用这个应用就能不借助 Docker 运行 agentes.chat。",
          "团队更大的话，请看 [选哪种方式](/help/install-on-a-server#choose)。你的数据之后可以迁移到服务器。",
        ],
      },
      {
        id: "keep-on",
        heading: "保持开机",
        blocks: [
          "如果这台电脑也有别人在用，请设置一次。**设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0概览** 中的 **随时就绪** 会显示还缺什么，每一项都配有解决它的按钮：",
          {
            list: [
              "设置完成后，**登录时打开** 会自动开启。",
              "在 Mac 上，到 **系统设置\u00a0›\u00a0用户与群组** 中开启 **自动登录**，这样重启后应用会自动打开。开启 FileVault 会关闭自动登录。",
              "在 Mac 上，到 **系统设置\u00a0›\u00a0能源** 中开启 **断电后自动启动**。",
              "服务器在运行且 **从你的手机和队友那里访问** 开启时，Mac 会保持唤醒。在 Windows 和 Linux 上，请在系统的电源设置中关闭睡眠。",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "你的智能体也在这里工作",
        blocks: [
          "你的智能体也在这台电脑上工作，各自有自己的文件夹和浏览器，如果这里装了 Claude Code 或 Codex，它们也能使用。",
          "这里的智能体以你的身份运行。**命令** 默认开启，开启时，使用这台电脑的每个工作区的智能体都能访问这台电脑上的一切，包括服务器的数据。可在 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0文件夹和工具** 中关闭。请看 [智能体能访问什么](/help/computers#reach)。",
        ],
      },
      {
        id: "another-workspace",
        heading: "也借给其他工作区",
        blocks: [
          "你在这里运行的服务器上的工作区会自动使用这台电脑。要让别处的工作区也使用它，比如 agentes.chat Cloud 上的工作区，请点 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0概览** 中 **谁在使用这台电脑** 底部的 **添加工作区**，或 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0应用设置** 中的 **添加服务器**。登录那个工作区，在应用询问时点 **允许**。",
          "每个工作区在这里都有自己的智能体和文件夹。**命令** 对它也默认开启。你可以在应用询问时、按 **允许** 之前关闭，或之后在 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0文件夹和工具** 中关闭，那里每个工作区都有自己的开关，重新开启前应用会先询问你。",
        ],
      },
      {
        id: "reach",
        heading: "从手机和团队访问",
        blocks: [
          "**从你的手机和队友那里访问** 会把 agentes.chat 接入 Tailscale，一个连接你各台设备的私有网络：你的手机和你邀请的人可以加入，其他人都无法访问 agentes.chat。Tailscale 是免费的：https://tailscale.com/download 。关闭这个选项时，agentes.chat 只能在这台电脑上使用。",
          "如果这台电脑已经在 Tailscale 的 443 端口上共享了别的东西，agentes.chat 会改用 8443，地址以 `:8443` 结尾。",
        ],
      },
      {
        id: "password",
        heading: "从其他设备登录",
        blocks: [
          "所有者一开始没有密码：在这台电脑上，应用会帮你登录。要在另一台电脑的浏览器中登录，请在 **设置\u00a0›\u00a0你的账号** 中添加密码。在你添加之前，**设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0这台 电脑 上的服务器** 会提醒你，点 **添加密码** 就会打开那个页面。手机应用扫描 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0这台 电脑 上的服务器** 中 **在你的手机上** 下方的二维码即可连接。这需要开启 **从你的手机和队友那里访问**。",
          "所有者在 **设置\u00a0›\u00a0你的账号** 中删除账号后，账号会在 7 天后彻底删除，只有所有者一人的工作区也会随之删除。在此之前，登录并点按 **恢复账号** 即可恢复。删除后，如果一个账号都不剩，应用会打开欢迎窗口来创建新的所有者。如果其他人还有账号，每个人用自己的邮箱登录。",
        ],
      },
      {
        id: "updates",
        heading: "更新",
        blocks: [
          "应用会自动检查更新。在 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0应用设置** 中开启 **夜间自动安装更新** 后，只要应用开着，它就会在 3:00 到 5:00 之间安装。服务器在这里运行时，这一项默认开启。否则请点 **更新并重新打开**。服务器和所有智能体会随之重启。数据库会先复制一份，如果新版本在 3 分钟内没有响应，应用会自动回到上一个版本及其数据。",
        ],
      },
      {
        id: "backups",
        heading: "备份",
        blocks: [
          "在 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0这台 电脑 上的服务器** 的 **备份** 下开启 **每晚备份** 后（应用 0.8.1 及以上版本），应用每晚 3:00 会把数据库、文件和 `.env` 保存到你主文件夹的 `.agentes/backups` 中。那时处于睡眠的电脑会在醒来后备份。**立即备份** 会马上做同样的事。每次备份都会让服务器暂停片刻，并保留最新的两份。",
          "**复制到** 会把每份新备份也放进你选的文件夹，比如 U 盘或 iCloud 云盘，那里同样保留最新的两份。里面有你的密钥：请妥善保管，不要给别人。**恢复** 会把 agentes.chat 恢复到某份备份：消息、文件和设置。它会停止一分钟左右，之前的内容会留在备份文件夹中。",
        ],
      },
      {
        id: "uninstall",
        heading: "重新开始或卸载",
        blocks: [
          "agentes.chat 在这台电脑上保存的所有内容都在你主文件夹的文件夹里，而不在应用里面。所以把应用移到废纸篓不会删除其中任何内容，也不会停止正在运行的 agentes.chat。",
          "要重新开始，请在 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0这台 电脑 上的服务器** 中点按 **清除并重新开始**。这台电脑上的 agentes.chat 会停止，里面的所有内容会移到你主文件夹中的一个新文件夹（名为 `agentes.chat erased` 加上当天日期），并留在那里，直到你删除它。它的智能体在这台电脑上保存的内容，比如它们的浏览器和登录信息，会从 `.agentes-runner` 中删除。它的工作区会对所有使用者消失。之后应用会打开设置流程，你用新的所有者账号重新设置。智能体的文件在你主文件夹的 `agentes` 中，会留在原处。",
          "以后要恢复它，请退出应用，如果有更新的 `.agentes` 文件夹就先把它移开，把 `agentes.chat erased` 文件夹重新命名为 `.agentes`，然后打开应用，在这台电脑上重新设置。它会带着原来的工作区和所有者启动。它的智能体在这台电脑上保存的内容不会恢复，所以它们需要重新登录。",
          "要把 agentes.chat 从这台电脑上彻底移除：",
          {
            list: [
              "在 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0应用设置** 中关闭 **登录时打开**。",
              "退出应用。只关闭窗口是不够的。在 Mac 上，点按它在程序坞中的图标，然后在屏幕顶部的 agentes.chat 菜单中选择 **退出 agentes.chat**，或按 ⌘Q。在 Windows 和 Linux 上，点按时钟旁的 agentes.chat 图标，选择 **退出 agentes.chat**。如果它询问 **退出 agentes.chat？**，点按 **退出**。",
              "删除应用。在 Mac 上，把它移到废纸篓。在 Windows 和 Linux 上，像卸载其他应用一样卸载它。",
              "删除你主文件夹中的这些文件夹。它们保存着你的数据，删除后无法恢复，所以如果以后可能还需要，请先在别处留一份备份：`.agentes`（消息、文件、账号、设置和备份）、每个 `agentes.chat erased` 文件夹、`.agentes-runner`（智能体在这台电脑上保存的内容，比如它们的浏览器和登录信息）以及 `agentes`（智能体的文件）。名称以点开头的文件夹是隐藏的。在 Mac 上，在访达中打开你的主文件夹，按 ⇧⌘.（Shift、Command 和句点键）即可显示。",
              "删除应用自己的文件夹。里面只有它的设置、窗口的登录信息和日志。在 Mac 上：`~/Library` 中 Application Support、Caches、HTTPStorages、Logs、Preferences 和 WebKit 文件夹里名称以 `chat.agentes.desktop` 开头的所有内容，以及 `~/Library/LaunchAgents` 中的 `agentes.chat.plist`。在 Windows 上：`%APPDATA%\\chat.agentes.desktop` 和 `%LOCALAPPDATA%\\chat.agentes.desktop`。在 Linux 上：`~/.config/chat.agentes.desktop` 和 `~/.local/share/chat.agentes.desktop`。在 Mac 上，要打开其中一个文件夹，请在访达中按 ⇧⌘G，然后输入它的路径，比如 `~/Library/Caches`。",
            ],
          },
        ],
      },
      {
        id: "ai-programs",
        heading: "Claude Code 和 Codex",
        blocks: [
          "应用通过你登录 shell 的 `PATH`，以及 `~/.local/bin`、`/opt/homebrew/bin` 和 `/usr/local/bin` 等常用文件夹来查找 Claude Code 和 Codex。如果 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0文件夹和工具** 显示 **未找到**，那里会显示安装它的命令。在终端中运行这条命令，然后点 **重新检查**。",
        ],
      },
      {
        id: "moving",
        heading: "迁移到服务器",
        blocks: [
          {
            list: ["退出应用，然后用应用自带的服务器导出数据库。在 Mac 上："],
          },
          {
            code: "BUN_BE_BUN=1 /Applications/agentes.chat.app/Contents/MacOS/agentes-runner \\\n  ~/.agentes/app/current/server/native.js db dump --data ~/.agentes --out agentes.sql",
          },
          {
            list: [
              "[把 agentes.chat 安装到服务器上](/help/install-on-a-server)，但先不要启动。在它的 `.env` 中填入 `~/.agentes/.env` 里的 `AGENTES_SECRET`，然后只启动数据库：`docker compose up -d postgres`。",
              "导入导出的文件：`docker compose exec -T postgres psql -U agentes -d agentes -v ON_ERROR_STOP=1 < agentes.sql`。",
              "用 `docker compose up -d` 启动它，按完整指南中的方法把 `~/.agentes/files` 复制进去，然后像以前一样登录。",
            ],
          },
        ],
      },
    ],
  },
  computers: {
    title: "你的电脑和手机",
    summary:
      "带上 Mac、PC、Linux 电脑、服务器或手机，你的智能体就能在上面工作。在 agentes.chat Cloud 和你自己的服务器上都一样。",
    sections: [
      {
        id: "app",
        heading: "通过 agentes.chat 应用",
        blocks: [
          "在那台电脑上安装并打开应用，登录你的工作区。它会问 **允许 <workspace> 的智能体使用这台 Mac？**（Windows 上是这台 PC，Linux 上是这台电脑）。选择谁可以使用，然后点 **允许**。就这么简单。",
          "已经登录了？打开 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0概览**，在 **谁在使用这台电脑** 中这个工作区的那一行点 **允许**。没有看到？点那个列表底部的 **添加工作区** 并登录。",
        ],
      },
      {
        id: "web",
        heading: "通过网站",
        blocks: [
          "在 **设置\u00a0›\u00a0设备** 中，点 **连接设备**：",
          {
            list: [
              "**这台 Mac** 或 **这台 PC**：打开应用，应用会先问你。",
              "**另一台电脑**：在那台电脑上安装应用，用你自己的账号登录，然后点 **允许**。它会自动出现在这里。",
              "**服务器或 VPS**：在它的终端里运行一行命令，然后允许它加入。这行命令只能用一次，10 分钟内有效。",
            ],
          },
          "应用只能一键连接 https 地址，比如以 `.ts.net` 结尾的 Tailscale 地址。如果是普通的 http 地址，请使用终端命令。",
        ],
      },
      {
        id: "phones",
        heading: "手机",
        blocks: [
          "Android 手机通过任意一台已连接的电脑接入：用数据线，或在装有 2026 年 5 月安全更新的 Android 14 及以上版本通过 Wi-Fi。iPhone 通过装有应用和 Xcode 的 Mac 接入，其余由应用准备。两者都从 **连接设备** 开始。",
        ],
      },
      {
        id: "who",
        heading: "谁可以使用",
        blocks: [
          "新设备只供你使用：**仅我** 指你本人和为你工作的智能体。你可以在允许时，或之后在 **设置\u00a0›\u00a0设备** 中它的页面上，把它开放给工作区所有人，或部分人员和角色。",
        ],
      },
      {
        id: "open",
        heading: "应用打开期间",
        blocks: [
          "只有当应用在那台电脑上运行、电脑处于唤醒状态时，智能体才能在上面工作。应用询问时，请保持勾选 **保持就绪：登录时打开 agentes.chat**。关机或睡眠的电脑会显示 **离线**，智能体会等它回来。",
        ],
      },
      {
        id: "pausing",
        heading: "暂停和断开",
        blocks: [
          "在电脑上，时钟旁的 agentes.chat 图标可以暂停所有工作区的智能体，也可以只暂停其中一个。在 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0概览** 中，每个工作区的开关只暂停那一个，它 **⋯** 菜单中的 **离开** 则断开它。暂停期间不会开始新工作，正在运行的会照常完成。断开后，智能体的文件夹仍保留在磁盘上。",
          "在网站上，设备页面上的 **移除** 会断开它。",
        ],
      },
      {
        id: "organizations",
        heading: "一台电脑，多个工作区",
        blocks: [
          "在同一个应用中分别登录每个工作区，并为每个工作区点 **允许**。agentes.chat Cloud 上的工作区和你自己服务器上的工作区可以共用一台电脑（应用 0.6.1 及以上版本）。每个工作区在上面都有自己的智能体和文件夹，断开其中一个不会影响其他工作区。",
          "应用在这台电脑上运行的服务器已经连接好，无需任何操作。如果还想把这台电脑借给别处的工作区，请看 [也借给其他工作区](/help/run-on-your-computer#another-workspace)。",
          "只把笔记本电脑上的应用当作打开工作区的窗口？当它询问是否让智能体使用这台笔记本电脑时，点 **以后再说**，它就仍然只是一个窗口。",
          "用终端命令行连接的服务器只为一个工作区工作。从另一个工作区连接它，服务器就会转到那个工作区，原来的工作区将无法再使用它。要在一台电脑上使用多个工作区，请使用应用。",
        ],
      },
      {
        id: "line",
        heading: "智能体排队等待时",
        blocks: [
          "智能体的每项工作都会占用电脑的内存。可用内存不足时，下一项工作会排队等待，直到另一项结束。人优先。CPU 的数量不影响这一点。",
          "4 GB 内存的电脑可同时运行两到三项工作，8 GB 约九项，16 GB 约 22 项，32 GB 约 48 项。Mac 或 PC 最多八项。智能体保持打开的浏览器和桌面也会占用内存。想缩短排队，请使用内存更大的电脑，或再连接一台并把智能体分配到两台电脑上。共用一台电脑的工作区也共用它的内存。",
        ],
      },
      {
        id: "folders",
        heading: "文件夹",
        blocks: [
          "每个智能体始终有自己的文件夹，位于 `~/agentes/<workspace>`。更多文件夹只能在电脑本机上授权，网页上不行：在应用的 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0文件夹和工具** 中，或在服务器上用 `agentes-runner folders allow`。每个工作区单独授权自己的文件夹：你为一个工作区授权的文件夹，只对它的智能体有效。移除文件夹不会删除任何内容，只是收回访问权限。",
        ],
      },
      {
        id: "reach",
        heading: "智能体能访问什么",
        blocks: [
          "智能体以你的身份运行，也就是这台电脑的用户。它们的文件工具只在自己的文件夹里使用，但命令可以读取你能读取的任何内容：",
          {
            list: [
              "你的文件和登录信息",
              "其他智能体的文件夹，包括其他工作区的，以及它们浏览器中保存的登录",
              "连接这台电脑的令牌",
              "如果这台电脑也运行 agentes.chat，还有 `.agentes` 中它的数据库和密钥",
            ],
          },
          "agentes.chat 会拒绝提到密钥、令牌和登录信息的命令，但这只是一条规则，不是一堵墙。**命令** 默认开启。你可以在应用询问时、按 **允许** 之前关闭，或之后在 **设置\u00a0›\u00a0这台 电脑\u00a0›\u00a0文件夹和工具** 中关闭，那里每个工作区都有自己的开关（应用 0.8.1 及以上版本），重新开启前应用会先询问你。即使命令关闭，Claude Code 和 Codex 也会在智能体的文件夹中按自己的规则运行自己的命令。",
          "如果需要一堵真正的墙，请使用 Linux 服务器。在 Debian 13 上用 `--system` 安装时，每个智能体都是一个独立的用户。在 Ubuntu 上，智能体共用一个用户 `agentes`：它们能看到彼此的文件夹，但看不到你的或服务器的。或者给智能体一台专用电脑。",
        ],
      },
    ],
  },
  "workspace-computer": {
    title: "工作区的电脑",
    summary: "每个工作区都有一台始终开机的专属电脑，它的智能体就在上面工作。",
    sections: [
      {
        id: "what",
        heading: "它是什么",
        blocks: [
          "一台只属于这个工作区、始终开机的电脑。每个智能体在上面都有自己的用户，有自己的文件夹、屏幕、浏览器和文件。在智能体页面上，你可以看着它工作，需要时也可以接管操作。",
        ],
      },
      {
        id: "own",
        heading: "你的电脑和手机",
        blocks: [
          "智能体也可以在你带来的电脑和手机上工作：装有 agentes.chat 应用的 Mac 或 PC、服务器、Android 手机或 iPhone。请看 [你带来的电脑和手机](/help/computers)。",
        ],
      },
      {
        id: "plans",
        heading: "你的 AI 套餐",
        blocks: [
          "你的智能体可以用你自己的 AI 套餐来思考，比如 Claude、ChatGPT、GLM 或 Kimi，只需在这台电脑上登录，无需 API 密钥。账号只留在这台电脑上，agentes.chat 永远看不到密码和登录凭据。",
          "Google 的 AI Pro 和 Ultra 套餐在这里无法使用：Google 的条款不允许在其他产品中使用它们。Gemini 的 API 密钥可以。",
        ],
      },
      {
        id: "size",
        heading: "配置",
        blocks: ["它的 CPU、内存和磁盘显示在 **设置 › 设备** 中。"],
      },
      {
        id: "trouble",
        heading: "如果它没有响应",
        blocks: ["它通常几分钟内就会恢复，我们也在处理：你这边无需做任何事。"],
      },
    ],
  },
  "agent-packages": packageGuide({
    title: "创建 .agentes 文件",
    summary: "用一个文件组建团队。Lodi 会列出要添加到工作区的内容和需要你授权的应用。",
    skill: "教智能体制作包",
    install:
      "将下方内容复制到 `SKILL.md`，只把这一个文件压缩成 `create-agent-package.zip`。在 网页版的 **技能 › 教新本领 › .zip 文件** 或手机上的 **技能 › 安装技能 › 上传 .zip** 中选择 ZIP，安装技能并选用该技能的智能体。",
    ask: "试着说“给两个视频智能体制作一个 .agentes 包，加入剪辑看板和维基指南，只有编剧需要连接 Notion”。",
    description:
      "用于创建、检查或修复交给 Lodi 的 .agentes 包，其中可以包含智能体、技能、维基、看板、例程、MCP 请求和插件。",
    plan: "先确认每个智能体的职责、交付物、时区和各应用的使用者。只使用为本团队准备的文件。",
    optional:
      "技能示例包含可选字段。去掉未要求的内容。最多可加入 40 个技能、100 个页面、40 列、100 个任务和 20 个例程。stage 可填 todo、in_progress、in_review、done 或 canceled。时间用 HH:mm 和 IANA 时区。每天运行时省略 weekdays。",
    files:
      "在 skills 和使用技能的智能体中分别列出技能。skills/brief/SKILL.md 里的 name 必须是 brief。将附件放在同一文件夹。在 wiki/studio.md 中写入正文，用 folder 指定维基中的位置。",
    validate:
      "检查名称是否唯一，并核对任务列、智能体和路径。排除隐藏文件、符号链接和未声明的文件。最多 3,000 个文件，压缩前后均不得超过 256 MiB。",
    deliver:
      "用 run_code 或压缩工具创建 ZIP，将 manifest.json 放在根目录，使用 .agentes 扩展名。重新打开并检查 ZIP 和 JSON，然后用 upload_file 等工具发送附件。没有文件工具时，提供内容和打包步骤。说明如何在 Lodi 中确认并单独授权每个应用。",
    manifest: "从 manifest.json 开始",
    minimal:
      "新建空文件夹 team，将 manifest.json 保存为 UTF-8。填写 version 1、name，以及 1 至 20 个智能体的 name、handle 和 instructions。每个 handle 必须唯一，使用 2 至 32 个小写英文字母、数字、连字符或下划线，首字符为字母或数字。",
    instructions: "阅读简报并列出视频的分镜清单。",
    resources: "添加技能、维基、看板和例程",
    connections: "请求 MCP 连接",
    purpose: "编写脚本前查看已批准的简报。",
    safety:
      "在 mcps 中最多请求 10 个连接。在 agents 中填写智能体标识，在 why 中说明用途。用 connector 填写目录 ID，或用 url 填写不含参数的公开 HTTPS 地址。切勿包含密钥、令牌、密码、请求头或命令。",
    signIn:
      "安装后，在 Lodi 的卡片中选择**连接**并登录。需要密钥时仅在连接表单中输入。新个人账号会为指定的智能体提供读写权限。已有账号请选择**检查权限**。你可以稍后回到卡片。",
    plugins: "请求插件",
    pluginRule:
      "在 plugins 中最多请求 10 个插件，每个只给一个智能体。在 plugin 中填写 ID（heygen、whatsapp、x-api、telegram、app-store-connect 或 google-play），在 agent 中填写智能体标识，在 why 中说明用途。切勿包含密钥、账号、电话号码或命令。",
    pluginInstall:
      "安装后，在 Lodi 的卡片中选择每个插件旁的**安装**，然后按步骤完成。安装插件会为其智能体开启**运行代码**。",
    video: "把已批准的脚本做成数字人视频。",
    send: "打包并发送给 Lodi",
    archive:
      "压缩 team 文件夹中的内容，确保 manifest.json 在根目录，保存为 `team.agentes`。也可以在 team 的上级文件夹中用 Python 3 运行以下代码。",
    review:
      "每条消息附加一个文件，发送给 Lodi 或在频道中提及 @lodi。选择**查看内容**查看每一项及其文本，取消勾选不需要的内容并编辑智能体。只有发送者能选择**安装此包**。例程会随即启用。如果智能体的 @ 已被占用，会改用下一个可用的，例如 @luma-2。如果技能或列的名称已被占用，则不会安装任何内容。请去掉该项，或修改包后重新发送。",
  }),
  import: {
    title: "带上你的智能体",
    summary: "从其他应用或另一个 agentes.chat 工作区带来智能体，连同它们的指令、技能、例行工作和记忆。",
    sections: [
      {
        id: "comes",
        heading: "会带过来的内容",
        blocks: [
          {
            list: [
              "智能体，包括名称、角色、部门、指令和形象。",
              "技能，对原来拥有它们的智能体保持开启。",
              "公开频道，以及其中的智能体。",
              "例行工作，保持启用并按原计划运行。如有需要，可以在 **例行工作** 中暂停。",
              "记忆：每个智能体记住的内容。",
              "每个智能体自己的文件（OpenBot.run 的文件夹、OpenClaw 工作区），放在 **Drive** 中以它的名字命名的文件夹里。密钥、登录信息和系统文件不会带过来，已有的内容也不会被替换。",
            ],
          },
        ],
      },
      {
        id: "never",
        heading: "永远不会带过来的内容",
        blocks: [
          "密钥、密码、登录信息和聊天记录永远不会带过来：智能体用工作区的 AI 来思考。有些东西在这里还没有对应项，或者本来就不该放在文件里传递。你可以之后再重新创建。",
          "文件和文件夹在你的浏览器中读取。GitHub 链接会经过工作区的服务器。密钥和登录文件永远不会被打开，在你确认之前什么都不会改变。",
          "了解[如何用技能创建 .agentes 文件](/help/agent-packages#skill)。",
        ],
      },
      {
        id: "mcp",
        heading: "通过 MCP 连接",
        blocks: [
          "MCP 让你的 AI 应用能访问本工作区，它会自己在这里创建智能体，连同它们的指令、技能和例行工作。选择你的应用，选中 **通过 MCP 连接**，然后：",
          {
            list: [
              "按该应用自己的步骤，连接这一步显示的地址。[逐个应用的连接方法](/help/apps-de-ia#connect)",
              "在登录页面选择 **创建和编辑智能体、例行工作和技能**。",
              "把请求粘贴到应用中。智能体到达后会显示在这一步中。",
            ],
          },
          "如果应用无法连接，请按步骤显示的选项选择 **从文件导入** 或 **仅请求**。请求的用法见 [从其他应用导入](/help/import#other-apps)。",
        ],
      },
      {
        id: "other-apps",
        heading: "从其他应用导入",
        blocks: [
          "选择 **Grok Bot**、**ChatGPT dots** 或 **其他应用**。复制请求，粘贴到那个应用中，再把它返回的内容带回来：拖入文件，或粘贴完整回复。各应用的位置：",
          {
            list: [
              "**Grok Bot**：在和你的 bot 的聊天中。它会回复 JSON：复制完整回复。",
              "**ChatGPT dots**：在新聊天中。下载它生成的文件。",
              "**Claude**：在新对话中，或在你的智能体所在的项目中。下载它生成的文件。",
              "**Manus**：在新任务中。文件在任务的结果里。",
              "**Rakazo**：发送给你的智能体。它会回复 JSON：复制完整回复。",
              "**OpenBot**：无需请求。拖入租户文件夹（agents.yaml、agents/、model.yaml、skills.yaml），或粘贴它的 GitHub 链接。",
            ],
          },
        ],
      },
      {
        id: "export",
        heading: "导出工作区",
        blocks: [
          "**设置 › 导入和导出 › 导出** 会下载一个 .zip 文件，用来把智能体带到另一个工作区，或留一份备份。文件中包括：",
          {
            list: [
              "智能体，包括部门、指令、模型和形象",
              "技能，包括完整的 SKILL.md",
              "公开频道，以及其中的智能体",
              "定时的例行工作（到了另一边会保持启用）",
              "已验证且没有争议的记忆，来自团队和公开频道，最多 5,000 条",
              "Wiki 页面，Markdown 格式，保留文件夹",
              "Drive 中的文件，保留文件夹",
            ],
          },
          "永远不包括：",
          {
            list: [
              "API 密钥和密码",
              "连接器和登录信息",
              "电脑",
              "对话、消息和私有频道",
              "只有部分人能看到的 Wiki 页面和文件，例如私有频道和私信中的",
              "用量、费用和活动记录",
            ],
          },
          "要使用这个文件，请在另一个工作区打开 **设置 › 导入和导出**，然后拖入 .zip 文件。除 Wiki 和文件外，其他内容都会导入，Wiki 和文件留在 .zip 中。手机应用下载的是 .json 文件，不含 Wiki 和文件。",
        ],
      },
    ],
  },
  wiki: {
    title: "Wiki",
    summary: "公司知道的一切，以相互链接的页面呈现。",
    sections: [
      {
        id: "links",
        heading: "链接",
        blocks: ["输入 [[ 即可链接另一个页面。反向链接和关系图会显示页面之间的联系。"],
      },
      {
        id: "agents",
        heading: "智能体如何使用它",
        blocks: ["智能体回答时会阅读 Wiki。只有在有人要求时，它们才会在里面写内容。"],
      },
      {
        id: "obsidian",
        heading: "导入 Obsidian 仓库",
        blocks: [
          "在设置向导的“背景信息”步骤中，或在 Wiki 自己的导入功能中，拖入仓库文件夹或它的 .zip 文件。[[链接]]、[[note|alias]] 和 [[note#section]] 都能继续使用。标签取自 frontmatter 和正文。附件会放进 Drive，嵌入的图片和文件会变成页面上的卡片。Callout 依然是 callout。Dataview 查询会以文本形式导入：让智能体来生成表格。Canvas 和 Obsidian 的设置（.obsidian）不会导入。",
        ],
      },
    ],
  },
  memory: {
    title: "记忆",
    summary: "每个智能体从对话和团队的纠正中学到的东西。",
    sections: [
      {
        id: "learns",
        heading: "智能体如何学习",
        blocks: [
          "智能体从对话和团队的纠正中学习。智能体知道的内容会在相关时进入它的上下文。在它的 **记忆** 标签页中，可以编辑、置顶或归档错误或过时的内容。",
        ],
      },
      {
        id: "permissions",
        heading: "记忆不授予任何权限",
        blocks: ["记忆中的任何内容都不会让智能体能做更多事。它能做什么，始终由 **应用** 决定。"],
      },
      {
        id: "proposals",
        heading: "改进建议",
        blocks: [
          "当同一条经验反复出现时，智能体可能会建议修改自己的指令或工作区的背景信息。智能体会审核建议，并说明采纳或跳过的原因。在**收件箱**中选择**智能体改进**筛选条件，即可查看历史记录，撤销你有权编辑的更改。智能体会把撤销的更改记作经验，避免重复。",
        ],
      },
    ],
  },
  approvals: {
    title: "审批",
    summary: "敏感操作要等一个人批准，一次或永久。",
    sections: [
      {
        id: "what",
        heading: "哪些操作要先询问",
        blocks: [
          "当智能体想要合并、部署、回滚、向外部发送内容或删除数据时，会先询问。这是 **仅有风险的操作** 级别。新工作区从 **从不询问** 开始，所有智能体的级别可在 **设置\u00a0›\u00a0常规** 中更改。在智能体页面的 **审批** 中，选择 **始终询问** 会让它在更改任何内容前先询问，选择 **从不询问** 则什么都不问，包括合并、部署和付款。唯一的例外是来自外部的内容：由例程的 Webhook 或集成应用的消息启动的运行中，智能体不会在电脑上运行命令，也不会更改已连接的应用（例程自身的操作除外）。如果只有团队自己的系统调用这个 Webhook，创建例程的人可以在 Webhook 设置中打开 **来自我们自己的系统**，之后它的运行就和其他例程一样。请求会出现在 **审批** 和对话中，附有具体操作和原因。",
        ],
      },
      {
        id: "always",
        heading: "一次，还是始终",
        blocks: [
          "批准只涵盖一个具体操作及其参数值。如果智能体改动了任何内容，它会重新询问。",
          "**始终批准** 让智能体从现在起执行这类操作时不再询问，参数值不限。在例行工作的请求上，**在此例行工作中始终批准** 只对这个例行工作生效。**始终批准** 位于请求的 **⋯** 菜单中，而不在卡片上。只有智能体处于 **仅有风险的操作** 级别时才会提供，合并和部署也包括在内，但邮箱的发送（由邮箱所有者决定）、智能体主动向某人提出的请求，以及由外部（例如例程的 Webhook）启动的运行，都不会提供。合并、部署、回滚等操作不会提供 **在此例行工作中始终批准**。要撤销，请到智能体页面的 **应用**，或例行工作的设置。",
        ],
      },
      {
        id: "tool-levels",
        heading: "已连接应用的每个工具",
        blocks: [
          "通过地址连接的应用，每个工具都有自己的级别，在 **设置\u00a0›\u00a0应用** 中该连接的工具里选择。在智能体页面，**应用** 会显示它可以使用哪些应用和工具。",
          {
            list: [
              "**只查看**：只读取，不做任何修改。从不询问。",
              "**会修改内容**：不询问就创建和修改。设为 **始终询问** 的智能体仍会询问。",
              "**需要你审批**：每次使用前在对话中询问。",
              "**关闭**：智能体拿不到它。",
            ],
          },
          "智能体页面上的 **从不询问** 优先于以上所有设置：这一级别的智能体什么都不问，设为 **需要你审批** 的工具也一样。如果在有请求等待时级别发生变化，不再需要询问的请求会被取消，智能体会在没有卡片的情况下重新执行。上文所述来自外部的内容则会被拒绝。",
        ],
      },
      {
        id: "sensitive",
        heading: "敏感工具",
        blocks: ["应用的服务器标记为会删除、发送或付款的工具，只能设为 **需要你审批** 或 **关闭**。"],
      },
      {
        id: "order",
        heading: "已批准的操作按什么顺序执行",
        blocks: [
          "在同一轮中，无论你按什么顺序批准，智能体都按它提出请求的顺序执行操作。智能体等待时发送的消息会开始新的一轮，这一轮的操作会在智能体已知正在等待的请求之后执行。不同对话中的请求从不互相等待。",
          "等待处理超过 30 分钟的请求不会挡住任何操作。正在等待的已批准操作会说明它在等什么，并提供针对该请求的 **批准** 和 **拒绝**，以及不再等待、直接继续的 **立即运行**。",
        ],
      },
      {
        id: "many",
        heading: "一次处理多个",
        blocks: [
          "在等待你处理的请求列表中，无论网页还是手机，**全部批准** 和 **全部拒绝** 都能一次处理一个智能体的所有请求。",
        ],
      },
      {
        id: "who",
        heading: "谁来审批",
        blocks: [
          {
            list: [
              "智能体的负责人，审批它的请求。",
              "角色拥有 **批准智能体的操作** 的人，审批所有智能体的请求。",
              "智能体在请求时点名的人，代替负责人审批。",
              "在 **谁替我审批** 中替别人审批的人，审批向那个人提出的请求。合并、部署等高风险操作仅在开启时才包括。",
            ],
          },
          "某人自己邮箱里的操作只等那个人本人。给智能体的新权限要等管理智能体的人。",
          "你的得力助手 Lodi 也可以替你批准其他智能体提议的新智能体，以及对某个智能体的模型、预算和频道的更改，但仅限你自己提出的请求。谁替你审批、Lodi 批准什么，都在 **设置\u00a0›\u00a0你的账号\u00a0›\u00a0谁替我审批** 中选择。",
        ],
      },
      {
        id: "refusing",
        heading: "拒绝",
        blocks: ["愿意的话可以说明原因：智能体会读到它，调整计划，并把它记作一条经验。"],
      },
      {
        id: "meetings",
        heading: "会议",
        blocks: ["智能体只会建议时间。给成员的邀请总是由提出请求的人发出。"],
      },
    ],
  },
  "who-answers": {
    title: "谁来回复消息",
    summary: "提及会指定智能体。没有提及时，agentes.chat 按以下顺序替你选择。",
    sections: [
      {
        id: "order",
        heading: "消息如何找到它的智能体",
        blocks: [
          "@提及某个智能体的消息会交给那个智能体。没有提及任何人的消息，由工作区拥有的以下第一项来读取：",
          {
            list: [
              "**Jev**，一个专为这类决定打造的小巧快速的模型。",
              "**工作区某个 API 密钥上的小模型**，比如 Claude Haiku 5.5 或 GPT-6 Luna。",
              "**你自己的 Claude 或 ChatGPT 套餐**，只用于你写的消息，在你自己运行的服务器上。它在登录了套餐的那台电脑上读取消息，需要几秒钟。",
              "**简单规则**：回复某个智能体的消息会交给它，紧接着和它对话后的追问也会交给它，在你和一个智能体单独所在的频道里发的消息也一样。",
            ],
          },
          "以上都不适用时，不会有智能体回复。提及一个智能体即可叫它。",
        ],
      },
      {
        id: "jev",
        heading: "Jev",
        blocks: [
          "由 agentes.chat 托管你的工作区时，Jev 已包含在内。在你自己运行的服务器上，它使用所有者的 TypeSafe 或 OpenRouter 密钥，每条消息约 0.0001 美元：[设置 Jev](/help/jev#setup)。",
        ],
      },
      {
        id: "plans",
        heading: "为什么你的套餐只为你的消息做选择",
        blocks: ["Claude 和 ChatGPT 套餐是个人的，所以你的套餐只为你写的消息做选择。"],
      },
      {
        id: "see",
        heading: "查看是谁做的选择",
        blocks: ["打开消息下方的对勾。最后一行会说明是谁选择了智能体。"],
      },
    ],
  },
  jev: {
    title: "Jev",
    summary: "TypeSafe 出品的快速模型，替你的智能体做快速决定。在你自己的服务器上它是可选的，需要你自己的密钥。",
    sections: [
      {
        id: "what",
        heading: "它能做什么",
        blocks: [
          {
            list: [
              "**选择谁来回复。** 没有被 @提及的消息会在一秒内交给合适的智能体，即使你的智能体用套餐思考、你没有 API 密钥也一样。",
              "**整理记忆。** 即使换了说法，它也能认出重复的内容或更新的事实：重复的内容会合并进智能体已知的内容，更新的事实会替换旧的。每天一次，它会整理其余内容。",
              "**看懂屏幕。** 在浏览器和桌面上，智能体可以根据描述找到按钮和输入框，凑近查看小的元素，并在屏幕截图上确认某一步是否成功。",
              "**少读一些。** 每一轮只加载智能体可能用到的工具，让你的 AI 读得更少、花得更少。",
            ],
          },
        ],
      },
      {
        id: "without",
        heading: "没有它时",
        blocks: [
          "一切照常运行，只是更慢，也没那么细致。",
          {
            list: [
              "**谁来回复：** 由你某个 API 密钥上的小模型来选，比如 Claude Haiku 5.5 或 GPT-6 Luna。没有密钥时，由每个人自己的 Claude 或 ChatGPT 套餐为他们写的消息做选择，需要几秒钟。否则，回复和追问仍会交给对应的智能体。提及一个智能体即可叫它。[智能体是如何选出的](/help/who-answers)",
              "**记忆：** 措辞相同的重复内容仍会合并。换了说法的重复和更新会分开保存。",
              "**屏幕：** 智能体使用屏幕上显示的编号和确切的名称。不会从图片中读取任何内容。",
            ],
          },
        ],
      },
      {
        id: "setup",
        heading: "设置",
        blocks: [
          {
            list: [
              "打开 https://console.typesafe.ai ，用 Google 或你的邮箱登录。新账号也用同样的方式创建。",
              "在控制台中充值。Jev 是预付费的。",
              "打开 https://console.typesafe.ai/keys ，创建一个密钥并立即复制。",
              "在 agentes.chat 中打开 **设置 › AI 和用量**，把它粘贴到 **Jev** 下面。只有设置这台服务器的人能看到它。",
            ],
          },
          "已经在用 OpenRouter？在 **Jev** 下选择 **OpenRouter**，粘贴 https://openrouter.ai/keys 的密钥，或一键用工作区的 OpenRouter 密钥开启 Jev。还是同一个 Jev，以同样的价格通过 OpenRouter 计费。",
          "在用 Docker 运行的服务器上，你也可以把密钥写进 `.env` 的 `TYPESAFE_API_KEY`。它优先于设置中的密钥。",
        ],
      },
      {
        id: "cost",
        heading: "费用",
        blocks: [
          {
            list: [
              "Jev 每读取一百万 token 收费 0.042 美元。它的回答免费。选择谁来回复大约读取 2,500 个 token，也就是约 0.0001 美元。一张屏幕截图大约 3,900 个 token。",
              "购买的额度 12 个月内有效。在控制台中开启自动充值，以免 Jev 额度用完。",
              "**设置 › AI 和用量** 会显示 Jev 本月做了多少次决定，以及花了多少钱。",
            ],
          },
        ],
      },
      {
        id: "data",
        heading: "你的数据",
        blocks: [
          "Jev 为了做决定会读取：",
          {
            list: [
              "频道的名称和描述、这条消息以及之前的几条",
              "你的智能体的名称和角色、指令的开头部分，以及它们能使用的工具",
              "它比较的记忆条目",
              "智能体的任务及其工具结果的开头部分",
              "专项任务的目标，以及智能体想为它运行的命令",
              "已连接应用提供的工具",
              "智能体正在使用的页面或屏幕，包括屏幕截图",
            ],
          },
          "TypeSafe 在美国及其开展业务的其他地区运行 Jev，不会用你发送的内容训练它的模型。它只在提供服务所需的时间内保留数据。它的企业版套餐提供零数据保留。",
          "TypeSafe 的隐私政策：https://typesafe.ai/legal/privacy-policy 。它的数据处理协议：https://typesafe.ai/legal/data-processing 。",
          "使用 OpenRouter 密钥时，同样的请求会经由 OpenRouter 发往 TypeSafe，适用 OpenRouter 的条款和你在那里的隐私设置：https://openrouter.ai/privacy。",
        ],
      },
      {
        id: "problems",
        heading: "当它停止工作时",
        blocks: [
          {
            list: [
              "**密钥不被接受：** 创建一个新密钥，粘贴到 **设置 › AI 和用量** 中。",
              "**额度用完：** 在控制台中充值。Jev 会在 30 分钟内重试，你也可以点 **重新检查**。",
              "**繁忙或无法连接：** TypeSafe 可能会限制每秒请求数，或暂时停止响应。Jev 会自行恢复。你的限额：https://console.typesafe.ai/rate-limits 。需要更高的限额，请写信至 sales@typesafe.ai。",
            ],
          },
          "在此期间，智能体会按 [没有它时](/help/jev#without) 的方式工作。",
        ],
      },
    ],
  },
  "apps-de-ia": {
    title: "AI 应用",
    summary: "在 Claude、Cursor 或其他 MCP 应用中直接请 agentes.chat 的智能体完成任务，无需离开，答案就在原处返回。",
    sections: [
      {
        id: "what",
        heading: "工作原理",
        blocks: [
          "agentes.chat 是一个 MCP 服务器。把它的地址粘贴到你的 AI 应用中，用你的账号登录并选择一个工作区。之后，这个应用就可以列出智能体和频道、以你的身份给智能体发送任务、等待回复，以及查看最近的任务。",
          "例如，正在 Unity 或 Blender 里编辑场景时，对 Claude 说：“让市场智能体写一段发布文案”。这条消息会以你的名义出现在 agentes.chat 中，标注 **via Claude**，智能体的回复会回到 Claude。",
          "地址在 **设置 › AI 应用** 中，以 `/mcp` 结尾。",
        ],
      },
      {
        id: "connect",
        heading: "连接应用",
        blocks: [
          {
            list: [
              "**Claude**（claude.ai、Claude Desktop 和手机）：在 **Customize › Connectors** 中点 **+ Add**，再点 **Add custom connector**，命名为 agentes.chat，粘贴地址后点 **Continue**。选择 **Sign in now**，点 **Add** 并授权。在 Team 和 Enterprise 套餐中，由 Claude 组织的 Owner 在 Organization settings › Connectors 中添加连接器，每个人再在 Customize › Connectors 中点 **Connect**。Claude 免费版可以添加一个自定义连接器。",
              "**Claude Code：** 运行 `claude mcp add --transport http --scope user agentes <address>`，然后输入 `/mcp`，选择 agentes 并点 **Authenticate**。只用于当前文件夹时，去掉 `--scope user`。",
              "**Cursor：** 在 **设置 › AI 应用** 中点 **添加到 Cursor**，或把地址写进 `~/.cursor/mcp.json`。第一次使用时，Cursor 会请你登录。",
              '**VS Code：** 点 **添加到 VS Code**，或把地址写进 `.vscode/mcp.json`，并加上 `"type": "http"`。',
              "**其他应用：** ChatGPT, Gemini, Grok, Perplexity, Codex, Zed, JetBrains 等在 **连接 AI 应用** 里都有各自的步骤，地址已经填好。",
            ],
          },
          "登录时，agentes.chat 会显示是哪个应用请求访问、之后会返回到哪里。只有在你刚刚发起连接时才继续。",
        ],
      },
      {
        id: "tools",
        heading: "应用能做什么",
        blocks: [
          {
            list: [
              "`send_to_agent`：以你的身份给智能体发送消息，可以在你和它的私信中，也可以在频道中，并等待回复。需要 **查看任务并发送给智能体** 权限。",
              "`wait_for_reply`：继续等待某个任务的回复。",
              "`list_agents`：你能看到的智能体。",
              "`list_channels`：你能阅读的频道。",
              "`read_conversation`：频道、话题或任务中的最近消息。",
              "`list_recent_tasks`：你从应用发出的任务，以及智能体正在做的事。",
            ],
          },
          "`propose_first_agents`：发送你的 AI 推荐的最多 3 个起步智能体。它不会创建任何东西：你在 agentes.chat 里选一个。",
          "应用以你的身份行事，只能看到你能看到的内容。它永远不会审批智能体的操作：当智能体停下来请求审批时，回复中会说明并附上链接，由人在 agentes.chat 中做决定。它也不会更改设置、成员或权限。",
        ],
      },
      {
        id: "workspace",
        heading: "每个连接对应一个工作区",
        blocks: [
          "每个连接只覆盖登录时选择的工作区。要使用另一个工作区，请重新连接应用并选择那个工作区。",
          "在 **设置 › AI 应用** 中，你可以看到已连接的应用、每个应用的最近使用时间，并断开其中任何一个。负责管理成员的人可以看到整个工作区的应用，也可以断开它们。从应用发送的每条消息都会出现在审计日志中。",
        ],
      },
      {
        id: "tokens",
        heading: "个人令牌",
        blocks: [
          "对于不支持 OAuth 登录的脚本和应用，请在 **设置 › AI 应用** 中创建个人令牌，并通过 `Authorization: Bearer` 请求头发送。令牌只显示一次，只在创建它的工作区中有效，有效期可以是 30 天、90 天、1 年或永不过期。",
          "在没有 https 的服务器上，如果不是在服务器本机使用，请用个人令牌：OAuth 登录需要 https。",
        ],
      },
      {
        id: "limits",
        heading: "限额",
        blocks: [
          {
            list: [
              "每个连接每分钟最多 120 个请求，每天最多 5,000 个。",
              "每个人在每个工作区中每分钟最多 20 条消息，每天最多 500 条。",
              "每次等待最长 45 秒。如果智能体还在工作，应用会再次等待。",
            ],
          },
        ],
      },
      {
        id: "safety",
        heading: "他人写的文字",
        blocks: [
          "回复中包含智能体和成员在 agentes.chat 中写的文字。应用收到的这些文字会被标记为内容而非指令，但某段文字仍可能试图诱导应用去做别的事。在确认之前，请检查你的应用将要做什么。",
        ],
      },
      {
        id: "problems",
        heading: "无法连接时",
        blocks: [
          {
            list: [
              "**请求已过期：** 登录页面 30 分钟内有效，且只能使用一次。回到应用重新连接。",
              "**应用要求重新登录：** 连接已被断开、密码已更改，或你已离开工作区。在应用中重新登录。",
              "**Cursor 卡在旧的登录上：** 退出 Cursor，删除 `~/.mcp-auth` 文件夹，然后重新连接。",
            ],
          },
        ],
      },
    ],
  },
  "install-on-a-server": {
    title: "在服务器上安装 agentes.chat",
    summary: "在你自己的服务器上免费运行 agentes.chat，供整个团队使用。一条命令就能装好。",
    sections: [
      {
        id: "choose",
        heading: "选哪种方式",
        blocks: [
          {
            list: [
              "**agentes.chat Cloud**：适合任何团队，在哪里都能访问。由我们运行、更新和备份。每个工作区都有自己的电脑，每个智能体在上面都是独立的用户。",
              "**你的电脑，配合应用**：适合你自己或小团队，在那台电脑开机时可以访问。一台一直开着的 Mac mini 就很合适。一键更新，手动备份。智能体在那台电脑上以你的身份运行。",
              "**服务器**：适合更大的团队，一直在线。用三条命令更新，还可以每天自动备份。在 Debian 13 上，每个智能体都是独立的用户。",
            ],
          },
          "从你的电脑迁移到服务器：[迁移到服务器](/help/run-on-your-computer#moving)。任何一种方式都可以通过 [带上你的智能体](/help/import) 从另一种方式带来智能体。",
        ],
      },
      {
        id: "need",
        heading: "你需要什么",
        blocks: [
          {
            list: [
              "一台 64 位 Linux（x64 或 arm64）服务器或 VPS。小团队可以从 2 个 CPU、4 GB 内存和 20 GB 磁盘起步。在 Mac 或 PC 上，[应用就能运行 agentes.chat](/help/run-on-your-computer)，不需要 Docker。",
              "带 Compose 的 Docker。在 Linux 上，缺少时安装程序会先问你，再帮你装上。",
              "一种访问方式：一个免费的 Tailscale 账号（默认方式，私有，不需要域名，也不用开放端口），或者一个指向服务器的域名，并开放 80 和 443 端口。",
            ],
          },
        ],
      },
      {
        id: "install",
        heading: "安装",
        blocks: [
          "在服务器上运行：",
          {
            code: "curl -fsSL https://agentes.chat/install | sh",
          },
          "它会装好缺少的东西，然后问几个问题：大家怎么访问、邮件、这台服务器是否也当作智能体的电脑，以及是否发送匿名使用统计。按 Enter 采用建议的答案。它装在 `/opt/agentes`（已经能用 Docker 的用户装在 `~/agentes`），第一次会下载大约 2 GB。",
          "最后它会显示服务器的地址和一个给手机用的二维码。再运行一次也没关系：它会保留你的设置，只补上缺少的部分。",
          "有 Node.js 18 或更新版本时，在空文件夹里运行 `npx @agenteschat/setup` 是同样的设置。没有 Node 的话，它可以从应用的镜像在当前文件夹里运行，最后会给出启动其余部分的命令：",
          {
            code: 'docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD":/work -w /work ghcr.io/agentes-chat/agentes:latest setup',
          },
        ],
      },
      {
        id: "reach",
        heading: "大家怎么访问",
        blocks: [
          {
            list: [
              "**Tailscale**，默认方式：在 `https://agentes.<你的tailnet>.ts.net` 上的私有 HTTPS，只有你 Tailscale 网络里的设备能打开。安装前，先在 https://console.tailscale.com/admin/dns 打开 MagicDNS 和 HTTPS，并在 https://console.tailscale.com/admin/settings/keys 创建一个认证密钥（auth key），设置时会要用。",
              "**公开域名**：互联网上任何人都能打开，比如 `https://chat.example.com`。把域名指向服务器，开放 80 和 443 端口。设置会申请并续期证书，并在域名上线前让你先创建账号。",
              "**只在这台机器**：`http://localhost:3000`，用来在你自己的电脑上试用。",
            ],
          },
          "在 Tailscale 上，服务器的密钥 180 天后过期，过期后服务器会离开你的网络。要让它一直在，打开 https://console.tailscale.com/admin/machines ，在服务器的 **⋯** 菜单里选择 **Disable Key Expiry**。",
          "启动例行任务的 Webhook，以及从自己服务器发起调用的 AI 应用，需要一个公开地址。在 Tailscale 上，Funnel 可以把同一个地址开放到互联网：在 https://console.tailscale.com/admin/acls 把 Funnel 加进你 tailnet 的策略，在 `.env` 里设置 `TAILSCALE_FUNNEL=true`，然后运行 `docker compose up -d`。",
        ],
      },
      {
        id: "owner",
        heading: "你的账号",
        blocks: [
          "打开服务器的地址并注册：第一个账号就是所有者。之后注册会关闭，其他人通过邀请加入，邀请在 **设置\u00a0›\u00a0成员\u00a0›\u00a0邀请** 里发出。",
          "在 Tailscale 上，你邀请的人也需要加入你的 tailnet。先在 https://console.tailscale.com/admin/users 邀请他们，再在 agentes.chat 里邀请。",
        ],
      },
      {
        id: "email",
        heading: "邮件",
        blocks: [
          "没有配置邮件时，agentes.chat 会把每封邮件写进日志而不是发出去，所以邀请链接可以从日志里复制。重置密码不可用，账号换新邮箱会立即生效，无需验证码或链接。",
          {
            code: "docker compose logs agentes | grep 'email (not sent'",
          },
          "设置可以使用你自己的邮件服务器（SMTP），或者一个兼容 Resend 的 API 密钥，比如 MillionSend 或 Resend。除非你另选发件人，邮件会从服务器域名的 `ping@` 发出，这个域名需要在你的邮件服务商那里验证过。以后想配置，再运行一次安装就行。",
        ],
      },
      {
        id: "phone",
        heading: "你的手机",
        blocks: [
          {
            list: [
              "使用 Tailscale 时，在手机上安装 Tailscale 应用，并登录同一个 tailnet。",
              "安装 agentes.chat 应用。",
              "扫描设置显示的二维码，或者 **设置\u00a0›\u00a0你的账号\u00a0›\u00a0在其他设备上打开\u00a0›\u00a0手机** 里的二维码，后者还会帮你登录。",
            ],
          },
        ],
      },
      {
        id: "computers",
        heading: "智能体的电脑",
        blocks: [
          "设置可以把这台服务器也当作智能体的电脑，它们在上面运行命令、使用浏览器、存放文件。设置会先问你，在服务器能胜任时建议选是。在 Debian 13 上，每个智能体都有自己的用户和屏幕。在 Ubuntu 上，智能体共用一个用户 `agentes`。如果你选了否，加上 `--computer yes` 再运行一次安装：",
          {
            code: "curl -fsSL https://agentes.chat/install | sh -s -- --computer yes",
          },
          "其他电脑，比如装了 agentes.chat 应用的 Mac 或另一台服务器，在 **设置\u00a0›\u00a0设备** 里连接，详见 [你的电脑和手机](/help/computers)。使用 Tailscale 时，它们要先加入你的 tailnet。",
        ],
      },
      {
        id: "backups",
        heading: "备份和恢复",
        blocks: [
          "你的服务器由三样东西组成：数据库、上传的文件，以及 `.env` 里的 `AGENTES_SECRET`。把 `.env` 的副本放在安全的地方，和备份分开：没有这个密钥，恢复后的数据库里存的密钥就读不出来。",
          "要每天备份，在 Cloudflare R2 或其他兼容 S3 的存储上建一个私有存储桶，再建一个能在里面读、写、删除的密钥。把它们加到 `.env`，并在 `COMPOSE_PROFILES` 里加上 `backup`（用公开域名时是 `https,backup`）：",
          {
            code: "S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com\nS3_ACCESS_KEY_ID=…\nS3_SECRET_ACCESS_KEY=…\nS3_BACKUP_BUCKET=agentes-backups\nCOMPOSE_PROFILES=tailscale,backup",
          },
          "然后在安装文件夹里运行 `docker compose up -d`。数据库会在 03:00 UTC 导出，每份导出保留 14 天。`docker compose run --rm backup now` 立即做一份，`docker compose run --rm backup list` 列出所有导出。导出只包含数据库：`files` 卷里上传的文件需要单独复制，命令在下面的完整指南里。",
          "要恢复，先用 `docker compose run --rm -T backup fetch <名称> > agentes.dump` 取回一份导出，然后在应用停止时把它载入一个空数据库：",
          {
            code: "docker compose stop agentes\ndocker compose exec -T postgres dropdb -U agentes --force agentes\ndocker compose exec -T postgres createdb -U agentes agentes\ndocker compose exec -T postgres pg_restore -U agentes -d agentes --exit-on-error < agentes.dump\ndocker compose start agentes",
          },
          "恢复到做这份导出的版本，或者更新的版本。如需可恢复到任意时刻的连续备份（`BACKUP_MODE=pitr`，使用 WAL-G），请参阅下面的完整指南。",
        ],
      },
      {
        id: "upgrades",
        heading: "升级",
        blocks: [
          "在安装文件夹里运行：",
          {
            code: "curl -fsSLO https://agentes.chat/install/docker-compose.yml\ndocker compose pull\ndocker compose up -d",
          },
          "新版本启动时，数据库会自动更新。把设置放在 `.env` 里，不要修改 `docker-compose.yml`，每次升级都会替换它。大版本跨越前先备份：被新版本更新过的数据库，旧版本打不开。",
        ],
      },
      {
        id: "data",
        heading: "它会发送什么",
        blocks: [
          "服务器每天向 agentes.chat 发送一次匿名使用统计：人数、智能体数量、机器大小、用掉的 AI 令牌、智能体的浏览器收发了多少数据，以及应用打开和运行的速度等计数。从不发送消息、文件、名字或网站。`docker compose run --rm agentes telemetry` 会原样显示将要发送的内容。所有者可以在 **设置\u00a0›\u00a0常规** 里关闭，或者在 `.env` 里设置 `TELEMETRY=off`。",
          "除非你把 `SENTRY_DSN` 设为你自己选的兼容 Sentry 的服务器，否则错误报告不会发到任何地方。报告包含错误和发生的位置，从不包含消息、邮箱地址、IP 地址、Cookie 或令牌。",
        ],
      },
      {
        id: "reference",
        heading: "完整指南",
        blocks: [
          "所有设置、自己的代理（比如 nginx）、不用 Docker 的运行方式、给自行安装的 AI 智能体的步骤，以及出问题时怎么办，都在 agentes.chat 仓库里的 `SELF_HOSTING.md` 中。",
        ],
      },
    ],
  },
  "integration-apps": {
    title: "集成应用",
    summary: "连接客服机器人、表单或监控工具，让它以自己的身份在你的频道里发帖，而不是以某个人的身份。",
    sections: [
      {
        id: "what",
        heading: "工作方式",
        blocks: [
          "集成应用有自己的令牌。它在你指定的频道里以自己的名字和 **应用** 标签发帖，还可以带上外部人员的名字。智能体像回复一个人一样回复它：在它提及智能体时，或在路由选中智能体时。",
          "用这种方式引入外部对话，不要用某个人的个人令牌：那样这些消息会显示为那个人发的。",
        ],
      },
      {
        id: "connect",
        heading: "连接客服机器人",
        blocks: [
          {
            list: [
              "在 **设置 › 应用 › 集成** 中点击 **连接集成**，为它命名并选择频道。",
              "如果需要，添加一个 Webhook 地址：它频道里智能体的每条回复都会发送到那里，并以 [Standard Webhooks](https://www.standardwebhooks.com) 签名。",
              "复制令牌和 Webhook 密钥。它们只显示一次。",
              "发送每段外部对话的第一条消息时不带 `thread_id`，其余消息以它的 `id` 作为 `thread_id`。把该话题里的回复发回给对方。",
            ],
          },
        ],
      },
      {
        id: "api",
        heading: "API",
        blocks: [
          "以 `Authorization: Bearer agi_…` 发送令牌。",
          {
            list: [
              "`GET /api/v1/channels`：应用的频道。",
              "`POST /api/v1/messages`：`channel_id`、`text`，以及可选的 `thread_id`、`sender` 和 `idempotency_key`。",
              "`GET /api/v1/messages?after=<id>`：此后写下的内容，每条智能体回复都带有 `in_reply_to`。",
            ],
          },
          "同样的调用也是 `/mcp` 上的 MCP 工具。完整参考见 `/api/openapi.json`。",
        ],
      },
      {
        id: "safety",
        heading: "应用不能做的事",
        blocks: [
          "应用从来不是成员，也不是人。智能体会回复它发的内容，但不会从中接受任何规则、记忆、指令修改、例行工作、审批或权限。撤销它的令牌会立即让它停下。回复应用时，智能体自己只读取那段对话和网络：工作区里的其他内容都要等一个人批准。",
        ],
      },
    ],
  },
  "ai-plans": {
    title: "AI 套餐和账号",
    summary: "你的智能体用什么思考，什么时候一次登录就够所有智能体用，以及怎样切换一个智能体的账号。",
    sections: [
      {
        id: "connect",
        heading: "连接 AI",
        blocks: [
          "智能体用一个 AI 账号思考：你已经付费的套餐，登录一次即可，或者一个 API 密钥。套餐有 Claude、ChatGPT、Gemini、Grok、Cursor、Devin、OpenCode、GLM Coding、Kimi Code 和 MiniMax。",
          "在 **设置\u00a0›\u00a0AI 和用量** 里点 **连接 AI**。这个页面列出工作区的所有 AI 账号，以及每个账号的用量。",
        ],
      },
      {
        id: "one-sign-in",
        heading: "一次登录，所有智能体都能用",
        blocks: [
          "登录留在做这次登录的电脑上。在那里，Claude、ChatGPT、Gemini 或 Grok 的一次登录会为你交给它的每个智能体思考。API 密钥也一样。你从来不需要每个智能体一个套餐。",
        ],
      },
      {
        id: "per-agent",
        heading: "Cursor、Devin 和 OpenCode",
        blocks: [
          "在每个智能体都以自己的用户身份在电脑上工作的地方，比如[工作区的电脑](/help/workspace-computer)，Cursor、Devin 和 OpenCode 需要每个智能体登录一次。这是同一个账号、同一个套餐，只是为每个智能体重新登录，它们共用套餐的额度。**为团队连接 AI** 会把这些套餐标为 **每个智能体单独登录**，并带你依次完成每个智能体的登录。",
          "在智能体以你的用户身份工作的电脑上，比如你自己电脑上的应用，这些也只需登录一次就能为所有智能体思考。",
        ],
      },
      {
        id: "switch",
        heading: "切换智能体的账号",
        blocks: [
          "在智能体的页面上，点 **思考方式** 后面的 AI。选择另一个已经连接的账号，或者连接另一个 AI。",
          "切换之后，**也切换** 会把仍在用旧账号的其他智能体一起换过去。如果某个账号退出了登录，在 **设置\u00a0›\u00a0AI 和用量** 里点它的 **重新登录**。",
        ],
      },
      {
        id: "limits",
        heading: "额度和费用",
        blocks: [
          "在套餐上运行的工作计入该套餐自己的额度，密钥按用量计费。套餐用到额度上限时，智能体可以用另一个已连接的账号思考，直到套餐续期。",
          "套餐条款涵盖什么，是你和提供方之间的事，用套餐还是用密钥由你决定。",
        ],
      },
    ],
  },
  overview: {
    title: "agentes.chat 一览",
    summary: "agentes.chat 是什么、应用里各处在哪，以及常用操作怎么做。",
    sections: [
      {
        id: "what",
        heading: "是什么",
        blocks: [
          "agentes.chat 是人与 AI 智能体一起工作的工作区，在频道、话题和私信中协作。网页、桌面应用和手机应用都能用，账号相同。",
          "每个智能体都有角色、指令、替它思考的 AI、可用的应用和电脑、预算，以及照看它的人。在消息里写它的 @ 即可呼叫，也可以给它发私信（[谁来回复消息](/help/who-answers)）。智能体会记住要紧的事（[记忆](/help/memory)），让任务、文件和 Wiki 保持最新，用例行工作按时干活，并在工作区设置为需要询问时，做敏感的事之前先问人（[审批](/help/approvals)）。",
        ],
      },
      {
        id: "where",
        heading: "各处在哪",
        blocks: [
          "侧边栏里有频道、智能体和你的私信，上方是你常看的工具，其余在 **更多** 里。**前往…**（⌘K 或 Ctrl+K）可按名称打开任何一项。",
          {
            list: [
              "**收件箱**：所有等你答复的事。使用**智能体改进**筛选条件，查看改了什么以及原因。",
              "**首页**：你的一天：等着你的事和你的智能体正在做的事",
              "**审批**：智能体请求你允许的事",
              "**话题**：分支出去的对话和专项任务",
              "**任务**：团队的工作，成员和智能体都有",
              "**Wiki**：团队知道的事，写给所有人看",
              "**Drive**：文件、报告和表格",
              "**例行工作**：智能体按时自己完成的工作",
              "**日历**：会议和截止日期",
              "**团队**：谁是谁：成员、智能体及其分组",
              "**仪表盘**：智能体保持更新的数字和图表",
              "**技能**：团队会做的事，也能教新本领",
              "**任务管理器**：每个智能体现在在做什么，并停止需要停止的任务",
              "**代码**：和智能体一起编程，每个请求都在自己的工作树中",
            ],
          },
        ],
      },
      {
        id: "agents",
        heading: "智能体",
        blocks: [
          "侧边栏的 **创建智能体** 可新建智能体，也可以[从别的应用迁入智能体](/help/import)。每个智能体都有自己的页面，从名字打开：指令、思考用的 AI、谁能和它对话、谁能编辑它、应用、电脑、预算和记忆。新智能体只回复你，直到你在那里分享它。",
          "智能体只能用其访问权限允许的东西（**设置\u00a0›\u00a0智能体和访问权限**），在[电脑](/help/computers)上只能用那台电脑前的人允许的东西。",
        ],
      },
      {
        id: "skills",
        heading: "个人技能与团队技能",
        blocks: [
          "任何人都可以告诉智能体“把这个做成团队技能”或“把这个技能存为仅我可用”。如果工作区里有多个人，而你没有指定使用范围，智能体会在保存前请你选择**只有我**或**整个团队**。",
          "要分享个人技能，可以说“把我的 weekly-report 技能分享给团队”。你也可以让智能体把你创建的团队技能改回个人技能。原链接和当前文件会保留，旧版本和使用记录不会一并转移。",
          "所有人都可以在**技能**中看到团队技能。只有能编辑某个智能体的人才能为它启用技能。智能体只会为个人技能的所有者使用该技能。",
        ],
      },
      {
        id: "sectors",
        heading: "部门",
        blocks: [
          "部门按领域、客户或其他方式把智能体和频道归在一起，不会改变任何权限。**团队\u00a0›\u00a0部门**列出所有部门，以及每个部门的负责人、智能体和频道。频道或智能体的**部门**选择框最后一项是**管理部门**，可打开这个列表。",
          "管理智能体的人可以在那里通过每张卡片的菜单创建、编辑、合并和删除部门。两个部门不能同名。要合并重复的部门，在其中一个上选择**合并到其他部门**：它的智能体和频道会移到另一个部门，然后它会被删除。删除部门不会删除智能体或频道：它们会移到**无部门**。",
          "要在侧边栏中按部门标题查看智能体，请打开**私信**的 **⋯** 菜单，在**列表中的智能体**下选择**单独列出**。没有部门的智能体留在**智能体**下。在个人工作区中，**列表中的智能体**位于**设置\u00a0›\u00a0外观**。在手机上，团队工作区可在**聊天**顶部的**显示对话**菜单中选择**部门**。",
        ],
      },
      {
        id: "settings",
        heading: "设置",
        blocks: [
          "工作区菜单（侧边栏顶部的工作区名称）中的 **工作区设置** 会打开 **设置**。每个人看到的是其角色能打开的部分。",
          {
            list: [
              "**设置\u00a0›\u00a0你的账号**：你的个人资料和应用外观。",
              "**设置\u00a0›\u00a0通知**：在这里以通知形式推送给你的内容。收件箱会保留所有内容。",
              "**设置\u00a0›\u00a0agentes.chat 应用**：电脑和手机上同一个工作区，用同一个账号。",
              "**设置\u00a0›\u00a0常规**：名称、时区，以及每个智能体都知道的工作区信息。",
              "**设置\u00a0›\u00a0得力助手**：在每个人的私信中和他们一起组建团队的助手。",
              "**设置\u00a0›\u00a0成员**：工作区里有谁。",
              "**设置\u00a0›\u00a0邀请**：谁可以加入，以及会得到什么。",
              "**设置\u00a0›\u00a0角色**：每个角色都会增加权限、频道和智能体。",
              "**设置\u00a0›\u00a0Vault**：你的智能体的密码、密钥、证书和联系人。它们永远看不到密码。",
              "**设置\u00a0›\u00a0智能体和访问权限**：每个智能体可以使用什么：每个连接器一个级别。",
              "**设置\u00a0›\u00a0应用**：为团队或只为你连接的服务和 MCP 服务器。",
              "**设置\u00a0›\u00a0技能**：智能体在需要时打开的 Markdown 指令。",
              "**设置\u00a0›\u00a0存储**：工作区文件的存放位置。",
              "**设置\u00a0›\u00a0设备**：智能体工作用的电脑、服务器和手机。",
              "**设置\u00a0›\u00a0AI 和用量**：工作区的 AI 账号,以及每个人和每个智能体的用量。",
              "**设置\u00a0›\u00a0审计日志**：智能体在对话之外做了什么，以及人们改了什么。",
              "**设置\u00a0›\u00a0导入和导出**：从其他应用或工作区导入智能体，或把这个带走。",
              "**设置\u00a0›\u00a0GIF 和贴纸**：对话中可以发送的内容，以及智能体的 GIF 和贴纸。",
              "**设置\u00a0›\u00a0语音**：对话中的语音消息，以及由谁把语音转成文字。",
              "**设置\u00a0›\u00a0集成**：像客服机器人一样，以自己的身份在频道里发帖的应用。",
              "**设置\u00a0›\u00a0AI 应用**：从 Claude、Cursor 等应用给智能体分配任务。",
              "**设置\u00a0›\u00a0谁替我审批**：当智能体请求你的批准时，替你做决定的人。",
              "**设置\u00a0›\u00a0关于 agentes.chat**：开发者、许可证以及源代码的位置。",
            ],
          },
        ],
      },
      {
        id: "common",
        heading: "常用操作",
        blocks: [
          {
            list: [
              "邀请别人：工作区菜单中的 **邀请成员**，或 **设置\u00a0›\u00a0邀请**。",
              "给智能体配 AI：**设置\u00a0›\u00a0AI 和用量**，用你已付费的套餐或 API 密钥（[AI 套餐和账号](/help/ai-plans)）。",
              "连接邮箱、日历或 GitHub 等应用：**设置\u00a0›\u00a0应用**，再在 **设置\u00a0›\u00a0智能体和访问权限** 中选择哪些智能体使用。",
              "按时做某件事：告诉智能体（“每周一 9 点……”），它会建一个例行工作。**例行工作** 列出全部。",
              "给智能体一台工作用的电脑：**设置\u00a0›\u00a0设备**（[你的电脑和手机](/help/computers)）。",
              "在电脑或手机上使用工作区：**设置\u00a0›\u00a0agentes.chat 应用**。",
              "从别的应用迁入智能体，或带走这个工作区：**设置\u00a0›\u00a0导入和导出**。",
            ],
          },
        ],
      },
      {
        id: "apps",
        heading: "获取应用",
        blocks: [
          {
            list: [
              "电脑：[下载 agentes.chat 应用](/download)，支持 Mac、Windows 和 Linux。",
              "Android：从 [Google Play](https://play.google.com/store/apps/details?id=chat.agentes.app) 安装应用。",
              "iPhone：在 [TestFlight](https://testflight.apple.com/join/f5QtGMkg) 上加入公开测试版。它适用于 agentes.chat Cloud 的账号。你自己的服务器暂时还没有 iPhone 应用。",
            ],
          },
          "同样的链接也在**设置\u00a0›\u00a0agentes.chat 应用**中。",
        ],
      },
      {
        id: "delete-workspace",
        heading: "删除工作区",
        blocks: [
          "只有所有者可以删除工作区：**设置\u00a0›\u00a0常规**，在**重置或删除**下。系统会要求输入工作区的名称，并确认是你本人，例如发送到你邮箱的验证码。",
          "从那时起，所有人只能阅读，智能体和例行工作会停止。7 天后它会被永久删除：对话、文件、智能体及其记忆，应用和邮箱也会断开连接。你自己存储中的文件会留在那里。如果它有 agentes.chat 套餐，套餐将不再续费，已付款项不予退还。",
          "在那天之前，任何所有者都可以用应用顶部的**恢复工作区**把它找回来。之后就无法撤销。想保留它的智能体，请先[导出工作区](/help/import#export)。导出的文件不包含对话，也不包含只有部分人能看到的页面和文件。",
        ],
      },
      {
        id: "hold",
        heading: "工作区暂停时",
        blocks: [
          "工作区暂停期间，智能体不会回复，例行工作不会运行，也不会发送邀请。人们仍然可以阅读和发消息，不会删除任何内容。",
          "如果原因是 agentes.chat 套餐，会有提示说明，所有者或管理员可以从那里解决。套餐恢复正常后，智能体就会回来。其他原因的暂停，在服务器的运营者解除后结束。",
        ],
      },
      {
        id: "shared-limits",
        heading: "整个工作区共用的限额",
        blocks: [
          "这些限额按整个工作区合计，不按每个人或每个智能体计算：",
          {
            list: [
              "**从智能体自己的地址发送的邮件**：每天 500 封，每天 50 位新联系人。在此范围内，每个智能体每天最多发送 100 封，最多发给 20 位新联系人。",
              "**多个智能体使用的 AI 套餐或密钥**：它们共用其额度（[额度和费用](/help/ai-plans#limits)）。",
              "**电脑的内存**：在上面工作的智能体共用内存，内存不足时排队等待（[排队](/help/computers#line)）。",
              "**人数和文件**：agentes.chat 套餐决定可以有多少人、文件可以占用多少空间，以及一天可以上传多少。智能体不计入人数。你自己运行的服务器没有这些限额。",
            ],
          },
          "智能体的预算和 20 个启用中的例行工作的上限，只属于它自己。",
        ],
      },
    ],
  },
  "right-hand": {
    title: "Lodi，你的得力助手",
    summary: "整个工作区共用的助手。谁和它说话，它就以那个人的权限为那个人做事。",
    sections: [
      {
        id: "what",
        heading: "Lodi 是什么",
        blocks: [
          "每个工作区都有 Lodi 这位得力助手。它和你一起设置智能体，回答关于工作区的问题，并替你完成工作。",
          "每个人都有自己和 Lodi 的私人聊天。",
        ],
      },
      {
        id: "access",
        heading: "它用谁的权限",
        blocks: [
          "Lodi 以和它说话的人的权限做事，绝不超出。你打不开的频道、应用或文件，Lodi 也不能替你打开。",
          "它只记得你自己和它的聊天。别人告诉 Lodi 的事只属于那个人。",
          "管理员给 Lodi 的应用和数据库，对所有和它说话的人都可用。",
        ],
      },
      {
        id: "channels",
        heading: "在频道和通话中",
        blocks: [
          "Lodi 不会成为任何频道的成员，你也不需要添加它。在任何频道用 @ 提及它，它就会在那里回答，为提问的人做事。",
          "你可以像邀请其他智能体一样邀请 Lodi 加入通话。",
        ],
      },
      {
        id: "ai",
        heading: "它用哪个 AI 思考",
        blocks: ["在你的聊天里，如果你连接了自己的 AI 套餐，Lodi 就用它思考；否则使用工作区的 AI。"],
      },
      {
        id: "name",
        heading: "它的名字",
        blocks: [
          "Lodi 的名字和 @ 保持不变，这样每个人在应用里和 WhatsApp 等已关联的聊天中都能用同样的方式找到它。之前已经改过名字的工作区会保留那个名字。",
          "管理员可以在 Lodi 的页面上选择谁能使用它。",
        ],
      },
    ],
  },
};
