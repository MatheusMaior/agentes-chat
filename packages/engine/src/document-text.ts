import { htmlToText } from "@agenteschat/adapters";
import { heldFile, type InnerFile } from "./archive";
import { textOfBytes } from "./format";
import type { CompoundFile } from "./office/cfb";
import { officeUnreadable } from "./office/limits";
import { resolveTarget } from "./office/package";
import { sax } from "./office/xml";

/**
 * The words of the document formats no app here draws: OpenDocument text and slides, RTF, EPUB, and the old Word,
 * PowerPoint and Outlook files. For an AI to read, so plain text alone. Files are untrusted: each reader goes through
 * its input once, and none writes out more than a small multiple of what it was given.
 */

// Line by line: a pattern for "spaces, then a line's end" reads a long run of spaces again from each one of them.
const tidy = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

// ── OpenDocument (.odt, .odp) ────────────────────────────────────────────────

const SPACES_MAX = 20;

/** An OpenDocument text's or presentation's words (`content.xml`): a line per paragraph, a heading per slide. */
export function odfText(xml: string): string {
  const out: string[] = [];
  let paragraphs = 0;
  let deleted = 0;
  let slides = 0;
  sax(
    xml,
    {
      open(name, attrs) {
        if (name === "tracked-changes") deleted++;
        else if (deleted) return;
        else if (name === "p" || name === "h") {
          paragraphs++;
          if (name === "h") out.push("#".repeat(Math.min(6, Math.max(1, Number(attrs["outline-level"]) || 1))), " ");
        } else if (name === "page") out.push(`\n## Slide ${++slides}\n`);
        else if (name === "tab") out.push("\t");
        else if (name === "line-break") out.push("\n");
        else if (name === "s") out.push(" ".repeat(Math.min(SPACES_MAX, Math.max(1, Number(attrs.c) || 1))));
      },
      close(name) {
        if (name === "tracked-changes") deleted--;
        else if (deleted) return;
        else if (name === "p" || name === "h") {
          paragraphs--;
          out.push("\n");
        } else if (name === "table-cell") {
          // Cells of one row stay on its line.
          if (out.at(-1) === "\n") out.pop();
          out.push("\t");
        } else if (name === "table-row") out.push("\n");
      },
      text(text) {
        if (paragraphs > 0 && !deleted) out.push(text);
      },
    },
    "content.xml",
  );
  return tidy(out.join(""));
}

// ── EPUB ─────────────────────────────────────────────────────────────────────

