/**
 * The plugins the connector store installs on one agent (ADR 0280): each a recipe of data. A recipe names the program
 * (a pinned release, checked by its SHA-256), what the flow asks a person for (`steps`, `fields`), where the program
 * keeps its session and keys (`private`, refused to every read the agent makes), what the store warns about
 * (`notice`) and what the agent is told about it (`teach`). Commands that act outside (send, post, publish) ask a person
 * first through the command policy (`command-policy.ts`, `PLUGIN_ASK_RULES`). Telegram's recipe has no program: the
 * server talks to the bot (ADR 0170).
 */

export const PLUGIN_IDS = ["whatsapp", "x-api", "telegram", "app-store-connect", "google-play", "heygen"] as const;
export type PluginId = (typeof PLUGIN_IDS)[number];
export const isPluginId = (v: unknown): v is PluginId => PLUGIN_IDS.some((id) => id === v);

/** Service names for the agent's prompt and searches, including the name people use for X. */
export const PLUGIN_NAMES: Record<PluginId, string> = {
  whatsapp: "WhatsApp",
  "x-api": "X API (Twitter)",
  telegram: "Telegram",
  "app-store-connect": "App Store Connect",
  "google-play": "Google Play",
  heygen: "HeyGen",
};

/** The computers a program has a build for, as `uname -s`-`uname -m` reads them (normalized). */
export const PLUGIN_PLATFORMS = ["linux-x86_64", "linux-aarch64", "darwin-x86_64", "darwin-arm64"] as const;
export type PluginPlatform = (typeof PLUGIN_PLATFORMS)[number];

export interface PluginBuild {
  url: string;
  sha256: string;
  /** `tar.gz`: the program is the archive's file named after it. `bin`: the download is the program. */
  archive: "tar.gz" | "bin";
}

export interface PluginProgram {
  /** Its command, as the agent types it: also its file in `~/.local/share/agentes-plugins/bin`. */
  name: string;
  version: string;
  /** Where it comes from, for people and the ADR. */
  source: string;
  license: string;
  builds: Record<PluginPlatform, PluginBuild>;
}

/**
 * A step of the flow. The server does `program` (install), `configure` (gives the program its keys) and `check`;
 * a person does `keys` and `file` (a form), `token` (Telegram's), `scan` (a code to scan or type on the phone),
 * `signIn` (the service's own sign-in page), `device` (a code to type on the service's own page, which the program
 * asked for) and `ask` (something to do in the service, checked until it works).
 */
export type PluginStep =
  | "keys"
  | "file"
  | "token"
  | "program"
  | "configure"
  | "scan"
  | "signIn"
  | "device"
  | "ask"
  | "check";

/** What a person fills in at `keys`, `file` or `token`. */
export interface PluginField {
  /** Its name in requests and in the apps' copy (`plugins.field.<plugin>.<id>`). */
  id: string;
  /** `text`: an id, shown back; `secret`: a key, never shown again; `file`: a key file, its content kept as a key. */
  kind: "text" | "secret" | "file";
  /** The Vault variable it is kept under, before the agent's handle (`ASC_KEY_ID` → `ASC_KEY_ID_NICO`). */
  key: string;
  /** What its value must look like (trimmed); a file's text is checked by `fileLooks`. */
  pattern?: RegExp;
  /** `file`: the extensions the picker offers, and the most it may weigh (the Vault keeps a key up to 16 KB). */
  accept?: string;
  maxBytes?: number;
}

