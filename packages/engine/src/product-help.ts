import { serverText } from "@agenteschat/i18n";
import { DOCS_SITE, docsUrl } from "@agenteschat/i18n/docs";
import { HELP, HELP_PAGES, type HelpBlock, type HelpDocument, type HelpSlug } from "@agenteschat/i18n/help";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { SETTINGS_MAP, type SettingsMapEntry } from "@agenteschat/i18n/settings-map";
import { placeName } from "./places";
import { lineLocale } from "./requester";
import type { ToolDefinition, ToolSource } from "./tools/types";

type Edition = Exclude<(typeof HELP_PAGES)[HelpSlug], "both">;

/** At most this many help sections, and as many settings, per answer: enough to answer, little enough to stay cheap. */
const MAX_SECTIONS = 3;
/** The `page` that searches the settings map alone. */
const SETTINGS_PAGE = "settings";

// Keep the extension distinct from the very common Portuguese noun "agentes".
const wordsOf = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .match(/\.agentes(?![\p{L}\p{N}.])|[\p{L}\p{N}]{2,}/gu) ?? [];

/**
 * Words a question is asked with, not about: "how do I change", "onde fica", "wie schalte ich". Matched, they put a
 * setting that shares only them first. The languages agents are asked in most; in the others a rare word still weighs
 * more than these.
 */
const ASKING = new Set(
  wordsOf(`
    a about an and any are at be can change could disable do does enable find for from get go have how i in into
    is it its make me mode my need of off on or our put see set setting settings should show some switch that
    the their them there this to turn up use want what when where which will with would you your
    ajustar ajuste alterar ao aos as ativar ativo botar colocar com como configuracao configurar da das de
    desativar desativo desligar desligo desse deste do dos ele em encontro esse esta este eu faco fazer fica
    ficam isso ligar ligo meu meus minha minhas modo muda mudar mudo na nas no nos num numa onde os ou para pela
    pelo pode poder por posso pra pro quais qual quando que quem quero se sem seu sua tem ter tirar trocar troco
    um uma vejo ver
    abschalten aktivieren als am an andere andern auf aus ausschalten bei das deaktivieren dein deine deinem
    deinen deiner dem den der des die ein eine einem einen einer eines einschalten einstellen einstellung finde
    fur gibt habe ich im in ist kann konnen mache machen man mein meine meinem meinen meiner mit mochte modus
    oder schalte schalten sehe sehen sein stelle stellen und vom von was welche wenn wer wie will wo zu zum zur
    activar cambiar cambio como con cual cuando del desactivar donde el en es esta hacer hago la las lo los mi
    mis para poner por puedo que quien quiero se si su tu un una ver y
    activer au aux avec ce ces changer comment couper dans de des desactiver du est et je la le les ma mes modifier mon
    ou par peut peux pour quel quelle qui sur un une voir
    al alla attivare cambiare che chi come con cosa da dal del della disattivare dove e gli ho i il io la le lo
    mia mio nel nella per posso si sono su un una
  `),
);

/** "My…", in the same languages: what a person keeps for themselves comes first, never the workspace's. */
const MINE = new Set(
  wordsOf("my meu minha meus minhas mein meine meinem meinen meiner mi mis mon ma mes mio mia miei"),
);
/** Where the settings a person keeps for themselves stand. */
const MY_PATHS = new Set(["settings.section.account", "settings.section.appearance"]);
/** "Who can…", in the same languages. */
const WHO = new Set(["who", "quem", "wer", "quien", "qui", "chi"]);

function blockText(b: HelpBlock) {
  if (typeof b === "string") return b;
  if ("list" in b) return b.list.map((l) => `- ${l}`).join("\n");
  // A copyable SKILL.md can have its own fenced examples inside the guide's code block.
  const fence = b.code.includes("```") ? "````" : "```";
  return `${fence}\n${b.code}\n${fence}`;
}

