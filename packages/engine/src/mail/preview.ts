import { oneLine } from "./text";

/** A file that would leave with an email. */
export interface MailPreviewFile {
  /** Null for a file the forwarded message came with, which is in no Drive. */
  id: string | null;
  /** The state of the file the card names (`SentFile.pin`): a yes sends that one. */
  pin: string;
  name: string;
  size: number;
}

/**
 * The email an approval would write, as its card shows it (From, To,
 * Subject, the text, the message it answers). Mail tools store it in the
 * approval's `detail` in one fixed text format (`mailDetail`), and the
 * approvals read it back (`parseMailDetail`); the format lives only here.
 */
export interface MailPreview {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  /** The message this one answers or forwards (its sender may be unknown). */
  original: { subject: string; from: string | null } | null;
  /** Absent on one that takes none. */
  files?: MailPreviewFile[];
}

/** Where a file a card or a row names opens (`SentFile`); a live one as it is now, whose state has no version. */
export const fileAt = (id: string, pin = "") => ({
  id: id.slice(0, 36),
  version: /^\d+$/.test(pin) ? Number(pin) : null,
});

/** "Re: Re: Question" → "Question": the subject of the message being answered. */
export const withoutReplyPrefix = (subject: string) => subject.replace(/^\s*((re|res|fw|fwd|enc)\s*:\s*)+/i, "");

const HEADERS = {
  from: "From",
  to: "To",
  cc: "Cc",
  bcc: "Bcc",
  subject: "Subject",
  originalSubject: "Original-Subject",
  originalFrom: "Original-From",
  file: "File",
} as const;

/** Header lines, a blank line, then the text (already cut by the caller). */
export function mailDetail(p: MailPreview) {
  const line = (key: string, value: string, max = 500) => `${key}: ${oneLine(value, max)}`;
  /** Each address whole: who gets it is part of what is approved. */
  const people = (key: string, all: string[]) => line(key, all.join(", "), Number.POSITIVE_INFINITY);
  return [
    line(HEADERS.from, p.from),
    people(HEADERS.to, p.to),
    ...(p.cc.length > 0 ? [people(HEADERS.cc, p.cc)] : []),
    ...(p.bcc.length > 0 ? [people(HEADERS.bcc, p.bcc)] : []),
    line(HEADERS.subject, p.subject),
    ...(p.original ? [line(HEADERS.originalSubject, p.original.subject)] : []),
    ...(p.original?.from ? [line(HEADERS.originalFrom, p.original.from)] : []),
    // The name last: it alone may have spaces.
    ...(p.files ?? []).map(({ id, pin, size, name }) =>
      line(HEADERS.file, `${id ?? "-"} ${pin || "-"} ${size} ${name}`),
    ),
    "",
    p.body,
  ].join("\n");
}

/** The preview back from `mailDetail`'s text; null when the detail isn't in that format. */
export function parseMailDetail(detail: string): MailPreview | null {
  const cut = detail.indexOf("\n\n");
  const head = cut === -1 ? detail : detail.slice(0, cut);
  const body = cut === -1 ? "" : detail.slice(cut + 2);
  const values = new Map<string, string>();
  const files: MailPreviewFile[] = [];
  for (const line of head.split("\n")) {
    const at = line.indexOf(": ");
    if (at <= 0) return null;
    const [key, value] = [line.slice(0, at), line.slice(at + 2)];
    values.set(key, value);
    const [, id = "", pin = "", size, name = ""] =
      (key === HEADERS.file && /^(\S+) (\S+) (\d{1,15})(?: (.*))?$/.exec(value)) || [];
    if (id) files.push({ id: id === "-" ? null : id, pin: pin === "-" ? "" : pin, name, size: Number(size) });
  }
  if (!values.has(HEADERS.from) || !values.has(HEADERS.subject)) return null;
  const list = (key: string) =>
    (values.get(key) ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  const originalSubject = values.get(HEADERS.originalSubject);
  return {
    from: values.get(HEADERS.from) ?? "",
    to: list(HEADERS.to),
    cc: list(HEADERS.cc),
    bcc: list(HEADERS.bcc),
    subject: values.get(HEADERS.subject) ?? "",
    body,
    original:
      originalSubject !== undefined
        ? { subject: originalSubject, from: values.get(HEADERS.originalFrom) ?? null }
        : null,
    ...(files.length > 0 ? { files } : {}),
  };
}