export interface PluginRecipe {
  id: PluginId;
  /** The store's category it sits in. */
  category: "messaging" | "social" | "appStores" | "marketing";
  /** Its mark in the apps: `/connectors/<brand>.svg`, drawn in `brandColor` (the ink when null). */
  brand: string;
  brandColor: string | null;
  program: PluginProgram | null;
  steps: PluginStep[];
  fields: PluginField[];
  /** What the store says before installing: not the service's own app, or the person's account pays for the use. */
  notice: "unofficial" | "paid" | null;
  /**
   * The variable through which the program asks for a short-lived token (App Store Connect's
   * `ASC_BEARER_TOKEN_COMMAND`), when the person's key stays in the Vault and the server signs each token
   * (`plugins/tokens.ts`); the agent then runs the program through a launcher that sets it (`pluginCommand`).
   */
  serverToken?: { env: string };
  /**
   * A launcher the agent runs instead of the program, under its name in `PLUGIN_RUN`, put there with the program: the
   * variables the program always runs with (`{dir}` is the plugin's own folder) and those it never takes from a
   * command (an address that would send the account's token elsewhere).
   */
  launcher?: { set: Record<string, string>; clear: string[] };
  /** Folders under the agent's home where the program keeps its session and keys: secret to every read. */
  private: string[];
  /** The agent's context while it is ready (ADR 0017): how to use it, in the model's language; `{cmd}` is its program's path. */
  teach: string;
}

const GH = "https://github.com";

const WACLI: PluginProgram = {
  name: "wacli",
  version: "0.28.0",
  source: `${GH}/openclaw/wacli`,
  license: "MIT",
  builds: {
    "linux-x86_64": {
      url: `${GH}/openclaw/wacli/releases/download/v0.28.0/wacli_0.28.0_linux_amd64.tar.gz`,
      sha256: "cda688e7381c047c7cb2d4ad1dcedb8f52c91ad3086ea8a5f3a7a2ba77f01e1d",
      archive: "tar.gz",
    },
    "linux-aarch64": {
      url: `${GH}/openclaw/wacli/releases/download/v0.28.0/wacli_0.28.0_linux_arm64.tar.gz`,
      sha256: "3cd1781b70980b78e0f1086b11fed28db6193311870ccf1118520a6d87ee1521",
      archive: "tar.gz",
    },
    "darwin-x86_64": {
      url: `${GH}/openclaw/wacli/releases/download/v0.28.0/wacli_0.28.0_darwin_amd64.tar.gz`,
      sha256: "0baa5e997cf5beb301379ec4423eacdfa9a70d383d4bc76ffb06301028cef60a",
      archive: "tar.gz",
    },
    "darwin-arm64": {
      url: `${GH}/openclaw/wacli/releases/download/v0.28.0/wacli_0.28.0_darwin_arm64.tar.gz`,
      sha256: "98ecb5ac8dfd7c12cc62d4ced25e15f43feac60df3b4e654646bd23b94eadec3",
      archive: "tar.gz",
    },
  },
};

const XURL: PluginProgram = {
  name: "xurl",
  version: "1.3.4",
  source: `${GH}/xdevplatform/xurl`,
  license: "MIT",
  builds: {
    "linux-x86_64": {
      url: `${GH}/xdevplatform/xurl/releases/download/v1.3.4/xurl_Linux_x86_64.tar.gz`,
      sha256: "930b93e49d46664b8720fbdab3d16705641ba8c0c232b2f72b739ce635f57e43",
      archive: "tar.gz",
    },
    "linux-aarch64": {
      url: `${GH}/xdevplatform/xurl/releases/download/v1.3.4/xurl_Linux_arm64.tar.gz`,
      sha256: "6b17519a6d7ba012c177b5091df960acbf59bf14b102b0558aa6d9f65eb66afe",
      archive: "tar.gz",
    },
    "darwin-x86_64": {
      url: `${GH}/xdevplatform/xurl/releases/download/v1.3.4/xurl_Darwin_x86_64.tar.gz`,
      sha256: "b719a154e42e03f8f0955b72920de76d98cfad5ab5b923819d7d1b16692bf7cf",
      archive: "tar.gz",
    },
    "darwin-arm64": {
      url: `${GH}/xdevplatform/xurl/releases/download/v1.3.4/xurl_Darwin_arm64.tar.gz`,
      sha256: "7097f8b124fa0e82a56610b678f19f73f0f383f43bea7c8dc91b90ac13895181",
      archive: "tar.gz",
    },
  },
};