/** The pages' links between themselves, made public addresses an agent can hand a person. */
const publicLinks = (text: string, locale: AppLocale) =>
  text
    .replace(
      /\]\(\/help\/([a-z-]+)(?:#([\w-]+))?\)/g,
      (_, slug: string, id?: string) => `](${docsUrl(locale, slug, id)})`,
    )
    .replace(/\]\((\/[^)\s]*)\)/g, (_, path: string) => `](${DOCS_SITE}${path})`);

/** A setting's words in `at`, a name's `{{name}}` as "…". */
const words = (at: AppLocale, key: string) => serverText(at, key).replace(/\{\{\s*\w+\s*\}\}/g, "…");

/** The key of what an entry is called: its control, else its card, else its screen. */
const nameOf = (e: SettingsMapEntry) => e.title ?? e.card ?? (e.path.at(-1) as string);

/** A name's words, a `{{name}}` in it as one nobody asks for: "Connect …" is less the answer to "connect" than "Connect". */
const nameWords = (name: string) => [...wordsOf(name), ...(name.includes("…") ? ["…"] : [])];

/** What a person opens first: an agent's page, Settings, or the entry's own screen. */
const startOf = (e: SettingsMapEntry) =>
  e.screen.startsWith("agent:") ? ["palette.agentPage"] : e.path[0]?.startsWith("settings.") ? ["shell.settings"] : [];

/** Where a setting is, as a person clicks to it: Settings › Appearance › Sidebar › Agents in the list. */
function settingPath(at: AppLocale, e: SettingsMapEntry, path = e.path) {
  return [...startOf(e), ...path, ...(e.card ? [e.card] : []), ...(e.title ? [e.title] : [])]
    .filter((k, i, keys) => k !== keys[i - 1])
    .map((k) => words(at, k))
    .join(" › ");
}

/** A settings map entry as product_help answers it: its path, choices, help line, who may and how to open it. */
function settingText(at: AppLocale, e: SettingsMapEntry) {
  return [
    `## ${settingPath(at, e)}`,
    ...(e.personalPath ? [`In a personal workspace: ${settingPath(at, e, e.personalPath)}`] : []),
    ...(e.choices ? [`Choices: ${e.choices.map((k) => words(at, k)).join(" · ")}`] : []),
    ...(e.hint ? [words(at, e.hint)] : []),
    ...(e.may
      ? [`Needs the permission: ${e.may.join(", ")}.`]
      : e.screen.startsWith("agent:")
        ? ["Needs: the agent's owner, one of its editors, or the permission manage_agents."]
        : []),
    ...(e.screen === "message" ? ["In the menu of a message they sent."] : []),
    ...(e.page
      ? [
          `Opens with \`offer_open_page\` page "${e.page}"${e.page === "agent" || e.page === "channel" ? ` (with the ${e.page})` : ""}, no \`why\`: your text says the path.`,
        ]
      : []),
  ].join("\n");
}

interface Candidate {
  key: string;
  kind: "help" | "setting";
  /** Its own name, then what it stands under (its page, its card and its screen), then the rest of its words. */
  heading: string[];
  under: string[];
  body: string[];
  /** Whose it is, when not the workspace's: the asking person's own, or one agent's. */
  of?: "me" | "agent";
  render: () => string;
}

/** How well a question's word and one of a candidate's agree: the same, its start, its ending changed, inside a compound. */
function agree(asked: string, word: string): number {
  if (asked === word) return 1;
  if (word.startsWith(asked)) return 0.9;
  let same = 0;
  while (same < asked.length && asked[same] === word[same]) same++;
  const shorter = Math.min(asked.length, word.length);
  // "sound" and "sounds", "invite" and "invitations", "größer" and "Größe".
  if (same >= 3 && same >= shorter - (shorter > 5 ? 2 : 1)) return 0.8;
  return asked.length >= 5 && word.includes(asked) ? 0.6 : 0;
}
/** How much of `words` was asked for, up to all of it. */
const share = (asked: number, words: string[]) =>
  Math.min(1, asked / Math.max(1, words.filter((w) => !ASKING.has(w)).length));
const agreement = (asked: string, words: string[]) => words.reduce((best, w) => Math.max(best, agree(asked, w)), 0);

