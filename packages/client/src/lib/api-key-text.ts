import { apiKeysIn, type FoundKey } from "@agenteschat/providers/key-shapes";

export { type FoundKey, looksLikeApiKey, withoutApiKeys } from "@agenteschat/providers/key-shapes";

/** A password's or a key's name in the app's languages. */
const ENGLISH = "pass(?:words?|wd|code|phrase)|pwd|secret(?:[_ -]?(?:access[_ -]?)?key)?|api[_ -]?key|token";
const OTHERS =
  "senhas?|passw(?:ort|örter)|kennwort|contrase[ñn]as?|mots?[ -]de[ -]passe|wachtwoord|hasło|пароль|şifre(?:si)?|kata sandi";
/** Chinese, Japanese and Korean put no space around a word. */
const UNSPACED = "密码|密碼|口令|パスワード|비밀번호|암호";
/** Their letters, as ranges: the phone's engine may not know `\p{Script=Han}`. */
const CJK = "\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7af";
const START = "(?<![\\p{L}\\p{N}])";
const END = "(?![\\p{L}\\p{N}])";
const MARKS = "[\"'`*_]*";
const WORD = "\\s+(?:[^\\s:=：()（）,;|.!?]|\\.(?=\\S))+";
/** What makes the words after an English name say whose it is; in "password manager" and "token limit" they don't. */
const OWNER =
  "for|of|to|d[aeo]s?|del|della|du|des|para|pra|pour|per|für|voor|untuk|od|dla|для|от|admin|wi-?fi|padrão|default";
/** The name, and whose it is: `Senha da loja`, `Password for the store`, `password (admin)`. */
const NAME =
  `(?:${START}(?:(?:${ENGLISH})${END}${MARKS}(?<owner>\\s+(?:${OWNER})(?=[\\s:：])(?:${WORD}){0,4}?)??|` +
  `(?:${OTHERS})${END}${MARKS}(?<words>(?:${WORD}){1,5}?)??)|(?:${UNSPACED})${MARKS})` +
  "(?<note>\\s*[(（][^()（）|]{1,60}[)）])?";
/** "is" in the app's languages, or a dash. */
const IS =
  "(?<is>\\s+(?:is|é|es|ist|lautet|est|è|jest|to(?<=hasło[^:]{0,60} to)|это|adalah|[-–—→])(?=[\\s:：])|\\s*(?:是|为|為|は|는|은))";
/**
 * Without quotes the value runs to the next space, or to a Chinese, Japanese or Korean letter, which no space comes
 * before: too much taken out does less harm than a password's end left in the text.
 */
const VALUE =
  "(?:bearer )?(?:(?<mark>[\"'`]|\\*{1,2})(?<marked>(?:(?!\\k<mark>).|\\k<mark>(?=[\\p{L}\\p{N}])){6,200})\\k<mark>" +
  `${END}|(?!["'\`])(?<bare>[^\\s，。；、）${CJK}]{6,4000}))`;

/** `password: blue-kite-42`, `Senha da loja: …`, `The password is …`, `'password' => '…'`. */
const INLINE = new RegExp(`${NAME}(?:${IS}(?:\\s*[:：])?|\\s*[:=：]{1,3}>?)\\**\\s*${VALUE}`, "giu");
/** A line or a cell that ends with the name: the next one may be the value. */
const TITLE = new RegExp(`${NAME}${IS}?(?:\\s*(?<colon>[:：]))?[*_\\s]*$`, "iu");
/** A value with a line, a list's item or a cell for itself. */
const ALONE = new RegExp(`^\\s*(?:(?:[-+*>]|\\d+[.)])\\s+)?${VALUE}\\s*$`, "iu");