const ASC: PluginProgram = {
  name: "asc",
  version: "7.16.0",
  source: `${GH}/rorkai/App-Store-Connect-CLI`,
  license: "MIT",
  builds: {
    "linux-x86_64": {
      url: `${GH}/rorkai/App-Store-Connect-CLI/releases/download/7.16.0/asc_7.16.0_linux_amd64`,
      sha256: "04210ef539865c3eac0a2e48019b0654f4a78a251847b87ef3bc88d62bc4dace",
      archive: "bin",
    },
    "linux-aarch64": {
      url: `${GH}/rorkai/App-Store-Connect-CLI/releases/download/7.16.0/asc_7.16.0_linux_arm64`,
      sha256: "257cb2235f48b8f6a5e2ceb219e6510aabc07095dffcab0832aecff1e5bcc305",
      archive: "bin",
    },
    "darwin-x86_64": {
      url: `${GH}/rorkai/App-Store-Connect-CLI/releases/download/7.16.0/asc_7.16.0_macOS_amd64`,
      sha256: "26514b5db3fb0194f5798de8f1d6da899fa1d74c2bc65f36d4cd82e7117b86b0",
      archive: "bin",
    },
    "darwin-arm64": {
      url: `${GH}/rorkai/App-Store-Connect-CLI/releases/download/7.16.0/asc_7.16.0_macOS_arm64`,
      sha256: "04e9de1cedb3f9fd848124264f7ee3cf3f1bfcdc001c9bbf987e5476d09da23c",
      archive: "bin",
    },
  },
};

const GPLAY: PluginProgram = {
  name: "gplay",
  version: "1.1.0",
  source: `${GH}/tamtom/play-console-cli`,
  license: "MIT",
  builds: {
    "linux-x86_64": {
      url: `${GH}/tamtom/play-console-cli/releases/download/v1.1.0/gplay-linux-amd64`,
      sha256: "717138f0de3bc66fad169b5174c2349dcc40fcca998c5476cf2dea0a502d8138",
      archive: "bin",
    },
    "linux-aarch64": {
      url: `${GH}/tamtom/play-console-cli/releases/download/v1.1.0/gplay-linux-arm64`,
      sha256: "8851951e570bf2090aae05d4d2d669eb1b757272e931667d52cd0225ee47ea14",
      archive: "bin",
    },
    "darwin-x86_64": {
      url: `${GH}/tamtom/play-console-cli/releases/download/v1.1.0/gplay-darwin-amd64`,
      sha256: "4b9c932e2e0068f25bba78e6cb4b8cae904289a67b579517918be61106ebe7cb",
      archive: "bin",
    },
    "darwin-arm64": {
      url: `${GH}/tamtom/play-console-cli/releases/download/v1.1.0/gplay-darwin-arm64`,
      sha256: "9179d211679f739e17e894800b09b3b543854a779d7c5c858f85bf11674fc084",
      archive: "bin",
    },
  },
};

const HEYGEN: PluginProgram = {
  name: "heygen",
  version: "0.13.0",
  source: `${GH}/heygen-com/heygen-cli`,
  license: "Apache-2.0",
  builds: {
    "linux-x86_64": {
      url: `${GH}/heygen-com/heygen-cli/releases/download/v0.13.0/heygen_v0.13.0_linux_amd64.tar.gz`,
      sha256: "38b8e74f514dca2633f5c45cc180e42483a6105216d7abbe4cdf3e15a76b1016",
      archive: "tar.gz",
    },
    "linux-aarch64": {
      url: `${GH}/heygen-com/heygen-cli/releases/download/v0.13.0/heygen_v0.13.0_linux_arm64.tar.gz`,
      sha256: "9388d9ea28e1257935ae472a5914e16502145f84c1a70776b223af76bd5e5799",
      archive: "tar.gz",
    },
    "darwin-x86_64": {
      url: `${GH}/heygen-com/heygen-cli/releases/download/v0.13.0/heygen_v0.13.0_darwin_amd64.tar.gz`,
      sha256: "3fd1f2c0fd49fd04d496d0ae149cbdd8c7d0996aafb75e6918a7f33d84ba718d",
      archive: "tar.gz",
    },
    "darwin-arm64": {
      url: `${GH}/heygen-com/heygen-cli/releases/download/v0.13.0/heygen_v0.13.0_darwin_arm64.tar.gz`,
      sha256: "8b5d068f1edbda62c2d0e3ab0ae69ae516d17fe6c5e1e5c02022db13f9cb756c",
      archive: "tar.gz",
    },
  },
};