/** An EPUB's chapters in reading order; `part` gives a file's text, and null for one that isn't there. */
export function epubText(part: (path: string) => string | null, unread: string): string {
  let book: string | undefined;
  sax(part("META-INF/container.xml") ?? "", {
    open(name, attrs) {
      if (name === "rootfile") book ??= attrs["full-path"];
    },
  });
  // Older books declare a document type, which `sax` refuses; without entities in it, it says nothing to a reader.
  const list = (book ? (part(book) ?? "") : "").replace(/<!DOCTYPE[^<>[]*>/i, "");
  const files = new Map<string, string>();
  const order: string[] = [];
  sax(list, {
    open(name, attrs) {
      if (name === "item" && attrs.id && attrs.href) files.set(attrs.id, attrs.href);
      else if (name === "itemref" && attrs.idref) order.push(attrs.idref);
    },
  });
  if (!book || order.length === 0) throw officeUnreadable("it lists no chapters");
  const chapters: string[] = [];
  for (const id of order) {
    const path = resolveTarget(book, files.get(id)?.split("#")[0] ?? "");
    let html: string | null;
    try {
      html = path ? part(path) : null;
    } catch {
      chapters.push(unread);
      break;
    }
    const words = html === null ? "" : htmlToText(html).trim();
    if (words) chapters.push(words);
  }
  return chapters.join("\n\n");
}

// ── RTF ──────────────────────────────────────────────────────────────────────

export const isRtf = (b: Uint8Array) => new TextDecoder().decode(b.subarray(0, 5)) === "{\\rtf";

/** A control word with its number, a byte in hex, any other control sign, a brace, or text. */
const RTF_TOKEN = /\\([a-z]{1,32})(-?\d{1,10})?[ ]?|\\'([0-9a-f]{2})|\\([^a-z])|([{}])|[\r\n]+|([^\\{}\r\n]+)/giy;
/** Groups that hold no words of the document. */
const RTF_NO_WORDS = new Set(
  "fonttbl colortbl stylesheet listtable listoverridetable rsidtbl generator info pict objdata themedata colorschememapping latentstyles datastore xmlnstbl fldinst header headerl headerr headerf footer footerl footerr footerf".split(
    " ",
  ),
);
const RTF_SIGNS: Record<string, string> = {
  par: "\n",
  sect: "\n",
  page: "\n",
  line: "\n",
  row: "\n",
  cell: "\t",
  tab: "\t",
  emdash: "—",
  endash: "–",
  bullet: "•",
  lquote: "‘",
  rquote: "’",
  ldblquote: "“",
  rdblquote: "”",
};
const CODE_PAGES: Record<string, string> = {
  "932": "shift_jis",
  "936": "gbk",
  "949": "euc-kr",
  "950": "big5",
  "65001": "utf-8",
};
/** The most pieces of an RTF read: past it, the rest is left out and the text says so. */
const RTF_TOKENS_MAX = 5_000_000;
export const REST_UNREAD = "[The rest is past what is read of one file.]";

const WESTERN = new TextDecoder("windows-1252");

function decoderOf(codePage: string): TextDecoder {
  try {
    return new TextDecoder((CODE_PAGES[codePage] ?? `windows-${codePage}`) as Bun.Encoding);
  } catch {
    return WESTERN;
  }
}

export function rtfText(bytes: Uint8Array): string {
  const rtf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  let decoder: TextDecoder | undefined;
  const out: string[] = [];
  /** Text not decoded yet, one character a byte: a letter may take two bytes, each written as its own token. */
  let raw: string[] = [];
  const flush = () => {
    if (raw.length === 0) return;
    out.push((decoder ?? WESTERN).decode(Buffer.from(raw.join(""), "latin1")));
    raw = [];
  };
  const groups: { skip: boolean; uc: number }[] = [];
  let skip = false;
  /** How many characters after a `\u` stand in for it, for programs that don't know it. */
  let uc = 1;
  let standIns = 0;
  let tokens = 0;
  RTF_TOKEN.lastIndex = 0;
  for (let m = RTF_TOKEN.exec(rtf); m; m = RTF_TOKEN.exec(rtf)) {
    if (++tokens > RTF_TOKENS_MAX) {
      flush();
      return `${tidy(out.join(""))}\n${REST_UNREAD}`;
    }
    const [, word, number, hex, sign, brace, plain] = m;
    if (brace === "{") {
      groups.push({ skip, uc });
      standIns = 0;
    } else if (brace === "}") {
      const was = groups.pop();
      if (was) ({ skip, uc } = was);
      standIns = 0;
    } else if (word !== undefined) {
      if (word === "bin") RTF_TOKEN.lastIndex += Math.max(0, Number(number ?? 0));
      else if (RTF_NO_WORDS.has(word)) skip = true;
      else if (word === "uc") uc = Math.max(0, Number(number ?? 1));
      else if (word === "ansicpg" && number) decoder ??= decoderOf(number);
      else if (skip) continue;
      else if (word === "u" && number) {
        flush();
        // Written as a signed 16-bit number.
        out.push(String.fromCharCode(Number(number) & 0xffff));
        standIns = uc;
      } else if (RTF_SIGNS[word]) {
        flush();
        out.push(RTF_SIGNS[word]);
      }
    } else if (skip) {
      if (sign === "*") continue;
    } else if (hex !== undefined) {
      if (standIns > 0) standIns--;
      else raw.push(String.fromCharCode(Number.parseInt(hex, 16)));
    } else if (sign !== undefined) {
      if (sign === "*") skip = true;
      else if (standIns > 0) standIns--;
      else if (sign === "~") raw.push(" ");
      else if (sign === "\n" || sign === "\r") raw.push("\n");
      else if (sign === "\\" || sign === "{" || sign === "}") raw.push(sign);
    } else if (plain !== undefined) {
      const kept = plain.slice(standIns);
      standIns = Math.max(0, standIns - plain.length);
      if (kept) raw.push(kept);
    }
  }
  flush();
  return tidy(out.join(""));
}

// ── Word 97 to 2003 (.doc) ───────────────────────────────────────────────────

const DOC_CHARS_MAX = 10_000_000;

/** An old Word document's words, from its table of text pieces (MS-DOC); refused when it is older than Word 97. */
export function docText(file: CompoundFile): string {
  const doc = file.stream("WordDocument");
  if (!doc || doc.byteLength < 0x1aa) throw officeUnreadable("it is damaged");
  const head = new DataView(doc.buffer, doc.byteOffset, doc.byteLength);
  const flags = head.getUint16(0x0a, true);
  if (head.getUint16(0, true) !== 0xa5ec || head.getUint16(2, true) < 0xc1) throw officeUnreadable("it is too old");
  if (flags & 0x0100) throw officeUnreadable("it is encrypted");
  const table = file.stream(flags & 0x0200 ? "1Table" : "0Table");
  const from = head.getUint32(0x1a2, true);
  const end = from + head.getUint32(0x1a6, true);
  if (!table || end > table.byteLength) throw officeUnreadable("it is damaged");
  const clx = new DataView(table.buffer, table.byteOffset, table.byteLength);
  let at = from;
  // The formatting runs that come before the pieces.
  while (at + 3 <= end && clx.getUint8(at) === 1) at += 3 + clx.getUint16(at + 1, true);
  if (at + 5 > end || clx.getUint8(at) !== 2) throw officeUnreadable("it is damaged");
  const size = clx.getUint32(at + 1, true);
  at += 5;
  if (at + size > end) throw officeUnreadable("it is damaged");
  const pieces = Math.floor((size - 4) / 12);
  const ansi = new TextDecoder("windows-1252");
  const wide = new TextDecoder("utf-16le");
  const out: string[] = [];
  let left = DOC_CHARS_MAX;
  for (let i = 0; i < pieces && left > 0; i++) {
    const chars = Math.min(left, clx.getUint32(at + (i + 1) * 4, true) - clx.getUint32(at + i * 4, true));
    const where = clx.getUint32(at + (pieces + 1) * 4 + i * 8 + 2, true);
    const packed = (where & 0x40000000) !== 0;
    const start = packed ? (where & 0x3fffffff) / 2 : where;
    const stop = start + (packed ? chars : chars * 2);
    if (chars < 0 || stop > doc.byteLength) throw officeUnreadable("it is damaged");
    out.push((packed ? ansi : wide).decode(doc.subarray(start, stop)));
    left -= chars;
  }
  return tidy(wordCharacters(out.join("")));
}

/** Word's own marks as text: the end of a paragraph, a cell or a row, and a field's result without its code. */
function wordCharacters(text: string): string {
  const out: string[] = [];
  /** The fields around this point, each true while in its code, which isn't shown. */
  const fields: boolean[] = [];
  let codes = 0;
  let from = 0;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Word writes its marks as control characters
  for (const m of text.matchAll(/\x07\x07|[\x00-\x08\x0b-\x1f]/g)) {
    if (codes === 0) out.push(text.slice(from, m.index));
    from = m.index + m[0].length;
    if (m[0] === "\x13") {
      fields.push(true);
      codes++;
    } else if (m[0] === "\x14" || m[0] === "\x15") {
      if (fields.pop()) codes--;
      if (m[0] === "\x14") fields.push(false);
    } else if (codes === 0) out.push(WORD_MARKS[m[0]] ?? "");
  }
  if (codes === 0) out.push(text.slice(from));
  return out.join("");
}

const WORD_MARKS: Record<string, string> = {
  "\x07": "\t",
  "\x07\x07": "\n",
  "\x0b": "\n",
  "\x0c": "\n",
  "\r": "\n",
  "\x1e": "-",
};

// ── PowerPoint 97 to 2003 (.ppt) ─────────────────────────────────────────────

const PPT = { slideList: 0x0ff0, slideStart: 0x03f3, master: 0x03f8, chars: 0x0fa0, bytes: 0x0fa8 } as const;

/** An old presentation's words, from its text records (MS-PPT): each slide's outline, then the text in other shapes. */
export function pptText(file: CompoundFile): string {
  const data = file.stream("PowerPoint Document") ?? new Uint8Array();
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const out: string[] = [];
  let slides = 0;
  for (let at = 0; at + 8 <= data.byteLength; ) {
    const kind = view.getUint16(at, true);
    const type = view.getUint16(at + 2, true);
    const size = view.getUint32(at + 4, true);
    const body = data.subarray(at + 8, at + 8 + size);
    // The slides' list is instance 0; the masters' (1) and the masters themselves hold only "Click to edit" text.
    const ofMaster = type === PPT.master || (type === PPT.slideList && kind >> 4 === 1);
    if (type === PPT.slideStart) out.push(`\n## Slide ${++slides}`);
    else if (type === PPT.chars) out.push(new TextDecoder("utf-16le").decode(body));
    else if (type === PPT.bytes) out.push(new TextDecoder("latin1").decode(body));
    // A record of version 15 holds records: read on inside it.
    at += (kind & 0xf) === 0xf && !ofMaster ? 8 : 8 + size;
  }
  return tidy(out.join("\n").replace(/[\r\v]/g, "\n"));
}

// ── Outlook messages (.msg) ──────────────────────────────────────────────────

/** A message's properties by their tag (MS-OXPROPS), as the names of its streams spell them. */
const MSG = {
  subject: "0037",
  fromName: "0C1A",
  fromAddress: ["5D01", "0C1F"],
  to: "0E04",
  cc: "0E03",
  text: "1000",
  page: "1013",
  fileName: ["3707", "3704", "3001"],
  fileType: "370E",
  fileData: "3701",
} as const;
const MSG_FILES_MAX = 300;
/** An attachment's name or type past this is none: every one of them could point at the same huge stream. */
const MSG_NAME_BYTES = 4_096;
/** The HTML read of one message: past it there are only pictures written into the page. */
const MSG_HTML_CHARS = 1_000_000;
const SENT = 0x00390040;

/** What `.eml` and `.msg` are both read into. */
export interface EmailWords {
  from: string;
  to: string;
  cc: string;
  date: Date | null;
  subject: string;
  text: string;
}

/** An email as its headers and words. */
export const emailText = (mail: EmailWords) =>
  [
    `From: ${mail.from}`,
    `To: ${mail.to}`,
    ...(mail.cc ? [`Cc: ${mail.cc}`] : []),
    ...(mail.date ? [`Date: ${mail.date.toISOString()}`] : []),
    `Subject: ${mail.subject}`,
    "",
    mail.text || "(no text in it)",
  ].join("\n");

/** An Outlook message: its headers and words, and its attachments. */
export function msgContents(file: CompoundFile): { email: EmailWords; files: InnerFile[] } {
  const words = (tags: string | readonly string[], storage?: string): string => {
    const stream = (name: string) =>
      storage && (file.sizeOf(name, storage) ?? 0) > MSG_NAME_BYTES ? null : file.stream(name, storage);
    for (const tag of [tags].flat()) {
      const wide = stream(`__substg1.0_${tag}001F`);
      if (wide) return new TextDecoder("utf-16le").decode(wide).replaceAll("\0", "").trim();
      const narrow = stream(`__substg1.0_${tag}001E`);
      if (narrow) return (textOfBytes(narrow) ?? new TextDecoder("latin1").decode(narrow)).replaceAll("\0", "").trim();
    }
    return "";
  };
  const page = file.stream(`__substg1.0_${MSG.page}0102`);
  // As in any email here, what a person sees comes first: the plain part can say something else.
  const html = page ? (textOfBytes(page) ?? new TextDecoder("latin1").decode(page)) : words(MSG.page);
  const address = MSG.fromAddress.map((tag) => words(tag)).find((a) => a.includes("@"));
  const files = file
    .names()
    .filter((name) => name.startsWith("__ATTACH_VERSION1.0_"))
    .sort()
    .slice(0, MSG_FILES_MAX)
    .map((storage, i) => {
      const data = `__substg1.0_${MSG.fileData}0102`;
      const size = file.sizeOf(data, storage);
      return heldFile(words(MSG.fileName, storage) || `attachment-${i + 1}`, new Uint8Array(), {
        size: size ?? 0,
        cost: size ?? 0,
        contentType: words(MSG.fileType, storage) || undefined,
        // An attached Outlook item is a folder of its own properties, not a file.
        ...(size === null ? { why: "an Outlook item, not a file" } : {}),
        start: () => file.stream(data, storage) ?? new Uint8Array(),
        read: () => file.stream(data, storage) ?? new Uint8Array(),
      });
    });
  return {
    email: {
      from: [words(MSG.fromName), address ? `<${address}>` : ""].filter(Boolean).join(" "),
      to: words(MSG.to),
      cc: words(MSG.cc),
      date: sentAt(file.stream("__properties_version1.0")),
      subject: words(MSG.subject),
      text: html ? htmlToText(html.slice(0, MSG_HTML_CHARS)) : words(MSG.text),
    },
    files,
  };
}

/** When a message was sent: its fixed-size properties are 16 bytes each after a 32-byte head, a date in 100 ns from 1601. */
function sentAt(properties: Uint8Array | null): Date | null {
  if (!properties) return null;
  const view = new DataView(properties.buffer, properties.byteOffset, properties.byteLength);
  for (let at = 32; at + 16 <= properties.byteLength; at += 16) {
    if (view.getUint32(at, true) !== SENT) continue;
    const date = new Date(Number(view.getBigUint64(at + 8, true) / 10_000n) - 11_644_473_600_000);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}
