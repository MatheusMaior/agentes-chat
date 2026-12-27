/**
 * Keys and tokens pasted into a message: everyone in the chat reads it, agents included, so the composer asks
 * before sending one, and a message from an outside chat has its key taken out before anyone reads it. Shapes only, checked on this device: AI providers' keys (`sk-ant-…`, `sk-proj-…`, the other
 * `sk-…` keys with 20+ characters after `sk-`, Google's `AIza…`), a few other services' secrets whose prefixes
 * ordinary words never have (GitHub, GitLab, Slack, Stripe live keys, AWS access key ids, npm, Hugging Face, SendGrid,
 * Shopify, a Telegram bot's token), and a database's address with its password in it.
 */
const KEY_SHAPES = new RegExp(
  `(^|[^\\w-])(${[
    /sk-[\w-]{20,}/,
    /AIza[\w-]{35}/,
    /gh[pousr]_[A-Za-z0-9]{36}/,
    /github_pat_\w{22,}/,
    /glpat-[\w-]{20,}/,
    /xox[baprs]-[\w-]{10,}/,
    /[rs]k_live_[A-Za-z0-9]{24,}/,
    /AKIA[0-9A-Z]{16}/,
    /npm_[A-Za-z0-9]{36}/,
    /hf_[A-Za-z0-9]{34}/,
    /SG\.[\w-]{22}\.[\w-]{43}/,
    /shp(?:at|ca|pa|ss)_[a-f0-9]{32}/,
    /\d{8,10}:AA[\w-]{33}/,
    /(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?):\/\/[^\s:@/]*:[^\s:@/<>{}$*[\]]{8,}@[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:\/[\w.?=&%+~-]*[\w=])?/,
  ]
    .map((shape) => shape.source)
    .join("|")})(?![\\w-])`,
  "g",
);
const DATABASE_URL = /^[a-z+]+:\/\/[^:]*:([^@]+)@([^:/?]+)/;

/**
 * A key is random: for `sk-`, one run of 16+ characters with a digit in it, which a hyphenated word (`sk-learn-…`)
 * lacks; in a database's address, a digit in the password (`user:password@` is what docs write) of a server that is
 * not this machine or a made-up one; past the other prefixes, a digit anywhere.
 */
const random = (token: string) => {
  const [, password, host] = DATABASE_URL.exec(token) ?? [];
  if (password && host) return /\d/.test(password) && !/^127\.|(^|\.)example\.(com|org|net)$/.test(host);
  return (
    token.startsWith("AIza") ||
    (token.startsWith("sk-") ? token.split("-").some((part) => part.length >= 16 && /\d/.test(part)) : /\d/.test(token))
  );
};

/**
 * The Vault name offered for each shape, and whether an AI provider takes it. The AI names stay off the prefixes the
 * Vault reserves (`isReservedKeyName`: `ANTHROPIC_…`, `OPENAI_…`, `GEMINI_…` steer where an AI tool's requests go).
 */
const KINDS: [RegExp, string, boolean][] = [
  [/^sk-ant-/, "MY_ANTHROPIC_API_KEY", true],
  [/^sk-or-/, "OPENROUTER_API_KEY", true],
  [/^sk-(?:proj|svcacct|admin)-|^sk-[A-Za-z0-9]{48}$/, "MY_OPENAI_API_KEY", true],
  [/^sk-/, "", true],
  [/^AIza/, "MY_GEMINI_API_KEY", true],
  [/^gh|^github_pat_/, "GITHUB_TOKEN", false],
  [/^xox/, "SLACK_TOKEN", false],
  [/^sk_live_/, "STRIPE_SECRET_KEY", false],
  [/^rk_live_/, "STRIPE_RESTRICTED_KEY", false],
  [/^AKIA/, "AWS_ACCESS_KEY_ID", false],
  [/^glpat-/, "GITLAB_TOKEN", false],
  [/^npm_/, "NPM_TOKEN", false],
  [/^hf_/, "HF_TOKEN", false],
  [/^SG\./, "SENDGRID_API_KEY", false],
  [/^shp/, "SHOPIFY_ACCESS_TOKEN", false],
  [/^\d+:AA/, "TELEGRAM_BOT_TOKEN", false],
  [/^[a-z+]+:\/\//, "DATABASE_URL", false],
];

export interface FoundKey {
  key: string;
  /** An AI provider's key shape: it can also become the workspace's AI key. */
  ai: boolean;
  /** The Vault name to offer, or "" when the shape says nothing about whose it is. */
  name: string;
}

/** Every key-shaped token in `text`, in its order. */
export function apiKeysIn(text: string): FoundKey[] {
  return [...text.matchAll(KEY_SHAPES)].flatMap(([, , key]) => {
    if (!key || !random(key)) return [];
    const kind = KINDS.find(([shape]) => shape.test(key));
    return [{ key, ai: kind?.[2] ?? false, name: kind?.[1] ?? "" }];
  });
}

/** `text` as it is, with each key-shaped token put as `mark`. */
export const maskApiKeys = (text: string, mark: string) =>
  text.replace(KEY_SHAPES, (all, before: string, token: string) => (random(token) ? `${before}${mark}` : all));

/** The first key-shaped token in `text`, or null. */
export const looksLikeApiKey = (text: string): FoundKey | null => apiKeysIn(text)[0] ?? null;

/** `text` with its key-shaped tokens taken out ("Tirar do texto"), or each put as `mark`. */
export const withoutApiKeys = (text: string, mark = "") =>
  maskApiKeys(text, mark)
    .replace(/[ \t]{2,}/g, " ")
    .trim();