/**
 * The variables that would point heygen at another address or another sign-in, and so send the account's token there,
 * or swap the account for a key's: cleared by its launcher, refused in a command (`command-policy.ts`).
 */
export const HEYGEN_CLEARED = [
  "HEYGEN_API_KEY",
  "HEYGEN_API_BASE",
  "HEYGEN_ALLOW_HTTP",
  "HEYGEN_OAUTH_CLIENT_ID",
  "HEYGEN_OAUTH_TOKEN_URL",
  "HEYGEN_OAUTH_DEVICE_URL",
  "HEYGEN_OAUTH_REVOKE_URL",
  "HEYGEN_OAUTH_RESOURCE",
] as const;

/** What HeyGen registered the program's sign-in for, which its launcher names in place of the API's address. */
export const HEYGEN_SIGN_IN_RESOURCE = "https://api2.heygen.com";

/** The folder each plugin keeps its own files in, under the agent's home (`~/.agentes-plugins/<id>`). */
export const PLUGIN_HOME = ".agentes-plugins";
export const pluginDir = (id: PluginId) => `${PLUGIN_HOME}/${id}`;

/** An App Store Connect API key's issuer (a UUID) and key ids (10 characters). */
const ISSUER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ASC_KEY_ID = /^[A-Z0-9]{10}$/;
/** An X app's OAuth 2.0 client id and secret, as X's console shows them. */
const X_CLIENT_ID = /^[A-Za-z0-9_-]{10,100}$/;
const X_CLIENT_SECRET = /^[A-Za-z0-9_-]{20,200}$/;
/** A bot token from @BotFather: `<bot id>:<35 characters>`. */
export const TELEGRAM_TOKEN = /^\d{5,16}:[A-Za-z0-9_-]{30,60}$/;