/** A sentence's end, or a mark opened before the name, right after the value. */
const VALUE_END = /(?<!\*\*|[.:,;"'`])(?:\*\*|[.:,;"'`])+$/;
const VALUE_END_CLOSING = /(?<!\*\*|[.:,;"'`)\]}])(?:\*\*|[.:,;"'`)\]}])+$/;
/** What stands where the value would be: a placeholder, a variable, a call or a member of one, a link, a path, a date. */
const NOT_WRITTEN = new RegExp(
  [
    "^(?:REQUIRED|REDACTED|[Bb]earer)$",
    "^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$",
    "^[^\\p{L}\\p{N}]+$",
    "^!?[<{[(]",
    "\\$[{(]",
    "^\\$(?:[A-Z_][A-Z0-9_]*|[A-Za-z_]+|env:.*)$",
    "^%\\w+%$",
    "^[A-Za-z_][\\w.]*(?:[([][^()[\\]]*(?:[)\\]]+(?:\\.\\w+)*)?)+$",
    "^(?:os|process|env|self|this|config)\\.",
    "[a-z](?:Password|Token|Secret|Key)$",
    "^[\\p{L}_-]+(?:[./][\\p{L}_-]+)+$",
    "^[~.]{0,2}/[a-z\\d_./-]+$",
    "^[\\w.-]+(?:/[\\w.-]+)+\\.[a-z]{2,4}$",
    "^https?://",
    "^[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)*\\.[a-z]+$",
    "^\\d+(?:[.,:/]\\d+)+$",
    "^\\d{4}-\\d\\d-\\d\\d(?:$|T)",
    "^\\d{1,2}-\\d{1,2}-\\d{4}$",
    "[Yy]our|YOUR|xxx|XXX|changeme|example|placeholder",
  ].join("|"),
  "u",
);
/** What documents say of a password or a token: its type, whether it is asked for, how it is kept, where. */
const ABOUT = new RegExp(
  "^(?:(?:string|number|boolean|unknown|undefined|required|optional|hidden|obrigat[óo]ri[oa]|opcional|obligatori[oa]|" +
    "obligatoire|facultatif|erforderlich|obbligatori[oa]|facoltativ[oa]|verplicht|optioneel|wymagan[ea]|opcjonaln[ea]|" +
    "обязательно|необязательно|zorunlu|gerekli|wajib|opsional)$|" +
    "base64|sha-?\\d|md5|hmac|aes-?\\d|bcrypt|argon2|uuid|oauth|1password|bitwarden|lastpass|keepass)",
  "iu",
);
const HAS_NAME = new RegExp(`${START}(?:${ENGLISH}|${OTHERS})${END}|${UNSPACED}`, "iu");

/** Nothing but words, a counted one too (`8-character`, `at least 8 letters`): any sentence can have it. */
const isWords = (value: string) =>
  !/\d|\p{L}[!$%&@#^*+~]\p{L}/u.test(value.replace(/^\d{1,3}-(?=\p{L})|(?<!\S)\d{1,3}\s+(?=\p{L})/gu, ""));
/** The name says nothing of whose it is, and no "is" follows it. */
const isBare = ({ groups: { owner, words, note, is } = {} }: RegExpExecArray) => !(owner || words || note || is);
/** The value ends the line, or code goes on to its next field. */
const NOTHING_AFTER = /^[\s*.]*(?:$|[;)}\]]|,\s*(?:$|["']?[\w-]+["']?\s*[:=]))/;
/** The line under a Markdown table's headings. */
const isTableRule = (line = "") => /^[\s|:-]+$/.test(line) && line.includes("|") && line.includes("-");

/**
 * Every password written by its name in `text`, line by line, and where it starts. Right after the name and its colon,
 * words are one only when nothing follows them. Anywhere else a value needs a digit. Looser than `setsCredential`,
 * which keeps a whole imported file out: a wrong guess here costs one question.
 */
function writtenIn(text: string): { key: string; at: number }[] {
  const found: { key: string; at: number }[] = [];
  /**
   * Keeps `match`'s value, which ends at `end`, if it is one. `near`: nothing but its colon, or a new line or cell,
   * parts it from `name`. `rest`: what follows it on the line, null when it has a line or a cell for itself.
   */
  const take = (match: RegExpExecArray, end: number, name: string, near: boolean, rest: string | null) => {
    const { mark = "", marked, bare = "" } = match.groups ?? {};
    const key = marked ?? bare.replace(/[([{]/.test(bare) ? VALUE_END : VALUE_END_CLOSING, "");
    if (key.length < 6 || NOT_WRITTEN.test(key) || ABOUT.test(key)) return false;
    const spaced = /\s/.test(key);
    // Bold or in backticks, several words are a sentence or a command.
    if (spaced && /[`*]/.test(mark)) return false;
    const inline = near && rest !== null;
    const written = isWords(key)
      ? inline && !spaced && NOTHING_AFTER.test(rest) && !HAS_NAME.test(key)
      : (inline || /\d/.test(key)) &&
        // A token's or a key's number is a limit or a count, and a short word elsewhere is another thing's name.
        (!/^(?:api|token)/i.test(name) || (/\p{L}/u.test(key) && (near || key.length >= 12)));
    if (written) found.push({ key, at: end - (marked === undefined ? bare.length : marked.length + mark.length) });
    return written;
  };

  const lines = text.split("\n");
  let next = 0;
  let columns: (RegExpExecArray | null)[] = [];
  let title: RegExpExecArray | null = null;
  for (const [i, line] of lines.entries()) {
    let at = next;
    next += line.length + 1;
    if (isTableRule(line)) continue;
    const heading = isTableRule(lines[i + 1]) && line.includes("|");
    const row = heading || /^\s*\|/.test(line) || (columns.length > 0 && line.includes("|"));
    const parts = row ? line.split(/(?<!\\)\|/) : [line];
    const titles = parts.map((part) => TITLE.exec(part));
    for (const [c, part] of parts.entries()) {
      INLINE.lastIndex = 0;
      for (let match = INLINE.exec(part); match; match = INLINE.exec(part)) {
        const near = isBare(match);
        const written = take(match, at + INLINE.lastIndex, match[0], near, part.slice(INLINE.lastIndex));
        // The words after a name may hold another one: `senha e token: …`. Not after a parenthesis: with no space in
        // the line, going back each time would read all of it again.
        if (!written && !near && !match.groups?.note) INLINE.lastIndex = match.index + 1;
      }
      const before = row ? titles[c - 1] : title;
      const name = heading ? null : (columns[c] ?? before);
      const alone = name && ALONE.exec(part);
      if (alone) take(alone, at + alone[0].trimEnd().length, name[0], name === before && isBare(name), null);
      at += part.length + 1;
    }
    columns = heading ? titles : row ? columns : [];
    // A blank line, a code fence or the values before it in a list may stand between the name and its value.
    if (row || !/^\s*(?:$|```|~~~|[-+*>]\s|\d+[.)]\s)/.test(line)) title = null;
    if (!row && titles[0] && (titles[0].groups?.colon || /^\s*(?:#|\*\*)/.test(line))) title = titles[0];
  }
  return found;
}

/** Every key of a known shape in `text`, then every password written by its name. */
const secretsIn = (text: string): FoundKey[] => [
  ...apiKeysIn(text),
  ...writtenIn(text).map(({ key }) => ({ key, ai: false, name: "" })),
];

/**
 * The first key or written password in `text`, or null. Passed over: those of `saved` (what everyone reads already) and
 * the `kept` ones. `told`: what a model wrote `text` from, whose passwords it may repeat with no name before them.
 */
export function findSecret(
  text: string,
  { saved = "", kept = [], told = "" }: { saved?: string; kept?: readonly string[]; told?: string } = {},
): FoundKey | null {
  const known = new Set([...secretsIn(saved).map((s) => s.key), ...kept]);
  return (
    [...secretsIn(text), ...secretsIn(told)].find((s) => !known.has(s.key) && withoutSecret(text, s) !== text) ?? null
  );
}

const JOINED = `(?![${CJK}])[\\p{L}\\p{N}_-]`;
/**
 * `text` with `found` taken out wherever it stands whole (never out of a longer word), and nothing else touched: a
 * document keeps its indentation. A password that is only words goes just where it is written as one, since the rest of
 * the text may use them.
 */
export function withoutSecret(text: string, { key, ai, name }: FoundKey): string {
  if (ai || name || !isWords(key))
    return text.replace(
      new RegExp(`(?<!${JOINED})${key.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?!${JOINED})`, "gu"),
      "",
    );
  return writtenIn(text)
    .filter((written) => written.key === key)
    .reduceRight((rest, { at }) => rest.slice(0, at) + rest.slice(at + key.length), text);
}

/** What reads as a value only once `found` is out of `text`: the word after it. To pass as `findSecret`'s `kept`. */
export function readAfterRemoval(text: string, found: FoundKey): string[] {
  const before = new Set(secretsIn(text).map((s) => s.key));
  return secretsIn(withoutSecret(text, found)).flatMap(({ key }) => (before.has(key) ? [] : [key]));
}
