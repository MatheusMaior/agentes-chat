import { MAX_TEXT_PREVIEW_BYTES, READ_FILE_TYPES } from "@agenteschat/tokens/files";
import { zipFiles } from "../archive";
import { type PersonFile, type ReadFile, readForPerson } from "../file-reader";
import { formatBytes } from "../format";
import { escapeHtml } from "../office/docx-html";
import { OFFICE_LIMITS, officeUnreadable } from "../office/limits";
import { imageTypeOf, isZipFile } from "../office/package";

/**
 * The files the apps have no view of their own for, as a page (ADR 0198): the words of an older or open document, a
 * book or an email, the picture a design file carries of itself, and the list of an archive's files. The page holds
 * escaped text and one checked picture, nothing of the file's own markup; the apps draw it in the isolated frame.
 */

const extensionOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name.trim())?.[1]?.toLowerCase() ?? "";
const TYPES = new Set(Object.values(READ_FILE_TYPES));

/** Whether a file is one of these, by its name first and its declared type after. */
export const isReadFile = (name: string, contentType = "") =>
  Object.hasOwn(READ_FILE_TYPES, extensionOf(name)) || TYPES.has(contentType.split(";")[0]?.trim().toLowerCase() ?? "");

/** Files that are zips with a picture of their first page or of the drawing inside, largest first. */
const CARRIES_PICTURE = new Set("pages numbers key sketch fig xd procreate kra ora 3mf odg".split(" "));
const PICTURES = [
  "mergedimage.png",
  "preview.jpg",
  "previews/preview.png",
  "preview.png",
  "QuickLook/Thumbnail.png",
  "QuickLook/Thumbnail.jpg",
  "thumbnail.png",
  "Thumbnails/thumbnail.png",
  "Metadata/plate_1.png",
  "Metadata/thumbnail.png",
];

/** An archive's files named, at most: past them, how many more there are. */
const NAMES_MAX = 2_000;
/** A file's name or an email's subject, in characters: a crafted one takes megabytes. */
const NAME_CHARS = 1_000;

/**
 * Cut before it is escaped: a small packed file holds tens of megabytes of text, escaping makes each character up to
 * six, and past what a text file shows a page stalls the window it opens in.
 */
const cut = (text: string, max = MAX_TEXT_PREVIEW_BYTES) => (text.length > max ? `${text.slice(0, max)}…` : text);
const shown = (text: string, max?: number) => escapeHtml(cut(text, max));

const STYLE = `<style>
body{margin:0 auto;max-width:44rem;padding:32px 24px;box-sizing:border-box;background:#fff;color:#1c1c1c;font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}
h1,h2,h3,h4,h5,h6{margin:1.4em 0 .4em;line-height:1.3;font-size:1.1em}h1{font-size:1.5em}h2{font-size:1.25em}
h1:first-child,h2:first-child{margin-top:0}
p,pre{margin:0;white-space:pre-wrap;font:inherit}
header{margin-bottom:24px;padding-bottom:16px;border-bottom:1px solid #ddd;color:#555}header h1{color:#1c1c1c}
ul{margin:0;padding:0;list-style:none}
li{display:flex;justify-content:space-between;gap:24px;padding:6px 0;border-bottom:1px solid #eee}
li span:last-child{flex:none;color:#666;font-variant-numeric:tabular-nums}
*+ul{margin-top:24px}
img{display:block;max-width:100%;margin:0 auto}
</style>`;

/** A document's words: its lines as they are, its marked headings as headings, a slide's as its number and a sheet's as its name. */
function wordsHtml(text: string): string {
  const out: string[] = [];
  let lines: string[] = [];
  const flush = () => {
    const body = lines.join("\n").trim();
    if (body) out.push(`<p>${escapeHtml(body)}</p>`);
    lines = [];
  };
  for (const line of cut(text).split("\n")) {
    const heading = /^(#{1,6}) (\S.*)$/.exec(line);
    if (!heading) {
      lines.push(line);
      continue;
    }
    flush();
    const level = heading[1]?.length ?? 1;
    out.push(`<h${level}>${escapeHtml((heading[2] ?? "").replace(/^(?:Slide (?=\d+$)|Sheet: )/, ""))}</h${level}>`);
  }
  flush();
  return out.join("\n");
}

function filesHtml(files: NonNullable<PersonFile["files"]>): string {
  if (files.length === 0) return "";
  const rows = files
    .slice(0, NAMES_MAX)
    .map((f) => `<li><span>${shown(f.path, NAME_CHARS)}</span><span>${formatBytes(f.size)}</span></li>`);
  if (files.length > NAMES_MAX) rows.push(`<li><span>+${files.length - NAMES_MAX}</span></li>`);
  return `<ul>${rows.join("")}</ul>`;
}

/** Who wrote to whom, when and what about: with no labels, so it reads the same in every language. */
function emailHtml(mail: NonNullable<PersonFile["email"]>): string {
  const people = [mail.to, mail.cc].filter(Boolean).join(", ");
  const lines = [
    [mail.from, people].filter(Boolean).join(" → "),
    mail.date ? `${mail.date.toISOString().slice(0, 16).replace("T", " ")} UTC` : "",
  ].filter(Boolean);
  const subject = mail.subject.trim() && `<h1>${shown(mail.subject, NAME_CHARS)}</h1>`;
  const about = subject + (lines.length > 0 ? `<p>${shown(lines.join("\n"))}</p>` : "");
  return (about && `<header>${about}</header>`) + (mail.text.trim() && `<p>${shown(mail.text)}</p>`);
}

/** The picture a design file carries, inlined; null when it carries none we show. */
function pictureHtml({ name, bytes: zip }: ReadFile): string | null {
  if (!CARRIES_PICTURE.has(extensionOf(name)) || !isZipFile(zip)) return null;
  const files = zipFiles(zip);
  for (const path of PICTURES) {
    const file = files.find((f) => f.path === path);
    if (!file || file.why || file.cost > OFFICE_LIMITS.inlineImageBytes) continue;
    let bytes: Uint8Array;
    try {
      bytes = file.read();
    } catch {
      // Damaged: the files are still listed.
      continue;
    }
    const type = imageTypeOf(bytes);
    if (type) return `<img alt="" src="data:${type};base64,${Buffer.from(bytes).toString("base64")}">`;
  }
  return null;
}

/** One of these files as a page; refused as unreadable when nothing in it can be shown. */
export async function readFileHtml(file: ReadFile): Promise<string> {
  const picture = pictureHtml(file);
  if (picture) return STYLE + picture;
  const read = await readForPerson(file);
  const body = [
    read?.email && emailHtml(read.email),
    read?.document && wordsHtml(read.document),
    read?.text?.trim() && `<pre>${shown(read.text)}</pre>`,
    read?.files && filesHtml(read.files),
  ]
    .filter(Boolean)
    .join("\n");
  if (!body) throw officeUnreadable();
  return STYLE + body;
}