export const PLUGIN_RECIPES: Record<PluginId, PluginRecipe> = {
  whatsapp: {
    id: "whatsapp",
    category: "messaging",
    brand: "whatsapp",
    brandColor: "#25D366",
    program: WACLI,
    steps: ["program", "scan", "check"],
    fields: [],
    notice: "unofficial",
    private: [".local/state/wacli", ".wacli", pluginDir("whatsapp")],
    teach: [
      "WhatsApp, through `wacli` (run it as `{cmd}`; below it's written `wacli`), signed in as a linked device of the person's phone. Its messages are mirrored on your computer, so reads work offline.",
      "- Fresh messages: `wacli sync --once --presence-mode quiet --idle-exit 20s` first (a running `wacli sync --follow` already keeps them; then skip it).",
      '- Read: `wacli --json chats list --limit 20`, `wacli --json messages list --chat <name or number> --limit 30`, `wacli --json messages search "<words>"`, `wacli --json contacts search <name>`.',
      '- Send: `wacli send text --to <number, contact or group> --message "<text>"`, `wacli send file --to <…> --file <path>`. Sending always asks a person first: write the message as it will go.',
      "- It is not WhatsApp's official app: never send many messages in a row, never message people who didn't write first unless the person asked for that one message.",
    ].join("\n"),
  },
  "x-api": {
    id: "x-api",
    category: "social",
    brand: "x",
    brandColor: null,
    program: XURL,
    steps: ["keys", "program", "configure", "signIn", "check"],
    fields: [
      { id: "clientId", kind: "text", key: "XURL_CLIENT_ID", pattern: X_CLIENT_ID },
      { id: "clientSecret", kind: "secret", key: "XURL_CLIENT_SECRET", pattern: X_CLIENT_SECRET },
    ],
    notice: "paid",
    private: [".xurl", pluginDir("x-api")],
    teach: [
      "The X API, through `xurl` (run it as `{cmd}`; below it's written `xurl`), signed in to the person's account with their team's own X app. Every request is paid from that app's X credits: read what you need, no more.",
      "- Use this program when asked for the X or Twitter plugin. Check that the requested feed is available. If it isn't, explain that limit and ask before spending credits on a different feed. Never ask for session cookies.",
      '- Read: `xurl /2/users/me`, `xurl "/2/tweets/search/recent?query=<words>&max_results=10"`, `xurl "/2/users/<id>/mentions?max_results=10"`, `xurl "/2/users/by/username/<handle>"`.',
      '- Write: `xurl -X POST /2/tweets -d \'{"text":"…"}\'` (a reply adds `"reply":{"in_reply_to_tweet_id":"…"}`), `xurl -X DELETE /2/tweets/<id>`, `xurl media upload <file>`. Every write asks a person first.',
      "- X only lets an app reply where the post's author mentioned the account, and never allows automated likes or unsolicited mentions.",
    ].join("\n"),
  },
  telegram: {
    id: "telegram",
    category: "messaging",
    brand: "telegram",
    brandColor: "#26A5E4",
    program: null,
    steps: ["token", "check"],
    fields: [{ id: "token", kind: "secret", key: "TELEGRAM_BOT_TOKEN", pattern: TELEGRAM_TOKEN }],
    notice: null,
    private: [],
    teach: [
      "Telegram, through your own bot (the Telegram tools `telegram_*`): people write to the bot and you answer as it.",
      "- A bot can't start a conversation: it answers people who wrote to it, and in groups only what it was told to see.",
    ].join("\n"),
  },
  "app-store-connect": {
    id: "app-store-connect",
    category: "appStores",
    brand: "appstore",
    brandColor: "#0D96F6",
    program: ASC,
    steps: ["keys", "program", "configure", "check"],
    serverToken: { env: "ASC_BEARER_TOKEN_COMMAND" },
    fields: [
      { id: "issuerId", kind: "text", key: "ASC_ISSUER_ID", pattern: ISSUER_ID },
      { id: "keyId", kind: "text", key: "ASC_KEY_ID", pattern: ASC_KEY_ID },
      { id: "privateKey", kind: "file", key: "ASC_PRIVATE_KEY", accept: ".p8", maxBytes: 4096 },
    ],
    notice: null,
    private: [".asc", pluginDir("app-store-connect")],
    teach: [
      "App Store Connect, through `asc` (run it as `{cmd}`; below it's written `asc`), with the team's API key, which stays on the agentes server: `asc` fetches a short-lived token by itself, so never run `asc auth login` or look for a key file. Notarization needs the key itself and isn't available. Add `--output json` to read results.",
      "- Read: `asc apps list`, `asc builds list --app <id>`, `asc testflight beta-groups list --app <id>`, `asc reviews list --app <id>`, `asc versions list --app <id>`.",
      "- Writes that change the store (submitting for review, releasing, answering a review, editing a version) ask a person first: `asc` marks them with `--confirm` or `--submit`; prefer `--dry-run` to show what would change.",
    ].join("\n"),
  },
  "google-play": {
    id: "google-play",
    category: "appStores",
    brand: "googleplay",
    brandColor: "#01875F",
    program: GPLAY,
    steps: ["file", "program", "configure", "ask", "check"],
    fields: [{ id: "serviceAccount", kind: "file", key: "GPLAY_SERVICE_ACCOUNT", accept: ".json", maxBytes: 8192 }],
    notice: null,
    private: [".gplay", pluginDir("google-play")],
    teach: [
      "Google Play Console, through `gplay` (run it as `{cmd}`; below it's written `gplay`), with the team's service account. Its output is JSON.",
      "- Read: `gplay apps list`, `gplay tracks list --package <id>`, `gplay reviews list --package <id>`, `gplay vitals crashes --package <id>`.",
      "- Every write (a release to any track, a rollout, a promotion, a review reply, a listing) asks a person first. Run it with `--dry-run` first to show what would change.",
    ].join("\n"),
  },
  heygen: {
    id: "heygen",
    category: "marketing",
    brand: "heygen",
    brandColor: null,
    program: HEYGEN,
    // The person signs in with HeyGen's own device sign-in (`auth login --device`): the code it asks for shows in the
    // app, and they type it on HeyGen's page with their account (`signInStep` in `installs.ts`).
    steps: ["program", "device", "check"],
    fields: [],
    notice: null,
    // Its settings and session in the plugin's folder, never a person's own `~/.heygen`; the build is pinned; no usage
    // reports, which a sign-in ties to the person's account; JSON whatever its settings say, which the check reads.
    // HeyGen registered the program's sign-in for its API at `api2`, but 0.13.0 names the API's own address there and
    // is refused ("Requested resource does not match"): the launcher names the registered one (only that sign-in reads
    // it).
    launcher: {
      set: {
        HEYGEN_CONFIG_DIR: "{dir}/config",
        HEYGEN_NO_UPDATE_CHECK: "1",
        HEYGEN_NO_ANALYTICS: "1",
        HEYGEN_OUTPUT: "json",
        HEYGEN_OAUTH_RESOURCE: HEYGEN_SIGN_IN_RESOURCE,
      },
      clear: [...HEYGEN_CLEARED],
    },
    private: [".heygen", pluginDir("heygen")],
    // Speech without a video is HeyGen's too (`model audio tts create` in the pinned build): taught here, so an agent
    // asked for a narration or a voice uses the account it has instead of proposing another voice service.
    teach: [
      "HeyGen, through `heygen` (run it as `{cmd}`; below it's written `heygen`), signed in to the person's HeyGen account for video and speech. What it makes uses that account's credits: make what was asked, never drafts of your own. Its output is JSON.",
      "- Read: `heygen user me get` (the account and its credits), `heygen avatar list`, `heygen avatar looks list`, `heygen model audio voices list` (the account's own voices; `--type public --language pt` lists HeyGen's), `heygen video-agent styles list`, `heygen template list`, `heygen video list --limit 10`, `heygen video get <video id>` (its `status`, `video_url` and `video_page_url`).",
      '- Make a video: `heygen video-agent create --prompt "<what the video says and shows>" --wait --timeout 8m` (HeyGen\'s agent picks the avatar, voice and scenes; `--avatar-id`, `--voice-id`, `--style-id` and `--orientation` pin them), or `heygen video create -d \'{"type":"avatar","avatar_id":"…","voice_id":"…","script":"…"}\' --wait --timeout 8m` for a given avatar, voice and script. Most videos take 1 to 5 minutes; past the timeout it prints where the video is, and `heygen video get <video id>` follows it.',
      '- Make a voice alone (a narration, a voiceover, any speech without a video): `heygen model audio tts create --voice-id <voice id> --text "<what it says>" --language pt` (the text\'s language) answers with a WAV at `data.audio_url` (`-d \'{"output_format":{"encoding":"mp3"}}\'` makes an MP3); `heygen model audio --help` has the rest (voice clones, speech to speech). For narration, follow the team\'s choice of voice service.',
      "- Every command that makes, changes or deletes something asks a person first.",
      "- Deliver: `heygen video download <video id> --output-path <file>`, or a voice's `audio_url` with `curl -sSL -o <file> \"<audio_url>\"`; then share the file, or a video's `video_page_url`.",
      "- Never sign it in or out yourself (the person does that from the plugin), never run `heygen update`, and never set a `HEYGEN_` variable.",
    ].join("\n"),
  },
};

export const pluginRecipe = (id: PluginId) => PLUGIN_RECIPES[id];

/** A key file's text, as the program reads it: Apple's PEM key, or a Google service account's JSON. */
export function fileLooks(plugin: PluginId, text: string): boolean {
  if (plugin === "app-store-connect")
    return /^-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----\s*$/.test(text.trim());
  if (plugin === "google-play") {
    try {
      const parsed = JSON.parse(text) as { type?: unknown; client_email?: unknown; private_key?: unknown };
      return (
        parsed.type === "service_account" &&
        typeof parsed.client_email === "string" &&
        typeof parsed.private_key === "string"
      );
    } catch {
      return false;
    }
  }
  return false;
}

/** The service account's address a person invites in Play Console (Users and permissions). */
export function serviceAccountEmail(text: string): string | null {
  try {
    const email = (JSON.parse(text) as { client_email?: unknown }).client_email;
    return typeof email === "string" && /^[^\s@]+@[^\s@]+\.iam\.gserviceaccount\.com$/.test(email) ? email : null;
  } catch {
    return null;
  }
}