/**
 * The help pages' best sections for `query`, and the settings map's best places (scripts/settings-map.ts: every
 * settings screen, card and control, made from the web app's source), in `locale` with English beside it (an agent may
 * ask in either), each help section with its public link. `page` keeps the search to one page (`settings`: the map).
 * Only what `edition` has: a Cloud agent never answers from the self-host install, nor a self-hosted one from the
 * Cloud's managed computer.
 * ponytail: a word match (rarer words weigh more, a name's words most, the words a question is asked with none); the
 * hybrid search in `search.ts` over the pages if agents miss sections that are there.
 */
export function productHelp(query: string, locale: AppLocale, edition: Edition, page?: string): string {
  const asked = [...new Set(wordsOf(query))];
  const asksOf = new Set(
    asked.flatMap((w) => (MINE.has(w) ? ["me" as const] : w.startsWith("agent") ? ["agent" as const] : [])),
  );
  const who = asked.some((w) => WHO.has(w));
  const about = asked.filter((w) => !ASKING.has(w));
  const wanted = about.length ? about : asked;
  const all = (Object.keys(HELP_PAGES) as HelpSlug[]).filter(
    (s) => HELP_PAGES[s] === "both" || HELP_PAGES[s] === edition,
  );
  const slugs = page === SETTINGS_PAGE ? [] : all.includes(page as HelpSlug) ? [page as HelpSlug] : all;
  const settings = !page || page === SETTINGS_PAGE || !all.includes(page as HelpSlug);
  const locales = locale === "en" ? ["en" as const] : [locale, "en" as const];
  const candidates: Candidate[] = locales.flatMap((at) => [
    ...slugs.flatMap((slug) => {
      const doc = HELP[at][slug] as HelpDocument | undefined;
      return (doc?.sections ?? []).map((section) => ({
        key: `${slug}#${section.id}`,
        kind: "help" as const,
        heading: wordsOf(section.heading),
        under: wordsOf(doc?.title ?? ""),
        body: wordsOf(section.blocks.map(blockText).join(" ")),
        render: () =>
          [
            `## ${doc?.title} › ${section.heading}`,
            `Link: ${docsUrl(at, slug, section.id)}`,
            publicLinks(section.blocks.map(blockText).join("\n\n"), at),
          ].join("\n"),
      }));
    }),
    ...(settings ? SETTINGS_MAP : [])
      .filter((e) => !e.edition || e.edition === edition)
      .map((e, i) => ({
        key: `setting#${i}`,
        kind: "setting" as const,
        // A role's permission is the answer to who may do something. Where it's done comes first otherwise.
        heading: e.title?.startsWith("permissions.") && !who ? [] : nameWords(words(at, nameOf(e))),
        under: wordsOf(
          [...startOf(e), ...e.path, ...(e.card ? [e.card] : []), nameOf(e)].map((k) => words(at, k)).join(" "),
        ),
        body: wordsOf([...(e.hint ? [e.hint] : []), ...(e.choices ?? [])].map((k) => words(at, k)).join(" ")),
        ...(MY_PATHS.has(e.path[0] ?? "")
          ? { of: "me" as const }
          : e.screen.startsWith("agent:")
            ? { of: "agent" as const }
            : {}),
        // As their screen reads, whichever language the question matched it in.
        render: () => settingText(locale, e),
      })),
  ]);
  // A word few candidates hold says more about which one is meant ("VPS" more than "agent").
  const weight = new Map(
    wanted.map((w) => {
      const holding = candidates.filter((c) =>
        [c.heading, c.under, c.body].some((words) => agreement(w, words) > 0),
      ).length;
      return [w, Math.log((candidates.length + 1) / (holding + 1)) + 0.1];
    }),
  );
  const best = new Map<string, Candidate & { score: number }>();
  for (const c of candidates) {
    let score = 0;
    let named = 0;
    let placed = 0;
    for (const w of wanted) {
      const inName = agreement(w, c.heading);
      const above = agreement(w, c.under);
      named += inName;
      placed += above;
      score +=
        (weight.get(w) ?? 0) * Math.max((c.kind === "setting" ? 3 : 2) * inName, 2 * above, agreement(w, c.body));
    }
    // Of two settings that hold the asked words, the one whose name, then whose place, says little else is meant.
    if (c.kind === "setting") score *= 1 + 0.5 * share(named, c.heading) + 0.2 * share(placed, c.under);
    if (c.of && asksOf.has(c.of)) score *= 1.1;
    // The person's language comes first, so it wins a tie with English.
    if (score > 0 && score > (best.get(c.key)?.score ?? 0)) best.set(c.key, { ...c, score });
  }
  const ranked = [...best.values()].sort((a, b) => b.score - a.score);
  const hits = (["help", "setting"] as const)
    .flatMap((kind) => ranked.filter((h) => h.kind === kind).slice(0, MAX_SECTIONS))
    .sort((a, b) => b.score - a.score);
  if (!hits.length) {
    const pages = all.map((slug) => `${slug} (${HELP.en[slug]?.title})`);
    return `Nothing in the help pages or the settings matches that. Try other words, or one page with \`page\`: ${pages.join(", ")}, ${SETTINGS_PAGE} (every settings screen and control). If it isn't there, say you're not sure rather than guess.`;
  }
  return hits.map((h) => h.render()).join("\n\n");
}

const EDITION_WORDS = {
  both: "agentes.chat Cloud and self-hosted servers",
  cloud: "agentes.chat Cloud only",
  selfhost: "self-hosted servers only",
} as const;

/** Every English help page whole, as Markdown with public links, each with the edition it speaks to. */
export const helpPagesMarkdown = () =>
  (Object.keys(HELP_PAGES) as HelpSlug[])
    .map((slug) => {
      const doc = HELP.en[slug] as HelpDocument;
      return [
        `## ${doc.title}`,
        `For: ${EDITION_WORDS[HELP_PAGES[slug]]}. Link: ${docsUrl("en", slug)}`,
        doc.summary,
        ...doc.sections.map((s) => `### ${s.heading}\n\n${publicLinks(s.blocks.map(blockText).join("\n\n"), "en")}`),
      ].join("\n\n");
    })
    .join("\n\n");

/**
 * The line "What you can do" gives every agent with `product_help`, the right hand included. The help pages are where
 * product facts live: a prompt points at them instead of copying them.
 */
export const productHelpGuidance = (openPage: boolean) =>
  `- Asked about agentes.chat itself (where a setting is, what a feature does, whether something is possible): answer from \`product_help\` (it knows every settings screen and control, with its exact path) and link its page${openPage ? ", or open the screen with `offer_open_page` (its card never repeats your text)" : ""}. Never write a path, a menu or a link that \`product_help\`, a tool's answer${openPage ? " or `offer_open_page`" : ""} didn't give you: if nothing matches, say you're not sure rather than guess. A computer, a server or a VPS is connected under ${placeName("devices")}.`;

/**
 * `product_help`: how agentes.chat itself works, from the help pages the server ships with. No scope, like the web
 * tools: the pages are public, and every agent, on every brain, should answer questions about the app it works in.
 */
export function createProductHelpToolSource(edition: Edition): ToolSource {
  const tools: ToolDefinition[] = [
    {
      name: "product_help",
      description:
        "Look up how agentes.chat itself works in its help pages and its map of every settings screen and control: where a setting is (its exact path), what a feature does, whether something is possible. Returns the best few help sections with their public links and settings with their paths. Query with the words a person would use, in their language or in English.",
      scope: "",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 2, maxLength: 300 },
          page: {
            type: "string",
            description: `One page's slug, to search only it; "${SETTINGS_PAGE}" for the settings alone.`,
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        const locale = await lineLocale(ctx.db, ctx.orgId, null, ctx.runId);
        return {
          content: productHelp(
            String(input.query ?? ""),
            locale,
            edition,
            typeof input.page === "string" ? input.page : undefined,
          ),
        };
      },
    },
  ];
  return { name: "product-help", tools: async () => tools };
}
